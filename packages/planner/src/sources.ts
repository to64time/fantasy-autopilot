/**
 * Item E (docs/MODEL.md → "E. Yahoo's projection scored live beside ours"): Yahoo has no projection history, so
 * the only test is live. Every plan run writes a point-in-time source log (ours, FantasyPros' r2p_pts and Yahoo's
 * projected points from the roster import, with the import's time, each player's kickoff and lock state). On
 * Tuesday `gradeSources` scores the week: per player the latest run before his kickoff whose import also precedes
 * it; MAE / bias / RMSE / within-position Spearman per source and split; the decision metric is each imported
 * roster's best lineup under each source against the hindsight-best lineup. `summarizeSourceGrades` pools the
 * counted weeks with a seeded block bootstrap over weeks and states the verdict the pre-registered gate gives.
 * Pure: the same inputs give the same numbers.
 */
import { optimizeLineup, type ValuedPlayer } from "@fa/decisions";
import { type PlayerWeekFact, seedFromString } from "@fa/models";
import type { FantasyPosition } from "@fa/players";
import { INJURED_RESERVE, type Ruleset } from "@fa/rules";
import { scoreStatLine } from "@fa/scoring";
import type { Forecaster, Plan, PlanInput } from "./index";

export const SOURCE_NAMES = ["ours", "yahoo", "fantasypros", "blend", "blend21"] as const;
export type SourceName = (typeof SOURCE_NAMES)[number];
export const SOURCE_LABELS: Record<SourceName, string> = { ours: "ours", yahoo: "Yahoo", fantasypros: "FantasyPros", blend: "blend 50/50", blend21: "blend 2:1" };
const POSITIONS: FantasyPosition[] = ["QB", "RB", "WR", "TE", "K", "DEF"];

/** One rostered player at one plan run: every source's number for this week, point in time. */
export interface SourceLogEntry {
  playerId: string;
  name: string;
  position: FantasyPosition;
  nflTeam?: string;
  /** The imported roster (league team number) the player sits on, and his slot there. */
  team: number;
  slot: string;
  status: string;
  onBye: boolean;
  kickoff?: string;
  locked: boolean;
  /** Our expected points this week. */
  ours: number;
  /** Yahoo's projected points as the roster import read them (absent when the import had none). */
  yahoo?: number;
  /** FantasyPros' consensus projected points (r2p_pts) when this week's page carried them. */
  fantasypros?: number;
  /** Sleeper's and ESPN's projected points under the league's scoring. NOT WIRED (audit H-12): never set by a job, never graded. */
  sleeper?: number;
  espn?: number;
}

export interface SourceLog {
  /** The run's time (the plan's generatedAt). */
  generatedAt: string;
  /** When the rosters (and Yahoo's numbers) were read, and the week they were read for. */
  import?: { fetchedAt: string; periodKey: string };
  entries: SourceLogEntry[];
}

/** The point-in-time log for a plan: every player on every imported roster with each source's number. */
export function buildSourceLog(input: PlanInput, fc: Pick<Forecaster, "forecasts" | "forecastFor" | "ecrById" | "week">): SourceLog {
  const entries: SourceLogEntry[] = [];
  const { sleeper, espn } = input.publicProjections ?? {};
  for (const [team, roster] of [...input.rosters.entries()].sort((a, b) => a[0] - b[0])) {
    for (const p of roster) {
      const f = fc.forecasts[p.id] ?? fc.forecastFor(p, fc.week);
      const fp = fc.ecrById.get(p.id)?.projectedPoints;
      entries.push({
        playerId: p.id, name: p.name, position: p.position, nflTeam: f.team ?? p.team, team, slot: p.slot, status: f.status, onBye: f.onBye || p.bye,
        kickoff: f.kickoff?.toISOString(), locked: f.locked, ours: f.expected,
        ...(p.yahooProjected !== undefined ? { yahoo: p.yahooProjected } : {}),
        ...(fp !== undefined ? { fantasypros: fp } : {}),
        ...(sleeper?.has(p.id) ? { sleeper: sleeper.get(p.id)! } : {}),
        ...(espn?.has(p.id) ? { espn: espn.get(p.id)! } : {}),
      });
    }
  }
  return {
    generatedAt: input.now.toISOString(),
    ...(input.rosterImport ? { import: { fetchedAt: input.rosterImport.fetchedAt.toISOString(), periodKey: input.rosterImport.periodKey } } : {}),
    entries,
  };
}

export interface SourceMetrics {
  n: number;
  mae: number;
  /** Mean (actual − projected): positive = the source under-projects. */
  bias: number;
  rmse: number;
  /** Within-position Spearman among players who played (n-weighted over positions), when enough played. */
  spearman?: number;
}

export type SourceSplit = "myStarters" | "myRoster" | "allRosters";
export type YahooAgeBucket = "<24h" | "24-48h" | ">=48h" | "unknown";
export const YAHOO_AGE_BUCKETS: YahooAgeBucket[] = ["<24h", "24-48h", ">=48h", "unknown"];

export interface FpStats {
  n: number;
  sx: number;
  sy: number;
  sxx: number;
  sxy: number;
}
export interface FpMap {
  a: number;
  b: number;
  n: number;
}

/** One graded week. */
export interface SourceGrade {
  periodKey: string;
  season: number;
  week: number;
  /** Set when the week was seeded from outside the live system (`atmfl-retro`, `atmfl-pretime`): never counted. */
  provenance?: string;
  /** Plan runs of the week that were considered. */
  runs: number;
  /** Rosters present in the runs used. */
  teams: number;
  /** Non-bye rostered player-weeks with a kickoff (the eligible set). */
  eligible: number;
  /** Player-weeks scored: eligible, with a run before kickoff, and both our number and Yahoo's (paired). */
  scored: number;
  /** Share of the eligible player-weeks with a run before kickoff that carried a Yahoo number (the counting rule's 90%). */
  yahooCoverage: number;
  fpCoverage: number;
  /** Eligible players no run preceded (kickoff before every run, or every import). */
  noRunBeforeKickoff: number;
  /** Rostered players whose game was not final when graded (left out; `finalTeams` given). */
  unfinished: number;
  /** Scored players with no box-score row (treated as 0, did not play). */
  missingFacts: number;
  medianYahooAgeHours?: number;
  sameWeekImport: boolean;
  /** Runs left out because their roster import was read for another week (never chosen for any player). */
  otherWeekRuns?: number;
  counted: boolean;
  countReasons: string[];
  /** The FantasyPros map used this week (walk-forward, from earlier counted weeks), per position; absent = identity. */
  fpMap?: Partial<Record<FantasyPosition, FpMap>>;
  fpMapped: boolean;
  /** This week's raw FantasyPros number against the actual, for later weeks' maps. */
  fpStats: Partial<Record<FantasyPosition, FpStats>>;
  metrics: Record<SourceName, SourceMetrics>;
  /** Ours on the rows FantasyPros covers (the like-for-like comparison for Y4). */
  oursOnFp: SourceMetrics;
  byPosition: Record<SourceName, Partial<Record<FantasyPosition, SourceMetrics>>>;
  splits: Record<SourceSplit, Record<SourceName, SourceMetrics>>;
  byStatus: Record<string, Record<SourceName, SourceMetrics>>;
  byYahooAge: Partial<Record<YahooAgeBucket, Record<SourceName, SourceMetrics>>>;
  /** Mean points left on the bench per imported roster: hindsight-best lineup minus the lineup each source picks. */
  regret: Record<SourceName, number>;
  hindsightMean: number;
  teamWeeks: number;
  /** The running tally over the season's counted weeks so far (set by the grader when it has the earlier grades). */
  summary?: SourceSummary;
}

interface Row {
  id: string;
  position: FantasyPosition;
  status: string;
  team: number;
  slot: string;
  mine: boolean;
  starter: boolean;
  played: boolean;
  actual: number;
  ageHours?: number;
  pred: Partial<Record<SourceName, number>>;
}

export interface GradeSourcesInput {
  ruleset: Ruleset;
  /** Every plan run of the week (any order); runs without a source log are ignored. */
  plans: readonly Plan[];
  facts: readonly PlayerWeekFact[];
  /** Kickoff per NFL team this week, for entries that carry none (`teamGames` keys are `season|week|team`). */
  kickoffs?: ReadonlyMap<string, Date>;
  /** Earlier weeks' grades of the season (counted ones feed the FantasyPros map). */
  priorGrades?: readonly SourceGrade[];
  myTeam?: number;
  /** Rosters the league has; the week counts only when all are present. */
  expectedTeams?: number;
  /** Seeded evidence (never counted): the flag is stored on the grade. */
  provenance?: string;
  /** Score players whose import came after their kickoff too (an after-the-fact scrape that keeps the pre-game number). */
  waiveImportTiming?: boolean;
  /** When given, only players whose NFL team's game is final are scored (a week graded before its last game). */
  finalTeams?: ReadonlySet<string>;
}

const emptyMetrics = (): SourceMetrics => ({ n: 0, mae: 0, bias: 0, rmse: 0 });

function metricsOf(rows: readonly Row[], source: SourceName): SourceMetrics {
  const list = rows.filter((r) => r.pred[source] !== undefined);
  const n = list.length;
  if (!n) return emptyMetrics();
  let ae = 0, se = 0, bias = 0;
  for (const r of list) {
    const e = r.actual - r.pred[source]!;
    ae += Math.abs(e); se += e * e; bias += e;
  }
  const out: SourceMetrics = { n, mae: ae / n, bias: bias / n, rmse: Math.sqrt(se / n) };
  let wsum = 0, rsum = 0;
  for (const pos of POSITIONS) {
    const played = list.filter((r) => r.played && r.position === pos);
    if (played.length < 5) continue;
    rsum += played.length * spearman(played.map((r) => r.pred[source]!), played.map((r) => r.actual));
    wsum += played.length;
  }
  if (wsum) out.spearman = rsum / wsum;
  return out;
}

function allSources(rows: readonly Row[]): Record<SourceName, SourceMetrics> {
  return Object.fromEntries(SOURCE_NAMES.map((s) => [s, metricsOf(rows, s)])) as Record<SourceName, SourceMetrics>;
}

function median(xs: number[]): number | undefined {
  if (!xs.length) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

function ageBucket(h: number | undefined): YahooAgeBucket {
  if (h === undefined) return "unknown";
  if (h < 24) return "<24h";
  if (h < 48) return "24-48h";
  return ">=48h";
}

/** Minimum player-weeks behind a fitted FantasyPros map (per position, else pooled). */
export const FP_MAP_MIN_N = 20;

/**
 * The walk-forward linear map actual ≈ a + b · r2p_pts, fitted on the earlier counted weeks' sufficient
 * statistics: per position with enough rows, else the pooled fit, else identity (no map).
 */
export function fitFpMap(priorGrades: readonly SourceGrade[], week: number): Partial<Record<FantasyPosition, FpMap>> | undefined {
  const earlier = priorGrades.filter((g) => g.counted && g.week < week);
  if (!earlier.length) return undefined;
  const total: Record<string, FpStats> = {};
  const pooled: FpStats = { n: 0, sx: 0, sy: 0, sxx: 0, sxy: 0 };
  for (const g of earlier) {
    for (const [pos, st] of Object.entries(g.fpStats)) {
      const t = (total[pos] ??= { n: 0, sx: 0, sy: 0, sxx: 0, sxy: 0 });
      for (const k of ["n", "sx", "sy", "sxx", "sxy"] as const) {
        t[k] += st[k];
        pooled[k] += st[k];
      }
    }
  }
  const solve = (s: FpStats): FpMap | undefined => {
    if (s.n < FP_MAP_MIN_N) return undefined;
    const vx = s.sxx - (s.sx * s.sx) / s.n;
    if (vx <= 1e-9) return undefined;
    const b = (s.sxy - (s.sx * s.sy) / s.n) / vx;
    return { a: s.sy / s.n - b * (s.sx / s.n), b, n: s.n };
  };
  const pooledMap = solve(pooled);
  const out: Partial<Record<FantasyPosition, FpMap>> = {};
  for (const pos of POSITIONS) {
    const m = solve(total[pos] ?? { n: 0, sx: 0, sy: 0, sxx: 0, sxy: 0 }) ?? pooledMap;
    if (m) out[pos] = m;
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * Grade the week's sources. Per player the latest run before his kickoff whose roster import also precedes it
 * (so nothing scored was written with the game under way; `waiveImportTiming` for seeded after-the-fact scrapes);
 * a player without a kickoff, on a bye, or without a run before kickoff is left out. Scored = the paired set
 * (ours and Yahoo both present).
 */
export function gradeSources(input: GradeSourcesInput): SourceGrade {
  const plans = input.plans.filter((p) => p.sourceLog).sort((a, b) => (a.generatedAt < b.generatedAt ? -1 : a.generatedAt > b.generatedAt ? 1 : 0));
  const first = input.plans[0];
  if (!first) throw new Error("gradeSources needs at least one plan");
  const season = first.period.season;
  const week = first.period.week ?? 0;
  const periodKey = first.periodKey;
  const expectedTeams = input.expectedTeams ?? 12;

  const actualOf = new Map<string, { points: number; played: boolean }>();
  for (const f of input.facts) {
    if (f.week !== week || f.season !== season) continue;
    actualOf.set(f.id, { points: f.played ? scoreStatLine(input.ruleset, f.position, f.stats).total : 0, played: f.played });
  }

  // Per player: the latest run before his kickoff (import also before it, unless seeded evidence).
  type Chosen = { entry: SourceLogEntry; plan: Plan; kickoff: Date };
  const chosen = new Map<string, Chosen>();
  let eligible = 0, noRun = 0;
  const seen = new Set<string>();
  const unfinishedIds = new Set<string>();
  // A run whose roster import was read for another week (Tuesday's plan opens the new week before Yahoo's page has rolled
  // over) carries last week's Yahoo numbers: it never speaks for this week. Before Dec 6 2026 such a run still supplied the
  // players dropped before the next run, and that one row put "import from another week" on weeks 8, 11 and 12 whose
  // every other row had a same-week import (docs/reviews/model-review-2026-12.md).
  let otherWeekRuns = 0;
  for (let i = plans.length - 1; i >= 0; i--) {
    const plan = plans[i]!;
    const log = plan.sourceLog!;
    if (!input.waiveImportTiming && log.import && log.import.periodKey !== plan.periodKey) {
      otherWeekRuns++;
      for (const e of log.entries) {
        if (e.onBye || seen.has(e.playerId) || chosen.has(e.playerId)) continue;
        if (input.finalTeams && (!e.nflTeam || !input.finalTeams.has(e.nflTeam))) continue;
        if (!(e.kickoff || (e.nflTeam && input.kickoffs?.get(e.nflTeam)))) continue;
        seen.add(e.playerId);
        eligible++;
      }
      continue;
    }
    const runAt = new Date(log.generatedAt).getTime();
    const importAt = log.import ? new Date(log.import.fetchedAt).getTime() : undefined;
    for (const e of log.entries) {
      if (chosen.has(e.playerId) || e.onBye) continue;
      if (input.finalTeams && (!e.nflTeam || !input.finalTeams.has(e.nflTeam))) {
        unfinishedIds.add(e.playerId);
        continue;
      }
      const kick = e.kickoff ? new Date(e.kickoff) : e.nflTeam ? input.kickoffs?.get(e.nflTeam) : undefined;
      if (!kick) continue;
      if (!seen.has(e.playerId)) {
        seen.add(e.playerId);
        eligible++;
      }
      const runOk = runAt < kick.getTime();
      const importOk = input.waiveImportTiming ? true : importAt !== undefined && importAt < kick.getTime();
      if (runOk && importOk) chosen.set(e.playerId, { entry: e, plan, kickoff: kick });
    }
  }
  noRun = eligible - chosen.size;
  // My team: given, else the imported roster the plan's lineup was set on.
  let myTeam = input.myTeam;
  if (myTeam === undefined) {
    const lineupIds = new Set(first.lineup.map((a) => a.playerId));
    const hits = new Map<number, number>();
    for (const c of chosen.values()) if (lineupIds.has(c.entry.playerId)) hits.set(c.entry.team, (hits.get(c.entry.team) ?? 0) + 1);
    for (const [t, n] of hits) if (n > (hits.get(myTeam ?? -1) ?? 0)) myTeam = t;
  }

  const fpMap = fitFpMap(input.priorGrades ?? [], week);
  const teams = new Set<number>();
  const rows: Row[] = [];
  const ages: number[] = [];
  let withYahoo = 0, withFp = 0, missingFacts = 0;
  const fpStats: SourceGrade["fpStats"] = {};
  let sameWeek = true;
  for (const { entry: e, plan, kickoff } of chosen.values()) {
    teams.add(e.team);
    const log = plan.sourceLog!;
    if (log.import && log.import.periodKey !== plan.periodKey) sameWeek = false;
    const ageHours = log.import ? (kickoff.getTime() - new Date(log.import.fetchedAt).getTime()) / 3_600_000 : undefined;
    if (e.yahoo !== undefined) withYahoo++;
    if (e.fantasypros !== undefined) withFp++;
    if (e.yahoo === undefined) continue;
    if (ageHours !== undefined) ages.push(ageHours);
    const act = actualOf.get(e.playerId);
    if (!act) missingFacts++;
    const actual = act?.points ?? 0;
    const pred: Row["pred"] = { ours: e.ours, yahoo: e.yahoo, blend: (e.ours + e.yahoo) / 2, blend21: (2 * e.ours + e.yahoo) / 3 };
    if (e.fantasypros !== undefined) {
      const m = fpMap?.[e.position];
      pred.fantasypros = m ? m.a + m.b * e.fantasypros : e.fantasypros;
      const st = (fpStats[e.position] ??= { n: 0, sx: 0, sy: 0, sxx: 0, sxy: 0 });
      st.n++; st.sx += e.fantasypros; st.sy += actual; st.sxx += e.fantasypros * e.fantasypros; st.sxy += e.fantasypros * actual;
    }
    rows.push({
      id: e.playerId, position: e.position, status: e.status, team: e.team, slot: e.slot, mine: myTeam !== undefined && e.team === myTeam,
      starter: myTeam !== undefined && e.team === myTeam && e.slot !== "BN" && e.slot !== INJURED_RESERVE, played: act?.played ?? false, actual, ageHours, pred,
    });
  }
  if (!chosen.size) sameWeek = false;

  const byPosition = Object.fromEntries(SOURCE_NAMES.map((s) => [s, Object.fromEntries(POSITIONS.filter((p) => rows.some((r) => r.position === p)).map((p) => [p, metricsOf(rows.filter((r) => r.position === p), s)]))])) as SourceGrade["byPosition"];
  const byStatus: SourceGrade["byStatus"] = {};
  for (const st of [...new Set(rows.map((r) => r.status || "healthy"))].sort()) byStatus[st] = allSources(rows.filter((r) => (r.status || "healthy") === st));
  const byYahooAge: SourceGrade["byYahooAge"] = {};
  for (const b of YAHOO_AGE_BUCKETS) {
    const list = rows.filter((r) => ageBucket(r.ageHours) === b);
    if (list.length) byYahooAge[b] = allSources(list);
  }

  // Decision metric: each imported roster's best lineup under each source against the hindsight-best lineup. The
  // roster is the latest run's; a player no run preceded (or on a bye) is worth his actual points to every source,
  // so only the players the sources could speak to decide the comparison.
  const regretSum = Object.fromEntries(SOURCE_NAMES.map((s) => [s, 0])) as Record<SourceName, number>;
  let hindsightSum = 0, teamWeeks = 0;
  const latestLog = plans[plans.length - 1]?.sourceLog;
  const rowOf = new Map(rows.map((r) => [r.id, r]));
  for (const team of [...teams].sort((a, b) => a - b)) {
    const entries = (latestLog?.entries ?? []).filter((e) => e.team === team && !unfinishedIds.has(e.playerId));
    if (!entries.length) continue;
    const previous = entries.map((e) => ({ slot: e.slot, playerId: e.playerId }));
    const actualPts = (e: SourceLogEntry) => rowOf.get(e.playerId)?.actual ?? actualOf.get(e.playerId)?.points ?? 0;
    const valued = (value: (e: SourceLogEntry) => number): ValuedPlayer[] => entries.map((e) => ({ id: e.playerId, positions: [e.position], status: e.status || undefined, value: value(e) }));
    const best = optimizeLineup(input.ruleset, valued(actualPts), { previous });
    if (!Number.isFinite(best.total)) continue;
    hindsightSum += best.total;
    teamWeeks++;
    for (const s of SOURCE_NAMES) {
      const pick = optimizeLineup(input.ruleset, valued((e) => (rowOf.has(e.playerId) ? (rowOf.get(e.playerId)!.pred[s] ?? 0) : actualPts(e))), { previous });
      const got = pick.starters.reduce((t, a) => t + actualPts(entries.find((e) => e.playerId === a.playerId)!), 0);
      regretSum[s] += best.total - got;
    }
  }
  const regret = Object.fromEntries(SOURCE_NAMES.map((s) => [s, teamWeeks ? regretSum[s] / teamWeeks : 0])) as Record<SourceName, number>;

  const medianAge = median(ages);
  const yahooCoverage = chosen.size ? withYahoo / chosen.size : 0;
  const reasons: string[] = [];
  if (input.provenance) reasons.push(`seeded (${input.provenance})`);
  if (!chosen.size) reasons.push("no run before kickoff");
  if (teams.size < expectedTeams) reasons.push(`${teams.size} of ${expectedTeams} rosters`);
  if (yahooCoverage < 0.9) reasons.push(`Yahoo coverage ${(100 * yahooCoverage).toFixed(0)}% < 90%`);
  if (!sameWeek) reasons.push("import from another week");
  if (medianAge === undefined || medianAge > 48) reasons.push(medianAge === undefined ? "Yahoo age unknown" : `median Yahoo age ${medianAge.toFixed(0)} h > 48 h`);

  return {
    periodKey, season, week, ...(input.provenance ? { provenance: input.provenance } : {}),
    runs: plans.length, teams: teams.size, eligible, scored: rows.length, yahooCoverage, fpCoverage: chosen.size ? withFp / chosen.size : 0,
    noRunBeforeKickoff: noRun, unfinished: unfinishedIds.size, missingFacts, ...(medianAge !== undefined ? { medianYahooAgeHours: medianAge } : {}), sameWeekImport: sameWeek,
    ...(otherWeekRuns ? { otherWeekRuns } : {}),
    counted: reasons.length === 0, countReasons: reasons,
    ...(fpMap ? { fpMap } : {}), fpMapped: !!fpMap, fpStats,
    metrics: allSources(rows), oursOnFp: metricsOf(rows.filter((r) => r.pred.fantasypros !== undefined), "ours"), byPosition,
    splits: { myStarters: allSources(rows.filter((r) => r.starter)), myRoster: allSources(rows.filter((r) => r.mine)), allRosters: allSources(rows) },
    byStatus, byYahooAge, regret, hindsightMean: teamWeeks ? hindsightSum / teamWeeks : 0, teamWeeks,
  };
}

export interface PairedEstimate {
  mean: number;
  ci90: [number, number];
  weeks: number;
  weeksBetter: number;
}

export type SourceVerdict = "adopt" | "keep" | "undecided" | "kill";

/** The gate's thresholds (docs/MODEL.md → E., Y5). */
export const SOURCE_GATE = { weeks: 8, regretTie: 0.15, maeBetter: 0.1, positionWorse: 0.05, killMae: 0.5 } as const;

export interface SourceSummary {
  weeks: number;
  countedWeeks: number;
  /** Pooled over the counted weeks (player-weighted). */
  pooled: Record<SourceName, SourceMetrics>;
  byPosition: Record<SourceName, Partial<Record<FantasyPosition, { n: number; mae: number }>>>;
  /** Pooled MAE minus ours (negative = better than ours), block bootstrap over weeks. */
  maeVsOurs: Record<SourceName, PairedEstimate>;
  /** Weekly mean lineup regret minus ours (negative = less left on the bench), block bootstrap over weeks. */
  regretVsOurs: Record<SourceName, PairedEstimate>;
  regret: Record<SourceName, number>;
  /** Y2: bias on Questionable player-weeks. */
  questionable: { n: number; ours?: number; yahoo?: number };
  /** Y6: Yahoo's MAE by import age at kickoff. */
  yahooByAge: Partial<Record<YahooAgeBucket, { n: number; mae: number }>>;
  /** Y4: FantasyPros (mapped) against ours. */
  fantasypros: { n: number; maeDiff?: number; spearmanDiff?: number };
  verdict: SourceVerdict;
  verdictText: string;
}

function pooledMetrics(parts: Array<SourceMetrics | undefined>): SourceMetrics {
  let n = 0, ae = 0, bias = 0, se = 0, rs = 0, rn = 0;
  for (const m of parts) {
    if (!m || !m.n) continue;
    n += m.n; ae += m.mae * m.n; bias += m.bias * m.n; se += m.rmse * m.rmse * m.n;
    if (m.spearman !== undefined) {
      rs += m.spearman * m.n;
      rn += m.n;
    }
  }
  if (!n) return emptyMetrics();
  return { n, mae: ae / n, bias: bias / n, rmse: Math.sqrt(se / n), ...(rn ? { spearman: rs / rn } : {}) };
}

/** Deterministic PRNG (mulberry32). */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Block bootstrap over weeks of a weighted mean of per-week differences; 90% interval. */
function bootstrap(diffs: number[], weights: number[], seed: number, boots: number): PairedEstimate {
  const k = diffs.length;
  const stat = (idx: number[]) => {
    let s = 0, w = 0;
    for (const i of idx) {
      s += diffs[i]! * weights[i]!;
      w += weights[i]!;
    }
    return w ? s / w : 0;
  };
  const mean = stat(diffs.map((_, i) => i));
  if (k < 2) return { mean, ci90: [mean, mean], weeks: k, weeksBetter: diffs.filter((d) => d < 0).length };
  const rand = rng(seed);
  const out: number[] = [];
  const idx = new Array<number>(k);
  for (let b = 0; b < boots; b++) {
    for (let i = 0; i < k; i++) idx[i] = Math.floor(rand() * k);
    out.push(stat(idx));
  }
  out.sort((a, b) => a - b);
  return { mean, ci90: [out[Math.floor(0.05 * out.length)]!, out[Math.min(out.length - 1, Math.floor(0.95 * out.length))]!], weeks: k, weeksBetter: diffs.filter((d) => d < 0).length };
}

/**
 * Pool the counted weeks (`includeUncounted` for seeded evidence) and apply the gate: adopt the 50/50 blend for
 * the current week, keep ours, undecided (fewer than 8 counted weeks), or kill (Yahoo alone clearly worse).
 */
export function summarizeSourceGrades(grades: readonly SourceGrade[], opts: { includeUncounted?: boolean; seed?: number; boots?: number } = {}): SourceSummary {
  const used = grades.filter((g) => (opts.includeUncounted || g.counted) && g.scored > 0).sort((a, b) => a.week - b.week);
  const weeks = used.length;
  const pooled = Object.fromEntries(SOURCE_NAMES.map((s) => [s, pooledMetrics(used.map((g) => g.metrics[s]))])) as SourceSummary["pooled"];
  const byPosition = Object.fromEntries(SOURCE_NAMES.map((s) => {
    const per: Partial<Record<FantasyPosition, { n: number; mae: number }>> = {};
    for (const pos of POSITIONS) {
      const m = pooledMetrics(used.map((g) => g.byPosition[s]?.[pos]));
      if (m.n) per[pos] = { n: m.n, mae: m.mae };
    }
    return [s, per];
  })) as SourceSummary["byPosition"];
  const seed = opts.seed ?? seedFromString(`sources|${used.map((g) => g.periodKey).join(",")}`);
  const boots = opts.boots ?? 2000;
  const maeVsOurs = {} as SourceSummary["maeVsOurs"];
  const regretVsOurs = {} as SourceSummary["regretVsOurs"];
  SOURCE_NAMES.forEach((s, si) => {
    const withBoth = used.filter((g) => g.metrics[s].n > 0);
    maeVsOurs[s] = bootstrap(withBoth.map((g) => g.metrics[s].mae - g.metrics.ours.mae), withBoth.map((g) => g.metrics[s].n), seed + si, boots);
    const withRegret = used.filter((g) => g.teamWeeks > 0);
    regretVsOurs[s] = bootstrap(withRegret.map((g) => g.regret[s] - g.regret.ours), withRegret.map((g) => g.teamWeeks), seed + 100 + si, boots);
  });
  const regret = Object.fromEntries(SOURCE_NAMES.map((s) => {
    const tw = used.reduce((t, g) => t + g.teamWeeks, 0);
    return [s, tw ? used.reduce((t, g) => t + g.regret[s] * g.teamWeeks, 0) / tw : 0];
  })) as SourceSummary["regret"];
  const q = { ours: pooledMetrics(used.map((g) => g.byStatus.Q?.ours)), yahoo: pooledMetrics(used.map((g) => g.byStatus.Q?.yahoo)) };
  const questionable: SourceSummary["questionable"] = { n: q.ours.n, ...(q.ours.n ? { ours: q.ours.bias, yahoo: q.yahoo.bias } : {}) };
  const yahooByAge: SourceSummary["yahooByAge"] = {};
  for (const b of YAHOO_AGE_BUCKETS) {
    const m = pooledMetrics(used.map((g) => g.byYahooAge[b]?.yahoo));
    if (m.n) yahooByAge[b] = { n: m.n, mae: m.mae };
  }
  const fpWeeks = used.filter((g) => g.metrics.fantasypros.n > 0);
  const fp = pooledMetrics(fpWeeks.map((g) => g.metrics.fantasypros));
  const oursOnFp = pooledMetrics(fpWeeks.map((g) => g.oursOnFp));
  const fantasypros: SourceSummary["fantasypros"] = { n: fp.n, ...(fp.n ? { maeDiff: fp.mae - oursOnFp.mae, ...(fp.spearman !== undefined && oursOnFp.spearman !== undefined ? { spearmanDiff: fp.spearman - oursOnFp.spearman } : {}) } : {}) };

  const countedWeeks = grades.filter((g) => g.counted).length;
  let verdict: SourceVerdict = "undecided";
  let text: string;
  const evalWeeks = opts.includeUncounted ? weeks : countedWeeks;
  const y = maeVsOurs.yahoo, b = maeVsOurs.blend, r = regretVsOurs.blend;
  const worsePos = POSITIONS.filter((p) => byPosition.blend[p] && byPosition.ours[p] && byPosition.blend[p]!.mae - byPosition.ours[p]!.mae > SOURCE_GATE.positionWorse);
  if (evalWeeks < SOURCE_GATE.weeks) {
    text = `undecided: ${evalWeeks} of ${SOURCE_GATE.weeks} counted weeks`;
  } else if (y.mean >= SOURCE_GATE.killMae && y.ci90[0] > 0) {
    verdict = "kill";
    text = `kill: Yahoo alone ${fmt(y.mean)} MAE vs ours [${fmt(y.ci90[0])}, ${fmt(y.ci90[1])}]`;
  } else if (r.mean < 0 && r.ci90[1] < 0) {
    verdict = "adopt";
    text = `adopt the 50/50 blend: regret ${fmt(r.mean)} vs ours [${fmt(r.ci90[0])}, ${fmt(r.ci90[1])}]`;
  } else if (Math.abs(r.mean) <= SOURCE_GATE.regretTie && b.mean <= -SOURCE_GATE.maeBetter && b.ci90[1] < 0 && worsePos.length === 0) {
    verdict = "adopt";
    text = `adopt the 50/50 blend: regret tie (${fmt(r.mean)}), MAE ${fmt(b.mean)} vs ours [${fmt(b.ci90[0])}, ${fmt(b.ci90[1])}], no position worse by > ${SOURCE_GATE.positionWorse}`;
  } else {
    verdict = "keep";
    text = `keep ours: blend regret ${fmt(r.mean)} [${fmt(r.ci90[0])}, ${fmt(r.ci90[1])}], MAE ${fmt(b.mean)} [${fmt(b.ci90[0])}, ${fmt(b.ci90[1])}]${worsePos.length ? `, worse at ${worsePos.join("/")}` : ""}`;
  }
  return { weeks, countedWeeks, pooled, byPosition, maeVsOurs, regretVsOurs, regret, questionable, yahooByAge, fantasypros, verdict, verdictText: text };
}

const fmt = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(2)}`;

/** One line for the Tuesday grade. */
export function describeSources(g: SourceGrade): string {
  const m = g.metrics;
  const mae = (s: SourceName) => (m[s].n ? m[s].mae.toFixed(2) : "—");
  const tally = g.summary ? ` · tally ${g.summary.countedWeeks} counted: ${g.summary.verdictText}` : "";
  return `Sources (${g.scored} player-weeks, ${g.teams} rosters): MAE ours ${mae("ours")} · Yahoo ${mae("yahoo")} · FP ${mae("fantasypros")}${g.fpMapped ? " (mapped)" : ""} · blend ${mae("blend")}; bench left ours ${g.regret.ours.toFixed(1)} · Yahoo ${g.regret.yahoo.toFixed(1)} · blend ${g.regret.blend.toFixed(1)}; ${g.counted ? "counted" : `not counted: ${g.countReasons.join(", ")}`}${tally}`;
}

/** A markdown table of the graded weeks (the seed prints it; the write-up quotes it). */
export function sourceTable(grades: readonly SourceGrade[]): string {
  const h = ["week", "provenance", "scored", "Yahoo cov.", "MAE ours", "MAE Yahoo", "MAE FP", "MAE blend", "bias ours", "bias Yahoo", "ρ ours", "ρ Yahoo", "bench left ours", "Yahoo", "blend"];
  const lines = [`| ${h.join(" | ")} |`, `| ${h.map(() => "---").join(" | ")} |`];
  const f = (x: number | undefined, d = 2) => (x === undefined ? "—" : x.toFixed(d));
  for (const g of grades) {
    const m = g.metrics;
    lines.push(`| ${g.periodKey} | ${g.provenance ?? (g.counted ? "live, counted" : "live, not counted")} | ${g.scored} | ${(100 * g.yahooCoverage).toFixed(0)}% | ${f(m.ours.mae)} | ${f(m.yahoo.mae)} | ${m.fantasypros.n ? f(m.fantasypros.mae) : "—"} | ${f(m.blend.mae)} | ${f(m.ours.bias)} | ${f(m.yahoo.bias)} | ${f(m.ours.spearman)} | ${f(m.yahoo.spearman)} | ${f(g.regret.ours, 1)} | ${f(g.regret.yahoo, 1)} | ${f(g.regret.blend, 1)} |`);
  }
  return lines.join("\n");
}

function ranks(xs: number[]): number[] {
  const idx = xs.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
  const r = new Array<number>(xs.length).fill(0);
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1]![0] === idx[i]![0]) j++;
    const avg = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) r[idx[k]![1]] = avg;
    i = j + 1;
  }
  return r;
}

function spearman(a: number[], b: number[]): number {
  const ra = ranks(a), rb = ranks(b);
  const n = a.length;
  const ma = ra.reduce((x, y) => x + y, 0) / n, mb = rb.reduce((x, y) => x + y, 0) / n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) {
    num += (ra[i]! - ma) * (rb[i]! - mb);
    da += (ra[i]! - ma) ** 2;
    db += (rb[i]! - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : 0;
}
