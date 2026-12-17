import { describe, expect, it } from "vitest";
import { num, opponentScore, playerWeekStats } from "../src/index";

describe("opponentScore", () => {
  const game = (home_score: string, away_score: string) => ({ season: "2026", week: "12", game_type: "REG", home_team: "DET", away_team: "GB", home_score, away_score });
  it("reads the opponent's final score from either side", () => {
    expect(opponentScore([game("31", "24")], "DET", 2026, 12)).toBe(24);
    expect(opponentScore([game("31", "24")], "GB", 2026, 12)).toBe(31);
    expect(opponentScore([game("0", "0")], "GB", 2026, 12)).toBe(0); // a real shutout is a score
    expect(opponentScore([game("31", "24")], "CHI", 2026, 12)).toBeUndefined(); // a bye
  });
  it("an unplayed game (nflverse writes NA) has no final score, not 0 points allowed", () => {
    expect(opponentScore([game("NA", "NA")], "DET", 2026, 12)).toBeUndefined();
    expect(opponentScore([game("NA", "NA")], "GB", 2026, 12)).toBeUndefined();
    expect(opponentScore([game("", "")], "GB", 2026, 12)).toBeUndefined();
  });
});

describe("num: the strict number reading shared with @fa/ingest (audit H-13)", () => {
  it("reads plain decimals, and a missing, blank, whitespace or NA cell as 0", () => {
    expect(num({ a: "12" }, "a")).toBe(12);
    expect(num({ a: "-3.5" }, "a")).toBe(-3.5);
    expect(num({ a: " 7 " }, "a")).toBe(7);
    expect(num({ a: "1e3" }, "a")).toBe(1000);
    for (const v of [undefined, "", " ", "\t", "NA"]) expect(num({ a: v }, "a")).toBe(0);
    expect(num({}, "a")).toBe(0);
  });
  it("throws on text that is not a plain decimal, never a silently wrong stat", () => {
    for (const v of ["0x10", "abc", "1,234", "Infinity", "NaN", "12 yards", "--1"]) expect(() => num({ a: v }, "a"), v).toThrow(/Column a is not a number/);
  });
  it("a box-score row with a hex or worded stat is refused whole", () => {
    expect(playerWeekStats({ passing_yards: "250", passing_tds: "2" })).toMatchObject({ pass_yd: 250, pass_td: 2 });
    expect(() => playerWeekStats({ passing_yards: "0x10" })).toThrow(/passing_yards is not a number/);
  });
});
