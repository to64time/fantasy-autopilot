/**
 * The 4 AM planner heals itself (audit R-04, Dec 22 2026). All the day's timed work is booked by one run; when it never
 * started, or finished with a league's bookings missing (a schedule download down for a minute), nothing ran it again:
 * the watchdog asked Kyle to press Run on Trigger.dev. Now `scans-dispatch` starts it again, every 30 minutes from
 * 5:15 AM Pacific, six times a day at most (a permanent error is not retried all day). A re-run books nothing twice
 * (every booking has its idempotency key) and skips what is already past. Pure here; the dispatcher triggers.
 */
import { type Db, snapshots } from "@fa/db";
import { and, eq, inArray } from "drizzle-orm";
import { localInstant, localParts } from "@fa/planner";
import { HEARTBEAT_KIND, type HeartbeatPayload, recordHeartbeat } from "./watchdog";

export const PLANNER_TASK = "daily-planner";
/** The heartbeat each retry leaves when it is started (and one more, outcome "recovered", when the day is whole again). */
export const PLANNER_RETRY_TASK = "daily-planner-retry";
/** The schedule fires up to an hour after 4:00 and the run takes a minute or two. */
export const PLANNER_RETRY_FROM = "05:15";
export const PLANNER_RETRY_EVERY_MS = 30 * 60_000;
export const PLANNER_RETRY_MAX = 6;
const RECOVERED = "recovered";

export interface PlannerBeat {
  task: string;
  at: Date;
  outcome?: string;
  errors?: HeartbeatPayload["errors"];
  /** The NFL leagues that run booked nothing for, each paused as a whole. */
  paused?: string[];
}

export type PlannerRetry =
  | { retry: false; recovered?: { tries: number; booked: number; /** Runs already past and not booked in their place (audit BUG-060). */ missed?: string[] } }
  | { retry: true; attempt: number; why: "did not run" | "finished with errors"; idempotencyKey: string };

/** Pure over today's planner and retry heartbeats (Pacific day). */
export function plannerRetry(beats: readonly PlannerBeat[], now: Date, tz: string, bookedByNewest = 0, missedByNewest: readonly string[] = []): PlannerRetry {
  const today = localParts(now, tz).date;
  if (now < localInstant(today, PLANNER_RETRY_FROM, tz)) return { retry: false };
  const runs = beats.filter((b) => b.task === PLANNER_TASK).sort((a, b) => b.at.getTime() - a.at.getTime());
  const tries = beats.filter((b) => b.task === PLANNER_RETRY_TASK && b.outcome !== RECOVERED).sort((a, b) => b.at.getTime() - a.at.getTime());
  const newest = runs[0];
  const whole = !!newest && !(newest.errors?.length);
  if (whole) {
    // Whole again after a retry: said once (the "recovered" heartbeat marks it told).
    const told = beats.some((b) => b.task === PLANNER_RETRY_TASK && b.outcome === RECOVERED);
    return tries.length && !told && newest.at >= tries[tries.length - 1]!.at ? { retry: false, recovered: { tries: tries.length, booked: bookedByNewest, ...(missedByNewest.length ? { missed: [...missedByNewest] } : {}) } } : { retry: false };
  }
  if (tries.length >= PLANNER_RETRY_MAX) return { retry: false };
  // Half an hour since the last try, and since a run that finished with errors (the platform's own second attempt first).
  const last = Math.max(tries[0]?.at.getTime() ?? 0, newest?.at.getTime() ?? 0);
  if (now.getTime() - last < PLANNER_RETRY_EVERY_MS) return { retry: false };
  const attempt = tries.length + 1;
  return { retry: true, attempt, why: newest ? "finished with errors" : "did not run", idempotencyKey: `${PLANNER_RETRY_TASK}|${today}|${attempt}` };
}

/** What a missed run is called in the "recovered" push ("the Hawks' 15:00 plan"). */
export const missedLabel = (m: { league: string; task: string; reason: string }): string => (m.task === "hawks-daily" ? `the Hawks' ${m.reason}` : `${m.league}'s ${m.reason}`);

/** Today's planner and retry heartbeats, how many runs the newest planner run booked, and the past runs it did not. */
export async function plannerBeats(db: Db, now: Date, tz: string): Promise<{ beats: PlannerBeat[]; bookedByNewest: number; missedByNewest: string[] }> {
  const rows = await db
    .select({ source: snapshots.source, at: snapshots.fetchedAt, payload: snapshots.payload })
    .from(snapshots)
    .where(and(eq(snapshots.kind, HEARTBEAT_KIND), inArray(snapshots.source, [`worker:${PLANNER_TASK}`, `worker:${PLANNER_RETRY_TASK}`]), eq(snapshots.periodKey, localParts(now, tz).date)));
  const beats = rows.map((r) => {
    const p = r.payload as HeartbeatPayload;
    return { task: p.task, at: r.at, ...(p.outcome ? { outcome: p.outcome } : {}), ...(p.errors ? { errors: p.errors } : {}), ...(p.paused?.length ? { paused: p.paused } : {}), booked: p.booked?.length ?? 0, missed: (p.missed ?? []).map(missedLabel) };
  });
  const newest = beats.filter((b) => b.task === PLANNER_TASK).sort((a, b) => b.at.getTime() - a.at.getTime())[0];
  return { beats, bookedByNewest: newest?.booked ?? 0, missedByNewest: newest?.missed ?? [] };
}

/**
 * One dispatcher pass: start the planner again when due, or say once that it recovered. `start` triggers the task with
 * the idempotency key (two passes in one slot start it once); the try is recorded only after the start was accepted.
 */
export async function healPlanner(
  db: Db,
  deps: { now: Date; tz: string; start: (idempotencyKey: string) => Promise<void>; recovered: (r: { tries: number; booked: number; missed?: string[] }) => Promise<unknown>; warn?: (message: string, data: Record<string, unknown>) => void },
): Promise<PlannerRetry> {
  const { beats, bookedByNewest, missedByNewest } = await plannerBeats(db, deps.now, deps.tz);
  const verdict = plannerRetry(beats, deps.now, deps.tz, bookedByNewest, missedByNewest);
  if (verdict.retry) {
    await deps.start(verdict.idempotencyKey);
    await recordHeartbeat(db, { task: PLANNER_RETRY_TASK, now: deps.now, tz: deps.tz, outcome: `try ${verdict.attempt} of ${PLANNER_RETRY_MAX}: the planner ${verdict.why}`, reason: verdict.why }, { warn: deps.warn });
  } else if (verdict.recovered) {
    // Marked first: a push that fails is not worth a second "recovered" every 15 minutes.
    await recordHeartbeat(db, { task: PLANNER_RETRY_TASK, now: deps.now, tz: deps.tz, outcome: RECOVERED }, { warn: deps.warn });
    await deps.recovered(verdict.recovered);
  }
  return verdict;
}

/**
 * Unpause mid-day books the day's runs (audit BUG-068, Kyle's answer by the audit's option (a), Dec 28 2026): the 4 AM
 * planner books nothing for an NFL league paused as a whole, and an Unpause after it used to take effect only the next
 * day. Pure over today's planner heartbeats: the leagues the newest planner run skipped as paused that are no longer
 * paused, and the key that starts the planner once for them (a re-run books nothing twice and skips what is past). The
 * re-run's own heartbeat no longer lists them, so the day is booked once.
 */
export function unpausedSincePlanner(beats: readonly PlannerBeat[], stillPaused: ReadonlySet<string>, now: Date, tz: string): { leagues: string[]; idempotencyKey: string } | undefined {
  const newest = beats.filter((b) => b.task === PLANNER_TASK).sort((a, b) => b.at.getTime() - a.at.getTime())[0];
  const leagues = (newest?.paused ?? []).filter((id) => !stillPaused.has(id));
  if (!newest || !leagues.length) return undefined;
  return { leagues, idempotencyKey: `${PLANNER_TASK}-unpaused|${localParts(now, tz).date}|${newest.at.toISOString()}` };
}

/**
 * One dispatcher pass: start the planner again when a league it skipped as paused today was unpaused since. `paused`
 * says whether a league is still paused as a whole (`ownLeaguePause`); `start` triggers with the key, so two passes
 * start it once. Records no retry heartbeat: this is not a failure, and the run's own heartbeat closes it.
 */
export async function rebookUnpaused(
  db: Db,
  deps: { now: Date; tz: string; paused: (leagueId: string) => Promise<boolean>; start: (idempotencyKey: string) => Promise<void> },
): Promise<{ leagues: string[] } | undefined> {
  const { beats } = await plannerBeats(db, deps.now, deps.tz);
  const skipped = [...new Set(beats.filter((b) => b.task === PLANNER_TASK).flatMap((b) => b.paused ?? []))];
  if (!skipped.length) return undefined;
  const still = new Set<string>();
  for (const id of skipped) if (await deps.paused(id)) still.add(id);
  const due = unpausedSincePlanner(beats, still, deps.now, deps.tz);
  if (!due) return undefined;
  await deps.start(due.idempotencyKey);
  return { leagues: due.leagues };
}
