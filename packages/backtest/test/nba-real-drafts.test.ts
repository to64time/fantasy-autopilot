import { describe, expect, it } from "vitest";
import { type DraftSample, RD_STUDY, type SixthRoster, evaluateRd, evaluateY1F, rdDecision } from "../src";

/** Drafts of 60 picks; the outcome falls with the pick's TRUE slot. `shuffle` relabels the slots (a pre-draft order). */
function drafts(from: number, to: number, shuffle: (d: number, n: number) => number = (_, n) => n, last = 2026): DraftSample[] {
  const out: DraftSample[] = [];
  for (let d = from; d <= to; d++)
    for (let n = 1; n <= 60; n++) {
      const overall = shuffle(d, n);
      out.push({ draft: d, round: overall <= 30 ? 1 : 2, overall, name: `${d}-${n}`, outcomes: Array.from({ length: 5 }, (_, i) => (d + i + 1 <= last ? (100 + 1500 * Math.exp(-0.08 * (n - 1))) * (1 + 0.1 * i) + ((n * 37 + d) % 11) : undefined)) });
    }
  return out;
}
const rosters: SixthRoster[] = [1, 2, 3].map((i) => ({ teamId: `t${i}`, name: `t${i}`, sixth: [900 + 10 * i, 850, 800, 760, 740] }));
// A pre-draft order: the true slot moved by up to ±9 (a fixed, invertible relabelling within each block of 20).
const preDraft = (_d: number, n: number) => { const b = Math.floor((n - 1) / 20) * 20; return b + (((n - 1 - b) * 7) % 20) + 1; };

describe("RD, the draft-slot values on the real picks", () => {
  it("scores the evaluation set, not the build set", () => {
    const real = drafts(2003, 2025);
    const espn = drafts(2003, 2025, preDraft);
    const opts = { drafts: [2020, 2025] as [number, number], lastSeason: 2026 };
    const a = evaluateY1F(espn, rosters, RD_STUDY.scheme, { ...opts, evalSamples: real });
    const b = evaluateY1F(espn, rosters, RD_STUDY.scheme, opts);
    expect(a.slotRows).toHaveLength(b.slotRows.length);
    expect(a.slot.summary).not.toBeCloseTo(b.slot.summary, 3);
  });

  it("values built from the real slots beat values built from a scrambled order, and pass the gates", () => {
    const { e, w } = evaluateRd(drafts(2003, 2025, preDraft), drafts(2003, 2025), rosters, RD_STUDY.testDrafts);
    expect(w.slot.summary).toBeLessThan(e.slot.summary);
    const d = rdDecision(e, w);
    expect(d.g1 && d.g2 && d.g3 && d.ships).toBe(true);
    expect(d.lines).toHaveLength(3);
  });

  it("the same input in both arms is a tie that passes (non-inferiority)", () => {
    const real = drafts(2003, 2025);
    const { e, w } = evaluateRd(real, real, rosters, RD_STUDY.testDrafts);
    const d = rdDecision(e, w);
    expect(d.slotDiff.value).toBeCloseTo(0, 9);
    expect(d.ships).toBe(true);
  });
});
