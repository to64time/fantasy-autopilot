import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { firstPitchOf, mlbScheduleUrl, mlbTeamId, parseMlbSchedule, playableGames, teamDays } from "../src";

const ROOT = resolve(import.meta.dirname, "../../..");
const json = JSON.parse(readFileSync(resolve(ROOT, "fixtures/baseball/mlb/schedule-2026-07-18.json"), "utf8"));

describe("MLB schedule (Stats API, Jul 18 2026)", () => {
  const day = parseMlbSchedule(json, "2026-07-18");

  it("reads every game, the split doubleheader and the postponed one", () => {
    expect(day.games).toHaveLength(15); // the 16th, LAD at NYY, was postponed and now counts for Jul 19
    const pitCle = day.games.filter((g) => g.away.abbr === "PIT" && g.home.abbr === "CLE");
    expect(pitCle.map((g) => [g.gamePk, g.gameNumber, g.doubleHeader])).toEqual([
      [824414, 1, "S"],
      [824412, 2, "S"],
    ]);
    const moved = parseMlbSchedule(json, "2026-07-19");
    expect(moved.games.map((g) => g.gamePk)).toEqual([823523]);
    expect(moved.games[0]!.status).toBe("postponed");
    expect(moved.games[0]!.away.lineup).toBeUndefined();
    expect(playableGames(moved)).toHaveLength(0);
    expect(playableGames(day)).toHaveLength(15);
    expect(playableGames(day, ["S"])).toHaveLength(0);
  });

  it("keeps probables and posted batting orders", () => {
    const g = day.games.find((x) => x.gamePk === 824414)!;
    expect(g.away.probable?.id).toBe(683003);
    expect(g.away.lineup).toHaveLength(9);
    expect(g.home.lineup).toHaveLength(9);
  });

  it("gives each club its day: two games and two starters on a doubleheader", () => {
    const days = teamDays(playableGames(day));
    const pit = days.get(134)!;
    expect(pit.games).toBe(2);
    expect(pit.probables).toEqual([683003, 682254]);
    expect(pit.firstPitch).toBe("2026-07-18T17:10:00Z");
    expect(pit.lineupsPosted).toBe(true);
    expect(pit.lineup.size).toBeGreaterThanOrEqual(9);
    expect(days.has(119)).toBe(false); // the Dodgers' game was postponed
    expect(days.size).toBe(28);
    expect(firstPitchOf(playableGames(day))).toBe("2026-07-18T17:10:00Z");
  });

  it("refuses an answer that is not a schedule", () => {
    expect(() => parseMlbSchedule({ teams: [] }, "2026-07-18")).toThrow(/not an MLB schedule/);
  });

  it("maps FODS's club spellings to MLB ids", () => {
    expect(mlbTeamId("ARI")).toBe(109);
    expect(mlbTeamId("AZ")).toBe(109);
    expect(mlbTeamId("CHW")).toBe(145);
    expect(mlbTeamId("OAK")).toBe(133);
    expect(mlbTeamId("BAL/PHI")).toBe(143);
    expect(mlbTeamId("(N/A)")).toBeUndefined();
    expect(mlbTeamId(undefined)).toBeUndefined();
  });

  it("asks for one day with the probables and lineups", () => {
    const url = mlbScheduleUrl("2027-03-25");
    expect(url).toContain("date=2027-03-25");
    expect(url).toContain("hydrate=probablePitcher,lineups,team");
    expect(url.startsWith("https://statsapi.mlb.com/api/v1/schedule?sportId=1")).toBe(true);
  });
});
