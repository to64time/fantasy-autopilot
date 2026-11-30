import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PlayerIndex, fixtureCrosswalkPath, indexFromCrosswalkFile } from "@fa/players";
import { requireRuleset } from "@fa/rules";
import { type SourceRow, parseScrape, parseYahooTeamPaste, rosterFromPaste, rosterFromRows, rosterFromScrape } from "../src/index";

const root = new URL("../../../../", import.meta.url).pathname;
const ruleset = requireRuleset(JSON.parse(readFileSync(`${root}leagues/hypeseason/ruleset.v1.json`, "utf8")));
const index = indexFromCrosswalkFile(fixtureCrosswalkPath(2026));
const scrapeText = readFileSync(`${root}fixtures/hypeseason/scrape-2026-w05.txt`, "utf8");

describe("ATMFL scrape format", () => {
  it("parses every roster row of all 12 teams for Week 5", () => {
    const { rows, skipped } = parseScrape(scrapeText);
    expect(skipped).toEqual([]);
    expect(rows).toHaveLength(192);
    expect(new Set(rows.map((r) => r.team)).size).toBe(12);
    expect(rows.every((r) => r.week === 5)).toBe(true);
  });
  it("handles Yahoo's shifted bye rows and empty points", () => {
    const { rows } = parseScrape("SCRAPE_BEGIN\n6,5,BN,33514,Bye,43%,|Chuba Hubbard\n6,5,QB,29325,,16.64,|Jacoby Brissett\n6,5,RB,34120,21.3,11.41,Q|Kyren Williams\nSCRAPE_END");
    expect(rows[0]).toMatchObject({ bye: true, points: undefined, projected: 0 });
    expect(rows[1]).toMatchObject({ bye: false, points: undefined, projected: 16.64, status: "" });
    expect(rows[2]).toMatchObject({ points: 21.3, status: "Q" });
  });
  it("skips malformed lines instead of guessing", () => {
    const { rows, skipped } = parseScrape("garbage\n6,5,QB|x\n6,5,QB,1,abc,1,|Bad Number\n");
    expect(rows).toEqual([]);
    expect(skipped).toHaveLength(3);
  });
});

describe("HypeSeason's Week 5 roster from the scrape", () => {
  const { rows } = parseScrape(scrapeText);
  const snap = rosterFromScrape({ leagueId: "hypeseason", season: 2026, team: 6, rows, ruleset, index });

  it("resolves all 16 players to canonical ids and is a legal lineup", () => {
    expect(snap.unresolved).toEqual([]);
    expect(snap.players).toHaveLength(16);
    expect(snap.violations.filter((v) => v.severity === "error")).toEqual([]);
    expect(snap.ok).toBe(true);
    expect(snap.period).toEqual({ season: 2026, week: 5 });
  });
  it("matches rookies without Yahoo ids by exact name, and defenses by nickname", () => {
    const jeanty = snap.players.find((p) => p.name === "Ashton Jeanty");
    expect(jeanty?.matchedVia).toBe("exact-name");
    expect(jeanty?.id).toMatch(/^00-/);
    const def = snap.players.find((p) => p.position === "DEF");
    expect(def?.id).toBe("DEF:CIN");
    expect(def?.slot).toBe("DEF");
    const brissett = snap.players.find((p) => p.name === "Jacoby Brissett");
    expect(brissett?.matchedVia).toBe("yahoo-id");
    expect(brissett?.slot).toBe("QB");
  });
  it("keeps Yahoo's statuses and projections", () => {
    const caleb = snap.players.find((p) => p.name === "Caleb Williams");
    expect(caleb).toMatchObject({ status: "O", slot: "BN", yahooProjected: 0 });
    expect(snap.players.find((p) => p.name === "Mike Evans")?.status).toBe("Q");
  });
  it("every team in the league imports cleanly", () => {
    for (let t = 1; t <= 12; t++) {
      const s = rosterFromScrape({ leagueId: "hypeseason", season: 2026, team: t, rows, ruleset, index });
      expect(s.unresolved, `team ${t}`).toEqual([]);
      expect(s.violations.filter((v) => v.severity === "error"), `team ${t}`).toEqual([]);
    }
  });
  it("reports an unknown player rather than guessing", () => {
    const bad = parseScrape("SCRAPE_BEGIN\n6,5,QB,99999999,,1.0,|Nobody Realname\n6,5,DEF,DEF:Martians,,1.0,|Martians\nSCRAPE_END").rows;
    const s = rosterFromScrape({ leagueId: "hypeseason", season: 2026, team: 6, rows: bad, ruleset, index });
    expect(s.ok).toBe(false);
    expect(s.unresolved.map((u) => u.reason)).toEqual([expect.stringContaining("no player named"), expect.stringContaining("unknown defense")]);
  });
});

describe("Yahoo page paste", () => {
  // Yahoo's roster table copied as text (one row per line, cells tab-separated), as of Oct 2026.
  const paste = [
    "Pos\tOffense\tForecast\tFan Pts\tProj Pts",
    "QB\tPlayer Note Jacoby Brissett Ari - QB\tvs Ten\t-\t16.64",
    "RB\tAshton Jeanty LV - RB\t@ Ind\t-\t9.84",
    "RB\tKyren Williams LAR - RB\tvs SF\t-\t11.41",
    "WR\tMike Evans TB - WR Q\t@ Sea\t-\t7.82",
    "WR\tEmeka Egbuka TB - WR\t@ Sea\t-\t6.95",
    "TE\tMark Andrews Bal - TE\tvs Hou\t-\t5.48",
    "W/T\tJuwan Johnson NO - TE\tvs NYG\t-\t6.03",
    "W/R\tCourtland Sutton Den - WR\t@ Phi\t-\t6.38",
    "K\tSpencer Shrader Ind - K\tvs LV\t-\t8.43",
    "DEF\tCincinnati (Cin) - DEF\tvs Det\t-\t8.73",
    "BN\tJa'Marr Chase Cin - WR Q\tvs Det\t-\t12.24",
    "BN\tChuba Hubbard Car - RB\tBye\t-\t0.00",
    "BN\tCaleb Williams Chi - QB O\t@ Was\t-\t0.00",
    "BN\tKhalil Shakir Buf - WR\tvs NE\t-\t6.24",
    "BN\tXavier Worthy KC - WR\tBye\t-\t0.00",
    "BN\tRashee Rice KC - WR Q\tBye\t-\t0.00",
  ].join("\n");

  it("finds every row with its slot, team, position and status", () => {
    const rows = parseYahooTeamPaste(paste);
    expect(rows).toHaveLength(16);
    expect(rows[0]).toMatchObject({ slot: "QB", name: "Jacoby Brissett", team: "ARI", position: "QB", status: "" });
    expect(rows[3]).toMatchObject({ slot: "WR", name: "Mike Evans", status: "Q" });
    expect(rows[9]).toMatchObject({ slot: "DEF", position: "DEF", team: "CIN" });
    expect(rows[11]).toMatchObject({ slot: "BN", name: "Chuba Hubbard", bye: true });
    expect(rows[12]).toMatchObject({ slot: "BN", name: "Caleb Williams", status: "O" });
  });
  it("builds the same legal roster as the scrape", () => {
    const rows = parseYahooTeamPaste(paste);
    const snap = rosterFromPaste({ leagueId: "hypeseason", period: { season: 2026, week: 5 }, rows, ruleset, index });
    expect(snap.unresolved).toEqual([]);
    expect(snap.ok).toBe(true);
    expect(snap.players.map((p) => p.id).sort()).toEqual(
      rosterFromScrape({ leagueId: "hypeseason", season: 2026, team: 6, rows: parseScrape(scrapeText).rows, ruleset, index }).players.map((p) => p.id).sort(),
    );
  });
});

describe("roster rows resolve to today's facts, never a guess", () => {
  const period = { season: 2026, week: 9 };
  const row = (r: Partial<SourceRow> & { slot: string; name: string }): SourceRow => ({ status: "", bye: false, ...r });

  it("keeps the team Yahoo's row shows over the crosswalk's (a player traded since the build) (audit BUG-006)", () => {
    // The crosswalk's team for Jacoby Brissett (whatever the last build read; ARI then BAL in 2026); a row showing him at
    // KC is a move since the build.
    const built = index.get("00-0033119")?.team;
    expect(built).toBeTruthy();
    expect(built).not.toBe("KC");
    const snap = rosterFromRows({ source: "yahoo-page", leagueId: "hypeseason", period, ruleset, index, rows: [row({ slot: "QB", name: "Jacoby Brissett", yahooId: "29325", position: "QB", team: "KC" })] });
    expect(snap.players[0]).toMatchObject({ id: "00-0033119", team: "KC", matchedVia: "yahoo-id" });
    // A row without a team (the ATMFL scrape) keeps the crosswalk's.
    const noTeam = rosterFromRows({ source: "atmfl-scrape", leagueId: "hypeseason", period, ruleset, index, rows: [row({ slot: "QB", name: "Jacoby Brissett", yahooId: "29325" })] });
    expect(noTeam.players[0]?.team).toBe(built);
    // A label we cannot map is no team at all: the crosswalk's stays.
    const odd = rosterFromRows({ source: "yahoo-page", leagueId: "hypeseason", period, ruleset, index, rows: [row({ slot: "QB", name: "Jacoby Brissett", yahooId: "29325", position: "QB", team: "XYZ" })] });
    expect(odd.players[0]?.team).toBe(built);
  });

  it("a name match whose record carries a different Yahoo id is another player: unresolved (audit BUG-019)", () => {
    const vets = new PlayerIndex([{ id: "00-0000001", name: "Joe Veteran", position: "WR", team: "LAC", yahooId: "30150" }]);
    const snap = rosterFromRows({ source: "yahoo-page", leagueId: "hypeseason", period, ruleset, index: vets, rows: [row({ slot: "BN", name: "Joe Veteran", yahooId: "99999", position: "WR", team: "NYJ" })] });
    expect(snap.players).toEqual([]);
    expect(snap.unresolved).toEqual([expect.objectContaining({ name: "Joe Veteran", yahooId: "99999", reason: expect.stringContaining("Yahoo id is 30150, not 99999") })]);
    expect(snap.ok).toBe(false);
    // The same name with the record's own Yahoo id is him; a record without a Yahoo id (a rookie) still matches by name.
    expect(rosterFromRows({ source: "yahoo-page", leagueId: "hypeseason", period, ruleset, index: vets, rows: [row({ slot: "BN", name: "Joe Veteran", yahooId: "30150", position: "WR" })] }).players[0]?.matchedVia).toBe("yahoo-id");
    const rookie = new PlayerIndex([{ id: "00-0000002", name: "Joe Rookie", position: "WR", team: "LAC" }]);
    expect(rosterFromRows({ source: "yahoo-page", leagueId: "hypeseason", period, ruleset, index: rookie, rows: [row({ slot: "BN", name: "Joe Rookie", yahooId: "99998", position: "WR", team: "LAC" })] }).players[0]).toMatchObject({ id: "00-0000002", matchedVia: "exact-name", yahooId: "99998" });
    // The real fixture: Ashton Jeanty has no Yahoo id in the crosswalk, so his row's id is no conflict.
    const { rows } = parseScrape(scrapeText);
    expect(rosterFromScrape({ leagueId: "hypeseason", season: 2026, team: 6, rows, ruleset, index }).players.find((p) => p.name === "Ashton Jeanty")?.matchedVia).toBe("exact-name");
  });

  it("pasted Los Angeles and New York defenses resolve by the team code the paste holds (audit BUG-052)", () => {
    const rows = parseYahooTeamPaste(["DEF\tLos Angeles (LAR) - DEF\tvs SF\t-\t7.1", "BN\tNew York (NYJ) - DEF\t@ NE\t-\t5.2", "BN\tLos Angeles (LAC) - DEF\tBye\t-\t0.00"].join("\n"));
    expect(rows.map((r) => [r.name, r.team])).toEqual([["Los Angeles", "LA"], ["New York", "NYJ"], ["Los Angeles", "LAC"]]);
    const snap = rosterFromPaste({ leagueId: "hypeseason", period, rows, ruleset, index });
    expect(snap.unresolved).toEqual([]);
    expect(snap.players.map((p) => [p.id, p.team])).toEqual([["DEF:LA", "LA"], ["DEF:NYJ", "NYJ"], ["DEF:LAC", "LAC"]]);
    // A city with no team code stays unresolved, never guessed between the two teams.
    const bare = rosterFromRows({ source: "yahoo-paste", leagueId: "hypeseason", period, ruleset, index, rows: [row({ slot: "DEF", name: "New York", position: "DEF" })] });
    expect(bare.unresolved).toEqual([expect.objectContaining({ reason: 'unknown defense "New York"' })]);
  });

  it("only a DEF: key is read as a defense's name; a defense row with another key goes by its name", () => {
    const snap = rosterFromRows({ source: "yahoo-page", leagueId: "hypeseason", period, ruleset, index, rows: [row({ slot: "DEF", name: "Bengals", yahooId: "100033", position: "DEF" })] });
    expect(snap.players[0]?.id).toBe("DEF:CIN");
  });
});
