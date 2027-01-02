/**
 * Gwinnett's in-season autopilot in the worker (Kyle, Dec 11 2026, his card "Lineups auto, pickups on Approve": "Each
 * game day the best lineup is saved on FODS by itself and the push lists what changed; every bid, claim, call-up or IL
 * move waits for your one tap"; docs/BASEBALL-LINEUPS.md).
 *
 * - `runGwinnettLineup` (task `gwinnett-lineup`): booked by `daily-planner` each regular-season morning, and by that run
 *   for the day's later slates (40 minutes before them, at most two). MLB's schedule (probables, posted orders) and, in
 *   the morning, MLB's roster moves, in one Browserless connection; FODS's Lineup page in the cloud browser with the
 *   stored login; the best lineup (`@fa/planner/mlb-lineup`); a `set_lineup` row the autopilot submits by itself (tier
 *   auto), saved at once and confirmed from FODS's re-read, then one push listing what changed. A later run whose best
 *   lineup, on the morning's page and the new schedule, matches what was saved opens no FODS browser at all.
 * - In the morning: MLB's IL moves for a Gwinnett player → a `roster_move` row (FODS's IL and a call-up, or an
 *   activation) for Kyle's Approve; on the pickups weekday, the pickup ideas (`@fa/planner/mlb-pickups`), each free
 *   agent confirmed on FODS's Player Database, as `fa_bid` rows for his Approve (the offseason autopilot's bid writer
 *   sends them) and waiver claims as told rows (FODS's claim button has not been read yet).
 * - Call-ups (docs/BASEBALL-SPRING.md): each season morning, where MLB has each Gwinnett player (the Stats API's people
 *   with their roster entries, in the same connection as MLB's schedule) → a minor leaguer MLB has on an active roster
 *   brought up for one who scores less (`@fa/planner/mlb-pickups` `callUpIdeas`), as a `roster_move` row for Kyle's
 *   Approve. Each morning of the week before Opening Day (`spring` in lineups.json, a run with no lineup) only says who
 *   would come up (audit BUG-042: MLB's "A" then means the 40-man), and checks MLB's Opening Day against the config's
 *   (the lockout of Dec 2026 can move it).
 * - The pitching plan (docs/BASEBALL-PITCHING.md, `./gwinnett-pitching`): two more reads in the same MLB connection
 *   (the schedule three weeks back to a week ahead; the clubs' batting by hand) → the lineup's starts valued with the
 *   matchup study's context term (when adopted), the week's starts and slots each morning (`gwinnett-pitching`
 *   snapshot), the pickups' pitchers valued slot-aware, and on the pickups weekday one push with the week.
 * - `executeGwinnettSubmitted` (the Hawks' executor pass, every 15 minutes and on Approve): each approved `roster_move`
 *   (its steps in order, each confirmed from the roster page's re-read, stopping at the first FODS refuses) and any
 *   approved `set_lineup` left for today.
 *
 * Never a commissioner control, a DFA, a release or a waiver (the write gate refuses them); never a blind retry.
 */
import { type FodsSignInNotice, noteFodsSignIn } from "./fods-session";
import { LEFT_FOR_NEXT_PASS } from "./pass-budget";
import { readFileSync } from "node:fs";
import {
  type BaseballLineupPage,
  type BaseballRosterPage,
  type FodsBrowser,
  LoginRequiredError,
  baseballLineupUrl,
  baseballUrls,
  findBaseballFreeAgent,
  isSignInPage,
  moveBaseballPlayer,
  optionsUsed,
  parseBaseballLineupPage,
  parseBaseballRoster,
  setBaseballLineup,
} from "@fa/connector-fods";
import { executionPolicy, isKyleActor, kyleApproved, mayRunSubmitted } from "@fa/core";
import { type Action, type Db, type EndingEvent, actions, expireLapsed, histories, history, isPaused, openExceptions, raiseException, recordIntent, rejectedByKyle, reportWriteAfterEnd, resolveOpenExceptions, settingsInForce, snapshots, transition } from "@fa/db";
import { type MlbWhere, easternDay, ilStandings, ilStates, mlbPeopleUrl, mlbScheduleUrl, mlbSeasonStatsUrl, mlbTeamId, mlbTransactionsUrl, parseMlbPeople, parseMlbRosterEvents, parseMlbSchedule, parseMlbSeasonStats, playableGames, saveSnapshot, type TeamDay, teamDays } from "@fa/ingest";
import { MLB_VALUES_FILE, parseMlbValuesFile } from "@fa/planner/mlb-strength";
import { BENCH_SLOT, type BaseballLineupPlan, type DayRates, type InSeasonModel, type LineupPage, inSeasonRates, lineupPushText, parseDayRatesFile, planBaseballLineup, rateFor, readDayRates, replanLineup } from "@fa/planner/mlb-lineup";
import { type GwinnettPlayer, type IlMoveIdea, type PickupCandidate, type PickupIdea, type PickupMoney, type RosterCounts, type RosterMoveStep, callUpIdeas, ilMoveIdeas, pickupIdeas } from "@fa/planner/mlb-pickups";
import { type Ruleset, loadRuleset } from "@fa/rules";
import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { gwinnettLineupHolds } from "@fa/autopilot";
import { autoSubmit, cancelOpenLineups } from "./auto";
import { decideAndRecord } from "./autopilot";
import { ledgerMoves } from "./baseball-moves";
import { bidsOut, nameKey } from "@fa/planner/mlb-offseason-moves";
import { repoFile } from "./env";
import { gwinnettMoneyInForce } from "./gwinnett-money";
import type { GwinnettMoney } from "@fa/rules";
import { GWINNETT_PITCHING_KIND, type PitchingConfig, contextFrom, matchupFile, pitcherGainFor, pitchingUrls, pitchingWeekPushText, planGwinnettPitching, startAdjustFor } from "./gwinnett-pitching";
import { HEARTBEAT_KIND } from "./watchdog";
import type { MatchupContext } from "@fa/planner/mlb-pitching";

export const GWINNETT = "gwinnett";
export const GWINNETT_TEAM_ID = "1db017ca-548e-4e3c-a419-863e4981d64d";
export const GWINNETT_LINEUP_TASK = "gwinnett-lineup";
export const GWINNETT_LINEUP_KIND = "gwinnett-lineup";
export const LINEUP_ACTOR = "planner:gwinnett-lineup";
export const MOVES_ACTOR = "planner:gwinnett-moves";
export const GWINNETT_EXECUTOR = "executor:fods-baseball";
export const GWINNETT_ROSTER_CHECK_KIND = "gwinnett-roster-check";
export const GWINNETT_SEASON_DATES = "gwinnett-season-dates";
/** The automatic lineup save was held by an open blocking exception or a pause (audit R-03): told once a day, holds nothing itself. */
export const GWINNETT_LINEUP_HELD = "gwinnett-lineup-held";
/** The roster page could not be read after the lineup was dealt with (audit B-20): told once, holds nothing. */
export const GWINNETT_MOVES_NOT_READ = "gwinnett-moves-not-read";
/** A failed morning run is tried again this many times, this far apart (audit R-02). */
export const MORNING_RETRIES = 2;
export const MORNING_RETRY_MINUTES = 30;
/** A planner started after the morning time still books the day's run until this Pacific hour (audit R-02). */
export const LATE_MORNING_UNTIL_HOUR = 20;
const OPEN = ["proposed", "awaiting_approval", "alerted", "submitted"] as const;

export interface GwinnettLineupConfig {
  season: number;
  /** MLB's regular season (statsapi `/seasons/<year>`): no run outside it. */
  regularSeason: { start: string; end: string };
  /** The morning run, Pacific ("08:30"). */
  morningPT: string;
  /** A later run this many minutes before a later slate's first pitch. */
  leadMinutes: number;
  /** Later runs a day, at most. */
  followUps: number;
  ratesPath: string;
  rulesetPath: string;
  pickups: { weekday: number; maxIdeas: number; minGain: number; minAav: number; taxLineM: number; overAllowedM: number; approvalHours: number };
  ilMoves: { approvalHours: number };
  /** The week before Opening Day: a morning run with no lineup, the call-ups only (docs/BASEBALL-SPRING.md). */
  spring?: { windowDays: number };
  /** MLB's call-ups of Gwinnett's minor leaguers → FODS's 26-man, on Kyle's Approve (`callUpIdeas`). */
  callUps?: { minGain: number; maxIdeas: number; spMax: number; approvalHours: number };
  /** The pitching plan (docs/BASEBALL-PITCHING.md). */
  pitching?: PitchingConfig;
  /**
   * The recorded game-day Lineup page (under `fixtures/`, with a locked row and an injured row) the reader's tests run
   * on. Until one is captured on a game day and set here, every lineup save waits for Kyle's Approve (audit X-04: the
   * reader's lock and injury signs were never seen on a real page).
   */
  gameDayCapture?: string | null;
  /**
   * The in-season blend (studies/PREREG-model-v5.md stage 5; mlb/models/ros-v1.json): with `on`, each regular-season
   * run reads MLB's season stats in its MLB connection and moves the day rates by the season so far (`inSeasonRates`).
   * Needs a day-rates file with the preseason rates (made Dec 23 2026 on); an older file's rows keep their rates.
   */
  inSeason?: InSeasonModel & { on: boolean };
}

export function gwinnettLineupConfig(read: () => string = () => readFileSync(repoFile("leagues/baseball/lineups.json"), "utf8"), money: (season: number) => GwinnettMoney = gwinnettMoneyInForce): GwinnettLineupConfig {
  const raw = JSON.parse(read()) as GwinnettLineupConfig;
  if (!raw.regularSeason?.start || !raw.regularSeason.end || !raw.ratesPath || !raw.rulesetPath) throw new Error("leagues/baseball/lineups.json needs regularSeason, ratesPath and rulesetPath");
  // The pickups' tax line and allowance come from the one file that holds them (audit H-14), in the file's millions.
  if (!raw.pickups) return raw;
  const m = money(raw.season);
  return { ...raw, pickups: { ...raw.pickups, taxLineM: m.taxLine / 1e6, overAllowedM: m.overMax / 1e6 } };
}

let ratesCache: { path: string; rates: DayRates } | undefined;
export function gwinnettRates(cfg: GwinnettLineupConfig): DayRates {
  if (ratesCache?.path !== cfg.ratesPath) ratesCache = { path: cfg.ratesPath, rates: readDayRates(parseDayRatesFile(JSON.parse(readFileSync(repoFile(cfg.ratesPath), "utf8")), cfg.ratesPath)) };
  return ratesCache.rates;
}

/** Why an automatic lineup save waits for Approve while the ruleset is a draft (audit B-10). */
export const DRAFT_RULESET_ASK = "the baseball ruleset is still a draft; lineups save themselves once you accept it";
/** Why an automatic lineup save waits for Approve until a game-day Lineup page was captured (audit X-04). */
export const GAME_DAY_PAGE_ASK = "FODS's Lineup page has not been seen on a game day yet (a locked and an injured row); lineups save themselves once one is captured and tested";

/** The asks that hold an automatic lineup save for Kyle's Approve, in the order the push says them (the site words the same holds: audit BUG-032). */
export function lineupSaveAsks(ruleset: Pick<Ruleset, "status">, cfg: Pick<GwinnettLineupConfig, "gameDayCapture">): string[] {
  return gwinnettLineupHolds({ rulesetStatus: ruleset.status, gameDayCapture: cfg.gameDayCapture }).map((h) => (h === "draft-ruleset" ? DRAFT_RULESET_ASK : GAME_DAY_PAGE_ASK));
}

export function gwinnettRuleset(cfg: GwinnettLineupConfig): Ruleset {
  const r = loadRuleset(JSON.parse(readFileSync(repoFile(cfg.rulesetPath), "utf8")));
  if (!r.ruleset) throw new Error(`the baseball ruleset does not load: ${r.issues.map((i) => i.message).join("; ")}`);
  return r.ruleset;
}

const pacific = (now: Date) => now.toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
const pacificWeekday = (now: Date) => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", weekday: "short" }).format(now));

export function inRegularSeason(cfg: Pick<GwinnettLineupConfig, "regularSeason">, day: string): boolean {
  return day >= cfg.regularSeason.start && day <= cfg.regularSeason.end;
}

/** The `spring.windowDays` days before Opening Day (the regular season's first day). */
export function inSpringWindow(cfg: Pick<GwinnettLineupConfig, "regularSeason" | "spring">, day: string): boolean {
  if (!cfg.spring) return false;
  const first = new Date(Date.parse(`${cfg.regularSeason.start}T12:00:00Z`) - cfg.spring.windowDays * 86_400_000).toISOString().slice(0, 10);
  return day >= first && day < cfg.regularSeason.start;
}

/** A local clock time on a day in a zone, as an instant. */
function localInstant(day: string, hhmm: string, tz = "America/Los_Angeles"): Date {
  const [h, m] = hhmm.split(":").map(Number);
  const guess = new Date(`${day}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00Z`);
  const shown = new Date(guess.toLocaleString("en-US", { timeZone: tz }));
  const utc = new Date(guess.toLocaleString("en-US", { timeZone: "UTC" }));
  return new Date(guess.getTime() + (utc.getTime() - shown.getTime()));
}

/** One run to book: when, why (the heartbeat's reason), the global key, and for a retry its kind and attempt. */
export interface GwinnettBooking {
  at: Date;
  reason: string;
  idempotencyKey: string;
  kind?: "morning" | "follow-up";
  attempt?: number;
}

/**
 * The morning run's booking for today (Pacific): a regular-season day's lineup, or a spring window day's roster check;
 * undefined on any other day. Once its time has passed it is undefined too, unless the caller says no run of today is
 * on record (`opts.late`, audit R-02: a planner started again after 8:30 AM PT): then the run is booked at once, under
 * the same key and reason as the morning's, so a run already booked is never booked twice.
 */
export function gwinnettMorningBooking(now: Date, cfg: GwinnettLineupConfig, opts: { late?: boolean } = {}): GwinnettBooking | undefined {
  const day = pacific(now);
  const spring = inSpringWindow(cfg, day);
  if (!inRegularSeason(cfg, day) && !spring) return undefined;
  const morning = localInstant(day, cfg.morningPT);
  const reason = `${cfg.morningPT} ${spring ? "spring roster check" : "lineup"}`;
  const idempotencyKey = `${GWINNETT}|lineup|${morning.toISOString()}`;
  if (morning > now) return { at: morning, reason, idempotencyKey };
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", hourCycle: "h23" }).format(now));
  if (!opts.late || hour >= LATE_MORNING_UNTIL_HOUR) return undefined;
  return { at: now, reason, idempotencyKey };
}

/**
 * Whether a Gwinnett morning run of today (Pacific) left a heartbeat: the planner books no late run then. Only a morning
 * run's (or its retry's) counts (audit BUG-069): the early run before an 11 AM Eastern game is a later-slate run, and its
 * heartbeat used to keep a planner restarted after 8:30 from booking the morning's IL moves, call-ups and pickups. A
 * heartbeat from before runs said their kind counts by its reason: a later slate's starts "before the".
 */
export async function gwinnettRanToday(db: Db, now: Date): Promise<boolean> {
  const rows = await db
    .select({ payload: snapshots.payload })
    .from(snapshots)
    .where(and(eq(snapshots.kind, HEARTBEAT_KIND), eq(snapshots.source, `worker:${GWINNETT_LINEUP_TASK}`), eq(snapshots.periodKey, pacific(now))));
  return rows.some((r) => {
    const p = (r.payload ?? {}) as { kind?: string; reason?: string };
    return p.kind !== undefined ? p.kind === "morning" : !(p.reason ?? "").startsWith("before the ");
  });
}

/** The retry of a failed morning run (audit R-02): 30 minutes on, twice at most, keyed on the day and the attempt. */
export function gwinnettRetryBooking(now: Date, date: string, attempt: number, cfg: Pick<GwinnettLineupConfig, "morningPT">): GwinnettBooking | undefined {
  if (attempt > MORNING_RETRIES) return undefined;
  const at = new Date(now.getTime() + MORNING_RETRY_MINUTES * 60_000);
  return { at, reason: `retry ${attempt} of the ${cfg.morningPT} run`, idempotencyKey: `${GWINNETT}|lineup|retry|${date}|${attempt}`, kind: "morning", attempt: attempt + 1 };
}

const ptClock = (d: Date) => d.toLocaleTimeString("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit" });

/**
 * A lineup run that stopped (audit R-02, B-20): the error, what the run had booked by then (the later slates, a retry)
 * and the lineup's result when the stop came after it. The task's push is built from it (`gwinnettFailureMessage`).
 */
export class GwinnettRunError extends Error {
  readonly signIn: boolean;
  constructor(
    cause: unknown,
    readonly info: { date: string; kind: "morning" | "follow-up"; booked: GwinnettBooking[]; lineup?: Pick<GwinnettLineupSnapshot, "outcome" | "note"> },
  ) {
    super((cause as Error)?.message ?? String(cause));
    this.name = "GwinnettRunError";
    this.signIn = cause instanceof LoginRequiredError;
  }
}

/** What the push says of a run that stopped: what was saved, never "not set" after a save, and when the next try is. */
export function gwinnettFailureMessage(e: unknown): string {
  const info = e instanceof GwinnettRunError ? e.info : undefined;
  const signIn = e instanceof GwinnettRunError ? e.signIn : e instanceof LoginRequiredError;
  const why = signIn ? "FODS asked for a sign-in the stored login did not get past" : `Gwinnett's lineup run stopped: ${((e as Error)?.message ?? String(e)).slice(0, 300)}`;
  const lineup = info?.lineup;
  const done = !lineup
    ? "Gwinnett's lineup was not set by this run."
    : lineup.outcome === "saved"
      ? `The lineup was saved and confirmed before that (${lineup.note}); what came after it was not done.`
      : lineup.outcome === "unchanged"
        ? "The lineup on FODS was already the best before that; what came after it was not done."
        : `The lineup's own result before that: ${lineup.outcome} (${lineup.note}).`;
  const next = [...(info?.booked ?? [])].sort((a, b) => a.at.getTime() - b.at.getTime())[0];
  const when = next ? `The next try is at ${ptClock(next.at)} PT (${next.reason}).` : "No other run is booked today: the next is tomorrow morning's.";
  return `${why}. ${done} ${when}${signIn ? " If it keeps failing, sign in on FODS and check the stored login." : ""}`;
}

/**
 * The day's later runs: `leadMinutes` before the first pitch of a later slate among Gwinnett's clubs, a slate being the
 * games starting within two hours of its first; only those still ahead by the lead plus 30 minutes, at most `followUps`.
 * When there are more slates than runs, the runs go to the slates with the most of Gwinnett's players (`gwinnettClubs`:
 * each club with how many of his players it has, or a set, one each), a tie to the later slate (audit D-19: the two
 * earliest used to take both, so an evening slate where most games are was never rechecked).
 */
export function gwinnettFollowUps(clubs: ReadonlyMap<number, TeamDay>, gwinnettClubs: ReadonlyMap<number, number> | ReadonlySet<number>, now: Date, cfg: Pick<GwinnettLineupConfig, "leadMinutes" | "followUps">): GwinnettBooking[] {
  const lead = cfg.leadMinutes * 60_000;
  const weights: Array<[number, number]> = gwinnettClubs instanceof Map ? [...gwinnettClubs] : [...gwinnettClubs].map((id) => [id, 1]);
  const players = new Map<number, number>();
  for (const [id, n] of weights) {
    const s = clubs.get(id)?.firstPitch;
    if (!s) continue;
    const t = new Date(s).getTime();
    players.set(t, (players.get(t) ?? 0) + n);
  }
  const starts = [...players.keys()].filter((t) => t - lead > now.getTime() + 30 * 60_000).sort((a, b) => a - b);
  const slates: Array<{ first: number; players: number }> = [];
  for (const t of starts) {
    const last = slates.at(-1);
    if (last && t < last.first + 2 * 3_600_000) last.players += players.get(t)!;
    else slates.push({ first: t, players: players.get(t)! });
  }
  const chosen = [...slates].sort((a, b) => b.players - a.players || b.first - a.first).slice(0, Math.max(0, cfg.followUps));
  return chosen
    .sort((a, b) => a.first - b.first)
    .map((s) => {
      const at = new Date(s.first - lead);
      return { at, reason: `before the ${ptClock(new Date(s.first))} PT slate`, idempotencyKey: `${GWINNETT}|lineup|${at.toISOString()}` };
    });
}

/** The day after `day` (YYYY-MM-DD). */
const nextDay = (day: string) => new Date(Date.parse(`${day}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/**
 * Tomorrow's early run (audit D-21): when a game of Gwinnett's clubs starts before the morning run plus the lead (9:10
 * AM PT: an 11:05 AM Eastern holiday game, an overseas series), a run `leadMinutes` before that first pitch, booked the
 * day before from the schedule the day's run reads anyway, so those players are set before they lock. It is a later-slate
 * run (it saves the lineup and books nothing); the 8:30 run still comes. Undefined on any other day.
 */
export function gwinnettEarlyBooking(tomorrow: ReadonlyMap<number, TeamDay>, gwinnettClubs: ReadonlyMap<number, number> | ReadonlySet<number>, day: string, now: Date, cfg: Pick<GwinnettLineupConfig, "regularSeason" | "morningPT" | "leadMinutes">): GwinnettBooking | undefined {
  if (!inRegularSeason(cfg, day)) return undefined;
  const ids = gwinnettClubs instanceof Map ? [...gwinnettClubs.keys()] : [...gwinnettClubs];
  const first = ids
    .map((id) => tomorrow.get(id)?.firstPitch)
    .filter((t): t is string => !!t)
    .map((t) => new Date(t).getTime())
    .sort((a, b) => a - b)[0];
  if (first === undefined) return undefined;
  const at = new Date(first - cfg.leadMinutes * 60_000);
  if (at.getTime() >= localInstant(day, cfg.morningPT).getTime() || at.getTime() <= now.getTime()) return undefined;
  return { at, reason: `before the ${ptClock(new Date(first))} PT slate (ahead of the ${cfg.morningPT} run)`, idempotencyKey: `${GWINNETT}|lineup|${at.toISOString()}` };
}

/** The roster page's players as the pickups and IL moves see them. */
export function gwinnettPlayers(page: BaseballRosterPage, rates: DayRates): GwinnettPlayer[] {
  const out: GwinnettPlayer[] = [];
  for (const p of page.players) {
    if (p.status === "restricted" || p.status === "other") continue;
    // FODS id, else a name one player holds (audit H-16: half the rates file has no FODS id, so a pickup since
    // would otherwise have no rate and no MLBAM id here, and no IL move or call-up).
    const rate = rateFor(rates, { fodsId: p.id, name: p.name });
    const opts = optionsUsed(p.options);
    out.push({
      fodsId: p.id,
      name: p.name,
      status: p.status,
      ...(rate ? { rate } : {}),
      ...(rate?.mlbam ? { mlbam: rate.mlbam } : {}),
      // Three option years to start (CBA "Rosters"); a sixth send-down in a season needs waivers.
      optionable: !!opts && opts.years < 3 && opts.thisSeason < 5,
      positions: p.positions,
    });
  }
  return out;
}

export function rosterCounts(page: BaseballRosterPage): RosterCounts | undefined {
  const a = page.counts["26-Man"];
  const f = page.counts["40-Man"];
  if (!a?.max || !f?.max) return undefined;
  return { active: a.n, activeMax: a.max, forty: f.n, fortyMax: f.max };
}

export function pickupMoney(page: BaseballRosterPage, cfg: GwinnettLineupConfig): PickupMoney | undefined {
  const year = String(cfg.season);
  const payroll = page.financials["Total Payroll"]?.[year];
  if (payroll === undefined) return undefined;
  const line = page.financials["Luxury Tax Limit"]?.[year];
  return { payrollM: payroll / 1e6, taxLineM: line !== undefined ? line / 1e6 : cfg.pickups.taxLineM, overAllowedM: cfg.pickups.overAllowedM, minAav: cfg.pickups.minAav };
}

async function latestSnapshot<T>(db: Db, kind: string, periodKey?: string, leagueId: string | null = GWINNETT): Promise<{ payload: T; fetchedAt: Date } | undefined> {
  const where = [eq(snapshots.kind, kind), ...(leagueId ? [eq(snapshots.leagueId, leagueId)] : []), ...(periodKey ? [eq(snapshots.periodKey, periodKey)] : [])];
  const [row] = await db.select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt }).from(snapshots).where(and(...where)).orderBy(desc(snapshots.fetchedAt)).limit(1);
  return row ? { payload: row.payload as T, fetchedAt: row.fetchedAt } : undefined;
}

/** What the site's Lineup tab shows and a later run compares against. */
export interface GwinnettLineupSnapshot {
  date: string;
  readAt: string;
  kind: "morning" | "follow-up";
  page: LineupPage;
  plan: BaseballLineupPlan;
  /** The slots FODS confirmed after the save (or the page's own, when nothing changed). */
  saved?: Record<string, string>;
  outcome: "saved" | "unchanged" | "waiting" | "failed" | "not-run";
  note: string;
  clubs: Array<{ teamId: number; games: number; firstPitch: string; lineupsPosted: boolean }>;
}

export interface GwinnettRunDeps {
  now: Date;
  /** The ruleset in force, in place of the config's file (tests: an accepted copy, to reach the automatic save). */
  ruleset?: Ruleset;
  kind: "morning" | "follow-up";
  /** Public JSON through one Browserless connection (`fetchJsonsInBrowser`). */
  fetchJsons: (urls: string[]) => Promise<Array<{ url: string; json?: unknown; error?: string }>>;
  /** The cloud FODS browser with the lineup write (and nothing else) allowed. */
  openFods: () => FodsBrowser & { close?: () => Promise<void> };
  notify: (p: { title: string; body: string; mode: "approve" | "manual" | "info"; actionId?: string; expiresAt?: Date; kind: string; priority?: 1 | 2 | 3 | 4 | 5 }) => Promise<void>;
  /** Book a later run (the task's own trigger with a delay and a global key): a later slate's, or a failed morning's retry. */
  book?: (b: GwinnettBooking) => Promise<void>;
  /** Which try of the morning run this is (1 when left out): a failed one books the next, `MORNING_RETRIES` at most. */
  attempt?: number;
  /** Store the wake token so Approve starts the executor at once. */
  arm?: (actionId: string, expiresAt: Date) => Promise<unknown>;
  config?: GwinnettLineupConfig;
  warn?: (message: string, data?: Record<string, unknown>) => void;
}

export interface GwinnettRunResult {
  date: string;
  note: string;
  outcome?: GwinnettLineupSnapshot["outcome"];
  changes?: number;
  booked?: string[];
  /** The same runs with their reasons, for the task's heartbeat (the watchdog follows each: audit R-04). */
  bookedRuns?: Array<{ at: string; reason: string }>;
  /** The roster page was not read after the lineup (audit B-20): why, in a line. The lineup's result stands. */
  movesNote?: string;
  ilMoves?: string[];
  pickups?: string[];
  callUps?: string[];
  /** The pitching plan's line: starts in the window, the arm used. */
  pitching?: string;
}

const toPage = (p: BaseballLineupPage): LineupPage => ({ teamId: p.teamId, date: p.date, caps: p.caps, rows: p.rows.map((r) => ({ id: r.id, name: r.name, positions: r.positions, ...(r.mlbTeam ? { mlbTeam: r.mlbTeam } : {}), slot: r.slot, options: r.options, locked: r.locked, il: r.il, minors: r.minors, sent: r.sent, ...(r.held ? { held: r.held } : {}) })) });

function samePlacement(plan: BaseballLineupPlan, saved: Record<string, string> | undefined): boolean {
  if (!saved) return false;
  return plan.lineup.every((a) => saved[a.id] === a.slot);
}

/** What a run has done so far, kept outside it so a stop part way still says it (audits R-02, B-20). */
interface RunState {
  /** MLB's day for each club, once the schedule was read. */
  clubs?: Map<number, TeamDay>;
  /** The later slates were booked (from FODS's page): the catch books none again. */
  followUpsBooked: boolean;
  booked: GwinnettBooking[];
  /** The lineup's result, once it was dealt with. */
  lineup?: Pick<GwinnettLineupSnapshot, "outcome" | "note">;
}

/** Gwinnett's clubs on a lineup page, each with how many of its players not in the minors or on the IL it has. */
const clubsOn = (page: LineupPage): Map<number, number> => {
  const out = new Map<number, number>();
  for (const r of page.rows) {
    if (r.minors || r.il) continue;
    const id = mlbTeamId(r.mlbTeam);
    if (id !== undefined) out.set(id, (out.get(id) ?? 0) + 1);
  }
  return out;
};

/**
 * One lineup run: read, plan, save by itself (tier auto), push what changed; in the morning, IL moves and pickups.
 *
 * A run that stops throws a `GwinnettRunError` after booking what the day still needs (audit R-02): the later slates
 * whenever MLB's schedule was read (from FODS's page, else the last page stored, else every club playing), and for a
 * morning run that set no lineup one retry 30 minutes on. The error carries those bookings and the lineup's result.
 */
export async function runGwinnettLineup(db: Db, deps: GwinnettRunDeps): Promise<GwinnettRunResult> {
  const cfg = deps.config ?? gwinnettLineupConfig();
  const date = easternDay(deps.now);
  const state: RunState = { followUpsBooked: false, booked: [] };
  const book = async (list: readonly GwinnettBooking[]) => {
    for (const b of list) {
      if (state.booked.some((x) => x.idempotencyKey === b.idempotencyKey)) continue;
      try {
        await deps.book?.(b);
        if (deps.book) state.booked.push(b);
      } catch (e) {
        deps.warn?.("gwinnett: a later lineup run was not booked", { at: b.at.toISOString(), error: (e as Error).message });
      }
    }
  };
  try {
    const result = await runGwinnettDay(db, deps, cfg, date, state, book);
    if (state.booked.length) {
      result.booked = state.booked.map((b) => b.at.toISOString());
      result.bookedRuns = state.booked.map((b) => ({ at: b.at.toISOString(), reason: b.reason }));
    }
    return result;
  } catch (e) {
    // The later slates, whatever stopped the run: the same keys as the morning's bookings, so none is booked twice.
    if (state.clubs && !state.followUpsBooked) {
      const last = await latestSnapshot<GwinnettLineupSnapshot>(db, GWINNETT_LINEUP_KIND).catch(() => undefined);
      const mine = last ? clubsOn(last.payload.page) : new Set(state.clubs.keys());
      await book(gwinnettFollowUps(state.clubs, mine.size ? mine : new Set(state.clubs.keys()), deps.now, cfg));
    }
    // A morning that set no lineup is tried again; one that saved it and stopped later is not.
    if (deps.kind === "morning" && !state.lineup) {
      const retry = gwinnettRetryBooking(deps.now, date, deps.attempt ?? 1, cfg);
      if (retry) await book([retry]);
    }
    throw new GwinnettRunError(e, { date, kind: deps.kind, booked: state.booked, ...(state.lineup ? { lineup: state.lineup } : {}) });
  }
}

/** Gwinnett's clubs at the last read: the newest lineup page's, else the spring check's active players' MLB clubs. */
async function lastClubs(db: Db): Promise<Map<number, number> | undefined> {
  const lineup = await latestSnapshot<GwinnettLineupSnapshot>(db, GWINNETT_LINEUP_KIND);
  if (lineup) return clubsOn(lineup.payload.page);
  const check = await latestSnapshot<GwinnettRosterCheck>(db, GWINNETT_ROSTER_CHECK_KIND);
  if (!check) return undefined;
  const out = new Map<number, number>();
  for (const p of check.payload.players) if (p.status === "active" && p.mlb?.teamId !== undefined) out.set(p.mlb.teamId, (out.get(p.mlb.teamId) ?? 0) + 1);
  return out.size ? out : undefined;
}

/** Book tomorrow's early run from its schedule as read (audit D-21); a read that failed is a warning, never a stop. */
async function bookEarly(db: Db, deps: GwinnettRunDeps, cfg: GwinnettLineupConfig, read: { json?: unknown; error?: string } | undefined, tomorrow: string, book: (list: readonly GwinnettBooking[]) => Promise<void>, clubs?: ReadonlyMap<number, number>): Promise<void> {
  try {
    if (!read?.json) throw new Error(read?.error ?? "no answer");
    const days = teamDays(playableGames(parseMlbSchedule(read.json, tomorrow)));
    const mine = clubs ?? (await lastClubs(db)) ?? new Set(days.keys());
    const early = gwinnettEarlyBooking(days, mine, tomorrow, deps.now, cfg);
    if (early) await book([early]);
  } catch (e) {
    deps.warn?.("gwinnett: tomorrow's schedule was not read; no run booked before an early game", { tomorrow, error: (e as Error).message });
  }
}

async function runGwinnettDay(db: Db, deps: GwinnettRunDeps, cfg: GwinnettLineupConfig, date: string, state: RunState, book: (list: readonly GwinnettBooking[]) => Promise<void>): Promise<GwinnettRunResult> {
  const { now } = deps;
  // The morning run first closes Gwinnett's asks Kyle did not approve in time (audit B-02), so the pickups and roster
  // moves read them as lapsed (left alone 3 days: `leftAlone`) and not as waiting. Never fails the run.
  if (deps.kind === "morning") {
    try {
      const lapsed = await expireLapsed(db, now, { leagueId: GWINNETT });
      if (lapsed.length) deps.warn?.("gwinnett: asks not approved in time were expired", { expired: lapsed });
    } catch (e) {
      deps.warn?.("gwinnett: the sweep of lapsed asks failed; the run goes on", { error: (e as Error).message });
    }
  }
  if (inSpringWindow(cfg, date)) return runGwinnettSpring(db, deps, cfg, date, book);
  if (!inRegularSeason(cfg, date)) return { date, note: `${date} is not a regular-season day (${cfg.regularSeason.start} to ${cfg.regularSeason.end}): nothing read` };
  const ruleset = deps.ruleset ?? gwinnettRuleset(cfg);
  let rates = gwinnettRates(cfg);

  // MLB first (one connection): an off day opens no FODS browser. In the morning, MLB's moves; every run, where MLB
  // has each player Gwinnett had at the last read (the same connection: no Browserless unit more), so the lineup
  // scores nobody MLB has on its IL or in the minors (audit D-18), and the morning's call-ups and IL moves.
  const yesterday = new Date(Date.parse(`${date}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const ids = await gwinnettMlbIds(db, rates);
  const peopleUrl = ids.length ? mlbPeopleUrl(ids) : undefined;
  // The pitching plan's reads (the same connection): the clubs' batting by hand for the start values, every run; the
  // schedule around today for the week's plan, in the morning.
  let file: ReturnType<typeof matchupFile> | undefined;
  try {
    file = cfg.pitching ? matchupFile(cfg.pitching.matchupsPath) : undefined;
  } catch (e) {
    deps.warn?.("gwinnett pitching: the matchup file does not load; starts at points per start", { error: (e as Error).message });
  }
  const pUrls = file && cfg.pitching ? pitchingUrls(date, cfg.season, cfg.pitching) : undefined;
  const txUrl = deps.kind === "morning" ? mlbTransactionsUrl(yesterday, date) : undefined;
  // Tomorrow's schedule, in the morning (audit D-21): a game before the 8:30 run plus the lead gets a run before it.
  const tomorrow = nextDay(date);
  const tomorrowUrl = deps.kind === "morning" && inRegularSeason(cfg, tomorrow) ? mlbScheduleUrl(tomorrow) : undefined;
  // The season so far, for the in-season blend (the same connection), once a game has been played.
  const ytdUrls = cfg.inSeason?.on && date > cfg.regularSeason.start ? ([mlbSeasonStatsUrl(cfg.season, "hitting"), mlbSeasonStatsUrl(cfg.season, "pitching")] as const) : undefined;
  const urls = [
    mlbScheduleUrl(date),
    ...(txUrl ? [txUrl] : []),
    ...(peopleUrl ? [peopleUrl] : []),
    ...(pUrls ? [pUrls.splits, ...(deps.kind === "morning" ? [pUrls.range] : [])] : []),
    ...(tomorrowUrl ? [tomorrowUrl] : []),
    ...(ytdUrls ?? []),
  ];
  const got = await deps.fetchJsons(urls);
  if (ytdUrls && cfg.inSeason) {
    try {
      const [h, p] = ytdUrls.map((u) => got.find((g) => g.url === u));
      if (!h?.json || !p?.json) throw new Error(h?.error ?? p?.error ?? "no answer");
      rates = inSeasonRates(rates, { asOf: date, hitting: parseMlbSeasonStats(h.json, "hitting"), pitching: parseMlbSeasonStats(p.json, "pitching") }, cfg.inSeason, ruleset);
    } catch (e) {
      deps.warn?.("gwinnett in season: MLB's season stats were not read; the day rates are the preseason ones this run", { error: (e as Error).message });
    }
  }
  const schedule = got.find((g) => g.url === urls[0]);
  if (!schedule?.json) throw new Error(`MLB's schedule was not read: ${schedule?.error ?? "no answer"}`);
  const games = playableGames(parseMlbSchedule(schedule.json, date));
  if (tomorrowUrl) await bookEarly(db, deps, cfg, got.find((g) => g.url === tomorrowUrl), tomorrow, book);
  if (!games.length) return { date, note: `no MLB games on ${date}: nothing to set` };
  const clubs = teamDays(games);
  state.clubs = clubs;
  const tx = txUrl ? got.find((g) => g.url === txUrl) : undefined;
  const events = tx?.json ? parseMlbRosterEvents(tx.json) : [];
  if (tx && !tx.json) deps.warn?.("gwinnett: MLB's roster moves were not read; no IL moves this morning", { error: tx.error });
  const ppl = peopleUrl ? got.find((g) => g.url === peopleUrl) : undefined;
  const levels = ppl?.json ? parseMlbPeople(ppl.json) : undefined;
  if (ppl && !ppl.json) deps.warn?.("gwinnett: where MLB has each player was not read; the lineup goes on FODS's IL alone, no call-ups this run", { error: ppl.error });
  const mlbNow = { ...(levels ? { mlbLevels: levels } : {}), ...(events.length ? { mlbEvents: events } : {}) };
  const splits = pUrls ? got.find((g) => g.url === pUrls.splits) : undefined;
  const rangeRead = pUrls && deps.kind === "morning" ? got.find((g) => g.url === pUrls.range) : undefined;
  const ctx: MatchupContext | undefined = file ? contextFrom(file, splits?.json, deps.warn) : undefined;
  const startAdjust = ctx ? startAdjustFor(ctx) : undefined;

  // A later run: the morning's page with the new schedule; the same placement as saved → no FODS browser.
  const prior = await latestSnapshot<GwinnettLineupSnapshot>(db, GWINNETT_LINEUP_KIND, date);
  if (deps.kind === "follow-up" && prior?.payload.saved) {
    const replan = planBaseballLineup({ page: prior.payload.page, ruleset, rates, clubs, ...(startAdjust ? { startAdjust } : {}), ...mlbNow });
    if (samePlacement(replan, prior.payload.saved)) return { date, note: "the best lineup is the one saved this morning: FODS not opened", outcome: "unchanged", changes: 0 };
  }

  const daysLeft = Math.max(0, Math.round((Date.parse(`${cfg.regularSeason.end}T12:00:00Z`) - Date.parse(`${date}T12:00:00Z`)) / 86_400_000) + 1);
  const spMax = cfg.callUps?.spMax ?? 6;
  const pickupsDay = deps.kind === "morning" && pacificWeekday(now) === cfg.pickups.weekday;
  // The pickups' pitchers are priced before FODS is opened (audit P-11: the step used to run inside the browser's
  // billed session), on the last lineup page stored; the prices stand when this morning's page has the same pitchers.
  let priced: { gain: ReturnType<typeof pitcherGainFor>; pool: PickupCandidate[] } | undefined;
  if (pickupsDay && cfg.pitching) {
    try {
      const last = await latestSnapshot<GwinnettLineupSnapshot>(db, GWINNETT_LINEUP_KIND);
      const pool = await freeAgentPool(db, rates);
      if (last) {
        const gain = pitcherGainFor({ page: last.payload.page, rates, spCap: last.payload.plan.caps?.SP ?? 2, rpCap: last.payload.plan.caps?.RP ?? 4, daysLeft, spMax });
        for (const c of pool) gain(c);
        priced = { gain, pool };
      }
    } catch (e) {
      deps.warn?.("gwinnett pickups: the pitchers were not priced ahead; priced with the page open", { error: (e as Error).message });
    }
  }

  const browser = deps.openFods();
  const result: GwinnettRunResult = { date, note: "" };
  try {
    const got = await browser.get(baseballLineupUrl({ teamId: GWINNETT_TEAM_ID, date }));
    if (isSignInPage(got)) throw new LoginRequiredError(got.finalUrl);
    if (got.status >= 400) throw new Error(`FODS answered HTTP ${got.status} for the Lineup page`);
    // The reopen rule compares a row's end with this read (audit B-05): the wall clock, as the ledger's events are.
    const pageReadAt = new Date();
    const page = toPage(parseBaseballLineupPage(got.html));
    if (deps.kind === "morning") {
      // The later slates' runs, before anything else can stop the run.
      await book(gwinnettFollowUps(clubs, clubsOn(page), now, cfg));
      state.followUpsBooked = true;
    }
    const plan = planBaseballLineup({ page, ruleset, rates, clubs, ...(startAdjust ? { startAdjust } : {}), ...mlbNow });
    const snap: GwinnettLineupSnapshot = {
      date,
      readAt: now.toISOString(),
      kind: deps.kind,
      page,
      plan,
      outcome: "unchanged",
      note: "",
      clubs: [...clubs].map(([teamId, d]) => ({ teamId, games: d.games, firstPitch: d.firstPitch, lineupsPosted: d.lineupsPosted })),
    };
    const lineup = await saveLineup(db, { browser, page, pageReadAt, plan, ruleset, now, date, deps, cfg });
    state.lineup = { outcome: lineup.outcome, note: lineup.note };
    Object.assign(snap, lineup);
    await saveSnapshot(db, { leagueId: GWINNETT, source: "worker", kind: GWINNETT_LINEUP_KIND, periodKey: date, fetchedAt: now, payload: snap });
    result.outcome = snap.outcome;
    result.changes = plan.changes.length;
    result.note = snap.note;

    if (deps.kind === "morning") {
      // The pitching week: the reads already made, nothing opened.
      const spCap = plan.caps.SP ?? 2;
      const rpCap = plan.caps.RP ?? 4;
      let pitching: ReturnType<typeof planGwinnettPitching> | undefined;
      if (ctx && cfg.pitching && rangeRead?.json) {
        try {
          const owned = await ownedOnAaa(db);
          pitching = planGwinnettPitching({ date, now, page, rates, ctx, rangeJson: rangeRead.json, cfg: cfg.pitching, spCap, rpCap, ...(levels ? { levels } : {}), ...(owned?.size ? { owned } : {}), daysLeft, spMax, splitsRead: !!splits?.json });
          await saveSnapshot(db, { leagueId: GWINNETT, source: "worker", kind: GWINNETT_PITCHING_KIND, periodKey: date, fetchedAt: now, payload: pitching });
          const starts = pitching.week.days.reduce((t, d) => t + d.starts.reduce((u, x) => u + x.prob, 0), 0);
          result.pitching = `${Math.round(starts * 10) / 10} starts in ${pitching.week.days.length} days (${pitching.source.arm})`;
        } catch (e) {
          deps.warn?.("gwinnett pitching: no plan this morning", { error: (e as Error).message });
        }
      } else if (rangeRead && !rangeRead.json) deps.warn?.("gwinnett pitching: MLB's schedule around today was not read; no plan this morning", { error: rangeRead.error });
      // IL moves and pickups need the roster page (counts, options, money). A stop here never undoes what the run said
      // of the lineup (audit B-20): it is its own note, its own exception and one push.
      try {
        const rp = await browser.get(baseballUrls.roster(GWINNETT_TEAM_ID));
        if (isSignInPage(rp)) throw new LoginRequiredError(rp.finalUrl);
        const roster = parseBaseballRoster(rp.html);
        const odd = roster.players.filter((p) => p.statusUnrecognised);
        if (odd.length) deps.warn?.("gwinnett: roster statuses not recognised; those players are left out of the moves", { players: odd.map((p) => `${p.name}: "${p.statusText}"`) });
        const players = gwinnettPlayers(roster, rates);
        const counts = rosterCounts(roster);
        const sp = roster.counts["SP on 26-Man"];
        // Where MLB has each player decides (audit R-12: a placement before Opening Day, in the All-Star break or on a
        // morning the run failed was never seen from a two-day window of moves); the moves add today's and the lengths.
        if (counts && (events.length || levels?.size)) result.ilMoves = await proposeIlMoves(db, { players, counts, ...(sp ? { spOnActive: sp.n, ...(sp.max !== undefined ? { spMax: sp.max } : {}) } : {}), events: ilStandings(levels, events, date), ...(levels?.size ? { levels } : {}), now, date, cfg, deps });
        if (counts && levels?.size && cfg.callUps) {
          const start = Date.parse(`${cfg.regularSeason.start}T12:00:00Z`);
          const end = Date.parse(`${cfg.regularSeason.end}T12:00:00Z`);
          const restOfSeason = Math.max(0, Math.min(1, (end - now.getTime()) / (end - start)));
          result.callUps = await proposeCallUps(db, { players, counts, levels, spOnActive: sp?.n, restOfSeason, now, date, cfg, deps });
        }
        if (counts && pickupsDay) {
          const live = cfg.pitching ? pitcherGainFor({ page, rates, spCap, rpCap, daysLeft, spMax }) : undefined;
          // The prices made before the browser opened stand when the page has the same pitchers and slots.
          const pitcherGain = live && priced && priced.gain.signature === live.signature ? priced.gain : live;
          result.pickups = await proposePickups(db, { browser, roster, players, counts, rates, ruleset, now, date, cfg, deps, ...(priced ? { pool: priced.pool } : {}), ...(pitcherGain ? { pitcherGain } : {}) });
        }
        await resolveOpenExceptions(db, GWINNETT, GWINNETT_MOVES_NOT_READ, "the roster page was read again").catch(() => undefined);
      } catch (e) {
        const signIn = e instanceof LoginRequiredError;
        result.movesNote = `IL moves, call-ups and pickups not looked at: ${signIn ? "FODS asked for a sign-in on the roster page" : (e as Error).message.slice(0, 200)}`;
        deps.warn?.("gwinnett: IL moves and pickups not looked at this morning", { error: (e as Error).message });
        const message = `Gwinnett's ${result.movesNote}. The lineup's own result stands: ${snap.outcome} (${snap.note}). Tomorrow morning's run looks again.`;
        const raised = await raiseException(db, { leagueId: GWINNETT, kind: GWINNETT_MOVES_NOT_READ, message, blocks: false, dedupeOn: "Gwinnett's IL moves" }).catch(() => undefined);
        if (raised?.created) await deps.notify({ title: "Gwinnett: IL moves and pickups not looked at", body: message, mode: "info", kind: "gwinnett-moves-not-read", priority: 3 }).catch(() => undefined);
      }
      if (pitching && pickupsDay) {
        try {
          const push = pitchingWeekPushText(pitching.week, pitching.streamers);
          await deps.notify({ title: push.title, body: push.body, mode: "info", kind: "gwinnett-pitching", priority: 2 });
        } catch (e) {
          deps.warn?.("gwinnett pitching: the week's push was not sent", { error: (e as Error).message });
        }
      }
    }
  } finally {
    await browser.close?.();
  }
  return result;
}

/** MLBAM ids of everyone on Gwinnett at the last read: the newest lineup snapshot's rows, else the spring check's. */
export async function gwinnettMlbIds(db: Db, rates: DayRates): Promise<number[]> {
  const lineup = await latestSnapshot<GwinnettLineupSnapshot>(db, GWINNETT_LINEUP_KIND);
  const check = lineup ? undefined : await latestSnapshot<GwinnettRosterCheck>(db, GWINNETT_ROSTER_CHECK_KIND);
  // The same lookup as the lineup's (audit H-16): FODS id, the MLBAM id the check stored, a name one player holds.
  const people: Array<{ fodsId: string; mlbam?: number; name: string }> = lineup ? lineup.payload.page.rows.map((r) => ({ fodsId: r.id, name: r.name })) : (check?.payload.players ?? []);
  return [...new Set(people.map((p) => p.mlbam ?? rateFor(rates, p)?.mlbam).filter((m): m is number => m !== undefined))];
}

/** The spring check's snapshot: who was where, and the call-ups proposed. */
export interface GwinnettRosterCheck {
  date: string;
  readAt: string;
  openingDay: { config: string; mlb?: string };
  counts: RosterCounts;
  players: Array<{ fodsId: string; name: string; status: string; mlbam?: number; mlb?: MlbWhere }>;
  /** Call-up rows proposed (none since audit BUG-042: a spring morning only previews them). */
  callUps: string[];
  /** Who would come up on Opening Day, as the spring morning read it (shown, never proposed: audit BUG-042). */
  wouldCallUp?: Array<{ why: string; steps: RosterMoveStep[]; needs: string[] }>;
  note: string;
}

/** MLB's season dates (statsapi `/seasons/<year>`). */
export const gwinnettSeasonUrl = (season: number) => `https://statsapi.mlb.com/api/v1/seasons/${season}?sportId=1`;

/**
 * MLB's regular season from the `/seasons/<season>` answer; undefined when it is not that season's (a `seasonId` that
 * names another) or names no dates.
 */
export function parseMlbSeasonDates(json: unknown, season: number): { season: number; start?: string; end?: string } | undefined {
  const s = ((json as { seasons?: Array<{ seasonId?: string; regularSeasonStartDate?: string; regularSeasonEndDate?: string }> } | undefined)?.seasons ?? [])[0];
  if (!s || (s.seasonId !== undefined && s.seasonId !== String(season))) return undefined;
  const iso = (d?: string) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : undefined);
  const start = iso(s.regularSeasonStartDate);
  const end = iso(s.regularSeasonEndDate);
  if (!start && !end) return undefined;
  return { season, ...(start ? { start } : {}), ...(end ? { end } : {}) };
}

/** From this day of each year (MM-DD) the season dates are checked each morning (audit R-23). */
export const SEASON_CHECK_FROM = "02-01";

/**
 * Which MLB season the morning's check reads on `day` (Pacific), if any (audit R-23): from Feb 1 of the config's
 * Opening Day's year to the day before it, the config's season (has MLB moved the dates?); from Feb 1 of any year after
 * the config's last day, that year's (the config has run out). In the season, and from its end to the next Feb 1,
 * nothing.
 */
export function seasonDatesToRead(cfg: Pick<GwinnettLineupConfig, "season" | "regularSeason">, day: string): number | undefined {
  const year = Number(day.slice(0, 4));
  const { start, end } = cfg.regularSeason;
  if (day > end) return year > Number(end.slice(0, 4)) && day >= `${year}-${SEASON_CHECK_FROM}` ? year : undefined;
  return day < start && day >= `${start.slice(0, 4)}-${SEASON_CHECK_FROM}` ? cfg.season : undefined;
}

export interface SeasonDatesAlert {
  /** The message's start, the exception's dedupe prefix: one open (or raised in the last week) per season and problem. */
  key: string;
  title: string;
  message: string;
}

/**
 * What the season dates check says on `day` (audit R-23): the config's season is over and a new one is coming (no
 * lineup run, spring check or call-up will happen until a chat moves the config), or MLB's dates for the config's
 * season differ from it. `mlb` is MLB's answer for `seasonDatesToRead`'s season, when it was read.
 */
export function gwinnettSeasonDatesCheck(cfg: Pick<GwinnettLineupConfig, "season" | "regularSeason">, day: string, mlb?: { season: number; start?: string; end?: string }): SeasonDatesAlert | undefined {
  const season = seasonDatesToRead(cfg, day);
  if (season === undefined) return undefined;
  const { start, end } = cfg.regularSeason;
  if (season !== cfg.season) {
    const key = `Gwinnett's season dates (${season}): leagues/baseball/lineups.json is still on ${cfg.season}`;
    const theirs = mlb?.season === season && mlb.start ? ` MLB's ${season} regular season is ${mlb.start} to ${mlb.end ?? "a date not yet named"}.` : "";
    return {
      key,
      title: `Gwinnett: the ${season} season is not set up`,
      message: `${key} (${start} to ${end}), so no lineup run, spring roster check or call-up will happen in ${season}.${theirs} A chat on the repo moves season, regularSeason, ratesPath and pitching.matchupsPath to ${season}, with that season's day rates and matchup file.`,
    };
  }
  if (mlb?.season !== season) return undefined;
  const moved = [
    mlb.start && mlb.start !== start ? `Opening Day is now ${mlb.start} (the config says ${start})` : "",
    mlb.end && mlb.end !== end ? `the last day is now ${mlb.end} (the config says ${end})` : "",
  ].filter(Boolean);
  if (!moved.length) return undefined;
  const key = `Gwinnett's season dates (${season}): MLB's dates moved`;
  return {
    key,
    title: mlb.start && mlb.start !== start ? "Gwinnett: MLB's Opening Day moved" : "Gwinnett: MLB's season dates moved",
    message: `${key}: ${moved.join(" and ")}. The lineup runs and the spring checks follow leagues/baseball/lineups.json: a chat on the repo moves regularSeason before then.`,
  };
}

/** The player values' date for `season` (`fixtures/models/mlb-values-<season>.json`); undefined when it is not there. */
export function gwinnettValuesDate(season: number, read: (path: string) => string = (p) => readFileSync(repoFile(p), "utf8")): string | undefined {
  let text: string;
  try {
    text = read(MLB_VALUES_FILE(season));
  } catch {
    return undefined;
  }
  return parseMlbValuesFile(JSON.parse(text), MLB_VALUES_FILE(season)).modelDate;
}

/**
 * The day rates made before the player values the other baseball jobs run on (audit H-17): the lineups, call-ups and
 * pickups would run on older projections than the report, rivals, deadline and money pages. Told from Feb 1 with the
 * season dates check and in the spring check, so a chat reruns `pnpm baseball:rates` before Opening Day.
 */
export function gwinnettRatesCheck(cfg: Pick<GwinnettLineupConfig, "ratesPath">, ratesMadeAt: string | undefined, valuesDate: string | undefined): SeasonDatesAlert | undefined {
  if (!ratesMadeAt || !valuesDate || ratesMadeAt >= valuesDate) return undefined;
  const key = `Gwinnett's day rates (${cfg.ratesPath}, made ${ratesMadeAt}) are older than the player values (${valuesDate})`;
  return {
    key,
    title: "Gwinnett: the day rates are older than the values",
    message: `${key}: the lineups, call-ups and pickups would run on the older projections while the report, rivals, deadline and money pages use the newer. A chat on the repo reruns pnpm baseball:rates on the values' tables before Opening Day.`,
  };
}

/** Raise the check's alert (never blocking) and push it when it is new; at most once a week while it stands. */
export async function raiseGwinnettSeasonDates(db: Db, alert: SeasonDatesAlert, now: Date, notify: (p: { title: string; body: string }) => Promise<void>): Promise<boolean> {
  const raised = await raiseException(db, { leagueId: GWINNETT, kind: GWINNETT_SEASON_DATES, message: alert.message, blocks: false, dedupeOn: alert.key, dedupeSince: new Date(now.getTime() - 7 * 86_400_000) });
  if (!raised.created) return false;
  await notify({ title: alert.title, body: alert.message });
  return true;
}

/**
 * A morning in the week before Opening Day: no lineup (no games), FODS's roster page, where MLB has each player, the
 * call-ups for Kyle's Approve, and MLB's Opening Day against the config's (told once if it moved).
 */
async function runGwinnettSpring(db: Db, deps: GwinnettRunDeps, cfg: GwinnettLineupConfig, date: string, book: (list: readonly GwinnettBooking[]) => Promise<void>): Promise<GwinnettRunResult> {
  const { now } = deps;
  const rates = gwinnettRates(cfg);
  const browser = deps.openFods();
  try {
    const rp = await browser.get(baseballUrls.roster(GWINNETT_TEAM_ID));
    if (isSignInPage(rp)) throw new LoginRequiredError(rp.finalUrl);
    if (rp.status >= 400) throw new Error(`FODS answered HTTP ${rp.status} for the roster page`);
    const roster = parseBaseballRoster(rp.html);
    const players = gwinnettPlayers(roster, rates);
    const counts = rosterCounts(roster);
    if (!counts) return { date, note: "FODS's roster page showed no 26-man or 40-man count: no call-ups looked at" };
    const ids = players.map((p) => p.mlbam).filter((m): m is number => m !== undefined);
    // On Opening Day's eve, Opening Day's schedule too (audit D-21: a game before the 8:30 run gets a run before it).
    const tomorrow = nextDay(date);
    const tomorrowUrl = inRegularSeason(cfg, tomorrow) ? mlbScheduleUrl(tomorrow) : undefined;
    const urls = [mlbPeopleUrl(ids), gwinnettSeasonUrl(cfg.season), ...(tomorrowUrl ? [tomorrowUrl] : [])];
    const got = await deps.fetchJsons(urls);
    const ppl = got.find((g) => g.url === urls[0]);
    if (!ppl?.json) throw new Error(`where MLB has Gwinnett's players was not read: ${ppl?.error ?? "no answer"}`);
    const levels = parseMlbPeople(ppl.json);
    if (tomorrowUrl) {
      const clubs = new Map<number, number>();
      for (const p of players) {
        const team = p.status === "active" && p.mlbam !== undefined ? levels.get(p.mlbam)?.teamId : undefined;
        if (team !== undefined) clubs.set(team, (clubs.get(team) ?? 0) + 1);
      }
      await bookEarly(db, deps, cfg, got.find((g) => g.url === tomorrowUrl), tomorrow, book, clubs.size ? clubs : undefined);
    }
    const mlbSeason = parseMlbSeasonDates(got.find((g) => g.url === urls[1])?.json, cfg.season);
    const mlbStart = mlbSeason?.start;
    const dates = gwinnettSeasonDatesCheck(cfg, date, mlbSeason);
    const tell = (alert: SeasonDatesAlert) =>
      raiseGwinnettSeasonDates(db, alert, now, (p) => deps.notify({ ...p, mode: "info", kind: GWINNETT_SEASON_DATES, priority: 4 })).catch((e: unknown) => deps.warn?.("gwinnett season dates: the alert failed", { error: (e as Error).message }));
    if (dates) await tell(dates);
    let stale: SeasonDatesAlert | undefined;
    try {
      stale = gwinnettRatesCheck(cfg, rates.madeAt, gwinnettValuesDate(cfg.season));
    } catch (e) {
      deps.warn?.("gwinnett day rates: the values file did not read", { error: (e as Error).message });
    }
    if (stale) await tell(stale);
    // Before Opening Day MLB's "A" is the 40-man, not the 26-man (audit BUG-042; its recommended reading, Kyle's "fix it
    // all", Dec 28 2026): the spring mornings only say who would come up, and the first season morning proposes the
    // call-ups for Kyle's Approve on the rosters clubs have set by then.
    const preview = cfg.callUps ? await previewCallUps(db, { players, counts, levels, spOnActive: roster.counts["SP on 26-Man"]?.n, now, date, cfg, deps }) : [];
    const away = players.filter((p) => p.status === "active" && p.mlbam !== undefined && (levels.get(p.mlbam)?.level === "minors" || levels.get(p.mlbam)?.level === "none"));
    const note =
      (preview.length ? `${preview.length} would come up on Opening Day (none proposed before it)` : "no call-up would come up on Opening Day") +
      (away.length ? `; on the 26-man but not on an MLB 40-man in spring: ${away.map((p) => `${p.name} (${levels.get(p.mlbam!)!.level === "none" ? "no club" : "optioned or a non-roster invitee"})`).join(", ")}` : "");
    const snap: GwinnettRosterCheck = {
      date,
      readAt: now.toISOString(),
      openingDay: { config: cfg.regularSeason.start, ...(mlbStart ? { mlb: mlbStart } : {}) },
      counts,
      players: players.map((p) => ({ fodsId: p.fodsId, name: p.name, status: p.status, ...(p.mlbam !== undefined ? { mlbam: p.mlbam, ...(levels.get(p.mlbam) ? { mlb: levels.get(p.mlbam) } : {}) } : {}) })),
      callUps: [],
      wouldCallUp: preview.map((i) => ({ why: i.why, steps: i.steps, needs: i.needs })),
      note,
    };
    await saveSnapshot(db, { leagueId: GWINNETT, source: "worker", kind: GWINNETT_ROSTER_CHECK_KIND, periodKey: date, fetchedAt: now, payload: snap });
    return { date, note, callUps: [] };
  } finally {
    await browser.close?.();
  }
}

/**
 * A spring morning's call-ups, shown and never proposed (audit BUG-042): the same ideas as a season morning's, worded for
 * spring, and one push when the list differs from the last spring morning's (so a week of mornings is not seven pushes).
 */
async function previewCallUps(
  db: Db,
  input: { players: GwinnettPlayer[]; counts: RosterCounts; levels: Map<number, MlbWhere>; spOnActive?: number; now: Date; date: string; cfg: GwinnettLineupConfig; deps: GwinnettRunDeps },
): Promise<IlMoveIdea[]> {
  const c = input.cfg.callUps!;
  const ideas = callUpIdeas({
    roster: input.players,
    counts: input.counts,
    mlbLevel: input.levels,
    spMax: c.spMax,
    ...(input.spOnActive !== undefined ? { spOnActive: input.spOnActive } : {}),
    restOfSeason: 1,
    skip: await leftAlone(db, ["roster_move"], input.now),
    minGain: c.minGain,
    maxIdeas: c.maxIdeas,
    spring: true,
  });
  const before = (await latestSnapshot<GwinnettRosterCheck>(db, GWINNETT_ROSTER_CHECK_KIND))?.payload.wouldCallUp?.map((x) => x.why) ?? [];
  const now = ideas.map((i) => i.why);
  if (ideas.length && now.join("\n") !== before.join("\n")) {
    const lines = ideas.map((i) => `• ${i.why}${i.needs.length ? ` (needs: ${i.needs.join("; ")})` : ""}`);
    await input.deps
      .notify({
        title: `Gwinnett: ${ideas.length} would come up on Opening Day`,
        body: [...lines, `Nothing is moved before Opening Day (${input.cfg.regularSeason.start}): in spring MLB's rosters show the 40-man, not the 26-man. The first season morning proposes the call-ups on the rosters clubs have set, each for your Approve.`].join("\n"),
        mode: "info",
        kind: "gwinnett-call-up",
        priority: 2,
      })
      .catch((e: unknown) => input.deps.warn?.("gwinnett spring: the call-up preview's push failed", { error: (e as Error).message }));
  }
  return ideas;
}

async function proposeCallUps(
  db: Db,
  input: { players: GwinnettPlayer[]; counts: RosterCounts; levels: Map<number, MlbWhere>; spOnActive?: number; restOfSeason: number; now: Date; date: string; cfg: GwinnettLineupConfig; deps: GwinnettRunDeps },
): Promise<string[]> {
  const c = input.cfg.callUps!;
  const skip = await leftAlone(db, ["roster_move"], input.now);
  const ideas = callUpIdeas({
    roster: input.players,
    counts: input.counts,
    mlbLevel: input.levels,
    spMax: c.spMax,
    ...(input.spOnActive !== undefined ? { spOnActive: input.spOnActive } : {}),
    restOfSeason: input.restOfSeason,
    skip,
    minGain: c.minGain,
    maxIdeas: c.maxIdeas,
  });
  const out: string[] = [];
  for (const idea of ideas) out.push(await recordMoveIdea(db, idea, { now: input.now, date: input.date, cfg: input.cfg, deps: input.deps, kind: "gwinnett-call-up", approvalHours: c.approvalHours }));
  return out;
}

/**
 * When a lineup run records again a lineup whose row has ended (audit B-05, the Hawks' BUG-004 carried over): the row
 * is made again, as its next revision, when the Lineup page read by this run still differs from the plan and that read
 * is newer than the row's end (a row that may have reached FODS, failed after a post or confirmed and since changed on
 * the page, is never sent again on older information). Never a lineup Kyle rejected himself; and a row the run's own
 * policy cancelled is not made again while the policy would cancel it again (`wouldSave` false: Stop still on).
 */
export function gwinnettLineupReopen(opts: { pageReadAt: Date; wouldSave: boolean }): (existing: Pick<Action, "status">, ending: EndingEvent | undefined) => boolean {
  return (existing, ending) => {
    if (rejectedByKyle(existing, ending)) return false;
    if (existing.status === "cancelled" && ending?.actor === LINEUP_ACTOR && !opts.wouldSave) return false;
    return !ending || opts.pageReadAt.getTime() > ending.at.getTime();
  };
}

/** Why the automatic save is held (audit R-03): Stop or a pause, or an open blocking exception; undefined when clear. */
async function lineupHold(db: Db): Promise<string | undefined> {
  if (await isPaused(db, GWINNETT, "set_lineup")) return "Stop is on (or Gwinnett's lineups are paused)";
  const blocking = await openExceptions(db, GWINNETT);
  if (blocking.length) return `an open exception holds automation (${[...new Set(blocking.map((e) => e.kind))].join(", ")}): clear it on the site once you have looked`;
  return undefined;
}

async function saveLineup(
  db: Db,
  input: { browser: FodsBrowser; page: LineupPage; pageReadAt: Date; plan: BaseballLineupPlan; ruleset: Ruleset; now: Date; date: string; deps: GwinnettRunDeps; cfg: GwinnettLineupConfig },
): Promise<Pick<GwinnettLineupSnapshot, "outcome" | "note" | "saved">> {
  const { page, plan, date, deps } = input;
  const current = Object.fromEntries(page.rows.map((r) => [r.id, r.slot]));
  if (!plan.changes.length) return { outcome: "unchanged", note: `the lineup on FODS is already the best (${plan.total} pts projected)`, saved: current };
  const season = Number(date.slice(0, 4));
  const subject = `Gwinnett lineup ${date}: ${plan.changes.length} change${plan.changes.length === 1 ? "" : "s"} (+${Math.round((plan.total - plan.current) * 10) / 10} pts)`;
  // Stop, a pause or an open blocking exception (the `unverified-write` a roster move that stopped part way raises, or
  // one that holds every league) holds the save before anything is recorded or posted (audit R-03). One push a day.
  const hold = await lineupHold(db);
  if (hold) {
    const message = `Gwinnett's lineup for ${date} was not saved: ${hold}. ${plan.changes.length} change${plan.changes.length === 1 ? "" : "s"} waiting; the next lineup run tries again.`;
    const raised = await raiseException(db, { leagueId: GWINNETT, kind: GWINNETT_LINEUP_HELD, message, blocks: false, dedupeOn: `Gwinnett's lineup for ${date} was not saved` }).catch(() => undefined);
    if (raised?.created) await deps.notify({ title: "Gwinnett lineup held", body: message, mode: "info", kind: "gwinnett-lineup", priority: 4 }).catch(() => undefined);
    return { outcome: "not-run", note: `held: ${hold}` };
  }
  const decided = await decideAndRecord(db, { leagueId: GWINNETT, kind: "set_lineup", subject, legal: "legal" }, { source: "gwinnett-lineup", now: input.now, actionType: "set_lineup", facts: { changes: plan.changes, total: plan.total, current: plan.current, notes: plan.notes }, warn: deps.warn });
  // A ruleset Kyle has not accepted never drives a save by itself (hard rule 2; audit B-10; Kyle's card, Dec 17 2026:
  // "Ask me until it's accepted"): the save waits for his Approve until `status` is "accepted". Nor does a reader whose
  // lock and injury signs were never seen on a game day's page (audit X-04).
  const asks = lineupSaveAsks(input.ruleset, input.cfg);
  const verdict = decided.outcome === "act" && asks.length ? { ...decided, outcome: "ask" as const, reasons: [...decided.reasons, ...asks] } : decided;
  const { settings } = await settingsInForce(db, GWINNETT);
  const level = executionPolicy(settings.automation?.set_lineup);
  const wouldSave = level !== "never" && (verdict.outcome === "act" || verdict.outcome === "ask");
  const text = lineupPushText(plan, { saved: true });
  const r = await recordIntent(db, {
    leagueId: GWINNETT,
    period: { season, date },
    type: "set_lineup",
    payload: { date, teamId: GWINNETT_TEAM_ID, lineup: plan.lineup.map((a) => ({ playerId: a.id, slot: a.slot })), changes: plan.changes },
    actor: LINEUP_ACTOR,
    // Each player's value and reason today, so an approved lineup that can no longer go as planned (a player locked by
    // the time Kyle taps) is re-planned on the page as it is then by these same values (audit D-20).
    explanation: { expected: plan.total, currentExpected: plan.current, summary: subject, text: text.body, notes: plan.notes, values: Object.fromEntries(plan.players.map((p) => [p.id, p.value])), whys: Object.fromEntries(plan.players.map((p) => [p.id, p.why])), ...(verdict.journalId ? { journalId: verdict.journalId } : {}) },
    approvalExpiresAt: new Date(input.now.getTime() + 8 * 3_600_000),
    // The plan has changes only when FODS's page, read by this run, differs from it: a row of the same lineup that
    // ended is made again (audit B-05: a later slate's run used to find the dead row and save nothing, all day).
    reopenTerminal: gwinnettLineupReopen({ pageReadAt: input.pageReadAt, wouldSave }),
  });
  if (!r.created && r.action.status !== "proposed") {
    const st = r.action.status;
    // Still open: on Kyle's to-do, or approved and the executor's to save. Nothing more to do here, and no second push.
    if (st === "awaiting_approval" || st === "alerted") return { outcome: "waiting", note: `this lineup is already waiting on Kyle's Approve (${r.action.id})` };
    if (st === "submitted") return { outcome: "waiting", note: `this lineup is approved and not saved yet: the executor's next pass saves it (${r.action.id})` };
    // Ended and not made again: Kyle rejected it, or the policy that cancelled it still stands. Never "unchanged".
    return { outcome: "not-run", note: `not saved: this lineup's row is ${st} and is not made again (${r.action.id})` };
  }
  if (verdict.outcome !== "act" || level === "never") {
    if (verdict.outcome === "ask" && level !== "never") {
      await transition(db, { actionId: r.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier", note: verdict.reasons.join("; ") });
      // The day's older lineups still waiting on Kyle close (audit BUG-017): approving one hours later saved its stale
      // lineup over this newer plan. An approved one (submitted) is the executor's, as for the Hawks and the NFL.
      await supersedeLineups(db, r.action.id, r.action.periodKey, `superseded by ${r.action.id}, a newer lineup for ${date} waiting on your Approve`, deps);
      await deps.arm?.(r.action.id, r.action.approvalExpiresAt ?? new Date(input.now.getTime() + 8 * 3_600_000));
      await deps.notify({ title: lineupPushText(plan, { saved: false }).title, body: `${text.body}\nWaiting on your Approve: ${verdict.reasons.slice(1).join("; ") || "the autopilot asked"}.`, mode: "approve", actionId: r.action.id, kind: "gwinnett-lineup", priority: 3 });
      return { outcome: "waiting", note: `on Kyle's Approve (${verdict.reasons.join("; ")})` };
    }
    await transition(db, { actionId: r.action.id, from: "proposed", to: "cancelled", actor: LINEUP_ACTOR, note: `not saved: ${verdict.outcome} (${verdict.reasons.join("; ")})` });
    return { outcome: "not-run", note: `not saved: ${verdict.reasons.join("; ")}` };
  }
  const sub = await autoSubmit(db, r.action.id, { reason: subject });
  if (!sub.submitted) return { outcome: "not-run", note: `the row could not be submitted (${r.action.id})` };
  await supersedeLineups(db, r.action.id, r.action.periodKey, `superseded by ${r.action.id}, the lineup for ${date} saved automatically`, deps);
  const res = await runLineupRow(db, input.browser, r.action.id, { date, lineup: plan.lineup.map((a) => ({ playerId: a.id, slot: a.slot })), ruleset: input.ruleset });
  if (res.outcome === "confirmed") {
    await resolveOpenExceptions(db, GWINNETT, GWINNETT_LINEUP_HELD, "a later lineup run saved the lineup").catch(() => undefined);
    await deps.notify({ ...text, mode: "info", kind: "gwinnett-lineup", priority: 3 });
    return { outcome: "saved", note: res.note, saved: res.saved };
  }
  if (res.afterEnd) {
    // FODS has the lineup although the row ended while it was being saved (audit B-06): said as it is.
    await deps.notify({ ...res.afterEnd, mode: "info", kind: "gwinnett-lineup", priority: 4 });
    return { outcome: "saved", note: res.note, ...(res.saved ? { saved: res.saved } : {}) };
  }
  await deps.notify({ title: "Gwinnett lineup not saved", body: `${res.posted ? "It was sent to FODS but the re-read did not show it: check the Lineup page." : "Nothing was changed on FODS:"} ${res.note}`, mode: "info", kind: "gwinnett-lineup", priority: 4 });
  return { outcome: "failed", note: res.note };
}

/** Close the day's other Gwinnett lineups still waiting on Kyle (audit BUG-017); never stops the run. */
async function supersedeLineups(db: Db, keepId: string, periodKey: string, note: string, deps: Pick<GwinnettRunDeps, "warn">): Promise<void> {
  try {
    const closed = await cancelOpenLineups(db, { leagueId: GWINNETT, periodKey, keepId, note, actor: LINEUP_ACTOR });
    if (closed.length) deps.warn?.("gwinnett: older lineups waiting on Kyle were closed", { superseded: closed, by: keepId });
  } catch (e) {
    deps.warn?.("gwinnett: older lineups waiting on Kyle were not closed", { error: (e as Error).message });
  }
}

/** How a row that ended under a save reads in a push ("you cancelled it", "it had expired"). */
const endedWords = (ended: string) => (ended === "cancelled" ? "it was cancelled" : `it had ${ended}`);

/**
 * The lineup to save instead of an approved one that can no longer go as planned (audit D-20): the best lineup on the
 * page as read now (its locks, minors, IL) by the values the approved plan gave each player, with what it leaves out
 * of what Kyle approved. Undefined when the row carries no values (made before them).
 */
export function approvedLineupInstead(
  approved: { changes?: Array<{ id: string; name: string; from: string; to: string }> },
  explanation: { values?: Record<string, number>; whys?: Record<string, string> } | null | undefined,
  ruleset: Ruleset,
): ((page: BaseballLineupPage, problems: string[]) => { lineup: Array<{ playerId: string; slot: string }>; note: string } | undefined) | undefined {
  const values = explanation?.values;
  if (!values) return undefined;
  return (raw, problems) => {
    const plan = replanLineup(toPage(raw), ruleset, { values, ...(explanation?.whys ? { whys: explanation.whys } : {}) });
    const page = new Map(raw.rows.map((r) => [r.id, r]));
    const now = new Map(plan.lineup.map((a) => [a.id, a.slot]));
    const approvedTo = new Map((approved.changes ?? []).map((c) => [c.id, c]));
    const diffs: string[] = [];
    for (const c of approved.changes ?? []) {
      const at = now.get(c.id) ?? page.get(c.id)?.slot;
      if (at === c.to) continue;
      diffs.push(at && at !== c.from && at !== BENCH_SLOT ? `${c.name} to ${at} (approved ${c.to})` : `${c.name} ${c.from}→${c.to} not made`);
    }
    for (const a of plan.lineup) {
      const from = page.get(a.id)?.slot;
      if (from !== a.slot && !approvedTo.has(a.id)) diffs.push(`also ${page.get(a.id)?.name ?? a.id} ${from}→${a.slot}`);
    }
    return {
      lineup: plan.lineup.map((a) => ({ playerId: a.id, slot: a.slot })),
      note: `not as approved (${problems.join("; ")}), so re-planned on the page as it is now by the approved values (${plan.total} pts projected): ${diffs.join(", ") || "every approved move still made"}`,
    };
  };
}

/** Save one submitted lineup row and settle it from FODS's re-read. */
async function runLineupRow(
  db: Db,
  browser: FodsBrowser,
  actionId: string,
  p: { date: string; lineup: Array<{ playerId: string; slot: string }>; ruleset: Ruleset; instead?: ReturnType<typeof approvedLineupInstead> },
): Promise<{ outcome: "confirmed" | "failed"; note: string; posted: boolean; saved?: Record<string, string>; afterEnd?: { title: string; body: string } }> {
  const res = await setBaseballLineup(browser, { ownTeamId: GWINNETT_TEAM_ID, date: p.date, lineup: p.lineup, ruleset: p.ruleset, ...(p.instead ? { instead: p.instead } : {}) });
  if (res.outcome === "confirmed") {
    const made = res.posted ? `confirmed from the re-read: ${res.moves.map((m) => `${m.name} ${m.from}→${m.to}`).join(", ")}` : "already in place on FODS (nothing posted)";
    const note = res.instead ? `${made}; ${res.instead.note}` : made;
    const platformRef = `fods:lineup:${p.date} @ ${res.verifiedAt.toISOString()}`;
    const t = await transition(db, { actionId, from: "submitted", to: "confirmed", actor: GWINNETT_EXECUTOR, note, platformRef });
    const saved = Object.fromEntries(res.page.rows.map((r) => [r.id, r.slot]));
    if (!t.ok) {
      // The row ended while the save was under way (Kyle's Reject, an expiry): the ledger keeps that status (B-06).
      const ended = t.reason === "status-mismatch" ? (t.current ?? "gone") : t.reason;
      if (!res.posted) return { outcome: "failed", note: `the row was ${ended}; nothing was posted (the lineup was already in place)`, posted: false, saved };
      const message = `A Gwinnett lineup for ${p.date} was saved on FODS although its row was ${ended} while it was being saved (${note}). The ledger keeps "${ended}"; set the lineup back on FODS if you did not want it.`;
      await reportWriteAfterEnd(db, { leagueId: GWINNETT, actionId, actor: GWINNETT_EXECUTOR, note: message, platformRef }).catch(() => undefined);
      return { outcome: "failed", note: message, posted: true, saved, afterEnd: { title: `Gwinnett: a lineup was saved although ${endedWords(ended)}`, body: message } };
    }
    return { outcome: "confirmed", note, posted: res.posted, saved };
  }
  await transition(db, { actionId, from: "submitted", to: "failed", actor: GWINNETT_EXECUTOR, note: res.reason });
  if (res.posted) await raiseException(db, { leagueId: GWINNETT, actionId, kind: "unverified-write", message: `A Gwinnett lineup was sent to FODS but the re-read did not show it: ${res.reason}. Check the Lineup page.`, blocks: false });
  return { outcome: "failed", note: res.reason, posted: res.posted };
}

/** Players (FODS ids, MLBAM ids, names) in an open row of these types, or one Kyle turned down in the last 30 days. */
async function leftAlone(db: Db, types: Array<"roster_move" | "fa_bid" | "waiver_claim">, now: Date): Promise<Set<string>> {
  const rows = await db
    .select({ id: actions.id, status: actions.status, payload: actions.payload, updatedAt: actions.updatedAt, approvalExpiresAt: actions.approvalExpiresAt })
    .from(actions)
    .where(and(eq(actions.leagueId, GWINNETT), inArray(actions.type, types), gte(actions.updatedAt, new Date(now.getTime() - 30 * 86_400_000))));
  const out = new Set<string>();
  for (const r of rows) {
    const p = r.payload as { player?: string; fodsId?: string; mlbam?: number; steps?: RosterMoveStep[] };
    const keys = [p.player, p.fodsId, p.mlbam !== undefined ? String(p.mlbam) : undefined, ...(p.steps ?? []).map((s) => s.playerId)].filter((k): k is string => !!k);
    // An ask that lapsed (audit B-02: the sweep expires it) stays quiet from the lapse itself, whenever it was swept.
    const endedAt = r.status === "expired" && r.approvalExpiresAt && r.approvalExpiresAt < r.updatedAt ? r.approvalExpiresAt : r.updatedAt;
    const recent = now.getTime() - endedAt.getTime() < 3 * 86_400_000;
    let keep = (OPEN as readonly string[]).includes(r.status) || ((r.status === "failed" || r.status === "expired" || r.status === "confirmed") && recent);
    if (r.status === "cancelled") keep = recent || isKyleActor((await history(db, r.id)).at(-1)?.actor);
    if (keep) for (const k of keys) out.add(k);
  }
  return out;
}

async function proposeIlMoves(
  db: Db,
  input: { players: GwinnettPlayer[]; counts: RosterCounts; spOnActive?: number; spMax?: number; events: ReturnType<typeof ilStates>; levels?: Map<number, MlbWhere>; now: Date; date: string; cfg: GwinnettLineupConfig; deps: GwinnettRunDeps },
): Promise<string[]> {
  const { now, date, deps } = input;
  const skip = await leftAlone(db, ["roster_move"], now);
  // Where MLB has each player (audit BUG-006): the call-up for an injured player is one MLB has on an active roster.
  const ideas = ilMoveIdeas({ roster: input.players, counts: input.counts, mlbIl: input.events, skip, ...(input.levels ? { mlbLevel: input.levels } : {}), ...(input.spOnActive !== undefined ? { spOnActive: input.spOnActive } : {}), ...(input.spMax !== undefined ? { spMax: input.spMax } : {}) });
  const out: string[] = [];
  for (const idea of ideas) out.push(await recordMoveIdea(db, idea, { now, date, cfg: input.cfg, deps }));
  return out;
}

async function recordMoveIdea(db: Db, idea: IlMoveIdea, ctx: { now: Date; date: string; cfg: GwinnettLineupConfig; deps: GwinnettRunDeps; kind?: "gwinnett-il" | "gwinnett-call-up"; approvalHours?: number }): Promise<string> {
  const { now, date, deps } = ctx;
  const kind = ctx.kind ?? "gwinnett-il";
  const subject = idea.steps.length ? idea.steps.map((s) => `${s.move === "26man" ? "call up" : s.move === "40man" ? "add to the 40-man" : s.move === "il" ? `IL (${s.duration}-day)` : s.move} ${s.player}`).join(", then ") : idea.why;
  const verdict = await decideAndRecord(db, { leagueId: GWINNETT, kind: "roster_move", subject, legal: "legal" }, { source: kind, now, actionType: "roster_move", facts: idea, warn: deps.warn });
  const expiresAt = new Date(now.getTime() + (ctx.approvalHours ?? ctx.cfg.ilMoves.approvalHours) * 3_600_000);
  const ask = idea.steps.length > 0 && (verdict.outcome === "ask" || verdict.outcome === "act");
  const r = await recordIntent(db, {
    leagueId: GWINNETT,
    period: { season: Number(date.slice(0, 4)), date },
    type: "roster_move",
    payload: { steps: idea.steps, trigger: idea.trigger },
    actor: MOVES_ACTOR,
    explanation: { summary: subject, text: idea.why, needs: idea.needs, ...(verdict.journalId ? { journalId: verdict.journalId } : {}) },
    approvalExpiresAt: expiresAt,
    // One transaction with the insert; a row an earlier run left `proposed` takes the step now (audit R-01).
    firstStep: { to: ask ? "awaiting_approval" : "alerted", actor: "notifier", note: ask ? "on Kyle's to-do: Approve to make it on FODS" : "by hand on FODS" },
  });
  if (!r.placed) return r.action.id;
  if (ask) await deps.arm?.(r.action.id, expiresAt);
  const body = [idea.why, ...idea.needs.map((n) => `Needs: ${n}`), ask ? "Approve and the cloud makes it on FODS, each step confirmed from the roster page." : "Make it on FODS yourself."].join("\n");
  await deps.notify({ title: `Gwinnett: ${subject}`.slice(0, 120), body, mode: ask ? "approve" : "manual", actionId: r.action.id, expiresAt, kind, priority: 4 });
  return r.action.id;
}

/** FODS ids on an AAA roster: the desk's newest read of all 30 (undefined before the first). */
async function ownedOnAaa(db: Db): Promise<Set<string> | undefined> {
  // The desk stores them as `teams` (`lib/baseball-desk.ts`), a team whose page failed carried from its last read.
  const league = await latestSnapshot<{ teams?: Array<{ players?: Array<{ id: string }> }> }>(db, "baseball-league-rosters", undefined, null);
  if (!league) return undefined;
  return new Set((league.payload.teams ?? []).flatMap((t) => (t.players ?? []).map((p) => p.id)));
}

/**
 * The pickups' candidates, from the database alone (so they can be priced before FODS is opened: audit P-11): every
 * rated player not on an AAA roster (the desk's newest read of all 30, else the values file's own free agents), and
 * the players on the desk's newest waivers read.
 */
async function freeAgentPool(db: Db, rates: DayRates): Promise<PickupCandidate[]> {
  const owned = (await ownedOnAaa(db)) ?? new Set<string>();
  const fas: PickupCandidate[] = [];
  for (const d of rates.byMlbam.values()) {
    if (d.pts === undefined) continue;
    if (owned.size ? d.fodsId && owned.has(d.fodsId) : d.fodsId) continue;
    fas.push({ name: d.name, ...(d.fodsId ? { fodsId: d.fodsId } : {}), ...(d.mlbam ? { mlbam: d.mlbam } : {}), rate: d, source: "fa" });
  }
  const desk = await latestSnapshot<{ waivers?: Array<{ cells: Record<string, string>; playerId?: string }> }>(db, "baseball-desk-read", undefined, null);
  for (const w of desk?.payload.waivers ?? []) {
    const rate = w.playerId ? rates.byFods.get(w.playerId) : undefined;
    if (!rate || !w.playerId) continue;
    const salary = Number(String(Object.entries(w.cells).find(([k]) => /salary|contract/i.test(k))?.[1] ?? "").replace(/[$,]/g, ""));
    fas.push({ name: rate.name, fodsId: w.playerId, ...(rate.mlbam ? { mlbam: rate.mlbam } : {}), rate, source: "waivers", ...(Number.isFinite(salary) && salary > 0 ? { salaryM: salary > 1000 ? salary / 1e6 : salary } : {}) });
  }
  return fas;
}

async function proposePickups(
  db: Db,
  input: { browser: FodsBrowser; roster: BaseballRosterPage; players: GwinnettPlayer[]; counts: RosterCounts; rates: DayRates; ruleset: Ruleset; now: Date; date: string; cfg: GwinnettLineupConfig; deps: GwinnettRunDeps; pool?: PickupCandidate[]; pitcherGain?: Parameters<typeof pickupIdeas>[0]["pitcherGain"] },
): Promise<string[]> {
  const { now, date, cfg, deps } = input;
  const read = pickupMoney(input.roster, cfg);
  if (!read) {
    deps.warn?.("gwinnett pickups: no payroll for the season on the roster page");
    return [];
  }
  // The bids already out and not on FODS's payroll yet (asked, approved, confirmed and not signed) use the same room
  // (audit B-56). The ledger not read is no room known: no pickup is asked that run.
  let outDollars: number;
  try {
    const contracts = Object.fromEntries(input.roster.players.map((p) => [nameKey(p.name), p.contract]));
    const out = bidsOut({ bids: [], team: { id: GWINNETT_TEAM_ID, name: input.roster.team }, season: cfg.season }, { now, bids: (await ledgerMoves(db, now)).bids, market: [], contracts });
    outDollars = [...out.values()].reduce((t, x) => t + x, 0);
  } catch (e) {
    deps.warn?.("gwinnett pickups: the bids already out were not read; no pickup is asked", { error: (e as Error).message });
    return [];
  }
  const money: PickupMoney = { ...read, outM: outDollars / 1e6 };
  const ceiling = Math.round((money.taxLineM + money.overAllowedM) * 1e6);
  const payrollNow = Math.round(money.payrollM * 1e6) + outDollars;
  // What this run's own bids have taken of the room so far (each one's walk-away).
  let spent = 0;
  // The same candidates the pitchers were priced on before the browser opened, when they were.
  const fas = input.pool ?? (await freeAgentPool(db, input.rates));
  const skip = await leftAlone(db, ["fa_bid", "waiver_claim"], now);
  const start = Date.parse(`${cfg.regularSeason.start}T12:00:00Z`);
  const end = Date.parse(`${cfg.regularSeason.end}T12:00:00Z`);
  const restOfSeason = Math.max(0, Math.min(1, (end - now.getTime()) / (end - start)));
  // More ideas than are sent: a free agent the model lists may not be one on FODS.
  const ideas = pickupIdeas({ roster: input.players, candidates: fas, ruleset: input.ruleset, counts: input.counts, money, restOfSeason, skip, maxIdeas: cfg.pickups.maxIdeas * 4, minGain: cfg.pickups.minGain, ...(input.pitcherGain ? { pitcherGain: input.pitcherGain } : {}) });
  const out: string[] = [];
  for (const idea of ideas) {
    if (out.length >= cfg.pickups.maxIdeas) break;
    let fodsId = idea.fodsId;
    if (idea.source === "fa") {
      let found: Awaited<ReturnType<typeof findBaseballFreeAgent>>;
      try {
        found = await findBaseballFreeAgent(input.browser, { name: idea.name });
      } catch (e) {
        if (e instanceof LoginRequiredError) throw e;
        deps.warn?.("gwinnett pickups: the player database was not read", { player: idea.name, error: (e as Error).message });
        continue;
      }
      if (!found.found) {
        deps.warn?.("gwinnett pickups: not a free agent on FODS", { player: idea.name, owned: found.owned?.team?.name, ambiguous: found.ambiguous });
        continue;
      }
      fodsId = found.found.id;
    }
    let sized = idea;
    let payrollAfter: number | undefined;
    if (idea.bid) {
      // The room left after the bids before it in this run: no bid past it, and the walk-away never over it.
      const left = ceiling - payrollNow - spent;
      if (idea.bid.aav > left) {
        deps.warn?.("gwinnett pickups: no room left under the ceiling for this bid", { player: idea.name, aav: idea.bid.aav, left });
        continue;
      }
      const maxAav = Math.max(idea.bid.aav, Math.min(idea.bid.maxAav, left));
      sized = { ...idea, bid: { ...idea.bid, maxAav } };
      payrollAfter = payrollNow + spent + idea.bid.aav;
      spent += maxAav;
    }
    out.push(await recordPickup(db, { ...sized, ...(fodsId ? { fodsId } : {}) }, { now, date, cfg, deps, ...(payrollAfter !== undefined ? { payrollAfter, ceiling } : {}) }));
  }
  return out;
}

async function recordPickup(db: Db, idea: PickupIdea, ctx: { now: Date; date: string; cfg: GwinnettLineupConfig; deps: GwinnettRunDeps; payrollAfter?: number; ceiling?: number }): Promise<string> {
  const { now, date, cfg, deps } = ctx;
  const bid = idea.bid;
  const kind = bid ? "fa_bid" : "waiver_claim";
  const subject = bid ? `Bid on ${idea.name}: 1 yr at $${bid.aav.toLocaleString("en-US")} (${bid.points} pts)` : `Claim ${idea.name} off waivers`;
  // The payroll after the bid and Kyle's ceiling go to the autopilot's own limit, as the offseason bids' do (audit S-04).
  const verdict = await decideAndRecord(db, { leagueId: GWINNETT, kind, subject, ...(ctx.payrollAfter !== undefined && ctx.ceiling !== undefined ? { payrollAfter: ctx.payrollAfter, ceiling: ctx.ceiling } : {}), legal: "legal" }, { source: "gwinnett-pickups", now, actionType: kind, facts: idea, warn: deps.warn });
  const expiresAt = new Date(now.getTime() + cfg.pickups.approvalHours * 3_600_000);
  const ask = !!bid && (verdict.outcome === "ask" || verdict.outcome === "act");
  const r = await recordIntent(db, {
    leagueId: GWINNETT,
    period: { season: Number(date.slice(0, 4)), date },
    type: kind,
    payload: bid
      ? { player: idea.name, fodsId: idea.fodsId, years: 1, aav: bid.aav, points: bid.points, maxAav: bid.maxAav, source: "pickups", ...(idea.mlbam !== undefined ? { mlbam: idea.mlbam } : {}) }
      : { player: idea.name, fodsId: idea.fodsId, source: "pickups", ...(idea.mlbam !== undefined ? { mlbam: idea.mlbam } : {}) },
    actor: MOVES_ACTOR,
    explanation: { summary: subject, text: idea.why, gain: idea.gain, replaces: idea.replaces, needs: idea.needs, ...(verdict.journalId ? { journalId: verdict.journalId } : {}) },
    approvalExpiresAt: expiresAt,
    // One transaction with the insert; a row an earlier run left `proposed` takes the step now (audit R-01).
    firstStep: { to: ask ? "awaiting_approval" : "alerted", actor: "notifier", note: ask ? "on Kyle's to-do: Approve to bid on FODS" : "by hand on FODS" },
  });
  if (!r.placed) return r.action.id;
  if (ask) await deps.arm?.(r.action.id, expiresAt);
  const body = [idea.why, ...idea.needs.map((n) => `Needs: ${n}`), ask ? `Approve and the cloud bids on FODS once, at $${bid!.aav.toLocaleString("en-US")}. If another team outbids it, nothing raises it by itself: a raise (the plan would go to $${bid!.maxAav.toLocaleString("en-US")}) is yours to make on FODS.` : "Claim him on FODS yourself."].join("\n");
  await deps.notify({ title: `Gwinnett pickup: ${subject}`.slice(0, 120), body, mode: ask ? "approve" : "manual", actionId: r.action.id, expiresAt, kind: "gwinnett-pickup", priority: 3 });
  return r.action.id;
}

/* ------------------------------------------------------------- the executor ------------------------------------------------------------- */

export interface GwinnettExecuteResult {
  /** A FODS sign-in stopped the pass at this row: the exception raised for it, and the push to send when it is new. */
  fodsSignIn?: FodsSignInNotice;
  actionId: string;
  type: "roster_move" | "set_lineup";
  outcome: "confirmed" | "failed" | "skipped";
  note: string;
  posted?: boolean;
  /** FODS took the write although the row ended while it was being sent (audit B-06): the push that says so. */
  afterEnd?: { title: string; body: string };
}

export async function submittedGwinnett(db: Db): Promise<Action[]> {
  return db.select().from(actions).where(and(eq(actions.leagueId, GWINNETT), eq(actions.status, "submitted"), inArray(actions.type, ["roster_move", "set_lineup"]))).orderBy(actions.createdAt);
}

/**
 * Each approved Gwinnett roster move (its steps in order) and approved lineup still for today. A stop before FODS
 * answered (sign-in, Browserless) leaves the rest approved for the next pass; nothing is retried blindly.
 */
export async function executeGwinnettSubmitted(db: Db, deps: { browser: () => FodsBrowser; now?: Date; config?: GwinnettLineupConfig; move?: typeof moveBaseballPlayer; canStart?: () => boolean }): Promise<GwinnettExecuteResult[]> {
  const move = deps.move ?? moveBaseballPlayer;
  const now = deps.now ?? new Date();
  const out: GwinnettExecuteResult[] = [];
  const rows = await submittedGwinnett(db);
  if (!rows.length) return out;
  const blocking = await openExceptions(db, GWINNETT);
  const { settings } = await settingsInForce(db, GWINNETT);
  const today = easternDay(now);
  let browser: FodsBrowser | undefined;
  const hist = await histories(db, rows.map((a) => a.id));
  for (const a of rows) {
    const type = a.type as "roster_move" | "set_lineup";
    const skip = (note: string) => out.push({ actionId: a.id, type, outcome: "skipped", note });
    const fail = async (note: string, posted = false) => {
      const r = await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor: GWINNETT_EXECUTOR, note });
      out.push({ actionId: a.id, type, outcome: r.ok ? "failed" : "skipped", note, posted });
    };
    // The pass is near its time limit (audit R-15): the row is not started, and stays approved for the next pass.
    if (deps.canStart && !deps.canStart()) {
      skip(LEFT_FOR_NEXT_PASS);
      continue;
    }
    if (blocking.length) {
      skip(`open exception(s) hold automation: ${blocking.map((e) => e.kind).join(", ")}`);
      continue;
    }
    if (await isPaused(db, GWINNETT, type)) {
      skip("paused");
      continue;
    }
    const level = settings.automation?.[type];
    if (executionPolicy(level) === "never") {
      await fail(`not run: the level for ${type} is ${level ?? "unset"}; nothing was posted`);
      continue;
    }
    // A roster move always needs Kyle's own Approve; a lineup, his Approve after approval or the `auto` level (@fa/core
    // `mayRunSubmitted`, audit Dec 22 H-03: a row submitted under any other name used to pass).
    if (type === "roster_move" && !kyleApproved(hist.get(a.id) ?? [])) {
      await fail("not run: a roster move needs Kyle's own Approve; nothing was posted");
      continue;
    }
    if (!mayRunSubmitted(level, hist.get(a.id) ?? [])) {
      await fail(`not run: level ${level}, which needs Kyle's own Approve; nothing was posted`);
      continue;
    }
    if (a.approvalExpiresAt && a.approvalExpiresAt < now) {
      await fail("approval expired before it could be made; nothing was posted");
      continue;
    }
    const [fresh] = await db.select({ status: actions.status }).from(actions).where(eq(actions.id, a.id));
    if (fresh?.status !== "submitted") {
      skip(`no longer approved (now ${fresh?.status ?? "missing"})`);
      continue;
    }
    try {
      browser ??= deps.browser();
      if (type === "set_lineup") {
        const p = a.payload as { date: string; lineup: Array<{ playerId: string; slot: string }> };
        if (p.date !== today) {
          const r = await transition(db, { actionId: a.id, from: "submitted", to: "expired", actor: GWINNETT_EXECUTOR, note: `for ${p.date}; it is ${today}: not run` });
          out.push({ actionId: a.id, type, outcome: r.ok ? "failed" : "skipped", note: `expired: ${p.date} is over` });
          continue;
        }
        const ruleset = gwinnettRuleset(deps.config ?? gwinnettLineupConfig());
        // Approved hours after it was planned: a player locked since (or gone) no longer stops the whole save (audit
        // D-20); the rest is re-planned on the page as read, and the push says what was left out.
        const instead = approvedLineupInstead(a.payload as { changes?: Array<{ id: string; name: string; from: string; to: string }> }, a.explanation as { values?: Record<string, number>; whys?: Record<string, string> } | null, ruleset);
        const r = await runLineupRow(db, browser, a.id, { date: p.date, lineup: p.lineup, ruleset, ...(instead ? { instead } : {}) });
        out.push({ actionId: a.id, type, outcome: r.afterEnd ? "skipped" : r.outcome, note: r.note, posted: r.posted, ...(r.afterEnd ? { afterEnd: r.afterEnd } : {}) });
        continue;
      }
      const p = a.payload as { steps?: RosterMoveStep[] };
      const steps = p.steps ?? [];
      if (!steps.length) {
        await fail("the row has no steps; nothing was posted");
        continue;
      }
      const done: string[] = [];
      let failed: { note: string; posted: boolean } | undefined;
      for (const s of steps) {
        let r: Awaited<ReturnType<typeof move>>;
        try {
          r = await move(browser, { ownTeamId: GWINNETT_TEAM_ID, playerId: s.playerId, move: s.move, ...(s.duration ? { duration: String(s.duration) as "10" | "15" | "60" } : {}) });
        } catch (e) {
          // A sign-in or a browser that did not open, before anything of this row was made (audit BUG-012): the row stays
          // approved for the next pass and the sign-in is said once (the catch below). After a step was made the row is
          // never run again on its first steps: it fails here, held behind an exception like any stop part way.
          if (!done.length) throw e;
          r = { outcome: "failed", posted: false, url: "", reason: `stopped before FODS answered: ${(e as Error).message.slice(0, 200)}` };
        }
        if (r.outcome === "confirmed") {
          done.push(`${r.player} ${r.from} → ${r.to}`);
          continue;
        }
        failed = { note: `${s.move} ${s.player}: ${r.reason}${done.length ? ` (done before it: ${done.join("; ")})` : ""}`, posted: r.posted };
        break;
      }
      if (failed) {
        await fail(failed.note, failed.posted);
        if (failed.posted || done.length) await raiseException(db, { leagueId: GWINNETT, actionId: a.id, kind: "unverified-write", message: `A Gwinnett roster move stopped part way: ${failed.note}. Check the roster page on FODS before anything else runs.` });
        continue;
      }
      const note = `confirmed from the roster page's re-read: ${done.join("; ")}`;
      const platformRef = `fods:roster-move @ ${new Date().toISOString()}`;
      const t = await transition(db, { actionId: a.id, from: "submitted", to: "confirmed", actor: GWINNETT_EXECUTOR, note, platformRef });
      if (!t.ok) {
        // The row ended while its steps were being made (Kyle's Reject, an expiry) and FODS has them (audit B-06).
        const ended = t.reason === "status-mismatch" ? (t.current ?? "gone") : t.reason;
        const message = `A Gwinnett roster move was made on FODS although its row was ${ended} while it was being made (${done.join("; ")}). The ledger keeps "${ended}"; undo it on FODS's roster page if you did not want it.`;
        await reportWriteAfterEnd(db, { leagueId: GWINNETT, actionId: a.id, actor: GWINNETT_EXECUTOR, note: message, platformRef }).catch(() => undefined);
        out.push({ actionId: a.id, type, outcome: "skipped", note: message, posted: true, afterEnd: { title: `Gwinnett: a roster move was made although ${endedWords(ended)}`, body: message } });
        continue;
      }
      out.push({ actionId: a.id, type, outcome: "confirmed", note });
    } catch (e) {
      skip(`stopped before FODS answered: ${(e as Error).message.slice(0, 200)}`);
      // A sign-in stop is said, once: the reads' own exception and one push naming the move (audit R-05).
      const signIn = await noteFodsSignIn(db, e, { waiting: `Gwinnett's approved ${type === "set_lineup" ? "lineup" : "roster move"}` }).catch(() => undefined);
      if (signIn) out[out.length - 1]!.fodsSignIn = signIn;
      break;
    }
  }
  return out;
}

export function gwinnettOutcomePush(r: GwinnettExecuteResult, subject: string): { title: string; body: string } | undefined {
  if (r.afterEnd) return r.afterEnd;
  const what = r.type === "set_lineup" ? "lineup" : "roster move";
  if (r.outcome === "confirmed") return { title: `Gwinnett: ${subject}`.slice(0, 120), body: `Done on FODS, ${r.note}.` };
  if (r.outcome === "failed") return { title: `Gwinnett: ${what} not made`, body: `${r.posted ? "It was sent to FODS but not confirmed: check the roster page. " : "Nothing was changed on FODS: "}${r.note}.` };
  return undefined;
}
