/**
 * The NBA readers on sportsdataverse's real files of Oct 20-21 2026 (fixtures/ingest/nba), and the name match
 * from the Hawks' real FODS roster (fixtures/hawks/fods) to ESPN ids.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseLineupPage } from "@fa/connector-fods";
import { requireRuleset } from "@fa/rules";
import { scoreStatLine } from "@fa/scoring";
import {
  easternDay,
  gamesOn,
  knownTipoff,
  latestNbaDepth,
  latestNbaInjuries,
  matchNbaNames,
  normalizeNbaName,
  normalizeNbaTeam,
  parseCsv,
  parseNbaDepthCharts,
  ESPN_INJURIES_PAGE_SCRIPT,
  espnPageDate,
  parseEspnInjuriesPage,
  parseEspnLiveInjuries,
  parseNbaInjuries,
  parseNbaPlayerBox,
  parseNbaRosters,
  parseNbaSchedule,
  parseParquet,
  parquetColumnRows,
  SOURCES,
} from "../src/index";

const fx = (name: string) => readFileSync(new URL(`../../../fixtures/ingest/nba/${name}`, import.meta.url), "utf8");
const fxBytes = (name: string) => new Uint8Array(readFileSync(new URL(`../../../fixtures/ingest/nba/${name}`, import.meta.url)));

describe("team codes", () => {
  it("folds every source's spelling to the canonical code", () => {
    expect(normalizeNbaTeam("GS")).toBe("GSW");
    expect(normalizeNbaTeam("UTAH")).toBe("UTA");
    expect(normalizeNbaTeam("WSH")).toBe("WAS");
    expect(normalizeNbaTeam("NY")).toBe("NYK");
    expect(normalizeNbaTeam("SA")).toBe("SAS");
    expect(normalizeNbaTeam("NO")).toBe("NOP");
    expect(normalizeNbaTeam("sas")).toBe("SAS");
    expect(normalizeNbaTeam("TBD")).toBeUndefined();
  });
});

describe("schedule", () => {
  const games = parseNbaSchedule(parseCsv(fx("schedule-2027-oct20-nov02.csv")));
  it("reads the opening fortnight with Eastern days and tip-off instants, skipping TBD rows", () => {
    expect(games.length).toBe(107);
    expect(games.every((g) => g.seasonType === 2)).toBe(true);
    const opener = games.find((g) => g.gameDate === "2026-10-20" && g.home === "NYK");
    // The file was refreshed the morning after opening night, so the opener is already final.
    expect(opener).toMatchObject({ away: "PHI", completed: true, homeScore: 100, awayScore: 106 });
    expect(games.filter((g) => g.gameDate === "2026-10-20").map((g) => `${g.away}@${g.home}`)).toEqual(["BOS@DET", "PHI@NYK", "OKC@SAS"]);
    expect(opener!.tipoff.toISOString()).toBe("2026-10-20T23:00:00.000Z"); // 7 PM EDT
    expect(games.some((g) => g.home === "GSW" || g.away === "GSW")).toBe(true);
  });
  it("lists who plays on a day", () => {
    const day = gamesOn(games, "2026-10-21");
    expect(day.games.length).toBeGreaterThan(5);
    expect(day.teams.get("LAL")).toBeInstanceOf(Date);
    expect(day.teams.has("NYK")).toBe(false);
    expect(easternDay(new Date("2026-10-21T01:30:00Z"))).toBe("2026-10-20"); // 9:30 PM EDT the night before
    expect(day.timeUnknown.size).toBe(0);
    expect(knownTipoff(day, "LAL")).toEqual(day.teams.get("LAL"));
  });
  it("a game with real teams and no time yet (time_valid false, midnight Eastern) has no known tip-off (audit BUG-117)", () => {
    const rows = [
      { id: "1", date: "2026-12-25T05:00Z", time_valid: "false", game_date: "2026-12-25", home_abbreviation: "ATL", away_abbreviation: "BOS", season_type: "2", status_type_completed: "false" },
      { id: "2", date: "2026-12-26T00:30Z", time_valid: "true", game_date: "2026-12-25", home_abbreviation: "NYK", away_abbreviation: "LAL", season_type: "2", status_type_completed: "false" },
    ];
    const tbd = parseNbaSchedule(rows);
    expect(tbd.find((g) => g.id === "1")!.timeValid).toBe(false);
    expect(tbd.find((g) => g.id === "2")!.timeValid).toBeUndefined();
    const day = gamesOn(tbd, "2026-12-25");
    // He plays that day, but at noon ET the placeholder instant is not a tip-off: the game has not "started".
    expect(day.teams.has("ATL")).toBe(true);
    expect([...day.timeUnknown].sort()).toEqual(["ATL", "BOS"]);
    const noonEt = new Date("2026-12-25T17:00:00Z");
    expect(day.teams.get("ATL")!.getTime()).toBeLessThan(noonEt.getTime());
    expect(knownTipoff(day, "ATL")).toBeUndefined();
    expect(knownTipoff(day, "NYK")).toEqual(new Date("2026-12-26T00:30:00Z"));
    expect(knownTipoff(day, undefined)).toBeUndefined();
  });
  it("a postponed or cancelled game is no game: dropped, the status of the others carried (audit BUG-212)", () => {
    const row = (id: string, home: string, away: string, status: string) => ({ id, date: "2026-12-26T00:30Z", game_date: "2026-12-25", home_abbreviation: home, away_abbreviation: away, season_type: "2", status_type_name: status, status_type_completed: "false" });
    const parsed = parseNbaSchedule([row("1", "ATL", "BOS", "STATUS_POSTPONED"), row("2", "NYK", "LAL", "STATUS_SCHEDULED"), row("3", "MIA", "ORL", "STATUS_CANCELED"), row("4", "DEN", "UTA", "STATUS_CANCELLED"), { ...row("5", "PHX", "SAC", ""), status_type_name: undefined }]);
    expect(parsed.map((g) => [g.id, g.status])).toEqual([
      ["2", "STATUS_SCHEDULED"],
      ["5", undefined],
    ]);
    const day = gamesOn(parsed, "2026-12-25");
    expect(day.teams.has("ATL")).toBe(false);
    expect(day.teams.has("MIA")).toBe(false);
    expect(day.teams.has("NYK")).toBe(true);
    // The fixture's file: every game scheduled or final, so nothing is dropped from it.
    expect(new Set(games.map((g) => g.status))).toEqual(new Set(["STATUS_SCHEDULED", "STATUS_FINAL"]));
  });
});

describe("player box scores", () => {
  const lines = parseNbaPlayerBox(parseCsv(fx("player-box-2027-2026-10-20.csv")));
  it("reads opening night with canonical stat keys", () => {
    expect(lines.length).toBeGreaterThan(50);
    const pg = lines.find((l) => l.name === "Paul George");
    expect(pg).toMatchObject({ team: "BOS", opponent: "DET", home: false, starter: true, dnp: false, gameDate: "2026-10-20" });
    expect(pg!.stats).toMatchObject({ min: 31, pts: 38, reb: 5, ast: 3, stl: 5, blk: 0, tov: 3, fgm: 12, fga: 21, fg3m: 7, fg3a: 12, ftm: 7, fta: 8, plus_minus: 9 });
    const dnp = lines.filter((l) => l.dnp);
    expect(dnp.every((l) => l.reason && l.stats.min === 0)).toBe(true);
    expect(pg!.stats).toMatchObject({ fg_miss: 9, ft_miss: 1 });
  });
  it("drops the All-Star events, filed as regular-season games between teams that are not NBA teams (audit BUG-079)", () => {
    const row = (over: Record<string, string>) => ({
      game_id: "1", athlete_id: "7", athlete_display_name: "An All-Star", season: "2026", season_type: "2", game_date: "2026-02-15",
      team_id: "13", team_abbreviation: "LAL", opponent_team_id: "5", opponent_team_abbreviation: "CLE", minutes: "30", points: "20", ...over,
    });
    const parsed = parseNbaPlayerBox([
      row({}),
      row({ game_id: "2", team_id: "132374", team_abbreviation: "STARS", opponent_team_id: "132375", opponent_team_abbreviation: "WORLD", minutes: "8" }),
      row({ game_id: "3", team_id: "", team_abbreviation: "EAST", opponent_team_id: "", opponent_team_abbreviation: "WEST", minutes: "12" }),
    ]);
    expect(parsed.map((g) => g.gameId)).toEqual(["1"]);
    expect(parsed[0]).toMatchObject({ team: "LAL", opponent: "CLE" });
  });
  it("scores a line under the Hawks ruleset (Fantrax's live values)", () => {
    const ruleset = requireRuleset(JSON.parse(readFileSync(new URL("../../../leagues/hawks/ruleset.v1.json", import.meta.url), "utf8")));
    const pg = lines.find((l) => l.name === "Paul George")!;
    // 38 pts + 3 ast + 5 dreb + 0 oreb + 5 stl x 1.5 + 0 blk + 7 3PM x 0.5 + 7 FTM x 0.5 - 9 FG missed x 0.75 - 1 FT missed x 0.5 - 3 TO
    expect(scoreStatLine(ruleset, "F", pg.stats).total).toBe(50.25);
  });
});

describe("injuries and depth charts (parquet)", () => {
  it("reads the daily injury snapshots and picks the newest", async () => {
    const rows = parseNbaInjuries(await parseParquet(fxBytes("injuries-2027-2026-10-20.parquet")));
    expect(rows.length).toBe(3631);
    const latest = latestNbaInjuries(rows);
    expect(latest.asOf).toBe("2026-10-20");
    expect(latest.byAthlete.size).toBeGreaterThan(40);
    const kon = latest.byAthlete.get("5061575");
    expect(kon).toMatchObject({ name: "Kon Knueppel", team: "CHA", status: "Day-To-Day", fantasyStatus: "GTD", returnDate: "2026-10-21", injury: "Left Hamstring" });
    // Two rows carry no fantasy status, both "Day-To-Day": read as GTD from the label, as on the live list (audit BUG-082).
    expect(rows.filter((r) => r.status === "Day-To-Day").every((r) => r.fantasyStatus === "GTD")).toBe(true);
    expect(new Set(rows.map((r) => r.fantasyStatus))).toEqual(new Set(["OUT", "GTD", "OFS"]));
  });
  it("reads only the named columns, raw, with the same values as the whole file (the watch list's lean read)", async () => {
    const bytes = fxBytes("depthcharts-2027-2026-10-20.parquet");
    const whole = await parseParquet(bytes);
    const names = Object.keys(whole[0]!).slice(0, 3);
    const read = await parquetColumnRows(bytes, [...names, "no_such_column"]);
    expect(read.length).toBe(whole.length);
    // parseParquet's own conversion: every value a string, null as undefined.
    const asParsed = (v: unknown) => (v === null || v === undefined ? undefined : v instanceof Date ? v.toISOString() : String(v));
    let i = 0;
    for (const row of read.rows()) {
      expect(Object.keys(row).sort()).toEqual([...names].sort());
      for (const n of names) expect(asParsed(row[n])).toBe(whole[i]![n]);
      i++;
    }
    expect(i).toBe(whole.length);
    // Walked twice, the same rows.
    expect([...read.rows()].length).toBe(whole.length);
  });
  it("reads the depth charts and each player's best rank", async () => {
    const rows = parseNbaDepthCharts(await parseParquet(fxBytes("depthcharts-2027-2026-10-20.parquet")));
    expect(rows.length).toBe(41990);
    const latest = latestNbaDepth(rows);
    expect(latest.asOf).toBe("2026-10-20");
    const hawks = [...latest.byAthlete.values()].filter((d) => d.team === "ATL");
    expect(hawks.length).toBeGreaterThan(10);
    expect(hawks.filter((d) => d.rank === 1).length).toBe(5);
  });
});

describe("rosters and the FODS name match", () => {
  const roster = parseNbaRosters(parseCsv(fx("rosters-2027-sample.csv")));
  it("reads ESPN's player universe", () => {
    expect(roster.length).toBe(193);
    expect(roster.find((p) => p.name === "Dyson Daniels")).toMatchObject({ athleteId: "4869342", team: "ATL", position: "G", status: "Active" });
    expect(normalizeNbaName("Bogdan Bogdanović")).toBe("bogdan bogdanovic");
    expect(normalizeNbaName("Gary Trent Jr.")).toBe("gary trent");
    // Letters NFD does not split (audit, Nov 24): folded as ASCII sources write them.
    expect(normalizeNbaName("Nikola Đurišić")).toBe("nikola durisic");
    expect(normalizeNbaName("Ömer Aşık")).toBe("omer asik");
    expect(normalizeNbaName("Michał Sokołowski")).toBe("michal sokolowski");
    expect(normalizeNbaName("Søren Øvergaard")).toBe("soren overgaard");
  });
  it("matches the Hawks' FODS roster names to ESPN ids where the sample covers them", () => {
    const html = readFileSync(new URL("../../../fixtures/hawks/fods/lineup-2026-10-20.html", import.meta.url), "utf8");
    const names = parseLineupPage(html).roster.map((p) => p.name);
    const matches = matchNbaNames(names, roster);
    const unique = matches.filter((m) => m.via === "unique");
    expect(unique.length).toBeGreaterThanOrEqual(3); // the sample holds 11 teams; the full file covers the league
    expect(matches.find((m) => m.name === "Nikola Topic")).toMatchObject({ via: "unique" }); // OKC, spelled Topić by ESPN
    expect(matches.every((m) => m.via !== "ambiguous")).toBe(true);
    expect(matches.find((m) => m.name === "Cameron Thomas")!.via).toBe("none"); // unsigned on Oct 21: on no ESPN roster
    const aliases = JSON.parse(readFileSync(new URL("../../../leagues/hawks/name-aliases.json", import.meta.url), "utf8")).aliases as Record<string, string>;
    // Kyle confirmed Thomas Oct 28 2026; Claxton and Holland Nov 19 2026 (audit BUG-155: both valued at 0 on the map).
    expect(aliases).toEqual({ "Cameron Thomas": "Cam Thomas", "Nicolas Claxton": "Nic Claxton", "Ron Holland": "Ronald Holland II" });
    const espn = [
      { athleteId: "4278067", name: "Nic Claxton", team: "CHI", position: "C", status: "Active" },
      { athleteId: "4683771", name: "Ronald Holland II", team: "DET", position: "F", status: "Active" },
    ] as unknown as typeof roster;
    expect(matchNbaNames(["Nicolas Claxton", "Ron Holland"], espn, { aliases }).map((m) => [m.via, m.athleteId])).toEqual([["unique", "4278067"], ["unique", "4683771"]]);
    const withAlias = matchNbaNames(["D. Daniels (FODS spelling)"], roster, { aliases: { "D. Daniels (FODS spelling)": "Dyson Daniels" } });
    expect(withAlias[0]).toMatchObject({ via: "unique", athleteId: "4869342" });
  });
});

describe("sources", () => {
  it("names the NBA sources with their terms and season-keyed urls", () => {
    expect(SOURCES.sdvNbaSchedule.url({ season: 2027 })).toMatch(/nba_schedule_2027\.csv$/);
    expect(SOURCES.sdvNbaInjuries.url({ season: 2027 })).toMatch(/injuries_2027\.parquet$/);
    expect(SOURCES.sdvNbaPlayerBox.terms).toMatch(/CC-BY-4\.0/);
    expect(SOURCES.sleeperNbaPlayers.url({ season: 2027 })).toBe("https://api.sleeper.app/v1/players/nba");
  });
});

describe("ESPN's live injury list", () => {
  const fetchedAt = new Date("2026-10-24T22:00:00Z");
  const doc = {
    timestamp: "2026-10-24T22:00:00Z",
    injuries: [
      {
        id: "1",
        displayName: "Atlanta Hawks",
        injuries: [
          { date: "2026-10-24T21:12Z", status: "Out", athlete: { id: "4431680", displayName: "A Player", position: { abbreviation: "C" } }, details: { fantasyStatus: { abbreviation: "OUT" }, type: "Knee", side: "Left", returnDate: "2026-10-30" }, shortComment: "Ruled out" },
          // No id field: the id from the athlete's link.
          { date: "2026-10-24T18:00Z", status: "Day-To-Day", athlete: { displayName: "B Player", links: [{ href: "https://www.espn.com/nba/player/_/id/3146557/b-player" }] }, details: { type: "Ankle" } },
          { date: "2026-10-24T18:00Z", status: "Out", athlete: { displayName: "No Id" } },
        ],
      },
    ],
  };
  it("reads each player with ESPN's update time; the id from athlete.id or the link; the status from fantasyStatus or the label", () => {
    const rows = parseEspnLiveInjuries(doc, fetchedAt)!;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ athleteId: "4431680", fantasyStatus: "OUT", injury: "Left Knee", returnDate: "2026-10-30", asOf: "2026-10-24", team: "ATL" });
    expect(rows[0]!.updatedAt).toEqual(new Date("2026-10-24T21:12:00Z"));
    expect(rows[1]).toMatchObject({ athleteId: "3146557", fantasyStatus: "GTD", status: "Day-To-Day" });
  });
  it("a Day-To-Day row with no fantasy status is GTD in the daily file as on the live list (audit BUG-082)", () => {
    const daily = parseNbaInjuries([
      { as_of_date: "2026-10-24", athlete_id: "3146557", athlete_display_name: "B Player", status: "Day-To-Day" },
      { as_of_date: "2026-10-24", athlete_id: "1", athlete_display_name: "Out GTD", status: "Out", detail_fantasy_status: "GTD" },
      { as_of_date: "2026-10-24", athlete_id: "2", athlete_display_name: "Odd", status: "Probable" },
    ]);
    const live = parseEspnLiveInjuries(doc, fetchedAt)!;
    expect(daily[0]!.fantasyStatus).toBe("GTD");
    expect(live.find((r) => r.athleteId === "3146557")!.fantasyStatus).toBe(daily[0]!.fantasyStatus);
    // The fantasy status still wins over the label (the data says it is the better signal), and an unknown label stays unknown.
    expect(daily[1]!.fantasyStatus).toBe("GTD");
    expect(daily[2]!.fantasyStatus).toBe("unknown");
  });
  it("an answer in another shape, or with nobody on it, is not used (the daily file stands)", () => {
    expect(parseEspnLiveInjuries({ items: [] }, fetchedAt)).toBeUndefined();
    expect(parseEspnLiveInjuries({ injuries: [{ id: "1", injuries: [] }] }, fetchedAt)).toBeUndefined();
    expect(parseEspnLiveInjuries("<html>", fetchedAt)).toBeUndefined();
  });
  it("odd entries never throw (audit BUG-168): a numeric return date, null or non-object entries and teams, a numeric link", () => {
    const odd = {
      injuries: [
        null,
        7,
        {
          id: "1",
          injuries: [
            null,
            "x",
            42,
            { date: "2026-10-24T21:12Z", status: "Out", athlete: { id: "9", displayName: "Numeric Date" }, details: { fantasyStatus: { abbreviation: "OUT" }, returnDate: 20261201 } },
            { date: "2026-10-24T21:12Z", status: "Out", athlete: { displayName: "Odd Link", links: [{ href: 5 }, null, { href: "https://www.espn.com/nba/player/_/id/77/x" }] }, details: null },
            { status: "Day-To-Day", athlete: null, details: "n/a" },
          ],
        },
      ],
    };
    const rows = parseEspnLiveInjuries(odd, fetchedAt)!;
    expect(rows.map((r) => r.athleteId)).toEqual(["9", "77"]);
    expect(rows[0]).toMatchObject({ fantasyStatus: "OUT", returnDate: undefined });
    expect(rows[1]).toMatchObject({ fantasyStatus: "OUT", asOf: "2026-10-24" });
  });
});


describe("ESPN's injuries page (the last route, Dec 3 2026)", () => {
  const fetchedAt = new Date("2026-12-03T23:00:00Z");
  const player = (id: string, name: string) => ({ text: name, href: `https://www.espn.com/nba/player/_/id/${id}/${name.toLowerCase().replace(/ /g, "-")}` });
  const head = ["NAME", "POS", "EST. RETURN DATE", "STATUS", "COMMENT"];
  it("reads each team's table by its header: id from the link, status, return date, the comment's day and injury", () => {
    const read = {
      url: "https://www.espn.com/nba/injuries",
      tables: [
        {
          team: "Atlanta Hawks",
          teamHref: "https://www.espn.com/nba/team/_/name/atl/atlanta-hawks",
          head,
          rows: [
            [player("4277905", "Trae Young"), { text: "PG" }, { text: "Dec 5" }, { text: "Out" }, { text: "Dec 2: Young (right calf) won't play Wednesday against the Magic." }],
            [player("4065648", "Jalen Johnson"), { text: "F" }, { text: "Dec 4" }, { text: "Day-To-Day" }, { text: "Dec 3: Johnson is questionable for Thursday's game." }],
          ],
        },
        { team: "Golden State Warriors", teamHref: "https://www.espn.com/nba/team/_/name/gs/golden-state-warriors", head, rows: [[player("6589", "Late Season"), { text: "G" }, { text: "Jan 10" }, { text: "Out For Season" }, { text: "" }]] },
      ],
    };
    const rows = parseEspnInjuriesPage(read, fetchedAt)!;
    expect(rows).toHaveLength(3);
    expect(rows[0]).toEqual({ asOf: "2026-12-02", athleteId: "4277905", name: "Trae Young", team: "ATL", position: "PG", status: "Out", fantasyStatus: "OUT", returnDate: "2026-12-05", injury: "Right calf", comment: "Dec 2: Young (right calf) won't play Wednesday against the Magic." });
    expect(rows[1]).toMatchObject({ athleteId: "4065648", fantasyStatus: "GTD", asOf: "2026-12-03", injury: undefined });
    // No time on the page: never newer than a Fantrax tag with one.
    expect(rows[1]!.updatedAt).toBeUndefined();
    // A January return read in December is next year's; no comment: the read's day.
    expect(rows[2]).toMatchObject({ team: "GSW", fantasyStatus: "OFS", returnDate: "2027-01-10", asOf: "2026-12-03", comment: undefined });
  });
  it("a table with no header: ESPN's column order; a header with no name or status column, or rows with no player link: skipped", () => {
    const rows = parseEspnInjuriesPage(
      {
        tables: [
          { head: [], rows: [[player("1", "No Header"), { text: "C" }, { text: "" }, { text: "Out" }, { text: "Oct 30: knee." }]] },
          { head: ["TEAM", "W", "L"], rows: [[{ text: "Hawks" }, { text: "10" }, { text: "10" }]] },
          { head, rows: [[{ text: "No Link" }, { text: "G" }, { text: "" }, { text: "Out" }, { text: "" }], [player("2", "No Status"), { text: "G" }, { text: "" }, { text: "" }, { text: "" }]] },
        ],
      },
      fetchedAt,
    )!;
    expect(rows.map((r) => r.athleteId)).toEqual(["1"]);
    expect(rows[0]).toMatchObject({ position: "C", returnDate: undefined, asOf: "2026-10-30", team: undefined });
  });
  it("a page with no table or nobody on it (a challenge page, a redirect): not used, the daily file stands; odd input never throws", () => {
    expect(parseEspnInjuriesPage({ url: "x", tables: [], text: "Access Denied" }, fetchedAt)).toBeUndefined();
    expect(parseEspnInjuriesPage({ tables: [{ head, rows: [] }] }, fetchedAt)).toBeUndefined();
    expect(parseEspnInjuriesPage(undefined, fetchedAt)).toBeUndefined();
    expect(parseEspnInjuriesPage({ tables: [null, { head: null, rows: [null, [null, 5]] }] }, fetchedAt)).toBeUndefined();
  });
  it("dates as the page writes them", () => {
    expect(espnPageDate("Dec 5", fetchedAt)).toBe("2026-12-05");
    expect(espnPageDate("Jan 10", fetchedAt)).toBe("2027-01-10");
    expect(espnPageDate("Oct 15", fetchedAt)).toBe("2026-10-15");
    // A comment's day looks back: a September note read in December is this year's, a December one read in January last year's.
    expect(espnPageDate("Sept 9", fetchedAt, "back")).toBe("2026-09-09");
    expect(espnPageDate("Dec 30", new Date("2027-01-04T20:00:00Z"), "back")).toBe("2026-12-30");
    expect(espnPageDate("Jan 3", new Date("2027-01-04T20:00:00Z"), "back")).toBe("2027-01-03");
    expect(espnPageDate("Feb 2, 2027", fetchedAt)).toBe("2027-02-02");
    expect(espnPageDate("", fetchedAt)).toBeUndefined();
    expect(espnPageDate("TBD", fetchedAt)).toBeUndefined();
    expect(espnPageDate("Dec 45", fetchedAt)).toBeUndefined();
  });
  it("the browser's script is one expression the page can run", () => {
    expect(() => new Function(`return ${ESPN_INJURIES_PAGE_SCRIPT}`)).not.toThrow();
    expect(ESPN_INJURIES_PAGE_SCRIPT).toContain("/\\s+/g");
  });
});
