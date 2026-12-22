/**
 * FO-1c, the finish odds' confirmation on fresh periods (docs/NBA-FINISH-ODDS.md → FO-1b, and the amendment of Dec 15
 * 2026): which periods it scores and its own rule (M2 stays if its Brier is below B1's, nothing else).
 */
import { describe, expect, it } from "vitest";
import { FO1_CANDIDATES, FO1_OPTIONS, FO1_STUDY, type Fo1Candidate, type Fo1Scored, fo1cDecision } from "../src/nba-finish-odds";

const scored = (briers: Record<Fo1Candidate, number>, rmse: Partial<Record<Fo1Candidate, number>> = {}): Record<Fo1Candidate, Fo1Scored> =>
  Object.fromEntries(
    FO1_CANDIDATES.map((c) => [c, { candidate: c, brier: briers[c], results: 180, rmse: rmse[c] ?? 40, rmseLevelled: 40, coverage80: 0.8, byPeriod: [], rows: [] }]),
  ) as unknown as Record<Fo1Candidate, Fo1Scored>;

describe("FO-1c", () => {
  it("scores 24, 25 and 28-31 (26 and 27 have no nightly read on one side) and warms up on every FO-1 period", () => {
    const o = FO1_OPTIONS.fo1c!;
    expect(o.study).toBe("FO-1c");
    expect(o.target).toBe("per-result");
    expect(o.scored).toEqual([24, 25, 28, 29, 30, 31]);
    expect(o.warmUp).toEqual([...FO1_STUDY.warmUp, ...FO1_STUDY.scored]);
  });

  it("keeps M2 when its Brier is below B1's, even with a worse score RMSE or M doing better", () => {
    const d = fo1cDecision(scored({ B0: 0.25, B1: 0.23, M: 0.2, M2: 0.229 }, { M2: 60, B1: 40 }));
    expect(d.shipped).toBe("M2");
  });

  it("goes back to B1 when M2's Brier is not below B1's (a tie included)", () => {
    expect(fo1cDecision(scored({ B0: 0.25, B1: 0.22, M: 0.21, M2: 0.221 })).shipped).toBe("B1");
    expect(fo1cDecision(scored({ B0: 0.25, B1: 0.22, M: 0.21, M2: 0.22 })).shipped).toBe("B1");
  });
});
