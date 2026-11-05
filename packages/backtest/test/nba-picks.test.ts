/**
 * The brainstorm study's B1 (docs/BRAINSTORM-STUDY.md): the lineup gain formula is `teamValue`'s own count, and the
 * study's two predictions behave as designed on made-up samples (P0 = the gain of the mean outcome, P1 = the mean of
 * the gains; the convex count makes P1 ≥ P0, and P1 is unbiased when train and test share a distribution).
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { NBA_TRADE_WEIGHTS, teamValue } from "@fa/planner";
import { type DraftSample, PICKS_STUDY, equivalentValue, lineupGain, picksStudy, roundSpreadValues, rosterSeason } from "../src";

describe("the lineup gain", () => {
  it("equals teamValue(roster + x) − teamValue(roster) for any roster of six or more", () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 3000 }), { minLength: 6, maxLength: 20 }), fc.integer({ min: 0, max: 3000 }), (roster, x) => {
        const v6 = [...roster].sort((a, b) => b - a)[5]!;
        const direct = teamValue([...roster, x], NBA_TRADE_WEIGHTS, (v) => v) - teamValue(roster, NBA_TRADE_WEIGHTS, (v) => v);
        expect(lineupGain(x, v6)).toBeCloseTo(direct, 9);
      }),
    );
  });
  it("puts career year y on the rosters' season min(y, 4)", () => {
    expect([1, 2, 3, 4, 5].map((y) => rosterSeason(y, 4))).toEqual([0, 1, 2, 3, 3]);
  });
});

describe("B1 on made-up drafts", () => {
  // Every slot's outcome is 0 or 2000, half each, so its mean is 1000; S1's curve is flat at 1000.
  const sample = (draft: number, overall: number, hit: boolean): DraftSample => ({ draft, round: overall <= 30 ? 1 : 2, overall, name: `${draft}-${overall}`, outcomes: [1, 2, 3, 4, 5].map(() => (hit ? 2000 : 0)) });
  const drafts = (from: number, to: number) => {
    const out: DraftSample[] = [];
    for (let d = from; d <= to; d++) for (let n = 1; n <= 60; n++) out.push(sample(d, n, (n + d) % 2 === 0));
    return out;
  };
  const train = drafts(2003, 2008);
  const test = drafts(2015, 2020).map((s) => ({ ...s, outcomes: s.outcomes.map((x, i) => (s.draft + i + 1 <= 2026 ? x : undefined)) }));
  const years = [1, 2, 3, 4, 5].map((y) => ({ y, c: 1000, b: 0, lambda: 0.1, round1: 1000, round2: 1000 }));
  const rosters = [{ teamId: "a", name: "A", sixth: [1200, 1200, 1200, 1200] }];
  const r = picksStudy({ train, test, years, rosters });

  it("P0 is the gain of the mean outcome; P1 the mean of the gains, which the convex count lifts", () => {
    // g(1000, 1200) = 300; outcomes: g(0) = 0, g(2000) = 2000 − 840 = 1160, mean 580; the truth's mean is 580 too.
    const y1 = r.round.byY[0]!;
    expect(y1.bias.P0).toBeCloseTo(300 - 580, 6);
    expect(y1.bias.P1).toBeCloseTo(0, 6);
    expect(r.round.summary.P1).toBeLessThan(r.round.summary.P0);
    expect(r.round.decision).toBe("P1");
    expect(r.slot.decision).toBe("P1");
  });
  it("is reproducible: the seeded bootstrap gives the same interval twice", () => {
    const again = picksStudy({ train, test, years, rosters });
    expect(again.round.bootstrap).toEqual(r.round.bootstrap);
    expect(r.round.bootstrap.draws).toBe(PICKS_STUDY.bootstrap);
  });
  it("keeps P0 when the spread does not matter: a roster whose sixth is 0 counts every pick in full", () => {
    const flat = picksStudy({ train, test, years, rosters: [{ teamId: "z", name: "Z", sixth: [0, 0, 0, 0] }] });
    // g(x, 0) = x: linear, so the two predictions are equal and P1 cannot beat P0.
    expect(flat.round.summary.P1).toBeCloseTo(flat.round.summary.P0, 6);
    expect(flat.round.decision).toBe("P0");
  });
});

describe("one number per round (Kyle, Nov 5 2026)", () => {
  it("equivalentValue inverts the lineup gain on both sides of the 6th", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 3000 }), fc.integer({ min: 0, max: 2000 }), (x, v6) => {
        expect(equivalentValue(lineupGain(x, v6), v6)).toBeCloseTo(x, 6);
      }),
    );
  });
  it("is the value whose gain on the median roster equals the round's mean gain, above the plain mean when outcomes spread", () => {
    const s = (overall: number, x: number): DraftSample => ({ draft: 2010, round: overall <= 30 ? 1 : 2, overall, name: String(overall), outcomes: [x, x, x, x, x] });
    const samples = [s(1, 2000), s(2, 0), s(31, 300), s(32, 100)];
    const rosters = [1000, 1200, 1400].map((v, i) => ({ teamId: String(i), name: String(i), sixth: [v, v, v, v] }));
    const [y1] = roundSpreadValues(samples, rosters, 1);
    // Median sixth 1200. Round 1: gains 2000 − 840 = 1160 and 0, mean 580 ≥ 360 → 580 + 840 = 1420 (the plain mean is 1000).
    expect(y1).toMatchObject({ y: 1, sixth: 1200 });
    expect(y1!.round1).toBeCloseTo(1420, 9);
    // Round 2: gains 90 and 30 (both bench), mean 60 < 360 → 60 / 0.3 = 200, the plain mean: no spread effect on the bench.
    expect(y1!.round2).toBeCloseTo(200, 9);
  });
});

