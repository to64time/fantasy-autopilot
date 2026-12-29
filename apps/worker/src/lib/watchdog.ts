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
 *     so the planner ran on old rosters and Yahoo's projections were days old for two weeks; nobody was told);
 *   - a booked Gwinnett lineup run (`gwinnett-lineup`: the planner's morning booking, and the later slates and the
 *     retry the lineup run records in its own heartbeat) with no heartbeat, as the plan runs above (audit R-04);
 *   - a watched feed (`WATCHED_FEEDS`: the baseball desk, moves, news and Slack read, the Hawks' Slack read and the
 *     nightly league map, one entry a task) that has not
 *     run by the time its own last heartbeat said the next run was due (`nextBy`, from the task's own start rule), or
 *     whose newest runs failed without telling Kyle themselves (`ok: false`, not `told`).
 *   - an NFL league in season whose PC loop has made no pass for PC_LOOP_QUIET_MS on a day the planner booked a plan
 *     run or a lock check for it, whatever the cloud setting (audit R-07: with the cloud on, a dead PC loop was silent,
 *     and the cloud saves later and spends Browserless units), with the code the loop last said it runs;
 *   - a PC loop whose newest version record says its executor code is behind main (audit X-01: the PC ran Dec 6 code
 *     for sixteen days);
 *   - an approved Hawks or Gwinnett lineup (`submitted`) the executor has not run SUBMITTED_STALE_MS after its approval
 *     (from 9 AM PT, when the executor's passes start), rung before the first moved player's tip-off when there is
 *     still time (audit BUG-046: a pass the platform kills writes no exception, no push and no heartbeat);
 * Each gap is a non-blocking `job-missed` exception (on the to-do; never holds a league) and one warning push when it
 * is new; the exception's message carries the day or the slot, so the same gap is told once, also after Kyle clears it
 * (one cleared in the last three days counts). Exceptions of this kind older than three days are closed, so the to-do
 * does not fill with history.
 */
import { type Db, type ExecutorVersion, actions, exceptions, executorLeases, histories, latestExecutorVersion, openPostgres, ownLeaguePause, raiseException, resolveException, snapshots } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import { localInstant, localParts } from "@fa/planner";
import { and, desc, eq, gte, inArray, lt } from "drizzle-orm";

export const HEARTBEAT_KIND = "job-heartbeat";
export const JOB_MISSED = "job-missed";
/** The jobs whose runs the watchdog checks; others may record heartbeats too. */
export const WATCHED_RUNS = ["plan-and-alert", "hawks-daily", "gwinnett-lineup", "lineup-lock-check", "weekly-report", "baseball-report"] as const;
/** What a watched run is called in a gap. A task not listed goes by its id. */
export const RUN_LABELS: Readonly<Record<string, string>> = { "hawks-daily": "Hawks plan", "plan-and-alert": "NFL plan", "gwinnett-lineup": "Gwinnett lineup", "lineup-lock-check": "Lock check", "weekly-report": "Sunday GM report", "baseball-report": "Sunday Gwinnett report" };

/**
 * A feed the watchdog follows by its own heartbeats (audit R-04): a task with no booking, started by another job on a
 * rule of its own. Its heartbeat says when the next run is due (`nextBy`) and whether the run went through (`ok`). A
 * new task is one entry here, plus a heartbeat in the task (`withHeartbeat` with `beat`).
 */
export interface WatchedFeed {
  task: string;
  /** How a gap names it ("The baseball desk"). */
  label: string;
  /** Failed runs in a row before a failure the task did not tell itself is a gap (1: the first). */
  failAfter: number;
}
export const WATCHED_FEEDS: readonly WatchedFeed[] = [
  { task: "baseball-desk", label: "The baseball desk", failAfter: 1 },
  { task: "baseball-moves", label: "Gwinnett's offseason moves run", failAfter: 1 },
  { task: "baseball-news", label: "Gwinnett's news watch", failAfter: 1 },
  // Hourly: one bad hour (Slack's rate limit) is not news, three in a row are.
  { task: "baseball-slack", label: "The baseball Slack read", failAfter: 3 },
  // The Hawks' league Slack (audit R-06): the rulings, counter replies, every DM's read and the trade feed hang on it.
  { task: "hawks-slack", label: "The Hawks' Slack read", failAfter: 3 },
  // The nightly league map (audit R-17): one failed night is told the next quarter hour, with the error, instead of
  // by the 30-hour map check a day later.
  { task: "hawks-league", label: "The nightly league map", failAfter: 1 },
];
/** Tuesday's 6 AM grade-week is late when it has not finished by this Pacific time (the schedule fires up to an hour late). */
export const GRADE_WEEK_DUE = "08:30";
/** The 4 AM planner is late when it has not finished by this Pacific time. */
export const PLANNER_DUE = "05:30";
/** A booked run is late when it has not finished this long after its time … */
export const RUN_GRACE_MS = 30 * 60_000;
/**
 * … except a run whose warning must land before its event (audit R-19): the lock checks run 30 and 10 minutes before a
 * kickoff, so a missed one is told at the next quarter hour, not after the lock.
 */
export const RUN_GRACE_BY_TASK: Readonly<Record<string, number>> = {
  "lineup-lock-check": 5 * 60_000,
  // The Sunday reports (audit BUG-029) take two tries: told once both had their hour, the whole late window.
  "weekly-report": 60 * 60_000,
  "baseball-report": 60 * 60_000,
};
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
/** An approved lineup the executor has not run this long after its approval is a gap (audit BUG-046). */
export const SUBMITTED_STALE_MS = 30 * 60_000;
/** The leagues whose approved lineups the cloud executor (`hawks-execute`) runs, and when its passes start (Pacific). */
export const EXECUTOR_LINEUPS: Readonly<Record<string, string>> = { hawks: "Hawks", gwinnett: "Gwinnett" };
export const EXECUTOR_PASSES_FROM = "09:00";
/** The nightly FODS reads watched in season (audit BUG-026), and how old one may be (the pickups' own limit). */
export const NIGHTLY_FODS_READS: ReadonlyArray<{ kind: string; label: string; stops: string }> = [
  { kind: "fods-fa-pool", label: "free-agent pool", stops: "pickup offers stop" },
  { kind: "fods-gleague-fa", label: "G-League page", stops: "the G-League plan bids on an old page" },
];
export const NIGHTLY_FODS_MAX_AGE_MS = 36 * 3_600_000;
/** The open exceptions that have told Kyle the nightly FODS reads stopped: the sign-in hold, the reads' own failure. */
export const FODS_STOP_TOLD = ["fods-login-required", "fods-nightly-read-failed"];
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
  /** The run's kind, for a task with more than one (gwinnett-lineup: "morning" or "follow-up"; audit BUG-069). */
  kind?: string;
  /** What the run did, in a word ("planned", "held", "skipped: paused", …). */
  outcome?: string;
  /** The planner's bookings. */
  booked?: BookedRun[];
  /** Errors the run caught and carried on past (the planner's per-league bookings). */
  errors?: Array<{ league?: string; message: string }>;
  /** The NFL leagues the planner booked nothing for because each was paused as a whole (audit BUG-068). */
  paused?: string[];
  /** False when the run caught a failure and returned normally (audit R-04); absent or true: it went through. */
  ok?: boolean;
  /** The failure, in a line. */
  error?: string;
  /** The run told Kyle of its failure itself (its own exception and push): the watchdog does not tell it again. */
  told?: boolean;
  /** When the task's own start rule says its next run is due by (ISO): later than that with no newer heartbeat is a gap. */
  nextBy?: string;
  /** The planner's: runs whose time had passed when it ran and that it did not book in their place (audit BUG-060). */
  missed?: Array<{ league: string; task: string; reason: string }>;
}

/** Whether a task left a heartbeat today (the Pacific day, `tz`), for one league when given. */
export async function ranToday(db: Db, task: string, now: Date, tz: string, leagueId?: string): Promise<boolean> {
  const [row] = await db
    .select({ id: snapshots.id })
    .from(snapshots)
    .where(and(eq(snapshots.kind, HEARTBEAT_KIND), eq(snapshots.source, `worker:${task}`), eq(snapshots.periodKey, localParts(now, tz).date), ...(leagueId ? [eq(snapshots.leagueId, leagueId)] : [])))
    .limit(1);
  return !!row;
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
  /** More for the push (an error's text), never part of what names the gap. */
  detail?: string;
}

/**
 * The planner's gaps ring at once on a Sunday (Pacific): the NFL's international games (London, Germany) kick off at
 * 6:30 AM PT on Sundays, and without the planner their T-90 and lock check were never booked. Another day they wait.
 */
const plannerDue = (now: Date, tz: string): Date | undefined => (new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short" }).format(now) === "Sun" ? now : undefined);

const clock = (d: Date, tz: string) => new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(d);
const taskLabel = (task: string) => RUN_LABELS[task] ?? task;

/** What should have run and did not, as of `now`. Pure over the database's snapshots. */
export async function watchdogGaps(db: Db, now: Date, tz: string): Promise<Gap[]> {
  const today = localParts(now, tz).date;
  const since = new Date(now.getTime() - 2 * 86_400_000);
  const beats = (await db.select({ leagueId: snapshots.leagueId, periodKey: snapshots.periodKey, fetchedAt: snapshots.fetchedAt, payload: snapshots.payload }).from(snapshots).where(and(eq(snapshots.kind, HEARTBEAT_KIND), gte(snapshots.fetchedAt, since)))).map((s) => ({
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
      message: `daily-planner did not finish on ${today}: today's plan runs, lock checks and waiver run were not booked. It is started again by itself every 30 minutes, up to 6 times today (it books nothing twice).`,
      ...(due ? { dueBy: due } : {}),
    });
  }
  // Errors from the newest planner run only: a retry that booked everything clears them.
  const newestPlanner = [...planner].sort((a, b) => b.at.getTime() - a.at.getTime())[0];
  for (const p of newestPlanner ? [newestPlanner] : []) {
    for (const e of p.payload.errors ?? []) {
      const due = plannerDue(now, tz);
      gaps.push({ leagueId: e.league ?? null, title: "The 4 AM planner hit an error", message: `daily-planner on ${today}${e.league ? ` (${e.league})` : ""}: ${e.message}`, detail: "It is run again by itself every 30 minutes, up to 6 times today; one push says when it recovered.", ...(due ? { dueBy: due } : {}) });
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
    if (age < (RUN_GRACE_BY_TASK[b.task] ?? RUN_GRACE_MS) || age > RUN_LOOKBACK_MS) continue;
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
        ...(b.task === "lineup-lock-check" ? { detail: "This is the reminder before a kickoff: check on Yahoo that your lineup is saved." } : {}),
        // A run is booked inside the quiet hours only for an early lock (a London Sunday's T-90, an early tip-off):
        // the warning cannot wait for 7 AM.
        dueBy: at,
      });
    }
  }

  // The watched feeds (audit R-04), each by its own newest heartbeats. A feed with none yet is not checked: its first
  // run starts the watch.
  for (const feed of WATCHED_FEEDS) {
    const rows = await db
      .select({ at: snapshots.fetchedAt, payload: snapshots.payload })
      .from(snapshots)
      .where(and(eq(snapshots.kind, HEARTBEAT_KIND), eq(snapshots.source, `worker:${feed.task}`)))
      .orderBy(desc(snapshots.fetchedAt))
      .limit(Math.max(1, feed.failAfter));
    const newest = rows[0];
    if (!newest) continue;
    const p = newest.payload as HeartbeatPayload;
    const due = p.nextBy ? new Date(p.nextBy) : undefined;
    if (due && !Number.isNaN(due.getTime()) && now.getTime() > due.getTime() + RUN_GRACE_MS) {
      gaps.push({
        leagueId: null,
        title: `${feed.label} did not run`,
        message: `${feed.label} (${feed.task}) has not run since ${clock(newest.at, tz)} PT on ${localParts(newest.at, tz).date}: its next run was due by ${clock(due, tz)} PT on ${localParts(due, tz).date}.`,
      });
    }
    const streak = rows.slice(0, feed.failAfter).map((r) => r.payload as HeartbeatPayload);
    if (streak.length === feed.failAfter && streak.every((h) => h.ok === false) && !p.told) {
      // The day alone names the gap, so a feed failing every hour is told once a day; the error rides in the push.
      gaps.push({
        leagueId: null,
        title: `${feed.label} is failing`,
        message: `${feed.label} (${feed.task}) failed ${feed.failAfter === 1 ? "its last run" : `its last ${feed.failAfter} runs`} as of ${today}.`,
        ...(p.error ? { detail: `The newest error: ${p.error.slice(0, 300)}` } : {}),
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
  // The nightly FODS reads the pickups and the G-League plan stand on (audit Dec 27 2026, BUG-026), for an NBA league
  // in season: one older than 36 hours is a gap, named by the newest read (one per stale stretch). Not while FODS's
  // sign-in hold or the nightly read's own failure is open: that stop was told when it opened.
  if (nbaLeagues.size) {
    const [told] = await db
      .select({ id: exceptions.id })
      .from(exceptions)
      .where(and(inArray(exceptions.kind, FODS_STOP_TOLD), eq(exceptions.status, "open")))
      .limit(1);
    for (const leagueId of told ? [] : nbaLeagues) {
      for (const read of NIGHTLY_FODS_READS) {
        const [newest] = await db
          .select({ at: snapshots.fetchedAt })
          .from(snapshots)
          .where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, read.kind)))
          .orderBy(desc(snapshots.fetchedAt))
          .limit(1);
        // A league that never read it is not watched here (nothing to go stale).
        if (!newest || now.getTime() - newest.at.getTime() <= NIGHTLY_FODS_MAX_AGE_MS) continue;
        gaps.push({
          leagueId,
          title: `FODS's ${read.label} is not being read`,
          message: `${leagueId}: no read of FODS's ${read.label} (${read.kind}) since ${clock(newest.at, tz)} PT on ${localParts(newest.at, tz).date}: ${read.stops}. The nightly read (hawks-cap, 10:40 PM) tries again.`,
        });
      }
    }
  }
  // The NFL roster imports (Yahoo's pages read by the PC executor): told once per stale stretch and league.
  const nflPlans = await db
    .select({ leagueId: snapshots.leagueId })
    .from(snapshots)
    .where(and(eq(snapshots.kind, HEARTBEAT_KIND), eq(snapshots.source, "worker:plan-and-alert"), gte(snapshots.fetchedAt, new Date(now.getTime() - 8 * 86_400_000))));
  // A league paused as a whole (the offseason switch, `ownLeaguePause`; Dec 27 2026) needs neither fresh rosters nor its
  // PC loop: neither is watched while the pause holds.
  const watched: string[] = [];
  for (const leagueId of new Set(nflPlans.map((r) => r.leagueId).filter((l): l is string => !!l))) if (!(await ownLeaguePause(db, leagueId))) watched.push(leagueId);
  for (const leagueId of watched) {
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
  gaps.push(...(await stuckLineupGaps(db, now, tz)));
  // The PC loop itself (audit R-07, X-01), for the same leagues.
  const bookedToday = new Set(planner.flatMap((p) => p.payload.booked ?? []).filter((b) => b.task === "plan-and-alert" || b.task === "lineup-lock-check").map((b) => b.league));
  for (const leagueId of watched) {
    const [lease] = await db.select({ holder: executorLeases.holder, lastPassAt: executorLeases.lastPassAt }).from(executorLeases).where(eq(executorLeases.leagueId, leagueId));
    // A league no executor ever passed on is not watched here (nothing to go quiet).
    if (!lease?.lastPassAt) continue;
    const version = await latestExecutorVersion(db, leagueId);
    const quiet = pcLoopQuietGap({ leagueId, lastPassAt: lease.lastPassAt, holder: lease.holder, gameDay: bookedToday.has(leagueId), version, now, tz });
    if (quiet) gaps.push(quiet);
    const behind = pcLoopBehindGap({ leagueId, version, now, tz });
    if (behind) gaps.push(behind);
  }
  return gaps;
}

/**
 * Approved lineups the executor has not run (audit BUG-046): `hawks-execute` and `hawks-execute-now` run every approved
 * Hawks and Gwinnett lineup within minutes. A row still `submitted` SUBMITTED_STALE_MS after its approval (counted from
 * 9 AM PT for one approved earlier) means the passes are failing where nothing is written, a timeout or a crash. One gap
 * per row (the message names it); it rings at once, or before the first moved player's tip-off.
 */
export async function stuckLineupGaps(db: Db, now: Date, tz: string): Promise<Gap[]> {
  const rows = await db
    .select({ id: actions.id, leagueId: actions.leagueId, periodKey: actions.periodKey, payload: actions.payload })
    .from(actions)
    .where(and(eq(actions.status, "submitted"), eq(actions.type, "set_lineup"), inArray(actions.leagueId, Object.keys(EXECUTOR_LINEUPS))));
  if (!rows.length) return [];
  const hist = await histories(db, rows.map((r) => r.id));
  return rows.flatMap((r) => {
    const approvedAt = (hist.get(r.id) ?? []).filter((e) => e.toStatus === "submitted" && e.fromStatus !== "submitted").at(-1)?.at;
    const gap = approvedAt ? stuckLineupGap({ ...r, approvedAt }, now, tz) : undefined;
    return gap ? [gap] : [];
  });
}

/** One approved lineup's gap, if it is one (`stuckLineupGaps`). Pure. */
export function stuckLineupGap(r: { id: string; leagueId: string; periodKey: string; payload: unknown; approvedAt: Date }, now: Date, tz: string): Gap | undefined {
  const opens = localInstant(localParts(now, tz).date, EXECUTOR_PASSES_FROM, tz).getTime();
  const from = Math.max(r.approvedAt.getTime(), opens);
  if (now.getTime() - from < SUBMITTED_STALE_MS) return undefined;
  const tips = ((r.payload as { moves?: Array<{ tipoff?: string }> }).moves ?? []).map((m) => Date.parse(m.tipoff ?? "")).filter((t) => Number.isFinite(t) && t > now.getTime());
  const label = EXECUTOR_LINEUPS[r.leagueId] ?? r.leagueId;
  return {
    leagueId: r.leagueId,
    title: `${label}: an approved lineup is not saved`,
    // Named by the row and its approval, never the minutes waited: the same row is one gap, told once.
    message: `The ${label} lineup for ${r.periodKey.slice(-10)} (${r.id}), approved at ${clock(r.approvedAt, tz)} PT, was not run by the executor within ${SUBMITTED_STALE_MS / 60_000} minutes, so it has not been saved yet.`,
    detail: `${tips.length ? `The first moved player's game tips off at ${clock(new Date(Math.min(...tips)), tz)} PT. ` : ""}The executor passes may be failing with no word (a timeout or a crash): set the lineup yourself if it matters, and a chat on this repo should look at the hawks-execute runs on Trigger.dev.`,
    dueBy: now,
  };
}

/** No executor pass for this long on a game day: the PC loop is off (it passes every few minutes). */
export const PC_LOOP_QUIET_MS = 3 * 3_600_000;
/** A version record older than this says nothing about what runs now. */
const VERSION_FRESH_MS = 24 * 3_600_000;

const day = (d: Date, tz: string) => new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "short", day: "numeric" }).format(d);
const codeWords = (v: ExecutorVersion | undefined, tz: string): string =>
  v ? ` Its code when it last started: commit ${v.commit.slice(0, 7)}${v.committedAt && !Number.isNaN(Date.parse(v.committedAt)) ? ` from ${day(new Date(v.committedAt), tz)}` : ""}${v.branch && v.branch !== "main" ? `, on branch ${v.branch} (not main)` : ""}.` : "";

/**
 * The PC loop went quiet on a game day (audit R-07). The lease's last pass is any holder's: a cloud pass since then is
 * newer than the PC's last one, so three hours without any pass is at least three hours without the PC. One gap per
 * stretch: the message names the last pass, not the age.
 */
export function pcLoopQuietGap(input: { leagueId: string; lastPassAt: Date; holder: string; gameDay: boolean; version?: ExecutorVersion; now: Date; tz: string }): Gap | undefined {
  if (!input.gameDay || input.now.getTime() - input.lastPassAt.getTime() <= PC_LOOP_QUIET_MS) return undefined;
  const last = input.holder.startsWith("cloud:") ? "the cloud browser's" : "your PC's";
  return {
    leagueId: input.leagueId,
    title: "Your PC's Yahoo loop is not running",
    message: `${input.leagueId}: no executor pass since ${clock(input.lastPassAt, input.tz)} PT on ${localParts(input.lastPassAt, input.tz).date} (${last}), and today has a lineup to save. An Approve waits for the cloud browser (slower, and none without a stored Yahoo session) until the PC loop runs: wake the PC, or run restart-loop.cmd in the repo folder.${codeWords(input.version, input.tz)}`,
  };
}

/** The PC loop says its executor code is behind main (audit X-01). One gap per commit it runs. */
export function pcLoopBehindGap(input: { leagueId: string; version?: (ExecutorVersion & { at: Date }) | undefined; now: Date; tz: string }): Gap | undefined {
  const v = input.version;
  if (!v || !v.behindExecutor || input.now.getTime() - v.at.getTime() > VERSION_FRESH_MS) return undefined;
  return {
    leagueId: input.leagueId,
    title: "Your PC's Yahoo code is behind",
    message: `${input.leagueId}: the PC loop runs commit ${v.commit.slice(0, 7)}${v.committedAt && !Number.isNaN(Date.parse(v.committedAt)) ? ` from ${day(new Date(v.committedAt), input.tz)}` : ""}${v.branch && v.branch !== "main" ? ` on branch ${v.branch}` : ""}, and main has ${v.behindExecutor} newer change${v.behindExecutor > 1 ? "s" : ""} to the code it saves with. Fixes merged since then do not apply to the moves it makes: run restart-loop.cmd in the repo folder (it switches to main, pulls and restarts the loop).`,
  };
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

/** A word for what a run returned: "skipped: <why>" when it says it skipped, "failed: <why>" when it caught a failure, else "done". */
export function outcomeOf(out: unknown): string {
  if (out && typeof out === "object" && typeof (out as { failed?: unknown }).failed === "string") return `failed: ${(out as { failed: string }).failed}`.slice(0, 300);
  if (out && typeof out === "object" && "skipped" in out && (out as { skipped: unknown }).skipped !== undefined) return `skipped: ${String((out as { skipped: unknown }).skipped)}`;
  return "done";
}

/** A Pacific clock time on the day after `now` (a feed's "due by" for tomorrow's run), as an instant. */
export function tomorrowBy(now: Date, tz: string, hhmm: string): Date {
  const today = localParts(now, tz).date;
  const next = new Date(Date.parse(`${today}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  return localInstant(next, hhmm, tz);
}

/**
 * Run a watched job and record its heartbeat once it returns (a throw records none, which is what the watchdog looks
 * for). The heartbeat has its own short connection, so it is written after the job's own connection is closed.
 */
export async function withHeartbeat<T>(
  job: {
    task: string;
    leagueId: string | null;
    reason?: string;
    databaseUrl: string;
    tz: string;
    warn?: (message: string, data: Record<string, unknown>) => void;
    /** More for the heartbeat from what the run returned: a caught failure (`ok: false`), its bookings, when the next run is due. */
    beat?: (out: T) => Partial<Pick<HeartbeatPayload, "ok" | "error" | "told" | "nextBy" | "booked" | "outcome">>;
  },
  run: () => Promise<T>,
): Promise<T> {
  const out = await run();
  try {
    const { db, close } = openPostgres(job.databaseUrl);
    try {
      await recordHeartbeat(db, { task: job.task, leagueId: job.leagueId, reason: job.reason, outcome: outcomeOf(out), ...(job.beat?.(out) ?? {}), now: new Date(), tz: job.tz }, { warn: job.warn });
    } finally {
      await close();
    }
  } catch (e) {
    job.warn?.("heartbeat not recorded", { task: job.task, error: (e as Error).message });
  }
  return out;
}
