import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { requireRuleset } from "@fa/rules";
import { DEFAULT_PARAMS, type Fitted, forecastPlayer } from "../src/forecast";
import { STARTABLE_RANK } from "../src/availability";
import { type LevelSample, applyLevel, ebPriorWeeks, fitSeasonLevel, levelFromSums, levelPriorN, levelSampleOk } from "../src/level";
import { fitRankCurves, seededRandom } from "../src/index";

const sample = (position: LevelSample["position"], rank: number, projected: number, actual: number, played = true): LevelSample =>
  ({ position, rank, projected, rawIfPlays: projected, actual, played });

describe("season level: samples", () => {
  it("keeps played player-weeks with a raw projection ≥ 2, in the startable tier unless tier=all", () => {
    expect(levelSampleOk({ tier: "start" }, sample("QB", 5, 15, 20))).toBe(true);
    expect(levelSampleOk({ tier: "start" }, sample("QB", 20, 15, 20))).toBe(false);
    expect(levelSampleOk({ tier: "all" }, sample("QB", 20, 15, 20))).toBe(true);
    expect(levelSampleOk({ tier: "all" }, sample("QB", 5, 15, 0, false))).toBe(false);
    expect(levelSampleOk({ tier: "all" }, { ...sample("QB", 5, 1.5, 3), rawIfPlays: 1.5 })).toBe(false);
  });
  it("n0 = priorWeeks × the startable count, or priorPlayerWeeks when given", () => {
    expect(levelPriorN({ form: "add", priorWeeks: 4, tier: "start" }, "QB")).toBe(4 * STARTABLE_RANK.QB);
    expect(levelPriorN({ form: "add", priorWeeks: 4, tier: "start" }, "RB")).toBe(4 * STARTABLE_RANK.RB);
    expect(levelPriorN({ form: "add", priorWeeks: 4, tier: "all", priorPlayerWeeks: 200 }, "RB")).toBe(200);
  });
});

describe("season level: shrinkage", () => {
  it("additive = Σ(actual − projected) / (n + n0); multiplicative = (n·R + n0) / (n + n0)", () => {
    expect(levelFromSums("add", 10, 160, 140, 10)).toBeCloseTo(20 / 20, 12);
    expect(levelFromSums("add", 10, 160, 140, 0)).toBeCloseTo(2, 12);
    expect(levelFromSums("mul", 10, 160, 140, 10)).toBeCloseTo((10 * (160 / 140) + 10) / 20, 12);
    expect(levelFromSums("mul", 10, 160, 140, 0)).toBeCloseTo(160 / 140, 12);
  });
  it("is neutral with no samples, with an infinite prior, and for k=0 before any week", () => {
    expect(levelFromSums("add", 0, 0, 0, 0)).toBe(0);
    expect(levelFromSums("mul", 0, 0, 0, 0)).toBe(1);
    expect(levelFromSums("add", 50, 100, 80, Infinity)).toBe(0);
    expect(levelFromSums("mul", 50, 100, 80, Infinity)).toBe(1);
    const empty = fitSeasonLevel({ form: "add", priorWeeks: 0, tier: "start" }, []);
    expect(empty.QB).toBe(0);
    expect(fitSeasonLevel({ form: "mul", priorWeeks: 0, tier: "start" }, []).K).toBe(1);
  });
  it("shrinks toward neutral as the prior grows and pools per position only", () => {
    const samples = [
      ...Array.from({ length: 28 }, (_, i) => sample("QB", (i % 14) + 1, 15, 17)),
      ...Array.from({ length: 28 }, (_, i) => sample("K", (i % 14) + 1, 8, 7)),
    ];
    const k0 = fitSeasonLevel({ form: "add", priorWeeks: 0, tier: "start" }, samples);
    const k2 = fitSeasonLevel({ form: "add", priorWeeks: 2, tier: "start" }, samples);
    const k8 = fitSeasonLevel({ form: "add", priorWeeks: 8, tier: "start" }, samples);
    expect(k0.QB).toBeCloseTo(2, 12);
    expect(k0.K).toBeCloseTo(-1, 12);
    expect(k2.QB).toBeCloseTo((28 * 2) / (28 + 2 * 14), 12);
    expect(k8.QB).toBeLessThan(k2.QB);
    expect(k8.QB).toBeGreaterThan(0);
    expect(k0.RB).toBe(0);
    const mul = fitSeasonLevel({ form: "mul", priorWeeks: 2, tier: "start" }, samples);
    expect(mul.QB).toBeCloseTo((28 * (17 / 15) + 28) / 56, 12);
    expect(mul.RB).toBe(1);
  });
  it("applies additively or multiplicatively and never goes below zero", () => {
    expect(applyLevel({ form: "add" }, 1.5, 10)).toBe(11.5);
    expect(applyLevel({ form: "mul" }, 1.1, 10)).toBeCloseTo(11, 12);
    expect(applyLevel({ form: "add" }, -3, 2)).toBe(0);
  });
});

describe("season level: empirical-Bayes prior", () => {
  it("recovers n0 = σ² / τ² on simulated seasons", () => {
    const rand = seededRandom(7);
    const gauss = () => {
      const u = rand() || 1e-9, v = rand();
      return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    };
    const sigma = 6, tau = 1;
    const seasons = Array.from({ length: 40 }, () => {
      const level = tau * gauss();
      return Array.from({ length: 400 }, () => level + sigma * gauss());
    });
    const eb = ebPriorWeeks("QB", seasons);
    expect(eb.sigma2).toBeGreaterThan(30);
    expect(eb.sigma2).toBeLessThan(42);
    expect(eb.tau).toBeGreaterThan(0.6);
    expect(eb.tau).toBeLessThan(1.5);
    expect(eb.n0).toBeCloseTo(eb.sigma2 / eb.tau2, 9);
    expect(eb.priorWeeks).toBeCloseTo(eb.n0 / STARTABLE_RANK.QB, 9);
  });
  it("removes the sampling variance: identical season means give an infinite prior", () => {
    const seasons = [[1, 2, 3, 4], [1, 2, 3, 4], [4, 3, 2, 1]];
    const eb = ebPriorWeeks("K", seasons);
    expect(eb.tau2).toBe(0);
    expect(eb.n0).toBe(Infinity);
    expect(ebPriorWeeks("K", [[1, 2, 3]]).n0).toBe(Infinity);
  });
});

describe("season level in forecastPlayer", () => {
  const rs = requireRuleset(JSON.parse(readFileSync(new URL("../../../leagues/hypeseason/ruleset.v1.json", import.meta.url), "utf8")));
  const curves = fitRankCurves(Array.from({ length: 2000 }, (_, i) => ({ position: "QB" as const, rank: (i % 40) + 1, points: 24 - 0.3 * (i % 40) })));
  const base: Fitted = {
    curves, params: DEFAULT_PARAMS, rankConditional: false,
    calibration: { QB: { a: 0.5, b: 0.95, sdC: 2, sdD: 0.3, n: 100 }, RB: { a: 0, b: 1, sdC: 2, sdD: 0.4, n: 0 }, WR: { a: 0, b: 1, sdC: 2, sdD: 0.4, n: 0 }, TE: { a: 0, b: 1, sdC: 2, sdD: 0.4, n: 0 }, K: { a: 0, b: 1, sdC: 2, sdD: 0.4, n: 0 }, DEF: { a: 0, b: 1, sdC: 2, sdD: 0.4, n: 0 } },
  };
  it("is applied after calibration, only when the fit has a level spec and an input level is given", () => {
    const plain = forecastPlayer(rs, base, { position: "QB", rank: 3, pPlay: 0.9 });
    const noSpec = forecastPlayer(rs, base, { position: "QB", rank: 3, pPlay: 0.9, level: 1.2 });
    expect(noSpec).toEqual(plain);
    const specNoInput = forecastPlayer(rs, { ...base, level: { form: "add", priorWeeks: 4, tier: "start" } }, { position: "QB", rank: 3, pPlay: 0.9 });
    expect(specNoInput).toEqual(plain);
    const add = forecastPlayer(rs, { ...base, level: { form: "add", priorWeeks: 4, tier: "start" } }, { position: "QB", rank: 3, pPlay: 0.9, level: 1.2 });
    expect(add.rawIfPlays).toBe(plain.rawIfPlays);
    expect(add.meanIfPlays).toBeCloseTo(plain.meanIfPlays + 1.2, 12);
    expect(add.mean).toBeCloseTo((plain.meanIfPlays + 1.2) * 0.9, 12);
    expect(add.sdIfPlays).toBe(plain.sdIfPlays);
    expect(add.parts.level).toBe(1.2);
    const mul = forecastPlayer(rs, { ...base, level: { form: "mul", priorWeeks: 4, tier: "start" } }, { position: "QB", rank: 3, pPlay: 0.9, level: 1.1 });
    expect(mul.meanIfPlays).toBeCloseTo(plain.meanIfPlays * 1.1, 12);
  });
});
