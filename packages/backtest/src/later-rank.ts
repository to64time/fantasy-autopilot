/**
 * The later-week rank study (docs/MODEL.md → "The later-week rank — deep dive (round 2 item 10)"): every player of the
 * roster study's pool at origin W is forecast for the weeks W+1..17 from the planner input as it stood on W's Friday,
 * once per arm. The arms differ only in the rank behind the later weeks' mean (`PlanInput.laterRank`); the forecast,
 * P(play), the fit and the data are shared. Scored against the points each player scored in the weeks he played, with
 * every interval a two-way cluster (pigeonhole) bootstrap over player-seasons and season|target-weeks.
 */
import { makeForecaster } from "@fa/planner";
import type { FantasyPosition } from "@fa/players";
import { scoreStatLine } from "@fa/scoring";
import { blockBootstrap } from "./breakouts";
import type { Loaded } from "./load";
import { type RankArm, laterRankAt } from "./ranks";
import { ROSTER_SHAPE, TEAMS, planInputAt, reserveStatusAt, studyPool } from "./roster-value";
import { type LiveFit, fitForLive, rng, spearman } from "./run";

export const LATER_ARMS = ["L0", "MED", "R1", "R1o", "R1L", "R1oL"] as const;
export type LaterArm = (typeof LATER_ARMS)[number];
const CANDIDATE_ARMS = LATER_ARMS.filter((a): a is Exclude<LaterArm, "L0"> => a !== "L0");
/** The arm each rule builds (the lagged arms read the ROS page mapped to W−1). */
export const ARM_SPEC: Record<Exclude<LaterArm, "L0">, RankArm> = {
  MED: { rule: "median4" }, R1: { rule: "ros" }, R1o: { rule: "ros-order" }, R1L: { rule: "ros", rosLag: 1 }, R1oL: { rule: "ros-order", rosLag: 1 },
};
/** The lagged arm that must also pass before an R arm drives a run whose newest ROS page predates last week's games. */
export const LAG_OF: Partial<Record<LaterArm, LaterArm>> = { R1: "R1L", R1o: "R1oL" };
/** The selection order: no new source first, the known scale mismatch last. */
export const ARM_PREFERENCE: LaterArm[] = ["MED", "R1o", "R1"];
const SKILL: FantasyPosition[] = ["QB", "RB", "WR", "TE"];
/** The primary horizon ends where the roster study's does (HypeSeason's playoffs start at 15); 15-17 enter as a no-harm clause. */
export const PRIMARY_LAST = 14;
export const REPORTED_LAST = 17;
/** The dealt depth (the live free-agent region starts below it) and the bench band (its lower half), by position. */
const DEALT: Record<string, number> = Object.fromEntries(SKILL.map((p) => [p, ROSTER_SHAPE[p] * TEAMS]));
const BENCH_FROM: Record<string, number> = { QB: 13, RB: 25, WR: 31, TE: 13 };
/** H2's starting depth on R1o's scale. */
const STARTING: Record<string, number> = { QB: 12, RB: 24, WR: 36, TE: 12 };
const DECIDABLE = { rows: 300, playerSeasons: 30 };
const BOOT = 2000;
const SEED = 12345;

export type StatusGroup = "reserve" | "D/O" | "Q-on-page" | "Q-off-page" | "bye" | "off-page" | "untagged";
const TAGGED_OR_BYE = new Set<StatusGroup>(["reserve", "D/O", "Q-on-page", "Q-off-page", "bye"]);

export interface LaterRow {
  season: number;
  origin: number;
  week: number;
  k: number;
  id: string;
  position: FantasyPosition;
  group: StatusGroup;
  /** L0's rank at W (this week's page, else the most recent earlier one). */
  l0Rank?: number;
  byeTeamsAtW: number;
  byeAhead: boolean;
  /** His team (at W) has no game at W; he is on W's weekly page. */
  byeAtW: boolean;
  onPage: boolean;
  played: boolean;
  actual: number;
  /** Mean if he plays (calibrated, as live), mean × P(play) (P(play) is the live rule's in every arm), and the rank behind the mean, per arm. */
  mean: Record<LaterArm, number>;
  expected: Record<LaterArm, number>;
  rank: Record<LaterArm, number | undefined>;
  /** Whether the arm's rule supplied the rank (false = the live rule's rank stood in). */
  ruled: Record<LaterArm, boolean>;
}

function groupOf(reported: string, reserve: boolean, onPage: boolean, byeAtW: boolean): StatusGroup {
  if (reserve) return "reserve";
  if (reported === "D" || reported === "O") return "D/O";
  if (reported === "Q") return onPage ? "Q-on-page" : "Q-off-page";
  if (byeAtW) return "bye";
  if (!onPage) return "off-page";
  return "untagged";
}

/** Every pool player × later week for one origin, all arms. */
export function originRows(data: Loaded, season: number, W0: number, fit: LiveFit, opts: { lastWeek?: number; exclude?: ReadonlySet<string> } = {}): { rows: LaterRow[]; notes: string[] } {
  const s = data.seasons.get(season)!;
  const last = opts.lastWeek ?? REPORTED_LAST;
  const notes: string[] = [];
  const pool = studyPool(data, season, W0).filter((p) => SKILL.includes(p.position) && !opts.exclude?.has(p.id));
  const roster = pool.map((p) => ({ id: p.id, name: p.name, position: p.position, positions: [p.position], team: p.team, slot: "BN", status: reserveStatusAt(s, p.id, W0), bye: false, matchedVia: "study" }));
  const base = planInputAt(data, season, W0, fit, new Map([[1, roster]]));
  const fcs = { L0: makeForecaster(base) } as Record<LaterArm, ReturnType<typeof makeForecaster>>;
  for (const arm of CANDIDATE_ARMS) {
    const spec = ARM_SPEC[arm];
    if (spec.rule !== "median4" && !s.ros.has(W0 - (spec.rosLag ?? 0))) notes.push(`${season} w${W0} ${arm}: no rest-of-season page for week ${W0 - (spec.rosLag ?? 0)}; every player keeps the live rule.`);
    fcs[arm] = makeForecaster({ ...base, laterRank: laterRankAt(s, W0, spec) });
  }
  const onPage = s.ecr.get(W0)!;
  const teamsAt = (w: number) => new Set([...s.teamGames.keys()].filter((k) => k.startsWith(`${season}|${w}|`)).map((k) => k.split("|")[2]!));
  const playing = teamsAt(W0);
  const allTeams = new Set([...s.teamGames.keys()].filter((k) => k.startsWith(`${season}|`)).map((k) => k.split("|")[2]!));
  const byeTeamsAtW = [...allTeams].filter((t) => !playing.has(t)).length;
  const weekTeams = new Map<number, Set<string>>();
  for (let w = W0 + 1; w <= PRIMARY_LAST; w++) weekTeams.set(w, teamsAt(w));
  const rows: LaterRow[] = [];
  for (const p of roster) {
    const now = fcs.L0.forecastOne(p);
    const byeAtW = !playing.has(p.team);
    const group = groupOf(now.status, !!p.status, onPage.has(p.id), byeAtW);
    const byeAhead = [...weekTeams.values()].some((teams) => !teams.has(p.team));
    let l0Rank: number | undefined;
    for (let w = W0 + 1; w <= last; w++) {
      const f0 = fcs.L0.forecastFor(p, w);
      l0Rank ??= f0.rank;
      if (f0.onBye) continue;
      const fact = s.byWeek.get(w)?.get(p.id);
      const played = !!fact?.played;
      const mean = {} as LaterRow["mean"], expected = {} as LaterRow["expected"], rank = {} as LaterRow["rank"], ruled = {} as LaterRow["ruled"];
      for (const arm of LATER_ARMS) {
        const f = arm === "L0" ? f0 : fcs[arm].forecastFor(p, w);
        mean[arm] = f.meanIfPlays;
        expected[arm] = f.expected;
        rank[arm] = f.laterRank ?? f.rank;
        ruled[arm] = f.laterRank !== undefined;
      }
      rows.push({ season, origin: W0, week: w, k: w - W0, id: p.id, position: p.position, group, l0Rank, byeTeamsAtW, byeAhead, byeAtW, onPage: onPage.has(p.id), played, actual: played ? scoreStatLine(data.ruleset, p.position, fact!.stats).total : 0, mean, expected, rank, ruled });
    }
  }
  return { rows, notes };
}

// ---------------------------------------------------------------------------------------------
// The two-way cluster bootstrap

/**
 * 90% interval of a statistic of row weights under the pigeonhole bootstrap: each resample draws player-seasons and
 * season|target-weeks independently with replacement, a row's weight is the product of its two counts. `stat` gets the
 * weights (rows with weight 0 drop out) and returns the statistic.
 */
export function twoWayInterval(rows: readonly LaterRow[], stat: (w: Float64Array) => number, seed = SEED, resamples = BOOT): [number, number] {
  if (!rows.length) return [NaN, NaN];
  const pIdx = new Map<string, number>(), wIdx = new Map<string, number>();
  const pi = new Int32Array(rows.length), wi = new Int32Array(rows.length);
  rows.forEach((r, i) => {
    const pk = `${r.season}|${r.id}`, wk = `${r.season}|${r.week}`;
    if (!pIdx.has(pk)) pIdx.set(pk, pIdx.size);
    if (!wIdx.has(wk)) wIdx.set(wk, wIdx.size);
    pi[i] = pIdx.get(pk)!;
    wi[i] = wIdx.get(wk)!;
  });
  const nP = pIdx.size, nW = wIdx.size;
  const rand = rng(seed);
  const out: number[] = [];
  const cp = new Float64Array(nP), cw = new Float64Array(nW), w = new Float64Array(rows.length);
  for (let b = 0; b < resamples; b++) {
    cp.fill(0);
    cw.fill(0);
    for (let i = 0; i < nP; i++) cp[Math.floor(rand() * nP)]!++;
    for (let i = 0; i < nW; i++) cw[Math.floor(rand() * nW)]!++;
    for (let i = 0; i < rows.length; i++) w[i] = cp[pi[i]!]! * cw[wi[i]!]!;
    out.push(stat(w));
  }
  const sorted = out.filter(Number.isFinite).sort((a, b) => a - b);
  return [sorted[Math.floor(0.05 * sorted.length)]!, sorted[Math.floor(0.95 * sorted.length)]!];
}

/** Weighted mean of per-row values under bootstrap weights. */
const weightedMean = (values: readonly number[]) => (w: Float64Array) => {
  let num = 0, den = 0;
  for (let i = 0; i < values.length; i++) {
    num += w[i]! * values[i]!;
    den += w[i]!;
  }
  return den ? num / den : NaN;
};

const sqDiff = (r: LaterRow, arm: LaterArm) => (r.actual - r.mean[arm]) ** 2 - (r.actual - r.mean.L0) ** 2;
const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);

export interface ErrorStats { n: number; mse: number; rmse: number; bias: number }
function errorStats(rows: readonly LaterRow[], arm: LaterArm): ErrorStats {
  let se = 0, e = 0;
  for (const r of rows) {
    const d = r.actual - r.mean[arm];
    se += d * d;
    e += d;
  }
  const n = rows.length;
  return { n, mse: n ? se / n : NaN, rmse: n ? Math.sqrt(se / n) : NaN, bias: n ? e / n : NaN };
}
const byArm = (rows: readonly LaterRow[]) => Object.fromEntries(LATER_ARMS.map((a) => [a, errorStats(rows, a)])) as Record<LaterArm, ErrorStats>;

export interface DiffStat { n: number; playerSeasons: number; mean: number; ci90: [number, number]; ci90Weeks: [number, number] }
function diffStat(rows: readonly LaterRow[], arm: LaterArm): DiffStat {
  const d = rows.map((r) => sqDiff(r, arm));
  return {
    n: rows.length, playerSeasons: new Set(rows.map((r) => `${r.season}|${r.id}`)).size, mean: mean(d),
    ci90: twoWayInterval(rows, weightedMean(d)),
    ci90Weeks: rows.length ? blockBootstrap(d, rows.map((r) => `${r.season}|${r.week}`)) : [NaN, NaN],
  };
}

/** Mean within-stratum Spearman (season × origin × target week × position, ≥ 8 rows) of an arm's mean against actual points. */
function discrimination(rows: readonly LaterRow[], arm: LaterArm): { mean: number; strata: number } {
  const strata = new Map<string, LaterRow[]>();
  for (const r of rows) {
    const k = `${r.season}|${r.origin}|${r.week}|${r.position}`;
    if (!strata.has(k)) strata.set(k, []);
    strata.get(k)!.push(r);
  }
  const rhos: number[] = [];
  for (const list of strata.values()) {
    if (list.length < 8) continue;
    const rho = spearman(list.map((r) => r.mean[arm]), list.map((r) => r.actual));
    if (Number.isFinite(rho)) rhos.push(rho);
  }
  return { mean: mean(rhos), strata: rhos.length };
}

const inBand = (r: LaterRow) => r.l0Rank !== undefined && r.l0Rank > (DEALT[r.position] ?? Infinity);

export interface ArmVerdict {
  pass: boolean;
  clauses: Record<"a" | "b" | "c" | "d" | "e" | "f", { pass: boolean; detail: string }>;
}

const K_BUCKETS: Array<[string, number, number]> = [["1", 1, 1], ["2-3", 2, 3], ["4-6", 4, 6], ["7+", 7, 99]];
const GROUPS: StatusGroup[] = ["untagged", "Q-on-page", "Q-off-page", "D/O", "reserve", "bye", "off-page"];

export interface LaterRankReport {
  trainFrom: number;
  seasons: number[];
  origins: number[];
  fitVersions: Record<string, string>;
  excluded: Record<string, string[]>;
  rows: { primary: number; all: number; playerSeasons: number };
  pooled: Record<LaterArm, ErrorStats>;
  perSeason: Record<string, Record<LaterArm, ErrorStats>>;
  /** P1 (a), (b), (d), (e), (f): the per-row squared-error difference against L0. */
  diff: Record<string, { pooled: DiffStat; perSeason: Record<string, DiffStat>; perPosition: Record<string, DiffStat>; freeAgentBand: DiffStat; playoffWeeks: DiffStat }>;
  discrimination: Record<LaterArm, { pooled: { mean: number; strata: number }; perSeason: Record<string, { mean: number; strata: number }> }>;
  verdicts: Record<string, ArmVerdict>;
  /** The selection rule's pairwise comparisons: later arm − earlier arm in the preference order, per-row squared error. */
  pairwise: Record<string, { mean: number; ci90: [number, number]; ci90Weeks: [number, number]; rmseGap: number }>;
  hypotheses: Record<string, unknown>;
  /** R-a */
  byGroup: Record<string, Record<LaterArm, ErrorStats>>;
  byK: Record<string, Record<LaterArm, ErrorStats>>;
  byOriginBand: Record<string, Record<LaterArm, ErrorStats>>;
  byTargetBand: Record<string, Record<LaterArm, ErrorStats>>;
  byByeTeams: Record<string, Record<LaterArm, ErrorStats>>;
  byByeAhead: Record<string, Record<LaterArm, ErrorStats>>;
  byPosition: Record<string, Record<LaterArm, ErrorStats>>;
  calibration: Record<string, Record<LaterArm, { intercept: number; slope: number; bias2: number; rest: number }>>;
  /** R-b */
  coverage: Record<string, Record<LaterArm, { ruled: number; differs: number; n: number }>>;
  /** R-c */
  rosSpearman: Record<LaterArm, { mean: number; groups: number }>;
  /** R-d */
  influence: Record<string, { perSeasonWithoutTop: Record<string, { mean: number; removed: string }>; top10Share: number }>;
  /** R-e */
  guardrail: Record<string, Record<LaterArm, { benchPlayers: number; notValuable: number; valuable: number; falseDroppable: number; falseValuable: number }>>;
  /** R-e's flag: worse than L0 on false-droppable in at least 2 of the 5 seasons (the guardrail would then keep L0's flag too). */
  guardrailFlag: Record<string, { worseSeasons: string[]; flagged: boolean }>;
  notes: string[];
  timing: { seconds: number };
}

export function evaluateLaterRank(data: Loaded, opts: { trainFrom: number; testSeasons: number[]; origins: number[]; log?: (s: string) => void }): LaterRankReport & { raw: LaterRow[] } {
  const t0 = Date.now();
  const log = opts.log ?? (() => {});
  const all: LaterRow[] = [];
  const notes: string[] = [];
  const fitVersions: Record<string, string> = {};
  const excluded: Record<string, string[]> = {};
  for (const S of opts.testSeasons) {
    const train = [...data.seasons.keys()].filter((y) => y >= opts.trainFrom && y < S).sort();
    if (!train.length) throw new Error(`no training seasons before ${S} from ${opts.trainFrom}`);
    const fit = fitForLive(data, train, S - 1, { hazard: true });
    fitVersions[String(S)] = `${fit.version} (train ${train.join(",")})`;
    const s = data.seasons.get(S)!;
    const exclude = s.dualListed ?? new Set<string>();
    excluded[String(S)] = [...exclude].sort();
    for (const W0 of opts.origins) {
      if (!s.ecr.has(W0) || !s.ecr.has(W0 - 1)) {
        notes.push(`${S} w${W0} skipped: no consensus page for week ${W0} or ${W0 - 1}.`);
        continue;
      }
      const { rows, notes: n } = originRows(data, S, W0, fit, { exclude });
      all.push(...rows);
      for (const x of n) if (!notes.includes(x)) notes.push(x);
      log(`${S} w${W0}: ${rows.length} player-weeks`);
    }
  }
  const seasons = opts.testSeasons.map(String);
  const played = all.filter((r) => r.played);
  const primary = played.filter((r) => r.week <= PRIMARY_LAST);
  const playoff = played.filter((r) => r.week > PRIMARY_LAST);
  const pooled = byArm(primary);
  const perSeason: LaterRankReport["perSeason"] = {};
  for (const S of seasons) perSeason[S] = byArm(primary.filter((r) => String(r.season) === S));
  log(`scoring ${primary.length} played rows through week ${PRIMARY_LAST}`);

  const diff: LaterRankReport["diff"] = {};
  const disc = {} as LaterRankReport["discrimination"];
  for (const arm of LATER_ARMS) {
    disc[arm] = { pooled: discrimination(primary, arm), perSeason: Object.fromEntries(seasons.map((S) => [S, discrimination(primary.filter((r) => String(r.season) === S), arm)])) };
  }
  const verdicts: LaterRankReport["verdicts"] = {};
  const f = (x: number, d = 3) => (Number.isFinite(x) ? x.toFixed(d) : "-");
  const ci = (c: [number, number]) => `[${f(c[0])}, ${f(c[1])}]`;
  for (const arm of CANDIDATE_ARMS) {
    const perS = Object.fromEntries(seasons.map((S) => [S, diffStat(primary.filter((r) => String(r.season) === S), arm)]));
    const perP = Object.fromEntries(SKILL.map((p) => [p, diffStat(primary.filter((r) => r.position === p), arm)]));
    diff[arm] = { pooled: diffStat(primary, arm), perSeason: perS, perPosition: perP, freeAgentBand: diffStat(primary.filter(inBand), arm), playoffWeeks: diffStat(playoff, arm) };
    log(`intervals for ${arm} done`);
    const D = diff[arm]!;
    const below = seasons.filter((S) => perSeason[S]![arm].mse < perSeason[S]!.L0.mse);
    const aboveSeason = seasons.filter((S) => perS[S]!.ci90[0] > 0);
    const discBelow = seasons.filter((S) => disc[arm].perSeason[S]!.mean < disc.L0.perSeason[S]!.mean);
    const posAbove = SKILL.filter((p) => perP[p]!.ci90[0] > 0);
    const clauses: ArmVerdict["clauses"] = {
      a: { pass: D.pooled.ci90[1] < 0, detail: `pooled MSE difference ${f(D.pooled.mean)} ${ci(D.pooled.ci90)} (weeks-only ${ci(D.pooled.ci90Weeks)}); bound: interval below zero` },
      b: { pass: below.length >= 4 && aboveSeason.length === 0, detail: `MSE below L0 in ${below.length} of ${seasons.length} seasons (${seasons.map((S) => `${S} ${f(perSeason[S]![arm].rmse)} vs ${f(perSeason[S]!.L0.rmse)}`).join("; ")}); seasons with the interval entirely above zero: ${aboveSeason.join(", ") || "none"}; bound: ≥ 4 below, none above` },
      c: { pass: disc[arm].pooled.mean > disc.L0.pooled.mean && discBelow.length <= 1, detail: `within-stratum Spearman ${f(disc[arm].pooled.mean)} vs L0 ${f(disc.L0.pooled.mean)} over ${disc[arm].pooled.strata} strata; below L0 in ${discBelow.length} season(s)${discBelow.length ? ` (${discBelow.join(", ")})` : ""}; bound: above pooled, below in ≤ 1` },
      d: { pass: posAbove.length === 0, detail: `positions with the interval entirely above zero: ${posAbove.join(", ") || "none"} (${SKILL.map((p) => `${p} ${f(perP[p]!.mean)} ${ci(perP[p]!.ci90)}`).join("; ")})` },
      e: { pass: !(D.freeAgentBand.ci90[0] > 0), detail: `free-agent band (below the dealt depth by L0's rank) ${f(D.freeAgentBand.mean)} ${ci(D.freeAgentBand.ci90)} over ${D.freeAgentBand.n} rows; bound: not entirely above zero` },
      f: { pass: !(D.playoffWeeks.ci90[0] > 0), detail: `weeks 15-17 ${f(D.playoffWeeks.mean)} ${ci(D.playoffWeeks.ci90)} over ${D.playoffWeeks.n} rows; bound: not entirely above zero` },
    };
    verdicts[arm] = { pass: Object.values(clauses).every((c) => c.pass), clauses };
  }

  const pairwise: LaterRankReport["pairwise"] = {};
  for (let i = 0; i < ARM_PREFERENCE.length; i++) for (let j = i + 1; j < ARM_PREFERENCE.length; j++) {
    const early = ARM_PREFERENCE[i]!, late = ARM_PREFERENCE[j]!;
    const d = primary.map((r) => (r.actual - r.mean[late]) ** 2 - (r.actual - r.mean[early]) ** 2);
    pairwise[`${late}-${early}`] = { mean: mean(d), ci90: twoWayInterval(primary, weightedMean(d)), ci90Weeks: blockBootstrap(d, primary.map((r) => `${r.season}|${r.week}`)), rmseGap: pooled[late].rmse - pooled[early].rmse };
  }

  // Hypotheses (read, never gated).
  const decidable = (rows: readonly LaterRow[]) => rows.length >= DECIDABLE.rows && new Set(rows.map((r) => `${r.season}|${r.id}`)).size >= DECIDABLE.playerSeasons;
  const residual = (rows: readonly LaterRow[], arm: LaterArm) => rows.map((r) => r.actual - r.mean[arm]);
  const h1: Record<string, unknown> = {};
  // (a) Q at W on the page; (b) his team on bye at W (whatever his status). Reported apart: the other groups below.
  for (const [name, sel] of [["Q at W, on the page", (r: LaterRow) => r.group === "Q-on-page"], ["team on bye at W", (r: LaterRow) => r.byeAtW]] as const) {
    const rows = primary.filter(sel);
    const l0Bias = errorStats(rows, "L0").bias;
    const l0Ci = twoWayInterval(rows, weightedMean(residual(rows, "L0")));
    const arms: Record<string, unknown> = {};
    for (const arm of CANDIDATE_ARMS) {
      const bySeason = seasons.map((S) => rows.filter((r) => String(r.season) === S)).filter(decidable);
      const better = bySeason.filter((rs) => Math.abs(errorStats(rs, arm).bias) < Math.abs(errorStats(rs, "L0").bias)).length;
      const ra = residual(rows, arm), r0 = residual(rows, "L0");
      // |arm bias| − |L0 bias| under the bootstrap weights.
      const absGap = (w: Float64Array) => Math.abs(weightedMean(ra)(w)) - Math.abs(weightedMean(r0)(w));
      const gapCi = twoWayInterval(rows, absGap);
      const below = Math.abs(errorStats(rows, arm).bias) < Math.abs(l0Bias);
      arms[arm] = { bias: errorStats(rows, arm).bias, absBiasGap: Math.abs(errorStats(rows, arm).bias) - Math.abs(l0Bias), absBiasGapCi90: gapCi, belowPooled: below, belowInSeasons: better, decidableSeasons: bySeason.length, holds: decidable(rows) && below && gapCi[1] < 0 && better >= 4 };
    }
    h1[name] = { n: rows.length, playerSeasons: new Set(rows.map((r) => `${r.season}|${r.id}`)).size, decidable: decidable(rows), l0Bias, l0BiasCi90: l0Ci, l0Holds: decidable(rows) && l0Ci[0] > 0, arms };
  }
  for (const [name, sel] of [["D/O on the page", (r: LaterRow) => r.group === "D/O" && r.onPage], ["D/O off the page", (r: LaterRow) => r.group === "D/O" && !r.onPage]] as const) {
    const rows = primary.filter(sel);
    h1[name] = { reported: true, ...byArm(rows) };
  }
  const h2: Record<string, unknown> = {};
  for (const p of ["RB", "WR", "TE"] as const) {
    // Rows R1o itself ranked (a player off the ROS page has no R1 − R1o gap); the gap is R1's bias minus R1o's.
    const rows = primary.filter((r) => r.position === p && r.ruled.R1o);
    const beyond = rows.filter((r) => r.rank.R1o! > STARTING[p]!);
    const within = rows.filter((r) => r.rank.R1o! <= STARTING[p]!);
    const gap = (rs: LaterRow[]) => errorStats(rs, "R1").bias - errorStats(rs, "R1o").bias;
    const ci = (rs: LaterRow[]) => twoWayInterval(rs, weightedMean(rs.map((r) => r.mean.R1o - r.mean.R1)));
    const pooledCi = ci(rows);
    h2[p] = { n: rows.length, pooledGap: gap(rows), pooledGapCi90: pooledCi, beyondGap: gap(beyond), beyondCi90: ci(beyond), withinGap: gap(within), withinCi90: ci(within), holds: gap(rows) > 0 && pooledCi[0] > 0 && gap(beyond) > gap(within) };
  }
  const h3: Record<string, unknown> = {};
  const early = primary.filter((r) => r.origin >= 4 && r.origin <= 7);
  for (const arm of CANDIDATE_ARMS) {
    const d = early.map((r) => sqDiff(r, arm));
    const isFar = early.map((r) => r.k >= 7), isNear = early.map((r) => r.k === 1);
    const stat = (w: Float64Array) => {
      let nf = 0, df = 0, nn = 0, dn = 0;
      for (let i = 0; i < d.length; i++) {
        if (isFar[i]) { nf += w[i]!; df += w[i]! * d[i]!; }
        if (isNear[i]) { nn += w[i]!; dn += w[i]! * d[i]!; }
      }
      return nf && nn ? df / nf - dn / nn : NaN;
    };
    const point = stat(new Float64Array(d.length).fill(1));
    const c90 = twoWayInterval(early, stat);
    h3[arm] = { farMinusNear: point, ci90: c90, holds: point < 0 && c90[1] < 0 };
  }
  const h4: Record<string, unknown> = {};
  for (const arm of CANDIDATE_ARMS) {
    const total = primary.reduce((a, r) => a + sqDiff(r, arm), 0);
    const tagged = primary.filter((r) => TAGGED_OR_BYE.has(r.group)).reduce((a, r) => a + sqDiff(r, arm), 0);
    const untagged = primary.filter((r) => r.group === "untagged");
    const ratio = errorStats(untagged, arm).mse / errorStats(untagged, "L0").mse;
    h4[arm] = { gainShareTaggedOrBye: total ? tagged / total : NaN, taggedRowShare: primary.filter((r) => TAGGED_OR_BYE.has(r.group)).length / primary.length, untaggedMseRatio: ratio, holds: total < 0 && tagged / total >= 0.5 && Math.abs(ratio - 1) <= 0.01 };
  }

  // Reported cuts.
  const cut = <K extends string>(keys: readonly K[], of: (r: LaterRow) => K | undefined) => {
    const out: Record<string, Record<LaterArm, ErrorStats>> = {};
    for (const k of keys) out[k] = byArm(primary.filter((r) => of(r) === k));
    return out;
  };
  const byGroup = cut(GROUPS, (r) => r.group);
  const byK = cut(K_BUCKETS.map((b) => b[0]), (r) => K_BUCKETS.find(([, lo, hi]) => r.k >= lo && r.k <= hi)?.[0]);
  const byOriginBand = cut(["4-6", "7-13"], (r) => (r.origin <= 6 ? "4-6" : "7-13"));
  const byTargetBand = cut(["5-8", "9-11", "12-14"], (r) => (r.week <= 8 ? "5-8" : r.week <= 11 ? "9-11" : "12-14"));
  const byByeTeams = cut(["0", "1-2", "3-4", "5+"], (r) => (r.byeTeamsAtW === 0 ? "0" : r.byeTeamsAtW <= 2 ? "1-2" : r.byeTeamsAtW <= 4 ? "3-4" : "5+"));
  const byByeAhead = cut(["bye ahead", "bye taken"], (r) => (r.byeAhead ? "bye ahead" : "bye taken"));
  const byPosition = cut(SKILL, (r) => r.position);
  const calibration: LaterRankReport["calibration"] = {};
  for (const S of seasons) for (const p of SKILL) {
    const rows = primary.filter((r) => String(r.season) === S && r.position === p);
    calibration[`${S} ${p}`] = Object.fromEntries(LATER_ARMS.map((arm) => {
      const x = rows.map((r) => r.mean[arm]), y = rows.map((r) => r.actual);
      const mx = mean(x), my = mean(y);
      let num = 0, den = 0;
      for (let i = 0; i < x.length; i++) { num += (x[i]! - mx) * (y[i]! - my); den += (x[i]! - mx) ** 2; }
      const slope = den ? num / den : NaN;
      const e = errorStats(rows, arm);
      return [arm, { intercept: my - slope * mx, slope, bias2: e.bias ** 2, rest: e.mse - e.bias ** 2 }];
    })) as Record<LaterArm, { intercept: number; slope: number; bias2: number; rest: number }>;
  }
  const coverage: LaterRankReport["coverage"] = {};
  for (const S of seasons) for (const p of SKILL) for (const band of ["within", "below"] as const) {
    const rows = primary.filter((r) => String(r.season) === S && r.position === p && (band === "below") === inBand(r));
    coverage[`${S} ${p} ${band}`] = Object.fromEntries(LATER_ARMS.map((arm) => [arm, { n: rows.length, ruled: rows.length ? rows.filter((r) => r.ruled[arm]).length / rows.length : NaN, differs: rows.length ? rows.filter((r) => r.rank[arm] !== r.rank.L0).length / rows.length : NaN }])) as Record<LaterArm, { ruled: number; differs: number; n: number }>;
  }
  // R-c: per (season, origin, position), every player's expected and realized totals through 14 (0 when he did not play).
  const totals = new Map<string, Map<string, { exp: Record<LaterArm, number>; act: number }>>();
  for (const r of all) {
    if (r.week > PRIMARY_LAST) continue;
    const key = `${r.season}|${r.origin}|${r.position}`;
    if (!totals.has(key)) totals.set(key, new Map());
    const m = totals.get(key)!;
    if (!m.has(r.id)) m.set(r.id, { exp: Object.fromEntries(LATER_ARMS.map((a) => [a, 0])) as Record<LaterArm, number>, act: 0 });
    const t = m.get(r.id)!;
    for (const a of LATER_ARMS) t.exp[a] += r.expected[a];
    t.act += r.actual;
  }
  const rosSpearman = {} as LaterRankReport["rosSpearman"];
  for (const a of LATER_ARMS) {
    const rhos: number[] = [];
    for (const m of totals.values()) {
      if (m.size < 8) continue;
      const vs = [...m.values()];
      const rho = spearman(vs.map((v) => v.exp[a]), vs.map((v) => v.act));
      if (Number.isFinite(rho)) rhos.push(rho);
    }
    rosSpearman[a] = { mean: mean(rhos), groups: rhos.length };
  }
  // R-d: influence of single player-seasons on the per-row MSE difference.
  const influence: LaterRankReport["influence"] = {};
  for (const arm of CANDIDATE_ARMS) {
    const byPS = new Map<string, { sum: number; n: number }>();
    for (const r of primary) {
      const k = `${r.season}|${r.id}`;
      const v = byPS.get(k) ?? { sum: 0, n: 0 };
      v.sum += sqDiff(r, arm);
      v.n++;
      byPS.set(k, v);
    }
    const perSeasonWithoutTop: Record<string, { mean: number; removed: string }> = {};
    for (const S of seasons) {
      const ps = [...byPS].filter(([k]) => k.startsWith(`${S}|`));
      const sum = ps.reduce((a, [, v]) => a + v.sum, 0), n = ps.reduce((a, [, v]) => a + v.n, 0);
      let best = { mean: sum / n, removed: "" };
      for (const [k, v] of ps) {
        const m = (sum - v.sum) / (n - v.n);
        if (Math.abs(m - sum / n) > Math.abs(best.mean - sum / n) || !best.removed) best = { mean: m, removed: k };
      }
      perSeasonWithoutTop[S] = best;
    }
    const total = [...byPS.values()].reduce((a, v) => a + v.sum, 0);
    const top = [...byPS.values()].sort((a, b) => Math.abs(b.sum) - Math.abs(a.sum)).slice(0, 10).reduce((a, v) => a + v.sum, 0);
    influence[arm] = { perSeasonWithoutTop, top10Share: total ? top / total : NaN };
  }
  // R-e: the guardrail's question, per season × origin × position.
  const guardrail: LaterRankReport["guardrail"] = {};
  // Expected and realized totals over W+1..17, weeks 15-17 at 0.5 on both (one scale for the 10-point threshold).
  const tot = new Map<string, Map<string, { exp: Record<LaterArm, number>; act: number; rank?: number }>>();
  for (const r of all) {
    const key = `${r.season}|${r.origin}|${r.position}`;
    if (!tot.has(key)) tot.set(key, new Map());
    const m = tot.get(key)!;
    if (!m.has(r.id)) m.set(r.id, { exp: Object.fromEntries(LATER_ARMS.map((a) => [a, 0])) as Record<LaterArm, number>, act: 0, rank: r.l0Rank });
    const t = m.get(r.id)!;
    const wt = r.week > PRIMARY_LAST ? 0.5 : 1;
    for (const a of LATER_ARMS) t.exp[a] += wt * r.expected[a];
    t.act += wt * r.actual;
  }
  for (const S of seasons) {
    guardrail[S] = Object.fromEntries(LATER_ARMS.map((arm) => {
      let bench = 0, nv = 0, v = 0, fd = 0, fv = 0;
      for (const [key, m] of tot) {
        if (!key.startsWith(`${S}|`)) continue;
        const pos = key.split("|")[2]!;
        const players = [...m.values()];
        const fas = players.filter((p) => p.rank !== undefined && p.rank > DEALT[pos]!);
        if (!fas.length) continue;
        const bestFa = fas.reduce((a, b) => (b.exp[arm] > a.exp[arm] ? b : a));
        for (const b of players.filter((p) => p.rank !== undefined && p.rank >= BENCH_FROM[pos]! && p.rank <= DEALT[pos]!)) {
          bench++;
          const over = b.exp[arm] - bestFa.exp[arm];
          const real = b.act - bestFa.act;
          if (over < 10) { nv++; if (real >= 10) fd++; }
          else { v++; if (real < 10) fv++; }
        }
      }
      return [arm, { benchPlayers: bench, notValuable: nv, valuable: v, falseDroppable: nv ? fd / nv : NaN, falseValuable: v ? fv / v : NaN }];
    })) as LaterRankReport["guardrail"][string];
  }
  const guardrailFlag: LaterRankReport["guardrailFlag"] = {};
  for (const arm of CANDIDATE_ARMS) {
    const worseSeasons = seasons.filter((S) => guardrail[S]![arm].falseDroppable > guardrail[S]!.L0.falseDroppable);
    guardrailFlag[arm] = { worseSeasons, flagged: worseSeasons.length >= 2 };
  }
  const playerSeasons = new Set(primary.map((r) => `${r.season}|${r.id}`)).size;
  return {
    trainFrom: opts.trainFrom, seasons: opts.testSeasons, origins: opts.origins, fitVersions, excluded,
    rows: { primary: primary.length, all: all.length, playerSeasons },
    pooled, perSeason, diff, discrimination: disc, verdicts, pairwise, hypotheses: { H1: h1, H2: h2, H3: h3, H4: h4 },
    byGroup, byK, byOriginBand, byTargetBand, byByeTeams, byByeAhead, byPosition, calibration, coverage, rosSpearman, influence, guardrail, guardrailFlag,
    notes, timing: { seconds: (Date.now() - t0) / 1000 }, raw: all,
  };
}

export function describeLaterRank(r: LaterRankReport): string {
  const f = (x: number, d = 3) => (Number.isFinite(x) ? x.toFixed(d) : "-");
  const lines = [`Later-week rank study · test ${r.seasons.join(", ")} · origins ${r.origins[0]}-${r.origins[r.origins.length - 1]} · ${r.rows.primary} played player-weeks through ${PRIMARY_LAST} from ${r.rows.playerSeasons} player-seasons (${r.rows.all} rows) · ${r.timing.seconds.toFixed(0)}s`];
  const table = (title: string, t: Record<string, Record<LaterArm, ErrorStats>>) => {
    lines.push(`${title.padEnd(14)} ${LATER_ARMS.map((a) => `${a} rmse/bias`.padStart(17)).join(" ")}      n`);
    for (const [k, v] of Object.entries(t)) lines.push(`${k.padEnd(14)} ${LATER_ARMS.map((a) => `${f(v[a].rmse)}/${(v[a].bias >= 0 ? "+" : "") + f(v[a].bias, 2)}`.padStart(17)).join(" ")} ${String(v.L0.n).padStart(6)}`);
  };
  table("season", { ...r.perSeason, pooled: r.pooled });
  table("status at W", r.byGroup);
  table("weeks ahead", r.byK);
  table("origin", r.byOriginBand);
  table("target week", r.byTargetBand);
  table("bye teams at W", r.byByeTeams);
  table("bye", r.byByeAhead);
  table("position", r.byPosition);
  lines.push(`discrimination (within-stratum Spearman): ${LATER_ARMS.map((a) => `${a} ${f(r.discrimination[a].pooled.mean)}`).join(" · ")}`);
  lines.push(`ROS-total Spearman (R-c): ${LATER_ARMS.map((a) => `${a} ${f(r.rosSpearman[a].mean)}`).join(" · ")} over ${r.rosSpearman.L0.groups} groups`);
  for (const [arm, v] of Object.entries(r.verdicts)) {
    lines.push(`P1 ${arm}: ${v.pass ? "PASS" : "FAIL"}`);
    for (const [k, c] of Object.entries(v.clauses)) lines.push(`   (${k}) ${c.pass ? "ok  " : "FAIL"} ${c.detail}`);
  }
  lines.push(`hypotheses: ${JSON.stringify(r.hypotheses)}`);
  return lines.join("\n");
}

// ---------------------------------------------------------------------------------------------
// The decision (P1, P2 and the selection rule as pre-registered)

/** What P2 reads from the roster study: the merged report's drop-ordering ρ and the rescore's G1s and G2q. */
export interface LaterRankP2Inputs {
  rho: Record<string, number>;
  g1s: Record<string, { pass: boolean; mae: number; baselineMae: number }>;
  g2q: Record<string, { pass: boolean; bySeason: Record<string, number> }>;
}

export interface LaterRankDecision {
  arms: Record<string, { p1: boolean; p2: boolean; p2Clauses: Record<string, { pass: boolean; detail: string }>; lagP1?: boolean }>;
  selected?: LaterArm;
  /** For a selected R arm: whether it may drive the runs whose newest ROS page predates last week's games. */
  laggedRunsUse?: LaterArm | "L0";
  reasons: string[];
}

const VALUATION_OF: Partial<Record<LaterArm, string>> = { MED: "V2hMED", R1: "V2hR1", R1o: "V2hR1o" };

export function decideLaterRank(p1: Pick<LaterRankReport, "verdicts" | "pairwise" | "pooled">, p2: LaterRankP2Inputs): LaterRankDecision {
  const out: LaterRankDecision = { arms: {}, reasons: [] };
  const rhoBase = p2.rho.V2h;
  for (const arm of ARM_PREFERENCE) {
    const v = VALUATION_OF[arm]!;
    const g1 = p2.g1s[v], g2 = p2.g2q[v], rho = p2.rho[v];
    const isR = arm !== "MED";
    const clauses: Record<string, { pass: boolean; detail: string }> = {
      G1s: { pass: !!g1?.pass, detail: g1 ? `scale-matched MAE ${g1.mae.toFixed(3)} vs V2h ${g1.baselineMae.toFixed(3)}` : "missing" },
      G2q: { pass: !!g2?.pass && (!isR || (g2.bySeason["2025"] ?? -1) >= 0), detail: g2 ? `matched-rate payoff by season ${Object.entries(g2.bySeason).map(([s, x]) => `${s} ${x.toFixed(1)}`).join(", ")}${isR ? " (2025 must be ≥ 0)" : ""}` : "missing" },
      G3: { pass: rho !== undefined && rhoBase !== undefined && rho >= rhoBase - 0.02, detail: rho !== undefined && rhoBase !== undefined ? `drop-ordering ρ ${rho.toFixed(3)} vs V2h ${rhoBase.toFixed(3)} − 0.02` : "missing" },
    };
    const lag = LAG_OF[arm];
    out.arms[arm] = { p1: !!p1.verdicts[arm]?.pass, p2: Object.values(clauses).every((c) => c.pass), p2Clauses: clauses, ...(lag ? { lagP1: !!p1.verdicts[lag]?.pass } : {}) };
  }
  const passing = ARM_PREFERENCE.filter((a) => out.arms[a]!.p1 && out.arms[a]!.p2);
  if (!passing.length) {
    out.reasons.push("No arm passes both P1 and P2: L0 stays.");
    return out;
  }
  // A later arm wins only if it beats every earlier passing arm: its pooled MSE lower with the interval of the per-row
  // difference entirely below zero, and against MED also an RMSE lower by more than 0.05.
  const beats = (late: LaterArm, early: LaterArm) => {
    const pw = p1.pairwise[`${late}-${early}`];
    const ok = !!pw && pw.mean < 0 && pw.ci90[1] < 0 && (early !== "MED" || pw.rmseGap < -0.05);
    out.reasons.push(`${late} over ${early}: per-row difference ${pw ? `${pw.mean.toFixed(3)} [${pw.ci90[0].toFixed(3)}, ${pw.ci90[1].toFixed(3)}], RMSE gap ${pw.rmseGap.toFixed(3)}` : "missing"} → ${ok ? "beats it" : "does not"}`);
    return ok;
  };
  let chosen = passing[0]!;
  for (const later of passing.slice(1)) if (passing.slice(0, passing.indexOf(later)).every((e) => beats(later, e))) chosen = later;
  out.selected = chosen;
  if (chosen !== "MED") {
    const lagOk = !!out.arms[chosen]!.lagP1;
    out.laggedRunsUse = lagOk ? chosen : passing.includes("MED") ? "MED" : "L0";
    out.reasons.push(`${chosen}'s lagged arm ${lagOk ? "passes" : "fails"} P1: the runs whose newest ROS page predates last week's games use ${out.laggedRunsUse}.`);
  }
  return out;
}
