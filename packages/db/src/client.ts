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

/** Seconds an unused connection is kept, and seconds a connect may take, unless the address says otherwise (audit R-11). */
export const DB_IDLE_TIMEOUT_S = 30;
export const DB_CONNECT_TIMEOUT_S = 15;

/**
 * The driver's timeouts for an address (audit R-11): postgres-js keeps an idle connection for ever and waits 30
 * seconds to connect unless told otherwise. A value in the address's query (`idle_timeout`, `connect_timeout`: driver
 * options, never sent to the server; the site sets its own, apps/web/lib/db.ts) wins. An idle connection closed here
 * is opened again by the next query, so a task that waits minutes on a browser between two queries loses nothing.
 * The server-side limits on waits are set per transaction (`boundWaits` in ./locks), which works through a pooler,
 * and on the login itself (migration 0021: 60 s a statement, 30 s for a lock, 60 s for a transaction left open).
 */
export function driverTimeouts(url: string): { idle_timeout?: number; connect_timeout?: number } {
  let query: URLSearchParams;
  try {
    query = new URL(url).searchParams;
  } catch {
    query = new URLSearchParams();
  }
  return { ...(query.has("idle_timeout") ? {} : { idle_timeout: DB_IDLE_TIMEOUT_S }), ...(query.has("connect_timeout") ? {} : { connect_timeout: DB_CONNECT_TIMEOUT_S }) };
}

/** Connect to a real Postgres (DATABASE_URL). Migrations are applied by `migratePostgresDb`, not automatically. */
export function openPostgres(url: string): { db: PostgresJsDatabase<typeof schema>; close: () => Promise<void> } {
  const client = postgres(url, { max: 4, prepare: false, ...driverTimeouts(url) });
  const db = drizzlePostgres(client, { schema });
  return { db, close: () => client.end() };
}
