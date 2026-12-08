/**
 * The summer's grades in the worker (2027 offseason tools, Dec 8 2026): my picks in the coming draft valued as the draft
 * board expects, the room the free-agency plan fills (the summer's steps before the room, by Kyle's switches), and the
 * front office's `summer.charge`. Pure helpers: nothing is read from or sent to any league site.
 */
import type { BrainstormAsset, OffseasonPlan, SummerUses } from "@fa/planner";
import { describe, expect, it } from "vitest";
import { hawksConfig } from "../src/lib/hawks";
import { parseSummerConfig } from "../src/lib/hawks-contracts";
import { drafteesOnBoard, roomBeforeUses } from "../src/lib/hawks-summer";

const { ruleset } = hawksConfig();
const cap = ruleset.cap!;

describe("my draftees on next summer's roster", () => {
  const pick = (from: string, values: number[]): BrainstormAsset => ({ id: `pick:2027|1|${from}`, name: `2027 1st (${from})`, kind: "pick", values, pick: { year: 2027, round: 1, from } });

  it("take the draft board's four career years from next season; a pick the board lacks keeps its own values", () => {
    const out = drafteesOnBoard([pick("CLE", [0, 700, 700, 700, 700]), pick("LAC", [0, 300, 300, 300, 300])], { picks: [{ year: 2027, round: 1, from: "CLE", byYear: [975, 1079, 1165, 1157], expectedSlot: 8, likelySlot: 12, range: [2, 12], pTop3: 0.2, pTop5: 0.3, pTop10: 0.7, value: 4376, dist: [] }] }, 5);
    expect(out[0]!.values).toEqual([0, 975, 1079, 1165, 1157]);
    expect(out[1]!.values).toEqual([0, 300, 300, 300, 300]);
    expect(drafteesOnBoard(out, undefined, 5)).toEqual(out);
  });
});

describe("the room the free-agency plan fills", () => {
  // FODS's books: $60M under contract and one $20M cap hold (a UFA the board lets go).
  const plan = {
    season: "2027-28",
    growth: [0],
    picks: [],
    scenarios: [],
    rows: [
      { id: "c", name: "Under Contract", unit: "active", kind: "standard", status: "contract", listed: 60_000_000, action: "keep", cost: 60_000_000, why: "" },
      { id: "h", name: "Hold Player", unit: "active", kind: "standard", status: "cap-hold", listed: 20_000_000, action: "renounce", cost: 0, keeper: false, why: "" },
    ],
  } as unknown as OffseasonPlan;
  const uses: SummerUses = { season: "2027-28", endBy: "2028-29", uses: [], looked: { teams: 0, absorbs: 0, freeAgents: 0, holds: 0 }, notes: [] };

  it("is the soft cap less the payroll after the holds, by Kyle's switches", () => {
    const renounced = roomBeforeUses(plan, cap, {}, uses)!;
    const kept = roomBeforeUses(plan, cap, { "Hold Player": "keep" }, uses)!;
    expect(renounced).toBe(cap.bands.softCap - 60_000_000);
    // Kept, his hold stays on the books while the room is used.
    expect(kept).toBe(renounced - 20_000_000);
    expect(roomBeforeUses(undefined, cap, {}, uses)).toBeUndefined();
  });
});

describe("front-office.json summer.charge", () => {
  it("takes a known charge and refuses a typo", () => {
    expect(parseSummerConfig(undefined)).toBeUndefined();
    expect(parseSummerConfig({ charge: "surplus" })).toEqual({ charge: "surplus" });
    expect(parseSummerConfig({})).toEqual({});
    expect(() => parseSummerConfig({ charge: "free" })).toThrow(/summer.charge: one of surplus, compete, rate/);
  });
});
