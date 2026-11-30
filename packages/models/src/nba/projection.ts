/**
 * NBA daily projection (docs/NBA-MODEL.md): E[points | plays] for one player on one day, from his box-score history.
 *
 * Two candidate forms share one running state so the backtest and production compute identical numbers:
 *   "points"        — exponentially weighted mean of his points per game played (M1);
 *   "minutes-rate"  — exponentially weighted minutes × exponentially weighted points per minute (M2), each with its own
 *                     half-life, each shrunk toward the previous season (then the league) with pseudo-observations.
 * Optional context factors (M3): home/away, back-to-back, the opponent's allowed points relative to the league.
 * Optional appearance rate (A1): P(plays | game) for an untagged player from his played share of the team's recent games.
 * The parameters are data (`fixtures/models/nba-v1.json`); nothing here is fitted at run time.
 */
import type { StatLine } from "@fa/core";
import type { NbaPlayerGame, NbaTeam } from "@fa/ingest";
import type { Ruleset } from "@fa/rules";
import { scoreStatLine } from "@fa/scoring";

export interface NbaLeaguePriors {
  /** Mean points per game played, mean minutes per game played, points per minute, played share of active-list players. */
  pointsPerGame: number;
  minutesPerGame: number;
  pointsPerMinute: number;
  playRate: number;
}

export interface NbaFitParams {
  /** M1: EW points per game. `shrinkGames` pseudo-games toward the previous season's mean (or the league's). */
  points: { halfLife: number; shrinkGames: number };
  /** M2: EW minutes per game played, shrunk with pseudo-games toward the previous season's minutes (or the league's). */
  minutes: { halfLife: number; shrinkGames: number };
  /** M2: EW points per minute, shrunk with pseudo-minutes toward the previous season's rate (or the league's). */
  rate: { halfLife: number; shrinkMinutes: number };
  /** Multiplier on every EW weight when a new season starts (1 = last season's games count like this season's). */
  seasonCarry: number;
  /** M3 factors; absent = 1. `opponentExponent` applies to (opponent's allowed points / league average). */
  context?: { home: number; away: number; backToBack: number; opponentExponent: number };
  /** A1: P(plays) from the played share of the team's last `games` games, `shrinkGames` pseudo-games toward the league rate. */
  appearance?: { games: number; shrinkGames: number };
  /**
   * Round 2 minutes signals (docs/NBA-MODEL.md → Round 2). `byStart`: predict from the EW minutes of games with the same
   * start status as his last game. `blowoutMargin` / `blowoutWeight`: a game decided by that margin or more enters the
   * EW minutes with that weight.
   */
  minutesModel?: { byStart?: boolean; blowoutMargin?: number; blowoutWeight?: number };
  /** Round 2: minutes × factors[run] when an absence of `absence`+ team games is followed by `run` (0, 1, 2) games played. */
  returnRamp?: { absence: number; factors: number[] };
  /** Round 3 B: P(plays) over the rest of the season for an untagged player = Σ weights[i] × played share of the last games[i] team games. */
  rosPlay?: { games: number[]; shrinkGames: number; weights: number[] };
  /** Round 3 D: tonight's P(plays) for an untagged player `run` (1, 2) games into a return from an `absence`+ game gap = max(A1, rates[run]). */
  returnedPlay?: { absence: number; rates: number[] };
  /**
   * Round 5: the rest-of-season P(plays) of a player `g` ≥ 1 team games after an `absence`+ game gap (`lastAbsence`).
   * "after": the `rosPlay` rule on the flags after the gap only; "lift": max(the `rosPlay` rule, rates[b]) with b the
   * first bucket whose upper bound (`buckets`, in team games since the gap) holds `g`.
   */
  rosReturned?: { absence: number; rule: "after" | "lift"; buckets?: number[]; rates?: number[] };
  /**
   * Round 6: the rest-of-season P(plays) of a returned rotation player (`returnedRotation`: `g` ≥ 1 team games after an
   * `absence`+ game gap, `minBefore`+ flags before it played at `share` or more, S = that played share). "blend":
   * (1 − weight) × the `rosPlay` rule + weight × S; "offset": min(1, the rule + values[b]); "lift": max(the rule,
   * values[b]); b the first bucket whose upper bound (`buckets`, in team games since the gap) holds `g`.
   */
  rosRotation?: { absence: number; minBefore: number; share: number; rule: "blend" | "offset" | "lift"; weight?: number; buckets?: number[]; values?: number[] };
  /** Round 4: minutes × (1 + beta × vacated / present) for rotation minutes vacated by absent teammates, capped at `cap`. */
  vacated?: { beta: number; cap: number };
  /**
   * D4 (a study candidate, absent from the live fit): after a team change, the minutes window folds the player's first
   * `games` games played for the new team with this `halfLife` instead of `minutes.halfLife`, so his new role takes over
   * faster (docs/NBA-MODEL.md → D4).
   */
  teamChange?: { halfLife: number; games: number };
  /**
   * Audit BUG-119 (study F1): roll the state to the season being projected before projecting, as the first row of that
   * season would (last season becomes the prior, the 0.25 carry applies). Without it a player with no row yet this
   * season (ESPN leaves injured inactive players out of the box) is projected from the season before last, or the
   * league's rate. Absent in v1.4.
   */
  seasonRoll?: boolean;
  /**
   * Audit BUG-122 (study F1): the appearance flags kept per player (team games, newest last); 20 when absent. Every rule
   * reads its own window from them (A1 the last 3, round 3 B the last 3 and 20); only round 6's `rosRotation` reads the
   * flags before the gap, so with 20 its 11-15 bucket could fire only 11-12 games after a 5-game absence.
   */
  appearanceHistory?: number;
  /** Round 3 A: the matchup draw's spread rule (multiplier on each player's own sd, or a flat ratio) and the shared team shock. */
  matchup?: { sdScale?: number; flatRatio?: number; shock?: number };
  league: NbaLeaguePriors;
}

export interface NbaFit {
  version: string;
  fittedAt: string;
  /** Which expectation ships. */
  method: "points" | "minutes-rate";
  params: NbaFitParams;
  /** Only in the live fixture: where the evidence is. */
  evidence?: string;
}

/** Minimum games / minutes for a previous season to serve as a prior; below it the league prior is used. */
export const PRIOR_MIN_GAMES = 10;
export const PRIOR_MIN_MINUTES = 200;

interface SeasonTotals {
  games: number;
  points: number;
  minutes: number;
}

export interface NbaPlayerState {
  season: number;
  /** EW sums over games played: points (M1), minutes and the rate numerator/denominator (M2). */
  ewPoints: number;
  wPoints: number;
  ewMinutes: number;
  wMinutes: number;
  ewRatePoints: number;
  ewRateMinutes: number;
  current: SeasonTotals;
  previous: SeasonTotals;
  /** Games played in the fold (any season). */
  played: number;
  /** Round 2: EW minutes split by start status, and whether his last game played was a start. */
  ewMinStart: number;
  wMinStart: number;
  ewMinBench: number;
  wMinBench: number;
  lastStarted?: boolean;
  /** The team of his latest row, and the games played for it since a change of team (undefined: no change seen). D4. */
  team?: string;
  sinceChange?: number;
}

export function emptyState(): NbaPlayerState {
  return {
    season: 0,
    ewPoints: 0,
    wPoints: 0,
    ewMinutes: 0,
    wMinutes: 0,
    ewRatePoints: 0,
    ewRateMinutes: 0,
    current: { games: 0, points: 0, minutes: 0 },
    previous: { games: 0, points: 0, minutes: 0 },
    played: 0,
    ewMinStart: 0,
    wMinStart: 0,
    ewMinBench: 0,
    wMinBench: 0,
  };
}

/** Weight multiplier per game; a half-life of 0 means no decay (a flat mean). */
const decay = (halfLife: number) => (halfLife > 0 ? Math.pow(0.5, 1 / halfLife) : 1);

/** The state as the first row of `season` would leave it before folding that row: last season becomes the prior, the carry applies. */
function enterSeason(s: NbaPlayerState, season: number, params: NbaFitParams): void {
  if (s.season !== 0) {
    s.previous = s.current;
    s.current = { games: 0, points: 0, minutes: 0 };
    const c = params.seasonCarry;
    s.ewPoints *= c;
    s.wPoints *= c;
    s.ewMinutes *= c;
    s.wMinutes *= c;
    s.ewRatePoints *= c;
    s.ewRateMinutes *= c;
    s.ewMinStart *= c;
    s.wMinStart *= c;
    s.ewMinBench *= c;
    s.wMinBench *= c;
  }
  s.season = season;
}

/**
 * The state rolled forward to `season` (audit BUG-119): what folding a first row of that season would do before the row
 * itself, so a player with no row yet this season is projected from last season. Unchanged for an empty state or one
 * already in `season` (or later).
 */
export function rollState(state: NbaPlayerState, season: number, params: NbaFitParams): NbaPlayerState {
  if (state.season === 0 || season <= state.season) return state;
  const s = { ...state, current: { ...state.current }, previous: { ...state.previous } };
  enterSeason(s, season, params);
  return s;
}

/** Fold one game into the state. Only games played (minutes > 0) move the expectation; a DNP or absence is P(plays)'s business. */
export function stepState(state: NbaPlayerState, game: NbaPlayerGame, points: number, params: NbaFitParams): NbaPlayerState {
  const s = { ...state, current: { ...state.current }, previous: { ...state.previous } };
  if (game.season !== s.season) enterSeason(s, game.season, params);
  if (game.team) {
    if (s.team !== undefined && s.team !== game.team) s.sinceChange = 0;
    s.team = game.team;
  }
  const min = game.stats.min ?? 0;
  if (game.dnp || min <= 0) return s;
  const dp = decay(params.points.halfLife);
  const tc = params.teamChange;
  const dm = decay(tc && s.sinceChange !== undefined && s.sinceChange < tc.games ? tc.halfLife : params.minutes.halfLife);
  if (s.sinceChange !== undefined) s.sinceChange += 1;
  const dr = decay(params.rate.halfLife);
  s.ewPoints = s.ewPoints * dp + points;
  s.wPoints = s.wPoints * dp + 1;
  const mm = params.minutesModel;
  const blowout = mm?.blowoutMargin !== undefined && mm.blowoutWeight !== undefined && game.margin !== undefined && Math.abs(game.margin) >= mm.blowoutMargin;
  const wGame = blowout ? mm!.blowoutWeight! : 1;
  s.ewMinutes = s.ewMinutes * dm + wGame * min;
  s.wMinutes = s.wMinutes * dm + wGame;
  if (game.starter) {
    s.ewMinStart = s.ewMinStart * dm + wGame * min;
    s.wMinStart = s.wMinStart * dm + wGame;
  } else {
    s.ewMinBench = s.ewMinBench * dm + wGame * min;
    s.wMinBench = s.wMinBench * dm + wGame;
  }
  s.lastStarted = game.starter;
  s.ewRatePoints = s.ewRatePoints * dr + points;
  s.ewRateMinutes = s.ewRateMinutes * dr + min;
  s.current.games += 1;
  s.current.points += points;
  s.current.minutes += min;
  s.played += 1;
  return s;
}

export interface NbaProjection {
  /** E[points | plays] before context. */
  base: number;
  /** E[points | plays] with the context factors applied (= base without context). */
  expected: number;
  /** M2's parts (M1 reports the EW points as `minutes` = undefined). */
  minutes?: number;
  rate?: number;
  /** The prior each part was shrunk toward: previous season or league. */
  prior: "previous-season" | "league";
  games: number;
}

function seasonPrior(prev: SeasonTotals, league: NbaLeaguePriors): { points: number; minutes: number; rate: number; from: "previous-season" | "league" } {
  if (prev.games >= PRIOR_MIN_GAMES && prev.minutes >= PRIOR_MIN_MINUTES) {
    return { points: prev.points / prev.games, minutes: prev.minutes / prev.games, rate: prev.points / prev.minutes, from: "previous-season" };
  }
  return { points: league.pointsPerGame, minutes: league.minutesPerGame, rate: league.pointsPerMinute, from: "league" };
}

export interface NbaContext {
  home?: boolean;
  /** The team played the day before. */
  backToBack?: boolean;
  /** Opponent's allowed points per game ÷ the league average (1 = average defense); from `foldTeamAllowed`. */
  opponentAllowed?: number;
  /** Round 2: games played in a row since an absence of `returnRamp.absence`+ team games (0 = first game back); undefined otherwise. From `returnRun`. */
  returnRun?: number;
  /** Round 4: projected minutes of his team's absent rotation players tonight, and of the present ones (himself included). */
  vacatedMinutes?: number;
  presentMinutes?: number;
}

/**
 * E[points | plays] from a folded state; undefined when there is nothing to project from (no game played, no prior).
 * `season` is the season being projected: with `params.seasonRoll` the state is rolled to it first (audit BUG-119).
 */
export function projectFromState(folded: NbaPlayerState, params: NbaFitParams, method: NbaFit["method"], ctx: NbaContext = {}, season?: number): NbaProjection | undefined {
  const state = params.seasonRoll && season !== undefined ? rollState(folded, season, params) : folded;
  const prior = seasonPrior(state.previous, params.league);
  const hasPrior = prior.from === "previous-season";
  let base: number;
  let minutes: number | undefined;
  let rate: number | undefined;
  if (method === "points") {
    const k = params.points.shrinkGames;
    if (state.wPoints + k <= 0) return undefined;
    if (state.wPoints === 0 && !hasPrior) return undefined;
    base = (state.ewPoints + k * prior.points) / (state.wPoints + k);
  } else {
    const km = params.minutes.shrinkGames;
    const kr = params.rate.shrinkMinutes;
    if (state.wMinutes + km <= 0 || state.ewRateMinutes + kr <= 0) return undefined;
    if (state.wMinutes === 0 && !hasPrior) return undefined;
    let ewMin = state.ewMinutes;
    let wMin = state.wMinutes;
    if (params.minutesModel?.byStart && state.lastStarted !== undefined) {
      const [ew, w] = state.lastStarted ? [state.ewMinStart, state.wMinStart] : [state.ewMinBench, state.wMinBench];
      if (w >= 2) {
        ewMin = ew;
        wMin = w;
      }
    }
    minutes = (ewMin + km * prior.minutes) / (wMin + km);
    const ramp = params.returnRamp;
    if (ramp && ctx.returnRun !== undefined && ctx.returnRun < ramp.factors.length) minutes *= ramp.factors[ctx.returnRun]!;
    const v = params.vacated;
    if (v && ctx.vacatedMinutes && ctx.presentMinutes && ctx.presentMinutes > 0) minutes = Math.min(v.cap, minutes * (1 + v.beta * (ctx.vacatedMinutes / ctx.presentMinutes)));
    rate = (state.ewRatePoints + kr * prior.rate) / (state.ewRateMinutes + kr);
    base = minutes * rate;
  }
  let expected = base;
  const c = params.context;
  if (c) {
    if (ctx.home === true) expected *= c.home;
    if (ctx.home === false) expected *= c.away;
    if (ctx.backToBack) expected *= c.backToBack;
    if (ctx.opponentAllowed !== undefined && ctx.opponentAllowed > 0) expected *= Math.pow(ctx.opponentAllowed, c.opponentExponent);
  }
  return { base, expected, minutes, rate, prior: prior.from, games: state.played };
}

/** Points of a box line under the ruleset (the Hawks score every position alike; `position` is any eligible token). */
export function pointsOf(ruleset: Ruleset, position: string, game: NbaPlayerGame): number {
  return scoreStatLine(ruleset, position, game.stats as StatLine).total;
}

/** Round 4: the minutes the model would project for a state tonight, before context (for the team-level vacated / present sums). */
export function projectedMinutes(state: NbaPlayerState, params: NbaFitParams, season?: number): number | undefined {
  return projectFromState(state, params, "minutes-rate", {}, season)?.minutes;
}

/** The games the projection learns from: regular season only, as the backtest was run (playoff and play-in minutes are a different regime). */
export function regularSeasonOnly(history: readonly NbaPlayerGame[]): NbaPlayerGame[] {
  // A row with no NBA team is an exhibition (the All-Star events are filed as season_type 2; audit BUG-079).
  return history.filter((g) => g.seasonType === 2 && !!g.team);
}

/** The NBA season (end year: 2027 = 2026-27) a day (YYYY-MM-DD) belongs to: from July on, the next one. */
export function nbaSeasonOfDay(day: string): number {
  return Number(day.slice(0, 4)) + (Number(day.slice(5, 7)) >= 7 ? 1 : 0);
}

/** The appearance flags a fit keeps per player (`appearanceHistory`, audit BUG-122); 20 when it does not say. */
export const appearanceFlagsOf = (params: NbaFitParams): number => params.appearanceHistory ?? 20;

/**
 * Production entry: fold the regular-season history (oldest first) and project. `season` is the season being projected
 * (`nbaSeasonOfDay` of the day); a fit with `seasonRoll` rolls a player with no row in it yet to it (audit BUG-119).
 * Every production caller passes it; without it the state stays in the season of his newest row.
 */
export function projectNba(input: { ruleset: Ruleset; position: string; history: readonly NbaPlayerGame[]; fit: NbaFit; context?: NbaContext; season?: number }): NbaProjection | undefined {
  let state = emptyState();
  const sorted = regularSeasonOnly(input.history).sort((a, b) => a.gameDate.localeCompare(b.gameDate) || a.gameId.localeCompare(b.gameId));
  for (const g of sorted) state = stepState(state, g, pointsOf(input.ruleset, input.position, g), input.fit.params);
  return projectFromState(state, input.fit.params, input.fit.method, input.context, input.season);
}

/**
 * Round 2: from the appearance flags (newest last), the number of games played in a row at the end when they follow an
 * absence of at least `absence` team games; undefined when there is no such absence or the run exceeds `maxRun`.
 * [.., F, F, F, F, F] → 0 (tonight would be his first game back); [.., F×5, T] → 1; [.., F×5, T, T, T] → undefined at maxRun 2.
 */
export function returnRun(appearances: readonly boolean[], absence: number, maxRun = 2): number | undefined {
  let run = 0;
  let i = appearances.length - 1;
  while (i >= 0 && appearances[i]) {
    run += 1;
    i -= 1;
  }
  if (run > maxRun) return undefined;
  let gap = 0;
  while (i >= 0 && !appearances[i]) {
    gap += 1;
    i -= 1;
  }
  return gap >= absence ? run : undefined;
}

/** A1: P(plays | game) for an untagged player from whether he played in each of the team's last games (newest last). */
export function appearanceRate(played: readonly boolean[], params: NbaFitParams): number {
  const a = params.appearance;
  if (!a) return 1;
  // `slice(-0)` is the whole array: zero games looks at none (audit BUG-215; the live fit and every study use 3 or more).
  const recent = a.games > 0 ? played.slice(-a.games) : [];
  const n = recent.length;
  const hits = recent.filter(Boolean).length;
  return (hits + a.shrinkGames * params.league.playRate) / (n + a.shrinkGames);
}

/** Tonight's P(plays) for an untagged player: A1, lifted to the returned rate when he is 1-2 games into a return (round 3 D). */
export function tonightPlayRate(played: readonly boolean[], params: NbaFitParams): number {
  const a1 = appearanceRate(played, params);
  const r = params.returnedPlay;
  if (!r) return a1;
  const run = returnRun(played, r.absence, r.rates.length - 1);
  if (run === undefined || run < 1) return a1;
  return Math.max(a1, r.rates[run] ?? 0);
}

/**
 * Round 5: the latest run of `absence`+ missed team games in the flags (newest last): `since` = the team games after it
 * (0 = still out; the first of them was played, the run being maximal) and the flags before it. Undefined without one.
 */
export function lastAbsence(flags: readonly boolean[], absence: number): { since: number; before: boolean[] } | undefined {
  let i = flags.length - 1;
  while (i >= 0) {
    if (flags[i]) {
      i -= 1;
      continue;
    }
    let j = i;
    while (j >= 0 && !flags[j]) j -= 1;
    if (i - j >= absence) return { since: flags.length - 1 - i, before: flags.slice(0, j + 1) };
    i = j;
  }
  return undefined;
}

/** Round 3 B's blend alone (the live rest-of-season rule before round 5's return rule). */
export function rosBlendRate(played: readonly boolean[], params: NbaFitParams): number {
  const r = params.rosPlay;
  if (!r) return appearanceRate(played, params);
  let total = 0;
  r.games.forEach((games, i) => {
    total += (r.weights[i] ?? 0) * appearanceRate(played, { ...params, appearance: { games, shrinkGames: r.shrinkGames } });
  });
  return total;
}

/**
 * Round 6: a returned rotation player — back `since` ≥ 1 team games from the latest `absence`+ game gap, with
 * `minBefore`+ flags before it played at `share` or more — and that played share. Undefined for everyone else.
 */
export function returnedRotation(flags: readonly boolean[], absence: number, minBefore: number, share: number): { since: number; share: number } | undefined {
  const a = lastAbsence(flags, absence);
  if (!a || a.since < 1 || a.before.length < minBefore) return undefined;
  const s = a.before.filter(Boolean).length / a.before.length;
  return s >= share ? { since: a.since, share: s } : undefined;
}

/**
 * The rest-of-season P(plays) for an untagged player: round 3 B's blend (the daily appearance rate without it); with
 * round 6's `rosRotation` a rotation player back from a long absence, and with round 5's `rosReturned` any player back
 * from one, is no longer charged (all) the games he missed.
 */
export function rosPlayRate(played: readonly boolean[], params: NbaFitParams): number {
  const base = rosBlendRate(played, params);
  const t = params.rosRotation;
  const back = t && returnedRotation(played, t.absence, t.minBefore, t.share);
  if (t && back) {
    if (t.rule === "blend") return (1 - (t.weight ?? 0)) * base + (t.weight ?? 0) * back.share;
    const b = (t.buckets ?? []).findIndex((upper) => back.since <= upper);
    const v = b < 0 ? undefined : t.values?.[b];
    if (v === undefined) return base;
    return t.rule === "offset" ? Math.min(1, Math.max(0, base + v)) : Math.max(base, v);
  }
  const r = params.rosReturned;
  if (!r) return base;
  const a = lastAbsence(played, r.absence);
  if (!a || a.since < 1) return base;
  if (r.rule === "after") return rosBlendRate(played.slice(-a.since), params);
  const b = (r.buckets ?? []).findIndex((upper) => a.since <= upper);
  return b < 0 ? base : Math.max(base, r.rates?.[b] ?? 0);
}

/**
 * Team defense for the opponent factor: each team's EW points allowed per game (the points its opponents' players
 * scored under the ruleset), relative to the league average at that time. Fold games oldest first; `allowedFactor`
 * reads the current value.
 */
export interface TeamAllowedState {
  /** team -> { ew sum, weight, games folded } */
  teams: Map<NbaTeam, { ew: number; w: number; n: number }>;
  halfLife: number;
}

export function emptyTeamAllowed(halfLife = 20): TeamAllowedState {
  return { teams: new Map(), halfLife };
}

/** Fold one game day's totals: `allowedBy[team]` = points scored against that team on the day. */
export function stepTeamAllowed(state: TeamAllowedState, allowedBy: ReadonlyMap<NbaTeam, number>): void {
  const d = decay(state.halfLife);
  for (const [team, pts] of allowedBy) {
    const t = state.teams.get(team) ?? { ew: 0, w: 0, n: 0 };
    t.ew = t.ew * d + pts;
    t.w = t.w * d + 1;
    t.n += 1;
    state.teams.set(team, t);
  }
}

/** Opponent's allowed points per game ÷ the mean over teams with the same evidence; 1 when unknown or before 5 games. */
export function allowedFactor(state: TeamAllowedState, opponent: NbaTeam | undefined): number {
  if (!opponent) return 1;
  const t = state.teams.get(opponent);
  if (!t || t.n < 5) return 1;
  let sum = 0;
  let teams = 0;
  for (const x of state.teams.values()) {
    if (x.n < 5 || x.w <= 0) continue;
    sum += x.ew / x.w;
    teams += 1;
  }
  const league = teams ? sum / teams : 0;
  return league > 0 ? t.ew / t.w / league : 1;
}

/** The points scored against each team on one game day, from every player's box line that day. */
export function allowedOnDay(games: readonly NbaPlayerGame[], points: (g: NbaPlayerGame) => number): Map<NbaTeam, number> {
  const out = new Map<NbaTeam, number>();
  for (const g of games) {
    if (!g.opponent || g.dnp) continue;
    out.set(g.opponent, (out.get(g.opponent) ?? 0) + points(g));
  }
  return out;
}
