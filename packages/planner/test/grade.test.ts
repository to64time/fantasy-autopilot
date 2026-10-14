import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { PlayerWeekFact } from "@fa/models";
import { requireRuleset } from "@fa/rules";
import { describeGrade, gradePlan, type Plan } from "../src/index";

const ruleset = requireRuleset(JSON.parse(readFileSync(new URL("../../../leagues/hypeseason/ruleset.v1.json", import.meta.url), "utf8")));
const fc = (id: string, name: string, position: "QB" | "RB" | "WR" | "TE" | "K" | "DEF", expected: number) => ({
  id, name, position, status: "" as const, onBye: false, locked: false, pPlay: 1, pPlaySim: 1, meanIfPlays: expected, sdIfPlays: 5, expected, baseMean: expected, parts: { market: 1 },
});
const plan: Plan = {
  leagueId: "hypeseason", period: { season: 2026, week: 6 }, periodKey: "2026-w06", modelVersion: "v1", seed: 1, generatedAt: "2026-10-18T15:00:00Z",
  forecasts: { qb: fc("qb", "QB One", "QB", 18), rb1: fc("rb1", "RB One", "RB", 12), rb2: fc("rb2", "RB Two", "RB", 10), rb3: fc("rb3", "RB Three", "RB", 6),
    wr1: fc("wr1", "WR One", "WR", 11), wr2: fc("wr2", "WR Two", "WR", 9), wr3: fc("wr3", "WR Three", "WR", 8), wr4: fc("wr4", "WR Four", "WR", 5),
    te: fc("te", "TE One", "TE", 7), k: fc("k", "K One", "K", 8), def: fc("def", "DEF One", "DEF", 7) },
  lineup: [{ slot: "QB", playerId: "qb" }, { slot: "RB", playerId: "rb1" }, { slot: "RB", playerId: "rb2" }, { slot: "WR", playerId: "wr1" }, { slot: "WR", playerId: "wr2" }, { slot: "TE", playerId: "te" }, { slot: "W/T", playerId: "wr3" }, { slot: "W/R", playerId: "rb3" }, { slot: "K", playerId: "k" }, { slot: "DEF", playerId: "def" }, { slot: "BN", playerId: "wr4" }],
  previousLineup: [], changes: [], myTotal: { mean: 96, sd: 15, p10: 76, p50: 96, p90: 116 }, winProbability: 0.6, streaming: [], scratches: [], intents: [], notes: [],
};
const fact = (id: string, position: PlayerWeekFact["position"], stats: Record<string, number>, played = true): PlayerWeekFact => ({ season: 2026, week: 6, id, name: id, position, team: "BUF", stats, played });
const facts = [
  fact("qb", "QB", { pass_yd: 300, pass_td: 2 }), // 6 + 12 = 18
  fact("rb1", "RB", { rush_yd: 100, rush_td: 1 }), // 5 + 6 = 11
  fact("rb2", "RB", { rush_yd: 40 }), // 2
  fact("rb3", "RB", { rush_yd: 20 }), // 1
  fact("wr1", "WR", { rec: 6, rec_yd: 80 }), // 3 + 4 = 7
  fact("wr2", "WR", {}, false), // DNP: 0
  fact("wr3", "WR", { rec: 4, rec_yd: 40 }), // 2 + 2 = 4
  fact("wr4", "WR", { rec: 10, rec_yd: 140, rec_td: 1 }), // 5 + 7 + 6 = 18 on the bench
  fact("te", "TE", { rec: 3, rec_yd: 30 }), // 1.5 + 1.5 = 3
  fact("k", "K", { fg_made_40_49: 2, pat_made: 3 }), // 8 + 3 = 11
  fact("def", "DEF", { def_sack: 3, def_int: 1, def_pts_allowed: 17 }), // 3 + 3 + 1 (14-20 allowed) = 7
];

describe("gradePlan", () => {
  it("scores starters, bench points left and the win-probability Brier", () => {
    const g = gradePlan(ruleset, plan, facts, { myScore: 87, opponentScore: 90 });
    expect(g.actualTotal).toBeCloseTo(18 + 11 + 2 + 1 + 7 + 0 + 4 + 3 + 11 + 7);
    expect(g.projectedTotal).toBeCloseTo(96);
    // Hindsight: WR Four (18) replaces WR Two (0) at WR; everything else stays.
    expect(g.hindsightBest).toBeCloseTo(g.actualTotal + 18);
    expect(g.benchPointsLeft).toBeCloseTo(18);
    expect(g.won).toBe(false);
    expect(g.brier).toBeCloseTo(0.36);
    expect(g.starters.find((s) => s.playerId === "wr2")?.played).toBe(false);
    expect(describeGrade(g)).toContain("18.0 points left on the bench");
  });
  it("lists starters with no box score and works without a matchup result", () => {
    const g = gradePlan(ruleset, plan, facts.filter((f) => f.id !== "te"));
    expect(g.missing).toEqual(["TE One"]);
    expect(g.won).toBeUndefined();
    expect(g.brier).toBeUndefined();
  });
});
