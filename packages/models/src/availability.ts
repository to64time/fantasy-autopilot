/**
 * Probability of playing from the final injury report, fitted on earlier seasons:
 * P(played | status, tier). "" (no tag) is not 1: surprise inactives happen, and far more so for
 * players ranked outside the startable range, who are often healthy scratches. Tier = rank within
 * the startable range for the position ("start") or deeper ("deep").
 */
import type { GameStatus } from "@fa/ingest";
import type { FantasyPosition } from "@fa/players";

export type Tier = "start" | "deep";
export type PlayRates = Record<Tier, Record<GameStatus, number>>;

export const DEFAULT_PLAY_RATES: PlayRates = {
  start: { "": 0.97, Q: 0.72, D: 0.1, O: 0 },
  deep: { "": 0.8, Q: 0.5, D: 0.05, O: 0 },
};

/** Startable range per position in a 12-team league with this lineup (QB, 2RB, 2WR, TE, 2 flex, K, DEF). */
export const STARTABLE_RANK: Record<FantasyPosition, number> = { QB: 14, RB: 36, WR: 42, TE: 14, K: 14, DEF: 14 };

export function tierOf(position: FantasyPosition, rank: number): Tier {
  return rank <= STARTABLE_RANK[position] ? "start" : "deep";
}

export function fitPlayRates(samples: Iterable<{ status: GameStatus; tier: Tier; played: boolean }>): PlayRates {
  const n: Record<string, number> = {};
  const k: Record<string, number> = {};
  for (const s of samples) {
    const key = `${s.tier}|${s.status}`;
    n[key] = (n[key] ?? 0) + 1;
    if (s.played) k[key] = (k[key] ?? 0) + 1;
  }
  const rate = (tier: Tier, st: GameStatus) => {
    const key = `${tier}|${st}`;
    const prior = DEFAULT_PLAY_RATES[tier][st];
    // Shrink toward the default with 20 pseudo-observations.
    return ((k[key] ?? 0) + 20 * prior) / ((n[key] ?? 0) + 20);
  };
  const out = {} as PlayRates;
  for (const tier of ["start", "deep"] as Tier[]) {
    out[tier] = { "": rate(tier, ""), Q: rate(tier, "Q"), D: rate(tier, "D"), O: 0 };
  }
  return out;
}

export function playProbability(rates: PlayRates, position: FantasyPosition, rank: number | undefined, status: GameStatus): number {
  const tier = rank === undefined ? "deep" : tierOf(position, rank);
  return rates[tier][status];
}
