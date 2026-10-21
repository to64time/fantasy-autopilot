import { readFileSync } from "node:fs";
import type { NbaPlayerGame } from "@fa/ingest";
import { requireRuleset } from "@fa/rules";
import { describe, expect, it } from "vitest";
import { type HawksPlanForGrade, boxOfDay, gradeHawksDay } from "../src/lib/hawks-grade";

const root = new URL("../../../", import.meta.url).pathname;
const ruleset = requireRuleset(JSON.parse(readFileSync(root + "leagues/hawks/ruleset.v1.json", "utf8")));

function row(athleteId: string, min: number, pts: number, date = "2026-10-21"): NbaPlayerGame {
  return { gameId: `g-${athleteId}`, season: 2027, seasonType: 2, gameDate: date, athleteId, name: athleteId, team: "ATL", opponent: "BOS", home: true, position: "G", starter: true, dnp: min === 0, stats: { min, pts, reb: 0, oreb: 0, dreb: 0, ast: 0, stl: 0, blk: 0, tov: 0, fgm: 0, fga: 0, fg_miss: 0, fg3m: 0, fg3a: 0, ftm: 0, fta: 0, ft_miss: 0, pf: 0, plus_minus: 0 } };
}
const entry = (id: string, positions: string[], expected: number, athleteId?: string) => ({ id, athleteId, name: id, positions, expected, note: "" });

describe("gradeHawksDay", () => {
  it("scores the recommended six, the plan-time lineup and the oracle on actual points; a no-show scores 0", () => {
    const plan: HawksPlanForGrade = {
      date: "2026-10-21",
      model: "projection nba-daily-v1",
      expected: 100,
      currentExpected: 80,
      starters: [
        { ...entry("g1", ["G"], 20, "a1"), slot: "G", currentSlot: "G" },
        { ...entry("g2", ["G"], 18, "a2"), slot: "G", currentSlot: "BN" }, // recommended in, was on the bench
        { ...entry("f1", ["F"], 16, "a3"), slot: "F", currentSlot: "F" },
        { ...entry("f2", ["F"], 15, "a4"), slot: "F", currentSlot: "F" },
        { ...entry("c1", ["C"], 14, "a5"), slot: "C", currentSlot: "C" },
        { ...entry("x1", ["G", "F"], 12, "a6"), slot: "FLX", currentSlot: "FLX" },
      ],
      bench: [
        { ...entry("g3", ["G"], 5, "a7"), slot: "G" }, // was starting at plan time, recommended out
        { ...entry("c2", ["C"], 0, "a8"), slot: "IR" },
        { ...entry("u1", ["F"], 0), slot: "BN" }, // unresolved id
      ],
    };
    const box = boxOfDay([row("a1", 30, 22), row("a2", 0, 0), row("a3", 30, 10), row("a4", 30, 20), row("a5", 30, 15), row("a6", 30, 9), row("a7", 30, 30), row("a8", 30, 40), row("zz", 30, 50, "2026-10-20")], "2026-10-21");
    const g = gradeHawksDay(ruleset, plan, box);
    expect(g.recommended).toBe(22 + 0 + 10 + 20 + 15 + 9);
    expect(g.atPlanTime).toBe(22 + 30 + 10 + 20 + 15 + 9);
    // Oracle: g1 22 + g3 30 at G, f2 20 + f1 10 at F, c1 15 at C (c2 is on IR, untouchable), x1 9 at FLX.
    expect(g.oracle).toBe(22 + 30 + 20 + 10 + 15 + 9);
    expect(g.recommendedDnp).toEqual(["g2"]);
    expect(g.starterBias).toBeCloseTo((20 - 22 + 18 - 0 + 16 - 10 + 15 - 20 + 14 - 15 + 12 - 9) / 6, 6);
    expect(g.players.find((p) => p.id === "u1")).toMatchObject({ actual: 0, played: false });
    expect(g.players.find((p) => p.id === "c2")).toMatchObject({ planTimeSlot: "IR", actual: 40 });
  });
});
