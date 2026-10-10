import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fixtureCrosswalkPath, indexFromCrosswalkFile } from "@fa/players";
import { requireRuleset } from "@fa/rules";
import { parseScrape, parseYahooTeamPaste, rosterFromPaste, rosterFromScrape } from "../src/index";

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
