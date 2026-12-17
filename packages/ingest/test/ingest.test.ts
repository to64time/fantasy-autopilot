import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { leagues, snapshots } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import {
  SOURCES,
  easternToInstant,
  injuriesByPlayer,
  isFresh,
  num,
  oddsApiUrl,
  parseCsv,
  parseEcrHistoryWeekly,
  parseEspnProjections,
  parseWeeklyRosters,
  reserveKind,
  parseExpectedPoints,
  parseGames,
  parseInjuries,
  parseOddsApi,
  parseSleeper,
  parseSnapCounts,
  parseWeeklyEcr,
  saveSnapshot,
  sleeperStatsToCanonical,
  teamGames,
} from "../src/index";

const fx = (name: string) => readFileSync(new URL(`../../../fixtures/ingest/${name}`, import.meta.url), "utf8");

describe("csv numbers (audit BUG-213)", () => {
  it("reads decimals only: a blank cell is missing, not 0, and hex or words are not numbers", () => {
    const v = (cell: string) => num({ x: cell }, "x");
    expect([v("12"), v(" 12 "), v("-3.5"), v("+2"), v("0.5"), v(".5"), v("5."), v("1e-05"), v("2.5E3")]).toEqual([12, 12, -3.5, 2, 0.5, 0.5, 5, 1e-5, 2500]);
    expect([v(" "), v(""), v("NA"), v(" NA "), v("0x10"), v("0b11"), v("0o7"), v("Infinity"), v("NaN"), v("1,000"), v("12abc"), v("-")]).toEqual(new Array(12).fill(undefined));
    expect(num({}, "x")).toBeUndefined();
  });
});

describe("schedule and lines", () => {
  const games = parseGames(parseCsv(fx("games-2026-w01-w06.csv")), 2026);
  it("parses every 2026 game through Week 6 with kickoff instants", () => {
    expect(games.length).toBe(93);
    const opener = games.find((g) => g.week === 1 && g.home === "SEA");
    expect(opener).toMatchObject({ away: "NE", homeScore: 13, awayScore: 10, spread: 3, total: 44.5 });
    // 20:20 Eastern on Sep 9 (EDT, UTC-4) = 00:20 UTC on Sep 10.
    expect(opener!.kickoff!.toISOString()).toBe("2026-09-10T00:20:00.000Z");
  });
  it("derives implied totals per team with nflverse's spread sign", () => {
    const tg = teamGames(games);
    const sea = tg.get("2026|1|SEA")!;
    const ne = tg.get("2026|1|NE")!;
    expect(sea.impliedTotal).toBeCloseTo((44.5 + 3) / 2);
    expect(ne.impliedTotal).toBeCloseTo((44.5 - 3) / 2);
    expect(sea.favoredBy).toBe(3);
    expect(ne.favoredBy).toBe(-3);
    expect(sea.pointsAllowed).toBe(10);
    expect(sea.final).toBe(true);
  });
  it("converts Eastern wall-clock across the daylight-saving change", () => {
    expect(easternToInstant("2026-11-01", "13:00").toISOString()).toBe("2026-11-01T18:00:00.000Z"); // EST from Nov 1, 2026
    expect(easternToInstant("2026-10-25", "13:00").toISOString()).toBe("2026-10-25T17:00:00.000Z"); // EDT
  });
});

describe("injuries", () => {
  const rows = parseInjuries(parseCsv(fx("injuries-2026-w04.csv")));
  it("maps report and practice statuses", () => {
    expect(rows.length).toBeGreaterThan(50);
    const statuses = new Set(rows.map((r) => r.status));
    expect([...statuses].every((s) => ["", "Q", "D", "O"].includes(s))).toBe(true);
    expect(rows.some((r) => r.practice === "dnp")).toBe(true);
    expect(rows.some((r) => r.practice === "full")).toBe(true);
  });
  it("indexes by player for a week", () => {
    const m = injuriesByPlayer(rows, 2026, 4);
    expect(m.size).toBe(new Set(rows.map((r) => r.gsisId)).size);
    expect(injuriesByPlayer(rows, 2026, 3).size).toBe(0);
  });
});

describe("weekly roster status", () => {
  const csv = [
    "season,team,position,status,full_name,gsis_id,week,game_type,status_description_abbr",
    "2024,SF,RB,RES,Christian McCaffrey,00-0033280,6,REG,R01",
    "2024,CAR,WR,RES,Adam Thielen,00-0030035,8,REG,R48",
    "2024,CLE,RB,RES,Nick Chubb,00-0034816,2,REG,R04",
    "2024,CAR,RB,RES,Jonathon Brooks,00-0039893,2,REG,R05",
    "2024,NO,WR,RES,Someone Suspended,00-0000001,2,REG,R40",
    "2024,SF,RB,ACT,Christian McCaffrey,00-0033280,10,REG,A01",
    "2024,SF,RB,ACT,Christian McCaffrey,00-0033280,19,WC,A01",
    "2024,SF,RB,ACT,,,19,WC,A01",
  ].join("\n");
  const rows = parseWeeklyRosters(parseCsv(csv));
  it("keeps one status row per player-week with the league's code", () => {
    expect(rows).toHaveLength(7);
    expect(rows[0]).toMatchObject({ season: 2024, week: 6, gsisId: "00-0033280", team: "SF", position: "RB", status: "RES", code: "R01", gameType: "REG" });
    expect(rows[6]).toMatchObject({ week: 19, gameType: "WC" });
  });
  it("names the reserve list a row is on, and nothing for active, suspended or unknown rows", () => {
    expect(rows.map(reserveKind)).toEqual(["ir", "ir-return", "pup", "nfi", undefined, undefined, undefined]);
    expect(reserveKind({ status: "RES", code: "" })).toBeUndefined();
  });
});

describe("usage inputs", () => {
  it("parses snap counts with normalized teams and name keys", () => {
    const rows = parseSnapCounts(parseCsv(fx("snap-counts-2026-w04.csv")));
    expect(rows.length).toBeGreaterThan(100);
    expect(rows.every((r) => r.offensePct >= 0 && r.offensePct <= 1)).toBe(true);
    expect(rows.every((r) => r.nameKey === r.nameKey.toLowerCase())).toBe(true);
  });
  it("parses ffopportunity expected points keyed by gsis id", () => {
    const rows = parseExpectedPoints(parseCsv(fx("ep-weekly-2026-w04.csv")));
    expect(rows.length).toBeGreaterThan(200);
    const qb = rows.find((r) => r.position === "QB" && r.passAttempts > 20)!;
    expect(qb.gsisId).toMatch(/^00-/);
    expect(qb.expPassYards).toBeGreaterThan(100);
    expect(qb.expPassCompletions).toBeGreaterThan(10);
    expect(qb.expPassInt).toBeGreaterThanOrEqual(0);
    expect(rows.every((r) => Number.isFinite(r.expFantasyPoints))).toBe(true);
  });
});

describe("FantasyPros consensus", () => {
  it("reads this week's ranks with projected points", () => {
    const rows = parseWeeklyEcr(parseCsv(fx("fp-weekly-2026-10-10.csv")));
    expect(rows.length).toBe(240);
    const allen = rows.find((r) => r.name === "Josh Allen")!;
    expect(allen).toMatchObject({ position: "QB", team: "BUF", ecr: 1, projectedPoints: 21 });
    expect(rows.some((r) => r.position === "DEF")).toBe(true);
  });
  it("reads the 2024 Week 5 history scrape (weekly positional pages only)", () => {
    const rows = parseEcrHistoryWeekly(parseCsv(fx("fp-ecr-history-2024-w05.csv")));
    expect(rows.length).toBe(452);
    expect(rows.every((r) => r.scrapeDate === "2024-10-04")).toBe(true);
    const byPos = new Set(rows.map((r) => r.position));
    expect([...byPos].sort()).toEqual(["DEF", "K", "QB", "RB", "TE", "WR"]);
  });
});

describe("Sleeper projections", () => {
  it("maps Sleeper stat keys to canonical ones", () => {
    const rows = parseSleeper(JSON.parse(fx("sleeper-projections-sample.json")));
    expect(rows).toHaveLength(4); // the row with no player id is dropped
    expect(rows[0]!.stats).toMatchObject({ pass_yd: 252.4, pass_td: 1.9, rush_yd: 34.8 });
    expect(rows[0]!.sleeperPoints).toBe(22.4);
    expect(rows[1]!.stats).toMatchObject({ targets: 3.1, rec: 2.4, fum_lost: 0.1, ret_td: 0.01 });
    expect(rows[2]!.stats).toMatchObject({ fg_made_40_49: 0.5, fg_made_50_59: 0.3, pat_made: 2.6, pat_missed: 0.1, fg_missed_40_49: 0.1 });
    expect(rows[3]!.stats).toMatchObject({ def_sack: 2.3, def_int: 0.8, def_pts_allowed: 24.5 });
  });
  it("ignores unknown keys and nulls", () => {
    expect(sleeperStatsToCanonical({ foo: 3, pass_yd: null, rec: 2 })).toEqual({ rec: 2 });
  });
});

describe("ESPN projections", () => {
  it("reads the kona payload: the statSourceId 1 line for the week, QB/RB/WR/TE only", () => {
    const rows = parseEspnProjections(JSON.parse(fx("espn-kona-sample.json")), 5);
    expect(rows.map((r) => r.name)).toEqual(["Justin Jefferson", "Josh Allen"]); // kicker and actual-only rows dropped
    expect(rows[0]!.position).toBe("WR");
    expect(rows[0]!.stats).toMatchObject({ rec: 6.03, rec_yd: 78.4, rec_td: 0.5, targets: 9.48, rush_yd: 0.68, rec_2pt: 0.019 });
    expect(rows[1]!.stats).toMatchObject({ pass_yd: 256.1, pass_td: 1.9, pass_int: 0.7, pass_2pt: 0.05, rush_td: 0.45 });
    expect(rows[1]!.stats).toMatchObject({ rush_att: 7.2 });
  });
  it("reads the ATMFL cached rows (Sleeper-style keys) and drops rows without a fantasy position", () => {
    const rows = parseEspnProjections(JSON.parse(fx("espn-cached-sample.json")));
    expect(rows).toHaveLength(2);
    expect(rows[0]!.stats).toMatchObject({ rec: 6.03, targets: 9.48, rec_td: 0.503 });
  });
  it("rejects a payload of neither shape", () => {
    expect(() => parseEspnProjections({ foo: 1 })).toThrow();
  });
});

describe("The Odds API", () => {
  it("averages spreads and totals across books with the home-favored sign", () => {
    const lines = parseOddsApi(JSON.parse(fx("odds-api-sample.json")));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ home: "LA", away: "BUF", books: 2 });
    expect(lines[0]!.homeSpread).toBeCloseTo(-2.75); // Bills favored by 2.75 on average
    expect(lines[0]!.total).toBeCloseTo(49.75);
    expect(lines[1]).toMatchObject({ home: "WAS", away: "CHI", homeSpread: undefined, total: undefined, books: 0 });
    expect(oddsApiUrl("k 1")).toContain("apiKey=k%201");
  });
});

describe("freshness and snapshots", () => {
  it("source max ages decide whether a snapshot can drive a move", () => {
    const now = new Date("2026-10-18T17:00:00Z");
    expect(isFresh(SOURCES.nflverseInjuries, new Date("2026-10-18T10:00:00Z"), now)).toBe(true);
    expect(isFresh(SOURCES.nflverseInjuries, new Date("2026-10-16T10:00:00Z"), now)).toBe(false);
  });
  it("saves a snapshot with its hash and fetch time", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo" });
    const id = await saveSnapshot(db, { leagueId: "hypeseason", source: "nflverse", kind: "schedule", fetchedAt: new Date("2026-10-10T12:00:00Z"), payload: { games: 3 } });
    const rows = await db.select().from(snapshots);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id, source: "nflverse", kind: "schedule", payload: { games: 3 } });
    expect(rows[0]!.sha256).toMatch(/^[0-9a-f]{64}$/);
    await close();
  });
});

describe("freshness gate", () => {
  it("holds when any input is past its limit and names it", async () => {
    const { checkFreshness, describeStale } = await import("../src/index");
    const now = new Date("2026-10-18T17:00:00Z");
    const ok = checkFreshness([{ source: "nflverseInjuries", fetchedAt: new Date("2026-10-18T10:00:00Z") }, { source: "fantasyprosWeekly", fetchedAt: new Date("2026-10-17T10:00:00Z") }], now);
    expect(ok.ok).toBe(true);
    const bad = checkFreshness([{ source: "nflverseInjuries", fetchedAt: new Date("2026-10-16T10:00:00Z") }], now);
    expect(bad.ok).toBe(false);
    expect(describeStale(bad)).toMatch(/nflverseInjuries is 55\.0h old \(limit 48h\)/);
  });

  it("measures the data's own age when it is known, not the download (audit BUG-023)", async () => {
    const { checkFreshness, describeStale, scrapeDateAsOf } = await import("../src/index");
    const now = new Date("2026-10-18T17:00:00Z");
    // Downloaded minutes ago, but the file upstream has not changed for over two days: stale (the limit is 48 h).
    const stale = checkFreshness([{ source: "nflverseInjuries", fetchedAt: new Date("2026-10-18T16:50:00Z"), asOf: new Date("2026-10-16T11:00:00Z"), basis: "last-modified" }], now);
    expect(stale.ok).toBe(false);
    expect(stale.stale[0]).toMatchObject({ source: "nflverseInjuries", asOf: new Date("2026-10-16T11:00:00Z"), basis: "last-modified", ageHours: 54, limitHours: 48 });
    expect(describeStale(stale)).toBe("nflverseInjuries is 54.0h old (limit 48h) by its last update upstream");
    // One day late (30 h) is within it: a single late daily upload never holds a run.
    expect(checkFreshness([{ source: "nflverseInjuries", fetchedAt: now, asOf: new Date("2026-10-17T11:00:00Z"), basis: "last-modified" }], now).ok).toBe(true);
    // The newest scrape date in the rows, as the end of that day.
    expect(scrapeDateAsOf([{ scrapeDate: "2026-10-10" }, { scrapeDate: "2026-10-14" }, { scrapeDate: "" }, {}])).toEqual(new Date("2026-10-14T23:59:59.999Z"));
    expect(scrapeDateAsOf([{ scrapeDate: "NA" }])).toBeUndefined();
    expect(checkFreshness([{ source: "fantasyprosWeekly", fetchedAt: now, asOf: new Date("2026-10-14T23:59:59.999Z"), basis: "scrape-date" }], now).ok).toBe(false);
    expect(checkFreshness([{ source: "fantasyprosWeekly", fetchedAt: now, asOf: new Date("2026-10-16T23:59:59.999Z"), basis: "scrape-date" }], now).ok).toBe(true);
  });
});

describe("fetchText", () => {
  it("reads the file's Last-Modified and keeps it beside the cached copy (audit BUG-023)", async () => {
    const { fetchText, parseLastModified } = await import("../src/index");
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "fa-fetch-"));
    const real = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response("a,b\n1,2\n", { status: 200, headers: { "last-modified": "Fri, 16 Oct 2026 17:00:00 GMT" } });
    }) as typeof fetch;
    try {
      const f = await fetchText(SOURCES.nflverseRosters.url({ season: 2026 }), { cacheDir: dir, cacheName: "inj.csv", maxAgeMs: 60_000 });
      expect(f.fromCache).toBe(false);
      expect(f.lastModified).toEqual(new Date("2026-10-16T17:00:00Z"));
      // A cache hit still knows it.
      const again = await fetchText(SOURCES.nflverseRosters.url({ season: 2026 }), { cacheDir: dir, cacheName: "inj.csv", maxAgeMs: 60_000 });
      expect(again.fromCache).toBe(true);
      expect(again.lastModified).toEqual(new Date("2026-10-16T17:00:00Z"));
      expect(calls).toBe(1);
      // No header: none (the download time stands in, as before).
      globalThis.fetch = (async () => new Response("x", { status: 200 })) as typeof fetch;
      expect((await fetchText(SOURCES.nflverseSnapCounts.url({ season: 2026 }), { cacheDir: dir, cacheName: "other.csv", maxAgeMs: 60_000 })).lastModified).toBeUndefined();
      expect((await fetchText(SOURCES.nflverseSnapCounts.url({ season: 2026 }), { cacheDir: dir, cacheName: "other.csv", maxAgeMs: 60_000 })).lastModified).toBeUndefined();
      expect(parseLastModified("not a date")).toBeUndefined();
    } finally {
      globalThis.fetch = real;
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("refuses a source whose terms are unchecked, from the network and from the cache (hard rule 5; audit BUG-215)", async () => {
    const { fetchBytes, fetchText, sourceForUrl, termsUnchecked } = await import("../src/index");
    const { mkdtempSync, rmSync, writeFileSync: write } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "fa-fetch-"));
    const real = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response("a,b\n1,2\n", { status: 200 });
    }) as typeof fetch;
    try {
      expect(Object.entries(SOURCES).filter(([, s]) => termsUnchecked(s)).map(([k]) => k)).toEqual(["ffopportunity"]);
      const url = SOURCES.ffopportunity.url({ season: 2026 });
      expect(sourceForUrl(url)?.key).toBe("ffopportunity");
      expect(sourceForUrl(SOURCES.sdvNbaSchedule.url({ season: 2027 }))?.key).toBe("sdvNbaSchedule");
      expect(sourceForUrl("https://example.test/x.csv")).toBeUndefined();
      write(join(dir, "ffopportunity-2026.csv"), "a,b\n1,2\n");
      await expect(fetchText(url, { cacheDir: dir, cacheName: "ffopportunity-2026.csv", maxAgeMs: 60_000 })).rejects.toThrow(/ffopportunity: its terms are unchecked/);
      await expect(fetchBytes(SOURCES.ffopportunity.url({ season: 2027 }))).rejects.toThrow(/terms are unchecked/);
      expect(calls).toBe(0);
      // A source whose terms are checked is fetched as before.
      expect((await fetchText(SOURCES.nflverseRosters.url({ season: 2026 }), { cacheDir: dir, cacheName: "inj.csv", maxAgeMs: 0 })).text).toBe("a,b\n1,2\n");
      expect(calls).toBe(1);
    } finally {
      globalThis.fetch = real;
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("never caches an HTML page for a CSV, and writes the cache whole or not at all (audit BUG-214)", async () => {
    const { fetchText } = await import("../src/index");
    const { mkdtempSync, readdirSync, readFileSync: read, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "fa-fetch-"));
    const real = globalThis.fetch;
    let body = "a,b\n1,2\n";
    globalThis.fetch = (async () => new Response(body, { status: 200 })) as typeof fetch;
    try {
      await fetchText(SOURCES.sdvNbaRosters.url({ season: 2027 }), { cacheDir: dir, cacheName: "box.csv", maxAgeMs: 60_000 });
      // Only the file and its meta: no temp file left behind.
      expect(readdirSync(dir).sort()).toEqual(["box.csv", "box.csv.meta.json"]);
      // A 200 that is an error page (a proxy, a rate limit, GitHub's outage page): refused, the good copy kept.
      body = "﻿  <!DOCTYPE html><html><body>Unicorn!</body></html>";
      await expect(fetchText(SOURCES.sdvNbaRosters.url({ season: 2027 }), { cacheDir: dir, cacheName: "box.csv", maxAgeMs: 0 })).rejects.toThrow(/an HTML page, not the CSV/);
      expect(read(join(dir, "box.csv"), "utf8")).toBe("a,b\n1,2\n");
      expect(readdirSync(dir).sort()).toEqual(["box.csv", "box.csv.meta.json"]);
      await expect(fetchText(SOURCES.sleeperNbaPlayers.url({ season: 2027 }), { cacheDir: dir, cacheName: "data.json", maxAgeMs: 0 })).rejects.toThrow(/an HTML page, not the JSON/);
      // A source that is a page (no .csv / .json) is not checked.
      expect((await fetchText(SOURCES.wikipediaNbaDrafts.url({ season: 2026 }), { cacheDir: dir, cacheName: "draft.html", maxAgeMs: 0 })).text).toMatch(/Unicorn/);
      // An error page cached before the check: a miss, fetched again.
      const { writeFileSync: write } = await import("node:fs");
      write(join(dir, "old.csv"), "<html>error</html>");
      body = "a,b\n3,4\n";
      const again = await fetchText(SOURCES.dynastyprocessIds.url({ season: 2026 }), { cacheDir: dir, cacheName: "old.csv", maxAgeMs: 60_000 });
      expect(again).toMatchObject({ fromCache: false, text: "a,b\n3,4\n" });
    } finally {
      globalThis.fetch = real;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
