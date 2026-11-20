import { describe, expect, it } from "vitest";
import { type DraftSample, type SixthRoster, Y1F_STUDY, evaluateY1F, fitDraft, fitDraftWeighted, knownAt, roundSpreadValues, roundSpreadWeighted, schemeWeight, slotSummary, y1fDecision, y1fRows } from "../src";

/** Drafts with 60 picks each; a pick's outcome falls with its slot, scaled by `level(draft, round)`. */
function drafts(from: number, to: number, level: (d: number, round: 1 | 2) => number, last = 2026): DraftSample[] {
  const out: DraftSample[] = [];
  for (let d = from; d <= to; d++)
    for (let n = 1; n <= 60; n++) {
      const round = n <= 30 ? 1 : 2;
      out.push({ draft: d, round, overall: n, name: `${d}-${n}`, outcomes: Array.from({ length: 5 }, (_, i) => (d + i + 1 <= last ? level(d, round) * (100 + 1500 * Math.exp(-0.08 * (n - 1))) * (1 + 0.1 * i) + ((n * 37 + d) % 11) : undefined)) });
    }
  return out;
}
const rosters: SixthRoster[] = [1, 2, 3].map((i) => ({ teamId: `t${i}`, name: `t${i}`, sixth: [900 + 10 * i, 850, 800, 760, 740] }));

describe("Y1-F, recent-era pick values", () => {
  it("weighs only the outcomes known at the origin, by window or half-life", () => {
    expect(schemeWeight({ kind: "all" }, 2015, 3, 2017)).toBe(0); // 2015 + 3 > 2017
    expect(schemeWeight({ kind: "all" }, 2014, 3, 2017)).toBe(1);
    expect(schemeWeight({ kind: "window", D: 2 }, 2013, 3, 2017)).toBe(1);
    expect(schemeWeight({ kind: "window", D: 2 }, 2012, 3, 2017)).toBe(0);
    expect(schemeWeight({ kind: "halfLife", h: 2 }, 2012, 3, 2017)).toBeCloseTo(0.5, 12); // newest known 2014, two drafts back
    expect(schemeWeight({ kind: "halfLife", h: 2 }, 2010, 3, 2017)).toBeCloseTo(0.25, 12);
  });

  it("reproduces the live fits with equal weights", () => {
    const s = drafts(2003, 2025, () => 1);
    const a = fitDraftWeighted(s, 2020, { kind: "all" });
    const b = fitDraft(s, 5, (x, y) => x.draft + y <= 2020);
    for (let i = 0; i < 5; i++) {
      expect(a[i]!.lambda).toBe(b[i]!.lambda);
      expect(a[i]!.c).toBeCloseTo(b[i]!.c, 6);
      expect(a[i]!.b).toBeCloseTo(b[i]!.b, 6);
      expect(a[i]!.round2).toBeCloseTo(b[i]!.round2, 9);
    }
    const sa = roundSpreadWeighted(s, rosters, 2020, { kind: "all" });
    const sb = roundSpreadValues(knownAt(s, 2020), rosters);
    for (let i = 0; i < 5; i++) expect(sa[i]!.round2).toBeCloseTo(sb[i]!.round2, 9);
  });

  it("follows a lasting shift in the seconds faster with recent weights, and the gates see it", () => {
    // Seconds produce 60% more from the 2012 draft on; firsts never change.
    const s = drafts(2003, 2025, (d, r) => (r === 2 && d >= 2012 ? 1.6 : 1));
    const opts = { drafts: [2020, 2025] as [number, number], lastSeason: 2026 };
    const base = evaluateY1F(s, rosters, { kind: "all" }, opts);
    const fast = evaluateY1F(s, rosters, { kind: "halfLife", h: 2 }, opts);
    expect(base.spread.round2.windowLevel).toBeLessThan(-0.15);
    expect(Math.abs(fast.spread.round2.windowLevel)).toBeLessThan(0.5 * Math.abs(base.spread.round2.windowLevel));
    const d = y1fDecision(base, fast);
    expect(d.q1 && d.q2).toBe(true);
    expect(d.lines).toHaveLength(3);
    // The live scheme against itself fails Q1 (nothing is halved).
    expect(y1fDecision(base, base).q1).toBe(false);
  });

  it("scores S1 per pick over career years 2-5 and drops a draft for the jackknife", () => {
    const s = drafts(2003, 2025, () => 1);
    const rows = y1fRows(s, "slot", rosters, { kind: "all" }, { drafts: [2018, 2020], lastSeason: 2026 });
    expect(new Set(rows.map((r) => r.y))).toEqual(new Set([2, 3, 4, 5]));
    expect(slotSummary(rows)).toBeGreaterThan(0);
    expect(slotSummary(rows, 2018)).not.toBe(slotSummary(rows));
    expect(Y1F_STUDY.testDrafts).toEqual([2020, 2025]);
  });
});
