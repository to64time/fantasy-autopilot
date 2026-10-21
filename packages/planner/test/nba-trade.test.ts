import { describe, expect, it } from "vitest";
import { type RosPlayerValue, gradeNbaTrade, teamValue } from "../src/nba";

const p = (id: string, ros: number, horizon = ros / 10): RosPlayerValue => ({ id, name: id, gamesRemaining: 70, perGame: ros / 70, pPlay: 1, ros, horizonGames: 3, horizon, note: "" });
const weights = { starters: 2, benchWeight: 0.5, acceptGain: 10, considerLoss: 10 };

describe("NBA trade grading", () => {
  it("teamValue weights the top players in full and the rest at the bench weight", () => {
    expect(teamValue([p("a", 100), p("b", 50), p("c", 20)], weights)).toBe(100 + 50 + 10);
  });
  it("grades both sides and names the verdict", () => {
    const me = { roster: [p("a", 100), p("b", 50), p("c", 20)], gives: ["c"] };
    const them = { roster: [p("x", 80), p("y", 60), p("z", 30)], gives: ["y"] };
    const g = gradeNbaTrade(me, them, weights);
    // me after: a 100, y 60, b 50 -> 100 + 60 + 25 = 185 vs 160 before
    expect(g.my).toMatchObject({ before: 160, after: 185, delta: 25 });
    // them after: x 80, z 30, c 20 -> 80 + 30 + 10 = 120 vs 80 + 60 + 15 = 155
    expect(g.their.delta).toBe(-35);
    expect(g.verdict).toBe("accept");
    expect(g.reasons.join(" ")).toMatch(/they lose 35/);
    expect(g.giveRos).toBe(20);
    expect(g.getRos).toBe(60);
    const even = gradeNbaTrade({ roster: [p("a", 100), p("b", 50)], gives: ["b"] }, { roster: [p("y", 55)], gives: ["y"] }, weights);
    expect(even.verdict).toBe("consider");
    const bad = gradeNbaTrade({ roster: [p("a", 100), p("b", 50)], gives: ["a"] }, { roster: [p("y", 55)], gives: ["y"] }, weights);
    expect(bad.verdict).toBe("reject");
  });
  it("flags an unknown id instead of throwing", () => {
    const g = gradeNbaTrade({ roster: [p("a", 100)], gives: ["nope"] }, { roster: [p("y", 55)], gives: ["y"] }, weights);
    expect(g.reasons.join(" ")).toMatch(/unknown ids: nope/);
  });
});
