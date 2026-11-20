/**
 * Study Y1 (docs/NBA-DYNASTY.md → Y1, pre-registered Nov 19 2026, before the run): the aging curve's level. The audit
 * (AUDIT-2026-11.md §3 F3) found A2 8-13% high on study A's test slice, from a fit frozen at 2017. Y1 scores the process
 * the live numbers come from instead: at every origin `t` each model is refit on the pairs known then (outcome season
 * ≤ t, "rolling origins"), on the six paths the window uses (A2 at k = 1..5; C2 at each start checkpoint, k = 2..5).
 * Three corrections are tried against that baseline: L1 a level ratio from the newest seasons, L2 a two-part curve
 * (availability × per-game rate), L3 L2 with the era's availability. One is chosen on validation origins 2012-2016;
 * test origins 2018-2025 are scored once. Pure functions; `tools/backtest-nba-y1.ts` reads the files and records the run.
 */
import { DYNASTY_AGE, type DynastySeason, agingDesign, startDesign } from "@fa/models";
import { type DynastySample, ols } from "./nba-dynasty";
import { START_STUDY, type StartSample } from "./nba-dynasty-start";
import { spearman } from "./run";

export const Y1_STUDY = {
  /** Candidates are chosen here: origins 2012-2016, pairs with outcome season ≤ 2017. */
  validation: { firstOrigin: 2012, lastOrigin: 2016, lastOutcome: 2017 },
  /** Scored once: origins 2018-2025, outcomes through 2026 (2027 is the holdout). */
  test: { firstOrigin: 2018, lastOrigin: 2025, lastOutcome: 2026 },
  /** L1's window of newest outcome seasons, chosen on validation. */
  windows: [1, 3, 5] as readonly number[],
  /** A path's window level must be within ±3%, and every (path, k) level within ±6%. */
  levelBar: 0.03,
  cellBar: 0.06,
  maxK: 5,
  decay: 0.9,
  /** The study A fit the audit measured: pairs with outcome season ≤ 2017 (reported for comparison, not gated). */
  fixedSplitLastOutcome: 2017,
  /** Comparisons recorded in the ledger: L1, L2 and L3 against the baseline. */
  comparisons: 3,
} as const;

/** "A": A2 from the completed seasons (k = 1..5). A number: C2 at that start checkpoint (k = 2..5, players with a game). */
export type Y1Path = "A" | number;
export const Y1_PATHS: readonly Y1Path[] = ["A", ...START_STUDY.checkpoints];
export const pathMinK = (p: Y1Path): number => (p === "A" ? 1 : START_STUDY.minK);
export const pathLabel = (p: Y1Path): string => (p === "A" ? "A2 (k 1-5)" : `C2 N=${p} (k 2-5)`);
const weight = (p: Y1Path, k: number) => Y1_STUDY.decay ** (k - pathMinK(p));

/** "base" is A2 / C2 refit at each origin (what is live); L1 needs its window `W`. */
export type Y1Method = "base" | "L1" | "L2" | "L3";
export interface Y1Candidate {
  method: Y1Method;
  W?: number;
}
export const candidateLabel = (c: Y1Candidate): string => (c.method === "L1" ? `L1 W=${c.W}` : c.method);

export interface Y1Sample extends StartSample {
  /** Availability `A_s = games ÷ L_s` and per-game rate `R_s = 82 × points ÷ games` for t, t − 1, t − 2 (0 when he did not play); `P_s = A_s × R_s`. */
  avail: [number, number, number];
  rate: [number, number, number];
  /** The outcome seasons' parts at index k − 1 (undefined past the last season). */
  outAvail: Array<number | undefined>;
  outRate: Array<number | undefined>;
  /** The origin season's era availability (the audit's statistic): the top 450's availability weighted by per-game rate. */
  era: number;
}

/** A player's availability and per-game rate in a season (0, 0 when he did not play or the season is not loaded). */
export function seasonParts(season: DynastySeason | undefined, athleteId: string): { avail: number; rate: number } {
  const l = season?.lines.get(athleteId);
  if (!season || !l || l.games <= 0 || !season.length) return { avail: 0, rate: 0 };
  return { avail: l.games / season.length, rate: (82 * l.points) / l.games };
}

/**
 * The audit's era statistic (AUDIT-2026-11.md §3 F3): over a season's top `slice` players by scaled points, season total ÷
 * (L × per-game), i.e. `Σ points ÷ Σ L · points / games`: their availability weighted by per-game rate, so the best
 * players' missed games weigh most (0.76-0.82 in 2003-2017, 0.70-0.75 in 2018-2026).
 */
export function eraAvailability(season: DynastySeason, slice = 450): number {
  const top = [...season.lines.values()].filter((l) => l.games > 0).sort((a, b) => b.scaled - a.scaled).slice(0, slice);
  const den = top.reduce((s, l) => s + (season.length * l.points) / l.games, 0);
  return top.length && den > 0 ? top.reduce((s, l) => s + l.points, 0) / den : Number.NaN;
}

/** Study C's samples with each season's two parts and the origin's era availability. */
export function buildY1Samples(samples: readonly StartSample[], seasons: ReadonlyMap<number, DynastySeason>): Y1Sample[] {
  const era = new Map([...seasons].map(([s, x]) => [s, eraAvailability(x)]));
  return samples.map((s) => {
    const back = [0, 1, 2].map((i) => seasonParts(seasons.get(s.origin - i), s.athleteId));
    const out = s.outcomes.map((o, i) => (o === undefined ? undefined : seasonParts(seasons.get(s.origin + i + 1), s.athleteId)));
    return {
      ...s,
      avail: [back[0]!.avail, back[1]!.avail, back[2]!.avail],
      rate: [back[0]!.rate, back[1]!.rate, back[2]!.rate],
      outAvail: out.map((o) => o?.avail),
      outRate: out.map((o) => o?.rate),
      era: era.get(s.origin) ?? Number.NaN,
    };
  });
}

// ---- Designs ----

const ageX = (age: number) => Math.min(DYNASTY_AGE.max, Math.max(DYNASTY_AGE.min, age)) - DYNASTY_AGE.center;
const poly = (terms: number[], x: number) => terms.flatMap((t) => [t, t * x, t * x * x]);

/** The live forms: A2's row on the A path, C2's at a checkpoint. */
export function baseDesign(s: Y1Sample, path: Y1Path): number[] {
  return path === "A" ? agingDesign("A2", s.features) : startDesign("C2", s.features, s.start[path]!);
}

/** L2 / L3's availability part: `[1, A_t, A_{t−1}, A_{t−2}, R_t]` (+ `A_N` at a checkpoint, + the era for L3) × (1, x, x²). */
export function availabilityDesign(s: Y1Sample, path: Y1Path, era: boolean): number[] {
  const terms = [1, s.avail[0], s.avail[1], s.avail[2], s.rate[0]];
  if (path !== "A") terms.push(s.start[path]!.avail);
  if (era) terms.push(s.era);
  return poly(terms, ageX(s.features.age));
}

/** L2 / L3's rate part: `[1, R_t, R_{t−1}, R_{t−2}, A_t]` (+ `R_N` at a checkpoint) × (1, x, x²). */
export function rateDesign(s: Y1Sample, path: Y1Path): number[] {
  const terms = [1, s.rate[0], s.rate[1], s.rate[2], s.avail[0]];
  if (path !== "A") terms.push(s.start[path]!.rate);
  return poly(terms, ageX(s.features.age));
}

/** Weighted least squares through `ols` (rows scaled by √w; zero weights dropped). */
export function wls(X: readonly number[][], y: readonly number[], w: readonly number[]): number[] {
  const keep = w.flatMap((v, i) => (v > 0 ? [i] : []));
  return ols(
    keep.map((i) => X[i]!.map((v) => v * Math.sqrt(w[i]!))),
    keep.map((i) => y[i]! * Math.sqrt(w[i]!)),
  );
}

/** A pair (sample, k) belongs to a path when k is on it, its outcome is known, and (at a checkpoint) he has a game so far. */
export function onPath(s: Y1Sample, path: Y1Path, k: number): boolean {
  return k >= pathMinK(path) && k <= Y1_STUDY.maxK && s.outcomes[k - 1] !== undefined && (path === "A" || s.start[path]!.g >= 1);
}

// ---- Rolling fits ----

export interface Y1Fit {
  /** Fitted on the pairs with outcome season ≤ t. */
  t: number;
  /** Coefficients by `${path}|${k}`. */
  base: Map<string, number[]>;
  avail: Map<string, number[]>;
  availEra: Map<string, number[]>;
  rate: Map<string, number[]>;
  /** L1: Σ realized ÷ Σ fitted over the slice pairs whose outcome season is in the newest W ≤ t, by `${path}|${k}|${W}`. */
  ratio: Map<string, number>;
}

const dot = (row: readonly number[], coef: readonly number[] | undefined) => (coef?.length ? row.reduce((a, v, i) => a + v * (coef[i] ?? 0), 0) : Number.NaN);

/** Every model, every path and horizon, on the pairs known at the end of season `t`. */
export function fitY1(samples: readonly Y1Sample[], t: number, slice: ReadonlySet<DynastySample>, windows: readonly number[] = Y1_STUDY.windows): Y1Fit {
  const fit: Y1Fit = { t, base: new Map(), avail: new Map(), availEra: new Map(), rate: new Map(), ratio: new Map() };
  for (const path of Y1_PATHS) {
    for (let k = pathMinK(path); k <= Y1_STUDY.maxK; k++) {
      const key = `${path}|${k}`;
      const pairs = samples.filter((s) => onPath(s, path, k) && s.origin + k <= t);
      if (!pairs.length) continue;
      const y = pairs.map((s) => s.outcomes[k - 1]!);
      const base = ols(pairs.map((s) => baseDesign(s, path)), y);
      fit.base.set(key, base);
      fit.avail.set(key, ols(pairs.map((s) => availabilityDesign(s, path, false)), pairs.map((s) => s.outAvail[k - 1]!)));
      fit.availEra.set(key, ols(pairs.map((s) => availabilityDesign(s, path, true)), pairs.map((s) => s.outAvail[k - 1]!)));
      fit.rate.set(key, wls(pairs.map((s) => rateDesign(s, path)), pairs.map((s) => s.outRate[k - 1]!), pairs.map((s) => s.outAvail[k - 1]!)));
      for (const W of windows) {
        const recent = pairs.filter((s) => slice.has(s) && s.origin + k > t - W);
        const fitted = recent.reduce((a, s) => a + Math.max(0, dot(baseDesign(s, path), base)), 0);
        const realized = recent.reduce((a, s) => a + s.outcomes[k - 1]!, 0);
        fit.ratio.set(`${key}|${W}`, fitted > 0 ? realized / fitted : 1);
      }
    }
  }
  return fit;
}

/** A candidate's expected points `k` seasons after the origin on a path, from a fit; NaN when the fit has no such horizon. */
export function predictY1(fit: Y1Fit, s: Y1Sample, path: Y1Path, k: number, c: Y1Candidate): number {
  const key = `${path}|${k}`;
  if (c.method === "base" || c.method === "L1") {
    const b = Math.max(0, dot(baseDesign(s, path), fit.base.get(key)));
    return c.method === "base" ? b : b * (fit.ratio.get(`${key}|${c.W}`) ?? Number.NaN);
  }
  const era = c.method === "L3";
  const a = Math.max(0, dot(availabilityDesign(s, path, era), (era ? fit.availEra : fit.avail).get(key)));
  const r = Math.max(0, dot(rateDesign(s, path), fit.rate.get(key)));
  return a * r;
}

// ---- Scoring ----

export interface Y1Range {
  firstOrigin: number;
  lastOrigin: number;
  lastOutcome: number;
}

export interface Y1Row {
  s: Y1Sample;
  k: number;
  pred: number;
  actual: number;
  inSlice: boolean;
}

/**
 * Each pair of the range on a path, predicted by the fit at its own origin (`fitFor(origin)`: rolling, or one fixed fit).
 * Only pairs whose outcome season is ≤ the range's last are scored.
 */
export function y1Rows(samples: readonly Y1Sample[], fitFor: (origin: number) => Y1Fit, range: Y1Range, path: Y1Path, c: Y1Candidate, slice: ReadonlySet<DynastySample>): Y1Row[] {
  const rows: Y1Row[] = [];
  for (const s of samples) {
    if (s.origin < range.firstOrigin || s.origin > range.lastOrigin) continue;
    const fit = fitFor(s.origin);
    for (let k = pathMinK(path); k <= Y1_STUDY.maxK; k++) {
      if (!onPath(s, path, k) || s.origin + k > range.lastOutcome) continue;
      rows.push({ s, k, pred: predictY1(fit, s, path, k, c), actual: s.outcomes[k - 1]!, inSlice: slice.has(s) });
    }
  }
  return rows;
}

interface Cell {
  n: number;
  pred: number;
  actual: number;
  sq: number;
}
type Agg = Map<number, Map<number, Cell>>; // origin -> k -> sums over slice rows

function aggregate(rows: readonly Y1Row[], sliceOnly: boolean): Agg {
  const agg: Agg = new Map();
  for (const r of rows) {
    if (sliceOnly && !r.inSlice) continue;
    const byK = agg.get(r.s.origin) ?? new Map<number, Cell>();
    const c = byK.get(r.k) ?? { n: 0, pred: 0, actual: 0, sq: 0 };
    c.n++;
    c.pred += r.pred;
    c.actual += r.actual;
    c.sq += (r.pred - r.actual) ** 2;
    byK.set(r.k, c);
    agg.set(r.s.origin, byK);
  }
  return agg;
}

function pooled(agg: Agg, path: Y1Path, drop?: number): Array<{ k: number } & Cell> {
  const out: Array<{ k: number } & Cell> = [];
  for (let k = pathMinK(path); k <= Y1_STUDY.maxK; k++) {
    const c: Cell = { n: 0, pred: 0, actual: 0, sq: 0 };
    for (const [o, byK] of agg) {
      if (o === drop) continue;
      const x = byK.get(k);
      if (!x) continue;
      c.n += x.n;
      c.pred += x.pred;
      c.actual += x.actual;
      c.sq += x.sq;
    }
    if (c.n) out.push({ k, ...c });
  }
  return out;
}

/** `Σ_k w_k mean pred ÷ Σ_k w_k mean realized − 1` over the slice (the level the window sees). */
function windowLevel(cells: ReadonlyArray<{ k: number } & Cell>, path: Y1Path): number {
  const p = cells.reduce((a, c) => a + weight(path, c.k) * (c.pred / c.n), 0);
  const r = cells.reduce((a, c) => a + weight(path, c.k) * (c.actual / c.n), 0);
  return r > 0 ? p / r - 1 : Number.NaN;
}

/** `Σ_k w_k RMSE_k` (the studies' summary). */
function summary(cells: ReadonlyArray<{ k: number } & Cell>, path: Y1Path): number {
  return cells.reduce((a, c) => a + weight(path, c.k) * Math.sqrt(c.sq / c.n), 0);
}

/** Delete-one-origin jackknife of a statistic over the origins present. */
export function jackknife(origins: readonly number[], stat: (drop?: number) => number): { value: number; se: number } {
  const value = stat();
  const g = origins.length;
  if (g < 2) return { value, se: Number.NaN };
  const reps = origins.map((o) => stat(o));
  const m = reps.reduce((a, v) => a + v, 0) / g;
  return { value, se: Math.sqrt(((g - 1) / g) * reps.reduce((a, v) => a + (v - m) ** 2, 0)) };
}

export interface Y1PathEval {
  path: Y1Path;
  candidate: string;
  byK: Array<{ k: number; nSlice: number; meanPred: number; meanActual: number; level: number; rmseSlice: number; nAll: number; rmseAll: number }>;
  /** The window level on the slice, with its jackknife SE. */
  windowLevel: number;
  windowLevelSe: number;
  levelByOrigin: Array<{ origin: number; level: number }>;
  summarySlice: number;
  summaryAll: number;
  /** Mean over fully observed origins of Spearman(predicted, realized window value) within the slice. */
  dvSpearman: number;
  dvByOrigin: Array<{ origin: number; n: number; rho: number }>;
  /** A path only: same level (P_t within 10%), ages 4+ apart, share ordered right by the window value. */
  agePairs?: { pairs: number; correct: number; share: number };
}

/** A candidate's metrics on one path from its rows. */
export function evaluateY1(rows: readonly Y1Row[], path: Y1Path, candidate: string, lastOutcome: number): Y1PathEval {
  const slice = aggregate(rows, true);
  const all = aggregate(rows, false);
  const cells = pooled(slice, path);
  const allCells = pooled(all, path);
  const origins = [...slice.keys()].sort((a, b) => a - b);
  const jk = jackknife(origins, (drop) => windowLevel(pooled(slice, path, drop), path));
  // The window value: every k on the path observed (origin + 5 ≤ lastOutcome), in the slice.
  const byS = new Map<Y1Sample, Map<number, Y1Row>>();
  for (const r of rows) {
    if (!r.inSlice) continue;
    const m = byS.get(r.s) ?? new Map<number, Y1Row>();
    m.set(r.k, r);
    byS.set(r.s, m);
  }
  const ks = Array.from({ length: Y1_STUDY.maxK - pathMinK(path) + 1 }, (_, i) => i + pathMinK(path));
  const full = [...byS].filter(([s, m]) => s.origin + Y1_STUDY.maxK <= lastOutcome && ks.every((k) => m.has(k)));
  const dv = (m: Map<number, Y1Row>, f: (r: Y1Row) => number) => ks.reduce((a, k) => a + weight(path, k) * f(m.get(k)!), 0);
  const fullOrigins = [...new Set(full.map(([s]) => s.origin))].sort((a, b) => a - b);
  const dvByOrigin = fullOrigins.map((o) => {
    const list = full.filter(([s]) => s.origin === o);
    return { origin: o, n: list.length, rho: spearman(list.map(([, m]) => dv(m, (r) => r.pred)), list.map(([, m]) => dv(m, (r) => r.actual))) };
  });
  let agePairs: Y1PathEval["agePairs"];
  if (path === "A") {
    let pairs = 0;
    let correct = 0;
    for (const o of fullOrigins) {
      const list = full.filter(([s]) => s.origin === o);
      for (let i = 0; i < list.length; i++)
        for (let j = i + 1; j < list.length; j++) {
          const [a, ma] = list[i]!;
          const [b, mb] = list[j]!;
          const top = Math.max(a.features.p0, b.features.p0);
          if (top <= 0 || Math.abs(a.features.p0 - b.features.p0) > 0.1 * top || Math.abs(a.features.age - b.features.age) < 4) continue;
          const real = dv(ma, (r) => r.actual) - dv(mb, (r) => r.actual);
          if (real === 0) continue;
          const p = dv(ma, (r) => r.pred) - dv(mb, (r) => r.pred);
          pairs++;
          correct += p === 0 ? 0.5 : Math.sign(p) === Math.sign(real) ? 1 : 0;
        }
    }
    agePairs = { pairs, correct, share: pairs ? correct / pairs : Number.NaN };
  }
  return {
    path,
    candidate,
    byK: cells.map((c) => {
      const a = allCells.find((x) => x.k === c.k);
      return { k: c.k, nSlice: c.n, meanPred: c.pred / c.n, meanActual: c.actual / c.n, level: c.actual > 0 ? c.pred / c.actual - 1 : Number.NaN, rmseSlice: Math.sqrt(c.sq / c.n), nAll: a?.n ?? 0, rmseAll: a ? Math.sqrt(a.sq / a.n) : Number.NaN };
    }),
    windowLevel: jk.value,
    windowLevelSe: jk.se,
    levelByOrigin: origins.map((o) => ({ origin: o, level: windowLevel(pooled(new Map([[o, slice.get(o)!]]), path), path) })),
    summarySlice: summary(cells, path),
    summaryAll: summary(allCells, path),
    dvSpearman: dvByOrigin.length ? dvByOrigin.reduce((a, x) => a + x.rho, 0) / dvByOrigin.length : Number.NaN,
    dvByOrigin,
    ...(agePairs ? { agePairs } : {}),
  };
}

export interface Y1Comparison {
  path: Y1Path;
  base: Y1PathEval;
  cand: Y1PathEval;
  /** Candidate − baseline slice summary, jackknife SE over origins. */
  summaryDiff: { value: number; se: number };
  /** Candidate − baseline mean per-origin rank correlation, SE of that mean. */
  rhoDiff: { value: number; se: number; origins: number };
}

/** A candidate against the baseline on one path (the same pairs: both rows come from the same samples and range). */
export function compareY1(baseRows: readonly Y1Row[], candRows: readonly Y1Row[], path: Y1Path, candidate: string, lastOutcome: number): Y1Comparison {
  const base = evaluateY1(baseRows, path, "base", lastOutcome);
  const cand = evaluateY1(candRows, path, candidate, lastOutcome);
  const sb = aggregate(baseRows, true);
  const sc = aggregate(candRows, true);
  const origins = [...sb.keys()].sort((a, b) => a - b);
  const summaryDiff = jackknife(origins, (drop) => summary(pooled(sc, path, drop), path) - summary(pooled(sb, path, drop), path));
  const d = cand.dvByOrigin.map((x) => x.rho - (base.dvByOrigin.find((y) => y.origin === x.origin)?.rho ?? Number.NaN));
  const mean = d.reduce((a, v) => a + v, 0) / Math.max(1, d.length);
  const sd = d.length > 1 ? Math.sqrt(d.reduce((a, v) => a + (v - mean) ** 2, 0) / (d.length - 1)) : Number.NaN;
  return { path, base, cand, summaryDiff, rhoDiff: { value: mean, se: sd / Math.sqrt(d.length), origins: d.length } };
}

export interface Y1Decision {
  /** P0: the baseline's window level is above +3% on at least one path (there is something to fix). */
  p0: boolean;
  /** P1: the candidate's window level within ±3% on every path and every (path, k) level within ±6%. */
  p1: boolean;
  /** G1: on every path the candidate's slice summary is not above the baseline's by more than one jackknife SE. */
  g1: boolean;
  /** G2: on every path the candidate's rank correlation is not below the baseline's by more than one SE. */
  g2: boolean;
  ships: boolean;
  lines: string[];
}

/** The pre-registered gates for the selected candidate over the six paths. */
export function y1Decision(comps: readonly Y1Comparison[]): Y1Decision {
  const pct = (x: number) => `${x >= 0 ? "+" : ""}${(100 * x).toFixed(1)}%`;
  const p0 = comps.some((c) => c.base.windowLevel > Y1_STUDY.levelBar);
  const p1 = comps.every((c) => Math.abs(c.cand.windowLevel) <= Y1_STUDY.levelBar && c.cand.byK.every((x) => Math.abs(x.level) <= Y1_STUDY.cellBar));
  const g1 = comps.every((c) => c.summaryDiff.value <= c.summaryDiff.se);
  const g2 = comps.every((c) => c.rhoDiff.value >= -c.rhoDiff.se);
  const lines = comps.map(
    (c) =>
      `${pathLabel(c.path)}: level ${pct(c.base.windowLevel)} -> ${pct(c.cand.windowLevel)} (cells ${c.cand.byK.map((x) => pct(x.level)).join(" / ")}); summary ${c.base.summarySlice.toFixed(0)} -> ${c.cand.summarySlice.toFixed(0)} (diff ${c.summaryDiff.value.toFixed(1)} ± ${c.summaryDiff.se.toFixed(1)}); rho ${c.base.dvSpearman.toFixed(3)} -> ${c.cand.dvSpearman.toFixed(3)} (diff ${c.rhoDiff.value.toFixed(3)} ± ${c.rhoDiff.se.toFixed(3)})`,
  );
  return { p0, p1, g1, g2, ships: p0 && p1 && g1 && g2, lines };
}

/** The validation criterion: the sum over the six paths of the slice RMSE summary (lower is better). */
export function validationScore(evals: readonly Y1PathEval[]): number {
  return evals.reduce((a, e) => a + e.summarySlice, 0);
}

