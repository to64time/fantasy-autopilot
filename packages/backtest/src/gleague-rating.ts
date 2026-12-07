/**
 * The G League player rating study (docs/GLEAGUE-RATING.md, pre-registered Dec 6 2026; Kyle: "Full backtested model
 * first"). Pure functions: the sample, the outcome, the two arms (B: age + draft slot; R: B plus G League production),
 * the penalty search, the scores and the gates. The tool `tools/backtest-gleague-rating.ts` reads the files.
 * Deterministic: Newton steps from zero, a seeded bootstrap (20261206).
 */

export const GR_STUDY = {
  id: "GR",
  build: [2019, 2020, 2021] as const,
  test: [2022, 2023] as const,
  minGames: 10,
  window: 3,
  hitGames: 40,
  hitMpg: 15,
  lambdas: [0.01, 0.03, 0.1, 0.3, 1, 3, 10] as const,
  topK: 15,
  bootstrap: 1000,
  seed: 20261206,
} as const;

/** One G League player-season from `fixtures/ingest/nba/gleague-espn-player-seasons.csv` (season = ESPN end year). */
export interface GleagueSeason {
  season: number;
  athleteId: string;
  name: string;
  dateOfBirth?: string;
  games: number;
  min: number;
  pts: number;
  reb: number;
  ast: number;
  stl: number;
  blk: number;
  tov: number;
  fga: number;
  fta: number;
}

/** One player's NBA regular season: games with minutes, total minutes, Hawks fantasy points. */
export interface NbaSeasonLine {
  games: number;
  min: number;
  points: number;
}
/** season → athleteId → line. */
export type NbaSeasons = ReadonlyMap<number, ReadonlyMap<string, NbaSeasonLine>>;

export interface DraftPick {
  draft: number;
  overall: number;
  name: string;
}

export interface GrSample {
  season: number;
  athleteId: string;
  name: string;
  age: number;
  drafted: 0 | 1;
  /** ln(overall pick) when drafted, else 0 (the drafted flag carries the rest). */
  logSlot: number;
  per36: { pts: number; reb: number; ast: number; stl: number; blk: number; tov: number };
  ts: number;
  mpg: number;
  nbaGamesBefore: number;
  hit: 0 | 1;
  /** Hawks fantasy points in the three NBA seasons after (reported, not gated). */
  points3: number;
}

export interface GrCounts {
  rows: number;
  underMinGames: number;
  outsideSeasons: number;
  noBirthDate: number;
  draftNameConflict: number;
  alreadyRotation: number;
  samples: number;
}

export function grNameKey(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\b(jr|sr|ii|iii|iv)\b\.?/g, "")
    .replace(/[^a-z]/g, "");
}

const isRotation = (l: NbaSeasonLine | undefined) => !!l && l.games >= GR_STUDY.hitGames && l.min / l.games >= GR_STUDY.hitMpg;

/** Age in years on Dec 31 of the season's first calendar year. */
export function ageAt(dateOfBirth: string, season: number): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateOfBirth);
  if (!m) return undefined;
  const ref = Date.UTC(season - 1, 11, 31);
  const dob = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return (ref - dob) / (365.2425 * 86_400_000);
}

/**
 * The study's sample: each G League player-season of the build and test seasons with at least 10 games, a date of birth,
 * an unambiguous draft status, and no NBA rotation season in or before it. Counts every row left out.
 */
export function buildGrSamples(rows: readonly GleagueSeason[], nba: NbaSeasons, picks: readonly DraftPick[], seasons: readonly number[] = [...GR_STUDY.build, ...GR_STUDY.test]): { samples: GrSample[]; counts: GrCounts } {
  const byName = new Map<string, DraftPick[]>();
  for (const p of picks) {
    const k = grNameKey(p.name);
    byName.set(k, [...(byName.get(k) ?? []), p]);
  }
  const nbaYears = [...nba.keys()].sort((a, b) => a - b);
  const counts: GrCounts = { rows: rows.length, underMinGames: 0, outsideSeasons: 0, noBirthDate: 0, draftNameConflict: 0, alreadyRotation: 0, samples: 0 };
  const samples: GrSample[] = [];
  for (const r of rows) {
    if (!seasons.includes(r.season)) { counts.outsideSeasons++; continue; }
    if (r.games < GR_STUDY.minGames) { counts.underMinGames++; continue; }
    const age = r.dateOfBirth ? ageAt(r.dateOfBirth, r.season) : undefined;
    if (age === undefined) { counts.noBirthDate++; continue; }
    // Drafted by the season: a pick of draft d plays from season d + 1. Two picks of that name by then: left out.
    const known = (byName.get(grNameKey(r.name)) ?? []).filter((p) => p.draft <= r.season - 1);
    if (known.length > 1) { counts.draftNameConflict++; continue; }
    if (nbaYears.some((y) => y <= r.season && isRotation(nba.get(y)?.get(r.athleteId)))) { counts.alreadyRotation++; continue; }
    let hit: 0 | 1 = 0;
    let points3 = 0;
    for (let y = r.season + 1; y <= r.season + GR_STUDY.window; y++) {
      const l = nba.get(y)?.get(r.athleteId);
      if (isRotation(l)) hit = 1;
      points3 += l?.points ?? 0;
    }
    const nbaGamesBefore = nbaYears.filter((y) => y < r.season).reduce((s, y) => s + (nba.get(y)?.get(r.athleteId)?.games ?? 0), 0);
    const per = (x: number) => (r.min > 0 ? (36 * x) / r.min : 0);
    const tsa = 2 * (r.fga + 0.44 * r.fta);
    samples.push({
      season: r.season,
      athleteId: r.athleteId,
      name: r.name,
      age,
      drafted: known.length ? 1 : 0,
      logSlot: known.length ? Math.log(known[0]!.overall) : 0,
      per36: { pts: per(r.pts), reb: per(r.reb), ast: per(r.ast), stl: per(r.stl), blk: per(r.blk), tov: per(r.tov) },
      ts: tsa > 0 ? r.pts / tsa : 0,
      mpg: r.games ? r.min / r.games : 0,
      nbaGamesBefore,
      hit,
      points3,
    });
  }
  counts.samples = samples.length;
  return { samples, counts };
}

export type Arm = "B" | "R";
/** B is a plain logistic regression; this ridge only keeps Newton's system solvable when a column is constant (no drafted player in a fold). */
export const B_RIDGE = 1e-6;
export const ARM_FEATURES: Record<Arm, readonly string[]> = {
  B: ["age", "drafted", "logSlot"],
  R: ["age", "drafted", "logSlot", "pts36", "reb36", "ast36", "stl36", "blk36", "tov36", "ts", "mpg", "nbaGamesBefore"],
};

export function featureRow(s: GrSample, arm: Arm): number[] {
  const all: Record<string, number> = {
    age: s.age, drafted: s.drafted, logSlot: s.logSlot,
    pts36: s.per36.pts, reb36: s.per36.reb, ast36: s.per36.ast, stl36: s.per36.stl, blk36: s.per36.blk, tov36: s.per36.tov,
    ts: s.ts, mpg: s.mpg, nbaGamesBefore: s.nbaGamesBefore,
  };
  return ARM_FEATURES[arm].map((f) => all[f]!);
}

export interface Scaler { mean: number[]; sd: number[] }
export function fitScaler(X: readonly number[][]): Scaler {
  const k = X[0]?.length ?? 0;
  const mean = Array.from({ length: k }, (_, j) => X.reduce((s, x) => s + x[j]!, 0) / X.length);
  const sd = Array.from({ length: k }, (_, j) => Math.sqrt(X.reduce((s, x) => s + (x[j]! - mean[j]!) ** 2, 0) / X.length) || 1);
  return { mean, sd };
}
export const scale = (x: readonly number[], sc: Scaler) => x.map((v, j) => (v - sc.mean[j]!) / sc.sd[j]!);

const sigmoid = (z: number) => (z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z)));

function solve(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[p]![c]!)) p = r;
    [M[c], M[p]] = [M[p]!, M[c]!];
    const d = M[c]![c]!;
    if (Math.abs(d) < 1e-14) throw new Error("singular system in the logistic fit");
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r]![c]! / d;
      for (let k = c; k <= n; k++) M[r]![k]! -= f * M[c]![k]!;
    }
  }
  return M.map((row, i) => row[n]! / row[i]!);
}

/**
 * Logistic regression by Newton's method from zero: minimizes the summed log loss plus (λ/2)·‖w‖² (the intercept not
 * penalized). Inputs already scaled. Returns [intercept, ...weights].
 */
export function fitLogistic(X: readonly number[][], y: readonly number[], lambda: number): number[] {
  const k = (X[0]?.length ?? 0) + 1;
  let w = new Array<number>(k).fill(0);
  for (let it = 0; it < 100; it++) {
    const g = new Array<number>(k).fill(0);
    const H = Array.from({ length: k }, () => new Array<number>(k).fill(0));
    for (let i = 0; i < X.length; i++) {
      const xi = [1, ...X[i]!];
      const p = sigmoid(xi.reduce((s, v, j) => s + v * w[j]!, 0));
      const q = p * (1 - p);
      for (let a = 0; a < k; a++) {
        g[a]! += (p - y[i]!) * xi[a]!;
        for (let b = 0; b < k; b++) H[a]![b]! += q * xi[a]! * xi[b]!;
      }
    }
    for (let a = 1; a < k; a++) { g[a]! += lambda * w[a]!; H[a]![a]! += lambda; }
    H[0]![0]! += 1e-9;
    const step = solve(H, g);
    w = w.map((v, j) => v - step[j]!);
    if (Math.max(...step.map(Math.abs)) < 1e-10) break;
  }
  return w;
}

export const predict = (w: readonly number[], x: readonly number[]) => sigmoid(w[0]! + x.reduce((s, v, j) => s + v * w[j + 1]!, 0));

const EPS = 1e-12;
export const logLoss = (p: number, y: number) => -(y * Math.log(Math.max(p, EPS)) + (1 - y) * Math.log(Math.max(1 - p, EPS)));
export const meanLogLoss = (ps: readonly number[], ys: readonly number[]) => ps.reduce((s, p, i) => s + logLoss(p, ys[i]!), 0) / ps.length;

/** AUC by ranks (ties share their mean rank); NaN with no hits or no misses. */
export function auc(ps: readonly number[], ys: readonly number[]): number {
  const idx = ps.map((p, i) => ({ p, y: ys[i]! })).sort((a, b) => a.p - b.p);
  const ranks = new Array<number>(idx.length);
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1]!.p === idx[i]!.p) j++;
    for (let k = i; k <= j; k++) ranks[k] = (i + j) / 2 + 1;
    i = j + 1;
  }
  const n1 = idx.filter((r) => r.y === 1).length;
  const n0 = idx.length - n1;
  if (!n1 || !n0) return Number.NaN;
  const sum = idx.reduce((s, r, i) => s + (r.y === 1 ? ranks[i]! : 0), 0);
  return (sum - (n1 * (n1 + 1)) / 2) / (n1 * n0);
}

/** One arm fitted on `train` (its own scaler) and scored on `score`. */
export function armPredictions(train: readonly GrSample[], score: readonly GrSample[], arm: Arm, lambda: number): { w: number[]; sc: Scaler; p: number[] } {
  const Xtr = train.map((s) => featureRow(s, arm));
  const sc = fitScaler(Xtr);
  const w = fitLogistic(Xtr.map((x) => scale(x, sc)), train.map((s) => s.hit), lambda);
  return { w, sc, p: score.map((s) => predict(w, scale(featureRow(s, arm), sc))) };
}

/** R's penalty: the grid's λ with the lowest leave-one-season-out log loss over the build seasons (ties: the larger λ). */
export function pickLambda(build: readonly GrSample[], seasons: readonly number[] = GR_STUDY.build): { lambda: number; cv: { lambda: number; logLoss: number }[] } {
  const cv = GR_STUDY.lambdas.map((lambda) => {
    let loss = 0;
    let n = 0;
    for (const s of seasons) {
      const held = build.filter((x) => x.season === s);
      const rest = build.filter((x) => x.season !== s);
      if (!held.length || !rest.length) continue;
      const { p } = armPredictions(rest, held, "R", lambda);
      loss += p.reduce((t, q, i) => t + logLoss(q, held[i]!.hit), 0);
      n += held.length;
    }
    return { lambda, logLoss: n ? loss / n : Number.NaN };
  });
  const best = cv.reduce((a, b) => (b.logLoss < a.logLoss - 1e-12 || (Math.abs(b.logLoss - a.logLoss) <= 1e-12 && b.lambda > a.lambda) ? b : a));
  return { lambda: best.lambda, cv };
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** SE of mean(LL_R) − mean(LL_B) over `n` resamples of players (all of a player's rows move together). */
export function grBootstrapSe(test: readonly GrSample[], pB: readonly number[], pR: readonly number[], n: number = GR_STUDY.bootstrap, seed: number = GR_STUDY.seed): number {
  const byPlayer = new Map<string, number[]>();
  test.forEach((s, i) => byPlayer.set(s.athleteId, [...(byPlayer.get(s.athleteId) ?? []), i]));
  const players = [...byPlayer.keys()].sort();
  const rand = mulberry32(seed);
  const diffs: number[] = [];
  for (let b = 0; b < n; b++) {
    let d = 0;
    let m = 0;
    for (let k = 0; k < players.length; k++) {
      for (const i of byPlayer.get(players[Math.floor(rand() * players.length)]!)!) {
        d += logLoss(pR[i]!, test[i]!.hit) - logLoss(pB[i]!, test[i]!.hit);
        m++;
      }
    }
    diffs.push(d / m);
  }
  const mean = diffs.reduce((s, x) => s + x, 0) / n;
  return Math.sqrt(diffs.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1));
}

/** Hits among the top `k` by predicted chance (ties by athlete id). */
export function topKHits(samples: readonly GrSample[], p: readonly number[], k: number = GR_STUDY.topK): number {
  return samples
    .map((s, i) => ({ s, p: p[i]! }))
    .sort((a, b) => b.p - a.p || a.s.athleteId.localeCompare(b.s.athleteId))
    .slice(0, k)
    .reduce((t, r) => t + r.s.hit, 0);
}

export interface GrResult {
  lambda: number;
  cv: { lambda: number; logLoss: number }[];
  test: { n: number; hits: number; B: { logLoss: number; auc: number }; R: { logLoss: number; auc: number }; se: number; topK: { season: number; B: number; R: number }[] };
  gates: { G1: boolean; G2: boolean; G3: boolean };
  pass: boolean;
  calibration: { decile: number; n: number; meanP: number; hitRate: number; meanPoints3: number }[];
  weights: { feature: string; w: number }[];
}

/** The one scored run: λ from the build seasons, both arms refit on all build seasons, scored once on the test seasons. */
export function evaluateGr(samples: readonly GrSample[]): GrResult {
  const build = samples.filter((s) => (GR_STUDY.build as readonly number[]).includes(s.season));
  const test = samples.filter((s) => (GR_STUDY.test as readonly number[]).includes(s.season));
  const { lambda, cv } = pickLambda(build);
  const B = armPredictions(build, test, "B", B_RIDGE);
  const R = armPredictions(build, test, "R", lambda);
  const ys = test.map((s) => s.hit);
  const llB = meanLogLoss(B.p, ys);
  const llR = meanLogLoss(R.p, ys);
  const aucB = auc(B.p, ys);
  const aucR = auc(R.p, ys);
  const se = grBootstrapSe(test, B.p, R.p);
  const topK = GR_STUDY.test.map((season) => {
    const idx = test.map((s, i) => (s.season === season ? i : -1)).filter((i) => i >= 0);
    const ss = idx.map((i) => test[i]!);
    return { season, B: topKHits(ss, idx.map((i) => B.p[i]!)), R: topKHits(ss, idx.map((i) => R.p[i]!)) };
  });
  const gates = { G1: llB - llR > se, G2: aucR >= aucB, G3: topK.every((t) => t.R >= t.B) };
  const order = test.map((s, i) => ({ p: R.p[i]!, y: s.hit, pts: s.points3 })).sort((a, b) => a.p - b.p);
  const calibration = Array.from({ length: 10 }, (_, d) => {
    const part = order.slice(Math.floor((d * order.length) / 10), Math.floor(((d + 1) * order.length) / 10));
    const m = part.length || 1;
    return { decile: d + 1, n: part.length, meanP: part.reduce((s, r) => s + r.p, 0) / m, hitRate: part.reduce((s, r) => s + r.y, 0) / m, meanPoints3: part.reduce((s, r) => s + r.pts, 0) / m };
  });
  return {
    lambda,
    cv,
    test: { n: test.length, hits: ys.reduce<number>((s, y) => s + y, 0), B: { logLoss: llB, auc: aucB }, R: { logLoss: llR, auc: aucR }, se, topK },
    gates,
    pass: gates.G1 && gates.G2 && gates.G3,
    calibration,
    weights: ARM_FEATURES.R.map((feature, j) => ({ feature, w: R.w[j + 1]! })),
  };
}
