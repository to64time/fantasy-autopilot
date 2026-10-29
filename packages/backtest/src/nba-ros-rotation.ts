/**
 * Round 6 (docs/NBA-MODEL.md → Round 6): the rest-of-season P(plays) of the returned rotation players alone (round 5's
 * `rotation` subset). The candidates are `rosPlayRate` under different `rosRotation` blocks, so every other sample
 * keeps the live number; the gate is the rotation MSE and its paired gain, with the standard error clustered by player.
 */
import { returnedRotation } from "@fa/models";
import { type RosReturnSample, type RosRuleScore, scoreRosRule } from "./nba-ros-return";

/** Round 5's rotation definition, which round 6 keeps: 3+ flags before the gap, played at 0.8 or more. */
export const ROTATION_MIN_BEFORE = 3;
export const ROTATION_SHARE = 0.8;

const round3 = (x: number) => Math.round(x * 1000) / 1000;

/** The rule scored on the rotation samples alone: its `returned` block is the rotation, `byBucket` the rotation's. */
export function scoreRotation(samples: readonly RosReturnSample[], name: string, rule: (flags: readonly boolean[]) => number): RosRuleScore {
  return scoreRosRule(samples.filter((s) => s.rotation), name, rule);
}

/** B1's weight: the grid 0.05 … 1.00 point with the lowest rotation MSE of (1 − w) × live + w × S. */
export function fitBlendWeight(samples: readonly RosReturnSample[], live: (flags: readonly boolean[]) => number, absence: number): { weight: number; grid: Array<{ weight: number; mse: number }> } {
  const rows = samples
    .filter((s) => s.rotation)
    .map((s) => ({ l: live(s.flags), share: returnedRotation(s.flags, absence, ROTATION_MIN_BEFORE, ROTATION_SHARE)?.share, target: s.target }));
  const grid = Array.from({ length: 20 }, (_, i) => round3(0.05 * (i + 1))).map((weight) => {
    let se = 0;
    for (const r of rows) {
      const p = r.share === undefined ? r.l : (1 - weight) * r.l + weight * r.share;
      se += (p - r.target) ** 2;
    }
    return { weight, mse: se / rows.length };
  });
  const best = grid.reduce((a, b) => (b.mse < a.mse ? b : a));
  return { weight: best.weight, grid };
}

/** B2's offsets: per bucket the mean of realized − live on the rotation samples, `pseudo` samples toward 0. */
export function fitRotationOffsets(liveRotation: RosRuleScore, pseudo = 10): number[] {
  return liveRotation.byBucket.map((b) => (b.n ? round3(((b.realized - b.predicted) * b.n) / (b.n + pseudo)) : 0));
}

/** The paired gain on the rotation samples: mean of (a's squared error − b's), its standard error clustered by player. */
export function pairedGain(
  samples: readonly RosReturnSample[],
  a: (flags: readonly boolean[]) => number,
  b: (flags: readonly boolean[]) => number,
): { n: number; players: number; gain: number; se: number; z: number } {
  const rows = samples.filter((s) => s.rotation).map((s) => ({ athlete: s.athlete, d: (a(s.flags) - s.target) ** 2 - (b(s.flags) - s.target) ** 2 }));
  const n = rows.length;
  const gain = rows.reduce((t, r) => t + r.d, 0) / n;
  const byPlayer = new Map<string, number>();
  for (const r of rows) byPlayer.set(r.athlete, (byPlayer.get(r.athlete) ?? 0) + (r.d - gain));
  const g = byPlayer.size;
  let ss = 0;
  for (const v of byPlayer.values()) ss += v * v;
  // CR1: the cluster-robust variance of a mean with the G / (G − 1) small-sample factor.
  const se = g > 1 ? Math.sqrt((ss * g) / (g - 1)) / n : NaN;
  return { n, players: g, gain, se, z: gain / se };
}

