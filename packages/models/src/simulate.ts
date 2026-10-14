/**
 * Seeded Monte Carlo over player outcomes: lineup totals and matchup win probability.
 * Each player's points are Normal(mean, sd) given he plays (ATMFL's shape study found Normal as good
 * as empirical shapes for win probability), times a Bernoulli(pPlay). Same seed = same numbers.
 */
import { seedFromString, seededRandom } from "@fa/core";

export interface SimPlayer {
  id: string;
  meanIfPlays: number;
  sdIfPlays: number;
  pPlay: number;
}

// seededRandom / seedFromString moved to @fa/core (random.ts) so @fa/decisions and the web bundle can draw
// the same common random numbers without this package; re-exported here unchanged.
export { seedFromString, seededRandom };

function normal(rand: () => number): number {
  // Box-Muller
  let u = 0;
  while (u === 0) u = rand();
  const v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Draws of each player's points: draws[i][p]. Points are floored at the league's realistic minimum. */
export function drawPlayers(players: readonly SimPlayer[], draws: number, seed: number, floor = -5): Float64Array[] {
  const rand = seededRandom(seed);
  const out: Float64Array[] = [];
  for (let i = 0; i < draws; i++) {
    const row = new Float64Array(players.length);
    for (let p = 0; p < players.length; p++) {
      const pl = players[p]!;
      const plays = rand() < pl.pPlay;
      row[p] = plays ? Math.max(floor, pl.meanIfPlays + pl.sdIfPlays * normal(rand)) : 0;
    }
    out.push(row);
  }
  return out;
}

export interface Distribution {
  mean: number;
  sd: number;
  p10: number;
  p50: number;
  p90: number;
}

export function summarize(values: ArrayLike<number>): Distribution {
  const xs = Array.from(values).sort((a, b) => a - b);
  const n = xs.length;
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, n - 1));
  const q = (p: number) => xs[Math.min(n - 1, Math.floor(p * n))]!;
  return { mean, sd, p10: q(0.1), p50: q(0.5), p90: q(0.9) };
}

/** Distribution of a fixed lineup's total. */
export function lineupTotal(starters: readonly SimPlayer[], draws: number, seed: number): { total: Distribution; samples: Float64Array } {
  const rows = drawPlayers(starters, draws, seed);
  const samples = new Float64Array(draws);
  rows.forEach((r, i) => {
    let t = 0;
    for (let p = 0; p < r.length; p++) t += r[p]!;
    samples[i] = t;
  });
  return { total: summarize(samples), samples };
}

/** P(my total > opponent total), both simulated independently with their own seeds. Ties count half. */
export function winProbability(mine: Float64Array, theirs: Float64Array): number {
  const n = Math.min(mine.length, theirs.length);
  let w = 0;
  for (let i = 0; i < n; i++) w += mine[i]! > theirs[i]! ? 1 : mine[i]! === theirs[i]! ? 0.5 : 0;
  return w / n;
}
