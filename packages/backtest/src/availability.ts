/**
 * The healthy-player availability study (docs/MODEL.md → "A. Healthy-player availability ahead", A-i):
 * a player with no tag on this week's final report gets the flat startable healthy rate in every
 * later week of the rest-of-season forecast. How often is he really there k weeks out, and does a
 * curve fitted by position on earlier seasons beat that flat rate on a held-out season? Samples
 * come from the consensus page (the tier), the injury report (no tag), the schedule (the team plays
 * in W and W+k) and the box scores (did he appear in W+k). Evaluation: Brier of P(play) overall,
 * by position and by weeks ahead, against the flat live rate, a last-training-season-only curve
 * (ATMFL's design), the pooled curve, the by-position curve, a rank-band variant and ATMFL's own
 * 2025 table as a reference row.
 */
import { injuriesByPlayer } from "@fa/ingest";
import { HAZARD_HORIZON, HAZARD_POSITIONS, type HealthyHazard, type HealthyHazardSample, type Tier, fitHealthyHazard, hazardPlayAhead, tierOf } from "@fa/models";
import type { FantasyPosition } from "@fa/players";
import { type Loaded, type SeasonData, targetLastWeek } from "./load";

export type RankBand = "top12" | "rest";
export const RANK_BANDS: readonly RankBand[] = ["top12", "rest"];
export function rankBand(ecr: number): RankBand {
  return ecr <= 12 ? "top12" : "rest";
}

export interface HealthySampleRow extends HealthyHazardSample {
  season: number;
  week: number;
  id: string;
  /** Rank tier on this week's consensus page (the hazard is fitted and scored by tier). */
  tier: Tier;
  /** Consensus rank within the position on this week's page. */
  ecr: number;
  band: RankBand;
}

/** The team a player belongs to as of `week`: his last box-score row at or before it, else his first of the season. */
export function playerTeamAt(s: SeasonData, id: string, week: number): string | undefined {
  const facts = s.byPlayer.get(id);
  if (!facts?.length) return undefined;
  let last: (typeof facts)[number] | undefined;
  for (const f of facts) if (f.week <= week) last = f;
  return (last ?? facts[0])!.team;
}

/**
 * One sample per (player on this week's consensus page at QB/RB/WR/TE/K, no tag on the final
 * report, team has a game this week, weeks ahead k = 1..14 where the team plays in W+k); outcome =
 * appeared in the box score in W+k. Cut, traded, benched and rested count as not playing: that is
 * what a roster gets. The tier is the page's own rank (not the lookback the injured studies use: a
 * healthy player is on the page).
 */
export function healthySamples(s: SeasonData, horizon = HAZARD_HORIZON): HealthySampleRow[] {
  const out: HealthySampleRow[] = [];
  // No target past the fantasy season's last week (audit BUG-036: week 18 is no HypeSeason week, and starters rest in it).
  const last = targetLastWeek(s);
  for (const w of s.weeks) {
    const ranked = s.ecr.get(w);
    if (!ranked) continue;
    const inj = injuriesByPlayer(s.injuries, s.season, w);
    for (const [id, r] of ranked) {
      if (id.startsWith("DEF:") || !HAZARD_POSITIONS.includes(r.position)) continue;
      if ((inj.get(id)?.status ?? "") !== "") continue;
      const team = s.byWeek.get(w)?.get(id)?.team ?? playerTeamAt(s, id, w);
      if (!team) continue;
      const teamPlayed = (week: number) => s.teamGames.has(`${s.season}|${week}|${team}`);
      if (!teamPlayed(w)) continue;
      const playedByWeek = new Map((s.byPlayer.get(id) ?? []).map((f) => [f.week, f.played]));
      const tier = tierOf(r.position, r.ecr);
      for (let k = 1; k <= horizon && w + k <= last; k++) {
        if (!teamPlayed(w + k)) continue;
        out.push({ season: s.season, week: w, id, position: r.position, tier, ecr: r.ecr, band: rankBand(r.ecr), ahead: k, played: !!playedByWeek.get(w + k) });
      }
    }
  }
  return out;
}

export interface BrierBreakdown {
  overall: number;
  byPosition: Record<string, number>;
  byAhead: number[];
  n: number;
}

export function brierOf(samples: readonly HealthySampleRow[], f: (s: HealthySampleRow) => number, horizon = HAZARD_HORIZON): BrierBreakdown {
  const acc = { sum: 0, n: 0 };
  const byPos = new Map<string, { sum: number; n: number }>();
  const byAhead = Array.from({ length: horizon }, () => ({ sum: 0, n: 0 }));
  for (const s of samples) {
    const e = (f(s) - (s.played ? 1 : 0)) ** 2;
    acc.sum += e;
    acc.n++;
    if (!byPos.has(s.position)) byPos.set(s.position, { sum: 0, n: 0 });
    byPos.get(s.position)!.sum += e;
    byPos.get(s.position)!.n++;
    byAhead[s.ahead - 1]!.sum += e;
    byAhead[s.ahead - 1]!.n++;
  }
  const mean = (x: { sum: number; n: number }) => (x.n ? x.sum / x.n : NaN);
  const byPosition: Record<string, number> = {};
  for (const pos of HAZARD_POSITIONS) byPosition[pos] = mean(byPos.get(pos) ?? { sum: 0, n: 0 });
  return { overall: mean(acc), byPosition, byAhead: byAhead.map(mean), n: acc.n };
}

/** ATMFL's `availability_2025.json`: position -> weeks ahead (as a string) -> P(unavailable). */
export type AtmflAvailability = Record<string, Record<string, number>>;

export interface RatesTable {
  rate: number[];
  n: number[];
}

export interface AvailabilityReport {
  trainSeasons: number[];
  testSeasons: number[];
  tier: Tier;
  horizon: number;
  samples: { train: number; test: number; trainPlayers: number; testPlayers: number };
  /** The flat live rate the forecaster uses for untagged players (`playRates[tier][""]`). */
  flatRate: number;
  fitted: HealthyHazard;
  lastSeason: HealthyHazard;
  /** The rank-band variant: band -> fit (each shrunk toward the full fit). */
  bands: Record<RankBand, HealthyHazard>;
  /** Brier per model: flat, last-season, pooled, by-position, rank-band, atmfl-2025 (reference). */
  brier: Record<string, BrierBreakdown>;
  /** Empirical P(play) by position × weeks ahead, with counts, on the test and the training seasons. */
  empirical: { test: Record<string, RatesTable>; train: Record<string, RatesTable>; testPooled: RatesTable; testByBand: Record<RankBand, Record<string, RatesTable>> };
  /** The pre-registered checks, A1-A3 (docs/MODEL.md), on this holdout. */
  checks: {
    /** A1: by-position beats flat overall and at every k ≥ 2. */
    a1: { overall: boolean; everyAheadFrom2: boolean; pass: boolean; worstAhead: number | null };
    /** A2: by-position beats last-season-only overall. */
    a2: boolean;
    /** A3: by-position − pooled overall (negative = by-position better); |diff| < 0.005 = position matters little. */
    a3: { diff: number; small: boolean; bandBeatsPlain: boolean };
  };
  notes: string[];
}

function ratesOf(rows: readonly HealthySampleRow[], pick: (r: HealthySampleRow) => boolean, horizon: number): RatesTable {
  const sum = Array.from({ length: horizon }, () => 0);
  const n = Array.from({ length: horizon }, () => 0);
  for (const r of rows) {
    if (!pick(r)) continue;
    n[r.ahead - 1]!++;
    if (r.played) sum[r.ahead - 1]!++;
  }
  return { rate: sum.map((s, i) => (n[i] ? s / n[i]! : NaN)), n };
}

export interface EvaluateAvailabilityOptions {
  tier?: Tier;
  horizon?: number;
  /** ATMFL's 2025 table, printed as a reference row (P(play) = 1 − its P(unavailable); a missing cell falls back to the flat rate). */
  atmfl?: AtmflAvailability;
}

/**
 * Fit on the training seasons, score on the test seasons. Models: "flat" (the live rate for an
 * untagged player every later week), "last-season" (the curve fitted on the last training season
 * only, ATMFL's one-season design), "pooled" (QB/RB/WR/TE together, K its own), "by-position" (the
 * candidate), "rank-band" (by position × top-12 of the tier vs the rest), "atmfl-2025" (reference).
 */
export function evaluateAvailability(data: Loaded, trainSeasons: number[], testSeasons: number[], playRates: Record<Tier, { "": number }>, opts: EvaluateAvailabilityOptions = {}): AvailabilityReport {
  const tier = opts.tier ?? "start";
  const horizon = opts.horizon ?? HAZARD_HORIZON;
  const train = trainSeasons.flatMap((s) => healthySamples(data.seasons.get(s)!, horizon)).filter((s) => s.tier === tier);
  const test = testSeasons.flatMap((s) => healthySamples(data.seasons.get(s)!, horizon)).filter((s) => s.tier === tier);
  const flatRate = playRates[tier][""];
  const fitted = fitHealthyHazard(train, { horizon, fitSeasons: trainSeasons });
  const lastTrain = Math.max(...trainSeasons);
  const lastSeason = fitHealthyHazard(train.filter((s) => s.season === lastTrain), { horizon, fitSeasons: [lastTrain] });
  const bands = {} as Record<RankBand, HealthyHazard>;
  for (const b of RANK_BANDS) bands[b] = fitHealthyHazard(train.filter((s) => s.band === b), { horizon, fitSeasons: trainSeasons, prior: fitted });
  const atmfl = opts.atmfl;
  const models: Record<string, (s: HealthySampleRow) => number> = {
    flat: () => flatRate,
    "last-season": (s) => hazardPlayAhead(lastSeason, s.position, s.ahead),
    pooled: (s) => (s.position === "K" ? hazardPlayAhead(fitted, "K", s.ahead) : fitted.pooled[Math.min(s.ahead, horizon) - 1]!),
    "by-position": (s) => hazardPlayAhead(fitted, s.position, s.ahead),
    "rank-band": (s) => hazardPlayAhead(bands[s.band], s.position, s.ahead),
  };
  if (atmfl) {
    models["atmfl-2025"] = (s) => {
      const u = atmfl[s.position]?.[String(s.ahead)];
      return u === undefined ? flatRate : 1 - u;
    };
  }
  const brier: AvailabilityReport["brier"] = {};
  for (const [name, f] of Object.entries(models)) brier[name] = brierOf(test, f, horizon);
  const empirical: AvailabilityReport["empirical"] = { test: {}, train: {}, testPooled: ratesOf(test, (r) => r.position !== "K", horizon), testByBand: { top12: {}, rest: {} } };
  for (const pos of HAZARD_POSITIONS) {
    empirical.test[pos] = ratesOf(test, (r) => r.position === pos, horizon);
    empirical.train[pos] = ratesOf(train, (r) => r.position === pos, horizon);
    for (const b of RANK_BANDS) empirical.testByBand[b][pos] = ratesOf(test, (r) => r.position === pos && r.band === b, horizon);
  }
  const bp = brier["by-position"]!;
  const flat = brier.flat!;
  const aheadWins = bp.byAhead.map((x, i) => (i === 0 ? true : !(x >= flat.byAhead[i]!)));
  const worst = bp.byAhead.map((x, i) => x - flat.byAhead[i]!).slice(1);
  const a1 = { overall: bp.overall < flat.overall, everyAheadFrom2: aheadWins.every(Boolean), pass: false, worstAhead: worst.length ? Math.max(...worst) : null };
  a1.pass = a1.overall && a1.everyAheadFrom2;
  const diff = bp.overall - brier.pooled!.overall;
  const checks: AvailabilityReport["checks"] = {
    a1,
    a2: bp.overall < brier["last-season"]!.overall,
    a3: { diff, small: Math.abs(diff) < 0.005, bandBeatsPlain: brier["rank-band"]!.overall < bp.overall },
  };
  const players = (rows: readonly HealthySampleRow[]) => new Set(rows.map((r) => `${r.season}|${r.id}`)).size;
  const notes = [
    `Samples: ${tier}-tier players by the week's own consensus page (QB/RB/WR/TE/K) with no tag on the final report and a game that week, one per week ahead (1-${horizon}) where the team plays; cut, traded, benched or rested players count as not playing.`,
    "Brier = mean squared error of P(play); 0 is perfect, a constant 0.5 scores 0.25. The flat row is the live rate for an untagged player in every later week.",
    "atmfl-2025 is a reference row only: ATMFL's table is fitted in-sample on 2025 with a different construct (projection ≥ 7 and played this week); a cell it lacks (K, TE beyond 5 weeks) falls back to the flat rate.",
  ];
  return { trainSeasons, testSeasons, tier, horizon, samples: { train: train.length, test: test.length, trainPlayers: players(train), testPlayers: players(test) }, flatRate, fitted, lastSeason, bands, brier, empirical, checks, notes };
}

export function describeAvailability(r: AvailabilityReport): string {
  const lines: string[] = [];
  const f = (x: number) => (Number.isFinite(x) ? x.toFixed(4) : "   -  ");
  const g = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : " -  ");
  lines.push(`Healthy-player hazard, ${r.tier} tier: fit on ${r.trainSeasons.join(",")} (${r.samples.train} samples, ${r.samples.trainPlayers} player-seasons), scored on ${r.testSeasons.join(",")} (${r.samples.test} samples, ${r.samples.testPlayers} player-seasons); flat rate ${r.flatRate.toFixed(4)}`);
  lines.push(`${"model".padEnd(14)} overall  ${HAZARD_POSITIONS.map((p) => p.padStart(6)).join(" ")} | by weeks ahead 1..${r.horizon}`);
  for (const [name, b] of Object.entries(r.brier)) {
    lines.push(`${name.padEnd(14)} ${f(b.overall)}  ${HAZARD_POSITIONS.map((p) => f(b.byPosition[p]!)).join(" ")} | ${b.byAhead.map(f).join(" ")}`);
  }
  lines.push(`A1 by-position beats flat: overall ${r.checks.a1.overall}, every k>=2 ${r.checks.a1.everyAheadFrom2} (worst margin at k>=2 ${r.checks.a1.worstAhead?.toFixed(4)}) -> ${r.checks.a1.pass ? "PASS" : "FAIL"}`);
  lines.push(`A2 by-position beats last-season-only: ${r.checks.a2}; A3 by-position - pooled = ${r.checks.a3.diff.toFixed(4)} (small: ${r.checks.a3.small}); rank-band beats plain: ${r.checks.a3.bandBeatsPlain}`);
  lines.push("Empirical P(play) on the test seasons by position × weeks ahead (n in brackets):");
  for (const pos of HAZARD_POSITIONS) {
    const e = r.empirical.test[pos]!;
    lines.push(`  ${pos.padEnd(3)} ${e.rate.map((x, i) => `${g(x)}(${e.n[i]})`).join(" ")}`);
  }
  lines.push("Fitted curves by position (shrunk toward the pooled curve, monotone; n in brackets):");
  for (const pos of HAZARD_POSITIONS) lines.push(`  ${pos.padEnd(3)} ${r.fitted.byPosition[pos].map((x, i) => `${g(x)}(${r.fitted.counts[pos][i]})`).join(" ")}`);
  lines.push(`  pooled ${r.fitted.pooled.map(g).join(" ")}`);
  lines.push("Rank-band variant (top-12 of the tier vs the rest), fitted curves:");
  for (const b of RANK_BANDS) for (const pos of HAZARD_POSITIONS) lines.push(`  ${b.padEnd(6)} ${pos.padEnd(3)} ${r.bands[b].byPosition[pos].map(g).join(" ")}`);
  return lines.join("\n");
}
