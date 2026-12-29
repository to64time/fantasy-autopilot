/**
 * What the daily planner books for the next 24 hours, as data: one `plan-and-alert` run per event.
 * Pure, so it can be tested on a synthetic schedule; `daily-planner` only triggers what this returns.
 *   - the week is that of the next game not yet kicked off;
 *   - T-90 before every kickoff slot of that week in the window that involves one of my rostered players
 *     (`myNflTeams`; every slot when it is not given; and the slot of a day that has only one, whatever the roster:
 *     audit BUG-225), the late-scratch check; at once when that time has passed and the kickoff has not (audit BUG-058);
 *   - the Sunday 08:30 full plan when today is Sunday in the league's time zone; when the early slot's T-90 falls on it,
 *     that one run stands in for both (audit BUG-057);
 *   - on any other game day with a slot of mine, the same morning plan at 08:30; the evening before (18:00) when that
 *     slot's T-90 would be at or before 08:30 (audit O-01);
 *   - the waiver run on the league's configured evening (leagues.json → waivers.alert) when it falls in the window.
 * Idempotency keys carry the league, the week, the kind of run and the instant it fires, so a re-run of the daily
 * planner (the same day, or an evening run whose 24 hours overlap the next 4 AM run's) books nothing twice.
 */
import type { Game } from "@fa/ingest";
import { localInstant, localParts, nextWaiverAlert, type WaiverAlertSpec } from "@fa/planner";

export interface Booking {
  /** When the run fires; `now` for a run whose time has passed but whose kickoff is still ahead (`dueAt`). */
  at: Date;
  reason: string;
  week: number;
  focus?: "lineup" | "waivers";
  idempotencyKey: string;
  /** The instant the run was due, when it fires late (at once); its keys carry this, so a re-run books nothing twice. */
  dueAt?: Date;
  /** The kickoff slot this run is the late-scratch check for (a T-90, or the Sunday plan standing in for one): its lock check. */
  lockSlot?: { kickoff: Date; games: string };
}

export const SUNDAY_PLAN_TIME = "08:30";
/** The morning plan on a game day that is not a Sunday, and the plan the evening before an early kickoff (audit O-01). */
export const GAME_DAY_PLAN_TIME = "08:30";
export const EVENING_BEFORE_PLAN_TIME = "18:00";
export const T_MINUS_MINUTES = 90;
export const WINDOW_MS = 24 * 3_600_000;

/** The NFL week now: that of the next regular-season game not kicked off; undefined after the last one. */
export function upcomingWeek(games: readonly Game[], now: Date): number | undefined {
  let next: Game | undefined;
  for (const g of games) if (g.gameType === "REG" && g.kickoff > now && (!next || g.kickoff < next.kickoff)) next = g;
  return next?.week;
}

/**
 * Why a season's schedule with no regular-season game ahead is an error for the daily planner (audit BUG-226, the NFL
 * twin of BUG-098); undefined while a game is ahead or none is expected. From August to December the right season always
 * has one ahead (its regular season runs from September into the first days of January), so none means the planner reads
 * the wrong season (SEASON left at last year's: in September 2027 it booked nothing, silently) or a schedule without it.
 * In January only when the schedule's last game is more than 30 days back (the season that just ended is fine); from
 * February to July, the offseason, never.
 */
export function noGameAheadError(games: readonly Game[], now: Date, tz: string, season: number): string | undefined {
  if (upcomingWeek(games, now) !== undefined) return undefined;
  const month = Number(localParts(now, tz).date.slice(5, 7));
  let last: Date | undefined;
  for (const g of games) if (g.gameType === "REG" && (!last || g.kickoff > last)) last = g.kickoff;
  const due = month >= 8 || (month === 1 && (!last || now.getTime() - last.getTime() > 30 * 86_400_000));
  if (!due) return undefined;
  const held = last ? `its last one was ${localParts(last, tz).date}` : "it holds none";
  return `the ${season} NFL schedule has no regular-season game ahead (${held}), so no NFL plan runs, lock checks or waiver runs were booked: SEASON on Trigger.dev is likely last year's (set it to this season, or remove it so the date sets it), or the schedule file does not have the season yet`;
}

/** The last NFL week a league's fantasy season plays: its last playoff week; undefined when the ruleset names none. */
export function lastFantasyWeek(ruleset: { playoffs?: { weeks?: readonly number[] } }): number | undefined {
  const weeks = ruleset.playoffs?.weeks ?? [];
  return weeks.length ? Math.max(...weeks) : undefined;
}

/**
 * Whether the league's fantasy season is over (audit R-20): the NFL week now is past the league's last playoff week.
 * The NFL plays a week after most fantasy title games, and the planner used to keep booking plan runs, lock checks and
 * the waiver run for it, with Approve buttons. False when the ruleset names no playoff weeks (as before).
 */
export function fantasySeasonOver(games: readonly Game[], now: Date, lastWeek: number | undefined): boolean {
  const week = upcomingWeek(games, now);
  return lastWeek !== undefined && week !== undefined && week > lastWeek;
}

/** The month from which a paused NFL league is told, once a season, that it is still paused (Pacific; 8 = August). */
export const PAUSED_REMINDER_MONTH = 8;

/**
 * The once-a-season push that an NFL league is paused as a whole (its own pause on the settings page: the offseason
 * switch, Dec 27 2026), so a new season never starts with nothing booked and nothing said. From August 1 (Pacific) on,
 * for a pause made before that August 1, keyed on the year, so it goes once a season through the outbox. Undefined
 * before August, and for a pause made since this August 1: Kyle made it this season and knows.
 */
export function pausedSeasonReminder(leagueId: string, pause: { reason: string; createdAt: Date }, now: Date, tz: string): { key: string; message: { title: string; body: string; priority: 3; tags: string[] } } | undefined {
  const date = localParts(now, tz).date;
  if (Number(date.slice(5, 7)) < PAUSED_REMINDER_MONTH) return undefined;
  const from = localInstant(`${date.slice(0, 4)}-${String(PAUSED_REMINDER_MONTH).padStart(2, "0")}-01`, "00:00", tz);
  if (pause.createdAt.getTime() >= from.getTime()) return undefined;
  const since = new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "short", day: "numeric", year: "numeric" }).format(pause.createdAt);
  return {
    key: `season-paused|${date.slice(0, 4)}`,
    message: {
      title: `${leagueId} is still paused`,
      body: `Everything in this league has been paused since ${since} (${pause.reason}), so no plan runs, lock checks or Yahoo reads are booked for it. When the new season's league is ready, Unpause it on its settings page.`,
      priority: 3,
      tags: ["pause_button"],
    },
  };
}

export function dailyBookings(args: { games: readonly Game[]; now: Date; league: { id: string; waivers?: { alert?: WaiverAlertSpec } }; tz: string; myNflTeams?: ReadonlySet<string>; lastWeek?: number }): Booking[] {
  const { games, now, league, tz, myNflTeams } = args;
  if (fantasySeasonOver(games, now, args.lastWeek)) return [];
  const involvesMe = (g: Game) => !myNflTeams || myNflTeams.has(g.home) || myNflTeams.has(g.away);
  const dayEnd = new Date(now.getTime() + WINDOW_MS);
  const upcoming = games.filter((g) => g.gameType === "REG" && g.kickoff > now).sort((a, b) => a.kickoff.getTime() - b.kickoff.getTime());
  const week = upcoming[0]?.week;
  if (!week) return [];
  const today = localParts(now, tz);
  // The event's own instant, not the planning day: the game list stays out (it is in `reason`), so a change to my
  // rostered teams does not book the same slot twice either.
  const key = (kind: string, at: Date) => `${league.id}|${week}|${kind}|${at.toISOString()}`;
  const out: Booking[] = [];
  const seen = new Set<number>();
  /** The Sunday 8:30 plan's instant when `at` falls on a Sunday in the league's time zone. */
  const sundayPlanOf = (at: Date) => {
    const p = localParts(at, tz);
    return p.weekday === "Sun" ? localInstant(p.date, SUNDAY_PLAN_TIME, tz) : undefined;
  };
  // Each day's kickoff slots in the league's time zone (every regular-season game of the week, kicked off or not), for
  // the days with a single slot below.
  const slotsByDay = new Map<string, Set<number>>();
  for (const g of games) {
    if (g.gameType !== "REG" || g.week !== week) continue;
    const day = localParts(g.kickoff, tz).date;
    slotsByDay.set(day, (slotsByDay.get(day) ?? new Set<number>()).add(g.kickoff.getTime()));
  }
  let sundayBooked = false;
  for (const g of upcoming) {
    if (g.week !== week || g.kickoff >= dayEnd) continue;
    const due = new Date(g.kickoff.getTime() - T_MINUS_MINUTES * 60_000);
    if (seen.has(due.getTime())) continue; // one run per kickoff slot, not per game
    seen.add(due.getTime());
    const atKickoff = upcoming.filter((o) => o.week === week && o.kickoff.getTime() === g.kickoff.getTime());
    let slot = atKickoff.filter(involvesMe);
    // A day with a single kickoff slot (Thursday, most Mondays, a lone Saturday game) gets its T-90 whatever the 4 AM
    // roster holds (audit BUG-225): a pickup made that morning for that game would otherwise get no late-scratch check,
    // lock check or cloud read. Sundays and other days with several slots keep the roster filter (the 8:30 plan runs
    // anyway). About one or two more T-90s a week, each with its lock checks and, under YAHOO_CLOUD, about one
    // Browserless unit for the read before it.
    if (!slot.length && slotsByDay.get(localParts(g.kickoff, tz).date)?.size === 1) slot = atKickoff;
    if (!slot.length) continue;
    const games = slot.map((o) => `${o.away}@${o.home}`).join(" ");
    // A T-90 whose time has passed while its kickoff is still ahead (the 4 AM planner firing late before a London game's
    // 5:00 AM T-90) runs at once instead of not at all, keyed on the instant it was due (audit BUG-058). `upcoming`
    // holds only games not yet kicked off, so the kickoff is always ahead here.
    const late = due <= now;
    const at = late ? now : due;
    const lockSlot = { kickoff: g.kickoff, games };
    // The early Sunday slot's T-90 falls on the Sunday 8:30 plan itself (10:00 kickoffs): one full plan run, which
    // always alerts, stands in for both, carrying the slot for its lock check (audit BUG-057). Decided from the run's
    // own instant, so a Saturday-evening planner run and Sunday's 4 AM one book the same run under the same key.
    if (sundayPlanOf(due)?.getTime() === due.getTime()) {
      sundayBooked = true;
      out.push({ at, reason: "Sunday 8:30 plan", week, idempotencyKey: key("Sunday 8:30 plan", due), lockSlot, ...(late ? { dueAt: due } : {}) });
      continue;
    }
    out.push({ at, reason: `T-90 ${games}`, week, idempotencyKey: key("T-90", due), lockSlot, ...(late ? { dueAt: due } : {}) });
  }
  if (today.weekday === "Sun" && !sundayBooked) {
    const at = localInstant(today.date, SUNDAY_PLAN_TIME, tz);
    if (at > now) out.push({ at, reason: "Sunday 8:30 plan", week, idempotencyKey: key("Sunday 8:30 plan", at) });
  }
  // Any other game day (Thursday, a holiday Friday, Saturday, Monday): the same morning plan, so the first ask for a
  // lineup is not the T-90 itself (audit O-01, Dec 22 2026: every HypeSeason lineup waits for Kyle's tap, and on those
  // days he had 90 minutes). A day whose first slot kicks off so early that its T-90 is at or before the morning plan
  // gets its plan the evening before instead. Only for a slot with one of my players (every slot when no roster is
  // known), never for a day's single slot without one, and never on a Sunday, which has its own plan.
  const mine = (day: string): Date | undefined => {
    let first: Date | undefined;
    for (const g of games) {
      if (g.gameType !== "REG" || g.week !== week || g.kickoff <= now || localParts(g.kickoff, tz).date !== day) continue;
      if (!involvesMe(g)) continue;
      if (!first || g.kickoff < first) first = g.kickoff;
    }
    return first;
  };
  if (today.weekday !== "Sun") {
    const first = mine(today.date);
    const at = localInstant(today.date, GAME_DAY_PLAN_TIME, tz);
    if (first && at > now && first.getTime() - T_MINUS_MINUTES * 60_000 > at.getTime()) out.push({ at, reason: "Game day 8:30 plan", week, idempotencyKey: key("Game day plan", at) });
  }
  const tomorrow = localParts(new Date(localInstant(today.date, "12:00", tz).getTime() + 24 * 3_600_000), tz);
  if (tomorrow.weekday !== "Sun") {
    const first = mine(tomorrow.date);
    const morning = localInstant(tomorrow.date, GAME_DAY_PLAN_TIME, tz);
    const at = localInstant(today.date, EVENING_BEFORE_PLAN_TIME, tz);
    if (first && at > now && first.getTime() - T_MINUS_MINUTES * 60_000 <= morning.getTime()) out.push({ at, reason: "Evening-before plan (early kickoff tomorrow)", week, idempotencyKey: key("Evening-before plan", at) });
  }
  const spec = league.waivers?.alert;
  if (spec) {
    const at = nextWaiverAlert(now, spec, tz);
    if (at > now && at < dayEnd) out.push({ at, reason: "Waiver run", week, focus: "waivers", idempotencyKey: key("Waiver run", at) });
  }
  return out.sort((a, b) => a.at.getTime() - b.at.getTime());
}

/**
 * One lock check per kickoff slot a run checks (lib/lock-check.ts: every T-90, and the Sunday 8:30 plan when it stands
 * in for the early slot's T-90), 30 minutes before that kickoff (and, with `minutesBefore` 10, the final check):
 * whether the slot's lineup is saved. Booked whenever
 * its own time is still ahead, also for a T-90 that runs late (at once). Its key is the kickoff's instant, so a re-run
 * of the planner books nothing twice.
 */
/** The lock check's lead before each kickoff, and the final check's (Nov 22 2026). */
export const LOCK_CHECK_LEAD_MINUTES = 30;
export const FINAL_LOCK_CHECK_LEAD_MINUTES = 10;

/** A lock check's name on its booking and on its heartbeat: the watchdog matches the two (audit R-19). */
export const lockCheckReason = (slot: string, final: boolean): string => (final ? `Final lock check ${slot}` : `Lock check ${slot}`);

/**
 * How long a delayed run may wait to start once its time has come, in seconds (Trigger.dev's `ttl`, counted from the
 * end of the delay): until its event, so a T-90 or a lock check that a platform delay holds past the kickoff is dropped
 * instead of acting as if on time (audit R-21). The watchdog then says it did not finish, which is true. Undefined
 * when the event is not ahead of the start (no expiry is better than one in the past).
 */
export function ttlUntil(at: Date, event: Date | undefined, now: Date): number | undefined {
  if (!event) return undefined;
  const start = Math.max(at.getTime(), now.getTime());
  const seconds = Math.floor((event.getTime() - start) / 1000);
  return seconds >= 60 ? seconds : undefined;
}

export function lockCheckBookings(bookings: readonly Booking[], now: Date, leagueId: string, minutesBefore = LOCK_CHECK_LEAD_MINUTES): Array<Booking & { lockAt: Date; slot: string }> {
  const out: Array<Booking & { lockAt: Date; slot: string }> = [];
  for (const b of bookings) {
    // The kickoff from the slot itself, never from `at`: a late T-90 fires at once, not 90 minutes before its kickoff.
    const lockSlot = b.lockSlot ?? (b.reason.startsWith("T-90 ") ? { kickoff: new Date((b.dueAt ?? b.at).getTime() + T_MINUS_MINUTES * 60_000), games: b.reason.slice("T-90 ".length) } : undefined);
    if (!lockSlot) continue;
    const lockAt = lockSlot.kickoff;
    const at = new Date(lockAt.getTime() - minutesBefore * 60_000);
    if (at <= now) continue;
    const slot = lockSlot.games;
    // The 30-minute check keeps its key; the final one (10 minutes, Nov 22 2026) has its own.
    const key = minutesBefore === LOCK_CHECK_LEAD_MINUTES ? "lock-check" : `lock-check-${minutesBefore}`;
    out.push({ at, lockAt, slot, reason: lockCheckReason(slot, minutesBefore !== LOCK_CHECK_LEAD_MINUTES), week: b.week, idempotencyKey: `${leagueId}|${b.week}|${key}|${lockAt.toISOString()}` });
  }
  return out;
}

/** How long a late plan run waits for the cloud read started with it (audit R-13). */
export const LATE_PLAN_WAIT_MINUTES = 4;
/** A late plan run is never pushed closer to its kickoff than this. */
const LATE_PLAN_MIN_LEAD_MINUTES = 20;

/**
 * When a late booking's plan run starts once a cloud read is started with it (audit R-13): a T-90 whose time had
 * passed ran at once, at the same moment as the Yahoo read meant to precede it, so the one plan with no time to spare
 * stood on the roster read from before. A few minutes later, never within 20 minutes of the kickoff; undefined (run at
 * once) for a booking that is not late, or when that would leave no wait.
 */
export function latePlanStart(b: Pick<Booking, "dueAt" | "lockSlot">, now: Date): Date | undefined {
  if (!b.dueAt) return undefined;
  const wait = now.getTime() + LATE_PLAN_WAIT_MINUTES * 60_000;
  const latest = b.lockSlot ? b.lockSlot.kickoff.getTime() - LATE_PLAN_MIN_LEAD_MINUTES * 60_000 : wait;
  const at = Math.min(wait, latest);
  return at - now.getTime() >= 60_000 ? new Date(at) : undefined;
}

/** How long before each booked plan run the cloud browser re-reads the rosters (YAHOO_CLOUD read or run). */
export const CLOUD_READ_LEAD_MINUTES = 15;

/**
 * One cloud roster read per booked plan run, CLOUD_READ_LEAD_MINUTES before it (at once when that is past), so the plan
 * starts from Yahoo's rosters and projections as they are. Runs booked for the same moment share one read; its key is
 * the plan run's instant (a read moved to "at once" by a late re-run keeps the key of the read already booked).
 */
export function cloudReadBookings(bookings: readonly Booking[], now: Date, leagueId: string): Booking[] {
  const out = new Map<number, Booking>();
  for (const b of bookings) {
    const at = new Date(Math.max(now.getTime(), b.at.getTime() - CLOUD_READ_LEAD_MINUTES * 60_000));
    // Keyed on the instant the plan run was due (a late T-90 fires at `now`, which differs on every planner re-run).
    if (!out.has(at.getTime())) out.set(at.getTime(), { at, reason: `Yahoo read before ${b.reason}`, week: b.week, idempotencyKey: `${leagueId}|yahoo-read|${(b.dueAt ?? b.at).toISOString()}` });
  }
  return [...out.values()].sort((a, b) => a.at.getTime() - b.at.getTime());
}

/**
 * The Hawks' plan runs at the times Kyle set (9 AM and 3 PM Pacific, Oct 21 2026), booked by the daily planner as
 * delayed runs. A schedule cannot hold them: Trigger.dev's free plan gives every schedule a one-hour window, so a cron
 * "0 9,15" fires at a fixed minute somewhere in the hour after (Oct 22: 9:51 AM, and the 3 PM run due at 3:51, nine
 * minutes before the first tip-offs); a delayed run fires at its instant. Times already past are skipped. The key is
 * the instant, so a re-run of the planner books nothing twice.
 */
export const HAWKS_PLAN_TIMES = ["09:00", "15:00"] as const;
/**
 * A planner that first runs after 9:00 with no Hawks plan run of today on record (`opts.late`: a Trigger.dev outage
 * through 9 AM) books the 9:00 run at once, under its own key and reason, until this Pacific time; later the 15:00 run
 * covers the day (audit BUG-060, as Gwinnett's R-02).
 */
export const HAWKS_LATE_MORNING_UNTIL = "14:45";

export function hawksPlanBookings(now: Date, tz: string, leagueId: string, opts: { late?: boolean } = {}): Array<{ at: Date; reason: string; idempotencyKey: string }> {
  const today = localParts(now, tz).date;
  const late = !!opts.late && now < localInstant(today, HAWKS_LATE_MORNING_UNTIL, tz);
  return HAWKS_PLAN_TIMES.map((t) => ({ at: localInstant(today, t, tz), t }))
    .filter(({ at, t }) => at > now || (late && t === HAWKS_PLAN_TIMES[0]))
    .map(({ at, t }) => ({ at: at > now ? at : now, reason: `${t} plan`, idempotencyKey: `${leagueId}|plan|${at.toISOString()}` }));
}

/** The Hawks plan times already past that `hawksPlanBookings` does not book, by reason ("15:00 plan"): the planner's heartbeat names them. */
export function hawksMissedPlanTimes(now: Date, tz: string, opts: { late?: boolean } = {}): string[] {
  const booked = new Set(hawksPlanBookings(now, tz, "", opts).map((b) => b.reason));
  const today = localParts(now, tz).date;
  return HAWKS_PLAN_TIMES.filter((t) => localInstant(today, t, tz) <= now && !booked.has(`${t} plan`)).map((t) => `${t} plan`);
}

/**
 * One more Hawks plan run 30 minutes before the day's first tip-off among my players (Kyle, Oct 24 2026: late injury
 * news), booked by `hawks-daily` itself from the tip-offs its plan already holds (that day's games). None when that
 * instant is past, or within 15 minutes of the 9:00 / 15:00 runs (that run already covers it). Keyed by the instant like
 * the others, so the 9:00 and 15:00 runs booking the same tip-off book one run. One pre-tip run a day, before the first
 * tip-off only (Kyle, Nov 24 2026; audit BUG-224): the day's first tip-off, never the first one still ahead, so the
 * 15:00 run on a matinee day books no second run before a later tip-off. About one Browserless unit a day, two with a
 * save.
 */
export const HAWKS_PRE_TIP_MINUTES = 30;

/**
 * `tipoffs` are the tip-offs of the players who could start (`preTipTipoffs`, audit R-14: never one on IR or ruled out,
 * whose early game would spend the run before anyone startable plays). `booked`, the instant an earlier run of the day
 * already booked: that one is booked again (the same key, so the same run, and booked if it did not go through) and no
 * other, so a status that changed since cannot make a second pre-tip run (Kyle's "First tip only").
 */
export function hawksPreTipBooking(tipoffs: ReadonlyArray<Date | undefined>, now: Date, tz: string, leagueId: string, opts: { booked?: Date } = {}): { at: Date; reason: string; idempotencyKey: string } | undefined {
  const first = opts.booked ? undefined : tipoffs.filter((t): t is Date => !!t).sort((a, b) => a.getTime() - b.getTime())[0];
  if (!opts.booked && !first) return undefined;
  const at = opts.booked ?? new Date(first!.getTime() - HAWKS_PRE_TIP_MINUTES * 60_000);
  if (at <= now) return undefined;
  const local = localParts(at, tz);
  if (HAWKS_PLAN_TIMES.some((t) => Math.abs(localInstant(local.date, t, tz).getTime() - at.getTime()) < 15 * 60_000)) return undefined;
  const hhmm = `${String(local.hour).padStart(2, "0")}:${String(local.minute).padStart(2, "0")}`;
  return { at, reason: `${hhmm} pre-tip plan`, idempotencyKey: `${leagueId}|plan|${at.toISOString()}` };
}

/**
 * A matinee (audit BUG-106): the first run of the day is at 9:00 Pacific and the pre-tip run is booked only by that
 * day's runs, so a noon-Eastern tip-off (Christmas, MLK Day, some weekends) locked before any plan. From the 4 AM
 * planner, with the day's NBA tip-offs from the schedule file: when the day's first tip-off comes before the 9:00 run
 * could cover it (earlier than 9:15 Pacific), one run 30 minutes before it, as the pre-tip run would be (the same key,
 * so never two); at once when that instant is past and the tip-off is not. None on any other day: about one Browserless
 * unit on a matinee day only. League-wide tip-offs: the planner does not know my roster without a read.
 */
export function hawksEarlyBooking(tipoffs: ReadonlyArray<Date | undefined>, now: Date, tz: string, leagueId: string): { at: Date; dueAt: Date; reason: string; idempotencyKey: string } | undefined {
  const today = localParts(now, tz).date;
  const covered = localInstant(today, HAWKS_PLAN_TIMES[0], tz).getTime() + 15 * 60_000;
  const first = tipoffs.filter((t): t is Date => !!t && t > now && localParts(t, tz).date === today).sort((a, b) => a.getTime() - b.getTime())[0];
  if (!first || first.getTime() >= covered) return undefined;
  const dueAt = new Date(first.getTime() - HAWKS_PRE_TIP_MINUTES * 60_000);
  const local = localParts(dueAt, tz);
  const hhmm = `${String(local.hour).padStart(2, "0")}:${String(local.minute).padStart(2, "0")}`;
  // Keyed on the instant it was due (a late planner fires it at `now`, which differs on every re-run).
  return { at: dueAt > now ? dueAt : now, dueAt, reason: `${hhmm} pre-tip plan (early tip-off)`, idempotencyKey: `${leagueId}|plan|${dueAt.toISOString()}` };
}

/**
 * The quiet hours' end (Kyle, Nov 5 2026; docs/NOTIFICATIONS-APP.md): one `notify-release` run at 7:00 AM Pacific, booked
 * by the 4 AM planner, keyed by the day so a re-run books nothing twice. None once 7 AM has passed (the 15-minute sweep
 * in `scans-dispatch` covers that day).
 */
export const QUIET_HOURS_END = "07:00";

export function notifyReleaseBooking(now: Date, tz: string): { at: Date; idempotencyKey: string } | undefined {
  const today = localParts(now, tz).date;
  const at = localInstant(today, QUIET_HOURS_END, tz);
  return at > now ? { at, idempotencyKey: `notify-release|${today}` } : undefined;
}

/**
 * The weekly GM report (Kyle, Dec 6 2026: "a Sunday summary of the tank standings, trade talks, G League, and upcoming
 * deadlines"): one `weekly-report` run at 6:00 PM Pacific each Sunday, after the day's early NFL games and before the
 * week's Hawks moves, booked by the 4 AM planner as a delayed run (a schedule of its own would fire up to an hour late
 * and take one of the free plan's 10). Keyed by the day, so a re-run of the planner books nothing twice. None on other
 * days or once 6 PM has passed.
 */
export const WEEKLY_REPORT_DAY = "Sun";
export const WEEKLY_REPORT_TIME = "18:00";

export function weeklyReportBooking(now: Date, tz: string): { at: Date; reason: string; idempotencyKey: string } | undefined {
  const today = localParts(now, tz);
  if (today.weekday !== WEEKLY_REPORT_DAY) return undefined;
  const at = localInstant(today.date, WEEKLY_REPORT_TIME, tz);
  return at > now ? { at, reason: "Sunday GM report", idempotencyKey: `weekly-report|${today.date}` } : undefined;
}

/**
 * The weekly Gwinnett report (Kyle, Dec 11 2026: "all of them if you can"; docs/BASEBALL-REPORT.md): one
 * `baseball-report` run at the same Sunday 6:00 PM Pacific, after that morning's desk read of all 30 AAA rosters. Keyed
 * by the day like the GM report; none on other days or once 6 PM has passed.
 */
export function baseballReportBooking(now: Date, tz: string): { at: Date; reason: string; idempotencyKey: string } | undefined {
  const report = weeklyReportBooking(now, tz);
  return report ? { at: report.at, reason: "Sunday Gwinnett report", idempotencyKey: report.idempotencyKey.replace(/^weekly-report\|/, "baseball-report|") } : undefined;
}
