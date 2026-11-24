import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { requireRuleset, type Ruleset } from "@fa/rules";
import { roundPoints, scoreStatLine } from "../src/index";

const root = new URL("../../../", import.meta.url);
const hype = requireRuleset(JSON.parse(readFileSync(new URL("leagues/hypeseason/ruleset.v1.json", root), "utf8")));

describe("a position outside the ruleset's list (audit BUG-136)", () => {
  const hawks = requireRuleset(JSON.parse(readFileSync(new URL("leagues/hawks/ruleset.v1.json", root), "utf8")));
  const line = { pts: 21, reb: 7, ast: 4, stl: 1, blk: 1, tov: 2, fgm: 8, fga: 15, fg_miss: 7, fg3m: 2, ftm: 3, fta: 4, ft_miss: 1 };
  it("an NBA points ruleset scores every position alike: \"GF\" and a blank equal \"F\"", () => {
    const f = scoreStatLine(hawks, "F", line);
    expect(f.total).not.toBe(0);
    expect(f.positionUnknown).toBeUndefined();
    expect(scoreStatLine(hawks, "GF", line)).toEqual(f);
    expect(scoreStatLine(hawks, "", line)).toEqual(f);
  });
  it("where positions score differently the 0 says the position is unknown", () => {
    expect(scoreStatLine(hype, "LB", { rush_yd: 40 })).toEqual({ total: 0, lines: [], positionUnknown: true });
    expect(scoreStatLine(hype, "RB", { rush_yd: 40 }).positionUnknown).toBeUndefined();
  });
});

describe("scoring engine", () => {
  it("scores a QB line with a breakdown that sums to the total", () => {
    const res = scoreStatLine(hype, "QB", { pass_yd: 287, pass_td: 2, pass_int: 1, rush_yd: 31, rush_td: 1 });
    // 287*0.02 + 2*6 - 3 + 31*0.05 + 6 = 5.74 + 12 - 3 + 1.55 + 6
    expect(res.total).toBe(22.29);
    expect(res.lines.map((l) => l.ruleId).sort()).toEqual(["pass-int", "pass-td", "pass-yd", "rush-td", "rush-yd"]);
  });

  it("ignores stats the league doesn't score (e.g. fumbles lost) and stats for other positions", () => {
    expect(scoreStatLine(hype, "RB", { fum_lost: 2, rush_yd: 40 }).total).toBe(2);
    expect(scoreStatLine(hype, "WR", { fg_made_50_59: 1 }).total).toBe(0);
    expect(scoreStatLine(hype, "K", { rec: 3 }).total).toBe(0);
  });

  it("applies the points-allowed bracket at its edges", () => {
    const pa = (n: number) => scoreStatLine(hype, "DEF", { def_pts_allowed: n }).total;
    expect([0, 1, 6, 7, 13, 14, 20, 21, 27, 28, 34, 35, 59].map(pa)).toEqual([10, 7, 7, 4, 4, 1, 1, 0, 0, -1, -1, -4, -4]);
  });

  it("gives no bracket points when the defense has no game", () => {
    expect(scoreStatLine(hype, "DEF", { def_sack: 2 }).total).toBe(2);
  });

  it("BUG-218: throws on a stat it scores that is not a finite number, instead of scoring it", () => {
    // NaN points allowed fell through every band to the open-ended one: -4.
    expect(() => scoreStatLine(hype, "DEF", { def_pts_allowed: NaN })).toThrow(/def-points-allowed: def_pts_allowed is not a finite number \(NaN\)/);
    expect(() => scoreStatLine(hype, "QB", { pass_yd: Infinity })).toThrow(/pass_yd is not a finite number \(Infinity\)/);
    expect(() => scoreStatLine(hype, "RB", { rush_yd: NaN })).toThrow(/not a finite number/);
    const bonus: Ruleset = { ...hype, scoring: { ...hype.scoring, bonuses: [{ id: "big-day", stat: "rush_yd", atLeast: 100, points: 3, appliesTo: ["RB"], source: { source: "yahoo-settings" } }] } as Ruleset["scoring"] };
    expect(() => scoreStatLine(bonus, "RB", { rush_yd: Number.NEGATIVE_INFINITY })).toThrow(/not a finite number/);
    // A stat the position does not score is not read at all.
    expect(scoreStatLine(hype, "K", { rush_yd: NaN, pat_made: 1 }).total).toBe(1);
  });

  it("scores kickers by distance bucket", () => {
    expect(scoreStatLine(hype, "K", { fg_made_20_29: 1, fg_made_40_49: 1, fg_made_50_59: 1, pat_made: 3 }).total).toBe(15);
  });

  it("rounds away floating-point noise", () => {
    expect(roundPoints(0.1 + 0.2, 2)).toBe(0.3);
    expect(scoreStatLine(hype, "WR", { rec_yd: 7, rec: 1 }).total).toBe(0.85);
  });

  it("refuses to give per-player points in a category league", () => {
    const cat: Ruleset = {
      ...hype,
      scoring: { kind: "categories", format: "h2h-each-category", categories: [{ id: "pts", stat: "pts", higherIsBetter: true, source: { source: "yahoo-settings" } }] },
    };
    expect(() => scoreStatLine(cat, "QB", { pass_yd: 100 })).toThrow(/category league/);
  });
});
