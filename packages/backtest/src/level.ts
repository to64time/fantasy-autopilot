/**
 * The in-season level study (docs/MODEL.md → "F. In-season level term"). Every candidate is M3 plus a level
 * term computed, at the start of each week, from the weeks before it in the same test season; the residual store
 * is filled only after a week's rows are forecast, so week W's actuals cannot reach week W's level. The
 * candidates share M3's forecast rows (cached per season and fit), so a run costs one M3 forecast per season plus
 * the training-season forecasts the empirical-Bayes rows need.
 */
import {
  type EbPrior, type LevelSample, type SeasonLevelSpec, type SeasonLevels, STARTABLE_RANK, ebPriorWeeks, fitSeasonLevel, applyLevel, levelSampleOk, levelPriorN, neutralLevel, tierOf,
} from "@fa/models";
import type { FantasyPosition } from "@fa/players";
import { POSITIONS } from "./load";

export type LevelModelSpec = SeasonLevelSpec & {
  /** Prior strength from the training seasons (`ebPriorWeeks` on the fold's M3 residuals) instead of `priorWeeks`. */
  eb?: boolean;
};

/** The grid: prior strength in weeks-equivalent. */
export const LEVEL_PRIOR_GRID = [0, 2, 4, 8, 16] as const;
export const ATMFL_REPLICA_N0 = 200;

export function levelCandidates(): Array<{ name: string; level: LevelModelSpec }> {
  const out: Array<{ name: string; level: LevelModelSpec }> = [];
  for (const form of ["add", "mul"] as const) {
    const tag = form === "add" ? "LA" : "LM";
    for (const k of LEVEL_PRIOR_GRID) out.push({ name: `${tag}${k} ${form} k=${k}`, level: { form, priorWeeks: k, tier: "start" } });
    out.push({ name: `${tag}eb ${form} EB prior`, level: { form, priorWeeks: Infinity, tier: "start", eb: true } });
  }
  out.push({ name: "LR ATMFL replica add n0=200 all", level: { form: "add", priorWeeks: Infinity, tier: "all", priorPlayerWeeks: ATMFL_REPLICA_N0 } });
  return out;
}

/** The forecast rows the walk needs (a subset of run.ts's Row). */
export interface LevelRow {
  week: number;
  position: FantasyPosition;
  rank: number;
  rawIfPlays: number;
  /** Calibrated mean if he plays (before the level). */
  meanIfPlays: number;
  pPlay: number;
  mean: number;
  actual: number;
  played: boolean;
}

export type LevelTrace = Record<FantasyPosition, Record<number, number>>;

/**
 * Walk one season's rows week by week: the level for week w comes from the samples of weeks < w; week w's
 * samples enter the store only after its rows are re-forecast. Returns new rows (the input is untouched) and the
 * level per position per week.
 */
export function withSeasonLevel<R extends LevelRow>(rows: readonly R[], spec: SeasonLevelSpec): { rows: R[]; trace: LevelTrace } {
  const weeks = [...new Set(rows.map((r) => r.week))].sort((a, b) => a - b);
  const store: LevelSample[] = [];
  const trace = Object.fromEntries(POSITIONS.map((p) => [p, {}])) as LevelTrace;
  const out: R[] = [];
  for (const w of weeks) {
    const level: SeasonLevels = fitSeasonLevel(spec, store);
    for (const p of POSITIONS) trace[p][w] = level[p];
    const thisWeek = rows.filter((r) => r.week === w);
    for (const r of thisWeek) {
      const meanIfPlays = applyLevel(spec, level[r.position], r.meanIfPlays);
      out.push({ ...r, meanIfPlays, mean: meanIfPlays * r.pPlay });
    }
    // Only now do this week's outcomes enter the store.
    for (const r of thisWeek) store.push({ position: r.position, rank: r.rank, projected: r.meanIfPlays, rawIfPlays: r.rawIfPlays, actual: r.actual, played: r.played });
  }
  return { rows: out, trace };
}

/** Residuals (actual − calibrated mean-if-plays) of one season's rows, per position, on the level's own sample. */
export function levelResiduals(rows: readonly LevelRow[], tier: SeasonLevelSpec["tier"] = "start"): Record<FantasyPosition, number[]> {
  const out = Object.fromEntries(POSITIONS.map((p) => [p, [] as number[]])) as Record<FantasyPosition, number[]>;
  for (const r of rows) {
    const s: LevelSample = { position: r.position, rank: r.rank, projected: r.meanIfPlays, rawIfPlays: r.rawIfPlays, actual: r.actual, played: r.played };
    if (levelSampleOk({ tier }, s)) out[r.position].push(r.actual - r.meanIfPlays);
  }
  return out;
}

/** Empirical-Bayes prior per position from several seasons' residual sets. */
export function ebPriors(residualsBySeason: ReadonlyArray<Record<FantasyPosition, number[]>>): Record<FantasyPosition, EbPrior> {
  return Object.fromEntries(POSITIONS.map((p) => [p, ebPriorWeeks(p, residualsBySeason.map((r) => r[p]))])) as Record<FantasyPosition, EbPrior>;
}

/** The EB row's spec for one fold: the position-specific n0 is carried as per-position specs. */
export function ebSpecFor(spec: LevelModelSpec, priors: Record<FantasyPosition, EbPrior>): Record<FantasyPosition, SeasonLevelSpec> {
  return Object.fromEntries(POSITIONS.map((p) => [p, { form: spec.form, tier: spec.tier, priorWeeks: priors[p].priorWeeks }])) as Record<FantasyPosition, SeasonLevelSpec>;
}

/** `withSeasonLevel` with a per-position spec (the EB row): same walk, each position its own prior. */
export function withSeasonLevelByPosition<R extends LevelRow>(rows: readonly R[], specs: Record<FantasyPosition, SeasonLevelSpec>): { rows: R[]; trace: LevelTrace } {
  const weeks = [...new Set(rows.map((r) => r.week))].sort((a, b) => a - b);
  const store: LevelSample[] = [];
  const trace = Object.fromEntries(POSITIONS.map((p) => [p, {}])) as LevelTrace;
  const out: R[] = [];
  for (const w of weeks) {
    const level = {} as SeasonLevels;
    for (const p of POSITIONS) level[p] = fitSeasonLevel(specs[p], store.filter((s) => s.position === p))[p];
    for (const p of POSITIONS) trace[p][w] = level[p];
    const thisWeek = rows.filter((r) => r.week === w);
    for (const r of thisWeek) {
      const meanIfPlays = applyLevel(specs[r.position], level[r.position], r.meanIfPlays);
      out.push({ ...r, meanIfPlays, mean: meanIfPlays * r.pPlay });
    }
    for (const r of thisWeek) store.push({ position: r.position, rank: r.rank, projected: r.meanIfPlays, rawIfPlays: r.rawIfPlays, actual: r.actual, played: r.played });
  }
  return { rows: out, trace };
}

/** Base-row cache (one M3 forecast per season × fit) and the per-fold state the report reads back. */
export const levelState = {
  baseRows: new Map<string, unknown[]>(),
  /** `${season}|${model}` → the level per position per week. */
  traces: new Map<string, LevelTrace>(),
  /** `${season}|${model}` → the EB prior per position used in that fold. */
  eb: new Map<string, Record<FantasyPosition, EbPrior>>(),
  reset() { this.baseRows.clear(); this.traces.clear(); this.eb.clear(); },
};

export function cachedBase<R>(key: string, compute: () => R[]): R[] {
  const hit = levelState.baseRows.get(key);
  if (hit) return hit as R[];
  const rows = compute();
  levelState.baseRows.set(key, rows);
  return rows;
}

/* ---------------------------------- the report ---------------------------------- */

export interface LevelSampleLike {
  season: number;
  week: number;
  position: FantasyPosition;
  rank: number;
  actual: number;
  played: boolean;
  pred: Record<string, number>;
}

export interface Metrics { n: number; rmse: number; mae: number; bias: number }

export function metricsOf(rows: readonly LevelSampleLike[], model: string): Metrics {
  let n = 0, se = 0, ae = 0, b = 0;
  for (const r of rows) {
    const p = r.pred[model];
    if (p === undefined) continue;
    const e = r.actual - p;
    n++; se += e * e; ae += Math.abs(e); b += e;
  }
  return { n, rmse: Math.sqrt(se / Math.max(1, n)), mae: ae / Math.max(1, n), bias: b / Math.max(1, n) };
}

export type ByPos<T> = Record<FantasyPosition, T>;
export const byPos = <T>(f: (p: FantasyPosition) => T): ByPos<T> => Object.fromEntries(POSITIONS.map((p) => [p, f(p)])) as ByPos<T>;

/** Selection score: mean over positions of (RMSE_base − RMSE_cand) / RMSE_base on the given rows. */
export function selectionScore(rows: readonly LevelSampleLike[], base: string, cand: string): { score: number; perPosition: ByPos<number> } {
  const perPosition = byPos((p) => {
    const sub = rows.filter((r) => r.position === p);
    const b = metricsOf(sub, base).rmse;
    const c = metricsOf(sub, cand).rmse;
    return b > 0 ? (b - c) / b : 0;
  });
  const vals = POSITIONS.map((p) => perPosition[p]);
  return { score: vals.reduce((a, b) => a + b, 0) / vals.length, perPosition };
}

export interface FoldSelection {
  heldOut: number;
  trainedOn: number[];
  chosen: string;
  /** Every candidate's selection score on the other seasons (per position too). */
  scores: Record<string, { score: number; perPosition: ByPos<number> }>;
  inSample: boolean;
}

/**
 * Leave-one-season-out: for each held-out season, the candidate with the best selection score on the other
 * seasons (ties: the first in `candidates`). With a single season the choice is in-sample and flagged.
 */
export function selectLeaveOneOut(rows: readonly LevelSampleLike[], seasons: readonly number[], base: string, candidates: readonly string[]): FoldSelection[] {
  return seasons.map((H) => {
    const others = seasons.filter((s) => s !== H);
    const inSample = others.length === 0;
    const sub = rows.filter((r) => (inSample ? r.season === H : r.season !== H));
    const scores: FoldSelection["scores"] = {};
    let chosen = candidates[0]!;
    let best = -Infinity;
    for (const c of candidates) {
      const sc = selectionScore(sub, base, c);
      scores[c] = sc;
      if (sc.score > best) { best = sc.score; chosen = c; }
    }
    return { heldOut: H, trainedOn: inSample ? [H] : others, chosen, scores, inSample };
  });
}

export const WEEK_BANDS: Array<{ name: string; from: number; to: number }> = [
  { name: "1-4", from: 1, to: 4 }, { name: "5-8", from: 5, to: 8 }, { name: "9+", from: 9, to: 99 },
];

export interface LevelReport {
  base: string;
  composite: string;
  candidates: Array<{ name: string; level: LevelModelSpec }>;
  selection: FoldSelection[];
  /** Pooled accuracy per position: base, every candidate, the composite. */
  pooled: Record<string, ByPos<Metrics>>;
  bySeason: Record<string, Record<number, ByPos<Metrics>>>;
  byTier: Record<string, Record<"start" | "deep", ByPos<Metrics>>>;
  byTierSeason: Record<string, Record<number, Record<"start" | "deep", ByPos<Metrics>>>>;
  byWeekBand: Record<string, Record<string, ByPos<Metrics>>>;
  /** QB bias per season from week 8 on (L6). */
  qbBiasFromWeek8: Record<string, Record<number, number>>;
  /** Mean (predicted − actual) of the lineup each model chose in the synthetic league, per season. */
  lineupBias: Record<string, Record<number, number>>;
  /** L1: between-season SD of the season-mean residual of the base, after removing sampling variance, on the test seasons. */
  seasonLevelSd: { start: ByPos<EbPrior>; all: ByPos<EbPrior> };
  /** EB priors used per fold (test season) per EB row. */
  ebPriors: Record<string, Record<number, ByPos<EbPrior>>>;
  /** Week-by-week level at QB and K per season: composite and every candidate. */
  traces: Record<string, Record<number, Partial<Record<FantasyPosition, Record<number, number>>>>>;
  regret: Record<string, { meanRegret: number; meanPoints: number; teamWeeks: number }>;
  /** Paired weekly regret of the composite (and every candidate) vs the base, positive = less regret. */
  regretVsBase: Record<string, { meanDiff: number; ci90: [number, number]; weeksBetter: number; weeks: number }>;
  gate: { gated: boolean; passed: boolean; branch?: "a" | "b"; checks: Array<{ name: string; ok: boolean; detail: string }> };
}

export interface LevelReportInputs {
  samples: LevelSampleLike[];
  seasons: number[];
  base: string;
  candidates: Array<{ name: string; level: LevelModelSpec }>;
  regretOf: (model: string) => { meanRegret: number; meanPoints: number; teamWeeks: number; perWeek: Record<string, number>; perWeekBias: Record<string, number> };
  rng: (seed: number) => () => number;
  baseRows: (season: number) => LevelRow[];
}

export const COMPOSITE = "L* selected (leave-one-season-out)";

export function levelReport(inp: LevelReportInputs): LevelReport {
  const { samples, seasons, base } = inp;
  const names = inp.candidates.map((c) => c.name);
  const selection = selectLeaveOneOut(samples, seasons, base, names);
  const chosenFor = new Map(selection.map((f) => [f.heldOut, f.chosen]));
  for (const s of samples) {
    const c = chosenFor.get(s.season);
    if (c !== undefined && s.pred[c] !== undefined) s.pred[COMPOSITE] = s.pred[c]!;
  }
  const all = [base, ...names, COMPOSITE];
  const tiered = (rows: LevelSampleLike[], t: "start" | "deep") => rows.filter((r) => tierOf(r.position, r.rank) === t);
  const metricsBy = (rows: LevelSampleLike[], m: string) => byPos((p) => metricsOf(rows.filter((r) => r.position === p), m));
  const pooled: LevelReport["pooled"] = {};
  const bySeason: LevelReport["bySeason"] = {};
  const byTier: LevelReport["byTier"] = {};
  const byTierSeason: LevelReport["byTierSeason"] = {};
  const byWeekBand: LevelReport["byWeekBand"] = {};
  const qbBiasFromWeek8: LevelReport["qbBiasFromWeek8"] = {};
  for (const m of all) {
    pooled[m] = metricsBy(samples, m);
    bySeason[m] = Object.fromEntries(seasons.map((S) => [S, metricsBy(samples.filter((r) => r.season === S), m)]));
    byTier[m] = { start: metricsBy(tiered(samples, "start"), m), deep: metricsBy(tiered(samples, "deep"), m) };
    byTierSeason[m] = Object.fromEntries(seasons.map((S) => {
      const rows = samples.filter((r) => r.season === S);
      return [S, { start: metricsBy(tiered(rows, "start"), m), deep: metricsBy(tiered(rows, "deep"), m) }];
    }));
    byWeekBand[m] = Object.fromEntries(WEEK_BANDS.map((b) => [b.name, metricsBy(samples.filter((r) => r.week >= b.from && r.week <= b.to), m)]));
    qbBiasFromWeek8[m] = Object.fromEntries(seasons.map((S) => [S, metricsOf(samples.filter((r) => r.season === S && r.week >= 8 && r.position === "QB"), m).bias]));
  }
  // Lineup-total bias per season and the paired regret vs the base.
  const regret: LevelReport["regret"] = {};
  const lineupBias: LevelReport["lineupBias"] = {};
  const regretVsBase: LevelReport["regretVsBase"] = {};
  const baseR = inp.regretOf(base);
  for (const m of all) {
    const r = inp.regretOf(m);
    regret[m] = { meanRegret: r.meanRegret, meanPoints: r.meanPoints, teamWeeks: r.teamWeeks };
    lineupBias[m] = Object.fromEntries(seasons.map((S) => {
      const ks = Object.keys(r.perWeekBias).filter((k) => Number(k.split("|")[0]) === S);
      return [S, ks.reduce((a, k) => a + r.perWeekBias[k]!, 0) / Math.max(1, ks.length)];
    }));
    const weeks = Object.keys(baseR.perWeek);
    const diffs = weeks.map((w) => baseR.perWeek[w]! - r.perWeek[w]!);
    const mean = diffs.reduce((a, b) => a + b, 0) / diffs.length;
    const rand = inp.rng(12345);
    const boots: number[] = [];
    for (let b = 0; b < 2000; b++) {
      let t = 0;
      for (let i = 0; i < diffs.length; i++) t += diffs[Math.floor(rand() * diffs.length)]!;
      boots.push(t / diffs.length);
    }
    boots.sort((a, b) => a - b);
    regretVsBase[m] = { meanDiff: mean, ci90: [boots[Math.floor(0.05 * boots.length)]!, boots[Math.floor(0.95 * boots.length)]!], weeksBetter: diffs.filter((d) => d > 0).length, weeks: diffs.length };
  }
  // L1 on the test seasons' base residuals.
  const resStart = seasons.map((S) => levelResiduals(inp.baseRows(S), "start"));
  const resAll = seasons.map((S) => levelResiduals(inp.baseRows(S), "all"));
  const seasonLevelSd = { start: ebPriors(resStart), all: ebPriors(resAll) };
  // Traces and EB priors recorded during the walks.
  const traces: LevelReport["traces"] = {};
  for (const m of [...names, COMPOSITE]) {
    traces[m] = {};
    for (const S of seasons) {
      const src = m === COMPOSITE ? chosenFor.get(S)! : m;
      const t = levelState.traces.get(`${S}|${src}`);
      if (t) traces[m][S] = { QB: t.QB, K: t.K };
    }
  }
  const ebPriorsOut: LevelReport["ebPriors"] = {};
  for (const c of inp.candidates) if (c.level.eb) {
    const perSeason: Record<number, ByPos<EbPrior>> = {};
    for (const S of seasons) {
      const e = levelState.eb.get(`${S}|${c.name}`);
      if (e) perSeason[S] = e;
    }
    ebPriorsOut[c.name] = perSeason;
  }
  const gate = levelGate({ base, selection, candidates: inp.candidates, pooled, byTier, regretVsBase, ebPriors: ebPriorsOut, seasons });
  return { base, composite: COMPOSITE, candidates: inp.candidates, selection, pooled, bySeason, byTier, byTierSeason, byWeekBand, qbBiasFromWeek8, lineupBias, seasonLevelSd, ebPriors: ebPriorsOut, traces, regret, regretVsBase, gate };
}

/** The pre-registered gate (docs/MODEL.md → F): branch (a) regret interval above zero, or (b) the accuracy branch; both need L5. */
export function levelGate(x: {
  base: string; selection: FoldSelection[]; candidates: Array<{ name: string; level: LevelModelSpec }>;
  pooled: Record<string, ByPos<Metrics>>; byTier: Record<string, Record<"start" | "deep", ByPos<Metrics>>>;
  regretVsBase: LevelReport["regretVsBase"]; ebPriors: LevelReport["ebPriors"]; seasons: number[];
}): LevelReport["gate"] {
  const checks: LevelReport["gate"]["checks"] = [];
  const gated = x.seasons.length >= 2 && !x.selection.some((f) => f.inSample);
  const specOf = new Map(x.candidates.map((c) => [c.name, c.level]));
  // L5: a finite non-zero prior in every fold, the same form in ≥ 3 of 4 folds (or all but one).
  const priorOk = x.selection.every((f) => {
    const sp = specOf.get(f.chosen)!;
    if (sp.eb) {
      const e = x.ebPriors[f.chosen]?.[f.heldOut];
      return !!e && (["QB", "K"] as const).every((p) => Number.isFinite(e[p].priorWeeks) && e[p].priorWeeks > 0);
    }
    if (sp.priorPlayerWeeks !== undefined) return sp.priorPlayerWeeks > 0 && Number.isFinite(sp.priorPlayerWeeks);
    return sp.priorWeeks >= 2 && sp.priorWeeks <= 16;
  });
  const forms = x.selection.map((f) => specOf.get(f.chosen)!.form);
  const formCount = Math.max(forms.filter((f) => f === "add").length, forms.filter((f) => f === "mul").length);
  const formOk = formCount >= Math.max(1, x.selection.length - 1);
  checks.push({ name: "L5 prior finite and non-zero in every fold", ok: priorOk, detail: x.selection.map((f) => `${f.heldOut}: ${f.chosen}`).join("; ") });
  checks.push({ name: "L5 same form in ≥ 3 of 4 folds", ok: formOk, detail: forms.join(", ") });
  const c = COMPOSITE;
  const rv = x.regretVsBase[c];
  const regretAbove = !!rv && rv.ci90[0] > 0;
  const regretWash = !!rv && rv.ci90[0] <= 0 && rv.ci90[1] >= 0;
  checks.push({ name: "(a) paired regret interval above zero", ok: regretAbove, detail: rv ? `${rv.meanDiff.toFixed(3)} [${rv.ci90[0].toFixed(3)}, ${rv.ci90[1].toFixed(3)}]` : "n/a" });
  const d = (p: FantasyPosition) => x.pooled[x.base]![p].rmse - x.pooled[c]![p].rmse; // positive = candidate better
  const dDeep = (p: FantasyPosition) => x.byTier[x.base]!.deep[p].rmse - x.byTier[c]!.deep[p].rmse;
  const rmseOk = d("QB") >= 0.03 && d("K") >= 0.05 && POSITIONS.every((p) => d(p) > -0.02);
  checks.push({ name: "(b) RMSE: QB ≥ 0.03, K ≥ 0.05 better, none worse by 0.02", ok: rmseOk, detail: POSITIONS.map((p) => `${p} ${d(p) >= 0 ? "+" : ""}${d(p).toFixed(3)}`).join(" ") });
  const halved = (p: FantasyPosition) => Math.abs(x.pooled[c]![p].bias) <= 0.5 * Math.abs(x.pooled[x.base]![p].bias);
  const biasOk = halved("QB") && halved("K");
  checks.push({ name: "(b) QB and K bias at least halved", ok: biasOk, detail: (["QB", "K"] as const).map((p) => `${p} ${x.pooled[x.base]![p].bias.toFixed(2)} → ${x.pooled[c]![p].bias.toFixed(2)}`).join("; ") });
  const deepOk = POSITIONS.every((p) => dDeep(p) > -0.02);
  checks.push({ name: "(b) deep tier not worse by 0.02 anywhere", ok: deepOk, detail: POSITIONS.map((p) => `${p} ${dDeep(p) >= 0 ? "+" : ""}${dDeep(p).toFixed(3)}`).join(" ") });
  const stable = priorOk && formOk;
  const a = regretAbove && stable;
  const b = regretWash && rmseOk && biasOk && deepOk && stable;
  return { gated, passed: gated && (a || b), branch: a ? "a" : b ? "b" : undefined, checks };
}

export { STARTABLE_RANK, levelPriorN, neutralLevel };
