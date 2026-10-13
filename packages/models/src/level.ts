/**
 * In-season level term (docs/MODEL.md → "F. In-season level term"): the shrunk mean residual of this season's
 * calibrated forecasts so far, per position, applied after calibration. Two forms:
 *   add: level = Σ(actual − projected) / (n + n0), added to the calibrated mean-if-plays;
 *   mul: level = (n·R + n0) / (n + n0) with R = Σactual / Σprojected, a shrunk ratio multiplied in.
 * n0 is the prior strength in player-weeks: `priorWeeks` × the position's startable rank count (so every position
 * shrinks on the same time scale), or `priorPlayerWeeks` when given (ATMFL's replica: 200 player-weeks).
 * The samples are this season's played player-weeks with a raw projection ≥ 2 (the calibration's own cut), ranked in
 * the startable tier (`tier: "start"`) or anywhere on the page (`tier: "all"`). Nothing here looks at the week being
 * forecast: callers pass only earlier weeks' samples.
 */
import type { FantasyPosition } from "@fa/players";
import { STARTABLE_RANK, type Tier, tierOf } from "./availability";

export interface SeasonLevelSpec {
  form: "add" | "mul";
  /** Prior strength in weeks-equivalent: n0 = priorWeeks × STARTABLE_RANK[position]. Infinity = no level. */
  priorWeeks: number;
  /** Which ranked player-weeks feed the residual store. */
  tier: "start" | "all";
  /** n0 in player-weeks directly (overrides `priorWeeks`); the ATMFL replica uses 200. */
  priorPlayerWeeks?: number;
}

export interface LevelSample {
  position: FantasyPosition;
  rank: number;
  /** Calibrated mean if he plays (the forecast the level corrects). */
  projected: number;
  /** The raw projection before calibration (samples below 2 are dropped, as in the calibration fit). */
  rawIfPlays: number;
  actual: number;
  played: boolean;
}

export type SeasonLevels = Record<FantasyPosition, number>;

export const LEVEL_MIN_RAW = 2;

export function levelSampleOk(spec: Pick<SeasonLevelSpec, "tier">, s: LevelSample): boolean {
  if (!s.played || s.rawIfPlays < LEVEL_MIN_RAW) return false;
  return spec.tier === "all" || tierOf(s.position, s.rank) === "start";
}

export function levelPriorN(spec: SeasonLevelSpec, position: FantasyPosition): number {
  return spec.priorPlayerWeeks ?? spec.priorWeeks * STARTABLE_RANK[position];
}

/** The neutral level: 0 for the additive form, 1 for the multiplicative. */
export function neutralLevel(form: SeasonLevelSpec["form"]): number {
  return form === "mul" ? 1 : 0;
}

/** Per-position level from the season's samples so far (only those passing `levelSampleOk` count). */
export function fitSeasonLevel(spec: SeasonLevelSpec, samples: Iterable<LevelSample>): SeasonLevels {
  const n: Record<string, number> = {};
  const sumA: Record<string, number> = {};
  const sumP: Record<string, number> = {};
  for (const s of samples) {
    if (!levelSampleOk(spec, s)) continue;
    n[s.position] = (n[s.position] ?? 0) + 1;
    sumA[s.position] = (sumA[s.position] ?? 0) + s.actual;
    sumP[s.position] = (sumP[s.position] ?? 0) + s.projected;
  }
  const out = {} as SeasonLevels;
  for (const pos of ["QB", "RB", "WR", "TE", "K", "DEF"] as FantasyPosition[]) {
    const k = n[pos] ?? 0;
    const n0 = levelPriorN(spec, pos);
    out[pos] = levelFromSums(spec.form, k, sumA[pos] ?? 0, sumP[pos] ?? 0, n0);
  }
  return out;
}

/** The shrinkage arithmetic on its own (tested directly). */
export function levelFromSums(form: SeasonLevelSpec["form"], n: number, sumActual: number, sumProjected: number, n0: number): number {
  if (!Number.isFinite(n0)) return neutralLevel(form);
  if (n + n0 <= 0) return neutralLevel(form);
  if (form === "add") return (sumActual - sumProjected) / (n + n0);
  if (n === 0 || sumProjected <= 0) return 1;
  const ratio = sumActual / sumProjected;
  return (n * ratio + n0) / (n + n0);
}

/** Apply a position's level to a calibrated mean-if-plays. */
export function applyLevel(spec: Pick<SeasonLevelSpec, "form">, level: number, meanIfPlays: number): number {
  const out = spec.form === "mul" ? meanIfPlays * level : meanIfPlays + level;
  return Math.max(0, out);
}

export interface EbPrior {
  /** Pooled within-season residual variance. */
  sigma2: number;
  /** Between-season variance of the season-mean residual after removing sampling variance (0 when none remains). */
  tau2: number;
  /** Between-season SD of the season level (√tau2). */
  tau: number;
  /** n0 = sigma2 / tau2 in player-weeks (Infinity when tau2 ≤ 0). */
  n0: number;
  /** n0 in weeks-equivalent for the position (n0 / STARTABLE_RANK). */
  priorWeeks: number;
  seasons: number;
  /** The season means that went in. */
  means: number[];
}

/**
 * Empirical-Bayes prior strength from earlier seasons' residuals (actual − calibrated mean-if-plays, one array per
 * season): n0 = σ²_resid / τ²_level with τ² = Var(season means) − mean(σ²/n_s). Fewer than two seasons, or no
 * between-season variance left: an infinite prior (the level never moves).
 */
export function ebPriorWeeks(position: FantasyPosition, residualsBySeason: readonly (readonly number[])[]): EbPrior {
  const seasons = residualsBySeason.filter((r) => r.length >= 2);
  const means = seasons.map((r) => r.reduce((a, b) => a + b, 0) / r.length);
  let ss = 0, df = 0, sampling = 0;
  seasons.forEach((r, i) => {
    const m = means[i]!;
    const s2 = r.reduce((a, b) => a + (b - m) ** 2, 0) / (r.length - 1);
    ss += s2 * (r.length - 1);
    df += r.length - 1;
    sampling += s2 / r.length;
  });
  const sigma2 = df > 0 ? ss / df : 0;
  if (seasons.length < 2) return { sigma2, tau2: 0, tau: 0, n0: Infinity, priorWeeks: Infinity, seasons: seasons.length, means };
  const grand = means.reduce((a, b) => a + b, 0) / means.length;
  const between = means.reduce((a, b) => a + (b - grand) ** 2, 0) / (means.length - 1);
  const tau2 = Math.max(0, between - sampling / seasons.length);
  const n0 = tau2 > 0 ? sigma2 / tau2 : Infinity;
  return { sigma2, tau2, tau: Math.sqrt(tau2), n0, priorWeeks: n0 / STARTABLE_RANK[position], seasons: seasons.length, means };
}

export type LevelTier = Tier;
