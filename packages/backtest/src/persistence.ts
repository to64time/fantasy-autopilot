/**
 * The injury-persistence study: how an injury-report status carries into later weeks. Samples come
 * from the injury report (final status for the week), the box scores (did he play) and the schedule
 * (did his team play). Evaluation is the Brier score of P(play k weeks ahead) on a held-out season,
 * against the assumption the forecaster used before ("healthy from next week on") and a naive one
 * ("this week's play rate forever").
 */
import { injuriesByPlayer, type GameStatus } from "@fa/ingest";
import { AHEAD_STATUSES, type AheadStatus, INJURY_GROUPS, type InjuryGroup, type InjuryPersistence, PERSISTENCE_HORIZON, type PersistenceSample, type Tier, consecutiveMissed, fitPersistence, injuryGroup, playProbabilityAhead, tierOf } from "@fa/models";
import type { FantasyPosition } from "@fa/players";
import { type Loaded, type SeasonData, targetLastWeek } from "./load";

export type MissedBucket = "0" | "1" | "2-3" | "4+";
export const MISSED_BUCKETS: readonly MissedBucket[] = ["0", "1", "2-3", "4+"];
export function missedBucket(missed: number): MissedBucket {
  if (missed <= 0) return "0";
  if (missed === 1) return "1";
  if (missed <= 3) return "2-3";
  return "4+";
}

export interface PersistenceSampleRow extends PersistenceSample {
  season: number;
  week: number;
  id: string;
  position: string;
  /** Games missed in a row before this week (this week's own game not counted); the second dimension the study tested. */
  missed: number;
  /** Rank tier on that week's consensus page: "start" = within the startable range, the tier the forecaster's healthy rate is for. */
  tier: Tier;
}

function playerTeam(s: SeasonData, id: string, week: number): string | undefined {
  const facts = s.byPlayer.get(id);
  if (!facts?.length) return undefined;
  // The team he last played for at or before this week, else his first team of the season.
  const before = facts.filter((f) => f.week <= week);
  return (before[before.length - 1] ?? facts[0])!.team;
}

/**
 * One sample per (player on the report with a Q / D / O status, week, weeks ahead 1..H) where the
 * team has a game in both weeks. The tier is the player's best consensus rank over this week and the
 * `RANK_LOOKBACK` weeks before it: an injured starter drops off the page the week he is out, and
 * "played" means "appeared in the box score", which a healthy backup often does not, so the tier is
 * what makes the rates comparable with the forecaster's healthy rate. Players ranked nowhere in that
 * window are left out. Not playing in week N+k because he was cut counts as not playing: that is what
 * a roster gets from him.
 */
export const RANK_LOOKBACK = 4;

function recentTier(s: SeasonData, id: string, week: number): Tier | undefined {
  let best: { position: FantasyPosition; ecr: number } | undefined;
  for (let w = week; w >= Math.max(1, week - RANK_LOOKBACK); w--) {
    const r = s.ecr.get(w)?.get(id);
    if (r && (!best || r.ecr < best.ecr)) best = { position: r.position as FantasyPosition, ecr: r.ecr };
  }
  return best ? tierOf(best.position, best.ecr) : undefined;
}
export function persistenceSamples(s: SeasonData): PersistenceSampleRow[] {
  const out: PersistenceSampleRow[] = [];
  // No target past the fantasy season's last week (audit BUG-036).
  const last = targetLastWeek(s);
  for (const w of s.weeks) {
    const inj = injuriesByPlayer(s.injuries, s.season, w);
    if (!s.ecr.has(w)) continue;
    for (const [id, row] of inj) {
      if (row.status === "") continue;
      if (!["QB", "RB", "WR", "TE", "K"].includes(row.position)) continue;
      const tier = recentTier(s, id, w);
      if (!tier) continue;
      const facts = s.byPlayer.get(id);
      const team = playerTeam(s, id, w) ?? row.team;
      if (!team || !s.teamGames.has(`${s.season}|${w}|${team}`)) continue;
      const playedByWeek = new Map((facts ?? []).map((f) => [f.week, f.played]));
      const teamPlayed = (week: number) => s.teamGames.has(`${s.season}|${week}|${team}`);
      const missed = consecutiveMissed(w - 1, teamPlayed, playedByWeek);
      for (let k = 1; k <= PERSISTENCE_HORIZON && w + k <= last; k++) {
        if (!teamPlayed(w + k)) continue;
        out.push({ season: s.season, week: w, id, position: row.position, tier, status: row.status as AheadStatus, missed, injury: row.injury, ahead: k, played: !!playedByWeek.get(w + k) });
      }
    }
  }
  return out;
}

export interface PersistenceReport {
  trainSeasons: number[];
  testSeasons: number[];
  /** The tier the curves are fitted and scored on. */
  tier: Tier;
  samples: { train: number; test: number };
  fitted: InjuryPersistence;
  /** Brier score (lower is better) per model, overall and by status and weeks ahead. */
  brier: Record<string, { overall: number; byStatus: Record<AheadStatus, number>; byAhead: number[]; n: number }>;
  /** Empirical P(play) on the test seasons by status, missed bucket and weeks ahead, with counts. */
  empirical: Record<AheadStatus, Record<string, { rate: number[]; n: number[] }>>;
  /** The missed-games variant that was tested: status -> missed bucket -> curve. */
  splitVariant: Record<AheadStatus, Record<string, number[]>>;
  /** The injury-type variant: fitted curves and the test seasons' empirical rates by status and group. */
  injury: { fitted: NonNullable<InjuryPersistence["byInjury"]>; counts: NonNullable<InjuryPersistence["injuryCounts"]>; empirical: Record<AheadStatus, Record<InjuryGroup, { rate: number[]; n: number[] }>>; brierByGroup: Record<InjuryGroup, { pooled: number; grouped: number; n: number }> };
  notes: string[];
}

function brierOf(samples: readonly PersistenceSampleRow[], f: (s: PersistenceSampleRow) => number) {
  const acc = { sum: 0, n: 0 };
  const byStatus = { Q: { sum: 0, n: 0 }, D: { sum: 0, n: 0 }, O: { sum: 0, n: 0 } };
  const byAhead = Array.from({ length: PERSISTENCE_HORIZON }, () => ({ sum: 0, n: 0 }));
  for (const s of samples) {
    const e = (f(s) - (s.played ? 1 : 0)) ** 2;
    acc.sum += e;
    acc.n++;
    byStatus[s.status].sum += e;
    byStatus[s.status].n++;
    byAhead[s.ahead - 1]!.sum += e;
    byAhead[s.ahead - 1]!.n++;
  }
  const mean = (x: { sum: number; n: number }) => (x.n ? x.sum / x.n : NaN);
  return { overall: mean(acc), byStatus: { Q: mean(byStatus.Q), D: mean(byStatus.D), O: mean(byStatus.O) }, byAhead: byAhead.map(mean), n: acc.n };
}

/**
 * Fit on the training seasons, score on the test seasons. Models: "healthy" (what the forecaster
 * assumed: the startable no-tag play rate every later week), "naive" (this week's tiered play rate
 * for the status, forever), "status+ahead" (the fitted curve, what ships), "status+missed+ahead"
 * (the same fit split by games already missed, the variant the study tested).
 */
export function evaluatePersistence(data: Loaded, trainSeasons: number[], testSeasons: number[], playRates: { "": number; Q: number; D: number; O: number }, tier: Tier = "start"): PersistenceReport {
  const train = trainSeasons.flatMap((s) => persistenceSamples(data.seasons.get(s)!)).filter((s) => s.tier === tier);
  const test = testSeasons.flatMap((s) => persistenceSamples(data.seasons.get(s)!)).filter((s) => s.tier === tier);
  const fitted = fitPersistence(train);
  const grouped = fitPersistence(train, { byInjury: true });
  const split = {} as Record<AheadStatus, Record<string, InjuryPersistence>>;
  for (const st of AHEAD_STATUSES) {
    split[st] = {};
    for (const b of MISSED_BUCKETS) split[st][b] = fitPersistence(train.filter((s) => s.status === st && missedBucket(s.missed) === b));
  }
  const models: Record<string, (s: PersistenceSampleRow) => number> = {
    healthy: () => playRates[""],
    naive: (s) => playRates[s.status],
    "status+ahead": (s) => playProbabilityAhead(fitted, s.status, s.ahead)!,
    "status+missed+ahead": (s) => playProbabilityAhead(split[s.status][missedBucket(s.missed)]!, s.status, s.ahead)!,
    "status+injury+ahead": (s) => playProbabilityAhead(grouped, s.status, s.ahead, { injury: s.injury })!,
  };
  const brier: PersistenceReport["brier"] = {};
  for (const [name, f] of Object.entries(models)) brier[name] = brierOf(test, f);
  const empirical = {} as PersistenceReport["empirical"];
  for (const st of AHEAD_STATUSES) {
    empirical[st] = {};
    for (const b of MISSED_BUCKETS) {
      const rate: number[] = [];
      const n: number[] = [];
      for (let k = 1; k <= PERSISTENCE_HORIZON; k++) {
        const rows = test.filter((s) => s.status === st && missedBucket(s.missed) === b && s.ahead === k);
        n.push(rows.length);
        rate.push(rows.length ? rows.filter((r) => r.played).length / rows.length : NaN);
      }
      empirical[st][b] = { rate, n };
    }
  }
  const notes = [
    `Samples: ${tier}-tier players (best consensus rank over the week and the ${RANK_LOOKBACK} before it) on the final report with a Q/D/O status, one per week ahead (1-${PERSISTENCE_HORIZON}) where the team plays; cut players count as not playing.`,
    "Brier = mean squared error of P(play); 0 is perfect, a constant 0.5 scores 0.25.",
  ];
  const injuryEmpirical = {} as PersistenceReport["injury"]["empirical"];
  for (const st of AHEAD_STATUSES) {
    injuryEmpirical[st] = {} as Record<InjuryGroup, { rate: number[]; n: number[] }>;
    for (const g of INJURY_GROUPS) {
      const rate: number[] = [];
      const n: number[] = [];
      for (let k = 1; k <= PERSISTENCE_HORIZON; k++) {
        const rows = test.filter((s) => s.status === st && injuryGroup(s.injury) === g && s.ahead === k);
        n.push(rows.length);
        rate.push(rows.length ? rows.filter((r) => r.played).length / rows.length : NaN);
      }
      injuryEmpirical[st][g] = { rate, n };
    }
  }
  const brierByGroup = {} as PersistenceReport["injury"]["brierByGroup"];
  for (const g of INJURY_GROUPS) {
    const rows = test.filter((s) => injuryGroup(s.injury) === g);
    brierByGroup[g] = { pooled: brierOf(rows, models["status+ahead"]!).overall, grouped: brierOf(rows, models["status+injury+ahead"]!).overall, n: rows.length };
  }
  const splitVariant = {} as PersistenceReport["splitVariant"];
  for (const st of AHEAD_STATUSES) {
    splitVariant[st] = {};
    for (const b of MISSED_BUCKETS) splitVariant[st][b] = split[st][b]!.rates[st];
  }
  return { trainSeasons, testSeasons, tier, samples: { train: train.length, test: test.length }, fitted, brier, empirical, splitVariant, injury: { fitted: grouped.byInjury!, counts: grouped.injuryCounts!, empirical: injuryEmpirical, brierByGroup }, notes };
}

export function describePersistence(r: PersistenceReport): string {
  const lines: string[] = [];
  const f = (x: number) => (Number.isFinite(x) ? x.toFixed(3) : "   -  ");
  lines.push(`Injury persistence, ${r.tier} tier: fit on ${r.trainSeasons.join(",")} (${r.samples.train} samples), scored on ${r.testSeasons.join(",")} (${r.samples.test})`);
  lines.push(`${"model".padEnd(22)} overall      Q      D      O   | by weeks ahead 1..${PERSISTENCE_HORIZON}`);
  for (const [name, b] of Object.entries(r.brier)) {
    lines.push(`${name.padEnd(22)} ${f(b.overall)}  ${f(b.byStatus.Q)} ${f(b.byStatus.D)} ${f(b.byStatus.O)}  | ${b.byAhead.map(f).join(" ")}`);
  }
  lines.push("Empirical P(play) on the test seasons (n in brackets), weeks ahead 1..8:");
  for (const st of AHEAD_STATUSES) {
    for (const b of MISSED_BUCKETS) {
      const e = r.empirical[st][b]!;
      lines.push(`  ${st} missed ${b.padEnd(4)} ${e.rate.map((x, i) => `${Number.isFinite(x) ? x.toFixed(2) : " -  "}(${e.n[i]})`).join(" ")}`);
    }
  }
  lines.push("Fitted curves, status × weeks ahead (shrunk toward the prior; n in brackets):");
  for (const st of AHEAD_STATUSES) lines.push(`  ${st}  ${r.fitted.rates[st].map((x, i) => `${x.toFixed(2)}(${r.fitted.counts[st][i]})`).join(" ")}`);
  lines.push("Split variant, status × missed × weeks ahead (tested, not shipped):");
  for (const st of AHEAD_STATUSES) for (const b of MISSED_BUCKETS) lines.push(`  ${st} missed ${b.padEnd(4)} ${r.splitVariant[st][b]!.map((x) => x.toFixed(2)).join(" ")}`);
  lines.push("Injury-type variant: Brier on the test seasons by group (pooled status curve vs grouped), n in brackets:");
  for (const g of INJURY_GROUPS) {
    const b = r.injury.brierByGroup[g];
    lines.push(`  ${g.padEnd(12)} pooled ${f(b.pooled)}  grouped ${f(b.grouped)}  (${b.n})`);
  }
  lines.push("Empirical P(play) on the test seasons by status × group (n in brackets):");
  for (const st of AHEAD_STATUSES) for (const g of INJURY_GROUPS) {
    const e = r.injury.empirical[st][g];
    lines.push(`  ${st} ${g.padEnd(12)} ${e.rate.map((x, i) => `${Number.isFinite(x) ? x.toFixed(2) : " -  "}(${e.n[i]})`).join(" ")}`);
  }
  lines.push("Fitted group curves (shrunk toward the status curve; n in brackets):");
  for (const st of AHEAD_STATUSES) for (const g of INJURY_GROUPS) lines.push(`  ${st} ${g.padEnd(12)} ${r.injury.fitted[st][g].map((x, i) => `${x.toFixed(2)}(${r.injury.counts[st][g][i]})`).join(" ")}`);
  return lines.join("\n");
}

export type { GameStatus };
