/**
 * The weekly plan for one league: forecasts for everyone who matters, the best legal lineup under
 * the locks in force right now, the matchup odds, K/DEF streaming calls and late-scratch swaps.
 * Pure: given the same inputs and seed it returns the same plan, so every alert can be replayed.
 */
import { type ActionType, type MarketSnapshot, type Period, periodKey } from "@fa/core";
import type { ImportedPlayer } from "@fa/connector-manual";
import { lateScratchSwaps, optimizeLineup, streamingDecision, type Candidate, type MarketParams, type ScratchSwap, type StreamDecision, type ValuedPlayer } from "@fa/decisions";
import { type EcrRow, type GameStatus, type InjuryRow, type SnapRow, type TeamGameView, injuriesByPlayer } from "@fa/ingest";
import {
  DEFAULT_USAGE, type Distribution, type Fitted, type HandcuffShare, IR_MINIMUM_WEEKS, type InjuryPersistence, type PlayRates, type PlayerWeekFact, type SimPlayer,
  consecutiveMissed, forecastPlayer, lineupTotal, playProbability, playProbabilityAhead, positionPriors, rankPoints, seedFromString, usageProjection, winProbability,
} from "@fa/models";
import { type FantasyPosition, PlayerIndex, normalizeName } from "@fa/players";
import { BENCH, INJURED_RESERVE, type Ruleset, type SlotAssignment, hasErrors, rosterCapacity, validateLineup } from "@fa/rules";
import { type PlayoffOdds, describePlayoffs, playoffHorizon, playoffOdds, playoffWeights } from "./playoffs";
import { type StashIdea, type ValuablePlayer, type ValuedRosterPlayer, droppableBench, playoffStashes, valuablePlayers } from "./valuable";
import { type GradedIncomingOffer, type PendingOffer, type TradeNote, describeIncoming, gradeIncomingOffers, simInputs, simulatedMarginals, tradeValuation } from "./trades";
import type { PublicProjections } from "./public-projections";
import { type SourceLog, buildSourceLog } from "./sources";
import { type BreakoutAlert, type BreakoutsFit, describeBreakouts, planBreakouts } from "./breakouts";
import { type RankPage, laterRanks } from "./later-rank";
import { localParts } from "./waivers";

export interface LiveFit extends Fitted {
  version: string;
  playRates: PlayRates;
  /** P(play k weeks ahead | this week's status), for the rest-of-season forecast; absent in fits before v1.1. */
  persistence?: InjuryPersistence;
  priors: ReturnType<typeof positionPriors>;
  /** The RB handcuff share (study A-i); present only in fits made with `--hazard`, not read by the planner yet. */
  handcuff?: HandcuffShare;
  /** Breakout-alert thresholds (versioned data; absent in fits before the item-D study): alerts only, never a forecast input. */
  breakouts?: BreakoutsFit;
  /**
   * The later-week rank rule (docs/MODEL.md → "The later-week rank"). With `ros-order`, the mean of every week after
   * this one takes FantasyPros' rest-of-season order on the weekly scale (from `PlanInput.rosEcr`), for QB, RB, WR and
   * TE, whenever that page is current: scraped after the last completed week's games. Otherwise the later weeks keep
   * this week's rank, with a plan note. This week, P(play), the tiers and the cap never read it. While it is on, the
   * valuable-player guardrail protects a player valuable under either rule (Kyle, Oct 15). Absent = this week's rank.
   */
  laterRank?: { rule: "ros-order" };
}

/**
 * The healthy-player hazard (docs/MODEL.md → "A." → A-i, `@fa/models` hazard.ts once fitted): P(play k weeks
 * ahead | startable tier, no tag on this week's final report), per position, index k-1. Declared
 * structurally here so the planner reads it off `fit.persistence.hazard` whatever fit version wrote it;
 * without the block every later-week number is the flat healthy rate, as before.
 */
export interface HazardLike {
  horizon: number;
  byPosition: Partial<Record<FantasyPosition, number[]>>;
}

/** P(play `ahead` weeks on) from the hazard, `ahead` clamped to [1, horizon]; no curve for the position = undefined. */
export function hazardAhead(h: HazardLike, position: FantasyPosition, ahead: number): number | undefined {
  if (position === "DEF") return 1;
  const curve = h.byPosition[position];
  if (!curve?.length) return undefined;
  const k = Math.min(Math.max(1, Math.round(ahead)), Math.max(1, Math.min(h.horizon, curve.length)));
  return curve[k - 1];
}

/**
 * Yahoo roster statuses that mean a reserve list (the nflverse report does not list these players): IR, PUP and NFI,
 * reserve ("-R") or the active lists ("PUP-P", "NFI-A") a player who is not practicing sits on. Only IR-R is "designated
 * for return": the curve was fitted on the NFL's R48 (Reserve/Injured, designated for return) alone, while PUP-R and
 * NFI-R are the PUP and NFI reserve lists (R04 / R05), fitted with plain IR (audit BUG-064; docs/MODEL.md → "IR return timing").
 */
const IR_STATUS = /^(IR|IR-R|PUP|PUP-R|PUP-P|NFI|NFI-R|NFI-A)$/i;
const IR_DESIGNATED = /^IR-R$/i;

/**
 * An owner injury timeline (leagues.json → preferences.injuryOverrides, resolved by `@fa/db` to a canonical id):
 * out through week `outThrough`, P(play) `pReturn` the week after, then rising geometrically (0.6 a week).
 */
export interface InjuryOverrideInput {
  playerId: string;
  name: string;
  outThrough: number;
  pReturn: number;
}

/** P(play) in week `w` under an override, before the tier scale: 0 through `outThrough`, `pReturn` the week after, then 1 − (1 − pReturn) × 0.4^k (ATMFL's rule). */
export function overridePlayAhead(o: { outThrough: number; pReturn: number }, w: number): number {
  if (w <= o.outThrough) return 0;
  const k = w - o.outThrough - 1;
  return k === 0 ? o.pReturn : 1 - (1 - o.pReturn) * Math.pow(0.4, k);
}

export interface PlanInput {
  leagueId: string;
  ruleset: Ruleset;
  fit: LiveFit;
  index: PlayerIndex;
  period: Period;
  now: Date;
  /** Every team's roster from the latest import; mine and the opponent's are planned, the rest define free agents. */
  rosters: Map<number, ImportedPlayer[]>;
  myTeam: number;
  opponentTeam?: number;
  /** This season's facts (weeks before the period) and last season's. */
  factsThisSeason: PlayerWeekFact[];
  factsLastSeason: PlayerWeekFact[];
  /**
   * What the run's inputs lacked and how it was read, said in the plan's notes: before a season's first kickoff its
   * stats and injury files are not published yet and are planned as empty (audit BUG-048 of Dec 27 2026).
   */
  inputNotes?: readonly string[];
  ecr: EcrRow[];
  /**
   * Weekly consensus rows from earlier scrapes (any weeks, any order). The weekly page lists only players with a
   * game this week, so a player on bye or inactive now has no `ecr` row; for later weeks his most recent earlier
   * rank stands in, instead of the "below the page" cap meant for players the experts left off.
   */
  priorEcr?: EcrRow[];
  /**
   * The rank fed to the rank curve's mean for the weeks after this one, by player id (docs/MODEL.md → "The later-week
   * rank": `laterRanks` builds it). A player not in it keeps the live rule (this week's rank, else his most recent
   * earlier one). This week's forecast, P(play), the tier and the unranked cap never read it. Absent = the live rule.
   */
  laterRank?: ReadonlyMap<string, number>;
  /**
   * This week's FantasyPros rest-of-season positional rows (`parseRosPositional` of DynastyProcess `db_fpecr_latest.csv`),
   * read by the fit's `laterRank` rule; absent or empty = the later weeks keep this week's rank.
   */
  rosEcr?: EcrRow[];
  injuries: InjuryRow[];
  teamGames: Map<string, TeamGameView>;
  streamingThreshold?: number;
  draws?: number;
  /** Owner preferences (league settings): protected players are never proposed as drops, hidden positions never get pickup suggestions. */
  preferences?: { protectedPlayerIds?: readonly string[]; hiddenPickupPositions?: readonly string[]; declinedTrades?: readonly TradeNote[]; pendingTrades?: readonly TradeNote[]; valuableMargin?: number; stashMargin?: number; breakouts?: { limit?: number; includeOtherTeams?: boolean }; injuryOverrides?: readonly InjuryOverrideInput[] };
  /** With a schedule the plan also carries playoff odds; standings come from the latest roster import. */
  schedule?: Record<string, Array<[number, number]>>;
  standings?: Record<string, { wins: number; losses: number; ties: number; pointsFor?: number }>;
  /**
   * In a playoff week, the teams still alive in the bracket when the import reads them (`PlayoffInput.alive`, audit
   * BUG-031); absent = unknown, and the odds from this week on are conditional on being alive now.
   */
  playoffAlive?: readonly number[];
  /** Trade offers pending on Yahoo at the latest import (the Yahoo connector reads them off the team page). */
  tradeOffers?: PendingOffer[];
  /**
   * The lineup Kyle set himself on the site this week (`@fa/db` `heldLineup`; Kyle, Oct 27 2026): it holds for the
   * week, and the plan only swaps out a starter ruled out (`keepHeldLineup`), saying what its own best would add.
   */
  heldLineup?: { actionId: string; lineup: readonly SlotAssignment[]; at: Date; savedAt?: Date };
  /** When the rosters (and Yahoo's projections on them) were read, and for which week: the source log's import time. */
  rosterImport?: { fetchedAt: Date; periodKey: string };
  /**
   * Sleeper's and ESPN's projected points this week, for the source log only (review D1; no decision reads them).
   * NOT WIRED (audit H-12): no job sets this (the direct Sleeper / ESPN fetch from Trigger.dev was left out, hard rule
   * 7), so the log's `sleeper` and `espn` fields are always absent and the weekly grade compares ours, Yahoo and
   * FantasyPros only.
   */
  publicProjections?: PublicProjections;
  /** This season's nflverse snap counts and ffopportunity expected facts, for the breakout alerts only (optional: alerts never block a plan). */
  snapRows?: SnapRow[];
  expectedFacts?: PlayerWeekFact[];
  /** Yahoo's market (preseason and current ranks) from the latest `market` snapshot: prices proposals (`market.ts`). */
  market?: MarketSnapshot;
  /** Pricing parameters (default fixtures/models/market-v1.json = `MARKET_V1`). */
  marketParams?: MarketParams;
}

export interface PlayerForecast {
  id: string;
  name: string;
  position: FantasyPosition;
  team?: string;
  rank?: number;
  status: GameStatus;
  onBye: boolean;
  kickoff?: Date;
  locked: boolean;
  pPlay: number;
  /**
   * P(play) for the availability simulation (decision layer v1.4, docs/MODEL.md → A → "Depth study"): for an
   * untagged, non-IR player in a later week the healthy-player hazard when the fit carries one, else `pPlay`. The
   * expectation (`expected`, lineups, playoff odds, the guardrail) never reads it.
   */
  pPlaySim: number;
  meanIfPlays: number;
  sdIfPlays: number;
  expected: number;
  /** The mean when he plays, before this week's bye zeroes it: what a future week is worth. */
  baseMean: number;
  /** Set on a later-week forecast when the player has no rank this week and an earlier scrape's rank was used (with its date). */
  priorRank?: { ecr: number; scrapeDate: string };
  /** Set on a later-week forecast when `PlanInput.laterRank` supplied the rank of the mean (P(play) kept the live rule's rank). */
  laterRank?: number;
  /** Set when an owner injury override (leagues.json) decided this week's P(play) instead of the report and the fitted curves. */
  override?: { outThrough: number; pReturn: number };
  parts: { rank?: number; usage?: number; market: number };
  ecrProjected?: number;
}

/** What the planner expected a move to gain, kept with the ledger row's explanation (never in the payload) for the counterfactual grade. */
export interface ExpectedGain {
  /** Points this week (a streaming pickup). */
  gainThisWeek?: number;
  /** Weighted rest-of-season points (a stash, a trade). */
  gainRos?: number;
  /** The same per week-equivalent. */
  perWeek?: number;
}

export interface HeldLineupPlan {
  actionId: string;
  at: string;
  /** Starters ruled out (out, inactive, IR, on a bye) swapped for a bench player; `in` absent when nobody could. */
  swaps: Array<{ slot: string; out: string; outName: string; in?: string; inName?: string; reason: string }>;
  /** Expected points of the kept lineup's starters and of the plan's own best lineup. */
  heldExpected: number;
  bestExpected: number;
}

export interface FreeAgentRow {
  id: string;
  name: string;
  position: FantasyPosition;
  team?: string;
  /** Expected points this week. */
  week: number;
  /** Weighted rest-of-season value (offense; 0 for K / DEF, streamed weekly). */
  ros: number;
}

/** How many free agents per position the plan keeps for the picker. */
export const FREE_AGENTS_PER_POSITION = 15;

export interface PlanIntent {
  type: ActionType;
  payload: unknown;
  summary: string;
  /** Set when the move needs Kyle's own approval whatever the ladder says (it drops a valuable player). */
  approval?: string;
  /** The gain the planner expected (streaming, stash and trade_respond intents); graded against what happened. */
  expected?: ExpectedGain;
}

/** A starter tagged Questionable before his kickoff, and the bench player who would take his slot if he sits (audit D-01). */
export interface QuestionableStarter {
  id: string;
  name: string;
  slot: string;
  expected: number;
  kickoff?: Date;
  /** Set to "D" for a Doubtful starter of a lineup Kyle set himself (audit D-08); absent for Questionable. */
  tag?: "D";
  /** The best unlocked bench player eligible at his slot who projects any points; absent when the bench has none. */
  replacement?: { id: string; name: string; expected: number };
}

/**
 * The Questionable starters of a lineup whose games have not started, most valuable first, each with the best unlocked
 * bench player for his slot (one bench player per starter). Pure: the plan computes it, the late check words it.
 */
export function questionableStarters(input: {
  starters: ReadonlyArray<{ id: string; name: string; slot: string; expected: number; status: string; locked: boolean; kickoff?: Date }>;
  bench: ReadonlyArray<{ id: string; name: string; expected: number; locked: boolean; positions: readonly string[] }>;
  slotEligibility: (slot: string, positions: readonly string[]) => boolean;
  /**
   * A lineup Kyle set himself keeps a Doubtful starter (only Out, a bye or 0% is swapped there), so he is listed too,
   * most doubtful first: the plan and the T-90 push then name the swap it knows (audit D-08).
   */
  doubtfulToo?: boolean;
}): QuestionableStarter[] {
  const used = new Set<string>();
  const out: QuestionableStarter[] = [];
  const listed = input.starters.filter((x) => (x.status === "Q" || (input.doubtfulToo && x.status === "D")) && !x.locked);
  for (const s of listed.sort((a, b) => Number(b.status === "D") - Number(a.status === "D") || b.expected - a.expected)) {
    const rep = input.bench
      .filter((b) => !b.locked && b.expected > 0 && !used.has(b.id) && input.slotEligibility(s.slot, b.positions))
      .sort((a, b) => b.expected - a.expected)[0];
    if (rep) used.add(rep.id);
    out.push({ id: s.id, name: s.name, slot: s.slot, expected: s.expected, ...(s.kickoff ? { kickoff: s.kickoff } : {}), ...(s.status === "D" ? { tag: "D" as const } : {}), ...(rep ? { replacement: { id: rep.id, name: rep.name, expected: rep.expected } } : {}) });
  }
  return out;
}

/**
 * The note for my players who have a game this week, no Out tag and no row on this week's rank page, while the page
 * ranks others at their position (audit D-06). Undefined when there is none. Injured-reserve slots are left out.
 */
export function unrankedThisWeek(
  mine: ReadonlyArray<{ id: string; slot: string; f: Pick<PlayerForecast, "name" | "position" | "status" | "onBye" | "pPlay" | "override"> }>,
  rankedIds: ReadonlySet<string>,
  prior: ReadonlyMap<string, { ecr: number; scrapeDate: string }>,
): string | undefined {
  if (!rankedIds.size) return undefined;
  // A bench player the page never ranked is no news: only a current starter, or one an earlier page ranked.
  const missing = mine.filter((p) => p.slot !== INJURED_RESERVE && (p.slot !== BENCH || prior.has(p.id)) && !rankedIds.has(p.id) && !p.f.onBye && p.f.status !== "O" && !p.f.override && p.f.pPlay > 0);
  if (!missing.length) return undefined;
  const one = (p: (typeof missing)[number]) => {
    const was = prior.get(p.id);
    return `${p.f.name} (${p.f.position}${p.slot !== BENCH ? `, in ${p.slot} now` : ""}${was ? `; last ranked #${was.ecr.toFixed(0)} on ${was.scrapeDate}` : ""})`;
  };
  return `No row on this week's rank page for ${missing.map(one).join("; ")}: valued as unranked, below everyone on the page, which can bench a starter. Check ${missing.length > 1 ? "them" : "him"} before you approve.`;
}

/** One line per Questionable starter: who he is and who starts if he sits. */
export function describeQuestionable(q: readonly QuestionableStarter[]): string[] {
  return q.map((s) => {
    if (s.tag === "D") {
      return s.replacement
        ? `${s.name} (${s.slot}) is Doubtful and still starts in the lineup you set: ${s.replacement.name} (${s.replacement.expected.toFixed(1)}) can take ${s.slot}. Nothing is changed unless you change it`
        : `${s.name} (${s.slot}) is Doubtful and still starts in the lineup you set; no unlocked bench player can fill ${s.slot}`;
    }
    return s.replacement
      ? `${s.name} (${s.slot}, ${s.expected.toFixed(1)}) is Questionable: if he is inactive, start ${s.replacement.name} (${s.replacement.expected.toFixed(1)}) at ${s.slot}`
      : `${s.name} (${s.slot}, ${s.expected.toFixed(1)}) is Questionable and no unlocked bench player can fill ${s.slot}`;
  });
}

export interface Plan {
  leagueId: string;
  period: Period;
  periodKey: string;
  modelVersion: string;
  seed: number;
  generatedAt: string;
  forecasts: Record<string, PlayerForecast>;
  lineup: SlotAssignment[];
  previousLineup: SlotAssignment[];
  changes: Array<{ playerId: string; name: string; from: string; to: string }>;
  myTotal: Distribution;
  opponentTotal?: Distribution;
  winProbability?: number;
  /**
   * Starters (mine and the opponent's best lineup) whose game has kicked off: the totals and the win probability are
   * pre-game numbers that do not count the points they have already scored (the plan has no live scores; audit BUG-065).
   * Absent when no starter's game has started.
   */
  matchupInProgress?: { mine: number; theirs: number };
  streaming: StreamDecision[];
  scratches: ScratchSwap[];
  /** Starters tagged Questionable whose game has not started, each with the bench player who would take his slot (audit D-01). Absent when none. */
  questionable?: QuestionableStarter[];
  intents: PlanIntent[];
  notes: string[];
  playoffs?: PlayoffOdds;
  /** Incoming offers graded on the rest-of-season values, when the import carried any. */
  tradeOffers?: GradedIncomingOffer[];
  /** Kyle's own lineup kept for the week, with the swaps of starters ruled out and what the plan's best would add. */
  held?: HeldLineupPlan;
  /** The best free agents for the site's pickup picker: offense by rest-of-season value, K / DEF by this week. */
  freeAgents?: FreeAgentRow[];
  /** The ruleset the plan ran under, so the site checks Kyle's own lineup with `validateLineup` (no file reads there). */
  ruleset?: Ruleset;
  /** My players whose drop always needs Kyle's approval, with the reason (phase 4 guardrail). */
  valuable?: ValuablePlayer[];
  /** Free agents worth stashing for the playoff weeks (also present as pickup intents). */
  stashes?: StashIdea[];
  /** Point-in-time numbers from every source for every rostered player (item E: graded on Tuesday by `gradeSources`). */
  sourceLog?: SourceLog;
  /** Role-change alerts (usage spikes, vacated volume) for this week, when the fit carries thresholds. Never a move. */
  breakouts?: BreakoutAlert[];
  /** My players' weighted rest-of-season values, on the free agents' scale (the scans' waiver gem compares them). */
  rosterValues?: Array<{ id: string; name: string; position: FantasyPosition; value: number; starter: boolean; protected: boolean }>;
  /** The rest-of-season weeks the values span, playoff weeks weighted by the odds of playing them (value ÷ this = a week). */
  rosWeeksEquivalent?: number;
  /** Kyle's "no pickup suggestions at" positions (the scans' waiver gem skips them, as streaming and stashes do). */
  hiddenPickupPositions?: string[];
}

/** The forecasting machinery a plan is built on, shared with the trade grader. */
export interface Forecaster {
  forecasts: Record<string, PlayerForecast>;
  forecastOne: (p: { id: string; name: string; position: FantasyPosition; team?: string; status?: string }) => PlayerForecast;
  /** The same player's forecast for another week (not cached). */
  forecastFor: (p: { id: string; name: string; position: FantasyPosition; team?: string; status?: string }, week: number) => PlayerForecast;
  ecrById: Map<string, EcrRow>;
  /** Most recent earlier rank for players without a row this week (from `PlanInput.priorEcr`). */
  priorById: Map<string, EcrRow>;
  /** Players whose later-week forecasts used an earlier rank (filled as forecasts are made). */
  priorUsed: Set<string>;
  /** Whether a later-week rank (the fit's rule on a current page, or `PlanInput.laterRank`) moves the later weeks' mean. */
  laterRankActive: boolean;
  notes: string[];
  season: number;
  week: number;
}

export function planWeek(input: PlanInput): Plan {
  const { ruleset, fit, index, period, now } = input;
  const fc = makeForecaster(input);
  return finishPlan(input, fc, { ruleset, fit, index, period, now, ...fc });
}

export function makeForecaster(input: PlanInput): Forecaster {
  const { ruleset, fit, index, period, now } = input;
  const notes: string[] = [...(input.inputNotes ?? [])];
  const season = period.season;
  const week = period.week!;
  const inj = injuriesByPlayer(input.injuries, season, week);
  const ecrById = mapEcr(input.ecr, index, input.rosters);
  // Most recent earlier rank per player (newest scrape first; mapEcr keeps the first row it resolves per id).
  const priorById = mapEcr([...(input.priorEcr ?? [])].sort((a, b) => (a.scrapeDate < b.scrapeDate ? 1 : a.scrapeDate > b.scrapeDate ? -1 : 0)), index, input.rosters);
  for (const id of ecrById.keys()) priorById.delete(id);
  const priorUsed = new Set<string>();
  const byPlayerThis = groupByPlayer(input.factsThisSeason);
  const byPlayerLast = groupByPlayer(input.factsLastSeason);
  const leagueImpliedFor = (w: number): number | undefined => {
    const games = [...input.teamGames.values()].filter((g) => g.gameId.startsWith(`${season}_${String(w).padStart(2, "0")}`));
    const implied = games.map((g) => g.impliedTotal).filter((x): x is number => x !== undefined);
    return implied.length ? implied.reduce((a, b) => a + b, 0) / implied.length : undefined;
  };
  const leagueImplied = leagueImpliedFor(week);
  if (leagueImplied === undefined) notes.push("No market lines for this week yet; market adjustment skipped.");
  // An injury status word the parser does not know reads as no tag, which is not "healthy" (audit R-28): the play rate
  // stays the model's (a new bucket would be a model change), and the plan says so for each rostered player it touches.
  const rosteredIds = new Set([...input.rosters.values()].flat().map((p) => p.id));
  const unknownTags = [...inj.values()].filter((r) => r.statusUnknown !== undefined && rosteredIds.has(r.gsisId));
  if (unknownTags.length) notes.push(`Injury status not recognised, read as no tag (check by hand, as you would a Questionable): ${unknownTags.map((r) => `${r.name} "${r.statusUnknown}"`).join("; ")}.`);
  // Yahoo's own tag is the fresher source and had no such note (audit D-22): a word outside the list is read as
  // Questionable, never as healthy, and the plan names it for each of my players.
  const unknownYahoo = (input.rosters.get(input.myTeam) ?? []).filter((p) => p.position !== "DEF" && !knownStatusWord(p.status ?? ""));
  if (unknownYahoo.length) notes.push(`Yahoo status not recognised, read as Questionable (check by hand): ${unknownYahoo.map((p) => `${p.name} "${p.status}"`).join("; ")}.`);
  // Yahoo's own position list decides which slots a player may take (audit D-23); a list without the player file's
  // position is named, because his projection is still made at the file's position.
  const wrongPosition = (input.rosters.get(input.myTeam) ?? []).filter((p) => p.positionMismatch);
  if (wrongPosition.length) notes.push(`Position differs from Yahoo's (the lineup follows Yahoo; the projection uses the player file's): ${wrongPosition.map((p) => `${p.name}: ${p.positionMismatch}`).join("; ")}.`);
  const scheduledWeeks = new Set<number>();
  for (const key of input.teamGames.keys()) {
    const [s, w] = key.split("|");
    if (Number(s) === season) scheduledWeeks.add(Number(w));
  }

  // Depth of this week's consensus page per position: an unranked player is, by the experts' judgment,
  // below everyone on it, so his usage-only projection is capped at the rank curve just past the page.
  const pageDepth = new Map<FantasyPosition, number>();
  for (const r of ecrById.values()) pageDepth.set(r.position, Math.max(pageDepth.get(r.position) ?? 0, r.ecr));

  const hazard = (fit.persistence as { hazard?: HazardLike } | undefined)?.hazard;
  // The later weeks' rank: the study harness's override, else the fit's rule on a current rest-of-season page.
  const laterMap = input.laterRank ?? liveLaterRank(input, ecrById, notes);
  // Owner injury overrides: the owner's timeline beats the report and the fitted curves for the players listed.
  // One whose return week is already behind us (outThrough before last week) is stale and ignored.
  const overrides = new Map<string, InjuryOverrideInput>();
  const stale: string[] = [];
  for (const o of input.preferences?.injuryOverrides ?? []) {
    if (overrides.has(o.playerId)) continue;
    if (o.outThrough < week - 1) stale.push(`${o.name} (out through week ${o.outThrough})`);
    else overrides.set(o.playerId, o);
  }
  if (overrides.size) notes.push(`Injury overrides from leagues.json: ${[...overrides.values()].map((o) => `${o.name} out through week ${o.outThrough}, P(return) ${o.pReturn}`).join("; ")}.`);
  if (stale.length) notes.push(`Stale injury overrides ignored (return week already past; remove them from leagues.json): ${stale.join("; ")}.`);
  const forecasts: Record<string, PlayerForecast> = {};
  /**
   * The forecast for any week. This week uses the injury report and the market lines. A later week
   * carries this week's status through the injury-persistence curves (Q / D / O: P(play) by weeks
   * ahead, fitted on the startable tier; a player on IR gets the fitted return curve for the games he
   * has already missed in a row, counted from this season's box scores, and whether Yahoo shows him
   * designated for return), else assumes the player is healthy; takes that week's game from the schedule
   * (none = bye, or an unknown week = treated as a game), and uses the market only where lines exist.
   */
  const forecastFor = (p: { id: string; name: string; position: FantasyPosition; team?: string; status?: string }, w: number): PlayerForecast => {
    const thisWeek = ecrById.get(p.id);
    // A later week: a player unranked this week (bye, inactive) keeps his most recent earlier rank.
    const prior = !thisWeek && w > week ? priorById.get(p.id) : undefined;
    const ecr = thisWeek ?? prior;
    if (prior && !laterMap?.has(p.id)) priorUsed.add(p.id);
    // Today's team: the roster's (Yahoo's row label since audit BUG-006), else this week's FantasyPros row, and only then
    // the crosswalk's, which misses every move since its build.
    const team = p.team ?? thisWeek?.team ?? index.get(p.id)?.team;
    const game = team ? input.teamGames.get(`${season}|${w}|${team}`) : undefined;
    const onBye = !!team && !game && (w === week || scheduledWeeks.has(w));
    // The more severe of the injury report and Yahoo (audit BUG-161): a blank report row is no information, and Yahoo's
    // reserve tags (read as "O") always count.
    const reported = p.position === "DEF" ? "" : moreSevere(normalizeStatus(inj.get(p.id)?.status ?? ""), yahooStatus(p.status ?? ""));
    const status = w === week ? reported : "";
    const past: PlayerWeekFact[] = [
      ...(byPlayerThis.get(p.id) ?? []).filter((f) => f.week < week).reverse(),
      ...(byPlayerLast.get(p.id) ?? []).slice().reverse(),
    ];
    const usage = usageProjection(p.position, past, fit.priors[p.position], DEFAULT_USAGE);
    const healthy = p.position === "DEF" ? 1 : playProbability(fit.playRates, p.position, ecr?.ecr, "");
    let pPlay = onBye ? 0 : p.position === "DEF" ? 1 : playProbability(fit.playRates, p.position, ecr?.ecr, status);
    let pPlaySim: number | undefined;
    if (!onBye && w > week && p.position !== "DEF" && fit.persistence) {
      const yahooStatus = (p.status ?? "").trim();
      const onIr = IR_STATUS.test(yahooStatus);
      const missed = onIr && team
        ? consecutiveMissed(week - 1, (v) => input.teamGames.has(`${season}|${v}|${team}`), new Map((byPlayerThis.get(p.id) ?? []).map((f) => [f.week, f.played])))
        : 0;
      const ahead = playProbabilityAhead(fit.persistence, reported, w - week, { onIr, missed, designated: IR_DESIGNATED.test(yahooStatus) });
      // The curves are the startable tier's; a deeper-ranked player keeps his tier's healthy-scratch risk on top.
      if (ahead !== undefined) pPlay = ahead * (healthy / fit.playRates.start[""]);
      // No tag and not on reserve: the expectation keeps the flat healthy rate (v1.2); the simulation's P(play) takes
      // the healthy-player hazard when the fit carries one (A-i inside the simulation only, v1.4; as an expectation
      // it failed A-ii).
      else if (reported === "" && !onIr && hazard) {
        const h = hazardAhead(hazard, p.position, w - week);
        if (h !== undefined) pPlaySim = h * (healthy / fit.playRates.start[""]);
      }
    }
    // An owner override replaces all of the above for its player (this week included); the tier scale is applied
    // as for the fitted curves and the result never exceeds the healthy rate; a bye still zeroes the week.
    const override = p.position === "DEF" ? undefined : overrides.get(p.id);
    if (override && !onBye) {
      pPlay = Math.min(healthy, overridePlayAhead(override, w) * (healthy / fit.playRates.start[""]));
      pPlaySim = undefined;
    }
    const later = w > week ? laterMap?.get(p.id) : undefined;
    const fc = forecastPlayer(ruleset, fit, {
      position: p.position,
      rank: later ?? ecr?.ecr,
      usage: { stats: usage.stats, weight: usage.weight },
      impliedTotal: game?.impliedTotal,
      leagueImpliedTotal: w === week ? leagueImplied : leagueImpliedFor(w),
      pPlay,
    });
    let meanIfPlays = fc.meanIfPlays;
    if (!ecr && pageDepth.get(p.position)) {
      const cap = rankPoints(fit.curves[p.position], Math.floor(pageDepth.get(p.position)!) + 1) / 0.93;
      if (meanIfPlays > cap) meanIfPlays = cap;
    }
    const kickoff = w === week ? game?.kickoff : undefined;
    return {
      id: p.id, name: p.name, position: p.position, team, rank: ecr?.ecr, status, onBye, kickoff,
      locked: !!kickoff && kickoff.getTime() <= now.getTime(),
      pPlay, pPlaySim: pPlaySim ?? pPlay, meanIfPlays: onBye ? 0 : meanIfPlays, sdIfPlays: onBye ? 0 : fc.sdIfPlays, expected: onBye ? 0 : meanIfPlays * pPlay, baseMean: meanIfPlays,
      parts: fc.parts, ecrProjected: ecr?.projectedPoints, ...(prior ? { priorRank: { ecr: prior.ecr, scrapeDate: prior.scrapeDate } } : {}),
      ...(later !== undefined ? { laterRank: later } : {}),
      ...(override ? { override: { outThrough: override.outThrough, pReturn: override.pReturn } } : {}),
    };
  };
  const forecastOne: Forecaster["forecastOne"] = (p) => (forecasts[p.id] ??= forecastFor(p, week));
  return { forecasts, forecastOne, forecastFor, ecrById, priorById, priorUsed, laterRankActive: !!laterMap?.size, notes, season, week };
}

const LATER_SKILL = new Set<FantasyPosition>(["QB", "RB", "WR", "TE"]);

/** The end (last kickoff) of the latest week whose last game has kicked off by `now`, from the schedule. */
export function lastCompletedWeek(teamGames: ReadonlyMap<string, TeamGameView>, season: number, now: Date): { week: number; end: Date } | undefined {
  const lastKick = new Map<number, number>();
  for (const [key, g] of teamGames) {
    const [s, w] = key.split("|");
    if (Number(s) !== season) continue;
    // A game the schedule has not timed has not kicked off as far as anyone can tell: its week is not completed (audit R-27).
    lastKick.set(Number(w), Math.max(lastKick.get(Number(w)) ?? 0, g.kickoff?.getTime() ?? Number.POSITIVE_INFINITY));
  }
  let best: { week: number; end: Date } | undefined;
  for (const [w, t] of lastKick) if (t <= now.getTime() && (!best || w > best.week)) best = { week: w, end: new Date(t) };
  return best;
}

/**
 * The fit's later-week rank rule on this run's inputs (docs/MODEL.md → "The later-week rank"): R1o from the
 * rest-of-season page when it is current, else undefined (the later weeks keep this week's rank) with a note saying why.
 * A page is current when its scrape (taken as 16:00Z on its date, the loader's rule) comes after the last completed
 * week's last kickoff: the lagged page (from before last week's games) failed its test.
 */
function liveLaterRank(input: PlanInput, ecrById: Map<string, EcrRow>, notes: string[]): ReadonlyMap<string, number> | undefined {
  const rule = input.fit.laterRank?.rule;
  if (!rule) return undefined;
  const rows = input.rosEcr ?? [];
  if (!rows.length) {
    notes.push("Later weeks keep this week's rank: no FantasyPros rest-of-season page in this run's inputs.");
    return undefined;
  }
  const scrape = rows.reduce((m, r) => (r.scrapeDate > m ? r.scrapeDate : m), "");
  const done = lastCompletedWeek(input.teamGames, input.period.season, input.now);
  if (done && new Date(`${scrape}T16:00:00Z`).getTime() < done.end.getTime()) {
    notes.push(`Later weeks keep this week's rank: the newest FantasyPros rest-of-season page (scraped ${scrape}) predates week ${done.week}'s games, and the lagged page failed its test (docs/MODEL.md → "The later-week rank").`);
    return undefined;
  }
  const page = (m: Map<string, EcrRow>): RankPage => new Map([...m].filter(([, r]) => LATER_SKILL.has(r.position)).map(([id, r]) => [id, { position: r.position, ecr: r.ecr }]));
  const out = laterRanks(rule, { thisWeek: page(ecrById), earlier: [], ros: page(mapEcr(rows, input.index, input.rosters)) });
  notes.push(`Later weeks use FantasyPros' rest-of-season order on the weekly scale (scraped ${scrape}, ${out.size} players) behind their mean; this week, P(play) and the tiers keep this week's rank (docs/MODEL.md → "The later-week rank").`);
  return out;
}

export interface RestOfSeason {
  /** The weeks valued, first = the current week. */
  weeks: number[];
  /** Weight applied to each week's value (1 unless playoff weights were given). */
  weights: number[];
  /** Sum of the weights: the divisor for per-week numbers. */
  weeksEquivalent: number;
  /**
   * Per player: expected points in each of those weeks (0 on a bye), weighted, and the sum; beside them the
   * unweighted mean when he plays and P(play) per week (0 on a bye), and for a running back his lead (the
   * better-ranked RB of his NFL team on this week's page, whose status this week is "" or Q, with the lead's own
   * means and P(play)): the inputs of the availability-simulated valuation (`TradePlayer.sim`); availability = the sum
   * over the healthy expectation (1 when nothing is known), the market's injury discount.
   */
  players: Map<string, RestOfSeasonPlayer>;
  notes: string[];
}

export interface RestOfSeasonPlayer {
  name: string;
  position: FantasyPosition;
  weekly: number[];
  total: number;
  /** The weighted sum over the healthy expectation (1 when nothing is known): the market's injury discount. */
  availability: number;
  meanIfPlays: number[];
  pPlay: number[];
  /** P(play) per week for the availability simulation (v1.4: the hazard for the untagged in later weeks); absent = `pPlay`. */
  simPPlay?: number[];
  /** The lead back's inputs are the simulation's (`pPlay` here is his `pPlaySim`). */
  lead?: { id: string; meanIfPlays: number[]; pPlay: number[] };
}

export interface RestOfSeasonOptions {
  throughWeek?: number;
  extra?: Array<{ id: string; name: string; position: FantasyPosition; team?: string; status?: string }>;
  /** With playoff odds: value through the last playoff week, each playoff week weighted by my chance of playing it. */
  playoffs?: PlayoffOdds;
  /** Explicit week -> weight (overrides `playoffs`). */
  weights?: Record<number, number>;
}

/**
 * Rest-of-season values for every rostered player (and any extra ids given): the per-week forecast
 * through the last regular-season week by default, `throughWeek: 17` to include the playoffs, or with
 * `playoffs` the playoff weeks weighted by the odds of playing them (`playoffWeights`).
 */
export function restOfSeason(input: PlanInput, opts: RestOfSeasonOptions = {}): RestOfSeason {
  const fc = makeForecaster(input);
  const first = input.period.week!;
  const playoffStart = input.ruleset.playoffs?.weeks.length ? Math.min(...input.ruleset.playoffs.weeks) : 18;
  const weightsByWeek = opts.weights ?? (opts.playoffs ? playoffWeights(opts.playoffs) : undefined);
  // No week left to cover (week 18): an empty span, never "weeks 18-undefined".
  const last = opts.throughWeek ?? (opts.playoffs && !opts.weights ? (playoffHorizon(opts.playoffs) as number | undefined) ?? first - 1 : playoffStart - 1);
  const weeks: number[] = [];
  for (let w = first; w <= last; w++) weeks.push(w);
  const weights = weeks.map((w) => weightsByWeek?.[w] ?? 1);
  const weeksEquivalent = weights.reduce((a, b) => a + b, 0);
  const players: RestOfSeason["players"] = new Map();
  const rostered = new Map<string, ImportedPlayer>();
  for (const roster of input.rosters.values()) for (const p of roster) rostered.set(p.id, p);
  const leadOf = (p: { id: string; position: FantasyPosition; team?: string }): RestOfSeasonPlayer["lead"] => {
    if (p.position !== "RB") return undefined;
    const mine = fc.ecrById.get(p.id);
    const team = p.team ?? input.index.get(p.id)?.team;
    if (!mine || !team) return undefined;
    let best: { id: string; ecr: number } | undefined;
    let betterRanked = 0;
    for (const [id, r] of fc.ecrById) {
      if (id === p.id || r.position !== "RB" || r.ecr >= mine.ecr) continue;
      const t = r.team ?? rostered.get(id)?.team ?? input.index.get(id)?.team;
      if (t !== team) continue;
      betterRanked++;
      if (!best || r.ecr < best.ecr) best = { id, ecr: r.ecr };
    }
    // Only the team's second-ranked back is a handcuff (the share was fitted on #1/#2 pairs); a third back carries none.
    if (!best || betterRanked !== 1) return undefined;
    const onRoster = rostered.get(best.id);
    const lead = { id: best.id, name: onRoster?.name ?? input.index.get(best.id)?.name ?? best.id, position: "RB" as const, team, status: onRoster?.status };
    const thisWeek = fc.forecastFor(lead, first);
    if (thisWeek.status !== "" && thisWeek.status !== "Q") return undefined;
    const fcs = weeks.map((w) => fc.forecastFor(lead, w));
    return { id: best.id, meanIfPlays: fcs.map((f) => f.meanIfPlays), pPlay: fcs.map((f) => f.pPlaySim) };
  };
  const value = (p: { id: string; name: string; position: FantasyPosition; team?: string; status?: string }) => {
    if (players.has(p.id)) return;
    const fcs = weeks.map((w) => fc.forecastFor(p, w));
    const weekly = fcs.map((f, i) => f.expected * weights[i]!);
    const total = weekly.reduce((a, b) => a + b, 0);
    const healthy = fcs.reduce((h, f, i) => h + (f.onBye ? 0 : f.meanIfPlays * weights[i]!), 0);
    const lead = leadOf(p);
    players.set(p.id, { name: p.name, position: p.position, weekly, total, availability: healthy > 0 ? Math.max(0, Math.min(1, total / healthy)) : 1, meanIfPlays: fcs.map((f) => f.meanIfPlays), pPlay: fcs.map((f) => f.pPlay), simPPlay: fcs.map((f) => f.pPlaySim), ...(lead ? { lead } : {}) });
  };
  for (const roster of input.rosters.values()) for (const p of roster) value(p);
  for (const p of opts.extra ?? []) value(p);
  const notes = [...fc.notes, input.fit.persistence
    ? `Rest of season: per-week forecasts for weeks ${first}-${last} (this week's injury report and lines; later weeks carry a Q/D/O status through the fitted return curves, ${input.fit.persistence.ir ? "IR through the fitted return curve for games already missed and a designated-for-return tag" : `IR = 0 for ${IR_MINIMUM_WEEKS} weeks then ${input.fit.persistence.afterIr}`}; byes from the schedule, lines where posted).`
    : `Rest of season: per-week forecasts for weeks ${first}-${last} (this week's injury report and lines; later weeks healthy, byes from the schedule, lines where posted).`];
  if (fc.priorUsed.size) {
    const names = [...fc.priorUsed].map((id) => players.get(id)?.name ?? id);
    notes.push(`Unranked this week (bye or inactive), valued for later weeks from their most recent earlier rank: ${names.slice(0, 8).join(", ")}${names.length > 8 ? ` and ${names.length - 8} more` : ""}.`);
  } else if (!input.priorEcr?.length) {
    const missing = [...input.rosters.values()].flat().filter((p) => !fc.ecrById.has(p.id) && p.position !== "DEF").length;
    if (missing) notes.push(`${missing} rostered players have no rank this week and no earlier rank was given (priorEcr): their later weeks are capped at the page's depth.`);
  }
  if (weightsByWeek) {
    const weighted = weeks.filter((w, i) => weights[i] !== 1);
    if (weighted.length) notes.push(`Playoff weeks weighted by my chance of playing them: ${weighted.map((w) => `wk${w} ×${(weightsByWeek[w] ?? 1).toFixed(2)}`).join(", ")} (${weeksEquivalent.toFixed(1)} week-equivalents).`);
  }
  return { weeks, weights, weeksEquivalent, players, notes };
}

function finishPlan(input: PlanInput, _fc: Forecaster, ctx: { ruleset: Ruleset; fit: LiveFit; index: PlayerIndex; period: Period; now: Date } & Forecaster): Plan {
  const { ruleset, fit, index, period, now, forecasts, forecastOne, ecrById, notes, week } = ctx;
  const mine = input.rosters.get(input.myTeam) ?? [];
  if (!mine.length) throw new Error(`No roster for team ${input.myTeam}`);
  const previousLineup: SlotAssignment[] = mine.map((p) => ({ slot: p.slot, playerId: p.id }));
  const valued: ValuedPlayer[] = mine.map((p) => {
    const f = forecastOne(p);
    return { id: p.id, positions: p.positions, status: p.status, locked: f.locked, value: f.expected };
  });
  // A rostered player with a game and no row on this week's rank page is valued below everyone on the page, at the deep
  // tier's play rate (a model rule, docs/MODEL.md), which can bench a starter whose row was dropped or not matched. The
  // plan now names him, with his last rank when one is known (audit D-06); his value is not changed.
  const unranked = unrankedThisWeek(mine.map((p) => ({ id: p.id, slot: p.slot, f: forecastOne(p) })), new Set(ecrById.keys()), ctx.priorById);
  if (unranked) notes.push(unranked);
  const opt = optimizeLineup(ruleset, valued, { previous: previousLineup });
  // The optimizer says when it kept the lineup as it was, or allowed a bench overflow for a slot nobody can fill.
  if (opt.note) notes.push(opt.note);
  // The same starters in the slots Yahoo already has them in whenever that is legal: a pure flex permutation (two
  // receivers trading WR and W/T) is no change and asks for no Approve (audit BUG-067).
  let lineup = keepPreviousSlots(ruleset, valued, opt.lineup, previousLineup);
  // Kyle's own lineup for the week holds (Oct 27 2026): kept, with only the starters ruled out swapped.
  let held: HeldLineupPlan | undefined;
  if (input.heldLineup) {
    const kept = keepHeldLineup(ruleset, mine, input.heldLineup.lineup, (id) => forecasts[id] ?? forecastOne(mine.find((p) => p.id === id)!), { savedAt: input.heldLineup.savedAt, readAt: input.rosterImport?.fetchedAt });
    const startersExpected = (l: readonly SlotAssignment[]) => l.filter((a) => a.slot !== BENCH && a.slot !== INJURED_RESERVE).reduce((t, a) => t + (forecasts[a.playerId]?.expected ?? 0), 0);
    held = { actionId: input.heldLineup.actionId, at: input.heldLineup.at.toISOString(), swaps: kept.swaps, heldExpected: startersExpected(kept.lineup), bestExpected: startersExpected(opt.lineup) };
    lineup = kept.lineup;
  }
  const changes = lineup
    .filter((a) => previousLineup.find((b) => b.playerId === a.playerId)?.slot !== a.slot)
    .map((a) => ({ playerId: a.playerId, name: forecasts[a.playerId]!.name, from: previousLineup.find((b) => b.playerId === a.playerId)!.slot, to: a.slot }));

  const draws = input.draws ?? 10_000;
  const seed = seedFromString(`${input.leagueId}|${periodKey(period)}|${fit.version}`);
  const sim = (starters: SlotAssignment[], salt: string) =>
    lineupTotal(starters.map((a) => toSim(forecasts[a.playerId]!)), draws, seedFromString(`${seed}|${salt}`));
  const myStarters = lineup.filter((a) => a.slot !== BENCH && a.slot !== INJURED_RESERVE);
  const mySim = sim(myStarters, "me");
  let opponentTotal: Distribution | undefined;
  let winProb: number | undefined;
  let matchupInProgress: Plan["matchupInProgress"];
  if (input.opponentTeam !== undefined) {
    const theirs = input.rosters.get(input.opponentTeam) ?? [];
    if (theirs.length) {
      const theirValued: ValuedPlayer[] = theirs.map((p) => {
        const f = forecastOne(p);
        return { id: p.id, positions: p.positions, status: p.status, locked: f.locked, value: f.expected };
      });
      const theirOpt = optimizeLineup(ruleset, theirValued, { previous: theirs.map((p) => ({ slot: p.slot, playerId: p.id })) });
      const theirSim = sim(theirOpt.starters, "opp");
      opponentTotal = theirSim.total;
      winProb = winProbability(mySim.samples, theirSim.samples);
      // Points already scored are not in these numbers (no live scores in the inputs): say how many starters' games have
      // started, so the alert, the site and the matchup scan treat the win chance as the pre-game one (audit BUG-065).
      const lockedMine = myStarters.filter((a) => forecasts[a.playerId]?.locked).length;
      const lockedTheirs = theirOpt.starters.filter((a) => forecasts[a.playerId]?.locked).length;
      if (lockedMine + lockedTheirs > 0) {
        matchupInProgress = { mine: lockedMine, theirs: lockedTheirs };
        notes.push(`${lockedMine + lockedTheirs} starter${lockedMine + lockedTheirs === 1 ? "'s game has" : "s' games have"} started (${lockedMine} mine, ${lockedTheirs} theirs): the win probability is the pre-game one and does not count points already scored.`);
      }
    } else notes.push(`Opponent team ${input.opponentTeam} has no imported roster; no win probability.`);
  }

  // Free agents for streaming: ranked K/DEF not on any roster.
  const rostered = new Set([...input.rosters.values()].flat().map((p) => p.id));
  const streaming: StreamDecision[] = [];
  const kdefFreeAgents: FreeAgentRow[] = [];
  const hidden = new Set(input.preferences?.hiddenPickupPositions ?? []);
  const protectedIds = new Set(input.preferences?.protectedPlayerIds ?? []);
  if (hidden.size) notes.push(`No pickup suggestions at ${[...hidden].join(", ")} (owner preference).`);
  for (const pos of ["K", "DEF"] as const) {
    if (hidden.has(pos)) continue;
    const curId = myStarters.find((a) => a.slot === pos)?.playerId;
    const cur = curId ? toCandidate(forecasts[curId]!) : undefined;
    const fas: Candidate[] = [];
    for (const [id, r] of ecrById) {
      if (r.position !== pos || rostered.has(id)) continue;
      const rec = index.get(id);
      // This week's FantasyPros row knows a kicker's new team; the crosswalk may not (audit BUG-006).
      const f = forecastOne({ id, name: rec?.name ?? r.name, position: pos, team: r.team ?? rec?.team });
      fas.push(toCandidate(f));
    }
    streaming.push(streamingDecision(pos, cur, fas, input.streamingThreshold ?? 1.5));
    for (const c of [...fas].sort((a, b) => b.expected - a.expected).slice(0, FREE_AGENTS_PER_POSITION)) {
      kdefFreeAgents.push({ id: c.id, name: c.name, position: pos, team: forecasts[c.id]?.team, week: c.expected, ros: 0 });
    }
  }

  // Late scratches: starters who are Out/Doubtful (or on a bye) with the game not yet started.
  const scratches = lateScratchSwaps({
    starters: myStarters.map((a) => {
      const f = forecasts[a.playerId]!;
      const spec = ruleset.roster.starters.find((s) => s.slot === a.slot)!;
      // An owner override that keeps him out this week is as good as an Out tag.
      return { ...toCandidate(f), slot: a.slot, eligible: spec.eligible, status: f.status, onBye: f.onBye, ruledOut: !f.locked && (f.status === "O" || f.status === "D" || f.onBye || (!!f.override && f.pPlay === 0)) };
    }),
    bench: lineup.filter((a) => a.slot === BENCH).map((a) => ({ ...toCandidate(forecasts[a.playerId]!), positions: forecasts[a.playerId]!.position === "DEF" ? ["DEF"] : [forecasts[a.playerId]!.position] })),
    slotEligibility: (slot, positions) => !!ruleset.roster.starters.find((s) => s.slot === slot)?.eligible.some((e) => positions.includes(e)),
  });

  // Questionable starters whose game has not started (audit D-01): a Questionable tag keeps most of a projection, so the
  // lineup holds him, and teams name their inactives about 90 minutes before kickoff. Each is named with the bench
  // player who would take his slot, so the late check can say it and ask for one more read before the kickoff.
  const questionable = questionableStarters({
    doubtfulToo: !!held,
    starters: myStarters.map((a) => { const f = forecasts[a.playerId]!; return { id: f.id, name: f.name, slot: a.slot, expected: f.expected, status: f.status, locked: f.locked, kickoff: f.kickoff }; }),
    bench: lineup.filter((a) => a.slot === BENCH).map((a) => { const f = forecasts[a.playerId]!; return { id: f.id, name: f.name, expected: f.expected, locked: f.locked, positions: f.position === "DEF" ? ["DEF"] : [f.position] }; }),
    slotEligibility: (slot, positions) => !!ruleset.roster.starters.find((s) => s.slot === slot)?.eligible.some((e) => positions.includes(e)),
  });

  const intents: Plan["intents"] = [];
  if (held) {
    // Kyle's own row saves his lineup; the plan adds a row only to swap out a starter ruled out.
    const swapped = held.swaps.filter((w) => w.in);
    if (swapped.length) intents.push({ type: "set_lineup", payload: lineupPayload(lineup), summary: `Keep your lineup; ${swapped.map((w) => `${w.outName} is out: ${w.inName} to ${w.slot}`).join("; ")}` });
    const gain = held.bestExpected - held.heldExpected;
    // The Pacific day Kyle saved it, not UTC's (a day ahead after 5 PM PDT / 4 PM PST; audit BUG-196).
    notes.push(`Your lineup (set on the site ${localParts(new Date(held.at), "America/Los_Angeles").date}) holds for week ${week}${held.swaps.length ? `; ${held.swaps.map((w) => w.reason).join("; ")}` : ""}.${gain >= 0.5 ? ` The plan's own best would project +${gain.toFixed(1)}.` : ""}`);
  } else if (changes.length) {
    intents.push({ type: "set_lineup", payload: lineupPayload(lineup), summary: `Set lineup: ${changes.map((c) => `${c.name} ${c.from}→${c.to}`).join(", ")}` });
  }
  // A pickup for an empty K / DEF slot on a full roster needs a drop (Yahoo refuses the add alone): it is paired below,
  // once the values and the valuable players are known, with my weakest droppable bench player (audit BUG-194).
  const fullRoster = mine.length >= rosterCapacity(ruleset);
  const needsDrop: Array<{ s: StreamDecision & { best: Candidate }; slot: string }> = [];
  for (const s of streaming) {
    if (s.recommend && s.best && s.current && protectedIds.has(s.current.id)) {
      notes.push(`${s.position} stream skipped: ${s.current.name} is protected (owner preference).`);
      continue;
    }
    if (s.recommend && s.best) {
      // The stream is for this week's K / DEF slot: the move carries the slot the added player starts in (the dropped
      // starter's, else the position's own). Yahoo puts an added player on the bench, so without it the slot scores 0
      // unless Kyle moves him (audit BUG-030). The plan's lineup and its lineup move stay on today's roster, where the
      // added player is not yet: a lineup row naming him could not be saved before the add and the merge would refuse it after.
      const slot = myStarters.find((a) => a.playerId === s.current?.id)?.slot ?? s.position;
      if (!s.current && fullRoster) {
        needsDrop.push({ s: { ...s, best: s.best }, slot });
        continue;
      }
      intents.push({ type: s.current ? "add_drop" : "add", payload: { add: s.best.id, drop: s.current?.id ?? null, position: s.position, slot }, summary: `${s.position}: add ${s.best.name}${s.current ? `, drop ${s.current.name}` : ""}, start him at ${slot} (+${s.gain.toFixed(1)})`, expected: { gainThisWeek: s.gain } });
    }
  }

  let playoffs: PlayoffOdds | undefined;
  if (input.schedule && Object.keys(input.schedule).length) {
    playoffs = playoffOdds(input, { schedule: input.schedule, standings: input.standings, draws: Math.min(draws, 5000), ...(input.playoffAlive ? { alive: input.playoffAlive } : {}) });
    notes.push(...playoffs.notes.filter((n) => !notes.includes(n)));
  }

  // Phase 4: valuable players (their drop always needs Kyle's approval) and playoff stashes, on the
  // weighted rest-of-season values (playoff weeks × my chance of playing them).
  // The free agents on the rank page are valued in the same call as the rosters (one forecaster, one pass),
  // not one `restOfSeason` call each: the per-player numbers are identical, the plan is seconds faster.
  const freeAgentPool: Array<{ id: string; name: string; position: FantasyPosition; team?: string }> = [];
  for (const [id, r] of ecrById) {
    if (rostered.has(id) || r.position === "K" || r.position === "DEF") continue;
    const rec = index.get(id);
    freeAgentPool.push({ id, name: rec?.name ?? r.name, position: r.position, team: r.team ?? rec?.team }); // today's team first (audit BUG-006)
  }
  const ros = restOfSeason(input, { playoffs, extra: freeAgentPool });
  // A week that does not count for Kyle by the playoff odds (a first-round bye, eliminated, or no fantasy week left):
  // said once, so zero values and a lineup that changes nothing are not read as a fault. Nothing is withheld on it:
  // the bracket is the plan's reading (its own note says so).
  if (playoffs && ros.weeksEquivalent === 0) notes.push(`No fantasy week left counts for you by the playoff odds (eliminated, or the season is over): rest-of-season values, pickups and stashes read 0. Week ${week}'s lineup and K / DEF moves change nothing in the standings.`);
  else if (playoffs && ros.weights[0] === 0) notes.push(`Week ${week} does not count for you by the playoff odds (a first-round bye, or you are out this week): its lineup and K / DEF moves change nothing; later weeks are valued by your chance of playing them.`);
  const playoffWeekSet = new Set(playoffs?.playoffWeeks ?? []);
  // Every rest-of-season row read for a value, rostered or free agent, so the stash simulation finds its inputs here.
  const rosRows = new Map<string, RestOfSeasonPlayer>(ros.players);
  const rosPlayer = (p: { id: string; name: string; position: FantasyPosition; team?: string; status?: string }): RestOfSeasonPlayer | undefined => {
    let v = rosRows.get(p.id);
    if (!v) {
      v = restOfSeason(input, { playoffs, extra: [p] }).players.get(p.id);
      if (v) rosRows.set(p.id, v);
    }
    return v;
  };
  const rosValue = (p: { id: string; name: string; position: FantasyPosition; team?: string; status?: string }): { value: number; playoffValue: number } => {
    const v = rosPlayer(p);
    if (!v) return { value: 0, playoffValue: 0 };
    const playoffValue = v.weekly.reduce((a, x, i) => a + (playoffWeekSet.has(ros.weeks[i]!) ? x : 0), 0);
    return { value: v.total, playoffValue };
  };
  const starterIds = new Set(myStarters.map((a) => a.playerId));
  const recentRank = recentBestRank(input, index);
  const myValued: ValuedRosterPlayer[] = mine.map((p) => ({ id: p.id, name: p.name, position: p.position, ...rosValue(p), starter: starterIds.has(p.id), protected: protectedIds.has(p.id), ...(recentRank.get(p.id) ? { recentRank: recentRank.get(p.id) } : {}) }));
  const freeAgents: ValuedRosterPlayer[] = freeAgentPool.map((p) => ({ id: p.id, name: p.name, position: p.position, ...rosValue(p), starter: false, protected: false }));
  // The site's pickup picker: the best free agents per position, from the same values (offense) and this week (K / DEF).
  const freeAgentRows: FreeAgentRow[] = [...kdefFreeAgents];
  for (const pos of ["QB", "RB", "WR", "TE"] as const) {
    const best = freeAgents.filter((f) => f.position === pos).sort((a, b) => b.value - a.value).slice(0, FREE_AGENTS_PER_POSITION);
    // This week's own expectation, not the playoff-weighted one: on a bye or after elimination the weight is 0 and
    // every free agent read "0.0 this week" (audit, Dec 1 2026).
    for (const f of best) {
      const row = rosRows.get(f.id);
      freeAgentRows.push({ id: f.id, name: f.name, position: pos, team: freeAgentPool.find((p) => p.id === f.id)?.team, week: row ? (row.meanIfPlays[0] ?? 0) * (row.pPlay[0] ?? 0) : 0, ros: f.value });
    }
  }
  const replacement = new Map<FantasyPosition, { name: string; value: number }>();
  for (const fa of freeAgents) if ((replacement.get(fa.position)?.value ?? -1) < fa.value) replacement.set(fa.position, { name: fa.name, value: fa.value });
  const valuable = valuablePlayers(myValued, replacement, { margin: input.preferences?.valuableMargin });
  // While a later-week rank is on, a player valuable under this week's rank stays valuable too (Kyle, Oct 15: protected
  // under either rule for the rest of 2026; the new rank calls fewer bench players valuable).
  if (_fc.laterRankActive) {
    // The whole valuation on this week's rank, its playoff odds and weights included (the later-week rank moves those too).
    const asLive = { ...input, laterRank: new Map<string, number>() };
    const playoffs0 = playoffs ? playoffOdds(asLive, { schedule: input.schedule!, standings: input.standings, draws: Math.min(draws, 5000), ...(input.playoffAlive ? { alive: input.playoffAlive } : {}) }) : undefined;
    const ros0 = restOfSeason(asLive, { playoffs: playoffs0, extra: freeAgentPool });
    const playoffWeeks0 = new Set(playoffs0?.playoffWeeks ?? []);
    const liveValue = (p: { id: string; name: string; position: FantasyPosition; team?: string; status?: string }) => {
      const v = ros0.players.get(p.id) ?? restOfSeason(asLive, { playoffs: playoffs0, extra: [p] }).players.get(p.id);
      return { value: v?.total ?? 0, playoffValue: v ? v.weekly.reduce((a, x, i) => a + (playoffWeeks0.has(ros0.weeks[i]!) ? x : 0), 0) : 0 };
    };
    const mine0 = mine.map((p) => ({ id: p.id, name: p.name, position: p.position, ...liveValue(p), starter: starterIds.has(p.id), protected: protectedIds.has(p.id), ...(recentRank.get(p.id) ? { recentRank: recentRank.get(p.id) } : {}) }));
    const rep0 = new Map<FantasyPosition, { name: string; value: number }>();
    for (const p of freeAgentPool) {
      const v = liveValue(p).value;
      if ((rep0.get(p.position)?.value ?? -1) < v) rep0.set(p.position, { name: p.name, value: v });
    }
    for (const v of valuablePlayers(mine0, rep0, { margin: input.preferences?.valuableMargin })) {
      if (!valuable.some((x) => x.id === v.id)) valuable.push({ ...v, reason: `${v.reason} (on this week's rank; protected under either rule)` });
    }
  }
  const valuableIds = new Set(valuable.map((v) => v.id));
  // The drop for a K / DEF pickup on a full roster (audit BUG-194): the stash rule's weakest droppable bench player
  // (never a starter, a protected or valuable player, a K / DEF, or one whose game has started), each used once.
  const pickupDrops = new Set<string>();
  for (const { s, slot } of needsDrop) {
    const kept = new Set(mine.filter((p) => forecasts[p.id]?.locked || pickupDrops.has(p.id)).map((p) => p.id));
    const drop = droppableBench(myValued, valuableIds, { hiddenPositions: input.preferences?.hiddenPickupPositions, locked: kept })[0];
    if (!drop) {
      notes.push(`${s.position} pickup skipped: the roster is full and the plan may drop nobody (starters, protected and valuable players, K / DEF and players whose game has started are kept); add ${s.best.name} yourself with a drop.`);
      continue;
    }
    pickupDrops.add(drop.id);
    intents.push({ type: "add_drop", payload: { add: s.best.id, drop: drop.id, position: s.position, slot }, summary: `${s.position}: add ${s.best.name}, drop ${drop.name} (the roster is full: my weakest droppable bench player), start him at ${slot} (+${s.gain.toFixed(1)})`, expected: { gainThisWeek: s.gain } });
  }
  for (const i of intents) {
    const drop = (i.payload as { drop?: unknown }).drop;
    const hit = typeof drop === "string" ? valuable.find((v) => v.id === drop) : undefined;
    if (hit) i.approval = `drops a valuable player: ${hit.name}, ${hit.reason}`;
  }
  // Stashes (v1.3) read each player's marginal value to my roster under the availability simulation
  // (docs/MODEL.md → A-ii follow-up): the candidates are screened on the per-player sum first (the
  // best thirty worth at least half the margin over my weakest droppable), then simulated. The
  // valuable-player guardrail above stays on the per-player sum (Kyle's decision).
  // In a playoff week, a team with no chance of another game (eliminated, when the bracket is known) stashes nothing
  // (audit BUG-031); during the regular season the 25% gate alone decides, as before.
  const stillPlaying = !playoffs || playoffs.weeks.length > 0 || playoffs.mine.playing.some((x) => x > 0);
  // After round 1 with no bracket read (nothing supplies `playoffAlive` yet), my team may already be out: no stash is
  // bought for weeks it may not play, and the plan says so (audit BUG-087).
  const aliveUnknown = !!playoffs?.aliveUnknown;
  const stashes = playoffs && playoffs.mine.playoff >= 0.25 && stillPlaying && !aliveUnknown
    ? (() => {
        // A stash's drop and add are both refused once that player's game has started (audit BUG-068): locked players sit out.
        const lockedNow = new Set<string>(mine.filter((p) => forecasts[p.id]?.locked).map((p) => p.id));
        for (const p of freeAgentPool) if (ctx.forecastFor(p, week).locked) lockedNow.add(p.id);
        // Nor is a player a full-roster pickup above already drops (audit BUG-194).
        for (const id of pickupDrops) lockedNow.add(id);
        return playoffStashes(...simulatedForStashes(input, ros, rosRows, playoffWeekSet, myValued, freeAgents, valuableIds, mine, lockedNow), valuableIds, { margin: input.preferences?.stashMargin, hiddenPositions: input.preferences?.hiddenPickupPositions, locked: lockedNow });
      })()
    : [];
  for (const st of stashes) {
    if (intents.some((i) => (i.payload as { add?: unknown }).add === st.add.id)) continue;
    intents.push({ type: "add_drop", payload: { add: st.add.id, drop: st.drop.id, position: st.add.position }, summary: st.summary, expected: { gainRos: st.gain, perWeek: ros.weeksEquivalent > 0 ? st.gain / ros.weeksEquivalent : undefined } });
  }
  if (playoffs && playoffs.mine.playoff < 0.25) notes.push(`No playoff stashes: playoff odds ${(100 * playoffs.mine.playoff).toFixed(0)}% (stashes are suggested from 25%).`);
  else if (playoffs && !stillPlaying) notes.push("No playoff stashes: no playoff game left for my team.");
  else if (aliveUnknown) notes.push(`No playoff stashes: week ${week} is after round 1 of the playoffs and the roster read does not say who is still alive, so nothing is picked up for playoff weeks my team may not play. Rest-of-season values, trade grades and offers assume my team is still alive.`);
  notes.push(...ros.notes.filter((n) => !notes.includes(n)));

  let tradeOffers: GradedIncomingOffer[] | undefined;
  if (input.tradeOffers?.length) {
    const graded = gradeIncomingOffers(input, { playoffs });
    tradeOffers = graded.offers;
    intents.push(...graded.intents);
    notes.push(...graded.notes.filter((n) => !notes.includes(n)));
  }

  // Item E: every source's number for every rostered player, as of this run (graded on Tuesday).
  const sourceLog = buildSourceLog(input, ctx);
  // --- item D: breakout alerts (notes only; never an intent) ---
  const breakouts = planBreakouts(input, ctx, (p) => rosValue(p).value);
  if (breakouts?.length) notes.push(describeBreakouts(breakouts, { week }));
  // --- end item D ---

  return {
    leagueId: input.leagueId, period, periodKey: periodKey(period), modelVersion: fit.version, seed,
    generatedAt: now.toISOString(), forecasts, lineup, previousLineup, changes,
    myTotal: mySim.total, opponentTotal, winProbability: winProb, ...(matchupInProgress ? { matchupInProgress } : {}), streaming, scratches, ...(questionable.length ? { questionable } : {}), intents, notes, playoffs, tradeOffers, valuable, stashes, sourceLog, breakouts,
    ...(held ? { held } : {}), freeAgents: freeAgentRows, ruleset,
    rosterValues: myValued.map((p) => ({ id: p.id, name: p.name, position: p.position, value: p.value, starter: p.starter, protected: p.protected })), rosWeeksEquivalent: ros.weeksEquivalent,
    hiddenPickupPositions: [...(input.preferences?.hiddenPickupPositions ?? [])],
  };
}

/**
 * Kyle's lineup kept on today's roster (Oct 27 2026: it holds for the week): a player added since sits on the bench, a
 * starter who left the roster or is ruled out (out, inactive, IR, a bye: P(play) 0, game not started) is swapped for
 * the best unlocked bench player eligible at his slot (`lateScratchSwaps`). Nothing else moves.
 */
export function keepHeldLineup(
  ruleset: Ruleset,
  mine: readonly ImportedPlayer[],
  held: readonly SlotAssignment[],
  forecastOf: (id: string) => PlayerForecast,
  opts: { savedAt?: Date; readAt?: Date; yahooFirst?: boolean } = {},
): { lineup: SlotAssignment[]; swaps: HeldLineupPlan["swaps"] } {
  const kept = keepHeldLineupOnce(ruleset, mine, held, forecastOf, opts);
  // A held lineup that a locked player makes impossible to keep legally (his slot cannot be refilled) falls back to
  // Yahoo's own lineup, which is always legal, with only the starters ruled out swapped.
  if (opts.yahooFirst || !hasErrors(validateLineup(ruleset, mine.map((p) => ({ id: p.id, positions: p.positions, status: p.status })), kept.lineup))) return kept;
  return keepHeldLineupOnce(ruleset, mine, held, forecastOf, { ...opts, yahooFirst: true });
}

function keepHeldLineupOnce(
  ruleset: Ruleset,
  mine: readonly ImportedPlayer[],
  held: readonly SlotAssignment[],
  forecastOf: (id: string) => PlayerForecast,
  opts: { savedAt?: Date; readAt?: Date; yahooFirst?: boolean },
): { lineup: SlotAssignment[]; swaps: HeldLineupPlan["swaps"] } {
  const onRoster = new Set(mine.map((p) => p.id));
  const slotOf = new Map(held.filter((a) => onRoster.has(a.playerId)).map((a) => [a.playerId, a.slot]));
  // Built on Yahoo's lineup as the roster read shows it (audit BUG-029): a player whose game has started stays where
  // Yahoo has him, and when the read is newer than the save of Kyle's site lineup (`savedAt`: confirmed or done by
  // hand), a slot Yahoo shows differently is Kyle's own later edit and stays too. While his lineup still waits to be
  // saved (no `savedAt`), Yahoo shows the old one, so his slots hold (audit BUG-086). Everyone else takes his slot in
  // Kyle's lineup; a player Yahoo has on IR keeps IR; the rest sit.
  const laterEdits = opts.yahooFirst || (!!opts.savedAt && !!opts.readAt && opts.readAt.getTime() > opts.savedAt.getTime());
  const yahooSlot = (p: ImportedPlayer) => normalizeRosterSlot(p.slot);
  const frozen = new Set(mine.filter((p) => forecastOf(p.id).locked).map((p) => p.id));
  const lineup: SlotAssignment[] = mine.map((p) => {
    if (frozen.has(p.id)) return { playerId: p.id, slot: yahooSlot(p) };
    const kept = slotOf.get(p.id);
    if (laterEdits && kept !== undefined && kept !== yahooSlot(p)) return { playerId: p.id, slot: yahooSlot(p) };
    return { playerId: p.id, slot: kept ?? (yahooSlot(p) === INJURED_RESERVE ? INJURED_RESERVE : BENCH) };
  });
  // A starter slot holds its count: players left where Yahoo has them come first, Kyle's held picks after, lowest
  // projection to the bench first.
  for (const spec of ruleset.roster.starters) {
    const inSlot = lineup.filter((a) => a.slot === spec.slot);
    if (inSlot.length <= spec.count) continue;
    const movable = inSlot.filter((a) => !frozen.has(a.playerId)).sort((x, y) => forecastOf(x.playerId).expected - forecastOf(y.playerId).expected);
    for (const a of movable.slice(0, inSlot.length - spec.count)) a.slot = BENCH;
  }
  // A held starter no longer on the roster leaves his slot to fill, when the slot still has room.
  const room = new Map(ruleset.roster.starters.map((x) => [x.slot, x.count - lineup.filter((a) => a.slot === x.slot).length]));
  const gone = held.filter((a) => {
    if (onRoster.has(a.playerId) || a.slot === BENCH || a.slot === INJURED_RESERVE || (room.get(a.slot) ?? 0) <= 0) return false;
    room.set(a.slot, room.get(a.slot)! - 1);
    return true;
  });
  const eligibleAt = (slot: string) => ruleset.roster.starters.find((x) => x.slot === slot)?.eligible ?? [];
  const starters = [
    ...lineup.filter((a) => a.slot !== BENCH && a.slot !== INJURED_RESERVE).map((a) => {
      const f = forecastOf(a.playerId);
      return { ...toCandidate(f), slot: a.slot, eligible: eligibleAt(a.slot), ruledOut: !f.locked && (f.pPlay === 0 || f.onBye || f.status === "O") };
    }),
    ...gone.map((a) => ({ id: a.playerId, name: a.playerId, expected: 0, locked: false, slot: a.slot, eligible: eligibleAt(a.slot), ruledOut: true })),
  ];
  const bench = lineup.filter((a) => a.slot === BENCH).map((a) => {
    const f = forecastOf(a.playerId);
    return { ...toCandidate(f), positions: mine.find((p) => p.id === a.playerId)!.positions, ruledOut: f.pPlay === 0 || f.onBye || f.status === "O" };
  }).filter((b) => !b.ruledOut);
  const swaps: HeldLineupPlan["swaps"] = [];
  for (const w of lateScratchSwaps({ starters, bench, slotEligibility: (slot, positions) => eligibleAt(slot).some((e) => positions.includes(e)) })) {
    const left = !onRoster.has(w.out.id);
    const reason = left ? (w.replacement ? `${w.slot}: your starter is no longer on the roster; ${w.replacement.name} starts` : `${w.slot}: your starter is no longer on the roster and no bench player can fill it`) : w.reason;
    if (w.replacement) {
      const out = lineup.find((a) => a.playerId === w.out.id);
      if (out) out.slot = BENCH;
      lineup.find((a) => a.playerId === w.replacement!.id)!.slot = w.slot;
    }
    swaps.push({ slot: w.slot, out: w.out.id, outName: left ? "a dropped starter" : w.out.name, ...(w.replacement ? { in: w.replacement.id, inName: w.replacement.name } : {}), reason });
  }
  // A held starter whose game started while Yahoo had him elsewhere cannot take his slot: the best unlocked bench player
  // eligible there fills it, so the slot Kyle filled is not left empty.
  for (const a of held) {
    const heldSlot = a.slot;
    if (!frozen.has(a.playerId) || heldSlot === BENCH || heldSlot === INJURED_RESERVE) continue;
    const now = lineup.find((x) => x.playerId === a.playerId);
    if (!now || now.slot === heldSlot) continue;
    const spec = ruleset.roster.starters.find((x) => x.slot === heldSlot);
    if (!spec || lineup.filter((x) => x.slot === heldSlot).length >= spec.count) continue;
    const rep = lineup
      .filter((x) => x.slot === BENCH && !frozen.has(x.playerId))
      .map((x) => ({ x, f: forecastOf(x.playerId), p: mine.find((m) => m.id === x.playerId)! }))
      .filter(({ f, p }) => !(f.pPlay === 0 || f.onBye || f.status === "O") && spec.eligible.some((e) => p.positions.includes(e)))
      .sort((u, v) => v.f.expected - u.f.expected)[0];
    const outName = forecastOf(a.playerId).name;
    if (!rep) {
      swaps.push({ slot: heldSlot, out: a.playerId, outName, reason: `${heldSlot}: ${outName}'s game started with him at ${now.slot} on Yahoo and no unlocked bench player can fill ${heldSlot}` });
      continue;
    }
    rep.x.slot = heldSlot;
    swaps.push({ slot: heldSlot, out: a.playerId, outName, in: rep.x.playerId, inName: rep.f.name, reason: `${heldSlot}: ${outName}'s game started with him at ${now.slot} on Yahoo; ${rep.f.name} starts` });
  }
  return { lineup, swaps };
}

/**
 * A `set_lineup` payload in a fixed order (by player id), so the same lineup is the same move whatever order the roster
 * read listed the players in (audit BUG-067: Yahoo re-ordering its rows gave the same lineup a new idempotency key).
 * Anything that builds a lineup row meant to match a plan's (the site's own lineup) must use the same order.
 */
export function lineupPayload(lineup: readonly SlotAssignment[]): { lineup: SlotAssignment[] } {
  return { lineup: [...lineup].sort((a, b) => (a.playerId < b.playerId ? -1 : a.playerId > b.playerId ? 1 : 0)).map((a) => ({ slot: a.slot, playerId: a.playerId })) };
}

/**
 * The optimizer's lineup with its starters kept in the slots they already hold whenever the same starters can fill the
 * same slots that way (audit BUG-067): `optimizeLineup` places every unlocked starter afresh, so two equal receivers
 * could trade WR and W/T, a change worth nothing that still asked for an Approve. Only unlocked starters move among the
 * starter slots they fill, so who starts and the total stay the optimizer's; the most previous slots kept wins. The
 * lineup comes back unchanged when no more can be kept, or when the result would not pass `validateLineup`.
 */
export function keepPreviousSlots(ruleset: Ruleset, roster: ReadonlyArray<{ id: string; positions: readonly string[]; status?: string; locked?: boolean }>, lineup: readonly SlotAssignment[], previous: readonly SlotAssignment[]): SlotAssignment[] {
  const isStarter = (slot: string) => slot !== BENCH && slot !== INJURED_RESERVE;
  const prev = new Map(previous.map((a) => [a.playerId, a.slot]));
  const byId = new Map(roster.map((p) => [p.id, p]));
  const movers = lineup.filter((a) => isStarter(a.slot) && !byId.get(a.playerId)?.locked);
  if (movers.length < 2) return [...lineup];
  const left = new Map<string, number>();
  for (const a of movers) left.set(a.slot, (left.get(a.slot) ?? 0) + 1);
  const eligible = (id: string, slot: string) => !!ruleset.roster.starters.find((x) => x.slot === slot)?.eligible.some((e) => byId.get(id)?.positions.includes(e));
  // Each mover's slots: his previous one first, then the optimizer's, then the others in the ruleset's order.
  const options = movers.map((a) => [...new Set([prev.get(a.playerId), a.slot, ...ruleset.roster.starters.map((x) => x.slot)])]
    .filter((slot): slot is string => !!slot && left.has(slot) && (slot === a.slot || eligible(a.playerId, slot))));
  const keeps = (i: number, slot: string) => prev.get(movers[i]!.playerId) === slot;
  const already = movers.filter((a, i) => keeps(i, a.slot)).length;
  // Upper bound for pruning: how many of the movers from i on could keep their previous slot at all.
  const bound: number[] = new Array(movers.length + 1).fill(0);
  for (let i = movers.length - 1; i >= 0; i--) bound[i] = bound[i + 1]! + (options[i]!.some((slot) => keeps(i, slot)) ? 1 : 0);
  let best = { kept: already, slots: undefined as string[] | undefined };
  const cur: string[] = [];
  const dfs = (i: number, kept: number) => {
    if (kept + bound[i]! <= best.kept) return;
    if (i === movers.length) {
      best = { kept, slots: [...cur] };
      return;
    }
    for (const slot of options[i]!) {
      const n = left.get(slot)!;
      if (!n) continue;
      left.set(slot, n - 1);
      cur.push(slot);
      dfs(i + 1, kept + (keeps(i, slot) ? 1 : 0));
      cur.pop();
      left.set(slot, n);
    }
  };
  dfs(0, 0);
  if (!best.slots) return [...lineup];
  const to = new Map(movers.map((a, i) => [a.playerId, best.slots![i]!]));
  const out = lineup.map((a) => (to.has(a.playerId) ? { slot: to.get(a.playerId)!, playerId: a.playerId } : { slot: a.slot, playerId: a.playerId }));
  return hasErrors(validateLineup(ruleset, roster, out, { previous })) ? [...lineup] : out;
}

function normalizeRosterSlot(slot: string): string {
  const u = slot.toUpperCase();
  return u === "IR" || u === "IR+" || u === "IL" ? INJURED_RESERVE : u;
}

function toSim(f: PlayerForecast): SimPlayer {
  return { id: f.id, meanIfPlays: f.meanIfPlays, sdIfPlays: f.sdIfPlays, pPlay: f.pPlay };
}
function toCandidate(f: PlayerForecast): Candidate {
  // `ifHealthy` (the K / DEF stream's comparison, `streamingDecision`): only for a player on this week's rank page with
  // no injury tag, no bye and no owner override, whose play rate is the rank tier's and nothing else.
  const untagged = !f.status && !f.onBye && !f.override && f.rank !== undefined && f.pPlay > 0;
  return { id: f.id, name: f.name, expected: f.expected, locked: f.locked, ...(untagged ? { ifHealthy: f.meanIfPlays } : {}) };
}
function normalizeStatus(s: string): GameStatus {
  const u = s.toUpperCase();
  if (u === "Q" || u === "QUESTIONABLE") return "Q";
  if (u === "D" || u === "DOUBTFUL") return "D";
  // Every reserve or not-practicing list is out this week, the PUP / NFI active lists included (audit BUG-064: PUP-P and
  // NFI-A read as healthy before).
  if (["O", "OUT", "IR", "IR-R", "PUP", "PUP-R", "PUP-P", "NFI", "NFI-R", "NFI-A", "SUSP", "CEL", "NA"].includes(u)) return "O";
  return "";
}
/** Words that mean "no tag": blank, and Yahoo's Probable. */
const HEALTHY_WORDS = ["", "P", "PROBABLE"];
/** Whether a status word is one the planner knows (audit D-22). */
export function knownStatusWord(s: string): boolean {
  const u = s.trim().toUpperCase();
  return HEALTHY_WORDS.includes(u) || normalizeStatus(u) !== "";
}
/** Yahoo's tag as a game status: a word outside the list is Questionable, not healthy (audit D-22). */
export function yahooStatus(s: string): GameStatus {
  return knownStatusWord(s) ? normalizeStatus(s.trim()) : "Q";
}
const SEVERITY: Record<GameStatus, number> = { "": 0, Q: 1, D: 2, O: 3 };
/** The more severe of two game statuses: O > D > Q > "" (healthy or no information). */
function moreSevere(a: GameStatus, b: GameStatus): GameStatus {
  return SEVERITY[b] > SEVERITY[a] ? b : a;
}
function groupByPlayer(facts: PlayerWeekFact[]): Map<string, PlayerWeekFact[]> {
  const m = new Map<string, PlayerWeekFact[]>();
  for (const f of facts) {
    if (!m.has(f.id)) m.set(f.id, []);
    m.get(f.id)!.push(f);
  }
  for (const l of m.values()) l.sort((a, b) => a.week - b.week);
  return m;
}

/** ECR rows -> canonical ids: FantasyPros id via the crosswalk, else exact name + position (rosters first, then the index). */
/** Days back a weekly page still says something about a player's standing (the valuable-player rule). */
export const RECENT_RANK_DAYS = 31;

/**
 * Each player's best (lowest) rank on the earlier weekly consensus pages of the last `RECENT_RANK_DAYS`
 * days, with the date it was seen. This week's page is left out on purpose: this week's standing is
 * what the rest-of-season value (and so the margin rule) already reads; the earlier pages are the
 * shield for a player whose bye or injury this week hides what he is.
 */
export function recentBestRank(input: PlanInput, index: PlayerIndex): Map<string, { ecr: number; scrapeDate: string }> {
  const since = new Date(input.now.getTime() - RECENT_RANK_DAYS * 86_400_000).toISOString().slice(0, 10);
  const recent = (input.priorEcr ?? []).filter((r) => r.scrapeDate >= since);
  // Best rank first: mapEcr keeps the first row it resolves per player.
  const best = mapEcr(recent.sort((a, b) => a.ecr - b.ecr), index, input.rosters);
  const out = new Map<string, { ecr: number; scrapeDate: string }>();
  for (const [id, r] of best) out.set(id, { ecr: r.ecr, scrapeDate: r.scrapeDate });
  return out;
}

export function mapEcr(rows: EcrRow[], index: PlayerIndex, rosters: Map<number, ImportedPlayer[]>): Map<string, EcrRow> {
  const byName = new Map<string, string>();
  for (const list of rosters.values()) for (const p of list) byName.set(`${normalizeName(p.name)}|${p.position}`, p.id);
  const out = new Map<string, EcrRow>();
  for (const r of rows) {
    let id: string | undefined;
    if (r.position === "DEF") id = r.team ? `DEF:${r.team}` : undefined;
    else {
      id = index.byId("fantasypros", r.fantasyprosId)?.id ?? byName.get(`${normalizeName(r.name)}|${r.position}`) ?? index.byExactName(r.name, r.position, r.team as never)?.id;
    }
    if (id && !out.has(id)) out.set(id, r);
  }
  return out;
}

/** Plain-text summary for an alert. */
export function describePlan(plan: Plan): string {
  const lines: string[] = [];
  const f = plan.forecasts;
  lines.push(`Week ${plan.period.week} plan · ${plan.modelVersion}`);
  const preGame = plan.matchupInProgress ? " (pre-game: games under way, points so far not counted)" : "";
  lines.push(`Projected ${plan.myTotal.mean.toFixed(1)} (${plan.myTotal.p10.toFixed(0)}–${plan.myTotal.p90.toFixed(0)})${plan.opponentTotal ? ` vs ${plan.opponentTotal.mean.toFixed(1)} · win ${(100 * (plan.winProbability ?? 0)).toFixed(0)}%${preGame}` : ""}`);
  const order = ["QB", "RB", "WR", "TE", "W/T", "W/R", "K", "DEF", "BN", "IR"];
  const sorted = [...plan.lineup].sort((a, b) => order.indexOf(a.slot) - order.indexOf(b.slot));
  for (const a of sorted) {
    const p = f[a.playerId]!;
    const tag = `${p.onBye ? " BYE" : p.status ? ` ${p.status}` : ""}${p.override ? ` (override: out through wk${p.override.outThrough})` : ""}`;
    lines.push(`  ${a.slot.padEnd(4)} ${p.name.padEnd(22)} ${p.expected.toFixed(1).padStart(5)}${p.rank ? `  #${p.rank.toFixed(0)}` : ""}${tag}${p.locked ? " (locked)" : ""}`);
  }
  if (plan.changes.length) lines.push(`Changes: ${plan.changes.map((c) => `${c.name} ${c.from}→${c.to}`).join("; ")}`);
  else lines.push("No lineup changes.");
  for (const s of plan.streaming) lines.push(`${s.position} stream: ${s.reason}${s.recommend ? "  → RECOMMEND" : ""}`);
  if (plan.playoffs) lines.push(describePlayoffs(plan.playoffs).split("\n")[0]!);
  for (const s of plan.scratches) lines.push(`Scratch: ${s.reason}`);
  for (const l of describeQuestionable(plan.questionable ?? [])) lines.push(l.includes(" is Doubtful ") ? `Doubtful: ${l}` : `Questionable: ${l}`);
  if (plan.tradeOffers?.length) lines.push(...describeIncoming(plan.tradeOffers).split("\n"));
  for (const st of plan.stashes ?? []) lines.push(`Playoff stash: ${st.summary}`);
  for (const i of plan.intents) if (i.approval) lines.push(`Needs your approval: ${i.summary} (${i.approval})`);
  if (plan.valuable?.length) lines.push(`Valuable (a drop always needs your approval): ${plan.valuable.map((v) => v.name).join(", ")}`);
  for (const n of plan.notes) lines.push(`Note: ${n}`);
  return lines.join("\n");
}
/**
 * My roster and the screened free agents revalued by their simulated marginal value (total and in the
 * playoff weeks), in the shape `playoffStashes` reads. Players the simulation cannot value (no
 * rest-of-season row) keep their per-player sum.
 */
function simulatedForStashes(input: PlanInput, ros: RestOfSeason, rosRows: ReadonlyMap<string, RestOfSeasonPlayer>, playoffWeekSet: ReadonlySet<number>, myValued: readonly ValuedRosterPlayer[], freeAgents: readonly ValuedRosterPlayer[], valuableIds: ReadonlySet<string>, mine: readonly ImportedPlayer[], locked: ReadonlySet<string> = new Set()): [ValuedRosterPlayer[], ValuedRosterPlayer[]] {
  const v = tradeValuation(input, ros.weeks[0] ?? input.period.week ?? 0);
  if (v.kind !== "simulated" || v.draws <= 0) return [[...myValued], [...freeAgents]];
  const hidden = new Set(input.preferences?.hiddenPickupPositions ?? []);
  const margin = input.preferences?.stashMargin ?? 8;
  const droppable = myValued.filter((p) => !p.starter && !p.protected && !valuableIds.has(p.id) && !hidden.has(p.position) && p.position !== "K" && p.position !== "DEF" && !locked.has(p.id));
  const floor = droppable.length ? Math.min(...droppable.map((p) => p.value)) + margin / 2 : Number.POSITIVE_INFINITY;
  const screened = freeAgents.filter((fa) => !hidden.has(fa.position) && fa.position !== "K" && fa.position !== "DEF" && !locked.has(fa.id) && fa.value >= floor).sort((a, b) => b.value - a.value).slice(0, 30);
  const byId = new Map(mine.map((p) => [p.id, p]));
  const simOf = (p: { id: string }) => {
    const r = rosRows.get(p.id);
    return r ? simInputs(r) : undefined;
  };
  const rostered = myValued.flatMap((p) => { const sim = simOf(p); const ip = byId.get(p.id); return sim && ip ? [{ id: p.id, positions: ip.positions, status: ip.status, sim }] : []; });
  const candidates = screened.flatMap((p) => { const sim = simOf(p); return sim ? [{ id: p.id, positions: [p.position], sim }] : []; });
  const marginals = simulatedMarginals(input.ruleset, ros.weeks, ros.weights, rostered, candidates, v);
  const revalue = (p: ValuedRosterPlayer): ValuedRosterPlayer => {
    const m = marginals.get(p.id);
    if (!m) return p;
    return { ...p, value: m.total, playoffValue: m.perWeek.reduce((a, x, i) => a + (playoffWeekSet.has(ros.weeks[i]!) ? x : 0), 0) };
  };
  return [myValued.map(revalue), screened.map(revalue)];
}

export * from "./record";
export * from "./grade";
export * from "./trades";
export * from "./playoffs";
export * from "./waivers";
export * from "./later-rank";
export * from "./valuable";
export * from "./counterfactual";
export * from "./week-review";
export * from "./sources";
export * from "./public-projections";
export * from "./breakouts";
export * from "./breakout-grade";
export * from "./market";
export * from "./nba";
export * from "./scans";
