/**
 * The real NBA drafts (Wikipedia): the parser on four recorded selections tables, one per layout it has to read, and
 * the committed file `fixtures/ingest/nba/drafts-wikipedia.csv` (`pnpm nba:drafts`) as `parseNbaDraft` reads it.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyEspnNames, draftProblems, espnStyleInitials, normalizeNbaName, parseCsv, parseNbaDraft, parseWikipediaDraft } from "../src/index";

const fx = (name: string) => readFileSync(new URL(`../../../fixtures/ingest/nba/${name}`, import.meta.url), "utf8");

describe("parseWikipediaDraft", () => {
  it("2004: a forfeited first-round pick is no selection (59 picks, 29 firsts)", () => {
    const picks = parseWikipediaDraft(fx("wikipedia-draft-2004.wikitext"), 2004);
    expect(draftProblems(picks, 2004)).toEqual([]);
    expect(picks).toHaveLength(59);
    expect(picks.filter((p) => p.round === 1)).toHaveLength(29);
    expect(picks.slice(0, 3).map((p) => p.name)).toEqual(["Dwight Howard", "Emeka Okafor", "Ben Gordon"]);
    expect(picks[29]).toMatchObject({ round: 2, overall: 30 });
  });

  it("2012: the pick in a row-header cell (`!scope=row`)", () => {
    const picks = parseWikipediaDraft(fx("wikipedia-draft-2012.wikitext"), 2012);
    expect(draftProblems(picks, 2012)).toEqual([]);
    expect(picks.slice(0, 3).map((p) => [p.overall, p.name, p.team])).toEqual([
      [1, "Anthony Davis", "New Orleans Hornets"],
      [2, "Michael Kidd-Gilchrist", "Charlotte Bobcats"],
      [3, "Bradley Beal", "Washington Wizards"],
    ]);
    expect(picks.find((p) => p.name === "Draymond Green")).toMatchObject({ round: 2, overall: 35 });
  });

  it("2018: the player in a row-header cell; Luka Dončić 3rd (ESPN's file: 2nd)", () => {
    const picks = parseWikipediaDraft(fx("wikipedia-draft-2018.wikitext"), 2018);
    expect(draftProblems(picks, 2018)).toEqual([]);
    expect(picks).toHaveLength(60);
    expect(picks.find((p) => p.overall === 44)?.name).toBe("Issuf Sanon");
    expect(picks.slice(0, 5).map((p) => p.name)).toEqual(["Deandre Ayton", "Marvin Bagley III", "Luka Dončić", "Jaren Jackson Jr.", "Trae Young"]);
  });

  it("2022: two forfeited seconds and an empty row before the table's end (58 picks)", () => {
    const picks = parseWikipediaDraft(fx("wikipedia-draft-2022.wikitext"), 2022);
    expect(draftProblems(picks, 2022)).toEqual([]);
    expect(picks).toHaveLength(58);
    expect(picks.slice(0, 3).map((p) => p.name)).toEqual(["Paolo Banchero", "Chet Holmgren", "Jabari Smith Jr."]);
  });

  it("throws on a table it cannot read, never returns a short draft", () => {
    expect(() => parseWikipediaDraft("{|\n! Pick !! Player\n|-\n| x || y || z\n|}", 2030)).toThrow(/not read/);
    expect(() => parseWikipediaDraft("no table here", 2030)).toThrow(/no selections table/);
  });

  it("initials the way ESPN's box scores spell them", () => {
    expect(espnStyleInitials("P. J. Washington")).toBe("P.J. Washington");
    expect(normalizeNbaName(espnStyleInitials("V. J. Edgecombe"))).toBe(normalizeNbaName("VJ Edgecombe"));
    expect(espnStyleInitials("Cooper Flagg")).toBe("Cooper Flagg");
  });
});

describe("applyEspnNames", () => {
  const picks = [{ draft: 2011, round: 1 as const, overall: 3, name: "Enes Kanter", team: "Utah Jazz" }];
  it("gives ESPN's spelling and keeps the page's", () => {
    expect(applyEspnNames(picks, [{ season: 2011, overall: 3, wikipediaName: "Enes Kanter", espnName: "Enes Freedom" }])[0]).toMatchObject({ name: "Enes Freedom", wikipediaName: "Enes Kanter" });
  });
  it("a row naming another player at that slot throws, never renames him", () => {
    expect(() => applyEspnNames(picks, [{ season: 2011, overall: 3, wikipediaName: "Derrick Williams", espnName: "X" }])).toThrow(/is Enes Kanter, not Derrick Williams/);
  });
});

describe("the committed drafts (fixtures/ingest/nba/drafts-wikipedia.csv)", () => {
  it("every hand-listed ESPN spelling is applied (fixtures/ingest/nba/drafts-espn-names.csv)", () => {
    const rows = parseCsv(fx("drafts-wikipedia.csv"));
    for (const n of parseCsv(fx("drafts-espn-names.csv"))) {
      const r = rows.find((x) => x.season === n.season && x.overall_pick === n.overall_pick);
      expect([r?.athlete_display_name, r?.wikipedia_name]).toEqual([n.espn_name, n.wikipedia_name]);
    }
  });
  const picks = parseNbaDraft(parseCsv(fx("drafts-wikipedia.csv")));
  it("2003-2026, every draft's picks 1…n once each", () => {
    expect(picks).toHaveLength(1430);
    for (let y = 2003; y <= 2026; y++) {
      const d = picks.filter((p) => p.draft === y);
      expect(d.map((p) => p.overall)).toEqual(d.map((_, i) => i + 1));
    }
  });
  it("the round from the file: 2003's 30th pick is a second-rounder (Minnesota's forfeit)", () => {
    expect(picks.find((p) => p.draft === 2003 && p.overall === 30)).toMatchObject({ round: 2, name: "Maciej Lampe" });
  });
  it("the real slots, where ESPN's files had the pre-draft order", () => {
    const at = (draft: number, name: string) => picks.find((p) => p.draft === draft && normalizeNbaName(p.name) === normalizeNbaName(name))?.overall;
    expect(at(2026, "AJ Dybantsa")).toBe(1);
    expect(at(2026, "Darryn Peterson")).toBe(2);
    expect(at(2025, "Noa Essengue")).toBe(12);
    expect(at(2025, "Cedric Coward")).toBe(11);
    expect(at(2025, "Yang Hansen")).toBe(16);
    expect(at(2024, "Nikola Topic")).toBe(12);
    expect(at(2024, "Ronald Holland II")).toBe(5);
    expect(at(2013, "Anthony Bennett")).toBe(1);
    expect(at(2009, "Stephen Curry")).toBe(7);
  });
});
