import { describe, expect, it } from "vitest";
import { SetupError } from "../src/loop";
import { crosswalkGate, defaultSeason, seasonNote, yahooLeagueId } from "../src/season";

describe("the PC executor's season and league (audit BUG-041)", () => {
  it("takes the date's NFL season unless SEASON says otherwise, and says when the two differ", () => {
    expect(defaultSeason(undefined, new Date("2026-12-29T18:00:00Z"))).toBe("2026");
    // January and February belong to the season that began the September before; from March on, the new year's.
    expect(defaultSeason(undefined, new Date("2027-02-10T18:00:00Z"))).toBe("2026");
    expect(defaultSeason("", new Date("2027-08-15T18:00:00Z"))).toBe("2027");
    expect(defaultSeason(" 2026 ", new Date("2027-08-15T18:00:00Z"))).toBe("2026");
    expect(seasonNote(2027, new Date("2027-08-15T18:00:00Z"))).toBeUndefined();
    expect(seasonNote(2026, new Date("2027-08-15T18:00:00Z"))).toMatch(/Working on the 2026 season, but by the date it is the 2027 season/);
  });

  it("takes the league row's Yahoo id, then leagues.json's, then YAHOO_LEAGUE_ID; none is a setup error, never 751011", () => {
    expect(yahooLeagueId("hypeseason", { row: "999999", file: "751011", env: "123" })).toBe("999999");
    expect(yahooLeagueId("hypeseason", { row: null, file: "751011", env: "123" })).toBe("751011");
    expect(yahooLeagueId("hypeseason", { row: " ", env: "123" })).toBe("123");
    expect(() => yahooLeagueId("hypeseason", {})).toThrow(SetupError);
    expect(() => yahooLeagueId("hypeseason", { row: null })).toThrow(/has no Yahoo league id: put platformLeagueId in leagues\/leagues.json/);
  });

  it("refuses a pass without the season's crosswalk, unless the league is paused for the offseason", () => {
    const none = () => false;
    expect(crosswalkGate(2026, "fixtures/players/crosswalk-2026.csv", false, () => true)).toBe("ok");
    expect(crosswalkGate(2027, "fixtures/players/crosswalk-2027.csv", true, none)).toBe("idle");
    expect(() => crosswalkGate(2027, "fixtures/players/crosswalk-2027.csv", false, none)).toThrow(SetupError);
    expect(() => crosswalkGate(2027, "fixtures/players/crosswalk-2027.csv", false, none)).toThrow(/no player crosswalk for the 2027 season .*pnpm crosswalk:build/);
  });
});
