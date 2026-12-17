import { openPostgres } from "@fa/db";

/** Seconds an unused connection is kept, and seconds a connect may take (audit R-22). */
export const WEB_IDLE_TIMEOUT_S = 20;
export const WEB_CONNECT_TIMEOUT_S = 10;

/**
 * The site's database address with its own timeouts (audit R-22, Dec 17 2026). postgres-js keeps an idle connection
 * for ever and waits 30 seconds to connect unless told otherwise, so a warm or frozen function held up to four pooler
 * clients until Vercel reaped it, and a connect that hung outlasted the function. It reads `idle_timeout` and
 * `connect_timeout` from the address's query (driver options, never sent to the server), so the site sets them there
 * and the worker's long tasks keep the driver's defaults. A value already in DATABASE_URL wins.
 */
export function webDatabaseUrl(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  if (!u.searchParams.has("idle_timeout")) u.searchParams.set("idle_timeout", String(WEB_IDLE_TIMEOUT_S));
  if (!u.searchParams.has("connect_timeout")) u.searchParams.set("connect_timeout", String(WEB_CONNECT_TIMEOUT_S));
  return u.toString();
}

let handle: ReturnType<typeof openPostgres> | undefined;
/** One connection pool per server process (Vercel functions reuse it across invocations while warm). */
export function db() {
  if (!handle) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    handle = openPostgres(webDatabaseUrl(url));
  }
  return handle.db;
}
