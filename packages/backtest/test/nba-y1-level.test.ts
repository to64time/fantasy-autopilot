import type { StartFeatures } from "@fa/models";
import { describe, expect, it } from "vitest";
import { type Y1PathEval, type Y1Row, type Y1Sample, Y1L_STUDY, compareY1, diagonalLevel, eraFactors, eraRows, fitY1, holdoutVerdict, predictY1, rosterableSlice, windowFrom, y1lDecision } from "../src";

function sample(id: string, origin: number, p: number, age: number, outcomes: Array<number | undefined>): Y1Sample {
  const start: Record<number, StartFeatures> = Object.fromEntries([5, 10, 20, 41, 60].map((n) => [n, { n, g: Math.max(1, Math.round(n * 0.8)), rate: p / 0.8, avail: 0.8 }]));
  return { athleteId: id, name: id, origin, features: { p0: p, p1: p, p2: p, rate: p / 0.8, age }, outcomes, start, avail: [0.8, 0.8, 0.8], rate: [p / 0.8, p / 0.8, p / 0.8], outAvail: outcomes.map((o) => (o === undefined ? undefined : 0.8)), outRate: outcomes.map((o) => (o === undefined ? undefined : o / 0.8)), era: 0.78 };
}
function population(origins: number[], last = 2026): Y1Sample[] {
  return origins.flatMap((o) => Array.from({ length: 30 }, (_, j) => sample(`p${j}`, o, 500 + 50 * j, 21 + (j % 15), Array.from({ length: 5 }, (_, k) => (o + k + 1 <= last ? (500 + 50 * j) * (1 - 0.01 * (k + 1)) : undefined)))));
}

describe("Y1-L, the era ratio", () => {
  const pop = population([2010, 2011, 2012, 2013, 2014, 2015, 2016]);
  const slice = rosterableSlice(pop);
  // Availability 0.80 through 2013, 0.70 after.
  const era = new Map(Array.from({ length: 20 }, (_, i) => 2005 + i).map((s) => [s, s <= 2013 ? 0.8 : 0.7]));

  it("divides the newest three seasons' availability by that of the outcomes the fit learned from", () => {
    const f = eraFactors(pop, 2016, slice, era);
    // At 2016 the fit's k = 1 outcome seasons are 2011-2016 (equal counts): 3 at 0.8, 3 at 0.7 → 0.75; recent 0.7.
    expect(f.get("A|1")).toBeCloseTo(0.7 / 0.75, 9);
    // k = 5: outcome seasons 2015-2016 only (origins 2010-2011), both 0.7 → no correction.
    expect(f.get("A|5")).toBeCloseTo(1, 9);
    expect(f.has("5|1")).toBe(false); // the C paths start at k = 2
    expect(f.get("20|2")).toBeGreaterThan(0);
  });

  it("reads nothing after the origin", () => {
    const blown = pop.map((s) => ({ ...s, outcomes: s.outcomes.map((o, i) => (o !== undefined && s.origin + i + 1 > 2014 ? o * 9 : o)) }));
    const eraLater = new Map([...era].map(([s, v]) => [s, s > 2014 ? 0.1 : v]));
    expect(eraFactors(blown, 2014, rosterableSlice(blown), eraLater)).toEqual(eraFactors(pop, 2014, slice, era));
  });

  it("multiplies the live curve's prediction by the factor at the pair's own origin", () => {
    const fit = fitY1(pop, 2014, slice, [1]);
    const f = new Map([["A|2", 0.9]]);
    const rows = eraRows(pop, () => fit, () => f, { firstOrigin: 2012, lastOrigin: 2012, lastOutcome: 2014 }, "A", slice);
    const r = rows.find((x) => x.k === 2)!;
    expect(r.pred).toBeCloseTo(0.9 * predictY1(fit, r.s, "A", 2, { method: "base" }), 9);
    expect(Number.isNaN(rows.find((x) => x.k === 1)!.pred)).toBe(true); // no factor given for k = 1: never a guess
  });

  it("reads the window level over k 2-5 from the per-k means", () => {
    const e = { byK: [1, 2, 3].map((k) => ({ k, nSlice: 10, meanPred: 110, meanActual: 100, level: 0.1, rmseSlice: 1, nAll: 10, rmseAll: 1 })) } as unknown as Y1PathEval;
    expect(windowFrom(e)).toBeCloseTo(0.1, 12);
    const tilted = { byK: [{ k: 2, nSlice: 1, meanPred: 100, meanActual: 100 }, { k: 3, nSlice: 1, meanPred: 200, meanActual: 100 }] } as unknown as Y1PathEval;
    expect(windowFrom(tilted)).toBeCloseTo((100 + 0.9 * 200) / (100 + 0.9 * 100) - 1, 12);
  });

  it("passes a correction that moves the level toward 0 without hurting accuracy or rank, and refuses an overshoot", () => {
    const rows = (scale: number): Y1Row[] =>
      [2018, 2019, 2020, 2021].flatMap((o) => Array.from({ length: 20 }, (_, i) => sample(`q${i}`, o, 1000 + 40 * i, 22 + (i % 14), [1, 1, 1, 1, 1])).flatMap((s, i) => [1, 2, 3, 4, 5].map((k) => ({ s, k, pred: scale * (900 + 10 * i + 5 * k) + ((o * 7 + i) % 5), actual: 900 + 10 * i + 5 * k, inSlice: true }))));
    const live = rows(1.09);
    expect(y1lDecision([compareY1(live, rows(1.01), "A", "era", 2026)]).passes).toBe(true);
    expect(y1lDecision([compareY1(live, rows(0.95), "A", "era", 2026)]).v1).toBe(false); // −5%: overshoots
    expect(y1lDecision([compareY1(live, rows(1.12), "A", "era", 2026)]).v1).toBe(false); // further from 0
  });

  it("scores the spring check on the diagonal ending in the holdout season, and keeps the correction on a majority", () => {
    const s = sample("d", 2024, 1000, 27, [1, 1, 1, 1, 1]);
    const rows: Y1Row[] = [
      { s, k: 3, pred: 110, actual: 100, inSlice: true }, // 2024 + 3 = 2027
      { s, k: 2, pred: 500, actual: 100, inSlice: true }, // 2026: off the diagonal
    ];
    expect(diagonalLevel(rows, 2027)).toEqual({ level: expect.closeTo(0.1, 9), pairs: 1 });
    const L = (base: number, cand: number) => ({ path: "A" as const, base, cand });
    expect(holdoutVerdict([L(0.09, 0.02), L(0.08, 0.01), L(0.1, 0.03), L(0.07, 0.0), L(0.05, 0.06), L(0.04, 0.07)]).keep).toBe(true);
    expect(holdoutVerdict([L(0.01, -0.06), L(0.0, -0.07), L(0.02, -0.05), L(0.09, 0.02), L(0.08, 0.01), L(0.1, 0.03)]).keep).toBe(false);
    expect(Y1L_STUDY.holdout.season).toBe(2027);
  });
});
