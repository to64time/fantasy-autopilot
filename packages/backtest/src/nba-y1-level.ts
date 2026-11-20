/**
 * Y1-L (docs/NBA-DYNASTY.md → Y1-L, pre-registered Nov 19 2026, before the run): a level-only correction for the
 * veterans. Y1 found the live curve (A2, and C2 from a team's 5th game) 8-11% high on the window's later seasons, for the
 * refit process too; its candidates that moved the level also moved the order. Y1-L keeps the live curve's numbers and
 * order and multiplies each path and horizon by one factor, the era ratio: the top players' availability in the newest
 * three seasons ÷ the availability in the outcome seasons the fit learned from. Every input is known at the origin.
 *
 * Y1's test origins (2018-2025) cannot test this cleanly (Y1's per-origin levels were read), so the run on them is
 * provisional; the binding check is the 2026-27 season (the holdout): after it, every horizon has one new out-of-sample
 * point (origin 2026 − k + 1 … the diagonal ending in 2027), and the correction stays only if it is closer to the truth
 * there. Pure; `tools/backtest-nba-y1-level.ts` reads the files.
 */
import type { DynastySample } from "./nba-dynasty";
import { type Y1Comparison, type Y1Fit, type Y1Path, type Y1PathEval, type Y1Range, type Y1Row, type Y1Sample, Y1_PATHS, Y1_STUDY, onPath, pathLabel, pathMinK, predictY1 } from "./nba-y1";

export const Y1L_STUDY = {
  test: Y1_STUDY.test,
  /** The newest seasons whose era availability is averaged at the origin. */
  recentSeasons: 3,
  /** The live window uses k ≥ 2 only (k = 1 is the current season, the daily projection's): the level gates read k 2-5. */
  liveFromK: 2,
  /** V1: the corrected level may not overshoot below −3% on any path. */
  overshoot: -0.03,
  /** The spring check: the 2027 diagonal (outcome season 2027). */
  holdout: { season: 2027, firstOrigin: 2022, lastOrigin: 2026, majority: 4, bar: 0.05 },
  /** The settled era, reported only (Y1's per-origin table suggested it). */
  settled: { firstOrigin: 2021, lastOrigin: 2025 },
  comparisons: 1,
} as const;

const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : Number.NaN);

/**
 * The era ratio at origin `t`, by `${path}|${k}`: the mean era availability of seasons t − 2 … t ÷ the mean era
 * availability of the outcome seasons of the fit's slice pairs on that path and horizon (outcome season ≤ t). `era`
 * holds each season's statistic (`eraAvailability`). No outcome after `t` is read.
 */
export function eraFactors(samples: readonly Y1Sample[], t: number, slice: ReadonlySet<DynastySample>, era: ReadonlyMap<number, number>, recent: number = Y1L_STUDY.recentSeasons): Map<string, number> {
  const eRecent = mean(Array.from({ length: recent }, (_, i) => era.get(t - i)).filter((x): x is number => x !== undefined));
  const out = new Map<string, number>();
  for (const path of Y1_PATHS)
    for (let k = pathMinK(path); k <= Y1_STUDY.maxK; k++) {
      const seasons = samples.filter((s) => slice.has(s) && onPath(s, path, k) && s.origin + k <= t).map((s) => era.get(s.origin + k)).filter((x): x is number => x !== undefined);
      const eFit = mean(seasons);
      out.set(`${path}|${k}`, eFit > 0 ? eRecent / eFit : Number.NaN);
    }
  return out;
}

/** The live curve's rows with the era ratio at each pair's origin (`y1Rows` with `{ method: "base" }` for the uncorrected). */
export function eraRows(samples: readonly Y1Sample[], fitFor: (origin: number) => Y1Fit, factorsFor: (origin: number) => Map<string, number>, range: Y1Range, path: Y1Path, slice: ReadonlySet<DynastySample>): Y1Row[] {
  const rows: Y1Row[] = [];
  for (const s of samples) {
    if (s.origin < range.firstOrigin || s.origin > range.lastOrigin) continue;
    const fit = fitFor(s.origin);
    const f = factorsFor(s.origin);
    for (let k = pathMinK(path); k <= Y1_STUDY.maxK; k++) {
      if (!onPath(s, path, k) || s.origin + k > range.lastOutcome) continue;
      rows.push({ s, k, pred: predictY1(fit, s, path, k, { method: "base" }) * (f.get(`${path}|${k}`) ?? Number.NaN), actual: s.outcomes[k - 1]!, inSlice: slice.has(s) });
    }
  }
  return rows;
}

/** A path's window level over k ≥ `from` (weights 0.9 per later season), from an evaluation's per-k means. */
export function windowFrom(e: Y1PathEval, from: number = Y1L_STUDY.liveFromK): number {
  const cells = e.byK.filter((x) => x.k >= from && x.nSlice > 0);
  const p = cells.reduce((a, x) => a + Y1_STUDY.decay ** (x.k - from) * x.meanPred, 0);
  const r = cells.reduce((a, x) => a + Y1_STUDY.decay ** (x.k - from) * x.meanActual, 0);
  return r > 0 ? p / r - 1 : Number.NaN;
}

export interface Y1LDecision {
  /** V1: on every path the corrected window level (k 2-5) is closer to 0 than the live one, and not below −3%. */
  v1: boolean;
  /** V2: Y1's G1 (the slice summary not worse by more than one jackknife SE). */
  v2: boolean;
  /** V3: Y1's G2 (the rank not worse by more than one SE). */
  v3: boolean;
  passes: boolean;
  lines: string[];
}

/** The provisional gates on Y1's test origins. */
export function y1lDecision(comps: readonly Y1Comparison[]): Y1LDecision {
  const pct = (x: number) => `${x >= 0 ? "+" : ""}${(100 * x).toFixed(1)}%`;
  let v1 = true;
  const lines = comps.map((c) => {
    const b = windowFrom(c.base);
    const a = windowFrom(c.cand);
    if (!(Math.abs(a) < Math.abs(b) && a >= Y1L_STUDY.overshoot)) v1 = false;
    return `${pathLabel(c.path)}: level k2-5 ${pct(b)} -> ${pct(a)}; summary diff ${c.summaryDiff.value.toFixed(1)} ± ${c.summaryDiff.se.toFixed(1)}; rho diff ${c.rhoDiff.value.toFixed(3)} ± ${c.rhoDiff.se.toFixed(3)}`;
  });
  const v2 = comps.every((c) => c.summaryDiff.value <= c.summaryDiff.se);
  const v3 = comps.every((c) => c.rhoDiff.value >= -c.rhoDiff.se);
  return { v1, v2, v3, passes: v1 && v2 && v3, lines };
}

/** The pooled level `Σ predicted ÷ Σ realized − 1` of the slice rows whose outcome season is `season` and k ≥ `from`. */
export function diagonalLevel(rows: readonly Y1Row[], season: number, from: number = Y1L_STUDY.liveFromK): { level: number; pairs: number } {
  const list = rows.filter((r) => r.inSlice && r.k >= from && r.s.origin + r.k === season);
  const p = list.reduce((a, r) => a + r.pred, 0);
  const q = list.reduce((a, r) => a + r.actual, 0);
  return { level: q > 0 ? p / q - 1 : Number.NaN, pairs: list.length };
}

/**
 * The binding spring check, per path on the 2027 diagonal (k 2-5): the correction stays if it is closer to 0 than the live
 * curve on at least 4 of the 6 paths and within ±5% on at least 4; otherwise the uncorrected curve comes back.
 */
export function holdoutVerdict(levels: ReadonlyArray<{ path: Y1Path; base: number; cand: number }>): { keep: boolean; closer: number; within: number } {
  const closer = levels.filter((l) => Math.abs(l.cand) < Math.abs(l.base)).length;
  const within = levels.filter((l) => Math.abs(l.cand) <= Y1L_STUDY.holdout.bar).length;
  return { keep: closer >= Y1L_STUDY.holdout.majority && within >= Y1L_STUDY.holdout.majority, closer, within };
}
