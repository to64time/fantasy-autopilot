import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { requireRuleset } from "@fa/rules";
import { expectedUsageFacts } from "../src/facts";
import { DEFAULT_PARAMS, type Fitted, forecastPlayer, projectedStats } from "../src/forecast";
import { scoreStatLine } from "@fa/scoring";
import { HAZARD_HORIZON, type HealthyHazard, defaultHealthyHazard, fitHealthyHazard, hazardPlayAhead, monotoneNonIncreasing } from "../src/hazard";
import { type HandcuffPair, eligiblePair, fitHandcuff, pairShare } from "../src/handcuff";
import { IR_MINIMUM_WEEKS, PERSISTENCE_HORIZON, consecutiveMissed, defaultIrReturn, defaultPersistence, fitIrReturn, fitPersistence, injuryGroup, irMissedBucket, irPlayProbabilityAhead, playProbabilityAhead, seasonBucket } from "../src/persistence";
import {
  applyCalibration,
  fitCalibration,
  fitPlayRates,
  fitRankCurves,
  lineupTotal,
  playProbability,
  positionPriors,
  rankPoints,
  seedFromString,
  seededRandom,
  summarize,
  usageProjection,
  winProbability,
  type PlayerWeekFact,
} from "../src/index";

const fact = (week: number, stats: Record<string, number>, played = true): PlayerWeekFact => ({
  season: 2026, week, id: "p", name: "P", position: "RB", team: "DET", stats, played,
});

describe("rank curve", () => {
  it("is non-increasing in rank and interpolates", () => {
    const samples: Array<{ position: "RB"; rank: number; points: number }> = [];
    const rand = seededRandom(1);
    for (let i = 0; i < 5000; i++) {
      const rank = 1 + Math.floor(rand() * 60);
      samples.push({ position: "RB", rank, points: Math.max(0, 20 - 0.3 * rank + (rand() - 0.5) * 10) });
    }
    const c = fitRankCurves(samples);
    for (let r = 1; r < 60; r++) expect(rankPoints(c.RB, r)).toBeGreaterThanOrEqual(rankPoints(c.RB, r + 1) - 1e-9);
    expect(rankPoints(c.RB, 1)).toBeGreaterThan(15);
    expect(rankPoints(c.RB, 2.5)).toBeCloseTo((rankPoints(c.RB, 2) + rankPoints(c.RB, 3)) / 2, 6);
    expect(rankPoints(c.RB, 100)).toBeLessThan(rankPoints(c.RB, 30));
  });
});

describe("forecast: a second projection source", () => {
  const rs = requireRuleset(JSON.parse(readFileSync(new URL("../../../leagues/hypeseason/ruleset.v1.json", import.meta.url), "utf8")));
  const curve = { points: [20, 18, 16, 14, 12, 10, 8], n: [9, 9, 9, 9, 9, 9, 9] };
  const cal = { a: 0, b: 1, sdC: 2, sdD: 0.4, n: 0 };
  const fit = (sourceWeight?: Fitted["params"]["sourceWeight"]): Fitted => ({
    curves: { QB: curve, RB: curve, WR: curve, TE: curve, K: curve, DEF: curve },
    calibration: { QB: cal, RB: cal, WR: cal, TE: cal, K: cal, DEF: cal },
    params: { ...DEFAULT_PARAMS, marketElasticity: { QB: 0, RB: 0, WR: 0, TE: 0, K: 0, DEF: 0 }, sourceWeight },
    rankConditional: true,
  });
  it("ignores the source when the fit has no source weight (v1 fits)", () => {
    const fc = forecastPlayer(rs, fit(), { position: "WR", rank: 1, source: 10, pPlay: 1 });
    expect(fc.rawIfPlays).toBe(20);
    expect(fc.parts.source).toBe(10);
  });
  it("averages rank and source by the weight, and falls back to whichever exists", () => {
    const half = fit({ QB: 0.5, RB: 0.5, WR: 0.5, TE: 0.5, K: 0, DEF: 0 });
    expect(forecastPlayer(rs, half, { position: "WR", rank: 1, source: 10, pPlay: 1 }).rawIfPlays).toBe(15);
    expect(forecastPlayer(rs, half, { position: "WR", rank: 1, pPlay: 1 }).rawIfPlays).toBe(20);
    expect(forecastPlayer(rs, half, { position: "WR", source: 10, pPlay: 1 }).rawIfPlays).toBe(10);
    // K/DEF carry no source weight: the rank alone, even when a number is passed.
    expect(forecastPlayer(rs, half, { position: "K", rank: 1, source: 3, pPlay: 1 }).rawIfPlays).toBe(20);
  });
  it("blends the usage layer on top of the averaged consensus", () => {
    const half = fit({ QB: 0.5, RB: 0.5, WR: 0.5, TE: 0.5, K: 0, DEF: 0 });
    const usage = { stats: { rec: 4, rec_yd: 40 }, weight: 1 }; // 4 x 0.5 + 40 / 20 = 4 points under HypeSeason rules
    const fc = forecastPlayer(rs, half, { position: "WR", rank: 1, source: 10, usage, pPlay: 1 });
    expect(fc.parts.usage).toBeCloseTo(4, 6);
    expect(fc.rawIfPlays).toBeCloseTo(0.5 * 15 + 0.5 * 4, 6);
  });
  it("scores a defense's points allowed at the bracket of the projected mean, as projectedStats documents (audit BUG-074)", () => {
    const stats = { def_sack: 2.5, def_int: 0.8, def_pts_allowed: 20.6 };
    expect(projectedStats(stats, "DEF")).toBe(stats); // passed through: no bracket expectation is taken
    const usage = forecastPlayer(rs, fit(), { position: "DEF", usage: { stats, weight: 1 }, pPlay: 1 }).parts.usage;
    expect(usage).toBeCloseTo(scoreStatLine(rs, "DEF", stats).total, 9);
  });
});

describe("usage projection", () => {
  const prior = { rush_att: 10, rush_yd: 40, rush_td: 0.3, targets: 3, rec: 2, rec_yd: 15, rec_td: 0.1, rush_2pt: 0, rec_2pt: 0, fum_lost: 0.05, ret_td: 0 };
  it("is the prior with no history and moves toward the player's rates with games", () => {
    const none = usageProjection("RB", [], prior);
    expect(none.stats.rush_yd).toBeCloseTo(40);
    expect(none.weight).toBe(0);
    const past = [fact(5, { rush_att: 20, rush_yd: 100 }), fact(4, { rush_att: 20, rush_yd: 100 }), fact(3, { rush_att: 20, rush_yd: 100 })];
    const some = usageProjection("RB", past, prior);
    expect(some.stats.rush_yd).toBeGreaterThan(60);
    expect(some.stats.rush_yd).toBeLessThan(100);
    expect(some.weight).toBeGreaterThan(0.4);
    const many = usageProjection("RB", Array.from({ length: 10 }, (_, i) => fact(10 - i, { rush_att: 20, rush_yd: 100 })), prior);
    expect(many.stats.rush_yd!).toBeGreaterThan(some.stats.rush_yd!);
  });
  it("ignores games the player missed", () => {
    const past = [fact(5, {}, false), fact(4, { rush_att: 20, rush_yd: 100 })];
    const p = usageProjection("RB", past, prior);
    expect(p.games).toBe(1);
  });
  it("position priors only count players with a role", () => {
    const facts = [fact(1, { rush_att: 1, rush_yd: 3 }), fact(2, { rush_att: 20, rush_yd: 100, targets: 4 })];
    const pr = positionPriors(facts);
    expect(pr.RB.rush_yd).toBe(100);
  });
});

describe("calibration and play rates", () => {
  it("recovers a linear relation and residual spread", () => {
    const rand = seededRandom(7);
    const samples = Array.from({ length: 4000 }, () => {
      const x = 2 + rand() * 20;
      const mean = 1 + 0.8 * x;
      const sd = 2 + 0.3 * mean;
      let z = 0;
      for (let i = 0; i < 12; i++) z += rand();
      return { position: "WR" as const, projected: x, actual: mean + sd * (z - 6) };
    });
    const c = fitCalibration(samples).WR;
    expect(c.b).toBeCloseTo(0.8, 1);
    expect(c.a).toBeCloseTo(1, 0);
    const { mean, sd } = applyCalibration(c, 10);
    expect(mean).toBeCloseTo(9, 0);
    expect(sd).toBeGreaterThan(3.5);
    expect(sd).toBeLessThan(6);
  });
  it("fits play rates by tier and status with shrinkage", () => {
    const samples = [
      ...Array.from({ length: 200 }, () => ({ status: "" as const, tier: "start" as const, played: true })),
      ...Array.from({ length: 100 }, (_, i) => ({ status: "Q" as const, tier: "start" as const, played: i < 80 })),
      ...Array.from({ length: 100 }, (_, i) => ({ status: "" as const, tier: "deep" as const, played: i < 50 })),
    ];
    const r = fitPlayRates(samples);
    expect(r.start[""]).toBeGreaterThan(0.98);
    expect(r.start.Q).toBeCloseTo(0.79, 1);
    expect(r.deep[""]).toBeLessThan(0.6);
    expect(playProbability(r, "RB", 5, "Q")).toBe(r.start.Q);
    expect(playProbability(r, "RB", 50, "")).toBe(r.deep[""]);
    expect(playProbability(r, "QB", 1, "O")).toBe(0);
  });
});

describe("simulation", () => {
  const starters = [
    { id: "a", meanIfPlays: 18, sdIfPlays: 7, pPlay: 1 },
    { id: "b", meanIfPlays: 12, sdIfPlays: 5, pPlay: 1 },
    { id: "c", meanIfPlays: 10, sdIfPlays: 5, pPlay: 0.5 },
  ];
  it("is reproducible for the same seed and matches the analytic mean", () => {
    const s1 = lineupTotal(starters, 10_000, seedFromString("hypeseason|2026-w06"));
    const s2 = lineupTotal(starters, 10_000, seedFromString("hypeseason|2026-w06"));
    expect(Array.from(s1.samples.slice(0, 5))).toEqual(Array.from(s2.samples.slice(0, 5)));
    expect(s1.total.mean).toBeCloseTo(18 + 12 + 5, 0);
    expect(s1.total.p10).toBeLessThan(s1.total.p50);
    expect(s1.total.p50).toBeLessThan(s1.total.p90);
  });
  it("win probability: equal teams ~50%, a 10-point edge ~ 80%", () => {
    const me = lineupTotal(starters, 20_000, 1).samples;
    const same = lineupTotal(starters, 20_000, 2).samples;
    expect(winProbability(me, same)).toBeCloseTo(0.5, 1);
    const weaker = lineupTotal(starters.map((p) => ({ ...p, meanIfPlays: p.meanIfPlays - 5 })), 20_000, 3).samples;
    const p = winProbability(me, weaker);
    expect(p).toBeGreaterThan(0.7);
    expect(p).toBeLessThan(0.9);
  });
  it("summarize handles small arrays", () => {
    const d = summarize([1, 2, 3, 4]);
    expect(d.mean).toBe(2.5);
    expect(d.p50).toBe(3);
  });
});

describe("injury persistence", () => {
  it("fits P(play | status, weeks ahead) with shrinkage toward the prior and extends the last value beyond the horizon", () => {
    const prior = defaultPersistence();
    const samples = [
      ...Array.from({ length: 90 }, () => ({ status: "O" as const, ahead: 1, played: false })),
      ...Array.from({ length: 10 }, () => ({ status: "O" as const, ahead: 1, played: true })),
      ...Array.from({ length: 50 }, () => ({ status: "Q" as const, ahead: 3, played: true })),
    ];
    const p = fitPersistence(samples, { shrink: 10 });
    expect(p.counts.O[0]).toBe(100);
    expect(p.rates.O[0]).toBeCloseTo((10 + 10 * prior.rates.O[0]!) / 110, 6);
    expect(p.rates.Q[2]).toBeCloseTo((50 + 10 * prior.rates.Q[2]!) / 60, 6);
    for (let i = 0; i < p.rates.D.length; i++) expect(p.rates.D[i]).toBeCloseTo(prior.rates.D[i]!, 10);
    expect(playProbabilityAhead(p, "O", 1)).toBe(p.rates.O[0]);
    expect(playProbabilityAhead(p, "Q", PERSISTENCE_HORIZON + 5)).toBe(p.rates.Q[PERSISTENCE_HORIZON - 1]);
    expect(playProbabilityAhead(p, "", 2)).toBeUndefined();
    expect(playProbabilityAhead(p, "O", IR_MINIMUM_WEEKS, { onIr: true })).toBe(0);
    expect(playProbabilityAhead(p, "", IR_MINIMUM_WEEKS + 1, { onIr: true })).toBe(p.afterIr);
  });
  it("counts games missed in a row, skipping bye weeks", () => {
    const teamPlayed = (w: number) => w !== 5;
    const played = new Map([[1, true], [2, true], [3, false], [4, false], [6, false]]);
    expect(consecutiveMissed(6, teamPlayed, played)).toBe(3);
    expect(consecutiveMissed(2, teamPlayed, played)).toBe(0);
    expect(consecutiveMissed(7, teamPlayed, played)).toBe(4);
  });
});

describe("IR return timing", () => {
  const prior = defaultIrReturn();
  const samples = [
    ...Array.from({ length: 40 }, () => ({ missed: 1, designated: false, ahead: 5, played: true })),
    ...Array.from({ length: 10 }, () => ({ missed: 0, designated: false, ahead: 5, played: false })),
    ...Array.from({ length: 30 }, () => ({ missed: 7, designated: false, ahead: 5, played: false })),
    ...Array.from({ length: 20 }, () => ({ missed: 2, designated: true, ahead: 2, played: true })),
    { missed: 2, designated: true, ahead: 2, played: false },
  ];
  const ir = fitIrReturn(samples, { shrink: 10 });
  it("buckets games already missed", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 9].map(irMissedBucket)).toEqual(["0-1", "0-1", "2-3", "2-3", "4-5", "4-5", "6+", "6+"]);
  });
  it("fits each curve with shrinkage toward the prior and keeps the counts", () => {
    expect(ir.counts["0-1"][4]).toBe(50);
    expect(ir.byMissed["0-1"][4]).toBeCloseTo((40 + 10 * prior.byMissed["0-1"][4]!) / 60, 6);
    expect(ir.byMissed["6+"][4]).toBeCloseTo((0 + 10 * prior.byMissed["6+"][4]!) / 40, 6);
    expect(ir.designatedCounts[1]).toBe(21);
    expect(ir.designated[1]).toBeCloseTo((20 + 10 * prior.designated[1]!) / 31, 6);
    // Designated samples do not enter the missed buckets; everyone enters the pooled curve.
    expect(ir.counts["2-3"][1]).toBe(0);
    expect(ir.pooledCounts[1]).toBe(21);
    expect(ir.pooledCounts[4]).toBe(80);
    expect(ir.byMissed["4-5"][0]).toBeCloseTo(prior.byMissed["4-5"][0]!, 10);
  });
  it("answers by variant: the flag wins where it applies, else the missed bucket or the pooled curve", () => {
    expect(irPlayProbabilityAhead(ir, { missed: 2, designated: true }, 2)).toBe(ir.designated[1]);
    expect(irPlayProbabilityAhead(ir, { missed: 2, designated: false }, 2)).toBe(ir.byMissed["2-3"][1]);
    expect(irPlayProbabilityAhead(ir, { missed: 7, designated: false }, 5)).toBe(ir.byMissed["6+"][4]);
    expect(irPlayProbabilityAhead(ir, { missed: 7, designated: true }, 5, "missed")).toBe(ir.byMissed["6+"][4]);
    expect(irPlayProbabilityAhead(ir, { missed: 7, designated: true }, 5, "pooled")).toBe(ir.pooled[4]);
    expect(irPlayProbabilityAhead(ir, { missed: 7, designated: false }, 5, "pooled+designated")).toBe(ir.pooled[4]);
    expect(irPlayProbabilityAhead(ir, { designated: false }, 1)).toBe(ir.byMissed["0-1"][0]);
    expect(irPlayProbabilityAhead(ir, { missed: 1, designated: false }, PERSISTENCE_HORIZON + 3)).toBe(ir.byMissed["0-1"][PERSISTENCE_HORIZON - 1]);
  });
  it("routes an IR player through the fitted block when the fit has one, else through the old minimum-stay rule", () => {
    const p = { ...fitPersistence([]), ir };
    expect(playProbabilityAhead(p, "O", 2, { onIr: true, missed: 3 })).toBe(ir.byMissed["2-3"][1]);
    expect(playProbabilityAhead(p, "O", 2, { onIr: true, missed: 3, designated: true })).toBe(ir.designated[1]);
    const old = fitPersistence([]);
    expect(playProbabilityAhead(old, "O", IR_MINIMUM_WEEKS, { onIr: true, missed: 3 })).toBe(0);
    expect(playProbabilityAhead(old, "O", IR_MINIMUM_WEEKS + 1, { onIr: true })).toBe(old.afterIr);
  });
});

describe("injury groups (studied, not shipped)", () => {
  it("groups the report's primary injury by keyword, side prefixes included, and everything else as other", () => {
    expect(["Hamstring", "right groin", "Calf", "Knee", "left knee", "Ankle", "toe", "Achilles", "Concussion", "Shoulder", "ribs", "Illness", "Not Injury Related - Personal Matter", "Kidney", undefined, ""].map(injuryGroup))
      .toEqual(["soft-tissue", "soft-tissue", "soft-tissue", "knee", "knee", "ankle-foot", "ankle-foot", "ankle-foot", "concussion", "upper-body", "upper-body", "not-injury", "not-injury", "other", "other", "other"]);
  });
  it("fits a curve per group shrunk toward the status curve, only when asked", () => {
    const samples = [
      ...Array.from({ length: 60 }, () => ({ status: "O" as const, ahead: 1, played: false, injury: "Knee" })),
      ...Array.from({ length: 40 }, () => ({ status: "O" as const, ahead: 1, played: true, injury: "Concussion" })),
    ];
    expect(fitPersistence(samples).byInjury).toBeUndefined();
    const p = fitPersistence(samples, { shrink: 10, byInjury: true });
    const status = p.rates.O[0]!;
    expect(p.injuryCounts!.O.knee[0]).toBe(60);
    expect(p.byInjury!.O.knee[0]).toBeCloseTo((0 + 10 * status) / 70, 6);
    expect(p.byInjury!.O.concussion[0]).toBeCloseTo((40 + 10 * status) / 50, 6);
    expect(p.byInjury!.O["soft-tissue"][0]).toBeCloseTo(status, 10);
    expect(p.byInjury!.Q.knee[3]).toBeCloseTo(p.rates.Q[3]!, 10);
  });
  it("routes through the group curve only when the fit carries one", () => {
    const samples = Array.from({ length: 40 }, () => ({ status: "O" as const, ahead: 2, played: true, injury: "Concussion" }));
    const grouped = fitPersistence(samples, { byInjury: true });
    expect(playProbabilityAhead(grouped, "O", 2, { injury: "concussion" })).toBe(grouped.byInjury!.O.concussion[1]);
    expect(playProbabilityAhead(grouped, "O", 2, { injury: "hamstring" })).toBe(grouped.byInjury!.O["soft-tissue"][1]);
    const plain = fitPersistence(samples);
    expect(playProbabilityAhead(plain, "O", 2, { injury: "concussion" })).toBe(plain.rates.O[1]);
  });
});

describe("IR return timing: the week-of-season factor (studied, not shipped)", () => {
  it("buckets the week of the season", () => {
    expect([1, 6, 7, 12, 13, 18].map(seasonBucket)).toEqual(["early", "early", "mid", "mid", "late", "late"]);
  });
  const samples = [
    ...Array.from({ length: 30 }, () => ({ missed: 2, designated: false, week: 3, ahead: 4, played: true })),
    ...Array.from({ length: 30 }, () => ({ missed: 2, designated: false, week: 14, ahead: 4, played: false })),
  ];
  it("fits a curve per season bucket, shrunk toward the pooled curve, only when the samples carry a week", () => {
    expect(fitIrReturn(samples.map(({ week: _w, ...s }) => s)).byWeek).toBeUndefined();
    const ir = fitIrReturn(samples, { shrink: 10 });
    expect(ir.weekCounts!.early[3]).toBe(30);
    expect(ir.weekCounts!.late[3]).toBe(30);
    expect(ir.byWeek!.early[3]).toBeCloseTo((30 + 10 * ir.pooled[3]!) / 40, 6);
    expect(ir.byWeek!.late[3]).toBeCloseTo((0 + 10 * ir.pooled[3]!) / 40, 6);
    expect(ir.byWeek!.mid[3]).toBeCloseTo(ir.pooled[3]!, 10);
  });
  it("applies the factor only under its own variant, and never above 1", () => {
    const ir = fitIrReturn(samples, { shrink: 10 });
    const base = irPlayProbabilityAhead(ir, { missed: 2, designated: false, week: 3 }, 4);
    expect(base).toBe(ir.byMissed["2-3"][3]);
    expect(irPlayProbabilityAhead(ir, { missed: 2, designated: false, week: 3 }, 4, "missed+designated+week")).toBeCloseTo(Math.min(1, base * ir.byWeek!.early[3]! / ir.pooled[3]!), 10);
    expect(irPlayProbabilityAhead(ir, { missed: 2, designated: false, week: 14 }, 4, "missed+designated+week")).toBeLessThan(base);
    expect(irPlayProbabilityAhead(ir, { missed: 2, designated: false }, 4, "missed+designated+week")).toBe(base);
  });
});

describe("expected-usage facts (studied, not shipped)", () => {
  const ep = (o: Partial<Parameters<typeof expectedUsageFacts>[0][number]>) => ({
    season: 2026, week: 4, gsisId: "p1", name: "Some Back", team: "DET", position: "RB", passAttempts: 0, targets: 5, carries: 14, receptions: 4,
    expPassYards: 0, expRecYards: 31.2, expRushYards: 58.5, expPassTd: 0, expRecTd: 0.2, expRushTd: 0.6, expReceptions: 3.9, expPassCompletions: 0, expPassInt: 0,
    fantasyPoints: 12, expFantasyPoints: 14.1, ...o,
  });
  const actual: PlayerWeekFact[] = [
    { season: 2026, week: 4, id: "p1", name: "Some Back", position: "RB", team: "DET", stats: { rush_att: 14, rush_yd: 80, rush_td: 1, targets: 5, rec: 4, rec_yd: 20, fum_lost: 1 }, played: true, offenseSnaps: 40 },
    { season: 2026, week: 4, id: "k1", name: "A Kicker", position: "K", team: "DET", stats: { pat_made: 3 }, played: true },
  ];
  it("replaces yards, touchdowns and receptions with the expected ones, keeps the volume and the unmodelled stats actual", () => {
    const out = expectedUsageFacts([ep({})], actual);
    const rb = out.find((f) => f.id === "p1")!;
    expect(rb.stats).toMatchObject({ rush_att: 14, rush_yd: 58.5, rush_td: 0.6, targets: 5, rec: 3.9, rec_yd: 31.2, rec_td: 0.2, fum_lost: 1 });
    expect(rb.played).toBe(true);
    expect(rb.offenseSnaps).toBe(40);
  });
  it("keeps K and DEF facts as they are, skips positions without an expected line, and takes one row per player-week", () => {
    const out = expectedUsageFacts([ep({}), ep({ expRushYards: 1 }), ep({ gsisId: "x", position: "OL" })], actual);
    expect(out.map((f) => f.id).sort()).toEqual(["k1", "p1"]);
    expect(out.find((f) => f.id === "p1")!.stats.rush_yd).toBe(58.5);
    expect(out.find((f) => f.id === "k1")!.stats).toEqual({ pat_made: 3 });
  });
  it("marks a week played from the volume when there is no box-score fact", () => {
    const out = expectedUsageFacts([ep({ week: 5 }), ep({ week: 6, carries: 0, targets: 0 })], actual);
    expect(out.find((f) => f.week === 5)!.played).toBe(true);
    expect(out.find((f) => f.week === 6)!.played).toBe(false);
  });
});


describe("healthy-player hazard (study A-i; in the simulation's P(play) since decision layer v1.4)", () => {
  it("writes the prior as stated: P(unavailable) 0.06 at k=1 rising to 0.22 at k=14, K 0.03 flat, DEF 1", () => {
    const h = defaultHealthyHazard();
    expect(h.horizon).toBe(HAZARD_HORIZON);
    expect(h.byPosition.RB[0]).toBeCloseTo(0.94, 10);
    expect(h.byPosition.RB[13]).toBeCloseTo(0.78, 10);
    expect(h.byPosition.WR[6]).toBeCloseTo(h.pooled[6]!, 10);
    expect(h.byPosition.K.every((x) => Math.abs(x - 0.97) < 1e-12)).toBe(true);
    expect(h.byPosition.DEF.every((x) => x === 1)).toBe(true);
    expect(h.shrink).toBe(10);
  });
  it("recovers a known curve with enough samples and shrinks a thin position toward the pooled curve", () => {
    const truth = [0.9, 0.85, 0.8, 0.75];
    const samples: { position: "RB" | "QB"; ahead: number; played: boolean }[] = [];
    for (let k = 1; k <= 4; k++) {
      const n = 1000;
      const played = Math.round(truth[k - 1]! * n);
      for (let i = 0; i < n; i++) samples.push({ position: "RB", ahead: k, played: i < played });
    }
    // Five QB samples at k=1, all played: shrunk toward the pooled curve (which is RB-driven here), not to 1.
    for (let i = 0; i < 5; i++) samples.push({ position: "QB", ahead: 1, played: true });
    const h = fitHealthyHazard(samples, { shrink: 10, horizon: 4, fitSeasons: [2024] });
    expect(h.fitSeasons).toEqual([2024]);
    expect(h.counts.RB).toEqual([1000, 1000, 1000, 1000]);
    for (let k = 0; k < 4; k++) expect(h.byPosition.RB[k]).toBeCloseTo(truth[k]!, 1);
    expect(h.counts.QB).toEqual([5, 0, 0, 0]);
    const pooled = h.pooled[0]!;
    expect(h.byPosition.QB[0]).toBeCloseTo((5 + 10 * pooled) / 15, 10);
    expect(h.byPosition.QB[0]).toBeLessThan(1);
    // A position with no samples sits on the pooled curve; K on its own prior.
    h.byPosition.TE.forEach((x, i) => expect(x).toBeCloseTo(h.pooled[i]!, 12));
    expect(h.byPosition.K.every((x) => Math.abs(x - 0.97) < 1e-12)).toBe(true);
  });
  it("forces every curve non-increasing in weeks ahead", () => {
    const samples: { position: "WR"; ahead: number; played: boolean }[] = [];
    // k=2 noisier and higher than k=1: isotonic regression pools them.
    const rates = [0.8, 0.95, 0.7, 0.9];
    for (let k = 1; k <= 4; k++) for (let i = 0; i < 200; i++) samples.push({ position: "WR", ahead: k, played: i < rates[k - 1]! * 200 });
    const h = fitHealthyHazard(samples, { horizon: 4 });
    for (const pos of ["QB", "RB", "WR", "TE", "K"] as const) {
      for (let k = 1; k < 4; k++) expect(h.byPosition[pos][k]!).toBeLessThanOrEqual(h.byPosition[pos][k - 1]! + 1e-12);
    }
    for (let k = 1; k < 4; k++) expect(h.pooled[k]!).toBeLessThanOrEqual(h.pooled[k - 1]! + 1e-12);
    expect(monotoneNonIncreasing([1, 3, 2, 2, 5], [1, 1, 1, 1, 1])).toEqual([2.6, 2.6, 2.6, 2.6, 2.6]);
    expect(monotoneNonIncreasing([5, 4, 4, 1])).toEqual([5, 4, 4, 1]);
    expect(monotoneNonIncreasing([1, 3], [3, 1])).toEqual([1.5, 1.5]);
  });
  it("hazardPlayAhead clamps to [1, horizon], uses K's own curve and gives DEF 1", () => {
    const h = defaultHealthyHazard();
    expect(hazardPlayAhead(h, "RB", 0)).toBe(h.byPosition.RB[0]);
    expect(hazardPlayAhead(h, "RB", -3)).toBe(h.byPosition.RB[0]);
    expect(hazardPlayAhead(h, "RB", 14)).toBe(h.byPosition.RB[13]);
    expect(hazardPlayAhead(h, "RB", 30)).toBe(h.byPosition.RB[13]);
    expect(hazardPlayAhead(h, "RB", 2.4)).toBe(h.byPosition.RB[1]);
    expect(hazardPlayAhead(h, "K", 14)).toBeCloseTo(0.97, 12);
    expect(hazardPlayAhead(h, "DEF", 7)).toBe(1);
  });
  it("is in the shipped fit (v1.4: fitted 2020-2025, non-increasing, DEF 1) with the handcuff share beside it; a default persistence fit has none", () => {
    const live = JSON.parse(readFileSync(new URL("../../../fixtures/models/nfl-v1.json", import.meta.url), "utf8")) as { persistence: { hazard?: HealthyHazard }; handcuff?: { RB?: { share: number } } };
    const h = live.persistence.hazard!;
    expect(h.fitSeasons).toEqual([2020, 2021, 2022, 2023, 2024, 2025]);
    for (const pos of ["QB", "RB", "WR", "TE", "K"] as const) {
      const c = h.byPosition[pos];
      expect(c).toHaveLength(h.horizon);
      expect(c[0]).toBeGreaterThan(0.85);
      expect(c[0]).toBeLessThan(0.993);
      for (let i = 1; i < c.length; i++) expect(c[i]).toBeLessThanOrEqual(c[i - 1]! + 1e-12);
    }
    expect(h.byPosition.DEF.every((x) => x === 1)).toBe(true);
    expect(live.handcuff!.RB!.share).toBeGreaterThan(0.15);
    expect(live.handcuff!.RB!.share).toBeLessThan(0.45);
    expect(fitPersistence([]).hazard).toBeUndefined();
  });
});

describe("handcuff share (study A-i, A4)", () => {
  const pair = (season: number, lead: string, backupOut: number[], leadMean = 15, backupInMean = 3, leadInWeeks = 4): HandcuffPair => ({ season, team: "T", lead, backup: `${lead}-b`, leadInWeeks, leadOutWeeks: backupOut.length, leadMean, backupInMean, backupOut });
  it("computes one pair's share as the backup's gain over his lead-in mean per lead-out week, over the lead's mean", () => {
    // Backup scores 9 and 6 when the lead sits, 3 when he plays: gains 6 and 3 over a 15-point lead = 0.3.
    expect(pairShare(pair(2024, "a", [9, 6]))).toBeCloseTo(0.3, 10);
    expect(eligiblePair(pair(2024, "a", [9, 6]))).toBe(true);
    expect(eligiblePair(pair(2024, "a", []))).toBe(false);
    expect(eligiblePair(pair(2024, "a", [9], 15, 3, 1))).toBe(false);
    expect(eligiblePair(pair(2024, "a", [9], 5))).toBe(false);
  });
  it("pools pairs as a ratio of sums, shrinks toward the prior with pseudo-pairs, and reports per-season estimates and a bootstrap interval", () => {
    const pairs = [pair(2023, "a", [9, 6]), pair(2023, "b", [15], 30, 3), pair(2024, "c", [3, 3])];
    // Sums: numerator (6 + 3) + 12 + (0 + 0) = 21; denominator 2*15 + 30 + 2*15 = 90.
    const h = fitHandcuff({ RB: pairs, QB: [] }, { resamples: 200 });
    expect(h.prior).toBe(0.2);
    expect(h.shrink).toBe(10);
    expect(h.RB.nPairs).toBe(3);
    expect(h.RB.raw).toBeCloseTo(21 / 90, 10);
    expect(h.RB.share).toBeCloseTo((3 * (21 / 90) + 10 * 0.2) / 13, 10);
    expect(h.RB.perSeason[2023]!.n).toBe(2);
    expect(h.RB.perSeason[2023]!.raw).toBeCloseTo(21 / 60, 10);
    expect(h.RB.perSeason[2024]!.raw).toBe(0);
    expect(h.RB.ci90[0]).toBeLessThanOrEqual(h.RB.share + 1e-9);
    expect(h.RB.ci90[1]).toBeGreaterThanOrEqual(h.RB.share - 1e-9);
    expect(h.RB.perPair.median).toBeCloseTo(0.3, 10);
    expect(h.QB!.nPairs).toBe(0);
    expect(h.QB!.share).toBe(0.2);
    // Deterministic: the same seed gives the same interval.
    expect(fitHandcuff({ RB: pairs }, { resamples: 200 }).RB.ci90).toEqual(h.RB.ci90);
  });
});
