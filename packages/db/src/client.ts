/**
 * Database handles. Production uses Postgres (Supabase) over postgres-js; tests use PGlite in memory.
 * Both return a Drizzle database with the same schema, so the ledger code is identical.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite, type PgliteDatabase } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { drizzle as drizzlePostgres, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { migrate as migratePostgres } from "drizzle-orm/postgres-js/migrator";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import * as schema from "./schema";

export type Db = PgliteDatabase<typeof schema> | PostgresJsDatabase<typeof schema>;

export const MIGRATIONS_FOLDER = fileURLToPath(new URL("../drizzle", import.meta.url));

/** An in-memory Postgres with the full schema applied. Each call is a fresh, isolated database. */
export async function openMemoryDb(): Promise<{ db: PgliteDatabase<typeof schema>; close: () => Promise<void> }> {
  const client = new PGlite();
  const db = drizzlePglite(client, { schema });
  await migratePglite(db, { migrationsFolder: MIGRATIONS_FOLDER });
  return { db, close: () => client.close() };
}

/** Connect to a real Postgres (DATABASE_URL). Migrations are applied on demand, not automatically. */
export function openPostgres(url: string): { db: PostgresJsDatabase<typeof schema>; close: () => Promise<void> } {
  const client = postgres(url, { max: 4, prepare: false });
  const db = drizzlePostgres(client, { schema });
  return { db, close: () => client.end() };
}

export async function migratePostgresDb(db: PostgresJsDatabase<typeof schema>): Promise<void> {
  await migratePostgres(db, { migrationsFolder: MIGRATIONS_FOLDER });
}
