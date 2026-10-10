/**
 * Production database handle: Postgres (Supabase) over postgres-js. Nothing here touches the
 * filesystem, so the web app can bundle it. Migrations and the in-memory test database live in
 * ./migrate and ./testing (subpath exports), which know where the SQL files are.
 */
import { drizzle as drizzlePostgres, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { PgliteDatabase } from "drizzle-orm/pglite";
import postgres from "postgres";
import * as schema from "./schema";

export type Db = PgliteDatabase<typeof schema> | PostgresJsDatabase<typeof schema>;

/** Connect to a real Postgres (DATABASE_URL). Migrations are applied by `migratePostgresDb`, not automatically. */
export function openPostgres(url: string): { db: PostgresJsDatabase<typeof schema>; close: () => Promise<void> } {
  const client = postgres(url, { max: 4, prepare: false });
  const db = drizzlePostgres(client, { schema });
  return { db, close: () => client.end() };
}
