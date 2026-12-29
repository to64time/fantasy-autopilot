/**
 * The data intake's guards (audit R-26, R-27, R-28, S-12): what `fetchText` refuses, retries and falls back to, the
 * terms gate closed by default, kickoff times that are not set, and files that do not have their parser's shape.
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  HttpStatusError,
  SOURCES,
  SourceShapeError,
  assertTermsChecked,
  bodyProblem,
  fetchBytes,
  fetchText,
  isNotFound,
  kickoffOf,
  parseCsv,
  parseGames,
  parseInjuries,
  parseNbaDepthCharts,
  parseNbaInjuries,
  parseNbaPlayerBox,
  parseNbaSchedule,
  redactUrl,
  sourceForUrl,
  teamGames,
  termsUnchecked,
  timedGames,
  unknownInjuryStatuses,
  untimedGames,
  untimedGamesSoon,
} from "../src/index";

const GAMES_HEAD = "game_id,season,game_type,week,gameday,gametime,away_team,home_team";
const INJ_HEAD = "season,week,gsis_id,team,position,full_name,report_status,practice_status";

describe("fetchText: what counts as the source's data (R-26)", () => {
  let dir: string;
  const real = globalThis.fetch;
  let answers: Array<Response | Error>;
  let calls: number;
  const schedule = () => SOURCES.nflverseSchedule.url({ season: 2026 });
  const opts = (more: object = {}) => ({ cacheDir: dir, cacheName: "nflverseSchedule-2026.csv", maxAgeMs: 60_000, retryDelayMs: 0, ...more });
  const good = `${GAMES_HEAD}\n2026_01_NE_SEA,2026,REG,1,2026-09-09,20:20,NE,SEA\n`;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fa-guards-"));
    answers = [];
    calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      const a = answers.shift() ?? new Response(good, { status: 200 });
      if (a instanceof Error) throw a;
      return a;
    }) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = real;
    rmSync(dir, { recursive: true, force: true });
  });

  it("refuses an empty body, a JSON error body and a CSV without the source's columns, and caches none of them", async () => {
    for (const [body, why] of [
      ["", /the body is empty/],
      ["  \n", /the body is empty/],
      ['{"message":"API rate limit exceeded"}', /a JSON document, not the CSV/],
      ["Not Found", /header lacks season, week, gameday/],
      ["season,week,kickoff_time\n2026,1,x\n", /header lacks gameday, gametime, home_team, away_team/],
    ] as const) {
      answers = [new Response(body, { status: 200 })];
      await expect(fetchText(schedule(), opts({ maxAgeMs: 0 }))).rejects.toThrow(why);
    }
    expect(readdirSync(dir)).toEqual([]);
  });

  it("a JSON source must parse; a page source is refused only when empty", async () => {
    const json = SOURCES.sleeperNbaPlayers.url({ season: 2027 });
    answers = [new Response("upstream timeout", { status: 200 })];
    await expect(fetchText(json, { cacheDir: dir, cacheName: "players.json", maxAgeMs: 0 })).rejects.toThrow(/the body is not JSON/);
    answers = [new Response('{"1":{"full_name":"A"}}', { status: 200 })];
    expect((await fetchText(json, { cacheDir: dir, cacheName: "players.json", maxAgeMs: 0 })).fromCache).toBe(false);
    answers = [new Response("", { status: 200 })];
    await expect(fetchText(SOURCES.wikipediaNbaDrafts.url({ season: 2026 }), { cacheDir: dir, cacheName: "d.html", maxAgeMs: 0 })).rejects.toThrow(/empty/);
  });

  it("a bad body already in the cache is a miss, not data", async () => {
    writeFileSync(join(dir, "nflverseSchedule-2026.csv"), "");
    const f = await fetchText(schedule(), opts());
    expect(f).toMatchObject({ fromCache: false, text: good });
    writeFileSync(join(dir, "nflverseSchedule-2026.csv"), '{"message":"nope"}');
    expect((await fetchText(schedule(), opts())).fromCache).toBe(false);
  });

  it("retries once on a network error, a 5xx or a 429, and not on a 404 or a bad body", async () => {
    for (const first of [new Error("socket hang up"), new Response("x", { status: 503 }), new Response("slow down", { status: 429 })]) {
      calls = 0;
      answers = [first];
      const f = await fetchText(schedule(), opts({ maxAgeMs: 0 }));
      expect(f.text).toBe(good);
      expect(f.stale).toBeUndefined();
      expect(calls).toBe(2);
    }
    calls = 0;
    answers = [new Response("x", { status: 404 })];
    const missing = await fetchText(schedule(), opts({ maxAgeMs: 0 })).catch((e: unknown) => e);
    expect(missing).toBeInstanceOf(HttpStatusError);
    expect((missing as Error).message).toMatch(/-> 404/);
    // A 404 is told apart (a new season's file not published yet, audit BUG-047); a 5xx after the retry is not one.
    expect(isNotFound(missing)).toBe(true);
    expect(calls).toBe(1);
    calls = 0;
    answers = [new Response("", { status: 200 })];
    await expect(fetchText(schedule(), opts({ maxAgeMs: 0 }))).rejects.toThrow(/empty/);
    expect(calls).toBe(1);
    // Two failures in a row: the error, after exactly two tries.
    calls = 0;
    answers = [new Response("x", { status: 500 }), new Response("x", { status: 502 })];
    await expect(fetchText(schedule(), opts({ maxAgeMs: 0 }))).rejects.toThrow(/-> 502/);
    expect(calls).toBe(2);
  });

  it("fetchBytes retries once on a network error, a 5xx or a 429, as fetchText does, and keeps a 404's status (audit BUG-014)", async () => {
    const parquet = SOURCES.sdvNbaInjuries.url({ season: 2027 });
    const bytes = new Uint8Array([80, 65, 82, 49]);
    for (const first of [new Error("socket hang up"), new Response("x", { status: 503 }), new Response("slow down", { status: 429 })]) {
      calls = 0;
      answers = [first, new Response(bytes, { status: 200 })];
      expect((await fetchBytes(parquet, { retryDelayMs: 0 })).bytes).toEqual(bytes);
      expect(calls).toBe(2);
    }
    calls = 0;
    answers = [new Response("x", { status: 500 }), new Response("x", { status: 502 })];
    await expect(fetchBytes(parquet, { retryDelayMs: 0 })).rejects.toThrow(/-> 502/);
    expect(calls).toBe(2);
    calls = 0;
    answers = [new Response("x", { status: 404 })];
    const missing = await fetchBytes(parquet, { retryDelayMs: 0 }).catch((e: unknown) => e);
    expect(isNotFound(missing)).toBe(true);
    expect(calls).toBe(1);
  });

  it("falls back to the cached copy inside the stale limit, marked stale with its own time; never past it", async () => {
    const path = join(dir, "nflverseSchedule-2026.csv");
    writeFileSync(path, good);
    const twoHoursAgo = new Date(Date.now() - 2 * 3_600_000);
    utimesSync(path, twoHoursAgo, twoHoursAgo);
    answers = [new Response("x", { status: 500 }), new Response("x", { status: 500 })];
    const f = await fetchText(schedule(), opts());
    expect(f).toMatchObject({ fromCache: true, stale: true, text: good });
    expect(f.staleReason).toMatch(/-> 500/);
    expect(Math.abs(f.fetchedAt.getTime() - twoHoursAgo.getTime())).toBeLessThan(2_000);
    // A bad body falls back the same way, and the good copy is kept.
    answers = [new Response("", { status: 200 })];
    expect((await fetchText(schedule(), opts())).stale).toBe(true);
    expect(readFileSync(path, "utf8")).toBe(good);
    // Past the source's own limit (24 h for the schedule) there is nothing to fall back to.
    const old = new Date(Date.now() - 25 * 3_600_000);
    utimesSync(path, old, old);
    answers = [new Response("x", { status: 500 }), new Response("x", { status: 500 })];
    await expect(fetchText(schedule(), opts())).rejects.toThrow(/-> 500/);
    // A caller that always refetches (maxAgeMs 0) gets no old copy unless it names a limit.
    utimesSync(path, twoHoursAgo, twoHoursAgo);
    answers = [new Response("x", { status: 500 }), new Response("x", { status: 500 })];
    await expect(fetchText(schedule(), opts({ maxAgeMs: 0 }))).rejects.toThrow(/-> 500/);
    answers = [new Response("x", { status: 500 }), new Response("x", { status: 500 })];
    expect((await fetchText(schedule(), opts({ maxAgeMs: 0, staleLimitMs: 6 * 3_600_000 }))).stale).toBe(true);
  });

  it("bodyProblem passes sound data and a source's own check is applied", () => {
    expect(bodyProblem(good, "CSV", SOURCES.nflverseSchedule)).toBeUndefined();
    expect(bodyProblem("\uFEFF" + good, "CSV", SOURCES.nflverseSchedule)).toBeUndefined();
    expect(bodyProblem("a\n1\n", "CSV")).toBeUndefined();
    expect(bodyProblem("[1]", "JSON")).toBeUndefined();
    expect(bodyProblem("a,b\n", "CSV", { validate: () => "too short" })).toBe("too short");
  });
});

describe("the terms gate (S-12)", () => {
  it("is closed by default: an undeclared URL is refused before any request", async () => {
    const real = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => { calls++; return new Response("a\n1\n"); }) as typeof fetch;
    try {
      expect(() => assertTermsChecked("https://example.test/x.csv")).toThrow(/belongs to no declared source/);
      await expect(fetchText("https://example.test/x.csv")).rejects.toThrow(/belongs to no declared source/);
      await expect(fetchBytes("https://example.test/x.parquet")).rejects.toThrow(/belongs to no declared source/);
      expect(calls).toBe(0);
    } finally {
      globalThis.fetch = real;
    }
  });
  it("a query string does not get a refused source past it, and does not hide a declared one", () => {
    const refused = SOURCES.ffopportunity.url({ season: 2026 });
    expect(() => assertTermsChecked(`${refused}?download=1`)).toThrow(/ffopportunity: its terms are unchecked/);
    expect(sourceForUrl(`${SOURCES.sdvNbaSchedule.url({ season: 2027 })}?x=1`)?.key).toBe("sdvNbaSchedule");
    expect(sourceForUrl(SOURCES.sleeperProjections.url({ season: 2026, week: 5 }))?.key).toBe("sleeperProjections");
    expect(sourceForUrl("https://statsapi.mlb.com/api/v1/stats?stats=season&season=2027&group=hitting")?.key).toBe("mlbStatsApi");
  });
  it("templated sources match their real addresses", () => {
    expect(sourceForUrl("https://raw.githubusercontent.com/cdalzell/Lahman/master/data/Batting.RData")?.key).toBe("lahmanRData");
    expect(sourceForUrl("https://raw.githubusercontent.com/chadwickbureau/register/master/data/people-a.csv")?.key).toBe("chadwickRegister");
    expect(sourceForUrl("https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/4433134/overview")?.key).toBe("espnNbaAthleteOverview");
    // One path piece only: a placeholder never swallows a deeper path.
    expect(sourceForUrl("https://raw.githubusercontent.com/cdalzell/Lahman/master/data/a/b.RData")).toBeUndefined();
  });
  it("every declared source matches its own URL and passes the gate, except the one whose terms are unchecked", () => {
    const failing: string[] = [];
    for (const [key, spec] of Object.entries(SOURCES)) {
      const url = spec.url({ season: 2026, week: 3 }).replace(/\{[a-z]+\}/g, "x");
      expect(sourceForUrl(url)?.spec.id, key).toBe(spec.id);
      try {
        assertTermsChecked(url);
      } catch {
        failing.push(key);
      }
    }
    expect(failing).toEqual(Object.entries(SOURCES).filter(([, s]) => termsUnchecked(s)).map(([k]) => k));
    expect(failing).toEqual(["ffopportunity"]);
  });
  it("a fetch error never shows the query string", async () => {
    expect(redactUrl("https://api.the-odds-api.com/v4/sports/americanfootball_nfl/odds?regions=us&apiKey=SECRET")).toBe("https://api.the-odds-api.com/v4/sports/americanfootball_nfl/odds?…");
    expect(redactUrl("https://example.test/a.csv")).toBe("https://example.test/a.csv");
    const real = globalThis.fetch;
    globalThis.fetch = (async () => new Response("no", { status: 401, statusText: "Unauthorized" })) as typeof fetch;
    try {
      const err = await fetchText("https://api.the-odds-api.com/v4/sports/americanfootball_nfl/odds?regions=us&apiKey=SECRET").catch((e: Error) => e.message);
      expect(err).toMatch(/-> 401/);
      expect(err).not.toContain("SECRET");
    } finally {
      globalThis.fetch = real;
    }
  });
});

describe("kickoff times that are not set (R-27)", () => {
  const csv = [
    GAMES_HEAD,
    "2026_15_CAR_GB,2026,REG,15,2026-12-20,13:00,CAR,GB",
    "2026_17_DAL_PHI,2026,REG,17,2027-01-02,,DAL,PHI",
    "2026_17_NE_BUF,2026,REG,17,2027-01-03,NA,NE,BUF",
    "2026_18_KC_DEN,2026,REG,18,2027-01-10,TBD,KC,DEN",
    "2026_18_SF_SEA,2026,REG,18,2027-01-10,25:99,SF,SEA",
  ].join("\n");
  it("one unparsable time does not fail the schedule, and a blank is never 1:00 PM", () => {
    const games = parseGames(parseCsv(csv), 2026);
    expect(games).toHaveLength(5);
    expect(timedGames(games).map((g) => g.gameId)).toEqual(["2026_15_CAR_GB"]);
    expect(timedGames(games)[0]!.kickoff.toISOString()).toBe("2026-12-20T18:00:00.000Z");
    const untimed = untimedGames(games);
    expect(untimed.map((g) => g.gameId)).toEqual(["2026_17_DAL_PHI", "2026_17_NE_BUF", "2026_18_KC_DEN", "2026_18_SF_SEA"]);
    for (const g of untimed) {
      expect(g.kickoff).toBeUndefined();
      expect(g.gametime).toBe("");
    }
  });
  it("the teams still have their game (no false bye), with no kickoff on it", () => {
    const view = teamGames(parseGames(parseCsv(csv), 2026)).get("2026|17|DAL");
    expect(view).toMatchObject({ opponent: "PHI", home: false });
    expect(view!.kickoff).toBeUndefined();
  });
  it("lists the untimed games a booking run would have scheduled, for its alert", () => {
    const games = parseGames(parseCsv(csv), 2026);
    expect(untimedGamesSoon(games, new Date("2026-12-28T12:00:00Z")).map((g) => g.gameId)).toEqual(["2026_17_DAL_PHI", "2026_17_NE_BUF"]);
    expect(untimedGamesSoon(games, new Date("2026-12-17T12:00:00Z"))).toEqual([]);
    expect(untimedGamesSoon(games, new Date("2027-01-04T12:00:00Z")).map((g) => g.gameId)).toEqual(["2026_17_NE_BUF", "2026_18_KC_DEN", "2026_18_SF_SEA"]);
  });
  it("kickoffOf reads only a real day and clock", () => {
    expect(kickoffOf("2026-09-09", "20:20")?.toISOString()).toBe("2026-09-10T00:20:00.000Z");
    expect(kickoffOf("2026-09-09", " 9:30 ")?.toISOString()).toBe("2026-09-09T13:30:00.000Z");
    for (const t of ["", "NA", "TBD", "1pm", "24:00", undefined]) expect(kickoffOf("2026-09-09", t)).toBeUndefined();
    expect(kickoffOf("9/9/2026", "13:00")).toBeUndefined();
  });
});

describe("files that do not have their parser's shape (R-28)", () => {
  it("a renamed column is a named error, not an empty list", () => {
    expect(() => parseGames(parseCsv("game_id,season,week,game_day,gametime,away_team,home_team\nx,2026,1,2026-09-09,13:00,NE,SEA\n"))).toThrow(SourceShapeError);
    expect(() => parseGames(parseCsv("game_id,season,week,game_day,gametime,away_team,home_team\nx,2026,1,2026-09-09,13:00,NE,SEA\n"))).toThrow(/NFL schedule.*missing column gameday/);
    expect(() => parseInjuries(parseCsv("season,week,gsis_id,status\n2026,1,00-1,Out\n"))).toThrow(/injury report.*missing column report_status/);
    expect(() => parseNbaSchedule(parseCsv("id,when,home_id,away_id\n1,2026-12-17T00:00Z,1,2\n"))).toThrow(/NBA schedule.*missing column date or start_date/);
    expect(() => parseNbaPlayerBox(parseCsv("game_id,athlete_id,game_date,mins,points\n1,2,2026-12-17,30,10\n"))).toThrow(/NBA box scores.*missing column minutes/);
  });
  it("rows that all fail to read are a named error", () => {
    expect(() => parseGames(parseCsv(`${GAMES_HEAD}\nx,twenty,REG,1,2026-09-09,13:00,NE,SEA\n`))).toThrow(/1 row, none of them readable/);
    expect(() => parseInjuries(parseCsv(`${INJ_HEAD}\n2026,one,00-1,NE,QB,A,Out,\n`))).toThrow(SourceShapeError);
    expect(() => parseNbaSchedule(parseCsv("id,date,home_id,away_id\n1,not a date,1,2\n"))).toThrow(SourceShapeError);
  });
  it("the NBA injury and depth files check their columns and rows too (audit BUG-070: a rename emptied them silently)", () => {
    expect(() => parseNbaInjuries([{ asof_date: "2026-12-28", athlete_id: "1", status: "Out" }])).toThrow(/NBA injury file.*missing column as_of_date/);
    expect(() => parseNbaInjuries([{ as_of_date: "2026-12-28", player_id: "1", status: "Out" }])).toThrow(/missing column athlete_id/);
    expect(() => parseNbaInjuries([{ as_of_date: "2026-12-28", athlete_id: "1", injury_status: "Out" }])).toThrow(/missing column detail_fantasy_status or status/);
    expect(() => parseNbaInjuries([{ as_of_date: "not a day", athlete_id: "1", status: "Out" }])).toThrow(/1 row, none of them readable/);
    expect(parseNbaInjuries([{ as_of_date: "2026-12-28", athlete_id: "1", status: "Out" }])).toMatchObject([{ asOf: "2026-12-28", athleteId: "1", fantasyStatus: "OUT" }]);
    expect(() => parseNbaDepthCharts([{ as_of_date: "2026-12-28", athlete_id: "1", rank: "1" }])).toThrow(/NBA depth charts.*missing column depth_rank/);
    expect(() => parseNbaDepthCharts([{ as_of_date: "2026-12-28", athlete_id: "1", depth_rank: "first" }])).toThrow(SourceShapeError);
    expect(parseNbaDepthCharts([{ as_of_date: "2026-12-28", athlete_id: "1", depth_rank: "1", position_abbreviation: "pg" }])).toMatchObject([{ rank: 1, position: "PG" }]);
    expect(parseNbaInjuries([])).toEqual([]);
    expect(parseNbaDepthCharts([])).toEqual([]);
  });
  it("a file with a header and no rows is allowed (injuries before week 1), as is a season filter that matches nothing", () => {
    expect(parseInjuries(parseCsv(`${INJ_HEAD}\n`))).toEqual([]);
    expect(parseGames(parseCsv(`${GAMES_HEAD}\n`))).toEqual([]);
    expect(parseGames(parseCsv(`${GAMES_HEAD}\nx,2025,REG,1,2025-09-09,13:00,NE,SEA\n`), 2026)).toEqual([]);
    expect(parseNbaSchedule([])).toEqual([]);
    expect(parseNbaPlayerBox([])).toEqual([]);
  });
  it("an injury status word the parser does not know is flagged, and the known ones read as before", () => {
    const rows = parseInjuries(parseCsv(`${INJ_HEAD}\n2026,4,00-1,NE,QB,A,Out,\n2026,4,00-2,NE,RB,B,Questionable,\n2026,4,00-3,NE,WR,C,,Limited Participation in Practice\n2026,4,00-4,NE,TE,D,Probable,\n2026,4,00-5,NE,TE,E,Game-Time Decision,\n`));
    expect(rows.map((r) => r.status)).toEqual(["O", "Q", "", "", ""]);
    expect(rows.map((r) => r.statusUnknown)).toEqual([undefined, undefined, undefined, "Probable", "Game-Time Decision"]);
    expect(unknownInjuryStatuses(rows).map((r) => r.name)).toEqual(["D", "E"]);
  });
  it("the committed injury fixture has no unknown status word, so nothing read from it changes", () => {
    const rows = parseInjuries(parseCsv(readFileSync(new URL("../../../fixtures/ingest/injuries-2026-w04.csv", import.meta.url), "utf8")));
    expect(rows.length).toBeGreaterThan(50);
    expect(unknownInjuryStatuses(rows)).toEqual([]);
  });
});
