/**
 * What the daily planner books for the next 24 hours, as data: one `plan-and-alert` run per event.
 * Pure, so it can be tested on a synthetic schedule; `daily-planner` only triggers what this returns.
 *   - the week is that of the next game not yet kicked off;
 *   - T-90 before every kickoff slot of that week in the window that involves one of my rostered players
 *     (`myNflTeams`; every slot when it is not given), the late-scratch check;
 *   - the Sunday 08:30 full plan when today is Sunday in the league's time zone;
 *   - the waiver run on the league's configured evening (leagues.json → waivers.alert) when it falls in the window.
 * Idempotency keys carry the league, the week, the kind of run and the instant it fires, so a re-run of the daily
 * planner (the same day, or an evening run whose 24 hours overlap the next 4 AM run's) books nothing twice.
 */
import type { Game } from "@fa/ingest";
import { localInstant, localParts, nextWaiverAlert, type WaiverAlertSpec } from "@fa/planner";

export interface Booking {
  at: Date;
  reason: string;
  week: number;
  focus?: "lineup" | "waivers";
  idempotencyKey: string;
}

export const SUNDAY_PLAN_TIME = "08:30";
export const T_MINUS_MINUTES = 90;
export const WINDOW_MS = 24 * 3_600_000;

/** The NFL week now: that of the next regular-season game not kicked off; undefined after the last one. */
export function upcomingWeek(games: readonly Game[], now: Date): number | undefined {
  let next: Game | undefined;
  for (const g of games) if (g.gameType === "REG" && g.kickoff > now && (!next || g.kickoff < next.kickoff)) next = g;
  return next?.week;
}

export function dailyBookings(args: { games: readonly Game[]; now: Date; league: { id: string; waivers?: { alert?: WaiverAlertSpec } }; tz: string; myNflTeams?: ReadonlySet<string> }): Booking[] {
  const { games, now, league, tz, myNflTeams } = args;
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
  for (const g of upcoming) {
    if (g.week !== week || g.kickoff >= dayEnd) continue;
    const at = new Date(g.kickoff.getTime() - T_MINUS_MINUTES * 60_000);
    if (at <= now || seen.has(at.getTime())) continue; // one run per kickoff slot, not per game
    seen.add(at.getTime());
    const slot = upcoming.filter((o) => o.week === week && o.kickoff.getTime() === g.kickoff.getTime() && involvesMe(o));
    if (!slot.length) continue;
    const reason = `T-90 ${slot.map((o) => `${o.away}@${o.home}`).join(" ")}`;
    out.push({ at, reason, week, idempotencyKey: key("T-90", at) });
  }
  if (today.weekday === "Sun") {
    const at = localInstant(today.date, SUNDAY_PLAN_TIME, tz);
    if (at > now) out.push({ at, reason: "Sunday 8:30 plan", week, idempotencyKey: key("Sunday 8:30 plan", at) });
  }
  const spec = league.waivers?.alert;
  if (spec) {
    const at = nextWaiverAlert(now, spec, tz);
    if (at > now && at < dayEnd) out.push({ at, reason: "Waiver run", week, focus: "waivers", idempotencyKey: key("Waiver run", at) });
  }
  return out.sort((a, b) => a.at.getTime() - b.at.getTime());
}

/**
 * One lock check per T-90 run (lib/lock-check.ts), 30 minutes before that kickoff slot: whether the slot's lineup is
 * saved. Its key is the kickoff's instant, so a re-run of the planner books nothing twice.
 */
export function lockCheckBookings(bookings: readonly Booking[], now: Date, leagueId: string, minutesBefore = 30): Array<Booking & { lockAt: Date; slot: string }> {
  const out: Array<Booking & { lockAt: Date; slot: string }> = [];
  for (const b of bookings) {
    if (!b.reason.startsWith("T-90 ")) continue;
    const lockAt = new Date(b.at.getTime() + T_MINUS_MINUTES * 60_000);
    const at = new Date(lockAt.getTime() - minutesBefore * 60_000);
    if (at <= now) continue;
    const slot = b.reason.slice("T-90 ".length);
    out.push({ at, lockAt, slot, reason: `Lock check ${slot}`, week: b.week, idempotencyKey: `${leagueId}|${b.week}|lock-check|${lockAt.toISOString()}` });
  }
  return out;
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
    if (!out.has(at.getTime())) out.set(at.getTime(), { at, reason: `Yahoo read before ${b.reason}`, week: b.week, idempotencyKey: `${leagueId}|yahoo-read|${b.at.toISOString()}` });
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

export function hawksPlanBookings(now: Date, tz: string, leagueId: string): Array<{ at: Date; reason: string; idempotencyKey: string }> {
  const today = localParts(now, tz).date;
  return HAWKS_PLAN_TIMES.map((t) => ({ at: localInstant(today, t, tz), t }))
    .filter(({ at }) => at > now)
    .map(({ at, t }) => ({ at, reason: `${t} plan`, idempotencyKey: `${leagueId}|plan|${at.toISOString()}` }));
}

/**
 * One more Hawks plan run 30 minutes before the day's first tip-off among my players (Kyle, Oct 24 2026: late injury
 * news), booked by `hawks-daily` itself from the tip-offs its plan already holds. None when that instant is past, or
 * within 15 minutes of the 9:00 / 15:00 runs (that run already covers it). Keyed by the instant like the others, so
 * the 9:00 and 15:00 runs booking the same tip-off book one run. About one Browserless unit a day, two with a save.
 */
export const HAWKS_PRE_TIP_MINUTES = 30;

export function hawksPreTipBooking(tipoffs: ReadonlyArray<Date | undefined>, now: Date, tz: string, leagueId: string): { at: Date; reason: string; idempotencyKey: string } | undefined {
  const first = tipoffs.filter((t): t is Date => !!t && t > now).sort((a, b) => a.getTime() - b.getTime())[0];
  if (!first) return undefined;
  const at = new Date(first.getTime() - HAWKS_PRE_TIP_MINUTES * 60_000);
  if (at <= now) return undefined;
  const local = localParts(at, tz);
  if (HAWKS_PLAN_TIMES.some((t) => Math.abs(localInstant(local.date, t, tz).getTime() - at.getTime()) < 15 * 60_000)) return undefined;
  const hhmm = `${String(local.hour).padStart(2, "0")}:${String(local.minute).padStart(2, "0")}`;
  return { at, reason: `${hhmm} pre-tip plan`, idempotencyKey: `${leagueId}|plan|${at.toISOString()}` };
}
