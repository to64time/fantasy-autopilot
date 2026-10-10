import { openPostgres } from "@fa/db";

let handle: ReturnType<typeof openPostgres> | undefined;
/** One connection pool per server process (Vercel functions reuse it across invocations while warm). */
export function db() {
  if (!handle) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    handle = openPostgres(url);
  }
  return handle.db;
}
