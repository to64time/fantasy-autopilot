/**
 * The prospect rating study (docs/PROSPECT-RATING.md, pre-registered Dec 7 2026 before any outcome was read): the
 * rookie draft board's part 2. College box scores (sportsdataverse, CC BY) → per-season lines and features; draftees and
 * college players matched to their NBA league points over four seasons; study A (slot + college against the slot) and
 * study B (the watch list against a simple read), each scored once on its test years.
 *
 * The fitting helpers (`ridge`, `pickByGroups`, `pairedBootstrapSe`, `spearman`) are shared: the G League rating study
 * (docs/GLEAGUE-RATING.md) can use them as they are.
 */
import { seededRandom } from "@fa/core";
import { normalizeNbaName } from "@fa/ingest";
import type { DynastySeason } from "@fa/models";

export const PROSPECT_STUDY = {
  seed: 20261207,
  resamples: 1000,
  lambdaGrid: [0.02, 0.03, 0.04, 0.05, 0.06, 0.07, 0.08, 0.1],
  penaltyGrid: [0.1, 0.3, 1, 3, 10, 30, 100, 300],
  minGames: 10,
  minMpg: 10,
  years: 4,
  a: { build: [2009, 2010, 2011, 2012, 2013, 2014, 2015, 2016, 2017], test: [2018, 2019, 2020, 2021, 2022] },
  /** College seasons by end year: 2009 = 2008-09. */
  b: { build: [2009, 2010, 2011, 2012, 2013, 2014, 2015, 2016, 2017], test: [2018, 2019, 2020, 2021, 2022] },
  topA: 10,
  topB: 30,
  comparisons: 2,
} as const;

// ---- Shared fitting helpers ----

/** Solves A x = b (A square) by Gaussian elimination with partial pivoting; a singular column gives 0. */
export function solve(A: number[][], b: number[]): number[] {
  const p = b.length;
  const M = A.map((r, i) => [...r, b[i]!]);
  for (let c = 0; c < p; c++) {
    let best = c;
    for (let r = c + 1; r < p; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[best]![c]!)) best = r;
    [M[c], M[best]] = [M[best]!, M[c]!];
    const piv = M[c]![c]!;
    if (Math.abs(piv) < 1e-12) continue;
    for (let r = 0; r < p; r++) {
      if (r === c) continue;
      const f = M[r]![c]! / piv;
      if (f === 0) continue;
      for (let k = c; k <= p; k++) M[r]![k]! -= f * M[c]![k]!;
    }
  }
  return M.map((row, j) => (Math.abs(row[j]!) < 1e-12 ? 0 : row[p]! / row[j]!));
}

/**
 * Ridge least squares: minimizes mean squared error + alpha × Σ penalize[j] × β_j² (columns with penalize 0, such as the
 * intercept, are free). Columns are used as given (standardize the penalized ones first).
 */
export function ridge(X: readonly number[][], y: readonly number[], alpha: number, penalize: readonly number[]): number[] {
  const p = X[0]?.length ?? 0;
  const n = Math.max(1, X.length);
  const A = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  const b = new Array<number>(p).fill(0);
  for (let i = 0; i < X.length; i++) {
    const r = X[i]!;
    for (let a = 0; a < p; a++) {
      b[a]! += (r[a]! * y[i]!) / n;
      for (let c = 0; c < p; c++) A[a]![c]! += (r[a]! * r[c]!) / n;
    }
  }
  for (let a = 0; a < p; a++) A[a]![a]! += alpha * (penalize[a] ?? 1) + 1e-10;
  return solve(A, b);
}

export const dot = (a: readonly number[], b: readonly number[]): number => a.reduce((s, x, i) => s + x * (b[i] ?? 0), 0);

/** The candidate whose leave-one-group-out squared error is least (ties: the first in the grid). */
export function pickByGroups<C, R>(candidates: readonly C[], rows: readonly R[], groupOf: (r: R) => number, fitPredict: (c: C, train: readonly R[], test: readonly R[]) => number[], outcome: (r: R) => number): { best: C; errors: number[] } {
  const groups = [...new Set(rows.map(groupOf))].sort((a, b) => a - b);
  const errors = candidates.map((c) => {
    let sse = 0;
    for (const g of groups) {
      const train = rows.filter((r) => groupOf(r) !== g);
      const test = rows.filter((r) => groupOf(r) === g);
      const pred = fitPredict(c, train, test);
      test.forEach((r, i) => (sse += (pred[i]! - outcome(r)) ** 2));
    }
    return sse / Math.max(1, rows.length);
  });
  let bi = 0;
  errors.forEach((e, i) => {
    if (e < errors[bi]!) bi = i;
  });
  return { best: candidates[bi]!, errors };
}

/** The SE of mean(a − b) over resamples of the paired rows (seeded). */
export function pairedBootstrapSe(a: readonly number[], b: readonly number[], seed: number, resamples: number): number {
  const n = a.length;
  if (n < 2) return Number.POSITIVE_INFINITY;
  const rnd = seededRandom(seed);
  const d = a.map((x, i) => x - b[i]!);
  const means: number[] = [];
  for (let r = 0; r < resamples; r++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += d[Math.floor(rnd() * n)]!;
    means.push(s / n);
  }
  const m = means.reduce((s, x) => s + x, 0) / resamples;
  return Math.sqrt(means.reduce((s, x) => s + (x - m) ** 2, 0) / (resamples - 1));
}

/** The SE of a statistic of the rows over resamples of row indices (seeded). */
export function bootstrapSe(n: number, stat: (idx: readonly number[]) => number, seed: number, resamples: number): number {
  if (n < 2) return Number.POSITIVE_INFINITY;
  const rnd = seededRandom(seed);
  const vals: number[] = [];
  for (let r = 0; r < resamples; r++) vals.push(stat(Array.from({ length: n }, () => Math.floor(rnd() * n))));
  const m = vals.reduce((s, x) => s + x, 0) / resamples;
  return Math.sqrt(vals.reduce((s, x) => s + (x - m) ** 2, 0) / (resamples - 1));
}

/** The bootstrap SE of RMSE(a) − RMSE(b), the errors paired by row. */
export function rmseDiffSe(errA: readonly number[], errB: readonly number[], seed: number, resamples: number): number {
  const r = (e: readonly number[], idx: readonly number[]) => Math.sqrt(idx.reduce((s, i) => s + e[i]! ** 2, 0) / idx.length);
  return bootstrapSe(errA.length, (idx) => r(errA, idx) - r(errB, idx), seed, resamples);
}

const ranks = (xs: readonly number[]): number[] => {
  const order = xs.map((x, i) => ({ x, i })).sort((a, b) => a.x - b.x);
  const r = new Array<number>(xs.length);
  for (let k = 0; k < order.length; ) {
    let j = k;
    while (j + 1 < order.length && order[j + 1]!.x === order[k]!.x) j++;
    for (let t = k; t <= j; t++) r[order[t]!.i] = (k + j) / 2 + 1;
    k = j + 1;
  }
  return r;
};

export function rankCorrelation(a: readonly number[], b: readonly number[]): number {
  const ra = ranks(a);
  const rb = ranks(b);
  const n = a.length;
  const ma = ra.reduce((s, x) => s + x, 0) / n;
  const mb = rb.reduce((s, x) => s + x, 0) / n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    num += (ra[i]! - ma) * (rb[i]! - mb);
    da += (ra[i]! - ma) ** 2;
    db += (rb[i]! - mb) ** 2;
  }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
}

export interface Standardizer {
  mean: number[];
  sd: number[];
}
export function standardizer(rows: readonly number[][]): Standardizer {
  const p = rows[0]?.length ?? 0;
  const n = Math.max(1, rows.length);
  const mean = Array.from({ length: p }, (_, j) => rows.reduce((s, r) => s + r[j]!, 0) / n);
  const sd = Array.from({ length: p }, (_, j) => Math.sqrt(rows.reduce((s, r) => s + (r[j]! - mean[j]!) ** 2, 0) / n) || 1);
  return { mean, sd };
}
export const standardize = (s: Standardizer, x: readonly number[]): number[] => x.map((v, j) => (v - s.mean[j]!) / s.sd[j]!);

// ---- College seasons ----

/** One college box-score row, as the sportsdataverse parquet gives it (numbers may come as strings). */
export type CollegeBoxRow = Record<string, unknown>;

export interface CollegeSeason {
  athleteId: string;
  name: string;
  season: number;
  teamId: string;
  games: number;
  min: number;
  pts: number;
  reb: number;
  ast: number;
  stl: number;
  blk: number;
  tov: number;
  fga: number;
  fg3a: number;
  fta: number;
  /** The team's point margin a game (its unique games that season). */
  teamMargin: number;
  /** Seasons in the files through this one (the first = 1), capped at 4. Set by `numberSeasons`. */
  seasonsSoFar: number;
}

const num = (v: unknown): number => {
  const x = typeof v === "bigint" ? Number(v) : typeof v === "number" ? v : Number(v);
  return Number.isFinite(x) ? x : 0;
};
const truthy = (v: unknown) => v === true || v === "true" || v === "TRUE";

/** A season's lines from its box rows: a player-game counts when not "did not play" and minutes > 0. */
export function collegeSeasons(rows: readonly CollegeBoxRow[], season: number): CollegeSeason[] {
  const margin = new Map<string, Map<string, number>>();
  const by = new Map<string, CollegeSeason & { teams: Map<string, number> }>();
  for (const r of rows) {
    const team = String(r.team_id ?? "");
    const game = String(r.game_id ?? "");
    if (team && game && r.team_score !== undefined && r.team_score !== null) {
      const m = margin.get(team) ?? new Map<string, number>();
      m.set(game, num(r.team_score) - num(r.opponent_team_score));
      margin.set(team, m);
    }
    if (truthy(r.did_not_play) || !(num(r.minutes) > 0)) continue;
    const id = String(r.athlete_id ?? "");
    if (!id) continue;
    const s = by.get(id) ?? { athleteId: id, name: String(r.athlete_display_name ?? id), season, teamId: team, games: 0, min: 0, pts: 0, reb: 0, ast: 0, stl: 0, blk: 0, tov: 0, fga: 0, fg3a: 0, fta: 0, teamMargin: 0, seasonsSoFar: 1, teams: new Map<string, number>() };
    s.games++;
    s.min += num(r.minutes);
    s.pts += num(r.points);
    s.reb += num(r.rebounds);
    s.ast += num(r.assists);
    s.stl += num(r.steals);
    s.blk += num(r.blocks);
    s.tov += num(r.turnovers);
    s.fga += num(r.field_goals_attempted);
    s.fg3a += num(r.three_point_field_goals_attempted);
    s.fta += num(r.free_throws_attempted);
    s.teams.set(team, (s.teams.get(team) ?? 0) + 1);
    by.set(id, s);
  }
  const out: CollegeSeason[] = [];
  for (const s of by.values()) {
    // His team: the one he played most games for.
    const team = [...s.teams].sort((a, b) => b[1] - a[1])[0]?.[0] ?? s.teamId;
    const m = [...(margin.get(team)?.values() ?? [])];
    const { teams: _, ...rest } = s;
    out.push({ ...rest, teamId: team, teamMargin: m.length ? m.reduce((x, y) => x + y, 0) / m.length : 0 });
  }
  return out;
}

/** Sets `seasonsSoFar` across seasons (first season in the files = 1, capped at 4). */
export function numberSeasons(bySeason: ReadonlyMap<number, CollegeSeason[]>): void {
  const seen = new Map<string, number>();
  for (const season of [...bySeason.keys()].sort((a, b) => a - b)) {
    for (const s of bySeason.get(season)!) {
      const k = (seen.get(s.athleteId) ?? 0) + 1;
      seen.set(s.athleteId, k);
      s.seasonsSoFar = Math.min(4, k);
    }
  }
}

export const qualifies = (s: CollegeSeason): boolean => s.games >= PROSPECT_STUDY.minGames && s.min / s.games >= PROSPECT_STUDY.minMpg;

export const PROSPECT_FEATURES = ["pts40", "reb40", "ast40", "stl40", "blk40", "tov40", "fg3a40", "ts", "ftr", "mpg", "games", "seasonsSoFar", "teamMargin"] as const;

export function prospectFeatures(s: CollegeSeason): number[] {
  const per40 = (x: number) => (s.min > 0 ? (40 * x) / s.min : 0);
  const tsa = 2 * (s.fga + 0.44 * s.fta);
  return [per40(s.pts), per40(s.reb), per40(s.ast), per40(s.stl), per40(s.blk), per40(s.tov), per40(s.fg3a), tsa > 0 ? s.pts / tsa : 0, s.fga > 0 ? s.fta / s.fga : 0, s.min / s.games, s.games, s.seasonsSoFar, s.teamMargin];
}

// ---- NBA outcomes ----

/** Each NBA athlete's first season in the lines, and the ids by normalized name. */
export function nbaIndex(nba: ReadonlyMap<number, DynastySeason>): { first: Map<string, number>; byName: Map<string, string[]> } {
  const first = new Map<string, number>();
  const name = new Map<string, string>();
  for (const s of [...nba.keys()].sort((a, b) => a - b))
    for (const l of nba.get(s)!.lines.values())
      if (!first.has(l.athleteId)) {
        first.set(l.athleteId, s);
        name.set(l.athleteId, l.name);
      }
  const byName = new Map<string, string[]>();
  for (const [id, n] of name) {
    const k = normalizeNbaName(n);
    byName.set(k, [...(byName.get(k) ?? []), id]);
  }
  return { first, byName };
}

/** League points over NBA seasons `from`…`to` (raw points; no line = 0). */
export function nbaPoints(nba: ReadonlyMap<number, DynastySeason>, id: string | undefined, from: number, to: number): number {
  if (!id) return 0;
  let s = 0;
  for (let t = from; t <= to; t++) s += nba.get(t)?.lines.get(id)?.points ?? 0;
  return s;
}

/** The NBA id of a college player: his ESPN id when it has NBA lines, else the unique namesake first seen in the window. */
export function nbaIdFor(idx: ReturnType<typeof nbaIndex>, collegeId: string, name: string, window: [number, number]): string | undefined {
  if (idx.first.has(collegeId)) return collegeId;
  const ids = (idx.byName.get(normalizeNbaName(name)) ?? []).filter((id) => {
    const f = idx.first.get(id)!;
    return f >= window[0] && f <= window[1];
  });
  return ids.length === 1 ? ids[0] : undefined;
}

// ---- Study A: the June board ----

export interface DraftRow {
  draft: number;
  overall: number;
  name: string;
}

export interface SampleA {
  draft: number;
  overall: number;
  name: string;
  collegeId: string;
  nbaId?: string;
  x: number[];
  outcome: number;
}

export function buildSampleA(picks: readonly DraftRow[], college: ReadonlyMap<number, CollegeSeason[]>, nba: ReadonlyMap<number, DynastySeason>, drafts: readonly number[]): { rows: SampleA[]; counts: Record<string, number> } {
  const idx = nbaIndex(nba);
  const counts = { picks: 0, noCollegeSeason: 0, ambiguousName: 0, underMinimums: 0, matchedNbaById: 0, matchedNbaByName: 0, noNbaGames: 0, rows: 0 };
  const rows: SampleA[] = [];
  for (const d of drafts) {
    const season = college.get(d) ?? [];
    const byName = new Map<string, CollegeSeason[]>();
    for (const s of season) byName.set(normalizeNbaName(s.name), [...(byName.get(normalizeNbaName(s.name)) ?? []), s]);
    for (const p of picks.filter((x) => x.draft === d)) {
      counts.picks++;
      const found = byName.get(normalizeNbaName(p.name)) ?? [];
      if (!found.length) {
        counts.noCollegeSeason++;
        continue;
      }
      if (found.length > 1) {
        counts.ambiguousName++;
        continue;
      }
      const s = found[0]!;
      if (!qualifies(s)) {
        counts.underMinimums++;
        continue;
      }
      const nbaId = nbaIdFor(idx, s.athleteId, p.name, [d + 1, d + 2]);
      if (!nbaId) counts.noNbaGames++;
      else if (nbaId === s.athleteId) counts.matchedNbaById++;
      else counts.matchedNbaByName++;
      rows.push({ draft: d, overall: p.overall, name: p.name, collegeId: s.athleteId, ...(nbaId ? { nbaId } : {}), x: prospectFeatures(s), outcome: nbaPoints(nba, nbaId, d + 1, d + PROSPECT_STUDY.years) });
    }
  }
  counts.rows = rows.length;
  return { rows, counts };
}

const slotTerm = (lambda: number, n: number) => Math.exp(-lambda * (n - 1));

export interface ArmFit {
  predict: (r: SampleA) => number;
  chosen: Record<string, number>;
}

export function fitArmS(train: readonly SampleA[]): ArmFit {
  const fitL = (lambda: number, tr: readonly SampleA[]) => ridge(tr.map((r) => [1, slotTerm(lambda, r.overall)]), tr.map((r) => r.outcome), 0, [0, 0]);
  const { best } = pickByGroups(PROSPECT_STUDY.lambdaGrid, train, (r) => r.draft, (l, tr, te) => { const b = fitL(l, tr); return te.map((r) => dot(b, [1, slotTerm(l, r.overall)])); }, (r) => r.outcome);
  const b = fitL(best, train);
  return { predict: (r) => dot(b, [1, slotTerm(best, r.overall)]), chosen: { lambda: best } };
}

export function fitArmP(train: readonly SampleA[], lambda: number): ArmFit {
  const design = (st: Standardizer, r: SampleA) => [1, slotTerm(lambda, r.overall), ...standardize(st, r.x)];
  const pen = [0, 0, ...PROSPECT_FEATURES.map(() => 1)];
  const fitA = (alpha: number, tr: readonly SampleA[]) => {
    const st = standardizer(tr.map((r) => r.x));
    return { st, b: ridge(tr.map((r) => design(st, r)), tr.map((r) => r.outcome), alpha, pen) };
  };
  const { best } = pickByGroups(PROSPECT_STUDY.penaltyGrid, train, (r) => r.draft, (a, tr, te) => { const f = fitA(a, tr); return te.map((r) => dot(f.b, design(f.st, r))); }, (r) => r.outcome);
  const f = fitA(best, train);
  return { predict: (r) => dot(f.b, design(f.st, r)), chosen: { lambda, alpha: best } };
}

const rmse = (e: readonly number[]) => Math.sqrt(e.reduce((s, x) => s + x * x, 0) / Math.max(1, e.length));
const topSum = <R extends { outcome: number }>(rows: readonly R[], pred: (r: R) => number, k: number) => [...rows].sort((a, b) => pred(b) - pred(a)).slice(0, k).reduce((s, r) => s + r.outcome, 0);

export interface StudyAResult {
  chosen: { s: Record<string, number>; p: Record<string, number> };
  rmse: { s: number; p: number; diff: number; se: number };
  spearman: { s: number; p: number; byDraft: Array<{ draft: number; s: number; p: number }> };
  top: Array<{ draft: number; s: number; p: number }>;
  gates: { a1: boolean; a2: boolean; a3: boolean };
  passes: boolean;
  topTen: Array<{ draft: number; p: Array<{ name: string; overall: number; outcome: number; pred: number }>; s: Array<{ name: string; overall: number; outcome: number; pred: number }> }>;
}

export function evaluateA(rows: readonly SampleA[]): StudyAResult {
  const build = rows.filter((r) => (PROSPECT_STUDY.a.build as readonly number[]).includes(r.draft));
  const test = rows.filter((r) => (PROSPECT_STUDY.a.test as readonly number[]).includes(r.draft));
  const S = fitArmS(build);
  const P = fitArmP(build, S.chosen.lambda!);
  const sE = test.map((r) => S.predict(r) - r.outcome);
  const pE = test.map((r) => P.predict(r) - r.outcome);
  const sR = rmse(sE);
  const pR = rmse(pE);
  const se = rmseDiffSe(sE, pE, PROSPECT_STUDY.seed, PROSPECT_STUDY.resamples);
  const byDraft = PROSPECT_STUDY.a.test.map((d) => {
    const t = test.filter((r) => r.draft === d);
    return { draft: d, s: rankCorrelation(t.map(S.predict), t.map((r) => r.outcome)), p: rankCorrelation(t.map(P.predict), t.map((r) => r.outcome)) };
  });
  const top = PROSPECT_STUDY.a.test.map((d) => {
    const t = test.filter((r) => r.draft === d);
    return { draft: d, s: topSum(t, S.predict, PROSPECT_STUDY.topA), p: topSum(t, P.predict, PROSPECT_STUDY.topA) };
  });
  const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / Math.max(1, xs.length);
  const gates = { a1: sR - pR > se, a2: mean(byDraft.map((x) => x.p)) >= mean(byDraft.map((x) => x.s)), a3: top.filter((t) => t.p >= t.s).length >= 4 };
  const list = (t: readonly SampleA[], f: ArmFit) => [...t].sort((a, b) => f.predict(b) - f.predict(a)).slice(0, PROSPECT_STUDY.topA).map((r) => ({ name: r.name, overall: r.overall, outcome: Math.round(r.outcome), pred: Math.round(f.predict(r)) }));
  return {
    chosen: { s: S.chosen, p: P.chosen },
    rmse: { s: sR, p: pR, diff: sR - pR, se },
    spearman: { s: mean(byDraft.map((x) => x.s)), p: mean(byDraft.map((x) => x.p)), byDraft },
    top,
    gates,
    passes: gates.a1 && gates.a2 && gates.a3,
    topTen: PROSPECT_STUDY.a.test.map((d) => { const t = test.filter((r) => r.draft === d); return { draft: d, p: list(t, P), s: list(t, S) }; }),
  };
}

// ---- Study B: the watch list ----

export interface SampleB {
  season: number;
  name: string;
  collegeId: string;
  nbaId?: string;
  x: number[];
  outcome: number;
}

/** Every qualifying college player-season of `seasons`; NBA by id, else a namesake unique in his college season and the NBA window. */
export function buildSampleB(college: ReadonlyMap<number, CollegeSeason[]>, nba: ReadonlyMap<number, DynastySeason>, seasons: readonly number[]): { rows: SampleB[]; counts: Record<string, number> } {
  const idx = nbaIndex(nba);
  const counts = { rows: 0, nbaById: 0, nbaByName: 0 };
  const rows: SampleB[] = [];
  for (const season of seasons) {
    const all = college.get(season) ?? [];
    const nameCount = new Map<string, number>();
    for (const s of all) nameCount.set(normalizeNbaName(s.name), (nameCount.get(normalizeNbaName(s.name)) ?? 0) + 1);
    for (const s of all) {
      if (!qualifies(s)) continue;
      let nbaId: string | undefined = idx.first.has(s.athleteId) ? s.athleteId : undefined;
      if (!nbaId && nameCount.get(normalizeNbaName(s.name)) === 1) nbaId = nbaIdFor(idx, `none:${s.athleteId}`, s.name, [season + 1, season + PROSPECT_STUDY.years]);
      if (nbaId === s.athleteId) counts.nbaById++;
      else if (nbaId) counts.nbaByName++;
      const outcome = nbaPoints(nba, nbaId, season + 1, season + PROSPECT_STUDY.years);
      rows.push({ season, name: s.name, collegeId: s.athleteId, ...(nbaId ? { nbaId } : {}), x: prospectFeatures(s), outcome });
    }
  }
  counts.rows = rows.length;
  return { rows, counts };
}

const B0_COLS = [0, 9, 11]; // pts40, mpg, seasonsSoFar

export function fitArmB0(train: readonly SampleB[]): (r: SampleB) => number {
  const d = (r: SampleB) => [1, ...B0_COLS.map((j) => r.x[j]!)];
  const b = ridge(train.map(d), train.map((r) => r.outcome), 0, [0, 0, 0, 0]);
  return (r) => dot(b, d(r));
}

export function fitArmW(train: readonly SampleB[]): { predict: (r: SampleB) => number; alpha: number; coef: number[]; st: Standardizer } {
  const pen = [0, ...PROSPECT_FEATURES.map(() => 1)];
  const fitA = (alpha: number, tr: readonly SampleB[]) => {
    const st = standardizer(tr.map((r) => r.x));
    return { st, b: ridge(tr.map((r) => [1, ...standardize(st, r.x)]), tr.map((r) => r.outcome), alpha, pen) };
  };
  const { best } = pickByGroups(PROSPECT_STUDY.penaltyGrid, train, (r) => r.season, (a, tr, te) => { const f = fitA(a, tr); return te.map((r) => dot(f.b, [1, ...standardize(f.st, r.x)])); }, (r) => r.outcome);
  const f = fitA(best, train);
  return { predict: (r) => dot(f.b, [1, ...standardize(f.st, r.x)]), alpha: best, coef: f.b, st: f.st };
}

export interface StudyBResult {
  alpha: number;
  rmse: { b0: number; w: number; diff: number; se: number };
  top: Array<{ season: number; b0: number; w: number }>;
  gates: { b1: boolean; b2: boolean };
  passes: boolean;
  topTen: Array<{ season: number; w: Array<{ name: string; outcome: number; pred: number }> }>;
}

export function evaluateB(rows: readonly SampleB[]): StudyBResult {
  const build = rows.filter((r) => (PROSPECT_STUDY.b.build as readonly number[]).includes(r.season));
  const test = rows.filter((r) => (PROSPECT_STUDY.b.test as readonly number[]).includes(r.season));
  const B0 = fitArmB0(build);
  const W = fitArmW(build);
  const bE = test.map((r) => B0(r) - r.outcome);
  const wE = test.map((r) => W.predict(r) - r.outcome);
  const bR = rmse(bE);
  const wR = rmse(wE);
  const se = rmseDiffSe(bE, wE, PROSPECT_STUDY.seed, PROSPECT_STUDY.resamples);
  const top = PROSPECT_STUDY.b.test.map((s) => {
    const t = test.filter((r) => r.season === s);
    return { season: s, b0: topSum(t, B0, PROSPECT_STUDY.topB), w: topSum(t, W.predict, PROSPECT_STUDY.topB) };
  });
  const gates = { b1: bR - wR > se, b2: top.filter((t) => t.w >= t.b0).length >= 4 };
  return {
    alpha: W.alpha,
    rmse: { b0: bR, w: wR, diff: bR - wR, se },
    top,
    gates,
    passes: gates.b1 && gates.b2,
    topTen: PROSPECT_STUDY.b.test.map((s) => ({ season: s, w: [...test.filter((r) => r.season === s)].sort((a, b) => W.predict(b) - W.predict(a)).slice(0, 10).map((r) => ({ name: r.name, outcome: Math.round(r.outcome), pred: Math.round(W.predict(r)) })) })),
  };
}
