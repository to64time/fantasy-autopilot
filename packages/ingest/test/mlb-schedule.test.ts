import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  batCountsFromStat, firstPitchOf, ilStandings, ilStates, mlbPeopleUrl, mlbStartsScheduleUrl, mlbScheduleUrl, mlbTeamId, mlbTeamSplitsUrl, mlbTransactionsUrl, parseMlbGames, parseMlbPeople,
  parseMlbRosterEvents, parseMlbSchedule, parseMlbTeamSplits, playableGames, teamDays,
} from "../src";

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

  it("never reads a TBD game's placeholder time as a first pitch (audit B-44)", () => {
    const games = playableGames(day);
    // Pittsburgh's first game of the doubleheader has no time yet (MLB's placeholder 03:33 UTC): its first pitch is the
    // second game's set time, and the slate's first pitch skips the placeholder.
    const tbd = games.map((g) => (g.gamePk === 824414 ? { ...g, start: "2026-07-18T03:33:00Z", startTimeTbd: true } : g));
    expect(teamDays(tbd).get(134)).toMatchObject({ games: 2, firstPitch: "2026-07-18T23:10:00Z" });
    expect(teamDays(tbd).get(134)!.firstPitchTbd).toBeUndefined();
    expect(firstPitchOf(tbd)).toBe("2026-07-18T18:20:00Z");
    // Both of its games TBD: the slate's earliest known start, flagged; nothing known at all: no time.
    const both = tbd.map((g) => (g.gamePk === 824412 ? { ...g, start: "2026-07-18T03:33:00Z", startTimeTbd: true } : g));
    expect(teamDays(both).get(134)).toMatchObject({ firstPitch: "2026-07-18T18:20:00Z", firstPitchTbd: true });
    const none = games.map((g) => ({ ...g, start: "2026-07-18T03:33:00Z", startTimeTbd: true }));
    expect(teamDays(none).get(134)).toMatchObject({ firstPitch: "", firstPitchTbd: true });
    expect(firstPitchOf(none)).toBeUndefined();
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

describe("MLB's schedule over three weeks (the pitching plan's read, Jul 6-26 2026)", () => {
  const range = JSON.parse(readFileSync(resolve(ROOT, "fixtures/baseball/mlb/schedule-range-2026-07-06.json"), "utf8"));

  it("asks for a range with the probables and venues, regular season only", () => {
    const url = mlbStartsScheduleUrl("2026-07-06", "2026-07-26");
    expect(url).toContain("startDate=2026-07-06&endDate=2026-07-26");
    expect(url).toContain("gameType=R");
    expect(url).toContain("hydrate=probablePitcher,team");
    expect(url).toContain("venue");
  });

  it("reads every game of every day, each with its venue", () => {
    const games = parseMlbGames(range, "2026-07-06");
    expect(games).toHaveLength(243);
    expect(new Set(games.map((g) => g.officialDate)).size).toBe(18); // the All-Star break has no regular-season games
    expect(games.every((g) => g.venueId !== undefined)).toBe(true);
    expect(games.filter((g) => g.status === "postponed")).toHaveLength(5);
    // One day of it is what the lineup run reads: the club's start with the opponent, home and park.
    const atl = teamDays(playableGames(parseMlbSchedule(range, "2026-07-20"))).get(144)!;
    expect(atl.starts).toEqual([{ pitcher: 693821, opponent: 135, home: true, venueId: 4705 }]);
    expect(atl.venues).toEqual([4705]);
  });
});

describe("the clubs' batting by pitcher hand (Stats API team splits, 2026)", () => {
  const splits = parseMlbTeamSplits(JSON.parse(readFileSync(resolve(ROOT, "fixtures/baseball/mlb/team-splits-2026.json"), "utf8")));

  it("reads all 30 clubs against left- and right-handers in the study's counts", () => {
    expect(mlbTeamSplitsUrl(2027)).toContain("season=2027");
    expect(mlbTeamSplitsUrl(2027)).toContain("sitCodes=vl,vr");
    expect(splits.size).toBe(30);
    expect(splits.get(144)).toEqual({
      L: { pa: 2039, k: 437, ubb: 139, ibb: 3, hbp: 23, b1: 284, b2: 96, b3: 4, hr: 62, sf: 12, sh: 2, ci: 1 },
      R: { pa: 4014, k: 873, ubb: 313, ibb: 10, hbp: 33, b1: 596, b2: 155, b3: 9, hr: 142, sf: 35, sh: 9, ci: 2 },
    });
    for (const s of splits.values()) expect(s.L.pa + s.R.pa).toBeGreaterThan(5500);
  });

  it("takes singles as hits less extra-base hits and unintentional walks as walks less intentional", () => {
    expect(batCountsFromStat({ plateAppearances: 10, hits: "4", doubles: 1, triples: 0, homeRuns: 1, baseOnBalls: 3, intentionalWalks: 1, strikeOuts: 2 })).toMatchObject({ pa: 10, b1: 2, ubb: 2, ibb: 1, k: 2 });
    expect(() => parseMlbTeamSplits({ nothing: true })).toThrow();
  });
});

describe("MLB roster moves (Stats API transactions, Jul 18 2026)", () => {
  const tx = JSON.parse(readFileSync(resolve(ROOT, "fixtures/baseball/mlb/transactions-2026-07-18.json"), "utf8"));
  const events = parseMlbRosterEvents(tx);
  const of = (name: string) => events.filter((e) => e.name === name);

  it("reads IL placements with the list's length, transfers, activations", () => {
    expect(of("Aaron Judge")).toMatchObject([{ kind: "il-placed", days: 60, teamId: 147, mlbam: 592450 }]);
    expect(of("Sal Frelick")).toMatchObject([{ kind: "il-placed", days: 10, teamId: 158 }]);
    expect(of("Oneil Cruz")).toMatchObject([{ kind: "il-transferred", days: 60 }]);
    expect(of("Tomoyuki Sugano")).toMatchObject([{ kind: "il-activated" }]);
    // Off the bereavement list, or "activated" with no list named: not an IL move.
    expect(of("Framber Valdez")).toEqual([]);
    expect(of("Logan Allen").map((e) => e.kind)).toEqual(["called-up"]);
  });

  it("reads send-downs (the big-league club), call-ups, DFAs and releases; trades are left to FODS's roster", () => {
    expect(of("Emiliano Teodo")).toMatchObject([{ kind: "optioned", teamId: 140 }]);
    expect(of("Khristian Curtis")).toMatchObject([{ kind: "called-up", teamId: 134 }]);
    expect(of("Joey Meneses")).toMatchObject([{ kind: "dfa" }]);
    expect(of("Danny Coulombe")).toMatchObject([{ kind: "released" }]);
    expect(of("Aaron Civale")).toEqual([]);
    // Optioned and selected the same day: both kept, in MLB's order.
    expect(of("Bradley Hanner").map((e) => e.kind).sort()).toEqual(["called-up", "optioned"]);
  });

  it("gives each player's latest IL state", () => {
    const il = ilStates(events);
    expect(il.get(592450)).toMatchObject({ on: true, days: 60 });
    expect(il.get(of("Tomoyuki Sugano")[0]!.mlbam)).toMatchObject({ on: false });
    expect(mlbTransactionsUrl("2027-04-01", "2027-04-02")).toBe("https://statsapi.mlb.com/api/v1/transactions?sportId=1&startDate=2027-04-01&endDate=2027-04-02");
    expect(() => parseMlbRosterEvents({})).toThrow(/not an MLB transactions/);
  });

  it("works out the IL as it stands from where MLB has each player, today's moves winning (audit R-12)", () => {
    const ev = (mlbam: number, kind: "il-placed" | "il-activated", date: string, days?: number) => ({ id: mlbam, mlbam, name: String(mlbam), date, kind, ...(days ? { days } : {}), description: `${kind} ${date}` });
    const levels = new Map([
      [1, { level: "il" as const, code: "D60" }], // placed before Opening Day: no move in the window
      [2, { level: "mlb" as const, code: "A" }], // activated long ago
      [3, { level: "minors" as const, code: "MIN" }], // optioned: no IL state
      [4, { level: "il" as const, code: "D15" }], // activated today, the read lags
      [5, { level: "mlb" as const, code: "A" }], // placed today, the read lags
      [6, { level: "il" as const, code: "D10" }], // activated yesterday and placed again: the read wins
    ]);
    const events = [ev(4, "il-activated", "2027-04-02"), ev(5, "il-placed", "2027-04-02", 10), ev(6, "il-activated", "2027-04-01"), ev(7, "il-placed", "2027-04-01", 15)];
    const s = ilStandings(levels, events, "2027-04-02");
    expect(s.get(1)).toEqual({ on: true, days: 60, date: "2027-04-02", description: "MLB's roster has him on the 60-day injured list (D60)" });
    expect(s.get(2)).toMatchObject({ on: false });
    expect(s.has(3)).toBe(false);
    expect(s.get(4)).toMatchObject({ on: false, date: "2027-04-02" });
    expect(s.get(5)).toMatchObject({ on: true, days: 10 });
    expect(s.get(6)).toMatchObject({ on: true, days: 10 });
    expect(s.get(7)).toMatchObject({ on: true, days: 15, date: "2027-04-01" }); // not in the read: the move as it is
    expect(ilStandings(undefined, events, "2027-04-02")).toEqual(ilStates(events));
  });
});

describe("where MLB has a player (Stats API people with roster entries, Dec 16 2026)", () => {
  const where = parseMlbPeople(JSON.parse(readFileSync(resolve(ROOT, "fixtures/baseball/mlb/people-2026-12-16.json"), "utf8")));
  it("reads each player's level from his current entries", () => {
    expect(where.get(606466)).toEqual({ level: "mlb", teamId: 109, code: "A", forty: true }); // Ketel Marte, Arizona
    expect(where.get(669854)).toEqual({ level: "mlb", teamId: 117, code: "A", forty: true }); // Ronel Blanco: winter ball too, Houston decides
    expect(where.get(605540)).toEqual({ level: "none", forty: false }); // Brandon Woodruff: a free agent
    expect(where.get(608385)).toEqual({ level: "none", forty: false }); // Jesse Winker: inactive
    expect(where.get(676572)).toMatchObject({ level: "minors", teamId: 238, forty: false }); // Eric Wagaman, Oklahoma City
    expect(where.get(642520)).toMatchObject({ level: "minors", forty: false }); // Gerson Garabito: winter ball only
  });
  it("an MLB club's IL and its optioned players", () => {
    const one = (code: string) => parseMlbPeople({ people: [{ id: 1, active: true, rosterEntries: [{ isActive: true, isActiveFortyMan: true, team: { id: 147 }, status: { code } }] }] }).get(1)!.level;
    expect([one("A"), one("D15"), one("D60"), one("MIN"), one("RM")]).toEqual(["mlb", "il", "il", "minors", "minors"]);
    expect(mlbPeopleUrl([5, 3, 5])).toBe("https://statsapi.mlb.com/api/v1/people?personIds=3,5&hydrate=rosterEntries&fields=people,id,fullName,active,rosterEntries,isActive,isActiveFortyMan,team,id,status,code");
  });
});
