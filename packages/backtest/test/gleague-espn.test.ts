/**
 * `pnpm gleague:history`'s readers (tools/lib/gleague-espn.ts) on a real ESPN G League box score (game 401078266,
 * Jan 1 2019, Salt Lake City at San Diego; read from Kyle's PC Dec 6 2026 and trimmed to three players and the
 * did-not-plays per team).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CSV_COLUMNS,
  type PlayerSeason,
  addToSeasons,
  parseAthleteBio,
  parseBoxScore,
  parseScoreboard,
  playerSeasonsCsv,
  seasonLabel,
  seasonMonths,
} from "../../../tools/lib/gleague-espn";

const box = JSON.parse(readFileSync(new URL("../../../fixtures/ingest/nba/espn-gleague-summary-401078266.json", import.meta.url), "utf8")) as unknown;

describe("ESPN G League box score", () => {
  const b = parseBoxScore(box);

  it("reads the game and every player who played, by ESPN's column keys", () => {
    expect(b).toMatchObject({ eventId: "401078266", seasonYear: 2019, seasonType: 2, completed: true, dnp: 6 });
    expect(b.lines.map((l) => l.athleteId)).toEqual(["4065673", "3074787", "2990983", "3136479", "3059306", "3059276"]);
    expect(b.lines[0]).toEqual({
      athleteId: "4065673",
      name: "Tony Bradley",
      teamId: "19",
      team: "SLC",
      min: 32,
      pts: 16,
      reb: 8,
      ast: 0,
      stl: 0,
      blk: 1,
      tov: 2,
      fgm: 7,
      fga: 14,
      fg3m: 1,
      fg3a: 3,
      ftm: 1,
      fta: 2,
    });
  });

  it("leaves out did-not-play rows, even with ESPN's active flag false on a player who played", () => {
    expect(b.lines.some((l) => l.name === "Willie Reed")).toBe(false);
    expect(b.lines.find((l) => l.name === "Tony Bradley")).toBeDefined();
  });

  it("counts a game only when something happened, and lists a player without an ESPN id instead of stopping", () => {
    const zeros = ["0", "0-0", "0-0", "0-0", "0", "0", "0", "0", "0", "0", "0", "0", "0"];
    const more = structuredClone(box) as { boxscore: { players: { statistics: { athletes: unknown[] }[] }[] } };
    more.boxscore.players[0]!.statistics[0]!.athletes.push(
      // Benched but not flagged: didNotPlay false, "--" minutes, zeros (296 of the first 682 games had such a row).
      { athlete: { id: "9001", displayName: "Bench Rider" }, didNotPlay: false, stats: ["--", ...zeros] },
      // The row that stopped the first run (game 401164621, Nov 8 2019, Austin): no id, nothing happened.
      { active: false, athlete: { links: [], shortName: "Nielsen" }, starter: false, didNotPlay: false, ejected: false, stats: ["--", ...zeros] },
      // No id but he played: left out of every season, listed.
      { athlete: { shortName: "Ghost" }, didNotPlay: false, stats: ["5", "2", "1-2", "0-0", "0-0", "1", "0", "0", "0", "0", "0", "1", "1", "+2"] },
      // No minutes recorded but a basket: a game, 0 minutes.
      { athlete: { id: "9002", displayName: "Quick Two" }, didNotPlay: false, stats: ["--", "2", "1-1", "0-0", "0-0", "0", "0", "0", "0", "0", "0", "0", "0", "0"] },
    );
    const m = parseBoxScore(more);
    expect(m.dnp).toBe(8);
    expect(m.lines.map((l) => l.athleteId)).not.toContain("9001");
    expect(m.lines.find((l) => l.athleteId === "9002")).toMatchObject({ min: 0, pts: 2, fgm: 1, fga: 1 });
    expect(m.unidentified).toEqual([{ team: "SLC", name: "Ghost", min: 5, pts: 2 }]);
  });

  it("finds the columns by key, not position, and stops on a box without one", () => {
    const shuffled = structuredClone(box) as { boxscore: { players: { statistics: { keys: string[]; athletes: { stats: string[] }[] }[] }[] } };
    for (const t of shuffled.boxscore.players) {
      const g = t.statistics[0]!;
      g.keys = [...g.keys].reverse();
      for (const a of g.athletes) a.stats = [...a.stats].reverse();
    }
    expect(parseBoxScore(shuffled).lines).toEqual(b.lines);
    const broken = structuredClone(box) as typeof shuffled;
    broken.boxscore.players[0]!.statistics[0]!.keys = broken.boxscore.players[0]!.statistics[0]!.keys.filter((k) => k !== "assists");
    expect(() => parseBoxScore(broken)).toThrow(/no "assists" column/);
  });
});

describe("ESPN G League player seasons", () => {
  it("sums regular-season and Showcase Cup games, never the playoffs", () => {
    const seasons = new Map<string, PlayerSeason>();
    const reg = parseBoxScore(box);
    addToSeasons(seasons, reg);
    addToSeasons(seasons, { ...reg, eventId: "x", seasonType: 5 });
    addToSeasons(seasons, { ...reg, eventId: "y", seasonType: 3 });
    const p = seasons.get("2019|4065673")!;
    expect(p).toMatchObject({ games: 2, gamesRegular: 1, gamesCup: 1, min: 64, pts: 32, fga: 28, teams: ["SLC"] });
  });

  it("writes one CSV row per player season with the date of birth and height from ESPN's athlete record", () => {
    const seasons = new Map<string, PlayerSeason>();
    addToSeasons(seasons, parseBoxScore(box));
    const bios = new Map([
      ["4065673", parseAthleteBio({ id: "4065673", fullName: "Tony Bradley", dateOfBirth: "1998-01-08T08:00Z", height: 82 })],
      ["2990983", parseAthleteBio({ id: "2990983", fullName: "Isaiah Cousins", dateOfBirth: "1994-03-13T08:00Z", height: 77 })],
    ]);
    const lines = playerSeasonsCsv(seasons.values(), bios).trimEnd().split("\n");
    expect(lines[0]).toBe(CSV_COLUMNS.join(","));
    expect(lines).toHaveLength(7);
    expect(lines[1]).toBe("2018-19,2019,2990983,Isaiah Cousins,1994-03-13,77,1,1,0,32,11,7,8,0,0,3,5,17,1,7,0,0,SLC");
    expect(lines.find((l) => l.includes(",4065673,"))).toBe("2018-19,2019,4065673,Tony Bradley,1998-01-08,82,1,1,0,32,16,8,0,0,1,2,7,14,1,3,1,2,SLC");
    // No athlete record: the date of birth and height stay empty, the box score's name is kept.
    expect(lines.find((l) => l.includes(",3074787,"))).toBe("2018-19,2019,3074787,Jairus Lyles,,,1,1,0,25,9,0,1,0,0,2,2,9,1,5,4,4,SLC");
  });

  it("quotes a name with a comma", () => {
    const seasons = new Map<string, PlayerSeason>();
    addToSeasons(seasons, parseBoxScore(box));
    const bios = new Map([["4065673", parseAthleteBio({ id: "4065673", fullName: 'Bradley, "TB" Tony', dateOfBirth: "", height: 0 })]]);
    expect(playerSeasonsCsv(seasons.values(), bios)).toContain(',"Bradley, ""TB"" Tony",,,');
  });
});

describe("ESPN G League scoreboard and seasons", () => {
  it("reads a month's games with their season and type", () => {
    const evs = parseScoreboard({
      events: [
        { id: "401481867", date: "2023-01-15T20:00Z", season: { year: 2023, type: 2 }, status: { type: { completed: true, name: "STATUS_FINAL" } } },
        { id: "1", date: "2022-11-05T02:00Z", season: { year: 2023, type: 5 }, status: { type: { completed: false, name: "STATUS_POSTPONED" } } },
      ],
    });
    expect(evs).toEqual([
      { id: "401481867", date: "2023-01-15T20:00Z", seasonYear: 2023, seasonType: 2, completed: true, status: "STATUS_FINAL" },
      { id: "1", date: "2022-11-05T02:00Z", seasonYear: 2023, seasonType: 5, completed: false, status: "STATUS_POSTPONED" },
    ]);
    expect(() => parseScoreboard({})).toThrow(/no events/);
  });

  it("names seasons by ESPN's end year and reads October to April", () => {
    expect(seasonLabel(2019)).toBe("2018-19");
    expect(seasonLabel(2021)).toBe("2020-21");
    expect(seasonMonths(2023)).toEqual(["202210", "202211", "202212", "202301", "202302", "202303", "202304"]);
  });

  it("reads a birth date as ESPN's day, whatever the hour, and no date as empty", () => {
    expect(parseAthleteBio({ id: 1, fullName: "A", dateOfBirth: "2002-08-14T07:00Z", height: 78 })).toEqual({ id: "1", name: "A", dateOfBirth: "2002-08-14", heightIn: 78 });
    expect(parseAthleteBio({ id: 2, displayName: "B" })).toEqual({ id: "2", name: "B", dateOfBirth: "", heightIn: undefined });
  });
});
