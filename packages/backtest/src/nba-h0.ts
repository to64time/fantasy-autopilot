/**
 * H0, the NBA study harness after the November 2026 audit (AUDIT-2026-11.md §4.2, §4.5; docs/NBA-MODEL.md → "H0").
 * Every daily study from H0 on uses these pieces:
 *   - the frozen holdout (`NBA_HOLDOUT`, `guardHoldout`): the 2026-27 season is scored once, after its regular season,
 *     for every shipped version together, and never tuned on;
 *   - the league-like lineup metric (`leagueLineupStudy`): 30 rosters of 15 drafted each month, only players with a game
 *     tonight can start, an empty slot scores 0. The older 13-of-tonight's-players rosters inflated lineup gains about
 *     2.5× (methodology F1);
 *   - standard errors clustered two ways (`twoWayClusteredSe`): by game day and by player (or roster), since the same
 *     players recur on every day;
 *   - the band comparison with those errors (`bandComparison`);
 *   - the multiplicity ledger (`docs/backtest/ledger.json`, `zBar`): every comparison made on a test season is counted,
 *     and the bar a new comparison must clear rises with the count.
 * The burn-in season (2023 folded, never scored) and the per-season tables (`PassResult.bySeason`) live in the tools and
 * `runPass`; the season-boundary and first-game fixes (BUG-099, BUG-145) in `buildNbaDays`.
 */
import { seededRandom } from "@fa/core";
import { type DailyPlayer, planDailyLineup } from "@fa/planner";
import type { Ruleset } from "@fa/rules";
import { type DayDetail, DECISION_BAND, type NbaVariant, clusteredMeanSe, positionTokensOf } from "./nba";

// ---------------------------------------------------------------------------------------------------------------------
// The holdout

/**
 * The 2026-27 NBA season (season 2027 in the box files) is the holdout. It is scored once, after its regular season ends,
 * with `final`, and each such run is recorded in the ledger. Its first weeks were already looked at in the audit's live
 * check (§4.3: the early-season over-projection D1 studies), so for D1 the holdout is clean only past those weeks.
 */
export const NBA_HOLDOUT = { season: 2027, opensOn: "2027-04-20" } as const;

export class HoldoutError extends Error {}

/** Refuse to score a held-out season unless this is the one final run, after the season. */
export function guardHoldout(scored: readonly number[], opts: { final?: boolean; today?: string } = {}): void {
  if (!scored.includes(NBA_HOLDOUT.season)) return;
  if (!opts.final) {
    throw new HoldoutError(`season ${NBA_HOLDOUT.season} is the frozen holdout (H0): it is scored once, after its regular season, with --final-holdout, and never tuned on`);
  }
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  if (today < NBA_HOLDOUT.opensOn) {
    throw new HoldoutError(`the ${NBA_HOLDOUT.season} holdout opens on ${NBA_HOLDOUT.opensOn}, after the regular season (today ${today})`);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Two-way clustered standard errors

export interface TwoWaySe {
  mean: number;
  /** Cameron-Gelbach-Miller: V(a) + V(b) − V(a ∩ b), each CR1; the larger one-way variance when that is negative. */
  se: number;
  seA: number;
  seB: number;
  clustersA: number;
  clustersB: number;
}

/** The standard error of a mean with rows clustered two ways (a game day and a player, say). */
export function twoWayClusteredSe(values: readonly number[], a: readonly (string | number)[], b: readonly (string | number)[]): TwoWaySe {
  const ca = clusteredMeanSe(values, a);
  const cb = clusteredMeanSe(values, b);
  const cab = clusteredMeanSe(values, values.map((_, i) => `${a[i]}\u0000${b[i]}`));
  const va = ca.se ** 2;
  const vb = cb.se ** 2;
  const vab = cab.se ** 2;
  let v = va + vb - vab;
  if (!(v > 0)) v = Math.max(va, vb);
  return { mean: ca.mean, se: Math.sqrt(v), seA: ca.se, seB: cb.se, clustersA: ca.clusters, clustersB: cb.clusters };
}

// ---------------------------------------------------------------------------------------------------------------------
// The band comparison

type DetailPlayer = DayDetail["players"][number];

export interface BandRow {
  gameDate: string;
  season: number;
  athleteId: string;
  teamGame?: number;
  actual: number;
  /** Per variant: E[points | plays]. */
  predicted: number[];
}

/**
 * The decision band's rows from a pass's details: played, the live baseline's mean of his last 15 games at 15 or more,
 * and a projection from every variant (the rows `runPass` scores as the band, audit BUG-035).
 */
export function bandRows(details: readonly DayDetail[], filter?: (p: DetailPlayer, day: DayDetail) => boolean): BandRow[] {
  const out: BandRow[] = [];
  for (const d of details) {
    for (const p of d.players) {
      if (!p.played || p.v0Weight < DECISION_BAND || p.expected.some((e) => e === undefined)) continue;
      if (filter && !filter(p, d)) continue;
      out.push({ gameDate: d.gameDate, season: d.season, athleteId: p.athleteId, teamGame: p.teamGame, actual: p.points, predicted: p.expected as number[] });
    }
  }
  return out;
}

export interface BandComparison {
  n: number;
  days: number;
  players: number;
  /** Per variant: bias (predicted − actual) and RMSE, the bias with its two-way SE. */
  variants: Array<{ bias: TwoWaySe; rmse: number }>;
  /** Per variant: its squared error minus the reference's, mean and two-way SE (negative = better than the reference). */
  mseVsReference: TwoWaySe[];
}

/** Bias, RMSE and the paired squared-error difference against variant `reference`, clustered by day and player. */
export function bandComparison(rows: readonly BandRow[], reference = 0): BandComparison {
  const days = rows.map((r) => r.gameDate);
  const players = rows.map((r) => r.athleteId);
  const k = rows[0]?.predicted.length ?? 0;
  const variants = Array.from({ length: k }, (_, i) => {
    const err = rows.map((r) => r.predicted[i]! - r.actual);
    return { bias: twoWayClusteredSe(err, days, players), rmse: Math.sqrt(err.reduce((s, e) => s + e * e, 0) / (err.length || NaN)) };
  });
  const mseVsReference = Array.from({ length: k }, (_, i) =>
    twoWayClusteredSe(rows.map((r) => (r.predicted[i]! - r.actual) ** 2 - (r.predicted[reference]! - r.actual) ** 2), days, players),
  );
  return { n: rows.length, days: new Set(days).size, players: new Set(players).size, variants, mseVsReference };
}

// ---------------------------------------------------------------------------------------------------------------------
// The league-like lineup study

/**
 * Fantrax's position eligibility by ESPN position, counted on the league's players read from Fantrax in November 2026
 * (the latest `fantrax-roster` read of 16 teams and the free-agent pool; 350 matched to ESPN by name). ESPN lists one
 * position (G, F or C); Fantrax makes many players eligible at two ("G,F", "F,C"), which is what lets a real roster fill
 * its six slots on a thin night. Each player gets one draw from his ESPN position's row, fixed by his id.
 */
export const FANTRAX_ELIGIBILITY: Record<"G" | "F" | "C", ReadonlyArray<readonly [string, number]>> = {
  G: [["G", 109], ["G,F", 45], ["F", 13]],
  F: [["F", 75], ["F,C", 28], ["G,F", 15], ["C", 8], ["G", 3]],
  C: [["C", 43], ["F,C", 8], ["F", 1]],
};

function hashUnit(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return seededRandom(h >>> 0)();
}

/** A Fantrax-like eligibility for a player from his ESPN position: one draw from `FANTRAX_ELIGIBILITY`, fixed by his id and the seed. */
export function fantraxLikePosition(athleteId: string, espnPosition: string, seed = 0): string {
  const tokens = positionTokensOf(espnPosition);
  const group = (GROUP_OF[tokens[0] ?? ""] ?? "F") as "G" | "F" | "C";
  const row = FANTRAX_ELIGIBILITY[group];
  const total = row.reduce((s, [, n]) => s + n, 0);
  let u = hashUnit(`${seed}|${athleteId}`) * total;
  for (const [pos, n] of row) {
    u -= n;
    if (u < 0) return pos;
  }
  return row[0]![0];
}

export interface LeagueLineupOptions {
  /** Teams in the league (The Dynasty Association: 30). */
  teams?: number;
  /** Players a roster can start from: the ruleset's starters + bench (Hawks: 6 + 9 = 15). */
  size?: number;
  /** Independent leagues drafted per window, each with its own noise on the draft values. */
  leagues?: number;
  /** The draft values' noise: value × exp(noise × z), z standard normal (two managers never rank alike). */
  noise?: number;
  /** Players a roster must carry by group (G, F, C) when the draft ends. */
  needs?: { G: number; F: number; C: number };
  seed?: number;
  /** Score only these roster-days' days (D1: a season's first 20 team games). The draft still uses the whole window. */
  dayFilter?: (day: DayDetail) => boolean;
  /** Positions: Fantrax-like eligibility drawn from `FANTRAX_ELIGIBILITY` (default) or ESPN's single position. */
  eligibility?: "fantrax-like" | "espn";
  /** Extra paired comparisons [with, without] by variant index, on the same roster-days (a layer's worth). */
  pairs?: ReadonlyArray<readonly [number, number]>;
}

export interface LeagueLineupStudy {
  teams: number;
  size: number;
  leagues: number;
  rosterDays: number;
  /** Mean realized points per roster-day per variant, and the oracle (tonight's actual points known). */
  realized: number[];
  oracle: number;
  /** Paired difference against variant 0: mean and SE clustered by game day and by roster. */
  vsFirst: TwoWaySe[];
  /** The `pairs` asked for, in order: variant `with` minus variant `without`, clustered the same way. */
  pairs: TwoWaySe[];
  /** Mean players with a game tonight per roster-day, and the share of roster-days that cannot fill every slot. */
  withGame: number;
  unfillable: number;
  bySeason: Array<{ season: number; rosterDays: number; realized: number[]; vsFirst: TwoWaySe[] }>;
  byMonth: Array<{ month: string; rosterDays: number; realized: number[] }>;
}

interface Drafted {
  athleteId: string;
  groups: Set<"G" | "F" | "C">;
}

const GROUP_OF: Record<string, "G" | "F" | "C"> = { PG: "G", SG: "G", G: "G", SF: "F", PF: "F", F: "F", C: "C" };

function groupsOf(position: string): Set<"G" | "F" | "C"> {
  const g = new Set<"G" | "F" | "C">();
  for (const t of positionTokensOf(position)) if (GROUP_OF[t]) g.add(GROUP_OF[t]!);
  if (!g.size) g.add("F");
  return g;
}

function normal(rnd: () => number): number {
  const u = Math.max(rnd(), 1e-12);
  const v = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/**
 * A snake draft of `teams` rosters of `size` from `pool` (best value first), each roster ending with at least `needs` by
 * group: when a roster's picks left equal its unmet needs, it takes the best player who fills one.
 */
export function snakeDraft(pool: ReadonlyArray<{ athleteId: string; position: string; value: number }>, teams: number, size: number, needs: { G: number; F: number; C: number }): Drafted[][] {
  const order = [...pool].sort((x, y) => y.value - x.value || x.athleteId.localeCompare(y.athleteId)).map((p) => ({ athleteId: p.athleteId, groups: groupsOf(p.position) }));
  const taken = new Array<boolean>(order.length).fill(false);
  const rosters: Drafted[][] = Array.from({ length: teams }, () => []);
  const unmet = (r: Drafted[]) => {
    const have = { G: 0, F: 0, C: 0 };
    for (const p of r) for (const g of p.groups) have[g] += 1;
    return (["G", "F", "C"] as const).filter((g) => have[g] < needs[g]).map((g) => [g, needs[g] - have[g]] as const);
  };
  for (let round = 0; round < size; round++) {
    for (let k = 0; k < teams; k++) {
      const t = round % 2 === 0 ? k : teams - 1 - k;
      const r = rosters[t]!;
      const open = unmet(r);
      const openCount = open.reduce((s, [, n]) => s + n, 0);
      const mustFill = size - r.length <= openCount;
      let pick = -1;
      for (let i = 0; i < order.length; i++) {
        if (taken[i]) continue;
        if (mustFill && !open.some(([g]) => order[i]!.groups.has(g))) continue;
        pick = i;
        break;
      }
      if (pick < 0) pick = taken.findIndex((x) => !x);
      if (pick < 0) return rosters;
      taken[pick] = true;
      r.push(order[pick]!);
    }
  }
  return rosters;
}

/**
 * The lineup study on league-like rosters (H0's primary lineup metric). The test days are cut into windows, one per
 * calendar month; for each window and each of `leagues` leagues, `teams` rosters are drafted from the players who appear
 * in the window, by the live baseline's value on the day each first appears (the mean of his last 15 games, before that
 * day's game) with noise. Each day, a roster's players with a game tonight are its candidates; every variant sets its best
 * lineup by expected points × P(plays) and scores what those starters actually made. An empty slot scores 0.
 */
export function leagueLineupStudy(ruleset: Ruleset, details: readonly DayDetail[], variants: readonly NbaVariant[], opts: LeagueLineupOptions = {}): LeagueLineupStudy {
  const teams = opts.teams ?? 30;
  const size = opts.size ?? ruleset.roster.starters.reduce((s, x) => s + x.count, 0) + ruleset.roster.bench;
  const leagues = opts.leagues ?? 4;
  const noise = opts.noise ?? 0.3;
  const needs = opts.needs ?? { G: 4, F: 4, C: 2 };
  const seed = opts.seed ?? 20261119;
  const slots = ruleset.roster.starters.reduce((s, x) => s + x.count, 0);
  const positionOf = (athleteId: string, espn: string) => (opts.eligibility === "espn" ? espn : fantraxLikePosition(athleteId, espn, seed));
  const pairs = opts.pairs ?? [];
  const pairDiffs: number[][] = pairs.map(() => []);

  const windows = new Map<string, DayDetail[]>();
  for (const d of details) {
    const key = `${d.season}|${d.gameDate.slice(0, 7)}`;
    (windows.get(key) ?? windows.set(key, []).get(key)!).push(d);
  }
  const diffs: number[][] = variants.map(() => []);
  const diffDay: string[] = [];
  const diffRoster: string[] = [];
  const diffSeason: number[] = [];
  const sums = variants.map(() => 0);
  let oracleSum = 0;
  let rosterDays = 0;
  let withGame = 0;
  let unfillable = 0;
  const byMonth = new Map<string, { rosterDays: number; sums: number[] }>();
  const seasonSums = new Map<number, { rosterDays: number; sums: number[] }>();

  let w = 0;
  for (const [key, wDays] of [...windows.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    w += 1;
    const firstSeen = new Map<string, { position: string; value: number }>();
    for (const d of wDays) for (const p of d.players) if (!firstSeen.has(p.athleteId)) firstSeen.set(p.athleteId, { position: positionOf(p.athleteId, p.position), value: p.v0Weight });
    const ids = [...firstSeen.keys()].sort();
    for (let L = 0; L < leagues; L++) {
      const rnd = seededRandom(seed + w * 1009 + L * 7919);
      const pool = ids.map((id) => ({ athleteId: id, position: firstSeen.get(id)!.position, value: firstSeen.get(id)!.value * Math.exp(noise * normal(rnd)) }));
      const rosters = snakeDraft(pool, teams, size, needs);
      for (const d of wDays) {
        if (opts.dayFilter && !opts.dayFilter(d)) continue;
        const tonight = new Map(d.players.map((p) => [p.athleteId, p]));
        const month = d.gameDate.slice(0, 7);
        const m = byMonth.get(month) ?? byMonth.set(month, { rosterDays: 0, sums: variants.map(() => 0) }).get(month)!;
        const ss = seasonSums.get(d.season) ?? seasonSums.set(d.season, { rosterDays: 0, sums: variants.map(() => 0) }).get(d.season)!;
        rosters.forEach((roster, t) => {
          const playing = roster.map((r) => tonight.get(r.athleteId)).filter((p): p is DetailPlayer => !!p);
          if (!playing.length) return;
          const realizedOf = (expectedOf: (p: DetailPlayer) => number) => {
            const players: DailyPlayer[] = playing.map((p) => ({ id: p.athleteId, name: p.athleteId, positions: positionTokensOf(firstSeen.get(p.athleteId)!.position), currentSlot: "BN", expected: expectedOf(p), note: "" }));
            const plan = planDailyLineup(ruleset, players);
            return { points: plan.starters.reduce((s, st) => s + (tonight.get(st.player.id)?.points ?? 0), 0), starters: plan.starters.length };
          };
          const oracle = realizedOf((p) => p.points);
          // Fillability by eligibility alone: every player worth the same, so the search fills every slot it can (with the
          // real points, the search leaves a slot empty rather than fill it with a 0, a tie it breaks by fewer moves).
          const fill = realizedOf(() => 1);
          const got = variants.map((_, i) => realizedOf((p) => (p.expected[i] ?? 0) * p.pPlay[i]!).points);
          rosterDays += 1;
          oracleSum += oracle.points;
          withGame += playing.length;
          if (fill.starters < slots) unfillable += 1;
          m.rosterDays += 1;
          ss.rosterDays += 1;
          got.forEach((g, i) => {
            sums[i]! += g;
            m.sums[i]! += g;
            ss.sums[i]! += g;
            diffs[i]!.push(g - got[0]!);
          });
          pairs.forEach(([a, b], k) => pairDiffs[k]!.push(got[a]! - got[b]!));
          diffDay.push(d.gameDate);
          diffRoster.push(`${key}|${L}|${t}`);
          diffSeason.push(d.season);
        });
      }
    }
  }
  const vs = (filter?: (i: number) => boolean, of: number[][] = diffs) =>
    of.map((dv) => {
      const idx = dv.map((_, i) => i).filter((i) => !filter || filter(i));
      return twoWayClusteredSe(idx.map((i) => dv[i]!), idx.map((i) => diffDay[i]!), idx.map((i) => diffRoster[i]!));
    });
  return {
    teams,
    size,
    leagues,
    rosterDays,
    realized: sums.map((s) => s / rosterDays),
    oracle: oracleSum / rosterDays,
    vsFirst: vs(),
    pairs: vs(undefined, pairDiffs),
    withGame: withGame / rosterDays,
    unfillable: unfillable / rosterDays,
    bySeason: [...seasonSums.entries()].sort(([a], [b]) => a - b).map(([season, x]) => ({ season, rosterDays: x.rosterDays, realized: x.sums.map((s) => s / x.rosterDays), vsFirst: vs((i) => diffSeason[i] === season) })),
    byMonth: [...byMonth.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, x]) => ({ month, rosterDays: x.rosterDays, realized: x.sums.map((s) => s / x.rosterDays) })),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The multiplicity ledger

export interface LedgerLook {
  /** When the comparisons were scored (Pacific date). */
  date: string;
  study: string;
  /** How many comparisons were scored against the season (each candidate or rule counts once). */
  comparisons: number;
  /** The hypothesis came from looking at this season itself (forking paths). */
  suggestedBySeason?: boolean;
  note?: string;
}

export interface MultiplicityLedger {
  about: string;
  seasons: Record<string, { role: "train" | "test" | "holdout"; looks: LedgerLook[] }>;
  /**
   * The dynasty layer's test set (docs/NBA-DYNASTY.md): origins 2018-2025 with outcomes through 2026, shared by the
   * aging-curve studies (A, A-2, C, Y1). Its gates are not z-tests, so it sets no bar; the count says how often it was used.
   */
  dynasty?: { role: "test"; origins: [number, number]; about: string; looks: LedgerLook[] };
}

/** Comparisons made on a season so far. */
export function looksOn(ledger: MultiplicityLedger, season: number): number {
  return (ledger.seasons[String(season)]?.looks ?? []).reduce((s, l) => s + l.comparisons, 0);
}

/** The standard normal quantile (Acklam's rational approximation, |error| < 1.2e-9). */
export function normalQuantile(p: number): number {
  if (!(p > 0 && p < 1)) return p === 0 ? -Infinity : p === 1 ? Infinity : NaN;
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const lo = 0.02425;
  if (p < lo) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) / ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1);
  }
  if (p > 1 - lo) return -normalQuantile(1 - p);
  const q = p - 0.5;
  const r = q * q;
  return ((((((a[0]! * r + a[1]!) * r + a[2]!) * r + a[3]!) * r + a[4]!) * r + a[5]!) * q) / (((((b[0]! * r + b[1]!) * r + b[2]!) * r + b[3]!) * r + b[4]!) * r + 1);
}

/**
 * The z a new comparison on `season` must clear, one-sided 5% with Bonferroni over every comparison the season has served,
 * the new ones included; never below 3 once the season has served more than 10 (the methodology review's rule).
 */
export function zBar(ledger: MultiplicityLedger, season: number, adding: number): { looks: number; z: number } {
  const looks = looksOn(ledger, season) + adding;
  const z = normalQuantile(1 - 0.05 / Math.max(1, looks));
  return { looks, z: looks > 10 ? Math.max(3, z) : z };
}
