/**
 * The small tables beside the ledger that only grew (audit P-03, Dec 17 2026): nothing deleted a wake-up token once it
 * was used or had expired, or a read request once it had finished. Cleared by the worker's nightly prune. The ledger
 * itself (`actions`, `action_events`), the exceptions, the scan hits and the autopilot's journal are history and stay.
 */
import { sql } from "drizzle-orm";
import type { Db } from "./client";
import { executorWakeups, readRequests } from "./schema";

/** A used or expired wake-up token, and a finished read request, are kept this many days. */
export const SIDE_TABLE_KEEP_DAYS = 30;

const count = (res: unknown): number => (Array.isArray(res) ? res.length : ((res as { rows?: unknown[] }).rows?.length ?? 0));

/**
 * Delete the wake-up tokens used or expired over 30 days ago, and the read requests finished over 30 days ago except
 * the newest of each league, kind and target (the site's "Last read ..." line shows that one). A pending or running
 * request is never touched. Returns the rows deleted per table.
 */
export async function pruneLedgerSideTables(db: Db, now: Date = new Date()): Promise<{ executor_wakeups: number; read_requests: number }> {
  const cutoff = new Date(now.getTime() - SIDE_TABLE_KEEP_DAYS * 86_400_000).toISOString();
  const wakeups = count(
    await db.execute(sql`delete from ${executorWakeups} w where w.created_at < ${cutoff} and (w.used_at < ${cutoff} or w.expires_at < ${cutoff}) returning w.action_id`),
  );
  const reads = count(
    await db.execute(sql`
      delete from ${readRequests} r
      where r.status in ('done', 'failed') and r.finished_at < ${cutoff}
        and exists (select 1 from ${readRequests} n where n.league_id = r.league_id and n.kind = r.kind and n.target is not distinct from r.target and n.requested_at > r.requested_at)
      returning r.id`),
  );
  return { executor_wakeups: wakeups, read_requests: reads };
}
