import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { type Logger, eq } from "drizzle-orm";
import { drizzle as drizzlePglite, type PgliteDatabase } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import type { Db } from "./client";
import { MIGRATIONS_FOLDER } from "./migrate";
import * as schema from "./schema";

/**
 * The migrated schema as a data directory: booting a new PGlite runs initdb (about 1.4 s, 2.5-3 s with the suites in
 * parallel) and then every migration, while one loaded from this copy opens in about 0.3 s. Most of the suite's time
 * was these boots (CI, Nov 22 2026).
 *
 * It is built once per test RUN, not once per test file (audit O-09, Dec 17 2026): vitest gives every test file its own
 * module registry, so the module variable below was filled again by each of the 80 files that open a database. The
 * copy is now also kept as a file in the system's temp folder, named by a hash of everything it is built from (the
 * journal, every migration's SQL, the PGlite version), written under a temporary name and renamed into place.
 * `vitest.global-setup.ts` builds it before the workers start; a file whose tests run without that setup builds it
 * itself. Nothing about isolation changes: every `openMemoryDb()` still loads its own fresh database from the copy,
 * and a changed or added migration changes the hash, so a stale copy is never read. `FA_TEST_PGDATA_CACHE=off` turns
 * the file off.
 */
let migrated: Promise<Blob | File> | undefined;

/** The hash the cached copy is named by: the journal, each migration's SQL and the PGlite version. */
export function migratedCacheKey(folder: string = MIGRATIONS_FOLDER): string {
  const h = createHash("sha256");
  h.update(readFileSync(join(folder, "meta", "_journal.json")));
  for (const f of readdirSync(folder).filter((x) => x.endsWith(".sql")).sort()) {
    h.update(`\n--${f}\n`);
    h.update(readFileSync(join(folder, f)));
  }
  try {
    h.update(readFileSync(new URL("../node_modules/@electric-sql/pglite/package.json", import.meta.url)));
  } catch {
    // Not found under this package (a hoisted install): the migrations alone name the copy.
  }
  return h.digest("hex").slice(0, 24);
}

export function migratedCachePath(folder: string = MIGRATIONS_FOLDER): string {
  return join(tmpdir(), "fa-pglite-cache", `migrated-${migratedCacheKey(folder)}.tar`);
}

async function buildMigratedDataDir(): Promise<Blob | File> {
  const client = new PGlite();
  await migratePglite(drizzlePglite(client, { schema }), { migrationsFolder: MIGRATIONS_FOLDER });
  const dump = await client.dumpDataDir("none");
  await client.close();
  return dump;
}

/**
 * Build the migrated copy and keep it as a file, unless it is there already; returns its path (undefined with the
 * cache off, or when the temp folder cannot be written: the tests then build their own, as before).
 */
export async function ensureMigratedDataDirFile(): Promise<string | undefined> {
  if (process.env.FA_TEST_PGDATA_CACHE === "off") return undefined;
  const path = migratedCachePath();
  if (existsSync(path)) return path;
  try {
    const dump = await buildMigratedDataDir();
    mkdirSync(join(path, ".."), { recursive: true });
    // Written beside it and renamed: another process never reads half a file, and two that build at once both end whole.
    const partial = `${path}.${process.pid}.${randomUUID()}.partial`;
    writeFileSync(partial, Buffer.from(await dump.arrayBuffer()));
    renameSync(partial, path);
    pruneOldCopies(path);
    return path;
  } catch {
    return undefined;
  }
}

/** Copies of earlier migration sets (about 40 MB each) are removed once a week old; never the one just written. */
function pruneOldCopies(keep: string): void {
  const dir = join(keep, "..");
  for (const f of readdirSync(dir)) {
    const full = join(dir, f);
    try {
      if (full !== keep && Date.now() - statSync(full).mtimeMs > 7 * 86_400_000) rmSync(full, { force: true });
    } catch {
      // Another process removed it first.
    }
  }
}

function migratedDataDir(): Promise<Blob | File> {
  migrated ??= (async () => {
    const path = await ensureMigratedDataDirFile();
    if (path) {
      try {
        const bytes = readFileSync(path);
        if (bytes.length) return new Blob([bytes]);
      } catch {
        // Gone or unreadable since: build one in memory.
      }
    }
    return buildMigratedDataDir();
  })();
  return migrated;
}

export interface MemoryDbOptions {
  /**
   * Called with every statement drizzle sends, in order (the race-guard tests read the SQL a function issues: PGlite is
   * one connection and cannot run two transactions at once, audit H-04).
   */
  onQuery?: (query: string, params: unknown[]) => void;
}

/** An in-memory Postgres with the full schema applied. Each call is a fresh, isolated database. */
export async function openMemoryDb(opts: MemoryDbOptions = {}): Promise<{ db: PgliteDatabase<typeof schema>; close: () => Promise<void> }> {
  let client: PGlite;
  try {
    client = new PGlite({ loadDataDir: await migratedDataDir() });
    await client.waitReady;
  } catch {
    // A cached copy this PGlite cannot load: one built here, in memory, for the rest of this file's tests.
    migrated = buildMigratedDataDir();
    client = new PGlite({ loadDataDir: await migrated });
  }
  const logger: Logger | undefined = opts.onQuery ? { logQuery: (query, params) => opts.onQuery!(query, params) } : undefined;
  const db = drizzlePglite(client, { schema, ...(logger ? { logger } : {}) });
  return { db, close: () => client.close() };
}

/** The steps from `proposed` to each status, along the ledger's lifecycle (@fa/core ACTION_TRANSITIONS). */
const STEPS_TO: Readonly<Record<schema.Action["status"], readonly schema.Action["status"][]>> = {
  proposed: [],
  awaiting_approval: ["awaiting_approval"],
  alerted: ["alerted"],
  submitted: ["submitted"],
  confirmed: ["submitted", "confirmed"],
  failed: ["submitted", "failed"],
  expired: ["expired"],
  cancelled: ["cancelled"],
  reported_done: ["alerted", "reported_done"],
};

/**
 * A test's ledger rows in any status (audit B-06: the database refuses a move created in any status but `proposed`,
 * migration 0022). Each row is inserted `proposed` with no platform reference, as the ledger writes it, then moved
 * along the lifecycle to its status; a confirmed row gets the platform reference it names, else `test:<id>`. Like the
 * bare insert it replaces, it writes no events. Returns the rows as stored.
 */
export async function insertActions(db: Db, rows: ReadonlyArray<typeof schema.actions.$inferInsert>): Promise<schema.Action[]> {
  const out: schema.Action[] = [];
  for (const r of rows) {
    const status = r.status ?? "proposed";
    const [row] = await db.insert(schema.actions).values({ ...r, status: "proposed", platformRef: null }).returning();
    const steps = STEPS_TO[status];
    for (const [i, to] of steps.entries()) {
      const last = i === steps.length - 1;
      await db
        .update(schema.actions)
        .set({ status: to, ...(last && (r.platformRef || to === "confirmed") ? { platformRef: r.platformRef ?? `test:${row!.id}` } : {}) })
        .where(eq(schema.actions.id, row!.id));
    }
    out.push((await db.select().from(schema.actions).where(eq(schema.actions.id, row!.id)))[0]!);
  }
  return out;
}
