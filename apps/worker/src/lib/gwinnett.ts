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
 * - Call-ups (docs/BASEBALL-SPRING.md): each morning of the week before Opening Day (`spring` in lineups.json, a run with
 *   no lineup) and each season morning, where MLB has each Gwinnett player (the Stats API's people with their roster
 *   entries, in the same connection as MLB's schedule) → a minor leaguer MLB has on an active roster brought up for one
 *   who scores less (`@fa/planner/mlb-pickups` `callUpIdeas`), as a `roster_move` row for Kyle's Approve. The spring
 *   run also checks MLB's Opening Day against the config's (the lockout of Dec 2026 can move it).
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
import { executionPolicy, isKyleActor } from "@fa/core";
import { type Action, type Db, actions, expireLapsed, history, isPaused, openExceptions, raiseException, recordIntent, settingsInForce, snapshots, transition } from "@fa/db";
import { type MlbWhere, easternDay, ilStates, mlbPeopleUrl, mlbScheduleUrl, mlbTeamId, mlbTransactionsUrl, parseMlbPeople, parseMlbRosterEvents, parseMlbSchedule, playableGames, saveSnapshot, type TeamDay, teamDays } from "@fa/ingest";
import { type BaseballLineupPlan, type DayRates, type DayRatesFile, type LineupPage, lineupPushText, planBaseballLineup, readDayRates } from "@fa/planner/mlb-lineup";
import { type GwinnettPlayer, type IlMoveIdea, type PickupCandidate, type PickupIdea, type PickupMoney, type RosterCounts, type RosterMoveStep, callUpIdeas, ilMoveIdeas, pickupIdeas } from "@fa/planner/mlb-pickups";
import { type Ruleset, loadRuleset } from "@fa/rules";
import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { AUTO_ACTOR, autoSubmit } from "./auto";
import { decideAndRecord } from "./autopilot";
import { ledgerMoves } from "./baseball-moves";
import { bidsOut, nameKey } from "@fa/planner/mlb-offseason-moves";
import { repoFile } from "./env";
import { GWINNETT_PITCHING_KIND, type PitchingConfig, contextFrom, matchupFile, pitcherGainFor, pitchingUrls, pitchingWeekPushText, planGwinnettPitching, startAdjustFor } from "./gwinnett-pitching";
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
}

export function gwinnettLineupConfig(read: () => string = () => readFileSync(repoFile("leagues/baseball/lineups.json"), "utf8")): GwinnettLineupConfig {
  const raw = JSON.parse(read()) as GwinnettLineupConfig;
  if (!raw.regularSeason?.start || !raw.regularSeason.end || !raw.ratesPath || !raw.rulesetPath) throw new Error("leagues/baseball/lineups.json needs regularSeason, ratesPath and rulesetPath");
  return raw;
}

let ratesCache: { path: string; rates: DayRates } | undefined;
export function gwinnettRates(cfg: GwinnettLineupConfig): DayRates {
  if (ratesCache?.path !== cfg.ratesPath) ratesCache = { path: cfg.ratesPath, rates: readDayRates(JSON.parse(readFileSync(repoFile(cfg.ratesPath), "utf8")) as DayRatesFile) };
  return ratesCache.rates;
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

/** The morning run's booking for today (Pacific): a regular-season day's lineup, or a spring window day's roster check;
 * undefined on any other day or once its time has passed. */
export function gwinnettMorningBooking(now: Date, cfg: GwinnettLineupConfig): { at: Date; reason: string; idempotencyKey: string } | undefined {
  const day = pacific(now);
  const spring = inSpringWindow(cfg, day);
  if (!inRegularSeason(cfg, day) && !spring) return undefined;
  const at = localInstant(day, cfg.morningPT);
  if (at <= now) return undefined;
  return { at, reason: `${cfg.morningPT} ${spring ? "spring roster check" : "lineup"}`, idempotencyKey: `${GWINNETT}|lineup|${at.toISOString()}` };
}

/**
 * The day's later runs: `leadMinutes` before the first pitch of each later slate among Gwinnett's clubs, a slate being the
 * games starting within two hours of its first; only those still ahead by the lead plus 30 minutes, at most `followUps`.
 */
export function gwinnettFollowUps(clubs: ReadonlyMap<number, TeamDay>, gwinnettClubs: ReadonlySet<number>, now: Date, cfg: Pick<GwinnettLineupConfig, "leadMinutes" | "followUps">): Array<{ at: Date; reason: string; idempotencyKey: string }> {
  const lead = cfg.leadMinutes * 60_000;
  const starts = [...new Set([...gwinnettClubs].map((id) => clubs.get(id)?.firstPitch).filter((s): s is string => !!s))]
    .map((s) => new Date(s))
    .filter((d) => d.getTime() - lead > now.getTime() + 30 * 60_000)
    .sort((a, b) => a.getTime() - b.getTime());
  const out: Array<{ at: Date; reason: string; idempotencyKey: string }> = [];
  let covered = 0;
  for (const s of starts) {
    if (s.getTime() < covered || out.length >= cfg.followUps) continue;
    const at = new Date(s.getTime() - lead);
    out.push({ at, reason: `before the ${s.toLocaleTimeString("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit" })} PT slate`, idempotencyKey: `${GWINNETT}|lineup|${at.toISOString()}` });
    covered = s.getTime() + 2 * 3_600_000;
  }
  return out;
}

/** The roster page's players as the pickups and IL moves see them. */
export function gwinnettPlayers(page: BaseballRosterPage, rates: DayRates): GwinnettPlayer[] {
  const out: GwinnettPlayer[] = [];
  for (const p of page.players) {
    if (p.status === "restricted" || p.status === "other") continue;
    const rate = rates.byFods.get(p.id);
    const opts = optionsUsed(p.options);
    out.push({
      fodsId: p.id,
      name: p.name,
      status: p.status,
      ...(rate ? { rate } : {}),
      ...(rate?.mlbam ? { mlbam: rate.mlbam } : {}),
      // Three option years to start (CBA "Rosters"); a sixth send-down in a season needs waivers.
      optionable: !!opts && opts.years < 3 && opts.thisSeason < 5,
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
  kind: "morning" | "follow-up";
  /** Public JSON through one Browserless connection (`fetchJsonsInBrowser`). */
  fetchJsons: (urls: string[]) => Promise<Array<{ url: string; json?: unknown; error?: string }>>;
  /** The cloud FODS browser with the lineup write (and nothing else) allowed. */
  openFods: () => FodsBrowser & { close?: () => Promise<void> };
  notify: (p: { title: string; body: string; mode: "approve" | "manual" | "info"; actionId?: string; expiresAt?: Date; kind: string; priority?: 1 | 2 | 3 | 4 | 5 }) => Promise<void>;
  /** Book a later run (the task's own trigger with a delay and a global key). */
  book?: (b: { at: Date; reason: string; idempotencyKey: string }) => Promise<void>;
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
  ilMoves?: string[];
  pickups?: string[];
  callUps?: string[];
  /** The pitching plan's line: starts in the window, the arm used. */
  pitching?: string;
}

const toPage = (p: BaseballLineupPage): LineupPage => ({ teamId: p.teamId, date: p.date, caps: p.caps, rows: p.rows.map((r) => ({ id: r.id, name: r.name, positions: r.positions, ...(r.mlbTeam ? { mlbTeam: r.mlbTeam } : {}), slot: r.slot, options: r.options, locked: r.locked, il: r.il, minors: r.minors, sent: r.sent })) });

function samePlacement(plan: BaseballLineupPlan, saved: Record<string, string> | undefined): boolean {
  if (!saved) return false;
  return plan.lineup.every((a) => saved[a.id] === a.slot);
}

/** One lineup run: read, plan, save by itself (tier auto), push what changed; in the morning, IL moves and pickups. */
export async function runGwinnettLineup(db: Db, deps: GwinnettRunDeps): Promise<GwinnettRunResult> {
  const cfg = deps.config ?? gwinnettLineupConfig();
  const { now } = deps;
  const date = easternDay(now);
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
  if (inSpringWindow(cfg, date)) return runGwinnettSpring(db, deps, cfg, date);
  if (!inRegularSeason(cfg, date)) return { date, note: `${date} is not a regular-season day (${cfg.regularSeason.start} to ${cfg.regularSeason.end}): nothing read` };
  const ruleset = gwinnettRuleset(cfg);
  const rates = gwinnettRates(cfg);

  // MLB first (one connection): an off day opens no FODS browser. In the morning, MLB's moves and, for the call-ups,
  // where MLB has each player Gwinnett had at the last read (the same connection: no Browserless unit more).
  const yesterday = new Date(Date.parse(`${date}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const ids = deps.kind === "morning" && cfg.callUps ? await gwinnettMlbIds(db, rates) : [];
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
  const urls = [
    mlbScheduleUrl(date),
    ...(deps.kind === "morning" ? [mlbTransactionsUrl(yesterday, date)] : []),
    ...(peopleUrl ? [peopleUrl] : []),
    ...(pUrls ? [pUrls.splits, ...(deps.kind === "morning" ? [pUrls.range] : [])] : []),
  ];
  const got = await deps.fetchJsons(urls);
  const schedule = got.find((g) => g.url === urls[0]);
  if (!schedule?.json) throw new Error(`MLB's schedule was not read: ${schedule?.error ?? "no answer"}`);
  const games = playableGames(parseMlbSchedule(schedule.json, date));
  if (!games.length) return { date, note: `no MLB games on ${date}: nothing to set` };
  const clubs = teamDays(games);
  const tx = got.find((g) => g.url === urls[1]);
  const events = tx?.json ? parseMlbRosterEvents(tx.json) : [];
  if (tx && !tx.json) deps.warn?.("gwinnett: MLB's roster moves were not read; no IL moves this morning", { error: tx.error });
  const ppl = peopleUrl ? got.find((g) => g.url === peopleUrl) : undefined;
  const levels = ppl?.json ? parseMlbPeople(ppl.json) : undefined;
  if (ppl && !ppl.json) deps.warn?.("gwinnett: where MLB has each player was not read; no call-ups this morning", { error: ppl.error });
  const splits = pUrls ? got.find((g) => g.url === pUrls.splits) : undefined;
  const rangeRead = pUrls && deps.kind === "morning" ? got.find((g) => g.url === pUrls.range) : undefined;
  const ctx: MatchupContext | undefined = file ? contextFrom(file, splits?.json, deps.warn) : undefined;
  const startAdjust = ctx ? startAdjustFor(ctx) : undefined;

  // A later run: the morning's page with the new schedule; the same placement as saved → no FODS browser.
  const prior = await latestSnapshot<GwinnettLineupSnapshot>(db, GWINNETT_LINEUP_KIND, date);
  if (deps.kind === "follow-up" && prior?.payload.saved) {
    const replan = planBaseballLineup({ page: prior.payload.page, ruleset, rates, clubs, ...(startAdjust ? { startAdjust } : {}) });
    if (samePlacement(replan, prior.payload.saved)) return { date, note: "the best lineup is the one saved this morning: FODS not opened", outcome: "unchanged", changes: 0 };
  }

  const browser = deps.openFods();
  const result: GwinnettRunResult = { date, note: "" };
  try {
    const got = await browser.get(baseballLineupUrl({ teamId: GWINNETT_TEAM_ID, date }));
    if (isSignInPage(got)) throw new LoginRequiredError(got.finalUrl);
    if (got.status >= 400) throw new Error(`FODS answered HTTP ${got.status} for the Lineup page`);
    const page = toPage(parseBaseballLineupPage(got.html));
    const plan = planBaseballLineup({ page, ruleset, rates, clubs, ...(startAdjust ? { startAdjust } : {}) });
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
    const lineup = await saveLineup(db, { browser, page, plan, ruleset, now, date, deps });
    Object.assign(snap, lineup);
    await saveSnapshot(db, { leagueId: GWINNETT, source: "worker", kind: GWINNETT_LINEUP_KIND, periodKey: date, fetchedAt: now, payload: snap });
    result.outcome = snap.outcome;
    result.changes = plan.changes.length;
    result.note = snap.note;

    if (deps.kind === "morning") {
      // The later slates' runs.
      const mine = new Set(page.rows.filter((r) => !r.minors && !r.il).map((r) => mlbTeamId(r.mlbTeam)).filter((x): x is number => x !== undefined));
      const later = gwinnettFollowUps(clubs, mine, now, cfg);
      result.booked = [];
      for (const b of later) {
        try {
          await deps.book?.(b);
          result.booked.push(b.at.toISOString());
        } catch (e) {
          deps.warn?.("gwinnett: a later lineup run was not booked", { at: b.at.toISOString(), error: (e as Error).message });
        }
      }
      // The pitching week: the reads already made, nothing opened.
      const spCap = plan.caps.SP ?? 2;
      const rpCap = plan.caps.RP ?? 4;
      const daysLeft = Math.max(0, Math.round((Date.parse(`${cfg.regularSeason.end}T12:00:00Z`) - Date.parse(`${date}T12:00:00Z`)) / 86_400_000) + 1);
      const spMax = cfg.callUps?.spMax ?? 6;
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
      const pickupsDay = pacificWeekday(now) === cfg.pickups.weekday;
      // IL moves and pickups need the roster page (counts, options, money).
      try {
        const rp = await browser.get(baseballUrls.roster(GWINNETT_TEAM_ID));
        if (isSignInPage(rp)) throw new LoginRequiredError(rp.finalUrl);
        const roster = parseBaseballRoster(rp.html);
        const players = gwinnettPlayers(roster, rates);
        const counts = rosterCounts(roster);
        if (counts && events.length) result.ilMoves = await proposeIlMoves(db, { players, counts, events: ilStates(events), now, date, cfg, deps });
        if (counts && levels?.size && cfg.callUps) {
          const start = Date.parse(`${cfg.regularSeason.start}T12:00:00Z`);
          const end = Date.parse(`${cfg.regularSeason.end}T12:00:00Z`);
          const restOfSeason = Math.max(0, Math.min(1, (end - now.getTime()) / (end - start)));
          result.callUps = await proposeCallUps(db, { players, counts, levels, spOnActive: roster.counts["SP on 26-Man"]?.n, restOfSeason, now, date, cfg, deps });
        }
        if (counts && pickupsDay) {
          const pitcherGain = cfg.pitching ? pitcherGainFor({ page, rates, roster: players, spCap, rpCap, daysLeft, spMax }) : undefined;
          result.pickups = await proposePickups(db, { browser, roster, players, counts, rates, ruleset, now, date, cfg, deps, ...(pitcherGain ? { pitcherGain } : {}) });
        }
      } catch (e) {
        if (e instanceof LoginRequiredError) throw e;
        deps.warn?.("gwinnett: IL moves and pickups not looked at this morning", { error: (e as Error).message });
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
async function gwinnettMlbIds(db: Db, rates: DayRates): Promise<number[]> {
  const lineup = await latestSnapshot<GwinnettLineupSnapshot>(db, GWINNETT_LINEUP_KIND);
  const check = lineup ? undefined : await latestSnapshot<GwinnettRosterCheck>(db, GWINNETT_ROSTER_CHECK_KIND);
  const fods = lineup ? lineup.payload.page.rows.map((r) => r.id) : (check?.payload.players ?? []).map((p) => p.fodsId);
  return [...new Set(fods.map((id) => rates.byFods.get(id)?.mlbam).filter((m): m is number => m !== undefined))];
}

/** The spring check's snapshot: who was where, and the call-ups proposed. */
export interface GwinnettRosterCheck {
  date: string;
  readAt: string;
  openingDay: { config: string; mlb?: string };
  counts: RosterCounts;
  players: Array<{ fodsId: string; name: string; status: string; mlbam?: number; mlb?: MlbWhere }>;
  callUps: string[];
  note: string;
}

const seasonUrl = (season: number) => `https://statsapi.mlb.com/api/v1/seasons/${season}?sportId=1`;

/**
 * A morning in the week before Opening Day: no lineup (no games), FODS's roster page, where MLB has each player, the
 * call-ups for Kyle's Approve, and MLB's Opening Day against the config's (told once if it moved).
 */
async function runGwinnettSpring(db: Db, deps: GwinnettRunDeps, cfg: GwinnettLineupConfig, date: string): Promise<GwinnettRunResult> {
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
    const urls = [mlbPeopleUrl(ids), seasonUrl(cfg.season)];
    const got = await deps.fetchJsons(urls);
    const ppl = got.find((g) => g.url === urls[0]);
    if (!ppl?.json) throw new Error(`where MLB has Gwinnett's players was not read: ${ppl?.error ?? "no answer"}`);
    const levels = parseMlbPeople(ppl.json);
    const mlbStart = ((got.find((g) => g.url === urls[1])?.json as { seasons?: Array<{ regularSeasonStartDate?: string }> } | undefined)?.seasons ?? [])[0]?.regularSeasonStartDate;
    if (mlbStart && mlbStart !== cfg.regularSeason.start) {
      const message = `MLB's Opening Day is now ${mlbStart}; leagues/baseball/lineups.json still says ${cfg.regularSeason.start}. The lineup runs and the spring checks follow the config: a chat on the repo moves both dates (regularSeason) before then.`;
      const raised = await raiseException(db, { leagueId: GWINNETT, kind: GWINNETT_SEASON_DATES, message, blocks: false, dedupeOn: "" }).catch(() => undefined);
      if (raised?.created) await deps.notify({ title: "Gwinnett: MLB's Opening Day moved", body: message, mode: "info", kind: "gwinnett-season-dates", priority: 4 });
    }
    const callUps = cfg.callUps ? await proposeCallUps(db, { players, counts, levels, spOnActive: roster.counts["SP on 26-Man"]?.n, restOfSeason: 1, now, date, cfg, deps }) : [];
    const away = players.filter((p) => p.status === "active" && p.mlbam !== undefined && (levels.get(p.mlbam)?.level === "minors" || levels.get(p.mlbam)?.level === "none"));
    const note = `${callUps.length} call-up${callUps.length === 1 ? "" : "s"} proposed` + (away.length ? `; on the 26-man but not on an MLB roster: ${away.map((p) => `${p.name} (${levels.get(p.mlbam!)!.level === "none" ? "no club" : "minors"})`).join(", ")}` : "");
    const snap: GwinnettRosterCheck = {
      date,
      readAt: now.toISOString(),
      openingDay: { config: cfg.regularSeason.start, ...(mlbStart ? { mlb: mlbStart } : {}) },
      counts,
      players: players.map((p) => ({ fodsId: p.fodsId, name: p.name, status: p.status, ...(p.mlbam !== undefined ? { mlbam: p.mlbam, ...(levels.get(p.mlbam) ? { mlb: levels.get(p.mlbam) } : {}) } : {}) })),
      callUps,
      note,
    };
    await saveSnapshot(db, { leagueId: GWINNETT, source: "worker", kind: GWINNETT_ROSTER_CHECK_KIND, periodKey: date, fetchedAt: now, payload: snap });
    return { date, note, callUps };
  } finally {
    await browser.close?.();
  }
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

async function saveLineup(
  db: Db,
  input: { browser: FodsBrowser; page: LineupPage; plan: BaseballLineupPlan; ruleset: Ruleset; now: Date; date: string; deps: GwinnettRunDeps },
): Promise<Pick<GwinnettLineupSnapshot, "outcome" | "note" | "saved">> {
  const { page, plan, date, deps } = input;
  const current = Object.fromEntries(page.rows.map((r) => [r.id, r.slot]));
  if (!plan.changes.length) return { outcome: "unchanged", note: `the lineup on FODS is already the best (${plan.total} pts projected)`, saved: current };
  const season = Number(date.slice(0, 4));
  const subject = `Gwinnett lineup ${date}: ${plan.changes.length} change${plan.changes.length === 1 ? "" : "s"} (+${Math.round((plan.total - plan.current) * 10) / 10} pts)`;
  const verdict = await decideAndRecord(db, { leagueId: GWINNETT, kind: "set_lineup", subject, legal: "legal" }, { source: "gwinnett-lineup", actionType: "set_lineup", facts: { changes: plan.changes, total: plan.total, current: plan.current, notes: plan.notes }, warn: deps.warn });
  const text = lineupPushText(plan, { saved: true });
  const r = await recordIntent(db, {
    leagueId: GWINNETT,
    period: { season, date },
    type: "set_lineup",
    payload: { date, teamId: GWINNETT_TEAM_ID, lineup: plan.lineup.map((a) => ({ playerId: a.id, slot: a.slot })), changes: plan.changes },
    actor: LINEUP_ACTOR,
    explanation: { expected: plan.total, currentExpected: plan.current, summary: subject, text: text.body, notes: plan.notes, ...(verdict.journalId ? { journalId: verdict.journalId } : {}) },
    approvalExpiresAt: new Date(input.now.getTime() + 8 * 3_600_000),
  });
  if (!r.created && r.action.status !== "proposed") return { outcome: "unchanged", note: `this lineup was already ${r.action.status} (${r.action.id})`, saved: current };
  const { settings } = await settingsInForce(db, GWINNETT);
  const level = executionPolicy(settings.automation?.set_lineup);
  if (verdict.outcome !== "act" || level === "never") {
    if (verdict.outcome === "ask" && level !== "never") {
      await transition(db, { actionId: r.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier", note: verdict.reasons.join("; ") });
      await deps.arm?.(r.action.id, r.action.approvalExpiresAt ?? new Date(input.now.getTime() + 8 * 3_600_000));
      await deps.notify({ title: lineupPushText(plan, { saved: false }).title, body: `${text.body}\nWaiting on your Approve: ${verdict.reasons.slice(1).join("; ") || "the autopilot asked"}.`, mode: "approve", actionId: r.action.id, kind: "gwinnett-lineup", priority: 3 });
      return { outcome: "waiting", note: `on Kyle's Approve (${verdict.reasons.join("; ")})` };
    }
    await transition(db, { actionId: r.action.id, from: "proposed", to: "cancelled", actor: LINEUP_ACTOR, note: `not saved: ${verdict.outcome} (${verdict.reasons.join("; ")})` });
    return { outcome: "not-run", note: `not saved: ${verdict.reasons.join("; ")}` };
  }
  const sub = await autoSubmit(db, r.action.id, { reason: subject });
  if (!sub.submitted) return { outcome: "not-run", note: `the row could not be submitted (${r.action.id})` };
  const res = await runLineupRow(db, input.browser, r.action.id, { date, lineup: plan.lineup.map((a) => ({ playerId: a.id, slot: a.slot })), ruleset: input.ruleset });
  if (res.outcome === "confirmed") {
    await deps.notify({ ...text, mode: "info", kind: "gwinnett-lineup", priority: 3 });
    return { outcome: "saved", note: res.note, saved: res.saved };
  }
  await deps.notify({ title: "Gwinnett lineup not saved", body: `${res.posted ? "It was sent to FODS but the re-read did not show it: check the Lineup page." : "Nothing was changed on FODS:"} ${res.note}`, mode: "info", kind: "gwinnett-lineup", priority: 4 });
  return { outcome: "failed", note: res.note };
}

/** Save one submitted lineup row and settle it from FODS's re-read. */
async function runLineupRow(db: Db, browser: FodsBrowser, actionId: string, p: { date: string; lineup: Array<{ playerId: string; slot: string }>; ruleset: Ruleset }): Promise<{ outcome: "confirmed" | "failed"; note: string; posted: boolean; saved?: Record<string, string> }> {
  const res = await setBaseballLineup(browser, { ownTeamId: GWINNETT_TEAM_ID, date: p.date, lineup: p.lineup, ruleset: p.ruleset });
  if (res.outcome === "confirmed") {
    const note = res.posted ? `confirmed from the re-read: ${res.moves.map((m) => `${m.name} ${m.from}→${m.to}`).join(", ")}` : "already in place on FODS (nothing posted)";
    await transition(db, { actionId, from: "submitted", to: "confirmed", actor: GWINNETT_EXECUTOR, note, platformRef: `fods:lineup:${p.date} @ ${res.verifiedAt.toISOString()}` });
    return { outcome: "confirmed", note, posted: res.posted, saved: Object.fromEntries(res.page.rows.map((r) => [r.id, r.slot])) };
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
  input: { players: GwinnettPlayer[]; counts: RosterCounts; events: ReturnType<typeof ilStates>; now: Date; date: string; cfg: GwinnettLineupConfig; deps: GwinnettRunDeps },
): Promise<string[]> {
  const { now, date, deps } = input;
  const skip = await leftAlone(db, ["roster_move"], now);
  const ideas = ilMoveIdeas({ roster: input.players, counts: input.counts, mlbIl: input.events, skip });
  const out: string[] = [];
  for (const idea of ideas) out.push(await recordMoveIdea(db, idea, { now, date, cfg: input.cfg, deps }));
  return out;
}

async function recordMoveIdea(db: Db, idea: IlMoveIdea, ctx: { now: Date; date: string; cfg: GwinnettLineupConfig; deps: GwinnettRunDeps; kind?: "gwinnett-il" | "gwinnett-call-up"; approvalHours?: number }): Promise<string> {
  const { now, date, deps } = ctx;
  const kind = ctx.kind ?? "gwinnett-il";
  const subject = idea.steps.length ? idea.steps.map((s) => `${s.move === "26man" ? "call up" : s.move === "40man" ? "add to the 40-man" : s.move === "il" ? `IL (${s.duration}-day)` : s.move} ${s.player}`).join(", then ") : idea.why;
  const verdict = await decideAndRecord(db, { leagueId: GWINNETT, kind: "roster_move", subject, legal: "legal" }, { source: kind, actionType: "roster_move", facts: idea, warn: deps.warn });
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
  const league = await latestSnapshot<{ rosters?: Array<{ players?: Array<{ id: string }> }> }>(db, "baseball-league-rosters", undefined, null);
  if (!league) return undefined;
  return new Set((league.payload.rosters ?? []).flatMap((t) => (t.players ?? []).map((p) => p.id)));
}

async function proposePickups(
  db: Db,
  input: { browser: FodsBrowser; roster: BaseballRosterPage; players: GwinnettPlayer[]; counts: RosterCounts; rates: DayRates; ruleset: Ruleset; now: Date; date: string; cfg: GwinnettLineupConfig; deps: GwinnettRunDeps; pitcherGain?: Parameters<typeof pickupIdeas>[0]["pitcherGain"] },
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
  // Who is on an AAA roster: the desk's newest read of all 30 (else the values file's own free agents).
  const owned = (await ownedOnAaa(db)) ?? new Set<string>();
  const fas: PickupCandidate[] = [];
  for (const d of input.rates.byMlbam.values()) {
    if (d.pts === undefined) continue;
    if (owned.size ? d.fodsId && owned.has(d.fodsId) : d.fodsId) continue;
    fas.push({ name: d.name, ...(d.fodsId ? { fodsId: d.fodsId } : {}), ...(d.mlbam ? { mlbam: d.mlbam } : {}), rate: d, source: "fa" });
  }
  // The desk's newest waivers read.
  const desk = await latestSnapshot<{ waivers?: Array<{ cells: Record<string, string>; playerId?: string }> }>(db, "baseball-desk-read", undefined, null);
  for (const w of desk?.payload.waivers ?? []) {
    const rate = w.playerId ? input.rates.byFods.get(w.playerId) : undefined;
    if (!rate || !w.playerId) continue;
    const salary = Number(String(Object.entries(w.cells).find(([k]) => /salary|contract/i.test(k))?.[1] ?? "").replace(/[$,]/g, ""));
    fas.push({ name: rate.name, fodsId: w.playerId, ...(rate.mlbam ? { mlbam: rate.mlbam } : {}), rate, source: "waivers", ...(Number.isFinite(salary) && salary > 0 ? { salaryM: salary > 1000 ? salary / 1e6 : salary } : {}) });
  }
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
  const verdict = await decideAndRecord(db, { leagueId: GWINNETT, kind, subject, ...(ctx.payrollAfter !== undefined && ctx.ceiling !== undefined ? { payrollAfter: ctx.payrollAfter, ceiling: ctx.ceiling } : {}), legal: "legal" }, { source: "gwinnett-pickups", actionType: kind, facts: idea, warn: deps.warn });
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
  const body = [idea.why, ...idea.needs.map((n) => `Needs: ${n}`), ask ? `Approve and the cloud bids on FODS (a raise after an outbid goes up to $${bid!.maxAav.toLocaleString("en-US")}, on your tap).` : "Claim him on FODS yourself."].join("\n");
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
}

export async function submittedGwinnett(db: Db): Promise<Action[]> {
  return db.select().from(actions).where(and(eq(actions.leagueId, GWINNETT), eq(actions.status, "submitted"), inArray(actions.type, ["roster_move", "set_lineup"]))).orderBy(actions.createdAt);
}

/**
 * Each approved Gwinnett roster move (its steps in order) and approved lineup still for today. A stop before FODS
 * answered (sign-in, Browserless) leaves the rest approved for the next pass; nothing is retried blindly.
 */
export async function executeGwinnettSubmitted(db: Db, deps: { browser: () => FodsBrowser; now?: Date; config?: GwinnettLineupConfig; move?: typeof moveBaseballPlayer }): Promise<GwinnettExecuteResult[]> {
  const move = deps.move ?? moveBaseballPlayer;
  const now = deps.now ?? new Date();
  const out: GwinnettExecuteResult[] = [];
  const rows = await submittedGwinnett(db);
  if (!rows.length) return out;
  const blocking = await openExceptions(db, GWINNETT);
  const { settings } = await settingsInForce(db, GWINNETT);
  const today = easternDay(now);
  let browser: FodsBrowser | undefined;
  for (const a of rows) {
    const type = a.type as "roster_move" | "set_lineup";
    const skip = (note: string) => out.push({ actionId: a.id, type, outcome: "skipped", note });
    const fail = async (note: string, posted = false) => {
      const r = await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor: GWINNETT_EXECUTOR, note });
      out.push({ actionId: a.id, type, outcome: r.ok ? "failed" : "skipped", note, posted });
    };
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
    if (type === "roster_move" && (await history(db, a.id)).filter((e) => e.toStatus === "submitted" && e.fromStatus !== "submitted").at(-1)?.actor === AUTO_ACTOR) {
      await fail("not run: a roster move needs Kyle's own Approve; nothing was posted");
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
        const r = await runLineupRow(db, browser, a.id, { date: p.date, lineup: p.lineup, ruleset: gwinnettRuleset(deps.config ?? gwinnettLineupConfig()) });
        out.push({ actionId: a.id, type, outcome: r.outcome, note: r.note, posted: r.posted });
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
        const r = await move(browser, { ownTeamId: GWINNETT_TEAM_ID, playerId: s.playerId, move: s.move, ...(s.duration ? { duration: String(s.duration) as "10" | "15" | "60" } : {}) });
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
      const t = await transition(db, { actionId: a.id, from: "submitted", to: "confirmed", actor: GWINNETT_EXECUTOR, note, platformRef: `fods:roster-move @ ${new Date().toISOString()}` });
      out.push({ actionId: a.id, type, outcome: t.ok ? "confirmed" : "skipped", note });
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
  const what = r.type === "set_lineup" ? "lineup" : "roster move";
  if (r.outcome === "confirmed") return { title: `Gwinnett: ${subject}`.slice(0, 120), body: `Done on FODS, ${r.note}.` };
  if (r.outcome === "failed") return { title: `Gwinnett: ${what} not made`, body: `${r.posted ? "It was sent to FODS but not confirmed: check the roster page. " : "Nothing was changed on FODS: "}${r.note}.` };
  return undefined;
}
