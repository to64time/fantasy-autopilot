/**
 * Study C (docs/NBA-DYNASTY.md → C, pre-registered Oct 28 2026): after a team's first N games of the current season,
 * do a player's games so far move his later seasons (k = 2..5) beyond A2's features? Candidates C1 (this season's rate
 * blended into last season's, shrunk by K) and C2 (this season's rate and availability as features), one fit per
 * horizon and checkpoint; C* chosen on train by leave-one-origin-out cross-validation; per checkpoint, C* ships where it
 * beats A2 on both the slice RMSE summary and the later-seasons rank on test. Pure functions over the samples;
 * `tools/backtest-nba-dynasty-start.ts` reads the files and writes the report and the fit.
 */
import { type AgingHorizon, DYNASTY_AGE, type DynastyFit, type StartFeatures, type StartRule, agingDesign, projectSeasonAhead, startDesign } from "@fa/models";
import { DYNASTY_STUDY, type DynastySample, ols, rosterableSlice } from "./nba-dynasty";
import { spearman } from "./run";

export const START_STUDY = {
  checkpoints: [5, 10, 20, 41, 60] as const,
  kGrid: [10, 20, 41, 82] as const,
  minK: 2,
  maxK: 5,
  /** Train pairs: `t + k ≤ 2017`; test origins from 2018. */
  trainLastOutcome: DYNASTY_STUDY.trainLastOutcome,
  testFirstOrigin: DYNASTY_STUDY.testFirstOrigin,
  decay: DYNASTY_STUDY.decay,
} as const;

export interface StartSample extends DynastySample {
  /** The start features at each checkpoint (by team games `n`). */
  start: Record<number, StartFeatures>;
}

/** A's samples with the next season's start at each checkpoint; samples whose next season is not loaded are left out. */
export function buildStartSamples(samples: readonly DynastySample[], startOf: (season: number, n: number) => ((athleteId: string) => StartFeatures) | undefined, checkpoints: readonly number[] = START_STUDY.checkpoints): StartSample[] {
  const out: StartSample[] = [];
  for (const s of samples) {
    const start: Record<number, StartFeatures> = {};
    let ok = true;
    for (const n of checkpoints) {
      const f = startOf(s.origin + 1, n);
      if (!f) {
        ok = false;
        break;
      }
      start[n] = f(s.athleteId);
    }
    if (ok) out.push({ ...s, start });
  }
  return out;
}

const w = (k: number) => START_STUDY.decay ** (k - START_STUDY.minK);
const rmse = (errs: number[]) => (errs.length ? Math.sqrt(errs.reduce((s, e) => s + e * e, 0) / errs.length) : Number.NaN);

/** Coefficients per horizon k = 2..5 at checkpoint `n`, on players with a game so far and a known outcome. */
export function fitStart(rule: StartRule, K: number, samples: readonly StartSample[], n: number, keep: (s: StartSample, k: number) => boolean = () => true): AgingHorizon[] {
  const horizons: AgingHorizon[] = [];
  for (let k = START_STUDY.minK; k <= START_STUDY.maxK; k++) {
    const pairs = samples.filter((s) => s.start[n]!.g >= 1 && s.outcomes[k - 1] !== undefined && keep(s, k));
    horizons.push({ k, coef: pairs.length ? ols(pairs.map((s) => startDesign(rule, s.features, s.start[n]!, DYNASTY_AGE, K)), pairs.map((s) => s.outcomes[k - 1]!)) : [] });
  }
  return horizons;
}

export type StartPredictor = (s: StartSample, n: number, k: number) => number;

/** A candidate's predictor from its fitted checkpoints. */
export function startPredictor(rule: StartRule, K: number, byN: ReadonlyMap<number, AgingHorizon[]>): StartPredictor {
  return (s, n, k) => {
    const h = byN.get(n)?.find((x) => x.k === k);
    if (!h || !h.coef.length) return Number.NaN;
    return Math.max(0, startDesign(rule, s.features, s.start[n]!, DYNASTY_AGE, K).reduce((acc, v, i) => acc + v * (h.coef[i] ?? 0), 0));
  };
}

/** A2's predictor (the live curve), ignoring the start. */
export function a2Predictor(aging: DynastyFit["aging"]): StartPredictor {
  const fit: DynastyFit = { version: "study", fittedAt: "", window: { seasons: 5, decay: START_STUDY.decay }, aging, draft: { rule: "R0", years: [] }, seasonGames: 82 };
  return (s, _n, k) => projectSeasonAhead(fit, s.features, k);
}

/**
 * Leave-one-origin-out cross-validation on train: RMSE per (n, k) over the training pairs with a game so far, summed with
 * `0.9^{k−2}` over k and over the checkpoints.
 */
export function crossValidateStart(rule: StartRule, K: number, train: readonly StartSample[], opts: { trainLastOutcome: number; checkpoints?: readonly number[] } = { trainLastOutcome: START_STUDY.trainLastOutcome }): { summary: number; byN: Array<{ n: number; byK: number[]; summary: number }> } {
  const checkpoints = opts.checkpoints ?? START_STUDY.checkpoints;
  const keep = (s: StartSample, k: number) => s.origin + k <= opts.trainLastOutcome;
  const origins = [...new Set(train.map((s) => s.origin))];
  const byN = checkpoints.map((n) => {
    const errs: number[][] = Array.from({ length: START_STUDY.maxK - START_STUDY.minK + 1 }, () => []);
    for (const o of origins) {
      const pred = startPredictor(rule, K, new Map([[n, fitStart(rule, K, train.filter((s) => s.origin !== o), n, keep)]]));
      for (const s of train) {
        if (s.origin !== o || s.start[n]!.g < 1) continue;
        for (let k = START_STUDY.minK; k <= START_STUDY.maxK; k++) if (s.outcomes[k - 1] !== undefined && keep(s, k)) errs[k - START_STUDY.minK]!.push(pred(s, n, k) - s.outcomes[k - 1]!);
      }
    }
    const byK = errs.map(rmse);
    return { n, byK, summary: byK.reduce((acc, v, i) => acc + w(i + START_STUDY.minK) * v, 0) };
  });
  return { summary: byN.reduce((acc, x) => acc + x.summary, 0), byN };
}

export interface StartEvaluation {
  n: number;
  /** Test players with a game so far at this checkpoint. */
  players: number;
  byK: Array<{ k: number; nAll: number; rmseAll: number; nSlice: number; rmseSlice: number; meanPredSlice: number; meanActualSlice: number }>;
  summarySlice: number;
  summaryAll: number;
  /** Metric 2: Spearman of predicted vs realized later-seasons value within each fully observed origin's slice. */
  dvSpearman: number;
  dvByOrigin: Array<{ origin: number; n: number; rho: number }>;
  /** Informational: A-2's players (no game in the origin season, playing now). */
  lostSeason: { n: number; rmseK2: number };
}

/** The test metrics of a predictor at checkpoint `n`, on the players with a game so far (A2 is scored on the same). */
export function evaluateStart(pred: StartPredictor, test: readonly StartSample[], n: number): StartEvaluation {
  const slice = rosterableSlice(test);
  const players = test.filter((s) => s.start[n]!.g >= 1);
  const byK: StartEvaluation["byK"] = [];
  for (let k = START_STUDY.minK; k <= START_STUDY.maxK; k++) {
    const known = players.filter((s) => s.outcomes[k - 1] !== undefined);
    const inSlice = known.filter((s) => slice.has(s));
    const err = (s: StartSample) => pred(s, n, k) - s.outcomes[k - 1]!;
    byK.push({
      k,
      nAll: known.length,
      rmseAll: rmse(known.map(err)),
      nSlice: inSlice.length,
      rmseSlice: rmse(inSlice.map(err)),
      meanPredSlice: inSlice.reduce((acc, s) => acc + pred(s, n, k), 0) / Math.max(1, inSlice.length),
      meanActualSlice: inSlice.reduce((acc, s) => acc + s.outcomes[k - 1]!, 0) / Math.max(1, inSlice.length),
    });
  }
  const full = players.filter((s) => slice.has(s) && s.outcomes.slice(START_STUDY.minK - 1, START_STUDY.maxK).every((o) => o !== undefined));
  const dv = (xs: readonly number[]) => xs.reduce((acc, v, i) => acc + v * w(i + START_STUDY.minK), 0);
  const origins = [...new Set(full.map((s) => s.origin))].sort((a, b) => a - b);
  const dvByOrigin = origins.map((o) => {
    const list = full.filter((s) => s.origin === o);
    const predicted = list.map((s) => dv(Array.from({ length: START_STUDY.maxK - START_STUDY.minK + 1 }, (_, i) => pred(s, n, i + START_STUDY.minK))));
    const realized = list.map((s) => dv(s.outcomes.slice(START_STUDY.minK - 1, START_STUDY.maxK) as number[]));
    return { origin: o, n: list.length, rho: spearman(predicted, realized) };
  });
  const lost = players.filter((s) => s.features.p0 === 0 && s.features.p1 > 0 && s.outcomes[1] !== undefined);
  return {
    n,
    players: players.length,
    byK,
    summarySlice: byK.reduce((acc, x) => acc + w(x.k) * x.rmseSlice, 0),
    summaryAll: byK.reduce((acc, x) => acc + w(x.k) * x.rmseAll, 0),
    dvSpearman: dvByOrigin.reduce((acc, x) => acc + x.rho, 0) / Math.max(1, dvByOrigin.length),
    dvByOrigin,
    lostSeason: { n: lost.length, rmseK2: rmse(lost.map((s) => pred(s, n, 2) - s.outcomes[1]!)) },
  };
}

/** The promotion rule per checkpoint: C* beats A2 on both the slice summary and the rank. */
export function startShips(c: StartEvaluation, a2: StartEvaluation): boolean {
  return c.summarySlice < a2.summarySlice && c.dvSpearman > a2.dvSpearman;
}

export { agingDesign };
