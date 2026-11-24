import { describe, expect, it } from "vitest";
import { opponentScore } from "../src/index";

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
