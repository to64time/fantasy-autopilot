/**
 * The IR return-timing study (docs/MODEL.md → "IR return timing"): a player on injured reserve is
 * off the weekly injury report, so the persistence curves say nothing about him. Samples come from
 * the weekly roster status (reserve lists R01 / R48 / R04 / R05), the box scores (did he play) and
 * the schedule (did his team play). Evaluation: Brier score of P(play k weeks ahead) on a held-out
 * season, against the v1.1 rule (0 through the 4-game minimum, then 0.5) and the fitted variants.
 */
import { type ReserveKind, reserveKind } from "@fa/ingest";
import { IR_MINIMUM_WEEKS, IR_MISSED_BUCKETS, type IrMissedBucket, type IrReturn, type IrSample, type IrVariant, PERSISTENCE_HORIZON, SEASON_BUCKETS, type SeasonBucket, type Tier, consecutiveMissed, fitIrReturn, irMissedBucket, irPlayProbabilityAhead, seasonBucket, tierOf } from "@fa/models";
import type { FantasyPosition } from "@fa/players";
import { type Loaded, type SeasonData, targetLastWeek } from "./load";
import { RANK_LOOKBACK } from "./persistence";

export interface IrSampleRow extends IrSample {
  season: number;
  week: number;
  id: string;
  position: string;
  kind: ReserveKind;
  /** Weeks on a reserve list in a row up to and including this week (bye weeks skipped). */
  stint: number;
  tier: Tier;
}

const FANTASY = new Set(["QB", "RB", "WR", "TE", "K"]);

/** Best consensus rank over `from..to`, as a tier; undefined when ranked nowhere in the window. */
function tierOver(s: SeasonData, id: string, from: number, to: number): Tier | undefined {
  let best: { position: FantasyPosition; ecr: number } | undefined;
  for (let w = Math.max(1, from); w <= to; w++) {
    const r = s.ecr.get(w)?.get(id);
    if (r && (!best || r.ecr < best.ecr)) best = { position: r.position as FantasyPosition, ecr: r.ecr };
  }
  return best ? tierOf(best.position, best.ecr) : undefined;
}

/**
 * One sample per (fantasy-position player on a reserve list in week N, weeks ahead 1..H) where the
 * team plays in week N+k. `missed` = games missed in a row before week N (what the planner can count
 * from the box scores); `designated` = R48 (Yahoo IR-R). The tier is the best consensus rank from
 * `RANK_LOOKBACK` weeks before the stint began through week N: a player two months on IR is off every
 * page, and what matters is what he was; a stint that began in week 1 falls back to the end of the
 * previous season. Not playing because he was cut or retired counts as not playing: that is what a
 * roster gets.
 */
export function irSamples(s: SeasonData, previous?: SeasonData): IrSampleRow[] {
  const out: IrSampleRow[] = [];
  if (!s.rosters.size) return out;
  const prevLast = previous ? Math.max(...previous.weeks) : 0;
  // No target past the fantasy season's last week (audit BUG-036); `prevLast` only finds last season's ranks.
  const last = targetLastWeek(s);
  for (const w of s.weeks) {
    const rows = s.rosters.get(w);
    if (!rows) continue;
    for (const [id, row] of rows) {
      const kind = reserveKind(row);
      if (!kind || !FANTASY.has(row.position)) continue;
      const team = row.team;
      if (!s.teamGames.has(`${s.season}|${w}|${team}`)) continue;
      // Weeks on reserve in a row (a week with no roster row, a bye, does not break the stint).
      let stint = 1;
      for (let v = w - 1; v >= 1; v--) {
        const prev = s.rosters.get(v)?.get(id);
        if (!prev) continue;
        if (!reserveKind(prev)) break;
        stint++;
      }
      // A stint that began in week 1 (PUP / NFI from camp) has no rank this season: use the end of the previous one.
      const tier = tierOver(s, id, w - stint + 1 - RANK_LOOKBACK, w) ?? (previous && w - stint + 1 - RANK_LOOKBACK < 1 ? tierOver(previous, id, prevLast - RANK_LOOKBACK, prevLast) : undefined);
      if (!tier) continue;
      const playedByWeek = new Map((s.byPlayer.get(id) ?? []).map((f) => [f.week, f.played]));
      const teamPlayed = (week: number) => s.teamGames.has(`${s.season}|${week}|${team}`);
      const missed = consecutiveMissed(w - 1, teamPlayed, playedByWeek);
      for (let k = 1; k <= PERSISTENCE_HORIZON && w + k <= last; k++) {
        if (!teamPlayed(w + k)) continue;
        out.push({ season: s.season, week: w, id, position: row.position, kind, stint, tier, missed, designated: kind === "ir-return", ahead: k, played: !!playedByWeek.get(w + k) });
      }
    }
  }
  return out;
}

export interface IrReport {
  trainSeasons: number[];
  testSeasons: number[];
  tier: Tier;
  samples: { train: number; test: number; testDesignated: number };
  fitted: IrReturn;
  /** Brier score per model: overall, designated / not, and by weeks ahead. */
  brier: Record<string, { overall: number; designated: number; notDesignated: number; byAhead: number[]; n: number }>;
  /** Empirical P(play) on the test seasons by missed bucket (not designated) and by reserve kind, with counts. */
  empirical: { byMissed: Record<IrMissedBucket, { rate: number[]; n: number[] }>; designated: { rate: number[]; n: number[] }; byKind: Record<string, { rate: number[]; n: number[] }>; byWeek: Record<SeasonBucket, { rate: number[]; n: number[] }> };
  notes: string[];
}

function rates(rows: readonly IrSampleRow[], pick: (r: IrSampleRow) => boolean) {
  const rate: number[] = [];
  const n: number[] = [];
  for (let k = 1; k <= PERSISTENCE_HORIZON; k++) {
    const at = rows.filter((r) => pick(r) && r.ahead === k);
    n.push(at.length);
    rate.push(at.length ? at.filter((r) => r.played).length / at.length : NaN);
  }
  return { rate, n };
}

function brierOf(samples: readonly IrSampleRow[], f: (s: IrSampleRow) => number) {
  const acc = { sum: 0, n: 0 };
  const des = { sum: 0, n: 0 };
  const not = { sum: 0, n: 0 };
  const byAhead = Array.from({ length: PERSISTENCE_HORIZON }, () => ({ sum: 0, n: 0 }));
  for (const s of samples) {
    const e = (f(s) - (s.played ? 1 : 0)) ** 2;
    acc.sum += e;
    acc.n++;
    const d = s.designated ? des : not;
    d.sum += e;
    d.n++;
    byAhead[s.ahead - 1]!.sum += e;
    byAhead[s.ahead - 1]!.n++;
  }
  const mean = (x: { sum: number; n: number }) => (x.n ? x.sum / x.n : NaN);
  return { overall: mean(acc), designated: mean(des), notDesignated: mean(not), byAhead: byAhead.map(mean), n: acc.n };
}

/** The v1.1 rule: nothing through the IR minimum, `afterIr` beyond it. */
export const liveIrRule = (ahead: number, afterIr: number) => (ahead <= IR_MINIMUM_WEEKS ? 0 : afterIr);

/**
 * Fit on the training seasons, score on the test seasons. Models: "live" (v1.1: 0 for 4 weeks then
 * `afterIr`), "pooled" (weeks ahead only), "missed" (games already missed × weeks ahead),
 * "missed+designated" (the same, with the designated-for-return curve when the flag is set),
 * "pooled+designated" (weeks ahead only, with the flag: what ships).
 */
export function evaluateIr(data: Loaded, trainSeasons: number[], testSeasons: number[], afterIr: number, tier: Tier = "start"): IrReport {
  const samplesOf = (season: number) => irSamples(data.seasons.get(season)!, data.seasons.get(season - 1));
  const train = trainSeasons.flatMap(samplesOf).filter((s) => s.tier === tier);
  const test = testSeasons.flatMap(samplesOf).filter((s) => s.tier === tier);
  const fitted = fitIrReturn(train);
  const variant = (v: IrVariant) => (s: IrSampleRow) => irPlayProbabilityAhead(fitted, s, s.ahead, v);
  const models: Record<string, (s: IrSampleRow) => number> = {
    live: (s) => liveIrRule(s.ahead, afterIr),
    pooled: variant("pooled"),
    missed: variant("missed"),
    "missed+designated": variant("missed+designated"),
    "pooled+designated": variant("pooled+designated"),
    "missed+designated+week": variant("missed+designated+week"),
  };
  const brier: IrReport["brier"] = {};
  for (const [name, f] of Object.entries(models)) brier[name] = brierOf(test, f);
  const byMissed = {} as IrReport["empirical"]["byMissed"];
  for (const b of IR_MISSED_BUCKETS) byMissed[b] = rates(test, (r) => !r.designated && irMissedBucket(r.missed) === b);
  const byWeek = {} as IrReport["empirical"]["byWeek"];
  for (const b of SEASON_BUCKETS) byWeek[b] = rates(test, (r) => seasonBucket(r.week) === b);
  const byKind: IrReport["empirical"]["byKind"] = {};
  for (const kind of ["ir", "ir-return", "pup", "nfi"] as const) byKind[kind] = rates(test, (r) => r.kind === kind);
  const notes = [
    `Samples: ${tier}-tier players (best consensus rank from ${RANK_LOOKBACK} weeks before the stint through the week, or the end of the previous season for a stint that began in week 1) on a reserve list (R01 IR, R48 IR designated for return, R04 PUP, R05 NFI), one per week ahead (1-${PERSISTENCE_HORIZON}) where the team plays; cut or retired players count as not playing.`,
    `missed = games missed in a row before the week (box scores); the live forecast counts the same from this season's facts.`,
    "Brier = mean squared error of P(play); 0 is perfect, a constant 0.5 scores 0.25.",
  ];
  return { trainSeasons, testSeasons, tier, samples: { train: train.length, test: test.length, testDesignated: test.filter((s) => s.designated).length }, fitted, brier, empirical: { byMissed, designated: rates(test, (r) => r.designated), byKind, byWeek }, notes };
}

export function describeIr(r: IrReport): string {
  const lines: string[] = [];
  const f = (x: number) => (Number.isFinite(x) ? x.toFixed(3) : "   -  ");
  const row = (e: { rate: number[]; n: number[] }) => e.rate.map((x, i) => `${Number.isFinite(x) ? x.toFixed(2) : " -  "}(${e.n[i]})`).join(" ");
  lines.push(`IR return timing, ${r.tier} tier: fit on ${r.trainSeasons.join(",")} (${r.samples.train} samples), scored on ${r.testSeasons.join(",")} (${r.samples.test}, ${r.samples.testDesignated} designated for return)`);
  lines.push(`${"model".padEnd(20)} overall  desig  notdes | by weeks ahead 1..${PERSISTENCE_HORIZON}`);
  for (const [name, b] of Object.entries(r.brier)) lines.push(`${name.padEnd(20)} ${f(b.overall)}  ${f(b.designated)} ${f(b.notDesignated)} | ${b.byAhead.map(f).join(" ")}`);
  lines.push("Empirical P(play) on the test seasons (n in brackets), weeks ahead 1..8:");
  for (const b of IR_MISSED_BUCKETS) lines.push(`  not designated, missed ${b.padEnd(4)} ${row(r.empirical.byMissed[b])}`);
  lines.push(`  designated for return     ${row(r.empirical.designated)}`);
  for (const [k, e] of Object.entries(r.empirical.byKind)) lines.push(`  kind ${k.padEnd(10)}            ${row(e)}`);
  for (const b of SEASON_BUCKETS) lines.push(`  on reserve in ${b.padEnd(5)} season    ${row(r.empirical.byWeek[b])}`);
  lines.push("Fitted curves (shrunk toward the prior; n in brackets):");
  for (const b of IR_MISSED_BUCKETS) lines.push(`  missed ${b.padEnd(4)}  ${r.fitted.byMissed[b].map((x, i) => `${x.toFixed(2)}(${r.fitted.counts[b][i]})`).join(" ")}`);
  lines.push(`  designated   ${r.fitted.designated.map((x, i) => `${x.toFixed(2)}(${r.fitted.designatedCounts[i]})`).join(" ")}`);
  lines.push(`  pooled       ${r.fitted.pooled.map((x, i) => `${x.toFixed(2)}(${r.fitted.pooledCounts[i]})`).join(" ")}`);
  if (r.fitted.byWeek) for (const b of SEASON_BUCKETS) lines.push(`  week ${b.padEnd(5)}   ${r.fitted.byWeek[b].map((x, i) => `${x.toFixed(2)}(${r.fitted.weekCounts![b][i]})`).join(" ")}`);
  return lines.join("\n");
}
