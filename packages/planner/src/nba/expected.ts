/**
 * Expected points for one player on one day.
 *
 * With a `fit` (`fixtures/models/nba-v1.json`, docs/NBA-MODEL.md): the minutes × rate projection with its context
 * factors for E[points | plays], and for P(plays) the injury factor when ESPN lists him, else the appearance rate
 * from his team's recent games. Without a fit: the availability baseline (v0) below.
 *
 * v0 — the availability baseline, not a forecast model:
 * expected = (has a game today) × (availability factor from ESPN's injury list) × (recent per-game points)
 * where recent per-game points = the mean of his last `window` games scored under the ruleset (last season
 * included at the start of a season). While the ruleset's scoring weights are still 0 placeholders, every
 * score is 0, so the baseline falls back to minutes per game (flagged in the note): it then starts the players
 * with games and the most minutes, which is what a daily lineup mostly is. A real minutes × rates model with a
 * backtest replaces this (CLAUDE.md: no forecast layer ships without its deep dive).
 */
import type { StatLine } from "@fa/core";
import type { NbaInjuryRow, NbaPlayerGame } from "@fa/ingest";
import { type NbaContext, type NbaFit, type NbaProjection, projectNba, regularSeasonOnly, returnRun, tonightPlayRate } from "@fa/models";
import type { Ruleset } from "@fa/rules";
import { scoreStatLine } from "@fa/scoring";

/** Kyle's call later; v0 uses these documented factors. OFS/OUT are certain; GTD is a coin flip until a model says otherwise. */
export const AVAILABILITY_FACTOR: Record<string, number> = { OUT: 0, OFS: 0, GTD: 0.5, unknown: 0.75 };

/**
 * P(plays) in his next game for a player on ESPN's injury list, from `AVAILABILITY_FACTOR` (a status the table does not
 * hold: 0.5). The one table for today's expectation and the rest of season's next game (audit BUG-062: the rest of
 * season read "unknown" as healthy and GTD as half the healthy rate).
 */
export function availabilityFactor(status: string): number {
  return AVAILABILITY_FACTOR[status] ?? 0.5;
}

export interface ExpectationInput {
  ruleset: Ruleset;
  /** The player's position for scoring (any eligible token; the Hawks score every position alike). */
  position: string;
  /** His games, newest last; any season. */
  history: readonly NbaPlayerGame[];
  /** Today's tip-off, or undefined when his team does not play. */
  tipoff?: Date;
  /** His row on the latest ESPN injury snapshot, if any. */
  injury?: NbaInjuryRow;
  /** FODS's own flag. */
  onIl?: boolean;
  /** His best rank on ESPN's latest depth chart (1 = starter), used only when he has no games yet. */
  depthRank?: number;
  window?: number;
  /** The fitted projection; absent = the v0 baseline. */
  fit?: NbaFit;
  /** The day's context for his team (`nbaDayContexts`); only read with a fit that carries context factors. */
  context?: NbaContext;
  /** Played / not in his team's recent games, newest last (`nbaAppearances`); P(plays) for an untagged player with a fit. */
  appearances?: readonly boolean[];
  /** The season being projected (`nbaSeasonOfDay` of the day): a fit with `seasonRoll` rolls his state to it (audit BUG-119). */
  season?: number;
}

/** Minutes a player with no game history is given by depth rank (v0 prior; rookies and new signings). */
export const DEPTH_RANK_MINUTES: Record<number, number> = { 1: 28, 2: 16, 3: 6 };

export interface Expectation {
  expected: number;
  perGame: number;
  availability: number;
  games: number;
  note: string;
  /** True when the ruleset scored every game 0 and minutes stood in for points. */
  minutesFallback: boolean;
  /** The fitted projection's parts when a fit was used. */
  projection?: NbaProjection;
}

function scoringIsPlaceholder(rs: Ruleset): boolean {
  return rs.scoring.kind === "points" && rs.scoring.rules.every((r) => r.points === 0) && !rs.scoring.brackets.length && !rs.scoring.bonuses.length;
}

export function dailyExpectation(input: ExpectationInput): Expectation {
  if (input.fit) return fittedExpectation(input, input.fit);
  const window = input.window ?? 15;
  const played = input.history.filter((g) => !g.dnp && (g.stats.min ?? 0) > 0).slice(-window);
  const placeholder = scoringIsPlaceholder(input.ruleset);
  let perGame = played.length
    ? played.reduce((s, g) => s + (placeholder ? g.stats.min ?? 0 : scoreStatLine(input.ruleset, input.position, g.stats as StatLine).total), 0) / played.length
    : 0;
  let prior = "";
  if (!played.length && input.depthRank !== undefined) {
    // No games on record: the depth-chart prior, in minutes; without fitted weights that is the unit anyway, and with
    // them a league-average points-per-minute of 1 keeps the prior in the same order of magnitude.
    perGame = DEPTH_RANK_MINUTES[input.depthRank] ?? 2;
    prior = `; no games on record, depth rank ${input.depthRank} prior`;
  }
  if (!input.tipoff) return { expected: 0, perGame, availability: 0, games: played.length, note: "no game today", minutesFallback: placeholder };
  if (input.onIl) return { expected: 0, perGame, availability: 0, games: played.length, note: "on IL (FODS)", minutesFallback: placeholder };
  const status = input.injury?.fantasyStatus;
  const availability = status ? availabilityFactor(status) : 1;
  const why = status ? `${status}${input.injury?.injury ? ` (${input.injury.injury})` : ""}` : "healthy";
  const unit = placeholder ? "min" : "pts";
  const note = `${why}; ${perGame.toFixed(1)} ${unit}/g over ${played.length}${prior}${placeholder ? "; minutes stand in for points until the scoring is fitted" : ""}`;
  return { expected: Math.round(availability * perGame * 100) / 100, perGame, availability, games: played.length, note, minutesFallback: placeholder };
}

/** The fitted path (docs/NBA-MODEL.md → Decision). */
function fittedExpectation(input: ExpectationInput, fit: NbaFit): Expectation {
  const played = regularSeasonOnly(input.history).filter((g) => !g.dnp && (g.stats.min ?? 0) > 0);
  const ramp = fit.params.returnRamp;
  const context: NbaContext = { ...input.context, returnRun: ramp && input.appearances ? returnRun(input.appearances, ramp.absence, ramp.factors.length - 1) : undefined };
  const projection = projectNba({ ruleset: input.ruleset, position: input.position, history: input.history, fit, context, ...(input.season !== undefined ? { season: input.season } : {}) });
  let perGame = projection?.expected ?? 0;
  let prior = "";
  if (!projection && input.depthRank !== undefined) {
    perGame = (DEPTH_RANK_MINUTES[input.depthRank] ?? 2) * fit.params.league.pointsPerMinute;
    prior = `; no games on record, depth rank ${input.depthRank} prior`;
  }
  const base = { perGame, games: played.length, minutesFallback: false, projection };
  if (!input.tipoff) return { ...base, expected: 0, availability: 0, note: "no game today" };
  if (input.onIl) return { ...base, expected: 0, availability: 0, note: "on IL" };
  const status = input.injury?.fantasyStatus;
  let availability: number;
  let why: string;
  if (status) {
    availability = availabilityFactor(status);
    why = `${status}${input.injury?.injury ? ` (${input.injury.injury})` : ""}`;
  } else if (fit.params.appearance && input.appearances?.length) {
    availability = tonightPlayRate(input.appearances, fit.params);
    why = `P(plays) ${availability.toFixed(2)} from ${Math.min(input.appearances.length, fit.params.appearance.games)} team games`;
  } else {
    availability = 1;
    why = "healthy";
  }
  const parts = projection?.minutes !== undefined ? `${projection.minutes.toFixed(1)} min × ${projection.rate!.toFixed(2)}/min` : `${perGame.toFixed(1)} pts/g`;
  const ctx = projection && projection.base > 0 && Math.abs(projection.expected / projection.base - 1) > 0.005 ? `, context ×${(projection.expected / projection.base).toFixed(2)}` : "";
  const back = context.returnRun !== undefined ? `, game ${context.returnRun + 1} back from a ${ramp!.absence}+ game absence` : "";
  const note = `${why}; ${perGame.toFixed(1)} proj (${parts}${ctx}${back}) over ${played.length}${prior}`;
  return { ...base, expected: Math.round(availability * perGame * 100) / 100, availability, note };
}
