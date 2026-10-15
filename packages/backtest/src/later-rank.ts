/**
 * The later-week rank study (docs/MODEL.md → "The later-week rank — deep dive (round 2 item 10)"): every player of the
 * roster study's pool at origin W is forecast for the weeks W+1..17 from the planner input as it stood on W's Friday,
 * once per arm. The arms differ only in the rank behind the later weeks' mean (`PlanInput.laterRank`); the forecast,
 * P(play), the fit and the data are shared. Scored against the points each player scored in the weeks he played.
 */
import { type LaterRankRule, makeForecaster } from "@fa/planner";
import type { FantasyPosition } from "@fa/players";
import { scoreStatLine } from "@fa/scoring";
import { blockBootstrap } from "./breakouts";
import type { Loaded } from "./load";
import { laterRankAt } from "./ranks";
import { planInputAt, reserveStatusAt, studyPool } from "./roster-value";
import { type LiveFit, fitForLive, spearman } from "./run";

export const LATER_ARMS = ["L0", "M4", "R1", "R1o"] as const;
export type LaterArm = (typeof LATER_ARMS)[number];
export const RULE_OF: Record<Exclude<LaterArm, "L0">, LaterRankRule> = { M4: "median4", R1: "ros", R1o: "ros-order" };
/** The tie order of the selection rule: no new source first, the known scale mismatch last. */
export const ARM_PREFERENCE: LaterArm[] = ["M4", "R1o", "R1"];
const SKILL: FantasyPosition[] = ["QB", "RB", "WR", "TE"];
/** The primary horizon ends where the roster study's does (HypeSeason's playoffs start at 15); 15-17 are reported apart. */
export const PRIMARY_LAST = 14;
export const REPORTED_LAST = 17;

export type StatusGroup = "untagged" | "Q" | "D/O" | "reserve" | "off-page";

export interface LaterRow {
  season: number;
  origin: number;
  week: number;
  k: number;
  id: string;
  position: FantasyPosition;
  group: StatusGroup;
  played: boolean;
  actual: number;
  /** Mean if he plays (calibrated, as live) per arm. */
  mean: Record<LaterArm, number>;
  /** mean × P(play) per arm (P(play) is the live rule's in every arm). */
  expected: Record<LaterArm, number>;
  /** Whether the arm's rule supplied the rank (false = the live rule's rank stood in). */
  ruled: Record<LaterArm, boolean>;
}

function groupOf(reported: string, reserve: boolean, onPage: boolean): StatusGroup {
  if (reserve) return "reserve";
  if (reported === "D" || reported === "O") return "D/O";
  if (reported === "Q") return "Q";
  if (!onPage) return "off-page";
  return "untagged";
}

/** Every pool player × later week for one origin, all arms. */
export function originRows(data: Loaded, season: number, W0: number, fit: LiveFit, opts: { lastWeek?: number } = {}): { rows: LaterRow[]; notes: string[] } {
  const s = data.seasons.get(season)!;
  const last = opts.lastWeek ?? REPORTED_LAST;
  const notes: string[] = [];
  const pool = studyPool(data, season, W0).filter((p) => SKILL.includes(p.position));
  const roster = pool.map((p) => ({ id: p.id, name: p.name, position: p.position, positions: [p.position], team: p.team, slot: "BN", status: reserveStatusAt(s, p.id, W0), bye: false, matchedVia: "study" }));
  const base = planInputAt(data, season, W0, fit, new Map([[1, roster]]));
  const maps: Partial<Record<LaterArm, Map<string, number>>> = {};
  for (const arm of LATER_ARMS) if (arm !== "L0") maps[arm] = laterRankAt(s, W0, RULE_OF[arm]);
  if (!s.ros.has(W0)) notes.push(`${season} w${W0}: no rest-of-season page; R1 and R1o fall back to the live rule.`);
  const fcs = Object.fromEntries(LATER_ARMS.map((arm) => [arm, makeForecaster(arm === "L0" ? base : { ...base, laterRank: maps[arm] })])) as Record<LaterArm, ReturnType<typeof makeForecaster>>;
  const onPage = s.ecr.get(W0)!;
  const rows: LaterRow[] = [];
  for (const p of roster) {
    const now = fcs.L0.forecastOne(p);
    const group = groupOf(now.status, !!p.status, onPage.has(p.id));
    for (let w = W0 + 1; w <= last; w++) {
      const f0 = fcs.L0.forecastFor(p, w);
      if (f0.onBye) continue;
      const fact = s.byWeek.get(w)?.get(p.id);
      const played = !!fact?.played;
      const mean = {} as Record<LaterArm, number>, expected = {} as Record<LaterArm, number>, ruled = {} as Record<LaterArm, boolean>;
      for (const arm of LATER_ARMS) {
        const f = arm === "L0" ? f0 : fcs[arm].forecastFor(p, w);
        mean[arm] = f.meanIfPlays;
        expected[arm] = f.expected;
        ruled[arm] = f.laterRank !== undefined;
      }
      rows.push({ season, origin: W0, week: w, k: w - W0, id: p.id, position: p.position, group, played, actual: played ? scoreStatLine(data.ruleset, p.position, fact!.stats).total : 0, mean, expected, ruled });
    }
  }
  return { rows, notes };
}

export interface ErrorStats { n: number; mse: number; rmse: number; bias: number }

function errorStats(rows: readonly LaterRow[], arm: LaterArm): ErrorStats {
  let se = 0, e = 0;
  for (const r of rows) {
    const d = r.actual - r.mean[arm];
    se += d * d;
    e += d;
  }
  const n = rows.length;
  return { n, mse: n ? se / n : 0, rmse: n ? Math.sqrt(se / n) : 0, bias: n ? e / n : 0 };
}

const byArm = (rows: readonly LaterRow[]) => Object.fromEntries(LATER_ARMS.map((a) => [a, errorStats(rows, a)])) as Record<LaterArm, ErrorStats>;

const K_BUCKETS: Array<[string, number, number]> = [["1", 1, 1], ["2-3", 2, 3], ["4-6", 4, 6], ["7+", 7, 99]];
const GROUPS: StatusGroup[] = ["untagged", "Q", "D/O", "reserve", "off-page"];

export interface LaterRankReport {
  trainFrom: number;
  seasons: number[];
  origins: number[];
  fitVersions: Record<string, string>;
  rows: { primary: number; all: number };
  /** P1: played weeks W+1..14. */
  pooled: Record<LaterArm, ErrorStats>;
  perSeason: Record<string, Record<LaterArm, ErrorStats>>;
  /** Pooled per-row squared-error difference (arm − L0) and its 90% block-bootstrap interval (blocks: season|target week). */
  msDiff: Record<string, { mean: number; ci90: [number, number] }>;
  verdicts: Record<string, { pass: boolean; detail: string }>;
  /** R-a */
  byGroup: Record<string, Record<LaterArm, ErrorStats>>;
  byK: Record<string, Record<LaterArm, ErrorStats>>;
  byPosition: Record<string, Record<LaterArm, ErrorStats>>;
  /** R-b: share of primary rows whose rank came from the arm's rule. */
  ruledShare: Record<LaterArm, number>;
  /** R-c: mean within (season, origin, position) Spearman of the expected rest-of-season total against the realized total. */
  rosSpearman: Record<LaterArm, { mean: number; groups: number }>;
  /** R-d: played weeks 15-17. */
  playoffWeeks: Record<LaterArm, ErrorStats>;
  notes: string[];
  timing: { seconds: number };
}

export function evaluateLaterRank(data: Loaded, opts: { trainFrom: number; testSeasons: number[]; origins: number[]; log?: (s: string) => void }): LaterRankReport & { raw: LaterRow[] } {
  const t0 = Date.now();
  const log = opts.log ?? (() => {});
  const all: LaterRow[] = [];
  const notes: string[] = [];
  const fitVersions: Record<string, string> = {};
  for (const S of opts.testSeasons) {
    const train = [...data.seasons.keys()].filter((y) => y >= opts.trainFrom && y < S).sort();
    if (!train.length) throw new Error(`no training seasons before ${S} from ${opts.trainFrom}`);
    const fit = fitForLive(data, train, S - 1, { hazard: true });
    fitVersions[String(S)] = `${fit.version} (train ${train.join(",")})`;
    const s = data.seasons.get(S)!;
    for (const W0 of opts.origins) {
      if (!s.ecr.has(W0) || !s.ecr.has(W0 - 1)) {
        notes.push(`${S} w${W0} skipped: no consensus page for week ${W0} or ${W0 - 1}.`);
        continue;
      }
      const { rows, notes: n } = originRows(data, S, W0, fit);
      all.push(...rows);
      notes.push(...n);
      log(`${S} w${W0}: ${rows.length} player-weeks`);
    }
  }
  const primary = all.filter((r) => r.played && r.week <= PRIMARY_LAST);
  const pooled = byArm(primary);
  const perSeason: LaterRankReport["perSeason"] = {};
  for (const S of opts.testSeasons) perSeason[String(S)] = byArm(primary.filter((r) => r.season === S));
  const msDiff: LaterRankReport["msDiff"] = {};
  const verdicts: LaterRankReport["verdicts"] = {};
  const blocks = primary.map((r) => `${r.season}|${r.week}`);
  for (const arm of LATER_ARMS) {
    if (arm === "L0") continue;
    const d = primary.map((r) => (r.actual - r.mean[arm]) ** 2 - (r.actual - r.mean.L0) ** 2);
    const ci90 = blockBootstrap(d, blocks);
    msDiff[arm] = { mean: d.reduce((a, b) => a + b, 0) / Math.max(1, d.length), ci90 };
    const everySeason = opts.testSeasons.every((S) => perSeason[String(S)]![arm].mse < perSeason[String(S)]!.L0.mse);
    const f = (x: number) => x.toFixed(3);
    verdicts[`P1 ${arm}`] = {
      pass: everySeason && ci90[1] < 0,
      detail: `MSE below L0 in every season: ${everySeason ? "yes" : "no"} (${opts.testSeasons.map((S) => `${S} ${f(perSeason[String(S)]![arm].rmse)} vs ${f(perSeason[String(S)]!.L0.rmse)}`).join("; ")}); pooled RMSE ${f(pooled[arm].rmse)} vs ${f(pooled.L0.rmse)}, MSE difference ${f(msDiff[arm].mean)} [${f(ci90[0])}, ${f(ci90[1])}] (bound: interval below zero)`,
    };
  }
  const byGroup: LaterRankReport["byGroup"] = {};
  for (const g of GROUPS) byGroup[g] = byArm(primary.filter((r) => r.group === g));
  const byK: LaterRankReport["byK"] = {};
  for (const [name, lo, hi] of K_BUCKETS) byK[name] = byArm(primary.filter((r) => r.k >= lo && r.k <= hi));
  const byPosition: LaterRankReport["byPosition"] = {};
  for (const p of SKILL) byPosition[p] = byArm(primary.filter((r) => r.position === p));
  const ruledShare = Object.fromEntries(LATER_ARMS.map((a) => [a, primary.length ? primary.filter((r) => r.ruled[a]).length / primary.length : 0])) as Record<LaterArm, number>;
  // R-c: per (season, origin, position), every player's expected and realized totals over the later weeks through 14 (byes skipped, 0 when he did not play).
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
      rhos.push(spearman(vs.map((v) => v.exp[a]), vs.map((v) => v.act)));
    }
    rosSpearman[a] = { mean: rhos.length ? rhos.reduce((x, y) => x + y, 0) / rhos.length : 0, groups: rhos.length };
  }
  const playoffWeeks = byArm(all.filter((r) => r.played && r.week > PRIMARY_LAST));
  return {
    trainFrom: opts.trainFrom, seasons: opts.testSeasons, origins: opts.origins, fitVersions,
    rows: { primary: primary.length, all: all.length },
    pooled, perSeason, msDiff, verdicts, byGroup, byK, byPosition, ruledShare, rosSpearman, playoffWeeks,
    notes, timing: { seconds: (Date.now() - t0) / 1000 }, raw: all,
  };
}

export function describeLaterRank(r: LaterRankReport): string {
  const f = (x: number, d = 3) => x.toFixed(d);
  const lines = [`Later-week rank study · test ${r.seasons.join(", ")} · origins ${r.origins[0]}-${r.origins[r.origins.length - 1]} · ${r.rows.primary} played player-weeks through ${PRIMARY_LAST} (${r.rows.all} rows) · ${r.timing.seconds.toFixed(0)}s`];
  const table = (title: string, t: Record<string, Record<LaterArm, ErrorStats>>) => {
    lines.push(`${title.padEnd(12)} ${LATER_ARMS.map((a) => `${a} rmse/bias`.padStart(17)).join(" ")}      n`);
    for (const [k, v] of Object.entries(t)) lines.push(`${k.padEnd(12)} ${LATER_ARMS.map((a) => `${f(v[a].rmse)}/${(v[a].bias >= 0 ? "+" : "") + f(v[a].bias, 2)}`.padStart(17)).join(" ")} ${String(v.L0.n).padStart(6)}`);
  };
  table("season", { ...r.perSeason, pooled: r.pooled });
  table("status at W", r.byGroup);
  table("weeks ahead", r.byK);
  table("position", r.byPosition);
  table("weeks 15-17", { all: r.playoffWeeks });
  lines.push(`rank from the rule: ${LATER_ARMS.map((a) => `${a} ${(100 * r.ruledShare[a]).toFixed(1)}%`).join(" · ")}`);
  lines.push(`ROS-total Spearman (R-c): ${LATER_ARMS.map((a) => `${a} ${f(r.rosSpearman[a].mean)}`).join(" · ")} over ${r.rosSpearman.L0.groups} season×origin×position groups`);
  for (const [k, v] of Object.entries(r.verdicts)) lines.push(`${k} ${v.pass ? "PASS" : "FAIL"}: ${v.detail}`);
  return lines.join("\n");
}
