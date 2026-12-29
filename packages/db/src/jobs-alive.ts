/**
 * Are the scheduled jobs alive? (audit R-03, Dec 22 2026.) Every check that could notice a dead system ran on the
 * system that would be dead: the watchdog and the database-down push both live in `scans-dispatch` on Trigger.dev. So
 * that task leaves a heartbeat each pass (every 15 minutes), and the site, which runs on Vercel, reads it: a red chip on
 * every page when it is old, and a push from the site's own daily checks (`/api/cron/jobs-alive`).
 *
 * The heartbeat is a `job-heartbeat` snapshot like every job's (source `worker:scans-dispatch`), pruned with them.
 */
import { and, desc, eq, isNull } from "drizzle-orm";
import type { Db } from "./client";
import { exceptions, notifications, snapshots } from "./schema";

export const DISPATCH_TASK = "scans-dispatch";
/** The site's notice that the jobs are not running: never holds a league (`NEVER_BLOCKS`). */
export const JOBS_STOPPED_KIND = "jobs-stopped";
const HEARTBEAT_KIND = "job-heartbeat";

/** The dispatcher runs every 15 minutes: three missed passes is "late" on the site. */
export const JOBS_LATE_MS = 45 * 60_000;
/** Four missed passes: the site tells Kyle. Generous on purpose (a slow database, a deploy in progress). */
export const JOBS_STOPPED_MS = 60 * 60_000;

export type JobsAlive = { state: "unknown" } | { state: "ok" | "late" | "stopped"; lastBeat: Date; ageMs: number };

/** Pure: the state from the newest heartbeat. None on record (before the first deploy that writes one): unknown. */
export function jobsAlive(lastBeat: Date | null | undefined, now: Date): JobsAlive {
  if (!lastBeat) return { state: "unknown" };
  const ageMs = now.getTime() - lastBeat.getTime();
  return { state: ageMs > JOBS_STOPPED_MS ? "stopped" : ageMs > JOBS_LATE_MS ? "late" : "ok", lastBeat, ageMs };
}

/** When `scans-dispatch` last finished a pass. */
export async function newestDispatchBeat(db: Db): Promise<Date | null> {
  const [row] = await db
    .select({ at: snapshots.fetchedAt })
    .from(snapshots)
    .where(and(eq(snapshots.kind, HEARTBEAT_KIND), eq(snapshots.source, `worker:${DISPATCH_TASK}`)))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  return row?.at ?? null;
}

/**
 * The jobs are running again: the site's open "the jobs stopped" notices close. Called by the dispatcher each pass. A
 * "jobs stopped" push the site could not ring stays in the inbox and is never rung later (audit Dec 27 2026, BUG-066):
 * the worker's sweep of failed rings would send it on Slack exactly when the jobs are back, so it would be false.
 */
export async function closeJobsStopped(db: Db, now: Date): Promise<number> {
  const closed = await db
    .update(exceptions)
    .set({ status: "resolved", resolvedAt: now, resolution: "The jobs are running again." })
    .where(and(eq(exceptions.kind, JOBS_STOPPED_KIND), eq(exceptions.status, "open"), isNull(exceptions.leagueId)))
    .returning();
  await db
    .update(notifications)
    .set({ delivery: "inbox" })
    .where(and(eq(notifications.kind, JOBS_STOPPED_KIND), eq(notifications.delivery, "ring"), isNull(notifications.sentAt)));
  return closed.length;
}
