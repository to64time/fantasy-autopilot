/**
 * The dynasty study (docs/NBA-DYNASTY.md, pre-registered Oct 27 2026): from ESPN box scores 2003-2026 and
 * NBA-Stats ages, does an aging curve beat carrying a player's last season forward (B0) and a regression without age
 * (B1) on his points 1-5 seasons ahead; and does a draft-slot curve beat the round's mean for rookies and picks.
 * Pure functions over parsed rows; `tools/backtest-nba-dynasty.ts` reads the files and writes the report and the fit.
 */
import { type NbaPlayerGame, normalizeNbaName } from "@fa/ingest";
import { type AgingRule, DYNASTY_AGE, type DraftYear, type DynastyFeatures, type DynastyFit, agingDesign, draftSlotValue, projectSeasonAhead } from "@fa/models";
import type { Ruleset } from "@fa/rules";
import { scoreStatLine } from "@fa/scoring";
import { spearman } from "./run";

export const DYNASTY_STUDY = {
  maxK: 5,
  decay: 0.9,
  /** Rosterable slice: each origin's top 450 by `P_t` (30 teams × 15). */
  slice: 450,
  trainLastOutcome: 2017,
  testFirstOrigin: 2018,
  firstOrigin: 2005,
  /** Metric 3: levels within 10%, ages 4+ apart. */
  pairLevelGap: 0.1,
  pairAgeGap: 4,
  draftTrainLast: 2014,
  draftTestFirst: 2015,
  lambdaGrid: Array.from({ length: 30 }, (_, i) => (i + 1) / 100),
} as const;

export interface DynastySeasonLine {
  athleteId: string;
  name: string;
  games: number;
  points: number;
  /** Points scaled to an 82-game season. */
  scaled: number;
}

export interface DynastySeason {
  season: number;
  /** Median game count of the NBA teams. */
  length: number;
  lines: Map<string, DynastySeasonLine>;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2) : 0;
};

/** One season's regular-season lines (the caller passes the 30 NBA teams' rows only). A game played = minutes > 0. */
export function buildDynastySeason(season: number, games: readonly NbaPlayerGame[], ruleset: Ruleset, seasonGames = 82): DynastySeason {
  const teamGames = new Map<string, Set<string>>();
  const raw = new Map<string, { name: string; games: number; points: number }>();
  for (const g of games) {
    if (g.seasonType !== 2 || !g.team) continue;
    const set = teamGames.get(g.team) ?? new Set<string>();
    set.add(g.gameId);
    teamGames.set(g.team, set);
    if (!((g.stats.min ?? 0) > 0)) continue;
    const r = raw.get(g.athleteId) ?? { name: g.name, games: 0, points: 0 };
    r.games++;
    r.points += scoreStatLine(ruleset, g.position, g.stats).total;
    raw.set(g.athleteId, r);
  }
  const length = median([...teamGames.values()].map((s) => s.size).filter((n) => n >= 20));
  const lines = new Map<string, DynastySeasonLine>();
  for (const [id, r] of raw) lines.set(id, { athleteId: id, name: r.name, games: r.games, points: r.points, scaled: length ? (r.points * seasonGames) / length : 0 });
  return { season, length, lines };
}

/** NBA-Stats ages by ESPN id: a normalized name carried by one NBA-Stats player and one ESPN player that season. */
export function matchSeasonAges(season: DynastySeason, rows: ReadonlyArray<{ playerId: string; name: string; age: number }>): { ages: Map<string, number>; unmatched: number } {
  const byName = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const k = normalizeNbaName(r.name);
    const m = byName.get(k) ?? new Map<string, number>();
    m.set(r.playerId, r.age);
    byName.set(k, m);
  }
  const espnByName = new Map<string, number>();
  for (const l of season.lines.values()) espnByName.set(normalizeNbaName(l.name), (espnByName.get(normalizeNbaName(l.name)) ?? 0) + 1);
  const ages = new Map<string, number>();
  let unmatched = 0;
  for (const l of season.lines.values()) {
    const k = normalizeNbaName(l.name);
    const hit = byName.get(k);
    if (hit?.size === 1 && espnByName.get(k) === 1) ages.set(l.athleteId, [...hit.values()][0]!);
    else unmatched++;
  }
  return { ages, unmatched };
}

export interface DynastySample {
  athleteId: string;
  name: string;
  origin: number;
  features: DynastyFeatures;
  /** `P_{t+k}` at index k − 1; undefined past the last season. */
  outcomes: Array<number | undefined>;
}

/** Players who played in `t` or `t − 1` with a known age in `t`; outcomes 0 when they did not play. */
export function buildDynastySamples(seasons: ReadonlyMap<number, DynastySeason>, ages: ReadonlyMap<number, ReadonlyMap<string, number>>, opts: { firstOrigin: number; lastSeason: number; maxK: number }): DynastySample[] {
  const out: DynastySample[] = [];
  for (let t = opts.firstOrigin; t < opts.lastSeason; t++) {
    const cur = seasons.get(t);
    const prev = seasons.get(t - 1);
    const prev2 = seasons.get(t - 2);
    if (!cur) continue;
    const ids = new Set([...cur.lines.keys(), ...(prev?.lines.keys() ?? [])]);
    for (const id of ids) {
      const ageT = ages.get(t)?.get(id) ?? (ages.get(t - 1)?.get(id) !== undefined ? ages.get(t - 1)!.get(id)! + 1 : undefined);
      if (ageT === undefined) continue;
      const l0 = cur.lines.get(id);
      const features: DynastyFeatures = {
        p0: l0?.scaled ?? 0,
        p1: prev?.lines.get(id)?.scaled ?? 0,
        p2: prev2?.lines.get(id)?.scaled ?? 0,
        rate: l0 && l0.games > 0 ? (82 * l0.points) / l0.games : 0,
        age: ageT,
      };
      const outcomes: Array<number | undefined> = [];
      for (let k = 1; k <= opts.maxK; k++) {
        const s = seasons.get(t + k);
        outcomes.push(t + k <= opts.lastSeason && s ? s.lines.get(id)?.scaled ?? 0 : undefined);
      }
      out.push({ athleteId: id, name: l0?.name ?? prev?.lines.get(id)?.name ?? id, origin: t, features, outcomes });
    }
  }
  return out;
}

/** Least squares with standardized columns and a tiny ridge, by Gaussian elimination with partial pivoting. */
export function ols(X: readonly number[][], y: readonly number[], ridge = 1e-8): number[] {
  const p = X[0]?.length ?? 0;
  const scale = Array.from({ length: p }, (_, j) => Math.sqrt(X.reduce((s, r) => s + r[j]! * r[j]!, 0) / Math.max(1, X.length)) || 1);
  const A = Array.from({ length: p }, () => new Array<number>(p + 1).fill(0));
  for (let i = 0; i < X.length; i++) {
    const r = X[i]!.map((v, j) => v / scale[j]!);
    for (let a = 0; a < p; a++) {
      A[a]![p]! += r[a]! * y[i]!;
      for (let b = 0; b < p; b++) A[a]![b]! += r[a]! * r[b]!;
    }
  }
  for (let a = 0; a < p; a++) A[a]![a]! += ridge * X.length;
  for (let c = 0; c < p; c++) {
    let best = c;
    for (let r = c + 1; r < p; r++) if (Math.abs(A[r]![c]!) > Math.abs(A[best]![c]!)) best = r;
    [A[c], A[best]] = [A[best]!, A[c]!];
    const piv = A[c]![c]!;
    if (Math.abs(piv) < 1e-15) continue;
    for (let r = 0; r < p; r++) {
      if (r === c) continue;
      const f = A[r]![c]! / piv;
      if (f === 0) continue;
      for (let k = c; k <= p; k++) A[r]![k]! -= f * A[c]![k]!;
    }
  }
  return A.map((row, j) => (Math.abs(row[j]!) < 1e-15 ? 0 : row[p]! / row[j]! / scale[j]!));
}

type FitRule = Exclude<AgingRule, "B0">;

/** One coefficient vector per horizon, fitted on the given samples' known outcomes. */
export function fitAging(rule: AgingRule, samples: readonly DynastySample[], maxK: number, keep: (s: DynastySample, k: number) => boolean = () => true): DynastyFit["aging"] {
  const horizons = [];
  for (let k = 1; k <= maxK; k++) {
    if (rule === "B0") {
      horizons.push({ k, coef: [] });
      continue;
    }
    const pairs = samples.filter((s) => s.outcomes[k - 1] !== undefined && keep(s, k));
    const coef = ols(
      pairs.map((s) => agingDesign(rule as FitRule, s.features)),
      pairs.map((s) => s.outcomes[k - 1]!),
    );
    horizons.push({ k, coef });
  }
  return { rule, ageCenter: DYNASTY_AGE.center, ageMin: DYNASTY_AGE.min, ageMax: DYNASTY_AGE.max, horizons };
}

const asFit = (aging: DynastyFit["aging"]): DynastyFit => ({ version: "study", fittedAt: "", window: { seasons: 5, decay: DYNASTY_STUDY.decay }, aging, draft: { rule: "R0", years: [] }, seasonGames: 82 });

const rmse = (errs: number[]) => (errs.length ? Math.sqrt(errs.reduce((s, e) => s + e * e, 0) / errs.length) : Number.NaN);

/** Each origin's top `slice` samples by `P_t`. */
export function rosterableSlice(samples: readonly DynastySample[], slice: number = DYNASTY_STUDY.slice): Set<DynastySample> {
  const byOrigin = new Map<number, DynastySample[]>();
  for (const s of samples) byOrigin.set(s.origin, [...(byOrigin.get(s.origin) ?? []), s]);
  const out = new Set<DynastySample>();
  for (const list of byOrigin.values()) for (const s of [...list].sort((a, b) => b.features.p0 - a.features.p0).slice(0, slice)) out.add(s);
  return out;
}

export interface AgingEvaluation {
  rule: AgingRule;
  byK: Array<{ k: number; n: number; rmseAll: number; nSlice: number; rmseSlice: number; meanPredSlice: number; meanActualSlice: number }>;
  /** `Σ_k 0.9^{k−1} RMSE_k` on the slice and on every sample. */
  summarySlice: number;
  summaryAll: number;
  /** Metric 2: mean Spearman of predicted vs realized DV within each fully observed origin's slice. */
  dvSpearman: number;
  dvByOrigin: Array<{ origin: number; n: number; rho: number }>;
  /** Metric 3. */
  agePairs: { pairs: number; correct: number; share: number };
}

export function evaluateAging(aging: DynastyFit["aging"], test: readonly DynastySample[], maxK: number = DYNASTY_STUDY.maxK): AgingEvaluation {
  const fit = asFit(aging);
  const slice = rosterableSlice(test);
  const pred = new Map<DynastySample, number[]>(test.map((s) => [s, Array.from({ length: maxK }, (_, i) => projectSeasonAhead(fit, s.features, i + 1))]));
  const w = (k: number) => DYNASTY_STUDY.decay ** (k - 1);
  const byK = [];
  for (let k = 1; k <= maxK; k++) {
    const known = test.filter((s) => s.outcomes[k - 1] !== undefined);
    const inSlice = known.filter((s) => slice.has(s));
    const err = (s: DynastySample) => pred.get(s)![k - 1]! - s.outcomes[k - 1]!;
    byK.push({
      k,
      n: known.length,
      rmseAll: rmse(known.map(err)),
      nSlice: inSlice.length,
      rmseSlice: rmse(inSlice.map(err)),
      meanPredSlice: inSlice.reduce((s, x) => s + pred.get(x)![k - 1]!, 0) / Math.max(1, inSlice.length),
      meanActualSlice: inSlice.reduce((s, x) => s + x.outcomes[k - 1]!, 0) / Math.max(1, inSlice.length),
    });
  }
  const full = [...slice].filter((s) => s.outcomes.every((o) => o !== undefined));
  const dv = (xs: readonly number[]) => xs.reduce((s, v, i) => s + v * w(i + 1), 0);
  const origins = [...new Set(full.map((s) => s.origin))].sort((a, b) => a - b);
  const dvByOrigin = origins.map((o) => {
    const list = full.filter((s) => s.origin === o);
    return { origin: o, n: list.length, rho: spearman(list.map((s) => dv(pred.get(s)!)), list.map((s) => dv(s.outcomes as number[]))) };
  });
  let pairs = 0;
  let correct = 0;
  for (const o of origins) {
    const list = full.filter((s) => s.origin === o);
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i]!;
        const b = list[j]!;
        const top = Math.max(a.features.p0, b.features.p0);
        if (top <= 0 || Math.abs(a.features.p0 - b.features.p0) > DYNASTY_STUDY.pairLevelGap * top) continue;
        if (Math.abs(a.features.age - b.features.age) < DYNASTY_STUDY.pairAgeGap) continue;
        const real = dv(a.outcomes as number[]) - dv(b.outcomes as number[]);
        if (real === 0) continue;
        const p = dv(pred.get(a)!) - dv(pred.get(b)!);
        pairs++;
        correct += p === 0 ? 0.5 : Math.sign(p) === Math.sign(real) ? 1 : 0;
      }
  }
  return {
    rule: aging.rule,
    byK,
    summarySlice: byK.reduce((s, x) => s + w(x.k) * x.rmseSlice, 0),
    summaryAll: byK.reduce((s, x) => s + w(x.k) * x.rmseAll, 0),
    dvSpearman: dvByOrigin.reduce((s, x) => s + x.rho, 0) / Math.max(1, dvByOrigin.length),
    dvByOrigin,
    agePairs: { pairs, correct, share: pairs ? correct / pairs : Number.NaN },
  };
}

/** Leave-one-origin-season-out CV on the training pairs: `Σ_k 0.9^{k−1} RMSE_k` over every training pair. */
export function crossValidateAging(rule: AgingRule, train: readonly DynastySample[], trainLastOutcome: number, maxK: number = DYNASTY_STUDY.maxK): { summary: number; byK: number[] } {
  const keep = (s: DynastySample, k: number) => s.origin + k <= trainLastOutcome;
  const origins = [...new Set(train.map((s) => s.origin))];
  const errs: number[][] = Array.from({ length: maxK }, () => []);
  for (const o of origins) {
    const aging = fitAging(rule, train.filter((s) => s.origin !== o), maxK, keep);
    const fit = asFit(aging);
    for (const s of train)
      if (s.origin === o)
        for (let k = 1; k <= maxK; k++) if (s.outcomes[k - 1] !== undefined && keep(s, k)) errs[k - 1]!.push(projectSeasonAhead(fit, s.features, k) - s.outcomes[k - 1]!);
  }
  const byK = errs.map(rmse);
  return { summary: byK.reduce((s, v, i) => s + DYNASTY_STUDY.decay ** i * v, 0), byK };
}

// ---- B. Draft slots ----

export interface DraftPickRow {
  draft: number;
  round: 1 | 2;
  overall: number;
  name: string;
}

export interface DraftSample extends DraftPickRow {
  athleteId?: string;
  /** `P` in career year y at index y − 1 (0 when he did not play; undefined past the last season). */
  outcomes: Array<number | undefined>;
}

/** Each pick's player: the unique ESPN player with its normalized name whose first season is `d + 1 … d + 3`. */
export function buildDraftSamples(picks: readonly DraftPickRow[], seasons: ReadonlyMap<number, DynastySeason>, opts: { lastSeason: number; maxY: number }): { samples: DraftSample[]; matched: number; unmatched: number } {
  const first = new Map<string, { season: number; name: string }>();
  for (const s of [...seasons.keys()].sort((a, b) => a - b)) for (const l of seasons.get(s)!.lines.values()) if (!first.has(l.athleteId)) first.set(l.athleteId, { season: s, name: l.name });
  const byName = new Map<string, string[]>();
  for (const [id, f] of first) {
    const k = normalizeNbaName(f.name);
    byName.set(k, [...(byName.get(k) ?? []), id]);
  }
  let matched = 0;
  const samples = picks.map((p) => {
    const ids = (byName.get(normalizeNbaName(p.name)) ?? []).filter((id) => {
      const f = first.get(id)!.season;
      return f >= p.draft + 1 && f <= p.draft + 3;
    });
    const athleteId = ids.length === 1 ? ids[0] : undefined;
    if (athleteId) matched++;
    const outcomes: Array<number | undefined> = [];
    for (let y = 1; y <= opts.maxY; y++) {
      const s = p.draft + y;
      outcomes.push(s > opts.lastSeason || !seasons.has(s) ? undefined : athleteId ? seasons.get(s)!.lines.get(athleteId)?.scaled ?? 0 : 0);
    }
    return { ...p, athleteId, outcomes };
  });
  return { samples, matched, unmatched: picks.length - matched };
}

/** Per career year: R0's round means and S1's `c + b·exp(−λ(n−1))` (λ by grid, b and c by OLS). */
export function fitDraft(samples: readonly DraftSample[], maxY: number, keep: (s: DraftSample, y: number) => boolean = () => true): DraftYear[] {
  const years: DraftYear[] = [];
  for (let y = 1; y <= maxY; y++) {
    const list = samples.filter((s) => s.outcomes[y - 1] !== undefined && keep(s, y));
    const mean = (xs: DraftSample[]) => xs.reduce((s, x) => s + x.outcomes[y - 1]!, 0) / Math.max(1, xs.length);
    const round1 = mean(list.filter((s) => s.round === 1));
    const round2 = mean(list.filter((s) => s.round === 2));
    let best = { sse: Number.POSITIVE_INFINITY, c: 0, b: 0, lambda: DYNASTY_STUDY.lambdaGrid[0] as number };
    for (const lambda of DYNASTY_STUDY.lambdaGrid) {
      const [c, b] = ols(list.map((s) => [1, Math.exp(-lambda * (s.overall - 1))]), list.map((s) => s.outcomes[y - 1]!), 0);
      const sse = list.reduce((acc, s) => acc + (c! + b! * Math.exp(-lambda * (s.overall - 1)) - s.outcomes[y - 1]!) ** 2, 0);
      if (sse < best.sse) best = { sse, c: c!, b: b!, lambda };
    }
    years.push({ y, c: best.c, b: best.b, lambda: best.lambda, round1, round2 });
  }
  return years;
}

export function evaluateDraft(rule: "R0" | "S1", years: DraftYear[], test: readonly DraftSample[], maxY: number): { byY: Array<{ y: number; n: number; rmse: number }>; summary: number } {
  const fit: DynastyFit = { ...asFit({ rule: "B0", ageCenter: 27, ageMin: 19, ageMax: 39, horizons: [] }), draft: { rule, years } };
  const byY = [];
  for (let y = 1; y <= maxY; y++) {
    const list = test.filter((s) => s.outcomes[y - 1] !== undefined);
    byY.push({ y, n: list.length, rmse: rmse(list.map((s) => draftSlotValue(fit, s.overall, y) - s.outcomes[y - 1]!)) });
  }
  return { byY, summary: byY.reduce((s, x) => s + DYNASTY_STUDY.decay ** (x.y - 1) * x.rmse, 0) };
}

// ---- A-2. A lost season ----

export type LostSeasonVariant = "asIs" | "skip" | "skipAged";

export interface LostSeasonEvaluation {
  variant: LostSeasonVariant;
  byK: Array<{ k: number; n: number; rmse: number }>;
  summary: number;
}

/**
 * Players with no game in origin `t`, games in `t − 1` and in `t + 1` (docs/NBA-DYNASTY.md → A-2), scored on
 * `P_{t+k}`, k = 2..5, under the three variants with the given (train-fitted) coefficients.
 */
export function lostSeasonStudy(seasons: ReadonlyMap<number, DynastySeason>, ages: ReadonlyMap<number, ReadonlyMap<string, number>>, aging: DynastyFit["aging"], opts: { origins: [number, number]; lastOutcome: number }): LostSeasonEvaluation[] {
  const fit = asFit(aging);
  const scaled = (s: number, id: string) => seasons.get(s)?.lines.get(id)?.scaled ?? 0;
  const errs: Record<LostSeasonVariant, number[][]> = { asIs: [[], [], [], []], skip: [[], [], [], []], skipAged: [[], [], [], []] };
  for (let t = opts.origins[0]; t <= opts.origins[1]; t++) {
    const prev = seasons.get(t - 1);
    if (!prev || !seasons.get(t + 1)) continue;
    for (const [id, l1] of prev.lines) {
      if (seasons.get(t)?.lines.has(id) || !seasons.get(t + 1)!.lines.has(id)) continue;
      const age = ages.get(t - 1)?.get(id) !== undefined ? ages.get(t - 1)!.get(id)! + 1 : ages.get(t + 1)?.get(id) !== undefined ? ages.get(t + 1)!.get(id)! - 1 : undefined;
      if (age === undefined) continue;
      const asIs: DynastyFeatures = { p0: 0, p1: l1.scaled, p2: scaled(t - 2, id), rate: 0, age };
      const shifted = { p0: l1.scaled, p1: scaled(t - 2, id), p2: scaled(t - 3, id), rate: l1.games > 0 ? (82 * l1.points) / l1.games : 0 };
      for (let k = 2; k <= 5; k++) {
        if (t + k > opts.lastOutcome || !seasons.has(t + k)) continue;
        const actual = scaled(t + k, id);
        errs.asIs[k - 2]!.push(projectSeasonAhead(fit, asIs, k) - actual);
        errs.skip[k - 2]!.push(projectSeasonAhead(fit, { ...shifted, age: age - 1 }, k + 1) - actual);
        errs.skipAged[k - 2]!.push(projectSeasonAhead(fit, { ...shifted, age }, k) - actual);
      }
    }
  }
  return (Object.keys(errs) as LostSeasonVariant[]).map((variant) => {
    const byK = errs[variant].map((e, i) => ({ k: i + 2, n: e.length, rmse: rmse(e) }));
    return { variant, byK, summary: byK.reduce((s, x) => s + (x.n ? DYNASTY_STUDY.decay ** (x.k - 2) * x.rmse : 0), 0) };
  });
}
