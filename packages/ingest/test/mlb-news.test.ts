import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ESPN_MLB_INJURIES,
  MLB_LEVELS,
  mlbAllTransactionsUrl,
  mlbClubsUrl,
  mlbPeopleSearchUrl,
  mlbPitchingLogsUrl,
  mlbScheduleRangeUrl,
  parseEspnMlbInjuries,
  parseMlbClubs,
  parseMlbPeopleSearch,
  parseMlbPitchingLogs,
  parseMlbScheduleRange,
  parseMlbTransactions,
  SOURCES,
} from "../src";

const ROOT = resolve(import.meta.dirname, "../../..");
const fixture = (name: string) => JSON.parse(readFileSync(resolve(ROOT, "fixtures/baseball/mlb", name), "utf8"));

describe("MLB transactions at every level (Jul 10-11 2026)", () => {
  const rows = parseMlbTransactions(fixture("news-transactions-2026-07-10.json"));

  it("keeps one row per player and move, leaves out rows with no player, oldest first", () => {
    expect(rows.length).toBe(468 - 7);
    expect(rows.every((r, i) => i === 0 || rows[i - 1]!.date <= r.date)).toBe(true);
    // A trade lists each player on his own row under one id, each with his own direction.
    const trade = rows.filter((r) => r.id === 926870);
    expect(new Map(trade.map((r) => [r.name, [r.fromTeam?.id, r.toTeam?.id]]))).toEqual(
      new Map([
        ["Brandon Eisert", [145, 134]],
        ["Jaden Woods", [134, 145]],
        ["Jacob Gonzalez", [145, 134]],
      ]),
    );
  });

  it("keeps the announced day and the effective day apart (a retroactive IL placement, a later 60-day transfer)", () => {
    const mclain = rows.find((r) => r.id === 926706)!;
    expect(mclain).toMatchObject({ mlbam: 680574, date: "2026-07-10", effectiveDate: "2026-07-08", code: "SC", toTeam: { id: 113 } });
    expect(mclain.description).toBe("Cincinnati Reds placed 2B Matt McLain on the 10-day injured list retroactive to July 8, 2026. Left calf strain.");
    const beeks = rows.find((r) => r.id === 929734)!;
    expect(beeks.date).toBe("2026-07-10");
    expect(beeks.effectiveDate).toBe("2026-07-21");
  });

  it("refuses an answer that is not the transactions list", () => {
    expect(() => parseMlbTransactions({ message: "nope" })).toThrow(/not an MLB transactions answer/);
  });

  it("asks for every level and trims the fields", () => {
    const url = mlbAllTransactionsUrl("2026-07-08", "2026-07-11");
    expect(url).toContain("startDate=2026-07-08&endDate=2026-07-11");
    expect(url).not.toContain("sportId");
    expect(url).toContain("fields=transactions,id,person");
  });
});

describe("MLB's clubs and their levels (2026)", () => {
  const clubs = parseMlbClubs(fixture("news-clubs-2026.json"));

  it("reads all 231 affiliated clubs with each one's MLB organization", () => {
    expect(clubs.size).toBe(231);
    expect(clubs.get(144)).toEqual({ id: 144, name: "Atlanta Braves", abbr: "ATL", sportId: 1, orgId: 144 });
    expect(clubs.get(431)).toEqual({ id: 431, name: "Gwinnett Stripers", abbr: "GWN", sportId: 11, orgId: 144 });
    expect(clubs.get(247)?.sportId).toBe(12);
    expect([...clubs.values()].filter((c) => c.sportId === 1)).toHaveLength(30);
    expect(MLB_LEVELS[11]!.label).toBe("Triple-A");
    expect(mlbClubsUrl(2027)).toContain("sportIds=1,11,12,13,14,16&season=2027");
  });
});

describe("pitchers' MLB game logs (Jun 20 - Jul 14 2026)", () => {
  const logs = parseMlbPitchingLogs(fixture("news-pitching-logs-2026-07.json"));

  it("lists each appearance with start, save, hold and finish", () => {
    const sale = logs.get(519242)!;
    expect(sale.map((a) => a.date)).toEqual(["2026-06-20", "2026-06-28", "2026-07-04", "2026-07-10"]);
    expect(sale.every((a) => a.started && a.teamId === 144)).toBe(true);
    expect(sale[3]!.outs).toBe(9);
    const duran = logs.get(661395)!;
    expect(duran).toHaveLength(9);
    expect(duran.every((a) => !a.started)).toBe(true);
    expect(duran[2]).toMatchObject({ date: "2026-06-24", saves: 1, finished: true });
  });

  it("leaves out another level's split and asks for many pitchers in one request", () => {
    const one = parseMlbPitchingLogs({ people: [{ id: 1, stats: [{ splits: [{ date: "2026-07-01", sport: { id: 11 }, stat: { gamesPitched: 1, gamesStarted: 1 } }, { date: "2026-07-02", sport: { id: 1 }, stat: { gamesPitched: 1, saves: 1, gamesFinished: 1, outs: 3 } }] }] }] });
    expect(one.get(1)).toEqual([{ date: "2026-07-02", started: false, saves: 1, holds: 0, finished: true, outs: 3 }]);
    expect(mlbPitchingLogsUrl([5, 3, 5, -1], "2026-07-01", "2026-07-14")).toContain("personIds=3,5&hydrate=stats(group=[pitching],type=[gameLog],startDate=2026-07-01,endDate=2026-07-14)");
  });
});

describe("games over a window with lineups (Jul 1-14 2026)", () => {
  const games = parseMlbScheduleRange(fixture("news-schedule-2026-07-01.json"));

  it("reads every day's games in order, with posted lineups on final games", () => {
    expect(games).toHaveLength(164);
    expect(games.every((g, i) => i === 0 || games[i - 1]!.officialDate <= g.officialDate)).toBe(true);
    const final = games.filter((g) => g.status === "final");
    expect(final.filter((g) => g.home.lineup?.length === 9 && g.away.lineup?.length === 9).length / final.length).toBeGreaterThan(0.95);
    expect(mlbScheduleRangeUrl("2026-07-01", "2026-07-14")).toContain("startDate=2026-07-01&endDate=2026-07-14&gameType=R&hydrate=lineups,probablePitcher");
  });
});

describe("a name search", () => {
  it("returns every hit with its club and organization", () => {
    const hits = parseMlbPeopleSearch(fixture("news-search-max-muncy.json"));
    expect(hits).toEqual([
      { id: 571970, fullName: "Max Muncy", birthDate: "1990-08-25", active: true, clubId: 119, orgId: 119 },
      { id: 691777, fullName: "Max Muncy", birthDate: "2002-08-25", active: true, clubId: 133, orgId: 133 },
    ]);
    expect(mlbPeopleSearchUrl("Zander Mueth")).toContain("names=Zander%20Mueth&hydrate=currentTeam");
  });
});

describe("ESPN's MLB injury list (Dec 16 2026)", () => {
  const rows = parseEspnMlbInjuries(fixture("news-espn-injuries-2026-12-16.json"))!;

  it("reads every player once with status, injury, expected return and notes", () => {
    expect(rows).toHaveLength(149);
    const laureano = rows.find((r) => r.name === "Ramon Laureano")!;
    expect(laureano.status).toBe("Out");
    expect(laureano.returnDate).toMatch(/^2027-/);
    expect(laureano.comment).toContain("Phillies");
    expect(laureano.date).toBe("2026-12-01T15:03:00.000Z");
    const muncy = rows.find((r) => r.name === "Max Muncy")!;
    expect(muncy.team).toBe("ATH");
    expect(muncy.athleteId).toBe("4872686");
    expect(muncy.injury).toMatch(/knee/i);
  });

  it("says undefined when the answer is not the list, and skips odd entries", () => {
    expect(parseEspnMlbInjuries({ error: "blocked" })).toBeUndefined();
    expect(parseEspnMlbInjuries({ injuries: [{ injuries: [{ athlete: { displayName: "No Date" } }, { date: "2026-12-01T00:00Z", athlete: { displayName: "A B", links: [{ href: "https://www.espn.com/mlb/player/_/id/12/a-b" }] }, status: "Day-To-Day", details: { side: "Not Specified", type: "Back" } }] }] })).toEqual([
      { athleteId: "12", name: "A B", status: "Day-To-Day", date: "2026-12-01T00:00:00.000Z", injury: "Back" },
    ]);
  });

  it("says the injury once when ESPN repeats it as type and detail (Jared Young, Dec 22 2026)", () => {
    const one = (details: Record<string, string>) => parseEspnMlbInjuries({ injuries: [{ injuries: [{ date: "2026-10-23T20:56Z", athlete: { id: "41575", displayName: "Jared Young" }, status: "Out", details }] }] })![0]!.injury;
    expect(one({ type: "Concussion", detail: "Concussion" })).toBe("Concussion");
    expect(one({ side: "Right", type: "Hip", detail: "Surgery" })).toBe("Right Hip Surgery");
    expect(one({ side: "Not Specified", type: "Elbow", detail: "elbow" })).toBe("Elbow");
  });

  it("is a source with its terms", () => {
    const s = SOURCES.espnMlbInjuriesLive;
    expect(s.url({ season: 2027 })).toBe(ESPN_MLB_INJURIES);
    expect(s.terms).toMatch(/Yes, add ESPN's notes/);
  });
});
