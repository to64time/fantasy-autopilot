import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite, type PgliteDatabase } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { MIGRATIONS_FOLDER } from "./migrate";
import * as schema from "./schema";

/**
 * The migrated schema as a data directory, made once per test process: booting a new PGlite runs initdb (about 1.4 s,
 * 2.5-3 s with the suites in parallel), while one loaded from this copy opens in about 0.3 s. Most of the suite's time
 * was these boots (CI, Nov 22 2026).
 */
let migrated: Promise<Blob | File> | undefined;
function migratedDataDir(): Promise<Blob | File> {
  migrated ??= (async () => {
    const client = new PGlite();
    await migratePglite(drizzlePglite(client, { schema }), { migrationsFolder: MIGRATIONS_FOLDER });
    const dump = await client.dumpDataDir("none");
    await client.close();
    return dump;
  })();
  return migrated;
}

/** An in-memory Postgres with the full schema applied. Each call is a fresh, isolated database. */
export async function openMemoryDb(): Promise<{ db: PgliteDatabase<typeof schema>; close: () => Promise<void> }> {
  const client = new PGlite({ loadDataDir: await migratedDataDir() });
  const db = drizzlePglite(client, { schema });
  return { db, close: () => client.close() };
}
