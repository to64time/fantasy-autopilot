import { describe, expect, it } from "vitest";
import { type DraftSample, type SixthRoster, type Y1PRow, Y1P_STUDY, equivalentValue, knownAt, lineupGain, rollingDraftYears, sixthFor, y1pLevel, y1pReading, y1pRows } from "../src";

/** Drafts with 60 picks each; a pick's outcome in every career year falls with its slot, scaled by `level(draft)`. */
function drafts(from: number, to: number, level: (d: number) => number, last = 2026): DraftSample[] {
  const out: DraftSample[] = [];
  for (let d = from; d <= to; d++)
    for (let n = 1; n <= 60; n++)
      out.push({ draft: d, round: n <= 30 ? 1 : 2, overall: n, name: `${d}-${n}`, outcomes: Array.from({ length: 5 }, (_, i) => (d + i + 1 <= last ? level(d) * (100 + 1500 * Math.exp(-0.08 * (n - 1))) * (1 + 0.1 * i) : undefined)) });
  return out;
}
const rosters: SixthRoster[] = [1, 2, 3].map((i) => ({ teamId: `t${i}`, name: `t${i}`, sixth: [900 + 10 * i, 850, 800, 760, 740] }));

describe("Y1-P, the picks' level", () => {
  it("hides every outcome after the origin", () => {
    const k = knownAt(drafts(2010, 2012, () => 1), 2013);
    expect(k.filter((s) => s.draft === 2012)[0]!.outcomes.filter((o) => o !== undefined)).toHaveLength(1);
    expect(k.filter((s) => s.draft === 2010)[0]!.outcomes.filter((o) => o !== undefined)).toHaveLength(3);
  });

  it("values a pick from the fit known before its draft, never from its own outcomes", () => {
    const base = drafts(2003, 2025, () => 1);
    // Blowing up the test drafts' outcomes changes their realized values, never their predictions.
    const blown = base.map((s) => (s.draft >= 2015 ? { ...s, outcomes: s.outcomes.map((o) => (o === undefined ? o : o * 10)) } : s));
    for (const m of ["spread", "slot", "roundMean"] as const) {
      const a = y1pRows(base, m, rosters);
      const b = y1pRows(blown, m, rosters);
      // Later test drafts' fits include earlier test drafts' outcomes (they were known then); compare the first test draft only.
      const first = (rows: Y1PRow[]) => rows.filter((r) => r.draft === 2015).map((r) => r.pred);
      expect(first(b)).toEqual(first(a));
    }
    // The spread values and the round means look at career years 1-4 (origin d − 1), the slot curve at 2-5 (origin d).
    expect(new Set(y1pRows(base, "spread", rosters).map((r) => r.y))).toEqual(new Set([1, 2, 3, 4]));
    expect(new Set(y1pRows(base, "slot", rosters).map((r) => r.y))).toEqual(new Set([2, 3, 4, 5]));
    expect(rollingDraftYears(base, 2014).find((x) => x.y === 5)!.round1).toBeGreaterThan(0);
  });

  it("finds no level error when the drafts do not drift, and the drift's share when they do", () => {
    const flat = drafts(2003, 2025, () => 1);
    for (const m of ["spread", "roundMean", "slot"] as const) {
      const l = y1pLevel(y1pRows(flat, m, rosters), m, 1, rosters);
      expect(Math.abs(l.windowLevel)).toBeLessThan(0.02);
    }
    // From the 2015 draft on, every outcome is 10% lower: the round means run about 1 / 0.9 − 1 = +11% high at first.
    const drift = drafts(2003, 2025, (d) => (d >= 2015 ? 0.9 : 1));
    const l = y1pLevel(y1pRows(drift, "roundMean", rosters), "roundMean", 1, rosters);
    expect(l.windowLevel).toBeGreaterThan(0.05);
    expect(l.byDraft[0]!.level).toBeCloseTo(1 / 0.9 - 1, 2);
  });

  it("realizes the spread values as the value with the outcomes' mean lineup gain", () => {
    const rows: Y1PRow[] = [100, 2000].map((actual) => ({ draft: 2020, round: 1, y: 1, pred: 900, actual }));
    const sixth = sixthFor(rosters, 1);
    const l = y1pLevel(rows, "spread", 1, rosters);
    expect(l.byY[0]!.realized).toBeCloseTo(equivalentValue((lineupGain(100, sixth) + lineupGain(2000, sixth)) / 2, sixth), 9);
  });

  it("reads a gap below the veterans as a tilt only past 3 points and 2 SEs", () => {
    const vets = [0.078, 0.106];
    expect(y1pReading({ windowLevel: 0.0, se: 0.01 }, vets).reading).toBe("tilt");
    expect(y1pReading({ windowLevel: 0.0, se: 0.05 }, vets).reading).toBe("unclear");
    expect(y1pReading({ windowLevel: 0.06, se: 0.01 }, vets).reading).toBe("no-tilt");
    expect(y1pReading({ windowLevel: 0.2, se: 0.01 }, vets).reading).toBe("reverse");
    expect(y1pReading({ windowLevel: 0.0, se: 0.01 }).gap).toBeCloseTo(Math.min(...Object.values(Y1P_STUDY.veterans)), 9);
  });
});
