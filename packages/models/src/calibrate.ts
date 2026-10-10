/** Linear calibration per position (actual = a + b × projected) and residual spread (SD = c + d × mean). */
import type { FantasyPosition } from "@fa/players";

export interface Calibration {
  a: number;
  b: number;
  sdC: number;
  sdD: number;
  n: number;
}
export type Calibrations = Record<FantasyPosition, Calibration>;

export function fitLinear(xs: readonly number[], ys: readonly number[]): { a: number; b: number } {
  const n = xs.length;
  if (n < 3) return { a: 0, b: 1 };
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = 0; i < n; i++) {
    sx += xs[i]!; sy += ys[i]!; sxx += xs[i]! * xs[i]!; sxy += xs[i]! * ys[i]!;
  }
  const varX = sxx - (sx * sx) / n;
  if (varX <= 1e-9) return { a: sy / n, b: 0 };
  const b = (sxy - (sx * sy) / n) / varX;
  return { a: sy / n - b * (sx / n), b };
}

export function fitCalibration(samples: Iterable<{ position: FantasyPosition; projected: number; actual: number }>, minProjected = 2): Calibrations {
  const by: Record<string, { x: number[]; y: number[] }> = {};
  for (const s of samples) {
    if (s.projected < minProjected) continue;
    const g = (by[s.position] ??= { x: [], y: [] });
    g.x.push(s.projected);
    g.y.push(s.actual);
  }
  const out = {} as Calibrations;
  for (const pos of ["QB", "RB", "WR", "TE", "K", "DEF"] as FantasyPosition[]) {
    const g = by[pos] ?? { x: [], y: [] };
    const { a, b } = fitLinear(g.x, g.y);
    const means = g.x.map((x) => a + b * x);
    const absRes = g.y.map((y, i) => Math.abs(y - means[i]!) * Math.sqrt(Math.PI / 2));
    const sd = fitLinear(means, absRes);
    out[pos] = { a, b, sdC: sd.a, sdD: sd.b, n: g.x.length };
  }
  return out;
}

export function applyCalibration(c: Calibration, projected: number): { mean: number; sd: number } {
  const mean = Math.max(0, c.a + c.b * projected);
  const sd = Math.max(1.5, c.sdC + c.sdD * mean);
  return { mean, sd };
}

export const IDENTITY_CALIBRATION: Calibration = { a: 0, b: 1, sdC: 2, sdD: 0.4, n: 0 };
