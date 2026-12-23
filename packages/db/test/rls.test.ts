import { PGlite } from "@electric-sql/pglite";
import { getTableName, is, sql } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type Db,
  acquireLease,
  actions,
  currentLease,
  history,
  leagues,
  loadBrowserSession,
  openActions,
  raiseException,
  recordIntent,
  saveExportedSession,
  transition,
} from "../src/index";
import { MIGRATIONS_FOLDER } from "../src/migrate";
import * as schema from "../src/schema";
import { openMemoryDb } from "../src/testing";

/** Every table in schema.ts, by its SQL name. */
const SCHEMA_TABLES = Object.values(schema as Record<string, unknown>)
  .filter((v): v is PgTable => is(v, PgTable))
  .map((t) => getTableName(t))
  .sort();

/** The tables (plain and partitioned) in the public schema, the one Supabase's Data API serves. */
const PUBLIC_TABLES_SQL = `
  select c.relname as name, c.relrowsecurity as rls, c.relforcerowsecurity as force
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r', 'p')
  order by c.relname`;

describe("row-level security (migration 0004)", () => {
  it("is on, without FORCE and without policies, for every table in the public schema", async () => {
    const { db, close } = await openMemoryDb();
    const { rows } = await db.execute<{ name: string; rls: boolean; force: boolean }>(sql.raw(PUBLIC_TABLES_SQL));
    expect(rows.map((r) => r.name)).toEqual(SCHEMA_TABLES);
    expect(rows.filter((r) => !r.rls).map((r) => r.name), "tables without RLS: add `alter table ... enable row level security` to their migration").toEqual([]);
    expect(rows.filter((r) => r.force).map((r) => r.name)).toEqual([]);
    const policies = await db.execute<{ n: number }>(sql`select count(*)::int as n from pg_policies where schemaname = 'public'`);
    expect(policies.rows[0]?.n).toBe(0);
    await close();
  });
});

/**
 * Supabase as it is set up: the migrations run as a non-superuser owner (DATABASE_URL's `postgres` role), and the anon
 * and authenticated roles are granted every table in public through default privileges. The owner here has no
 * BYPASSRLS either, so it is owning the tables alone that keeps the app working.
 */
describe("on a Supabase-like database", () => {
  let client: PGlite;
  let db: Db;

  beforeAll(async () => {
    client = new PGlite();
    await client.exec(`
      create role fa_owner nosuperuser nobypassrls;
      create role anon nologin;
      create role authenticated nologin;
      grant create on database postgres to fa_owner;
      grant all on schema public to fa_owner;
      grant usage on schema public to anon, authenticated;
      set role fa_owner;
      alter default privileges in schema public grant all on tables to anon, authenticated;
    `);
    const owned = drizzle(client, { schema });
    await migrate(owned, { migrationsFolder: MIGRATIONS_FOLDER });
    db = owned;
  });
  afterAll(async () => client.close());

  /** Run `query` as `role`, then go back to the owner. */
  async function asRole<T>(role: "anon" | "authenticated", query: string) {
    await client.exec(`set role ${role}`);
    try {
      return await client.query<T>(query);
    } finally {
      await client.exec("set role fa_owner");
    }
  }

  it("the owner still runs the ledger, the lease, the browser session and exceptions", async () => {
    const owner = await client.query<{ u: string; su: boolean; bypass: boolean }>(
      `select current_user as u, rolsuper as su, rolbypassrls as bypass from pg_roles where rolname = current_user`,
    );
    expect(owner.rows[0]).toEqual({ u: "fa_owner", su: false, bypass: false });

    await db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo" });
    const week6 = { season: 2026, week: 6 };
    const a = await recordIntent(db, { leagueId: "hypeseason", period: week6, type: "add", payload: { add: "p1" }, actor: "planner" });
    expect(a.created).toBe(true);
    expect((await recordIntent(db, { leagueId: "hypeseason", period: week6, type: "add", payload: { add: "p1" }, actor: "planner" })).created).toBe(false);
    expect((await transition(db, { actionId: a.action.id, from: "proposed", to: "submitted", actor: "executor:yahoo" })).ok).toBe(true);
    const done = await transition(db, { actionId: a.action.id, from: "submitted", to: "confirmed", actor: "verifier", platformRef: "re-read" });
    expect(done.ok && done.action.status).toBe("confirmed");
    expect((await history(db, a.action.id)).map((e) => e.toStatus)).toEqual(["proposed", "submitted", "confirmed"]);
    expect(await openActions(db, "hypeseason")).toEqual([]);

    expect((await acquireLease(db, "hypeseason", "pc:test:1")).ok).toBe(true);
    await saveExportedSession(db, { platform: "yahoo", sealed: "v1.sealed" });
    expect((await loadBrowserSession(db, "yahoo"))?.sealed).toBe("v1.sealed");
    expect((await raiseException(db, { leagueId: "hypeseason", kind: "stale-data", message: "x" })).created).toBe(true);
  });

  it("the anon and authenticated roles read nothing and write nothing", async () => {
    for (const role of ["anon", "authenticated"] as const) {
      for (const table of SCHEMA_TABLES) {
        // Granted (no permission error), but every row is hidden.
        const r = await asRole<{ n: number }>(role, `select count(*)::int as n from "${table}"`);
        expect(r.rows[0]?.n, `${role} reads ${table}`).toBe(0);
      }
      // A row the ledger's own insert guard would take (proposed, migration 0022), so row-level security is what refuses it.
      await expect(
        asRole(role, `insert into actions (id, league_id, period_key, type, status, idempotency_key, payload)
                  values ('evil', 'hypeseason', '2026-w06', 'add', 'proposed', 'evil', '{}')`),
      ).rejects.toThrow(/row-level security/);
      await expect(asRole(role, `insert into executor_leases (league_id, holder, acquired_at, expires_at) values ('hypeseason', 'evil', now(), now() + interval '1 day')`)).rejects.toThrow(/row-level security/);
      expect((await asRole(role, `update actions set status = 'submitted'`)).affectedRows).toBe(0);
      expect((await asRole(role, `update executor_leases set holder = 'evil'`)).affectedRows).toBe(0);
      expect((await asRole(role, `update browser_sessions set sealed = 'evil'`)).affectedRows).toBe(0);
      expect((await asRole(role, `delete from browser_sessions`)).affectedRows).toBe(0);
    }
    // The owner sees its rows unchanged.
    expect((await db.select().from(actions)).map((r) => r.status)).toEqual(["confirmed"]);
    expect((await loadBrowserSession(db, "yahoo"))?.sealed).toBe("v1.sealed");
    expect((await currentLease(db, "hypeseason"))?.holder).toBe("pc:test:1");
  });
});
