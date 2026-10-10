/**
 * Usage layer: a player's recent per-game stat rates, shrunk toward his position's prior, give a
 * projected stat line for the next game. Pure arithmetic on facts that existed before the game.
 */
import type { StatLine } from "@fa/core";
import type { FantasyPosition } from "@fa/players";
import type { PlayerWeekFact } from "./facts";

export const USAGE_STATS: Record<FantasyPosition, readonly string[]> = {
  QB: ["pass_att", "pass_cmp", "pass_yd", "pass_td", "pass_int", "pass_2pt", "rush_att", "rush_yd", "rush_td", "rush_2pt", "fum_lost"],
  RB: ["rush_att", "rush_yd", "rush_td", "rush_2pt", "targets", "rec", "rec_yd", "rec_td", "rec_2pt", "fum_lost", "ret_td"],
  WR: ["rush_att", "rush_yd", "rush_td", "targets", "rec", "rec_yd", "rec_td", "rec_2pt", "fum_lost", "ret_td"],
  TE: ["targets", "rec", "rec_yd", "rec_td", "rec_2pt", "fum_lost"],
  K: ["fg_made_0_19", "fg_made_20_29", "fg_made_30_39", "fg_made_40_49", "fg_made_50_59", "fg_made_60p", "fg_missed_0_19", "fg_missed_20_29", "fg_missed_30_39", "fg_missed_40_49", "fg_missed_50_59", "fg_missed_60p", "pat_made", "pat_missed"],
  DEF: ["def_sack", "def_int", "def_fum_rec", "def_td", "def_safety", "def_block_kick", "def_st_td", "def_2pt_ret", "def_pts_allowed"],
};

export interface UsageParams {
  /** Exponential half-life in games for the player's own history. */
  halfLifeGames: number;
  /** Prior strength: the position mean counts as this many games. */
  priorGames: number;
  /** At most this many past games are used. */
  maxGames: number;
}

export const DEFAULT_USAGE: UsageParams = { halfLifeGames: 4, priorGames: 3, maxGames: 10 };

/** Position prior: mean per-game stat line among players who played, from earlier seasons. */
export function positionPriors(facts: readonly PlayerWeekFact[]): Record<FantasyPosition, StatLine> {
  const sums: Record<string, Record<string, number>> = {};
  const n: Record<string, number> = {};
  for (const f of facts) {
    if (!f.played) continue;
    // Only players with a meaningful role count toward the prior (otherwise bench bodies drag it to zero).
    if (!hasRole(f)) continue;
    const s = (sums[f.position] ??= {});
    for (const k of USAGE_STATS[f.position]) s[k] = (s[k] ?? 0) + (f.stats[k] ?? 0);
    n[f.position] = (n[f.position] ?? 0) + 1;
  }
  const out = {} as Record<FantasyPosition, StatLine>;
  for (const pos of Object.keys(USAGE_STATS) as FantasyPosition[]) {
    const s = sums[pos] ?? {};
    const c = n[pos] ?? 1;
    out[pos] = Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v / c]));
  }
  return out;
}

function hasRole(f: PlayerWeekFact): boolean {
  const s = f.stats;
  switch (f.position) {
    case "QB": return (s.pass_att ?? 0) >= 10;
    case "RB": return (s.rush_att ?? 0) + (s.targets ?? 0) >= 5;
    case "WR":
    case "TE": return (s.targets ?? 0) >= 2;
    case "K": return (s.fg_made_0_19 ?? 0) + (s.fg_made_20_29 ?? 0) + (s.fg_made_30_39 ?? 0) + (s.fg_made_40_49 ?? 0) + (s.fg_made_50_59 ?? 0) + (s.pat_made ?? 0) > 0;
    case "DEF": return true;
  }
}

/**
 * Projected per-game stat line from the player's past games (most recent first) and the prior.
 * Weighted mean with exponential decay, prior worth `priorGames` games.
 */
export function usageProjection(position: FantasyPosition, past: readonly PlayerWeekFact[], prior: StatLine, p: UsageParams = DEFAULT_USAGE): { stats: StatLine; games: number; weight: number } {
  const games = past.filter((f) => f.played).slice(0, p.maxGames);
  const decay = Math.pow(0.5, 1 / p.halfLifeGames);
  const acc: Record<string, number> = {};
  let wsum = 0;
  games.forEach((g, i) => {
    const w = Math.pow(decay, i);
    wsum += w;
    for (const k of USAGE_STATS[position]) acc[k] = (acc[k] ?? 0) + w * (g.stats[k] ?? 0);
  });
  const stats: Record<string, number> = {};
  for (const k of USAGE_STATS[position]) {
    const own = acc[k] ?? 0;
    stats[k] = (own + p.priorGames * (prior[k] ?? 0)) / (wsum + p.priorGames);
  }
  return { stats, games: games.length, weight: wsum / (wsum + p.priorGames) };
}
