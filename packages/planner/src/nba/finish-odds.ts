/**
 * The Hawks' finish odds and lottery chances (Kyle, Nov 30 2026: "Build the playoff-chance model", "Every finish zone",
 * "also build it out for lottery chances"; docs/NBA-FINISH-ODDS.md). The rest of the regular season (through period 62,
 * Wed Feb 10 2027) is played out many times, seeded:
 * - each team's score in each remaining period is Normal(μ × f, c × μ × f): μ the forecast layer the study FO-1 chose
 *   (`teamPeriodMean`: the best legal lineup each day on that night's projection), c the per-period spread, f a
 *   season-long factor ~ Normal(1, τ) per team and run (an injury lasts weeks);
 * - the pairings are Fantrax's when read, else a random perfect matching each period (said on the page);
 * - each conference is seeded as the CBA orders it (`seededConference`: record, the division winner, points scored; no
 *   head-to-head, which is not read); 1-6 playoff seeds, 7-10 the play-in (7 v 8; 9 v 10; the 7-8 loser v the 9-10
 *   winner for the 8th seed), each game drawn from the two teams' average period;
 * - the lottery (CBA Pg. 10): of the 10 teams outside the play-in, the 3 worst records 2 balls and no pick lower than
 *   12th, the other 7 3 balls; the 9th and 10th seeds 2; the two 7 v 8 losers 1 (37 balls). A tie across the 3rd-worst
 *   line (the CBA is silent) is split at random and counted. P(#1 pick) is balls / 37 exactly; the rest of a pick's
 *   distribution assumes every pick is drawn by the balls (provision `lottery-draw`, ask-commissioner).
 */
import { seededRandom } from "@fa/core";
import type { Ruleset } from "@fa/rules";
import { type DailyPlayer, optimizeDailyLineup } from "./daily";
import type { DraftBoard } from "./draft-board";
import { type Alignment, HAWKS_ALIGNMENT, type RaceRow, type RaceTeam, seededConference } from "./race";

export const FINISH_MODEL = "nba-finish-v1";
/** The nightly snapshot's kind (apps/worker lib/hawks-finish.ts). */
export const FINISH_KIND = "hawks-finish-odds";
/** The last regular-season period (Wed Feb 10 2027; Fantrax's Playoffs setting, ruleset provision `schedule`). */
export const LAST_REGULAR_PERIOD = 62;
export const LOTTERY_TEAMS = 16;
export const RELEGATED_FLOOR = 12;
/** Picks in a round (30 teams). */
export const ROUND_PICKS = 30;
const pctOf = (w: number, l: number): number => (w + l > 0 ? w / (w + l) : 0);

export interface FinishPlayer {
  id: string;
  name?: string;
  positions: readonly string[];
  /** Fantrax's status: active, reserve, ir, minors. IR players never start; the minors are off the main roster. */
  status?: string;
  /** His NBA team's abbreviation, as the schedule writes it. */
  nbaTeam?: string;
  perGame: number;
  pPlay: number;
}

/** A team's best legal lineup on expected points for one day: players whose NBA team plays that day. */
export function teamDayExpected(ruleset: Ruleset, players: readonly FinishPlayer[], playing: ReadonlySet<string>): number {
  const pool: DailyPlayer[] = players
    .filter((p) => p.status !== "minors")
    .map((p) => ({
      id: p.id,
      name: p.name ?? p.id,
      positions: p.positions,
      currentSlot: p.status === "ir" ? "IR" : "BN",
      expected: p.nbaTeam && playing.has(p.nbaTeam) ? Math.max(0, p.pPlay * p.perGame) : 0,
      note: "",
    }));
  return optimizeDailyLineup(ruleset, pool).expected;
}

/** μ for one period: the day's best lineup summed over its days (model M of study FO-1). */
export function teamPeriodMean(ruleset: Ruleset, players: readonly FinishPlayer[], dates: readonly string[], playingOn: (date: string) => ReadonlySet<string>): number {
  let s = 0;
  for (const d of dates) s += teamDayExpected(ruleset, players, playingOn(d));
  return s;
}

/** Standard normal CDF (Abramowitz-Stegun 7.1.26 on erf; |error| < 1.5e-7). */
export function normalCdf(x: number): number {
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z);
  return x >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
}

/** P(team i outscores a random other team), each score Normal(μ, σ): the study's forecast when opponents are unknown. */
export function winVsField(mu: readonly number[], sd: readonly number[]): number[] {
  return mu.map((m, i) => {
    let s = 0;
    for (let j = 0; j < mu.length; j++) {
      if (j === i) continue;
      const v = Math.sqrt(sd[i]! ** 2 + sd[j]! ** 2);
      s += v > 0 ? normalCdf((m - mu[j]!) / v) : m > mu[j]! ? 1 : m < mu[j]! ? 0 : 0.5;
    }
    return mu.length > 1 ? s / (mu.length - 1) : 0.5;
  });
}

function gaussian(rnd: () => number): number {
  let u = 0;
  while (u <= 0) u = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd());
}

export interface LotteryEntry {
  teamId: string;
  balls: number;
  /** One of the 3 worst records: no pick lower than 12th. */
  relegated: boolean;
}

/**
 * One draw of the whole order, on the reading that every pick is drawn by the balls (provision `lottery-draw`): each
 * pick from the balls of the teams not yet drawn; once the picks left through 12th equal the relegated teams left, the
 * pick is drawn among them only. Returns team ids, pick 1 first.
 */
export function drawLottery(entries: readonly LotteryEntry[], rnd: () => number): string[] {
  const left = [...entries];
  const order: string[] = [];
  for (let pick = 1; left.length; pick++) {
    const relegatedLeft = left.filter((e) => e.relegated).length;
    const forced = pick <= RELEGATED_FLOOR && relegatedLeft > 0 && relegatedLeft >= RELEGATED_FLOOR - pick + 1;
    const pool = forced ? left.filter((e) => e.relegated) : left;
    const total = pool.reduce((s, e) => s + Math.max(0, e.balls), 0);
    let r = rnd() * total;
    let chosen = pool[pool.length - 1]!;
    if (total > 0) {
      for (const e of pool) {
        r -= Math.max(0, e.balls);
        if (r < 0) {
          chosen = e;
          break;
        }
      }
    } else chosen = pool[Math.floor(rnd() * pool.length)]!;
    order.push(chosen.teamId);
    left.splice(left.indexOf(chosen), 1);
  }
  return order;
}

export interface FinishTeam extends RaceTeam {
  /** μ for each remaining period, in order (the same length for every team). */
  mu: readonly number[];
}

export interface FinishInput {
  teams: readonly FinishTeam[];
  /** Each remaining period's pairings, when read from Fantrax; otherwise random perfect matchings. */
  pairings?: ReadonlyArray<ReadonlyArray<readonly [string, string]>>;
  /** σ = c × μ. */
  c: number;
  /** The season-long factor's spread. */
  tau: number;
  sims?: number;
  seed?: number;
  alignment?: Alignment;
  /**
   * One game to split the runs on (the tank tracker's game of the day, docs/TANK-TRACKER.md): that period pairs the two
   * teams with each other and the rest at random, and the result says the watched team's finish if it wins and if it
   * loses. Left out, the runs draw exactly as before.
   */
  watch?: FinishWatch;
}

/** A game the runs are split on: `teamId` against `opponentId` in the period at index `period` (0 = the first left). */
export interface FinishWatch {
  teamId: string;
  opponentId: string;
  period?: number;
}

/** The watched team's finish in the runs it won that game, and in those it lost. */
export interface WatchSide {
  runs: number;
  expectedWins: number;
  pBottomThree: number;
  pThreeBalls: number;
  pFirstPick: number;
  /** The opponent's bottom-3 chance in the same runs (a rival for the 3 worst loses ground when it loses to you). */
  opponentBottomThree: number;
}

export interface WatchResult {
  teamId: string;
  opponentId: string;
  period: number;
  /** The share of runs the watched team won that game (the simulation's own, from tonight's μ). */
  pWin: number;
  ifWin: WatchSide;
  ifLoss: WatchSide;
}

export interface FinishOdds {
  teamId: string;
  name: string;
  conference: string;
  division: string;
  wins: number;
  losses: number;
  expectedWins: number;
  expectedLosses: number;
  /** P(seed k), k = 1..15 inside the conference (index 0 = seed 1). */
  seeds: number[];
  pTop6: number;
  /** P(seed 7-10). */
  pPlayIn: number;
  /** P(a playoff team: seeds 1-6, or through the play-in). */
  pPlayoffs: number;
  /** Outside the play-in, not one of the 3 worst: 3 balls. */
  pThreeBalls: number;
  /** One of the 3 worst records: 2 balls, no pick lower than 12th. */
  pBottomThree: number;
  /** How often a tie across the 3rd-worst line was split at random for this team (the CBA is silent). */
  pLineTie: number;
  pLottery: number;
  expectedBalls: number;
  /** balls / 37, averaged over the runs: needs nothing beyond the CBA. */
  pFirstPick: number;
  /** P(pick k), k = 1..16 (index 0 = pick 1), on the every-pick-drawn reading. */
  pickDist: number[];
  /**
   * The whole first round, P(pick k) for k = 1..30 (index 0 = pick 1): the lottery's 16 as `pickDist`, then the 14 teams
   * outside the lottery worst record first (the NBA's order; the CBA gives none for picks 17-30: provision
   * `draft-order-rest`). Its own seeded stream, so every other number is the same as before (the rookie draft board).
   */
  firstDist?: number[];
  /**
   * The second round, P(pick 30 + k) for k = 1..30 (CBA Pg. 10 (D): the lottery teams in the inverse of their first-round
   * order, then the others in inverse order of record, read as worst record first).
   */
  secondDist?: number[];
  /** The first-round distribution in the runs this team finished bottom 3 (2 balls), and in those it had 3 balls. */
  firstDistIfBottomThree?: number[];
  firstDistIfThreeBalls?: number[];
}

export interface FinishResult {
  model: string;
  sims: number;
  seed: number;
  c: number;
  tau: number;
  periodsLeft: number;
  schedule: "fantrax" | "random-pairings";
  teams: FinishOdds[];
  /** With `watch`: the watched team's finish split on that game. */
  watch?: WatchResult;
}

/** Ball counts for the 16 lottery teams of one finished regular season and play-in. */
function lotteryEntries(confRows: readonly RaceRow[][], sevenEightLosers: readonly string[], rnd: () => number, lineTie: Set<string>): LotteryEntry[] {
  const outside = confRows.flatMap((rows) => rows.filter((r) => r.seed >= 11));
  // Worst first; equal records in random order, and a tie across the 3rd-worst line is counted.
  const keyed = outside.map((r) => ({ r, k: rnd() })).sort((a, b) => a.r.pct - b.r.pct || a.k - b.k).map((x) => x.r);
  const third = keyed[2];
  const fourth = keyed[3];
  if (third && fourth && Math.abs(third.pct - fourth.pct) < 1e-9) for (const r of keyed) if (Math.abs(r.pct - third.pct) < 1e-9) lineTie.add(r.teamId);
  const entries: LotteryEntry[] = keyed.map((r, i) => ({ teamId: r.teamId, balls: i < 3 ? 2 : 3, relegated: i < 3 }));
  for (const rows of confRows) for (const r of rows) if (r.seed === 9 || r.seed === 10) entries.push({ teamId: r.teamId, balls: 2, relegated: false });
  for (const id of sevenEightLosers) entries.push({ teamId: id, balls: 1, relegated: false });
  return entries;
}

/** Plays out the rest of the regular season, the play-in and the lottery `sims` times. */
export function simulateFinish(input: FinishInput): FinishResult {
  const sims = input.sims ?? 20_000;
  const seed = input.seed ?? 20261201;
  const alignment = input.alignment ?? HAWKS_ALIGNMENT;
  const rnd = seededRandom(seed);
  const teams = input.teams;
  const ids = teams.map((t) => t.teamId);
  const index = new Map(ids.map((id, i) => [id, i]));
  const periods = Math.max(0, ...teams.map((t) => t.mu.length));
  const avgMu = teams.map((t) => (t.mu.length ? t.mu.reduce((s, x) => s + x, 0) / t.mu.length : 0));
  const n = teams.length;
  const acc = teams.map(() => ({ wins: 0, losses: 0, seeds: Array(15).fill(0) as number[], top6: 0, playIn: 0, playoffs: 0, three: 0, bottom: 0, lineTie: 0, lottery: 0, balls: 0, first: 0, picks: Array(LOTTERY_TEAMS).fill(0) as number[], r1: Array(ROUND_PICKS).fill(0) as number[], r2: Array(ROUND_PICKS).fill(0) as number[], r1Bottom: Array(ROUND_PICKS).fill(0) as number[], r1Three: Array(ROUND_PICKS).fill(0) as number[] }));
  // The order past the lottery breaks equal records with its own stream, so the draws above are unchanged by it.
  const rndOrder = seededRandom(seed + 1);
  const conferenceOf = new Map<string, string>();
  const divisionOf = new Map<string, string>();
  for (const c of alignment.conferences) for (const d of c.divisions) for (const t of d.teams) {
    conferenceOf.set(t.id, c.name);
    divisionOf.set(t.id, d.name);
  }

  const score = (mu: number, f: number): number => Math.max(0, mu * f * (1 + input.c * gaussian(rnd)));
  // A tied game's coin (audit B-47). It is the game's own, from the seed, the run, the period and the two teams, and
  // takes nothing from the main stream: whether a game ties depends on the μ (two scores clamped to 0), so a coin
  // drawn from `rnd` would shift every later draw in one of the two seasons `tradeFinishEffect` compares, and the
  // gap between them would carry the draw's noise. A season with no tied game draws exactly the numbers it always did.
  const tieCoin = (run: number, period: number, a: number, b: number): boolean =>
    seededRandom((seed ^ Math.imul(run + 1, 0x9e3779b1) ^ Math.imul(period + 1, 0x85ebca6b) ^ Math.imul(a * n + b + 1, 0xc2b2ae35)) >>> 0)() < 0.5;
  // The watched game (the tank tracker): both teams must be in the season, and the period must be one left.
  const wa = input.watch ? index.get(input.watch.teamId) : undefined;
  const wb = input.watch ? index.get(input.watch.opponentId) : undefined;
  const wp = input.watch?.period ?? 0;
  const watching = wa !== undefined && wb !== undefined && wa !== wb && wp >= 0 && wp < periods;
  const side = () => ({ runs: 0, wins: 0, bottom: 0, three: 0, first: 0, oppBottom: 0 });
  const split = { win: side(), loss: side() };
  for (let s = 0; s < sims; s++) {
    let watchedWon = false;
    const f = teams.map(() => Math.max(0.2, 1 + input.tau * gaussian(rnd)));
    const wins = teams.map((t) => t.wins);
    const losses = teams.map((t) => t.losses);
    const pf = teams.map((t) => t.pointsFor);
    for (let p = 0; p < periods; p++) {
      let pairs: Array<readonly [number, number]>;
      const given = input.pairings?.[p];
      if (given) pairs = given.map(([a, b]) => [index.get(a) ?? -1, index.get(b) ?? -1] as const).filter(([a, b]) => a >= 0 && b >= 0);
      else if (watching && p === wp) {
        // The watched pair, then the others at random among themselves.
        const order = ids.map((_, i) => i).filter((i) => i !== wa && i !== wb);
        for (let i = order.length - 1; i > 0; i--) {
          const j = Math.floor(rnd() * (i + 1));
          [order[i], order[j]] = [order[j]!, order[i]!];
        }
        pairs = [[wa!, wb!]];
        for (let i = 0; i + 1 < order.length; i += 2) pairs.push([order[i]!, order[i + 1]!]);
      } else {
        const order = ids.map((_, i) => i);
        for (let i = order.length - 1; i > 0; i--) {
          const j = Math.floor(rnd() * (i + 1));
          [order[i], order[j]] = [order[j]!, order[i]!];
        }
        pairs = [];
        for (let i = 0; i + 1 < order.length; i += 2) pairs.push([order[i]!, order[i + 1]!]);
      }
      for (const [a, b] of pairs) {
        const sa = score(teams[a]!.mu[p] ?? 0, f[a]!);
        const sb = score(teams[b]!.mu[p] ?? 0, f[b]!);
        pf[a]! += sa;
        pf[b]! += sb;
        const aWon = sa > sb || (sa === sb && tieCoin(s, p, a, b));
        if (aWon) {
          wins[a]! += 1;
          losses[b]! += 1;
        } else {
          wins[b]! += 1;
          losses[a]! += 1;
        }
        if (watching && p === wp && (a === wa || b === wa)) watchedWon = a === wa ? aWon : !aWon;
      }
    }
    const byId = new Map<string, RaceTeam>(teams.map((t, i) => [t.teamId, { teamId: t.teamId, name: t.name, wins: wins[i]!, losses: losses[i]!, ties: t.ties, pointsFor: pf[i]! }]));
    const confRows = alignment.conferences.map((c) => seededConference(c, byId).rows);
    // The play-in, per conference.
    const game = (x: string, y: string): [string, string] => {
      const a = index.get(x)!;
      const b = index.get(y)!;
      const sa = score(avgMu[a]!, f[a]!);
      const sb = score(avgMu[b]!, f[b]!);
      // The play-in's games sit past the last period in the coin's key.
      return sa > sb || (sa === sb && tieCoin(s, periods, a, b)) ? [x, y] : [y, x];
    };
    const sevenEightLosers: string[] = [];
    const playoffTeams = new Set<string>();
    for (const rows of confRows) {
      for (const r of rows) if (r.seed <= 6) playoffTeams.add(r.teamId);
      const at = (k: number) => rows[k - 1]?.teamId;
      const s7 = at(7);
      const s8 = at(8);
      const s9 = at(9);
      const s10 = at(10);
      if (!s7 || !s8 || !s9 || !s10) continue;
      const [w78, l78] = game(s7, s8);
      const [w910] = game(s9, s10);
      const [eighth] = game(l78, w910);
      playoffTeams.add(w78);
      playoffTeams.add(eighth);
      sevenEightLosers.push(l78);
    }
    const lineTie = new Set<string>();
    const entries = lotteryEntries(confRows, sevenEightLosers, rnd, lineTie);
    const totalBalls = entries.reduce((x, e) => x + e.balls, 0);
    const order = drawLottery(entries, rnd);
    if (watching) {
      const w = watchedWon ? split.win : split.loss;
      const mine = entries.find((e) => e.teamId === ids[wa!]);
      const theirs = entries.find((e) => e.teamId === ids[wb!]);
      w.runs += 1;
      w.wins += wins[wa!]!;
      if (mine?.relegated) w.bottom += 1;
      else if (mine?.balls === 3) w.three += 1;
      w.first += mine && totalBalls > 0 ? mine.balls / totalBalls : 0;
      if (theirs?.relegated) w.oppBottom += 1;
    }
    for (let i = 0; i < n; i++) {
      acc[i]!.wins += wins[i]!;
      acc[i]!.losses += losses[i]!;
      if (playoffTeams.has(ids[i]!)) acc[i]!.playoffs += 1;
      if (lineTie.has(ids[i]!)) acc[i]!.lineTie += 1;
    }
    for (const rows of confRows) for (const r of rows) {
      const a = acc[index.get(r.teamId)!]!;
      a.seeds[r.seed - 1]! += 1;
      if (r.seed <= 6) a.top6 += 1;
      else if (r.seed <= 10) a.playIn += 1;
    }
    for (const e of entries) {
      const a = acc[index.get(e.teamId)!]!;
      a.lottery += 1;
      a.balls += e.balls;
      a.first += totalBalls > 0 ? e.balls / totalBalls : 0;
      if (e.relegated) a.bottom += 1;
      else if (e.balls === 3) a.three += 1;
    }
    order.forEach((id, k) => {
      acc[index.get(id)!]!.picks[k]! += 1;
    });
    // The full draft order: the lottery's, then the rest worst record first; the second round as CBA Pg. 10 (D).
    const inLottery = new Set(order);
    const rest = ids
      .filter((id) => !inLottery.has(id))
      .map((id) => ({ id, pct: pctOf(wins[index.get(id)!]!, losses[index.get(id)!]!), k: rndOrder() }))
      .sort((a, b) => a.pct - b.pct || a.k - b.k)
      .map((x) => x.id);
    const firstRound = [...order, ...rest];
    const secondRound = [...[...order].reverse(), ...rest];
    const tierOf = new Map(entries.map((e) => [e.teamId, e.relegated ? "bottom" : e.balls === 3 ? "three" : "other"]));
    firstRound.forEach((id, k) => {
      if (k >= ROUND_PICKS) return;
      const a = acc[index.get(id)!]!;
      a.r1[k]! += 1;
      const tier = tierOf.get(id);
      if (tier === "bottom") a.r1Bottom[k]! += 1;
      else if (tier === "three") a.r1Three[k]! += 1;
    });
    secondRound.forEach((id, k) => {
      if (k < ROUND_PICKS) acc[index.get(id)!]!.r2[k]! += 1;
    });
  }

  const out: FinishOdds[] = teams.map((t, i) => {
    const a = acc[i]!;
    return {
      teamId: t.teamId,
      name: t.name,
      conference: conferenceOf.get(t.teamId) ?? "",
      division: divisionOf.get(t.teamId) ?? "",
      wins: t.wins,
      losses: t.losses,
      expectedWins: a.wins / sims,
      expectedLosses: a.losses / sims,
      seeds: a.seeds.map((x) => x / sims),
      pTop6: a.top6 / sims,
      pPlayIn: a.playIn / sims,
      pPlayoffs: a.playoffs / sims,
      pThreeBalls: a.three / sims,
      pBottomThree: a.bottom / sims,
      pLineTie: a.lineTie / sims,
      pLottery: a.lottery / sims,
      expectedBalls: a.balls / sims,
      pFirstPick: a.first / sims,
      pickDist: a.picks.map((x) => x / sims),
      firstDist: a.r1.map((x) => x / sims),
      secondDist: a.r2.map((x) => x / sims),
      firstDistIfBottomThree: a.r1Bottom.map((x) => (a.bottom ? x / a.bottom : 0)),
      firstDistIfThreeBalls: a.r1Three.map((x) => (a.three ? x / a.three : 0)),
    };
  });
  const sideOf = (x: ReturnType<typeof side>): WatchSide => ({
    runs: x.runs,
    expectedWins: x.runs ? x.wins / x.runs : 0,
    pBottomThree: x.runs ? x.bottom / x.runs : 0,
    pThreeBalls: x.runs ? x.three / x.runs : 0,
    pFirstPick: x.runs ? x.first / x.runs : 0,
    opponentBottomThree: x.runs ? x.oppBottom / x.runs : 0,
  });
  const watch: WatchResult | undefined = watching ? { teamId: ids[wa!]!, opponentId: ids[wb!]!, period: wp, pWin: split.win.runs / sims, ifWin: sideOf(split.win), ifLoss: sideOf(split.loss) } : undefined;
  return { model: FINISH_MODEL, sims, seed, c: input.c, tau: input.tau, periodsLeft: periods, schedule: input.pairings ? "fantrax" : "random-pairings", teams: out, ...(watch ? { watch } : {}) };
}

/** The fit `fixtures/models/nba-finish-v1.json` (study FO-1b): the spread, the season term and each team's habit totals. */
export interface FinishFit {
  model: string;
  study: string;
  c: number;
  tau: number;
  shrinkPeriods: number;
  /** The last period folded into `teams`. */
  throughPeriod: number;
  /** Per team: Σ actual score (points-for gained ÷ results) and Σ M over the periods read, and how many. */
  teams: Record<string, HabitTotals>;
}

export interface HabitTotals {
  actual: number;
  m: number;
  periods: number;
}

/** Each team's habit ratio (M2): 1 + n / (n + k) × (its actual ÷ M ÷ the league's − 1). */
export function habitRatios(teams: Readonly<Record<string, HabitTotals>>, shrinkPeriods: number): Map<string, number> {
  const all = Object.values(teams);
  const league = all.reduce((s, t) => s + t.actual, 0) / Math.max(1e-9, all.reduce((s, t) => s + t.m, 0));
  const out = new Map<string, number>();
  for (const [id, t] of Object.entries(teams)) {
    if (t.periods <= 0 || t.m <= 0 || league <= 0) {
      out.set(id, 1);
      continue;
    }
    const raw = t.actual / t.m / league;
    out.set(id, 1 + (t.periods / (t.periods + shrinkPeriods)) * (raw - 1));
  }
  return out;
}

/** A period whose M was saved the night before it began, to be folded into the habit once it is over. */
export interface PendingPeriod {
  period: number;
  start: string;
  end: string;
  /** M per team. */
  m: Record<string, number>;
  /** Points-for and results per team the night before. */
  before: Record<string, { pointsFor: number; games: number }>;
}

const nextDay = (d: string): string => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/**
 * Folds a pending period into the habit totals when tonight's read is the one right after its last day (the study's
 * rule: a period without reads on both sides is skipped). Returns the totals and whether it folded, and keeps the
 * pending period when it has not ended yet.
 */
export function foldPending(
  habit: { throughPeriod: number; teams: Record<string, HabitTotals> },
  pending: PendingPeriod | undefined,
  standings: readonly RaceTeam[],
  date: string,
): { habit: { throughPeriod: number; teams: Record<string, HabitTotals> }; folded: boolean; keep?: PendingPeriod } {
  if (!pending || pending.period <= habit.throughPeriod) return { habit, folded: false };
  if (pending.end >= date) return { habit, folded: false, keep: pending };
  if (nextDay(pending.end) !== date) return { habit, folded: false }; // a missed night: skipped
  const teams: Record<string, HabitTotals> = Object.fromEntries(Object.entries(habit.teams).map(([k, v]) => [k, { ...v }]));
  for (const s of standings) {
    const b = pending.before[s.teamId];
    const m = pending.m[s.teamId];
    if (!b || m === undefined) continue;
    const results = s.wins + s.losses + s.ties - b.games;
    if (results < 1) continue;
    const t = (teams[s.teamId] ??= { actual: 0, m: 0, periods: 0 });
    t.actual += (s.pointsFor - b.pointsFor) / results;
    t.m += m;
    t.periods += 1;
  }
  return { habit: { throughPeriod: pending.period, teams }, folded: true };
}

/** The regular season's periods still to play from `date` (Eastern), each with its days from `date` on. */
export function remainingPeriods(periods: ReadonlyArray<{ period: number; start: string; end: string; dates: readonly string[] }>, date: string, lastPeriod = LAST_REGULAR_PERIOD): Array<{ period: number; start: string; end: string; dates: string[] }> {
  return periods
    .filter((p) => p.period <= lastPeriod && p.end >= date)
    .map((p) => ({ period: p.period, start: p.start, end: p.end, dates: p.dates.filter((d) => d >= date) }));
}

/** The nightly snapshot (`hawks-finish-odds`), as the worker saves it and the site reads it. */
export interface FinishPick {
  year: number;
  round: 1 | 2;
  /** The original team's short name, as Fantrax lists the pick. */
  from: string;
  fromTeamId?: string;
  fromName?: string;
  pLottery?: number;
  pFirstPick?: number;
  pickDist?: number[];
}

export interface FinishSnapshot {
  date: string;
  generatedAt: string;
  model: string;
  myTeamId: string;
  c: number;
  tau: number;
  sims: number;
  periodsLeft: number;
  /** The last regular-season day (period 62). */
  seasonEnds?: string;
  schedule: "fantrax" | "random-pairings";
  odds: FinishOdds[];
  /** The 2027 firsts the Hawks hold, with each one's lottery chances. */
  picks: FinishPick[];
  habit: { throughPeriod: number; teams: Record<string, HabitTotals> };
  pending?: PendingPeriod;
  notes: string[];
  /** What a trade's replay needs (`tradeFinishEffect`; Kyle, Nov 30 2026: "build the lottery effect into trade grades"). */
  inputs?: FinishInputs;
  /** The rookie draft board's picks view (`./draft-board`, docs/DRAFT-BOARD.md). */
  board?: DraftBoard;
}

/** Tonight's season as the simulation saw it, so a trade can be played out against it on the site. */
export interface FinishInputs {
  standings: RaceTeam[];
  /** Every roster as read tonight, as the forecast reads it. */
  rosters: Record<string, FinishPlayer[]>;
  /** Each manager's habit ratio (M2). */
  ratios: Record<string, number>;
  /** The periods left, each with its days from tonight on. */
  periods: Array<{ period: number; dates: string[] }>;
  /** The NBA teams that play each of those days. */
  playing: Record<string, string[]>;
  /** Each team's μ per period left (M × its ratio), as tonight's run used it. */
  mu: Record<string, number[]>;
  /**
   * Players off a team's main roster (the G-League unit, Fantrax's "minors"), each projected as if he were on it: what
   * a call-up would add (the tank tracker, docs/TANK-TRACKER.md). The Hawks' own only; never in μ.
   */
  stash?: Record<string, FinishPlayer[]>;
}

export interface FinishTrade {
  a: string;
  b: string;
  /** Player ids each side sends. */
  aGives: readonly string[];
  bGives: readonly string[];
}

/** The rosters after a trade: each player moves with his projection; a starter or bench player lands on the bench. */
export function rostersAfterTrade(rosters: Readonly<Record<string, readonly FinishPlayer[]>>, t: FinishTrade): Record<string, FinishPlayer[]> {
  const out: Record<string, FinishPlayer[]> = Object.fromEntries(Object.entries(rosters).map(([k, v]) => [k, [...v]]));
  const move = (from: string, to: string, ids: readonly string[]) => {
    const set = new Set(ids);
    const leaving = (out[from] ?? []).filter((p) => set.has(p.id));
    out[from] = (out[from] ?? []).filter((p) => !set.has(p.id));
    out[to] = [...(out[to] ?? []), ...leaving.map((p) => ({ ...p, status: p.status === "active" ? "reserve" : p.status }))];
  };
  move(t.a, t.b, t.aGives);
  move(t.b, t.a, t.bGives);
  return out;
}

/**
 * A trade played out: the season with tonight's rosters and with the two teams' rosters after it, on the same seed and
 * the same number of runs, so the difference is the trade's and not the draw's (every run draws the same random numbers
 * in the same order whatever the μ: a tied game's coin is the game's own and takes nothing from the stream, audit B-47). The two teams' μ are rebuilt from their rosters (each keeps its own manager's
 * habit ratio); every other team keeps tonight's. Facts beside the grade, never in it.
 */
export function tradeFinishEffect(input: { inputs: FinishInputs; ruleset: Ruleset; c: number; tau: number; trade: FinishTrade; sims?: number; seed?: number; alignment?: Alignment }): { before: FinishResult; after: FinishResult } {
  const { inputs, trade } = input;
  const playing = new Map(Object.entries(inputs.playing).map(([d, teams]) => [d, new Set(teams)]));
  const playingOn = (d: string): ReadonlySet<string> => playing.get(d) ?? new Set();
  const muOf = (teamId: string, players: readonly FinishPlayer[]) => {
    const r = inputs.ratios[teamId] ?? 1;
    return inputs.periods.map((p) => (p.dates.length ? teamPeriodMean(input.ruleset, players, p.dates, playingOn) * r : 0));
  };
  const after = rostersAfterTrade(inputs.rosters, trade);
  // Both sides rebuilt the same way, before and after, so the stored μ's rounding can never pass for the trade's effect.
  const muBefore: Record<string, number[]> = { ...inputs.mu, [trade.a]: muOf(trade.a, inputs.rosters[trade.a] ?? []), [trade.b]: muOf(trade.b, inputs.rosters[trade.b] ?? []) };
  const muAfter: Record<string, number[]> = { ...inputs.mu, [trade.a]: muOf(trade.a, after[trade.a] ?? []), [trade.b]: muOf(trade.b, after[trade.b] ?? []) };
  const teamsWith = (mu: Record<string, number[]>): FinishTeam[] => inputs.standings.map((s) => ({ ...s, mu: mu[s.teamId] ?? inputs.periods.map(() => 0) }));
  const common = { c: input.c, tau: input.tau, sims: input.sims ?? 6000, seed: input.seed ?? 20261201, ...(input.alignment ? { alignment: input.alignment } : {}) };
  const before = simulateFinish({ teams: teamsWith(muBefore), ...common });
  // Picks only: nobody's strength moves, so the season is the same one (and half the time).
  if (!trade.aGives.length && !trade.bGives.length) return { before, after: before };
  return { before, after: simulateFinish({ teams: teamsWith(muAfter), ...common }) };
}

/** A chance for a person: "<1%" and ">99%" at the ends, never "0%" or "100%" unless it never or always happened. */
export function chance(x: number | undefined): string {
  if (x === undefined || Number.isNaN(x)) return "—";
  if (x <= 0) return "0%";
  if (x >= 1) return "100%";
  if (x < 0.005) return "<1%";
  if (x > 0.995) return ">99%";
  return `${(100 * x).toFixed(0)}%`;
}

/** One team's finish before and after a trade. */
export interface TeamSwing {
  teamId: string;
  name: string;
  me: boolean;
  wins: [number, number];
  playoffs: [number, number];
  playIn: [number, number];
  threeBalls: [number, number];
  bottomThree: [number, number];
  firstPick: [number, number];
}

/** A 2027 first in the trade or in my hands after it, before and after. */
export interface PickSwing {
  label: string;
  side: "yours" | "you give" | "you get";
  fromName: string;
  inLottery: [number, number];
  firstPick: [number, number];
  /** The average pick when it is in the lottery (the every-pick-drawn reading); undefined when it never is. */
  avgSlot: [number | undefined, number | undefined];
}

export interface TradeLotteryView {
  teams: TeamSwing[];
  picks: PickSwing[];
  sims: number;
}

const avgSlot = (dist: readonly number[]): number | undefined => {
  const mass = dist.reduce((s, x) => s + x, 0);
  return mass > 0 ? dist.reduce((s, x, i) => s + x * (i + 1), 0) / mass : undefined;
};

/**
 * The trade's lottery effect for the Trades page (Kyle, Nov 30 2026: "build the lottery effect into trade grades"): both
 * teams' finish before and after, and every 2027 first that is mine now, that I give or that I get, by its original team's
 * finish before and after. Facts beside the grade.
 */
export function tradeLotteryView(input: {
  before: Pick<FinishResult, "teams" | "sims">;
  after: Pick<FinishResult, "teams">;
  myTeamId: string;
  theirTeamId: string;
  /** My firsts in the draft tonight (the snapshot's `picks`). */
  myFirsts: ReadonlyArray<{ from: string; fromTeamId?: string; fromName?: string }>;
  /** The codes of my firsts I send. */
  giveCodes: readonly string[];
  /** Their firsts in the draft I get. */
  getFirsts: ReadonlyArray<{ from: string; fromTeamId?: string; fromName?: string }>;
  year: number;
}): TradeLotteryView {
  const b = new Map(input.before.teams.map((t) => [t.teamId, t]));
  const a = new Map(input.after.teams.map((t) => [t.teamId, t]));
  const swing = (id: string): TeamSwing | undefined => {
    const x = b.get(id);
    const y = a.get(id);
    if (!x || !y) return undefined;
    return { teamId: id, name: x.name, me: id === input.myTeamId, wins: [x.expectedWins, y.expectedWins], playoffs: [x.pPlayoffs, y.pPlayoffs], playIn: [x.pPlayIn, y.pPlayIn], threeBalls: [x.pThreeBalls, y.pThreeBalls], bottomThree: [x.pBottomThree, y.pBottomThree], firstPick: [x.pFirstPick, y.pFirstPick] };
  };
  const teams = [swing(input.myTeamId), swing(input.theirTeamId)].filter((t): t is TeamSwing => t !== undefined);
  const pickRow = (p: { from: string; fromTeamId?: string; fromName?: string }, side: PickSwing["side"]): PickSwing | undefined => {
    const x = p.fromTeamId ? b.get(p.fromTeamId) : undefined;
    const y = p.fromTeamId ? a.get(p.fromTeamId) : undefined;
    if (!x || !y) return undefined;
    return { label: `${input.year} 1st (${p.from})`, side, fromName: p.fromName ?? x.name, inLottery: [x.pLottery, y.pLottery], firstPick: [x.pFirstPick, y.pFirstPick], avgSlot: [avgSlot(x.pickDist), avgSlot(y.pickDist)] };
  };
  const give = new Set(input.giveCodes);
  const picks = [
    ...input.myFirsts.map((p) => pickRow(p, give.has(p.from) ? "you give" : "yours")),
    ...input.getFirsts.map((p) => pickRow(p, "you get")),
  ].filter((p): p is PickSwing => p !== undefined);
  return { teams, picks, sims: input.before.sims };
}

/** "13% → 3%", or the one figure when it does not move. */
export function moved(pair: readonly [number, number], fmt: (x: number) => string = chance): string {
  const [x, y] = pair;
  return fmt(x) === fmt(y) ? fmt(x) : `${fmt(x)} → ${fmt(y)}`;
}

/**
 * The lottery effect in a few lines for an offer alert (Kyle, Nov 30 2026: "build the lottery effect into offer alerts"):
 * my finish, the other team's playoff chance, the firsts that change hands, and my own firsts whose #1 chance moves.
 */
export function lotteryAlertLines(view: TradeLotteryView, ctx: { theirShort: string; version?: number; versions?: number }): string[] {
  const me = view.teams.find((t) => t.me);
  const them = view.teams.find((t) => !t.me);
  const wins = (x: number) => x.toFixed(1);
  const head = ctx.versions && ctx.versions > 1 ? `Lottery effect of version ${ctx.version ?? 1}` : "Lottery effect";
  const lines: string[] = [];
  if (me) lines.push(`${head}: you ${moved(me.wins, wins)} wins · play-in ${moved(me.playIn)} · bottom 3 ${moved(me.bottomThree)} · #1 pick ${moved(me.firstPick)}.`);
  if (them) lines.push(`${ctx.theirShort}: playoffs ${moved(them.playoffs)}, ${moved(them.wins, wins)} wins.`);
  const slot = (x: number | undefined) => (x === undefined ? "" : `, about ${x.toFixed(1)} on average`);
  const moving = view.picks.filter((p) => p.side !== "yours" || Math.abs(p.firstPick[1] - p.firstPick[0]) >= 0.01);
  for (const p of moving) lines.push(`${p.label} (${p.side}): in the lottery ${moved(p.inLottery)}, #1 ${moved(p.firstPick)}${slot(p.avgSlot[1])}.`);
  return lines;
}

/**
 * Many trades against one season (Kyle, Nov 30 2026: "build the lottery effect into the trade ideas"): the season
 * without a trade is played once, every team's μ rebuilt from tonight's rosters the same way a trade's are, and each
 * trade then plays only its own season, on the same seed and runs (so every difference is the trade's).
 */
export function finishReplayer(input: { inputs: FinishInputs; ruleset: Ruleset; c: number; tau: number; sims?: number; seed?: number; alignment?: Alignment }): {
  before: FinishResult;
  after: (trade: FinishTrade) => FinishResult;
  /** The season with some teams' rosters replaced (a call-up, a pickup), on the same draws; every other team as tonight. */
  withRosters: (rosters: Readonly<Record<string, readonly FinishPlayer[]>>) => FinishResult;
} {
  const { inputs } = input;
  const playing = new Map(Object.entries(inputs.playing).map(([d, teams]) => [d, new Set(teams)]));
  const playingOn = (d: string): ReadonlySet<string> => playing.get(d) ?? new Set();
  const muOf = (teamId: string, players: readonly FinishPlayer[]) => {
    const r = inputs.ratios[teamId] ?? 1;
    return inputs.periods.map((p) => (p.dates.length ? teamPeriodMean(input.ruleset, players, p.dates, playingOn) * r : 0));
  };
  const base: Record<string, number[]> = Object.fromEntries(inputs.standings.map((s) => [s.teamId, muOf(s.teamId, inputs.rosters[s.teamId] ?? [])]));
  const common = { c: input.c, tau: input.tau, sims: input.sims ?? 2000, seed: input.seed ?? 20261201, ...(input.alignment ? { alignment: input.alignment } : {}) };
  const teamsWith = (mu: Record<string, number[]>): FinishTeam[] => inputs.standings.map((s) => ({ ...s, mu: mu[s.teamId] ?? inputs.periods.map(() => 0) }));
  const before = simulateFinish({ teams: teamsWith(base), ...common });
  return {
    before,
    after: (trade) => {
      const set = new Set(Object.keys(inputs.rosters).flatMap((k) => inputs.rosters[k]!.map((p) => p.id)));
      if (!trade.aGives.some((id) => set.has(id)) && !trade.bGives.some((id) => set.has(id))) return before; // picks only
      const after = rostersAfterTrade(inputs.rosters, trade);
      return simulateFinish({ teams: teamsWith({ ...base, [trade.a]: muOf(trade.a, after[trade.a] ?? []), [trade.b]: muOf(trade.b, after[trade.b] ?? []) }), ...common });
    },
    withRosters: (rosters) => {
      const ids = Object.keys(rosters);
      if (!ids.length) return before;
      return simulateFinish({ teams: teamsWith({ ...base, ...Object.fromEntries(ids.map((id) => [id, muOf(id, rosters[id]!)])) }), ...common });
    },
  };
}

/**
 * A pick id of the ideas ("pick:2027|1|OKC") → its year, round and original team's code; a protected pick or a swap
 * ("pick:2027|1|OKC~top5~else:none", "pick:2027|1|OKC~swap:ATL", `pick-terms.ts`) → its base pick with `term` set: it
 * may not convey, so it never counts as the pick changing hands.
 */
export function parseIdeaPick(id: string): { year: number; round: number; from: string; term?: "protected" | "swap" } | undefined {
  const m = /^pick:(\d{4})\|([12])\|([A-Z]{2,4})(~.*)?$/.exec(id);
  if (!m) return undefined;
  const base = { year: Number(m[1]), round: Number(m[2]), from: m[3]! };
  return m[4] ? { ...base, term: m[4].startsWith("~swap:") ? "swap" : "protected" } : base;
}

/** The lottery effect in one line for an idea's card: mine, then theirs. */
export function lotteryIdeaLine(view: TradeLotteryView, theirShort: string): string {
  const me = view.teams.find((t) => t.me);
  const them = view.teams.find((t) => !t.me);
  const parts: string[] = [];
  if (me) parts.push(`you ${moved(me.wins, (x) => x.toFixed(1))} wins, play-in ${moved(me.playIn)}, bottom 3 ${moved(me.bottomThree)}, #1 pick ${moved(me.firstPick)}`);
  if (them) parts.push(`${theirShort} playoffs ${moved(them.playoffs)}`);
  for (const p of view.picks.filter((x) => x.side !== "yours")) parts.push(`${p.label} (${p.side}) #1 ${moved(p.firstPick)}`);
  return parts.join(" · ");
}
