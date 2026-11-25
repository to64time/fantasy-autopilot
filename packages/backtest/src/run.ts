/**
 * Walk-forward backtest of Forecast v1 against the consensus-rank baseline.
 * For each test season S: fit priors, rank curves, calibration and play rates on seasons < S;
 * for each week W: forecast every ranked player using only facts from weeks < W (and earlier seasons),
 * then score accuracy and lineup regret on synthetic 12-team rosters.
 */
import { optimizeLineup, type ValuedPlayer } from "@fa/decisions";
import { injuriesByPlayer } from "@fa/ingest";
import {
  DEFAULT_PARAMS, DEFAULT_PLAY_RATES, DEFAULT_USAGE, type Fitted, type ForecastParams, type PlayRates,
  type InjuryPersistence, type HandcuffShare, fitCalibration, fitHandcuff, fitHealthyHazard, fitIrReturn, fitPersistence, fitPlayRates, fitRankCurves, forecastPlayer, playProbability, positionPriors, rankPoints, tierOf, usageProjection, type PlayerWeekFact,
} from "@fa/models";
import type { FantasyPosition } from "@fa/players";
import { scoreStatLine } from "@fa/scoring";
import { type Loaded, POSITIONS, type SeasonData } from "./load";
import { irSamples } from "./ir";
import { COMPOSITE, type LevelModelSpec, type LevelReport, cachedBase, ebPriors, ebSpecFor, levelCandidates, levelReport, levelResiduals, levelState, withSeasonLevel, withSeasonLevelByPosition } from "./level";
import { persistenceSamples } from "./persistence";
import { healthySamples } from "./availability";
import { handcuffPairs } from "./handcuff";

export interface ModelSpec {
  name: string;
  params: ForecastParams;
  /** Which parts to use. */
  useRank: boolean;
  useUsage: boolean;
  calibrate: boolean;
  /** Rank curve fit on players who played, multiplied by P(play) from the injury report. */
  rankConditional?: boolean;
  /** What the usage layer reads: actual box scores (default) or ffopportunity's expected stat lines. */
  usageSource?: "actual" | "expected";
  /** Second projection source (ESPN stat lines under league rules): "blend" averages it with the rank by
   *  `params.sourceWeight`; "only" replaces the rank where a line exists (the rank stays for players without one). */
  source?: "blend" | "only";
  /** In-season level term on top of this spec's forecast (the F study, `./level.ts`); the calibration pass ignores it. */
  level?: LevelModelSpec;
}

const W75: Record<FantasyPosition, number> = { QB: 0.75, RB: 0.75, WR: 0.75, TE: 0.75, K: 0.85, DEF: 0.85 };
export const MODELS: ModelSpec[] = [
  { name: "B0 consensus rank", params: { ...DEFAULT_PARAMS, marketElasticity: zero() }, useRank: true, useUsage: false, calibrate: false },
  { name: "B0c rank, calibrated", params: { ...DEFAULT_PARAMS, marketElasticity: zero() }, useRank: true, useUsage: false, calibrate: true },
  { name: "R1 rank|played x P(play)", params: { ...DEFAULT_PARAMS, marketElasticity: zero() }, useRank: true, useUsage: false, calibrate: true, rankConditional: true },
  { name: "M1 usage only", params: { ...DEFAULT_PARAMS, marketElasticity: zero() }, useRank: false, useUsage: true, calibrate: true },
  { name: "M2 blend 50/50", params: { ...DEFAULT_PARAMS, marketElasticity: zero() }, useRank: true, useUsage: true, calibrate: true },
  { name: "M2b blend 75/25", params: { ...DEFAULT_PARAMS, rankWeight: W75, marketElasticity: zero() }, useRank: true, useUsage: true, calibrate: true },
  { name: "M3 blend 75/25 + market", params: { ...DEFAULT_PARAMS, rankWeight: W75 }, useRank: true, useUsage: true, calibrate: true },
  { name: "M3c R1 + market (no usage)", params: DEFAULT_PARAMS, useRank: true, useUsage: false, calibrate: true, rankConditional: true },
  { name: "M4 R1 + usage 75/25 + market", params: { ...DEFAULT_PARAMS, rankWeight: W75 }, useRank: true, useUsage: true, calibrate: true, rankConditional: true },
  { name: "M1x expected usage only", params: { ...DEFAULT_PARAMS, marketElasticity: zero() }, useRank: false, useUsage: true, calibrate: true, usageSource: "expected" },
  { name: "M2x rank + expected 50/50 + market", params: DEFAULT_PARAMS, useRank: true, useUsage: true, calibrate: true, usageSource: "expected" },
  { name: "M3x rank + expected 75/25 + market", params: { ...DEFAULT_PARAMS, rankWeight: W75 }, useRank: true, useUsage: true, calibrate: true, usageSource: "expected" },
];
/** The shipped forecast's spec: promotion is judged against it (docs/MODEL.md). */
export const CURRENT_MODEL = "M3 blend 75/25 + market";

const SOURCE_HALF: Record<FantasyPosition, number> = { QB: 0.5, RB: 0.5, WR: 0.5, TE: 0.5, K: 0, DEF: 0 };
const SOURCE_ALL: Record<FantasyPosition, number> = { QB: 1, RB: 1, WR: 1, TE: 1, K: 0, DEF: 0 };
/** The ESPN second-source study (docs/MODEL.md → "ESPN weekly projections as a second source"); needs data/raw/espn. */
export const ESPN_MODELS: ModelSpec[] = [
  MODELS[0]!, MODELS[1]!, MODELS.find((m) => m.name === CURRENT_MODEL)!,
  { name: "S1 ESPN only, calibrated", params: { ...DEFAULT_PARAMS, marketElasticity: zero(), sourceWeight: SOURCE_ALL }, useRank: true, useUsage: false, calibrate: true, source: "only" },
  { name: "S2 rank + ESPN 50/50", params: { ...DEFAULT_PARAMS, marketElasticity: zero(), sourceWeight: SOURCE_HALF }, useRank: true, useUsage: false, calibrate: true, source: "blend" },
  { name: "S2m rank + ESPN 50/50 + market", params: { ...DEFAULT_PARAMS, sourceWeight: SOURCE_HALF }, useRank: true, useUsage: false, calibrate: true, source: "blend" },
  { name: "S3 M3 on the rank+ESPN mean", params: { ...DEFAULT_PARAMS, rankWeight: W75, sourceWeight: SOURCE_HALF }, useRank: true, useUsage: true, calibrate: true, source: "blend" },
];
/* --- F. in-season level study: M3 re-run from the same training seasons plus every level candidate (docs/MODEL.md → F). --- */
export const LEVEL_MODELS: ModelSpec[] = [
  MODELS.find((m) => m.name === CURRENT_MODEL)!,
  ...levelCandidates().map((c) => ({ ...MODELS.find((m) => m.name === CURRENT_MODEL)!, name: c.name, level: c.level })),
];
export const MODEL_SETS: Record<string, ModelSpec[]> = { core: MODELS, espn: ESPN_MODELS, level: LEVEL_MODELS };

function zero(): Record<FantasyPosition, number> {
  return { QB: 0, RB: 0, WR: 0, TE: 0, K: 0, DEF: 0 };
}

interface Sample {
  season: number;
  week: number;
  id: string;
  position: FantasyPosition;
  rank: number;
  actual: number;
  played: boolean;
  hasSource: boolean;
  pred: Record<string, number>;
}

export interface PositionMetrics {
  n: number;
  rmse: number;
  mae: number;
  bias: number;
  /** Mean within-week Spearman correlation between prediction and actual (players who played). */
  spearman: number;
}

export interface Report {
  seasons: number[];
  models: string[];
  accuracy: Record<string, Record<FantasyPosition, PositionMetrics>>;
  /** Average points left on the bench per team-week vs the hindsight-best legal lineup. */
  regret: Record<string, { meanRegret: number; meanPoints: number; teamWeeks: number; perWeek: Record<string, number> }>;
  /** Paired comparison of each model's weekly regret against the first model (block bootstrap over weeks). */
  /** The same paired comparison against the shipped model (`CURRENT_MODEL`), when it is among the models. */
  regretVsCurrent?: Report["regretVsBaseline"];
  /** Ranked player-weeks that had a second-source line, per position (the study's coverage), when a source model ran. */
  sourceCoverage?: Record<FantasyPosition, { ranked: number; withSource: number }>;
  regretVsBaseline: Record<string, { meanDiff: number; ci90: [number, number]; weeksBetter: number; weeks: number }>;
  fitted: Record<number, { calibration: Fitted["calibration"]; playRates: PlayRates }>;
  /** The in-season level study (only when a level model ran). */
  level?: LevelReport;
}

export function runBacktest(data: Loaded, testSeasons: number[], models = MODELS, log: (s: string) => void = () => {}): Report {
  levelState.reset();
  const samples: Sample[] = [];
  const fittedBySeason: Report["fitted"] = {};
  for (const S of testSeasons) {
    const train = [...data.seasons.values()].filter((s) => s.season < S);
    if (train.length === 0) throw new Error(`No training seasons before ${S}`);
    const test = data.seasons.get(S)!;
    const priors = positionPriors(train.flatMap((s) => s.facts));
    const priorsX = positionPriors(train.flatMap((s) => s.expected));
    const priorsFor = (m: ModelSpec, pr: typeof priors, prX: typeof priors) => (m.usageSource === "expected" ? prX : pr);
    const playRates = fitPlayRates(train.flatMap((s) => playSamples(s)));
    // Rank curves: unconditional points by rank from training seasons.
    const curves = fitRankCurves(train.flatMap((s) => rankSamples(s, data)));
    const curvesPlayed = fitRankCurves(train.flatMap((s) => rankSamples(s, data, true)));
    // Calibration: fit each model's raw forecast against actuals on the most recent training season.
    const calSeason = train[train.length - 1]!;
    const fits: Record<string, Fitted> = {};
    for (const m of models) {
      const cv = m.rankConditional ? curvesPlayed : curves;
      const uncal: Fitted = { curves: cv, calibration: identityCal(), params: m.params, rankConditional: !!m.rankConditional };
      const prevTrain = [...data.seasons.values()].filter((s) => s.season < calSeason.season);
      const priorsCal = prevTrain.length ? positionPriors(prevTrain.flatMap((s) => s.facts)) : priors;
      const priorsCalX = prevTrain.length ? positionPriors(prevTrain.flatMap((s) => s.expected)) : priorsX;
      const raws = forecastSeason(data, calSeason, prevTrain, priorsFor(m, priorsCal, priorsCalX), uncal, { ...m, level: undefined }, playRates).filter((x) => x.played);
      const calibration = m.calibrate
        ? fitCalibration(raws.map((x) => ({ position: x.position, projected: x.rawIfPlays, actual: x.actual })))
        : identityCal();
      fits[m.name] = { curves: cv, calibration, params: m.params, rankConditional: !!m.rankConditional };
    }
    fittedBySeason[S] = { calibration: fits[models[models.length - 1]!.name]!.calibration, playRates };
    log(`season ${S}: trained on ${train.map((t) => t.season).join(",")}`);
    const perModel = models.map((m) => forecastSeason(data, test, train, priorsFor(m, priors, priorsX), fits[m.name]!, m, playRates));
    const byKey = new Map<string, Sample>();
    perModel.forEach((rows, mi) => {
      for (const r of rows) {
        const k = `${r.week}|${r.id}`;
        let s = byKey.get(k);
        if (!s) {
          s = { season: S, week: r.week, id: r.id, position: r.position, rank: r.rank, actual: r.actual, played: r.played, hasSource: false, pred: {} };
          byKey.set(k, s);
        }
        s.pred[models[mi]!.name] = r.mean;
        if (r.hasSource) s.hasSource = true;
      }
    });
    samples.push(...byKey.values());
  }
  const regretsFull = Object.fromEntries(models.map((m) => [m.name, regret(data, samples, m.name)]));
  const regrets: Record<string, { meanRegret: number; meanPoints: number; teamWeeks: number; perWeek: Record<string, number> }> =
    Object.fromEntries(models.map((m) => { const { meanRegret, meanPoints, teamWeeks, perWeek } = regretsFull[m.name]!; return [m.name, { meanRegret, meanPoints, teamWeeks, perWeek }]; }));
  const paired = (baseName: string): Report["regretVsBaseline"] => {
    const base = regrets[baseName]!;
    const out: Report["regretVsBaseline"] = {};
    for (const m of models) {
      const r = regrets[m.name]!;
      const weeks = Object.keys(base.perWeek);
      const diffs = weeks.map((w) => base.perWeek[w]! - r.perWeek[w]!); // positive = model has less regret than the base
      const mean = diffs.reduce((a, b) => a + b, 0) / diffs.length;
      const rand = rng(12345);
      const boots: number[] = [];
      for (let b = 0; b < 2000; b++) {
        let t = 0;
        for (let i = 0; i < diffs.length; i++) t += diffs[Math.floor(rand() * diffs.length)]!;
        boots.push(t / diffs.length);
      }
      boots.sort((a, b) => a - b);
      out[m.name] = { meanDiff: mean, ci90: [boots[Math.floor(0.05 * boots.length)]!, boots[Math.floor(0.95 * boots.length)]!], weeksBetter: diffs.filter((d) => d > 0).length, weeks: diffs.length };
    }
    return out;
  };
  const regretVsBaseline = paired(models[0]!.name);
  const regretVsCurrent = models.some((m) => m.name === CURRENT_MODEL) ? paired(CURRENT_MODEL) : undefined;
  const sourceCoverage = models.some((m) => m.source)
    ? (Object.fromEntries(POSITIONS.map((p) => {
        const rows = samples.filter((x) => x.position === p);
        return [p, { ranked: rows.length, withSource: rows.filter((x) => x.hasSource).length }];
      })) as Report["sourceCoverage"])
    : undefined;
  /* --- F. in-season level study: selection, metrics and the gate, only when a level candidate ran. --- */
  const level = models.some((m) => m.level)
    ? levelReport({
        samples, seasons: testSeasons, base: models[0]!.name, candidates: models.filter((m) => m.level).map((m) => ({ name: m.name, level: m.level! })),
        regretOf: (name) => regretsFull[name] ?? regret(data, samples, name), rng,
        baseRows: (S) => (levelState.baseRows.get(baseRowKeys.get(S) ?? "") ?? []) as Row[],
      })
    : undefined;
  return {
    seasons: testSeasons,
    models: models.map((m) => m.name),
    accuracy: Object.fromEntries(models.map((m) => [m.name, accuracy(samples, m.name)])),
    regret: regrets,
    regretVsBaseline,
    regretVsCurrent,
    sourceCoverage,
    fitted: fittedBySeason,
    level,
  };
}

/** Test season → the cache key of its base (level-free) forecast rows, for the level report. */
const baseRowKeys = new Map<number, string>();

function identityCal(): Fitted["calibration"] {
  return Object.fromEntries(POSITIONS.map((p) => [p, { a: 0, b: 1, sdC: 2, sdD: 0.4, n: 0 }])) as Fitted["calibration"];
}

function playSamples(s: SeasonData) {
  const out: Array<{ status: "" | "Q" | "D" | "O"; tier: "start" | "deep"; played: boolean }> = [];
  for (const w of s.weeks) {
    const inj = injuriesByPlayer(s.injuries, s.season, w);
    const ranked = s.ecr.get(w);
    if (!ranked) continue;
    for (const [id, r] of ranked) {
      if (id.startsWith("DEF:")) continue;
      const f = s.byWeek.get(w)?.get(id);
      const team = f?.team ?? playerTeam(s, id);
      if (!team || !s.teamGames.has(`${s.season}|${w}|${team}`)) continue; // bye: no game to play
      const st = inj.get(id)?.status ?? "";
      out.push({ status: st, tier: tierOf(r.position, r.ecr), played: !!f?.played });
    }
  }
  return out;
}

function rankSamples(s: SeasonData, data: Loaded, playedOnly = false) {
  const out: Array<{ position: FantasyPosition; rank: number; points: number }> = [];
  for (const w of s.weeks) {
    const ranked = s.ecr.get(w);
    if (!ranked) continue;
    for (const [id, r] of ranked) {
      const f = s.byWeek.get(w)?.get(id);
      const team = f?.team ?? playerTeam(s, id);
      // A ranked player whose team is on a bye (or unknown) is not a zero: he had no game.
      if (!team || !s.teamGames.has(`${s.season}|${w}|${team}`)) continue;
      if (playedOnly && !f?.played) continue;
      const pts = f?.played ? scoreStatLine(data.ruleset, f.position, f.stats).total : 0;
      out.push({ position: r.position, rank: r.ecr, points: pts });
    }
  }
  return out;
}

function playerTeam(s: SeasonData, id: string) {
  const list = s.byPlayer.get(id);
  return list && list.length ? list[list.length - 1]!.team : undefined;
}

interface Row {
  week: number;
  id: string;
  position: FantasyPosition;
  rank: number;
  rawIfPlays: number;
  /** Calibrated mean if he plays, and P(play): the level study re-forecasts from these. */
  meanIfPlays: number;
  pPlay: number;
  mean: number;
  actual: number;
  played: boolean;
  hasSource: boolean;
}

function forecastSeason(data: Loaded, s: SeasonData, earlier: SeasonData[], priors: ReturnType<typeof positionPriors>, fit: Fitted, m: ModelSpec, playRates: PlayRates): Row[] {
  /* --- F. in-season level: the base rows (cached per season × spec × fit) walked week by week; EB priors from the
     training seasons forecast with this fold's fit. The store is filled only after each week's rows are forecast. --- */
  if (m.level) {
    const { level, name, ...rest } = m;
    const baseSpec: ModelSpec = { ...rest, name: `${name} (base)` };
    const key = (season: number) => `${season}|${JSON.stringify([rest.params, rest.useRank, rest.useUsage, rest.calibrate, rest.rankConditional, rest.usageSource, rest.source, fit, playRates])}`;
    const base = cachedBase(key(s.season), () => forecastSeason(data, s, earlier, priors, fit, baseSpec, playRates));
    baseRowKeys.set(s.season, key(s.season));
    if (level.eb) {
      const residuals = earlier.filter((t) => t.ecr.size > 0).map((t) => {
        const prev = earlier.filter((e) => e.season < t.season);
        const pr = prev.length ? positionPriors(prev.flatMap((e) => e.facts)) : priors;
        return levelResiduals(cachedBase(`${key(t.season)}|${JSON.stringify(pr)}`, () => forecastSeason(data, t, prev, pr, fit, baseSpec, playRates)), level.tier);
      });
      const eb = ebPriors(residuals);
      levelState.eb.set(`${s.season}|${name}`, eb);
      const walked = withSeasonLevelByPosition(base, ebSpecFor(level, eb));
      levelState.traces.set(`${s.season}|${name}`, walked.trace);
      return walked.rows;
    }
    const walked = withSeasonLevel(base, level);
    levelState.traces.set(`${s.season}|${name}`, walked.trace);
    return walked.rows;
  }
  const out: Row[] = [];
  const prevSeason = earlier.find((e) => e.season === s.season - 1);
  for (const w of s.weeks) {
    const ranked = s.ecr.get(w);
    if (!ranked) continue;
    const inj = injuriesByPlayer(s.injuries, s.season, w);
    // League-average implied total this week.
    const tg = [...s.teamGames.values()].filter((g) => g.gameId.startsWith(`${s.season}_${String(w).padStart(2, "0")}`));
    const implied = tg.map((g) => g.impliedTotal).filter((x): x is number => x !== undefined);
    const leagueImplied = implied.length ? implied.reduce((a, b) => a + b, 0) / implied.length : undefined;
    for (const [id, r] of ranked) {
      const f = s.byWeek.get(w)?.get(id);
      const actual = f?.played ? scoreStatLine(data.ruleset, r.position, f.stats).total : 0;
      // Past games: this season before w, then last season (most recent first).
      const source = m.usageSource === "expected" ? "expectedByPlayer" : "byPlayer";
      const past: PlayerWeekFact[] = [
        ...(s[source].get(id) ?? []).filter((x) => x.week < w).reverse(),
        ...((prevSeason?.[source].get(id) ?? []).slice().reverse()),
      ];
      const team = f?.team ?? past[0]?.team;
      const game = team ? s.teamGames.get(`${s.season}|${w}|${team}`) : undefined;
      const status = r.position === "DEF" ? "" : (inj.get(id)?.status ?? "");
      // A player on a bye has no game: he cannot score. (Ranks sometimes still list him.)
      if (team && !game) continue;
      const usage = m.useUsage ? usageProjection(r.position, past, priors[r.position], DEFAULT_USAGE) : undefined;
      const line = m.source ? s.espn.get(w)?.get(id) : undefined;
      const sourcePts = line ? scoreStatLine(data.ruleset, r.position, line).total : undefined;
      const fc = forecastPlayer(data.ruleset, fit, {
        position: r.position,
        rank: m.useRank && !(m.source === "only" && sourcePts !== undefined) ? r.ecr : undefined,
        source: sourcePts,
        usage: usage ? { stats: usage.stats, weight: usage.weight } : undefined,
        impliedTotal: game?.impliedTotal,
        leagueImpliedTotal: leagueImplied,
        pPlay: r.position === "DEF" ? 1 : playProbability(playRates, r.position, r.ecr, status),
      });
      out.push({ week: w, id, position: r.position, rank: r.ecr, rawIfPlays: fc.rawIfPlays, meanIfPlays: fc.meanIfPlays, pPlay: fc.pPlay, mean: fc.mean, actual, played: !!f?.played, hasSource: sourcePts !== undefined });
    }
  }
  return out;
}

function accuracy(samples: Sample[], model: string): Record<FantasyPosition, PositionMetrics> {
  const out = {} as Record<FantasyPosition, PositionMetrics>;
  for (const pos of POSITIONS) {
    const rows = samples.filter((s) => s.position === pos && s.pred[model] !== undefined);
    const n = rows.length;
    let se = 0, ae = 0, bias = 0;
    for (const r of rows) {
      const e = r.actual - r.pred[model]!;
      se += e * e; ae += Math.abs(e); bias += e;
    }
    // Spearman within week among players who played.
    const byWeek = new Map<string, Sample[]>();
    for (const r of rows) if (r.played) {
      const k = `${r.season}|${r.week}`;
      if (!byWeek.has(k)) byWeek.set(k, []);
      byWeek.get(k)!.push(r);
    }
    const rhos: number[] = [];
    for (const list of byWeek.values()) if (list.length >= 8) rhos.push(spearman(list.map((x) => x.pred[model]!), list.map((x) => x.actual)));
    out[pos] = { n, rmse: Math.sqrt(se / Math.max(1, n)), mae: ae / Math.max(1, n), bias: bias / Math.max(1, n), spearman: rhos.length ? rhos.reduce((a, b) => a + b, 0) / rhos.length : 0 };
  }
  return out;
}

function ranks(xs: number[]): number[] {
  const idx = xs.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
  const r = new Array(xs.length).fill(0);
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1]![0] === idx[i]![0]) j++;
    const avg = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) r[idx[k]![1]] = avg;
    i = j + 1;
  }
  return r;
}

export function spearman(a: number[], b: number[]): number {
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

/** Deterministic PRNG (mulberry32) so every model sees the same synthetic rosters. */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const POOL: Record<FantasyPosition, number> = { QB: 24, RB: 60, WR: 72, TE: 24, K: 24, DEF: 24 };
const TEAMS = 12;

/**
 * Synthetic league: each week, the top-ranked players at each position are dealt into 12 rosters
 * (seeded, identical across models). Each model sets its lineup by its own projection; regret is
 * hindsight-best legal lineup points minus the points of the lineup the model chose.
 */
function regret(data: Loaded, samples: Sample[], model: string) {
  let totalRegret = 0, totalPoints = 0, teamWeeks = 0;
  const perWeek: Record<string, number> = {};
  /** Mean (model's predicted total − actual total) of the lineup it chose, per week (the lineup-total bias). */
  const perWeekBias: Record<string, number> = {};
  const byWeek = new Map<string, Sample[]>();
  for (const s of samples) {
    const k = `${s.season}|${s.week}`;
    if (!byWeek.has(k)) byWeek.set(k, []);
    byWeek.get(k)!.push(s);
  }
  for (const [key, list] of byWeek) {
    const [season, week] = key.split("|").map(Number) as [number, number];
    const rand = rng(season * 100 + week);
    const rosters: Sample[][] = Array.from({ length: TEAMS }, () => []);
    for (const pos of POSITIONS) {
      const pool = list.filter((s) => s.position === pos).sort((a, b) => a.rank - b.rank).slice(0, POOL[pos]);
      // Shuffle and deal round-robin.
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [pool[i], pool[j]] = [pool[j]!, pool[i]!];
      }
      pool.forEach((p, i) => rosters[i % TEAMS]!.push(p));
    }
    let weekRegret = 0, weekBias = 0;
    for (const ros of rosters) {
      const byModel: ValuedPlayer[] = ros.map((s) => ({ id: s.id, positions: [s.position], value: s.pred[model] ?? 0 }));
      const byActual: ValuedPlayer[] = ros.map((s) => ({ id: s.id, positions: [s.position], value: s.actual }));
      const chosen = optimizeLineup(data.ruleset, byModel);
      const best = optimizeLineup(data.ruleset, byActual);
      const actualOf = new Map(ros.map((s) => [s.id, s.actual]));
      const chosenPts = chosen.starters.reduce((t, a) => t + (actualOf.get(a.playerId) ?? 0), 0);
      weekBias += chosen.total - chosenPts;
      totalRegret += best.total - chosenPts;
      weekRegret += best.total - chosenPts;
      totalPoints += chosenPts;
      teamWeeks++;
    }
    perWeek[key] = weekRegret / rosters.length;
    perWeekBias[key] = weekBias / rosters.length;
  }
  return { meanRegret: totalRegret / Math.max(1, teamWeeks), meanPoints: totalPoints / Math.max(1, teamWeeks), teamWeeks, perWeek, perWeekBias };
}

export { rankPoints };

/** Everything the live planner needs, fitted on history: the same code path as the backtest's best model (M3). */
export interface LiveFit extends Fitted {
  version: string;
  /** P(play k weeks ahead | this week's status), for the rest-of-season forecast (v1.1). */
  persistence: InjuryPersistence;
  fittedAt: string;
  trainSeasons: number[];
  priorSeason: number;
  playRates: PlayRates;
  priors: ReturnType<typeof positionPriors>;
  /** The RB handcuff share (study A-i, A4); absent until the roster-value gate passes. */
  handcuff?: HandcuffShare;
}

/**
 * The seasons whose facts set the usage priors of the calibration season's raw forecasts: the training seasons before
 * it; with one training season, nothing is before it, so the training seasons themselves, as `runBacktest` and
 * `currentModelRows` fall back (audit BUG-078: `fitForLive` calibrated a single-season fit on empty priors).
 */
export function calibrationPriorSeasons<T extends { season: number }>(train: readonly T[], calSeason: number): T[] {
  const before = train.filter((s) => s.season < calSeason);
  return before.length ? before : [...train];
}

/**
 * The seasons `pnpm backtest` loads: every season from the first training season (`first`, default the season before
 * the earliest test season) through the last test season. `runBacktest` trains each test season on every loaded season
 * before it, so a gap in the list was a gap in its training (audit BUG-230: `--test 2022,2024` loaded 2021, 2022 and
 * 2024, and trained 2024 without 2023).
 */
export function backtestSeasons(test: readonly number[], first?: number): number[] {
  if (!test.length || !test.every((s) => Number.isInteger(s) && s > 1900)) throw new Error(`--test must list season years, got ${JSON.stringify(test)}`);
  const from = first ?? Math.min(...test) - 1;
  if (!Number.isInteger(from) || from >= Math.min(...test)) throw new Error(`--train ${from} must be a season before the first test season (${Math.min(...test)})`);
  return Array.from({ length: Math.max(...test) - from + 1 }, (_, i) => from + i);
}

/**
 * Everything the live planner needs, fitted on history. `hazard`: also fit the healthy-player hazard
 * (`persistence.hazard`) and the handcuff share (`handcuff`), study A-i; off by default and not read by
 * the planner yet, so the shipped fixture is unchanged.
 */
export function fitForLive(data: Loaded, trainSeasons: number[], priorSeason: number, opts: { hazard?: boolean } = {}): LiveFit {
  const train = trainSeasons.map((s) => data.seasons.get(s)!).filter(Boolean);
  const spec = MODELS.find((m) => m.name.startsWith("M3 "))!;
  const curves = fitRankCurves(train.flatMap((s) => rankSamples(s, data)));
  const playRates = fitPlayRates(train.flatMap((s) => playSamples(s)));
  const persistence = fitPersistence(train.flatMap((s) => persistenceSamples(s)).filter((x) => x.tier === "start"));
  persistence.ir = fitIrReturn(train.flatMap((s) => irSamples(s, data.seasons.get(s.season - 1))).filter((x) => x.tier === "start"));
  let handcuff: HandcuffShare | undefined;
  if (opts.hazard) {
    persistence.hazard = fitHealthyHazard(train.flatMap((s) => healthySamples(s)).filter((x) => x.tier === "start"), { fitSeasons: trainSeasons });
    handcuff = fitHandcuff({ RB: train.flatMap((s) => handcuffPairs(s, data.ruleset, "RB")) });
  }
  // Calibrate on the last training season with the model's own raw forecasts (as the backtest does).
  const calSeason = train[train.length - 1]!;
  const prevTrain = train.filter((s) => s.season < calSeason.season);
  const priorsCal = positionPriors(calibrationPriorSeasons(train, calSeason.season).flatMap((s) => s.facts));
  const uncal: Fitted = { curves, calibration: identityCal(), params: spec.params, rankConditional: false };
  const raws = forecastSeason(data, calSeason, prevTrain, priorsCal, uncal, spec, playRates).filter((x) => x.played);
  const calibration = fitCalibration(raws.map((x) => ({ position: x.position, projected: x.rawIfPlays, actual: x.actual })));
  const priorData = data.seasons.get(priorSeason)!;
  return {
    version: "nfl-forecast-v1.2",
    fittedAt: new Date().toISOString().slice(0, 10),
    trainSeasons,
    priorSeason,
    curves,
    calibration,
    params: spec.params,
    rankConditional: false,
    playRates,
    persistence,
    priors: positionPriors(priorData.facts),
    ...(handcuff ? { handcuff } : {}),
  };
}

/** One ranked player-week's forecast from the shipped model, for studies that take the forecast as an input (item D). */
export interface CurrentModelRow {
  week: number;
  id: string;
  position: FantasyPosition;
  rank: number;
  mean: number;
  actual: number;
  played: boolean;
}

/**
 * The shipped model's (`CURRENT_MODEL`, M3) forecast for every ranked player-week of `season`, fitted on
 * the seasons before it exactly as `runBacktest` does (priors, play rates and rank curves on all earlier
 * seasons; calibration on the most recent one with the earlier ones as its priors). Appended for the
 * breakout study; `forecastSeason` itself is untouched.
 */
export function currentModelRows(data: Loaded, season: number): CurrentModelRow[] {
  const train = [...data.seasons.values()].filter((s) => s.season < season);
  if (train.length === 0) throw new Error(`No training seasons before ${season}`);
  const test = data.seasons.get(season);
  if (!test) throw new Error(`Season ${season} is not loaded`);
  const m = MODELS.find((x) => x.name === CURRENT_MODEL)!;
  const priors = positionPriors(train.flatMap((s) => s.facts));
  const playRates = fitPlayRates(train.flatMap((s) => playSamples(s)));
  const curves = fitRankCurves(train.flatMap((s) => rankSamples(s, data)));
  const calSeason = train[train.length - 1]!;
  const prevTrain = train.filter((s) => s.season < calSeason.season);
  const priorsCal = prevTrain.length ? positionPriors(prevTrain.flatMap((s) => s.facts)) : priors;
  const uncal: Fitted = { curves, calibration: identityCal(), params: m.params, rankConditional: false };
  const raws = forecastSeason(data, calSeason, prevTrain, priorsCal, uncal, m, playRates).filter((x) => x.played);
  const fit: Fitted = { curves, calibration: fitCalibration(raws.map((x) => ({ position: x.position, projected: x.rawIfPlays, actual: x.actual }))), params: m.params, rankConditional: false };
  return forecastSeason(data, test, train, priors, fit, m, playRates).map((r) => ({ week: r.week, id: r.id, position: r.position, rank: r.rank, mean: r.mean, actual: r.actual, played: r.played }));
}
