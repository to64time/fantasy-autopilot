import { describe, expect, it } from "vitest";
import type { HawksPlanPayload } from "../lib/hawks";
import { type HawksGradePayload, playerRecords, rosterRows } from "../lib/hawks-team";

const grade = (date: string, players: HawksGradePayload["players"]): HawksGradePayload => ({ date, model: "m", recommended: 0, atPlanTime: 0, oracle: 0, players });

describe("Hawks team page shaping", () => {
  it("playerRecords: counts projected days, games played, recommended days; recent actuals oldest first", () => {
    const grades = [
      grade("2026-10-23", [{ id: "a", name: "A", recommendedSlot: "G", planTimeSlot: "G", expected: 20, actual: 25, played: true }, { id: "b", name: "B", planTimeSlot: "BN", expected: 0, actual: 0, played: false }]),
      grade("2026-10-22", [{ id: "a", name: "A", recommendedSlot: "G", planTimeSlot: "BN", expected: 18, actual: 0, played: false }, { id: "b", name: "B", planTimeSlot: "BN", expected: 8, actual: 12, played: true }]),
    ];
    const r = playerRecords(grades);
    expect(r.get("a")).toMatchObject({ gamesProjected: 2, gamesPlayed: 1, recommended: 2, meanExpected: 19, meanActual: 12.5, recent: [0, 25] });
    expect(r.get("b")).toMatchObject({ gamesProjected: 1, gamesPlayed: 1, recommended: 0, recent: [12] });
  });
  it("rosterRows: starters by slot with the plan-time slot kept, then bench by projection, IR last", () => {
    const plan = {
      date: "2026-10-23", model: "m", games: 5, expected: 60, currentExpected: 50, moves: [], emptyValueSlots: [], unmatched: [], sourcesAsOf: { fetchedAt: "" },
      starters: [
        { slot: "F", id: "f1", name: "F1", positions: ["F"], currentSlot: "BN", expected: 15, note: "" },
        { slot: "G", id: "g1", name: "G1", positions: ["G"], currentSlot: "G", expected: 20, note: "" },
      ],
      bench: [
        { id: "ir", name: "IR guy", positions: ["C"], slot: "IR", expected: 0, note: "" },
        { id: "b1", name: "B1", positions: ["G"], slot: "BN", expected: 9, note: "" },
        { id: "b2", name: "B2", positions: ["F"], slot: "F", expected: 11, note: "" },
      ],
    } as unknown as HawksPlanPayload;
    const rows = rosterRows(plan, new Map());
    expect(rows.map((r) => r.id)).toEqual(["g1", "f1", "b2", "b1", "ir"]);
    expect(rows[1]).toMatchObject({ recommendedSlot: "F", currentSlot: "BN" });
  });
});
