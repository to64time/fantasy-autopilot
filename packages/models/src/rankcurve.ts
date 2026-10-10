/**
 * Consensus-rank layer: what a player ranked r at his position scores on average. Fit on earlier
 * seasons (unconditional on playing, so a rank carries its own injury/bust risk), smoothed to be
 * non-increasing in rank.
 */
import type { FantasyPosition } from "@fa/players";

export interface RankCurve {
  /** points[r-1] = expected points for rank r (1-based); beyond the array, the last value decays. */
  points: number[];
  n: number[];
}

export type RankCurves = Record<FantasyPosition, RankCurve>;

export function fitRankCurves(samples: Iterable<{ position: FantasyPosition; rank: number; points: number }>, maxRank = 80): RankCurves {
  const sums: Record<string, number[]> = {};
  const counts: Record<string, number[]> = {};
  for (const s of samples) {
    const r = Math.round(s.rank);
    if (r < 1 || r > maxRank) continue;
    const a = (sums[s.position] ??= new Array(maxRank).fill(0));
    const c = (counts[s.position] ??= new Array(maxRank).fill(0));
    a[r - 1] = (a[r - 1] ?? 0) + s.points;
    c[r - 1] = (c[r - 1] ?? 0) + 1;
  }
  const out = {} as RankCurves;
  for (const pos of ["QB", "RB", "WR", "TE", "K", "DEF"] as FantasyPosition[]) {
    const a = sums[pos] ?? new Array(maxRank).fill(0);
    const c = counts[pos] ?? new Array(maxRank).fill(0);
    // Kernel-smooth over neighbouring ranks (±2), then enforce monotone non-increasing by pool-adjacent-violators.
    const raw: number[] = [];
    for (let i = 0; i < maxRank; i++) {
      let s = 0;
      let n = 0;
      for (let j = Math.max(0, i - 2); j <= Math.min(maxRank - 1, i + 2); j++) {
        const w = 1 / (1 + Math.abs(i - j));
        s += w * a[j]!;
        n += w * c[j]!;
      }
      raw.push(n > 0 ? s / n : 0);
    }
    out[pos] = { points: pava(raw, c), n: c };
  }
  return out;
}

/** Pool-adjacent-violators for a non-increasing fit. */
function pava(values: number[], weights: number[]): number[] {
  const blocks: Array<{ v: number; w: number; len: number }> = [];
  for (let i = 0; i < values.length; i++) {
    blocks.push({ v: values[i]!, w: Math.max(weights[i]!, 1e-9), len: 1 });
    while (blocks.length > 1 && blocks[blocks.length - 2]!.v < blocks[blocks.length - 1]!.v) {
      const b = blocks.pop()!;
      const a = blocks.pop()!;
      blocks.push({ v: (a.v * a.w + b.v * b.w) / (a.w + b.w), w: a.w + b.w, len: a.len + b.len });
    }
  }
  const out: number[] = [];
  for (const b of blocks) for (let i = 0; i < b.len; i++) out.push(b.v);
  return out;
}

export function rankPoints(curve: RankCurve, rank: number): number {
  const r = Math.max(1, rank);
  const i = Math.floor(r) - 1;
  const pts = curve.points;
  if (i >= pts.length - 1) return pts[pts.length - 1]! * Math.pow(0.97, i - (pts.length - 1));
  const frac = r - Math.floor(r);
  return pts[i]! * (1 - frac) + pts[i + 1]! * frac;
}
