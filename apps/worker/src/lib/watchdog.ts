/**
 * The watchdog (audit BUG-080, Nov 2026): nothing used to tell Kyle when a job did not run. If the 4 AM planner failed,
 * that day's T-90s, lock checks and waiver run were never booked, and the lock check that would have noticed was one of
 * them; a failed 9 AM Hawks run never booked its pre-tip run; the nightly league sweep logged its errors and stopped.
 *
 * Each watched job records a heartbeat when it finishes (a `job-heartbeat` snapshot, whatever it decided: planned, held,
 * skipped). A run that throws records none. The planner's heartbeat carries what it booked. `scans-dispatch`, every 15
 * minutes (no extra schedule: the free plan's 10 are nearly spent), compares them:
 *   - no planner heartbeat for today by 5:30 AM PT (the 4 AM cron fires up to an hour late);
 *   - an error the planner caught while booking (a league's runs not booked);
 *   - a booked plan run (`plan-and-alert`, `hawks-daily`) with no heartbeat of its own (same task, league and reason)
 *     from 5 minutes before its time to an hour after, checked from 30 minutes after it for 6 hours;
 *   - an NBA league in season (a Hawks plan in the last 48 hours) with no `hawks-league` map in 30 hours;
 *   - an NFL league in season (an NFL plan run in the last 8 days) that imports its rosters (`roster-import`, the PC
 *     executor's `run --loop`) with no import in 24 hours (model review, Dec 6 2026: no import landed from Nov 2 to Nov 19,
 *     so the planner ran on old rosters and Yahoo's projections were days old for two weeks; nobody was told).
 * Each gap is a non-blocking `job-missed` exception (on the to-do; never holds a league) and one warning push when it
 * is new; the exception's message carries the day or the slot, so the same gap is told once, also after Kyle clears it
 * (one cleared in the last three days counts). Exceptions of this kind older than three days are closed, so the to-do
 * does not fill with history.
 */
import { type Db, exceptions, openPostgres, raiseException, resolveException, snapshots } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import { localInstant, localParts } from "@fa/planner";
import { and, desc, eq, gte, lt } from "drizzle-orm";

export const HEARTBEAT_KIND = "job-heartbeat";
export const JOB_MISSED = "job-missed";
/** The jobs whose runs the watchdog checks; others may record heartbeats too. */
export const WATCHED_RUNS = ["plan-and-alert", "hawks-daily"] as const;
/** Tuesday's 6 AM grade-week is late when it has not finished by this Pacific time (the schedule fires up to an hour late). */
export const GRADE_WEEK_DUE = "08:30";
/** The 4 AM planner is late when it has not finished by this Pacific time. */
export const PLANNER_DUE = "05:30";
/** A booked run is late when it has not finished this long after its time … */
export const RUN_GRACE_MS = 30 * 60_000;
/** … and its heartbeat counts when it is this close to the booked time. */
export const RUN_EARLY_MS = 5 * 60_000;
export const RUN_LATE_MS = 60 * 60_000;
/** Booked runs older than this are no longer checked (one gap is told once, while it is news). */
export const RUN_LOOKBACK_MS = 6 * 3_600_000;
/** The nightly league map is missing when the newest is older than this. */
export const SWEEP_MAX_AGE_MS = 30 * 3_600_000;
/** An NFL league's newest roster import is stale when older than this. */
export const ROSTER_IMPORT_MAX_AGE_MS = 24 * 3_600_000;
/** An NBA league is in season when a Hawks plan run finished within this long. */
export const IN_SEASON_MS = 48 * 3_600_000;
/** Watchdog exceptions older than this are closed. */
export const CLOSE_AFTER_MS = 3 * 86_400_000;

/** One run the planner booked: its league ("all" for a run that serves every league), task, time and reason. */
export interface BookedRun {
  league: string;
  task: string;
  at: string;
  reason: string;
}

export interface HeartbeatPayload {
  task: string;
  reason?: string;
  /** What the run did, in a word ("planned", "held", "skipped: paused", …). */
  outcome?: string;
  /** The planner's bookings. */
  booked?: BookedRun[];
  /** Errors the run caught and carried on past (the planner's per-league bookings). */
  errors?: Array<{ league?: string; message: string }>;
}

/** Record that a job finished. Never throws: a heartbeat lost is a false alarm at worst. */
export async function recordHeartbeat(
  db: Db,
  input: HeartbeatPayload & { leagueId?: string | null; now: Date; tz: string },
  opts: { warn?: (message: string, data: Record<string, unknown>) => void } = {},
): Promise<void> {
  const { leagueId, now, tz, ...payload } = input;
  try {
    await saveSnapshot(db, { ...(leagueId ? { leagueId } : {}), source: `worker:${payload.task}`, kind: HEARTBEAT_KIND, periodKey: localParts(now, tz).date, fetchedAt: now, payload });
  } catch (e) {
    opts.warn?.("heartbeat not recorded", { task: payload.task, error: (e as Error).message });
  }
}

export interface Gap {
  leagueId: string | null;
  title: string;
  /** Unique per gap (it carries the day or the slot): the exception's dedupe key. */
  message: string;
  /**
   * When it matters by, so the push rings in the quiet hours (11 PM-7 AM PT) when it cannot wait for 7 AM (audit, Nov
   * 24: a London Sunday's lineup locks at 6:30 AM PT). Absent: held to 7 AM like any warning.
   */
  dueBy?: Date;
}

/**
 * The planner's gaps ring at once on a Sunday (Pacific): the NFL's international games (London, Germany) kick off at
 * 6:30 AM PT on Sundays, and without the planner their T-90 and lock check were never booked. Another day they wait.
 */
const plannerDue = (now: Date, tz: string): Date | undefined => (new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short" }).format(now) === "Sun" ? now : undefined);

const clock = (d: Date, tz: string) => new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(d);
const taskLabel = (task: string) => (task === "hawks-daily" ? "Hawks plan" : task === "plan-and-alert" ? "NFL plan" : task);

/** What should have run and did not, as of `now`. Pure over the database's snapshots. */
export async function watchdogGaps(db: Db, now: Date, tz: string): Promise<Gap[]> {
  const today = localParts(now, tz).date;
  const since = new Date(now.getTime() - 2 * 86_400_000);
  const beats = (await db.select().from(snapshots).where(and(eq(snapshots.kind, HEARTBEAT_KIND), gte(snapshots.fetchedAt, since)))).map((s) => ({
    leagueId: s.leagueId,
    periodKey: s.periodKey,
    at: s.fetchedAt,
    payload: s.payload as HeartbeatPayload,
  }));
  const gaps: Gap[] = [];

  const planner = beats.filter((b) => b.payload.task === "daily-planner" && b.periodKey === today);
  if (!planner.length && now >= localInstant(today, PLANNER_DUE, tz)) {
    const due = plannerDue(now, tz);
    gaps.push({
      leagueId: null,
      title: "The 4 AM planner did not run",
      message: `daily-planner did not finish on ${today}: today's plan runs, lock checks and waiver run were not booked. Start it again on Trigger.dev (it books nothing twice).`,
      ...(due ? { dueBy: due } : {}),
    });
  }
  // Errors from the newest planner run only: a retry that booked everything clears them.
  const newestPlanner = [...planner].sort((a, b) => b.at.getTime() - a.at.getTime())[0];
  for (const p of newestPlanner ? [newestPlanner] : []) {
    for (const e of p.payload.errors ?? []) {
      const due = plannerDue(now, tz);
      gaps.push({ leagueId: e.league ?? null, title: "The 4 AM planner hit an error", message: `daily-planner on ${today}${e.league ? ` (${e.league})` : ""}: ${e.message}`, ...(due ? { dueBy: due } : {}) });
    }
  }

  const seen = new Set<string>();
  // The planner's bookings of today, and the bookings any other job recorded (the Hawks plan books its own pre-tip
  // run: audit, Dec 1 2026). The six-hour lookback below bounds the others.
  const bookers = [...planner, ...beats.filter((b) => b.payload.task !== "daily-planner")];
  for (const b of bookers.flatMap((p) => p.payload.booked ?? [])) {
    if (!(WATCHED_RUNS as readonly string[]).includes(b.task)) continue;
    const key = `${b.league}|${b.task}|${b.at}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const at = new Date(b.at);
    const age = now.getTime() - at.getTime();
    if (age < RUN_GRACE_MS || age > RUN_LOOKBACK_MS) continue;
    // The run's own heartbeat: the same reason too (audit BUG-164: a Sunday's second T-90, or a Hawks pre-tip run,
    // finishing within the hour used to stand in for a run that failed). Each booked run passes its reason to the job,
    // and `withHeartbeat` records it.
    const ran = beats.some(
      (h) =>
        h.payload.task === b.task &&
        h.payload.reason === b.reason &&
        (b.league === "all" || h.leagueId === b.league) &&
        h.at.getTime() >= at.getTime() - RUN_EARLY_MS &&
        h.at.getTime() <= at.getTime() + RUN_LATE_MS,
    );
    if (!ran) {
      gaps.push({
        leagueId: b.league === "all" ? null : b.league,
        title: `${taskLabel(b.task)}: a run did not finish`,
        message: `${taskLabel(b.task)} "${b.reason}" booked for ${clock(at, tz)} PT on ${localParts(at, tz).date} did not finish (no heartbeat).`,
        // A run is booked inside the quiet hours only for an early lock (a London Sunday's T-90, an early tip-off):
        // the warning cannot wait for 7 AM.
        dueBy: at,
      });
    }
  }

  // Tuesday's grade-week (the scorecard, the expiry of the finished week's open moves, the week's trade values): told
  // when an NFL league planned within eight days and no run has finished by 8:30 AM PT (audit, Dec 1 2026).
  if (new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short" }).format(now) === "Tue" && now >= localInstant(today, GRADE_WEEK_DUE, tz) && !beats.some((b) => b.payload.task === "grade-week" && b.periodKey === today)) {
    const inSeason = await db
      .select({ at: snapshots.fetchedAt })
      .from(snapshots)
      .where(and(eq(snapshots.kind, HEARTBEAT_KIND), eq(snapshots.source, "worker:plan-and-alert"), gte(snapshots.fetchedAt, new Date(now.getTime() - 8 * 86_400_000))))
      .limit(1);
    if (inSeason.length) gaps.push({ leagueId: null, title: "Tuesday's scorecard did not run", message: `grade-week did not finish on ${today}: no scorecard, last week's open moves not expired, the Trades page on last week's values. Start it again on Trigger.dev (a graded week is not graded twice).` });
  }

  // The nightly league map, for an NBA league in season.
  const nbaLeagues = new Set(beats.filter((b) => b.payload.task === "hawks-daily" && b.leagueId && now.getTime() - b.at.getTime() <= IN_SEASON_MS).map((b) => b.leagueId!));
  for (const leagueId of nbaLeagues) {
    const maps = await db
      .select({ at: snapshots.fetchedAt })
      .from(snapshots)
      .where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, "hawks-league"), gte(snapshots.fetchedAt, new Date(now.getTime() - SWEEP_MAX_AGE_MS))))
      .limit(1);
    if (!maps.length) {
      gaps.push({ leagueId, title: "The nightly league map did not run", message: `No league map (hawks-league) in the 30 hours before ${today}: the map, the trade ideas, the brainstorm and the free agents are a night old or more.` });
    }
  }
  // The NFL roster imports (Yahoo's pages read by the PC executor): told once per stale stretch and league.
  const nflPlans = await db
    .select({ leagueId: snapshots.leagueId })
    .from(snapshots)
    .where(and(eq(snapshots.kind, HEARTBEAT_KIND), eq(snapshots.source, "worker:plan-and-alert"), gte(snapshots.fetchedAt, new Date(now.getTime() - 8 * 86_400_000))));
  for (const leagueId of new Set(nflPlans.map((r) => r.leagueId).filter((l): l is string => !!l))) {
    const [newest] = await db
      .select({ at: snapshots.fetchedAt })
      .from(snapshots)
      .where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, "roster-import")))
      .orderBy(desc(snapshots.fetchedAt))
      .limit(1);
    // A league that never imported its rosters is not watched here (nothing to go stale).
    if (!newest || now.getTime() - newest.at.getTime() <= ROSTER_IMPORT_MAX_AGE_MS) continue;
    // The message names the newest import (not the age), so one stale stretch is one exception and one push.
    const due = plannerDue(now, tz);
    gaps.push({
      leagueId,
      title: "No Yahoo roster import in 24 hours",
      message: `${leagueId}: no roster import since ${clock(newest.at, tz)} PT on ${localParts(newest.at, tz).date}. The plans run on old rosters and Yahoo's projections go stale. Check the PC executor loop (Task Scheduler: "Fantasy Autopilot - Yahoo executor loop") or Yahoo's sign-in.`,
      ...(due ? { dueBy: due } : {}),
    });
  }
  return gaps;
}

/** One watchdog pass: raise each new gap as a `job-missed` exception and tell Kyle once; close old ones. */
export async function runWatchdog(
  db: Db,
  deps: { now: Date; tz: string; notify: (gap: Gap) => Promise<unknown>; warn?: (message: string, data: Record<string, unknown>) => void },
): Promise<{ gaps: number; raised: number }> {
  const gaps = await watchdogGaps(db, deps.now, deps.tz);
  let raised = 0;
  for (const g of gaps) {
    // Stamped with the pass's own clock, the one the three-day close below compares against (a test's simulated days
    // met the database's wall clock here, and the close broke once the real date passed the test's). A gap Kyle cleared
    // counts as told for the same three days (audit BUG-165): the gap is recomputed every pass, and it used to come back
    // as a new exception and a new push every 15 minutes until midnight, or for six hours after a booked run.
    const r = await raiseException(db, { ...(g.leagueId ? { leagueId: g.leagueId } : {}), kind: JOB_MISSED, message: g.message, blocks: false, at: deps.now, dedupeSince: new Date(deps.now.getTime() - CLOSE_AFTER_MS) });
    if (!r.created) continue;
    raised += 1;
    await deps.notify(g).catch((e: unknown) => deps.warn?.("watchdog push failed; the exception is on the to-do", { error: (e as Error).message }));
  }
  const old = await db
    .select({ id: exceptions.id })
    .from(exceptions)
    .where(and(eq(exceptions.kind, JOB_MISSED), eq(exceptions.status, "open"), lt(exceptions.createdAt, new Date(deps.now.getTime() - CLOSE_AFTER_MS))));
  for (const e of old) await resolveException(db, e.id, "closed by the watchdog after three days");
  return { gaps: gaps.length, raised };
}

/** A word for what a run returned: "skipped: <why>" when it says it skipped, else "done". */
export function outcomeOf(out: unknown): string {
  if (out && typeof out === "object" && "skipped" in out) return `skipped: ${String((out as { skipped: unknown }).skipped)}`;
  return "done";
}

/**
 * Run a watched job and record its heartbeat once it returns (a throw records none, which is what the watchdog looks
 * for). The heartbeat has its own short connection, so it is written after the job's own connection is closed.
 */
export async function withHeartbeat<T>(
  job: { task: string; leagueId: string | null; reason?: string; databaseUrl: string; tz: string; warn?: (message: string, data: Record<string, unknown>) => void },
  run: () => Promise<T>,
): Promise<T> {
  const out = await run();
  try {
    const { db, close } = openPostgres(job.databaseUrl);
    try {
      await recordHeartbeat(db, { task: job.task, leagueId: job.leagueId, reason: job.reason, outcome: outcomeOf(out), now: new Date(), tz: job.tz }, { warn: job.warn });
    } finally {
      await close();
    }
  } catch (e) {
    job.warn?.("heartbeat not recorded", { task: job.task, error: (e as Error).message });
  }
  return out;
}
