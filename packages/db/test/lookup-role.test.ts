import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { describe, expect, it } from "vitest";
// The repo's hook on Supabase's execute_sql (audit S-01): plain JavaScript, so Claude Code can run it with no build.
// @ts-expect-error no types for the hook file
import { LOOKUP_TIMEOUT, isRead, lookupSql } from "../../../.claude/hooks/sql-guard.mjs";
import { MIGRATIONS_FOLDER } from "../src/migrate";
import * as schema from "../src/schema";

/**
 * The lookups' read-only login and the app login's time limits (migration 0021; Kyle, Dec 21 2026, "do all 4": "a
 * read-only login for lookups and a time limit on slow commands"). The databases here are set up as Supabase's is:
 * Supabase's `postgres`, which the app, the migrations and the connector sign in as, is not a superuser; it may create
 * roles, reads past row-level security and may grant pg_read_all_data and pg_monitor (read from the live database,
 * Dec 22 2026).
 */
const MIGRATION_0021 = readFileSync(join(MIGRATIONS_FOLDER, "0021_lookup_role_and_time_limits.sql"), "utf8");
const TIMEOUTS = ["statement_timeout=60s", "lock_timeout=30s", "idle_in_transaction_session_timeout=60s"];

/** A fresh database whose migrations run as `login`, signed in as it (session_user, as through the pooler). */
async function databaseAs(login: "supa" | "plain"): Promise<PGlite> {
  const client = new PGlite();
  await client.exec(`
    create role supa login nosuperuser createrole bypassrls;
    create role plain login nosuperuser;
    grant pg_read_all_data, pg_monitor to supa with admin option;
    grant create on database postgres to supa, plain;
    grant all on schema public to supa, plain;
    set session authorization ${login};
  `);
  await migrate(drizzle(client, { schema }), { migrationsFolder: MIGRATIONS_FOLDER });
  await client.exec(`insert into leagues (id, name, sport, platform) values ('hawks', 'Atlanta Hawks', 'nba', 'fantrax')`);
  return client;
}

/** A read as the guard runs it, the way Supabase's query endpoint does: one simple query, the last statement's rows. */
async function lookup<T>(client: PGlite, read: string): Promise<T[]> {
  const results = await client.exec(lookupSql(read));
  return results.at(-1)!.rows as T[];
}

const roleSettings = async (client: PGlite, role: string) =>
  (await client.query<{ setconfig: string[] }>(`select s.setconfig from pg_db_role_setting s join pg_roles r on r.oid = s.setrole where r.rolname = $1`, [role])).rows[0]?.setconfig ?? [];

describe("the lookups' read-only login (migration 0021)", () => {
  it("is made by Supabase's kind of owner: no password, no sign-in, reads everything, the owner may switch to it", async () => {
    const client = await databaseAs("supa");
    const [role] = (
      await client.query<{ canlogin: boolean; bypass: boolean; superuser: boolean; createrole: boolean }>(
        `select rolcanlogin as canlogin, rolbypassrls as bypass, rolsuper as superuser, rolcreaterole as createrole from pg_roles where rolname = 'fa_lookup'`,
      )
    ).rows;
    expect(role).toEqual({ canlogin: false, bypass: true, superuser: false, createrole: false });
    const member = async (r: string, m: string, how: string) =>
      (await client.query<{ ok: boolean }>(`select pg_has_role($2, $1, $3) as ok`, [r, m, how])).rows[0]?.ok;
    expect(await member("pg_read_all_data", "fa_lookup", "USAGE")).toBe(true);
    expect(await member("pg_monitor", "fa_lookup", "USAGE")).toBe(true);
    expect(await member("pg_write_all_data", "fa_lookup", "MEMBER")).toBe(false);
    expect(await member("fa_lookup", "supa", "SET")).toBe(true);
    // The owner gains nothing from it.
    const inherit = await client.query<{ n: number }>(
      `select count(*)::int as n from pg_auth_members a join pg_roles r on r.oid = a.roleid join pg_roles m on m.oid = a.member where r.rolname = 'fa_lookup' and m.rolname = 'supa' and a.inherit_option`,
    );
    expect(inherit.rows[0]?.n).toBe(0);
    await client.close();
  });

  it("runs a lookup read-only, as fa_lookup, under the time limit, and only for that statement", async () => {
    const client = await databaseAs("supa");
    const [row] = await lookup<{ u: string; ro: string; st: string; n: number }>(
      client,
      "select current_user as u, current_setting('transaction_read_only') as ro, current_setting('statement_timeout') as st, count(*)::int as n from leagues -- a lookup",
    );
    // Every table has row-level security on and no policies: fa_lookup still sees the row.
    expect(row).toEqual({ u: "fa_lookup", ro: "on", st: LOOKUP_TIMEOUT, n: 1 });
    const after = await client.query<{ u: string; ro: string }>(`select current_user as u, current_setting('transaction_read_only') as ro`);
    expect(after.rows[0]).toEqual({ u: "supa", ro: "off" });
    await client.close();
  });

  it("returns rows from the read alone, so a read that finds nothing comes back empty", async () => {
    // Supabase's endpoint answers with the last result that has rows (Dec 22 2026): nothing before the read may have any.
    const client = await databaseAs("supa");
    const results = await client.exec(lookupSql("select id from leagues where id = 'nobody'"));
    expect(results.every((r) => r.rows.length === 0)).toBe(true);
    const found = await client.exec(lookupSql("select id from leagues"));
    expect(found.map((r) => r.rows.length)).toEqual([0, 0, 0, 1]);
    await client.close();
  });

  it("changes nothing even for a statement the guard took for a read", async () => {
    const client = await databaseAs("supa");
    await client.exec(`create function rename_league() returns int language sql as $$ update leagues set name = 'changed' returning 1 $$`);
    // A function that writes looks like a read to the guard's words.
    expect(isRead("select rename_league()")).toBe(true);
    await expect(lookup(client, "select rename_league()")).rejects.toThrow(/read-only transaction/);
    // The guard asks for this one; run as a lookup anyway, it is refused too.
    await expect(lookup(client, "select 1 from leagues limit 0 for update")).rejects.toThrow(/read-only transaction/);
    // The second wall: as fa_lookup, even outside a read-only transaction, a write is refused.
    await expect(client.exec(`begin; set local role fa_lookup; update leagues set name = 'changed';`)).rejects.toThrow(/permission denied/);
    await client.exec("rollback");
    const names = await client.query<{ name: string; u: string }>(`select name, current_user as u from leagues`);
    expect(names.rows).toEqual([{ name: "Atlanta Hawks", u: "supa" }]);
    await client.close();
  });

  it("can run again with nothing to change, and gives the owner's login its time limits", async () => {
    const client = await databaseAs("supa");
    for (const statement of MIGRATION_0021.split("--> statement-breakpoint")) await client.exec(statement);
    expect(await roleSettings(client, "supa")).toEqual(TIMEOUTS);
    const grants = await client.query<{ n: number }>(
      `select count(*)::int as n from pg_auth_members a join pg_roles m on m.oid = a.member where m.rolname = 'fa_lookup'`,
    );
    expect(grants.rows[0]?.n).toBe(2);
    await client.close();
  });

  it("is skipped for an owner that may not make it, and that owner's lookups still run read-only", async () => {
    const client = await databaseAs("plain");
    expect((await client.query(`select 1 from pg_roles where rolname = 'fa_lookup'`)).rows).toEqual([]);
    expect(await roleSettings(client, "plain")).toEqual(TIMEOUTS);
    const [row] = await lookup<{ u: string; ro: string }>(client, "select current_user as u, current_setting('transaction_read_only') as ro");
    expect(row).toEqual({ u: "plain", ro: "on" });
    await expect(lookup(client, "select 1 from leagues limit 0 for update")).rejects.toThrow(/read-only transaction/);
    await client.close();
  });
});
