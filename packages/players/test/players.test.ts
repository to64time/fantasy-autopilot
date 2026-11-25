import { describe, expect, it } from "vitest";
import {
  CrosswalkOverrideError,
  PlayerIndex,
  applyExclusions,
  applyOverrides,
  canonicalId,
  defenseTeam,
  fixtureCrosswalkPath,
  indexFromCrosswalkFile,
  mergeRecords,
  normalizeName,
  normalizePosition,
  normalizeTeam,
  overridesFromFile,
  fixtureOverridesPath,
  parseOverrides,
  recordsFromNflverseRosters,
  type PlayerRecord,
  recordsFromCrosswalkCsv,
  crosswalkCsv,
  describeExclusions,
  describeSharedIdConflicts,
  exclusionsFromFile,
  fixtureExclusionsPath,
  parseExclusions,
  sharedIdConflicts,
  unmatchedExclusions,
} from "../src/index";
import { readFileSync } from "node:fs";

const index = indexFromCrosswalkFile(fixtureCrosswalkPath(2026));

describe("names, teams, positions", () => {
  it("normalizes names so source spellings agree", () => {
    expect(normalizeName("Aaron Jones Sr.")).toBe("aaron jones");
    expect(normalizeName("Tre' Harris")).toBe("tre harris");
    expect(normalizeName("Luther Burden III")).toBe("luther burden");
    expect(normalizeName("Ka'imi Fairbairn")).toBe("kaimi fairbairn");
    expect(normalizeName("Jean-Luc  Smith")).toBe("jean luc smith");
  });
  it("BUG-219: strips a suffix only at the end of the name", () => {
    expect(normalizeName("J.R. Russell")).toBe("jr russell");
    expect(normalizeName("J.R. Russell")).not.toBe(normalizeName("Brady Russell"));
    expect(normalizeName("Marvin Harrison Jr.")).toBe("marvin harrison");
    expect(normalizeName("Marvin Harrison Jr. ")).toBe("marvin harrison");
    expect(normalizeName("Kenneth Walker III")).toBe("kenneth walker");
    expect(normalizeName("Michael Pittman Jr")).toBe(normalizeName("Michael Pittman"));
    expect(normalizeName("V")).toBe("v");
  });
  it("maps every source's team spelling to the nflverse code", () => {
    expect(normalizeTeam("LAR")).toBe("LA");
    expect(normalizeTeam("LVR")).toBe("LV");
    expect(normalizeTeam("WSH")).toBe("WAS");
    expect(normalizeTeam("JAC")).toBe("JAX");
    expect(normalizeTeam("GBP")).toBe("GB");
    expect(normalizeTeam("FA")).toBeUndefined();
    expect(normalizeTeam("")).toBeUndefined();
  });
  it("maps Yahoo defense labels by nickname or city", () => {
    expect(defenseTeam("Rams")).toBe("LA");
    expect(defenseTeam("Dallas")).toBe("DAL");
    expect(defenseTeam("49ers")).toBe("SF");
    expect(defenseTeam("Nowhere")).toBeUndefined();
  });
  it("normalizes positions", () => {
    expect(normalizePosition("DST")).toBe("DEF");
    expect(normalizePosition("PK")).toBe("K");
    expect(normalizePosition("LB")).toBeUndefined();
  });
});

describe("the 2026 crosswalk fixture", () => {
  it("loads thousands of players", () => {
    expect(index.size).toBeGreaterThan(5000);
  });
  it("finds HypeSeason's players by Yahoo id, Sleeper id and gsis id", () => {
    const allen = index.byId("yahoo", "30977");
    expect(allen?.name).toBe("Josh Allen");
    expect(allen?.position).toBe("QB");
    expect(allen?.team).toBe("BUF");
    expect(index.byId("sleeper", allen!.sleeperId!)?.id).toBe(allen!.id);
    expect(index.byId("gsis", allen!.gsisId!)?.id).toBe(allen!.id);
  });
  it("resolves 2025-26 rookies with no Yahoo id by exact name within a position", () => {
    const r = index.resolve({ kind: "yahoo", id: "41793", name: "Tetairoa McMillan", position: "WR" });
    expect(r?.via).toBe("name");
    expect(r?.player.team).toBe("CAR");
    expect(r?.player.gsisId).toMatch(/^00-/);
  });
  it("never guesses between two players with the same name", () => {
    const p = index.byExactName("Josh Allen", "QB");
    expect(p).toBeDefined();
    // Force an ambiguity.
    const dup = new PlayerIndex([
      { id: "a", name: "Mike Williams", position: "WR", team: "LAC" },
      { id: "b", name: "Mike Williams", position: "WR", team: "NYJ" },
    ]);
    expect(dup.byExactName("Mike Williams", "WR")).toBeUndefined();
    expect(dup.byExactName("Mike Williams", "WR", "NYJ")?.id).toBe("b");
  });
});

describe("merging sources", () => {
  it("rosters win on team and ids; DynastyProcess fills fantasypros ids and extra players", () => {
    const merged = mergeRecords(
      [{ id: "00-1", name: "A B", position: "RB", team: "DET", gsisId: "00-1", sleeperId: "1" }],
      [
        { id: "00-1", name: "A B", position: "RB", team: "LA", gsisId: "00-1", sleeperId: "1", fantasyprosId: "fp1" },
        { id: "sleeper:9", name: "Old Guy", position: "WR", sleeperId: "9" },
      ],
    );
    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({ team: "DET", fantasyprosId: "fp1" });
  });
  it("BUG-219: joins a third way, on name + position + team, only when one record on each side matches", () => {
    // As in the committed crosswalk: nflverse has the rookie by gsis id only, DynastyProcess by sleeper and espn id only.
    const roster = (): PlayerRecord[] => [
      { id: "00-0040984", name: "Dontae McMillan", position: "RB", team: "SEA", gsisId: "00-0040984" },
      { id: "00-0041161", name: "Le'Veon Moss", position: "RB", team: "MIA", gsisId: "00-0041161" },
      { id: "00-1", name: "Twin Name", position: "WR", team: "CHI", gsisId: "00-1" },
      { id: "00-2", name: "Twin Name", position: "WR", team: "CHI", gsisId: "00-2" },
      { id: "00-3", name: "Other Guy", position: "TE", team: "DAL", gsisId: "00-3", espnId: "e-3" },
      { id: "00-4", name: "Dup Source", position: "QB", team: "NYG", gsisId: "00-4" },
    ];
    const dp: PlayerRecord[] = [
      { id: "sleeper:13852", name: "Dontae McMillan", position: "RB", team: "SEA", sleeperId: "13852", espnId: "4427971" },
      { id: "name:leveon moss|RB", name: "Le’Veon Moss", position: "RB", team: "MIA", fantasyprosId: "27323", espnId: "4685470" },
      { id: "sleeper:1", name: "Twin Name", position: "WR", team: "CHI", sleeperId: "1" }, // two roster records: ambiguous
      { id: "sleeper:3", name: "Other Guy", position: "TE", team: "DAL", sleeperId: "3", espnId: "e-other" }, // an id disagrees
      { id: "sleeper:4", name: "Dup Source", position: "QB", team: "NYG", sleeperId: "4" }, // two source records: ambiguous
      { id: "sleeper:5", name: "Dup Source", position: "QB", team: "NYG", sleeperId: "5" },
      { id: "sleeper:6", name: "Dontae McMillan", position: "RB", team: "DEN", sleeperId: "6" }, // another team
    ];
    const ambiguous: Array<{ name: string; reason: string }> = [];
    const merged = mergeRecords(roster(), dp, { onAmbiguous: (a) => ambiguous.push({ name: a.secondary.name, reason: a.reason }) });
    expect(merged.find((r) => r.id === "00-0040984")).toMatchObject({ sleeperId: "13852", espnId: "4427971", team: "SEA" });
    expect(merged.find((r) => r.id === "00-0041161")).toMatchObject({ fantasyprosId: "27323", espnId: "4685470" });
    expect(merged.map((r) => r.id)).toEqual(["00-0040984", "00-0041161", "00-1", "00-2", "00-3", "00-4", "sleeper:1", "sleeper:3", "sleeper:4", "sleeper:5", "sleeper:6"]);
    expect(merged.find((r) => r.id === "00-3")!.sleeperId).toBeUndefined();
    expect(ambiguous).toEqual([
      { name: "Twin Name", reason: "2 records on the roster side" },
      { name: "Other Guy", reason: "their espn ids differ" },
      { name: "Dup Source", reason: "2 records on the source side" },
      { name: "Dup Source", reason: "2 records on the source side" },
    ]);
    // The gsis / sleeper joins run first, whatever the order: a name-only row never fills a gap a real id join fills.
    const real: PlayerRecord = { id: "00-0040984", name: "Dontae McMillan", position: "RB", team: "SEA", gsisId: "00-0040984", fantasyprosId: "fp-real" };
    const named: PlayerRecord = { id: "name:dontae mcmillan|RB", name: "Dontae McMillan", position: "RB", team: "SEA", fantasyprosId: "fp-wrong" };
    expect(mergeRecords(roster().slice(0, 1), [named, real])).toEqual([{ ...roster()[0], fantasyprosId: "fp-real" }, named]);
  });
  it("BUG-219: a roster row with a week that is not a number never outranks a later week", () => {
    const row = (week: string, team: string) => ({ gsis_id: "00-9", full_name: "A Player", position: "WR", team, week });
    expect(recordsFromNflverseRosters([row("NA", "DET"), row("3", "CHI"), row("5", "LA")])[0]).toMatchObject({ team: "LA" });
    expect(recordsFromNflverseRosters([row("x", "DET")])[0]).toMatchObject({ team: "DET" });
  });
  it("canonical ids prefer gsis, then sleeper, then yahoo, then name", () => {
    expect(canonicalId({ gsisId: "00-1", sleeperId: "2", name: "x", position: "QB" })).toBe("00-1");
    expect(canonicalId({ sleeperId: "2", name: "x", position: "QB" })).toBe("sleeper:2");
    expect(canonicalId({ yahooId: "3", name: "x", position: "QB" })).toBe("yahoo:3");
    expect(canonicalId({ name: "Some Rookie", position: "WR" })).toBe("name:some rookie|WR");
  });
});

describe("crosswalk overrides", () => {
  const header = "gsis_id,column,value,source\n";
  it("Croskey-Merritt's Yahoo id is in the committed crosswalk, from the overrides file", () => {
    const overrides = overridesFromFile(fixtureOverridesPath());
    expect(overrides).toContainEqual(expect.objectContaining({ gsisId: "00-0040242", column: "yahoo_id", value: "42010" }));
    expect(index.byId("yahoo", "42010")?.id).toBe("00-0040242");
    // Yahoo's team page abbreviates him, so only the id finds him.
    expect(index.resolve({ kind: "yahoo", id: "42010", name: "J. Croskey-Merritt", position: "RB" })).toMatchObject({ via: "yahoo", player: { name: "Jacory Croskey-Merritt" } });
    expect(index.byExactName("J. Croskey-Merritt", "RB")).toBeUndefined();
  });
  it("the committed crosswalk already carries every override, so a --from-fixture rebuild changes nothing", () => {
    const csv = readFileSync(fixtureCrosswalkPath(2026), "utf8");
    const records = recordsFromCrosswalkCsv(csv);
    const report = applyOverrides(records, overridesFromFile(fixtureOverridesPath()));
    expect(report.applied).toEqual([]);
    expect(report.replaced).toEqual([]);
    expect(crosswalkCsv(records)).toBe(csv);
  });
  it("fills a blank, reports a redundant row and a replaced source value", () => {
    const records = [
      { id: "00-0000001", name: "A", position: "RB" as const, gsisId: "00-0000001" },
      { id: "00-0000002", name: "B", position: "WR" as const, gsisId: "00-0000002", yahooId: "7" },
      { id: "00-0000003", name: "C", position: "TE" as const, gsisId: "00-0000003", yahooId: "8" },
    ];
    const report = applyOverrides(
      records,
      parseOverrides(`${header}00-0000001,yahoo_id,5,page\n00-0000002,yahoo_id,7,page\n00-0000003,yahoo_id,9,page\n`),
    );
    expect(report.applied.map((o) => o.gsisId)).toEqual(["00-0000001"]);
    expect(report.redundant.map((o) => o.gsisId)).toEqual(["00-0000002"]);
    expect(report.replaced).toEqual([expect.objectContaining({ gsisId: "00-0000003", was: "8", value: "9" })]);
    expect(records.map((r) => r.yahooId)).toEqual(["5", "7", "9"]);
  });
  it("stops on an unknown player, an id another player holds, or a row without a source", () => {
    const records = () => [
      { id: "00-0000001", name: "A", position: "RB" as const, gsisId: "00-0000001" },
      { id: "00-0000002", name: "B", position: "WR" as const, gsisId: "00-0000002", yahooId: "7" },
    ];
    expect(() => applyOverrides(records(), parseOverrides(`${header}00-0000009,yahoo_id,5,page\n`))).toThrow(/no player with gsis id 00-0000009/);
    expect(() => applyOverrides(records(), parseOverrides(`${header}00-0000001,yahoo_id,7,page\n`))).toThrow(/already B's/);
    expect(() => parseOverrides(`${header}00-0000001,yahoo_id,5,\n`)).toThrow(CrosswalkOverrideError);
    expect(() => parseOverrides(`${header}00-0000001,team,KC,page\n`)).toThrow(/column "team"/);
    expect(() => parseOverrides(`${header}Jacory,yahoo_id,5,page\n`)).toThrow(/not a gsis id/);
  });
});

describe("shared ids (audit BUG-054)", () => {
  it("a merge under one canonical id leaves no stale name entry behind", () => {
    const idx = new PlayerIndex([
      { id: "00-1", name: "Old Name", position: "WR", team: "KC", yahooId: "5" },
      { id: "00-1", name: "New Name", position: "WR", team: "SEA" },
    ]);
    expect(idx.byExactName("Old Name", "WR")).toBeUndefined();
    expect(idx.byExactName("New Name", "WR")).toMatchObject({ id: "00-1", team: "SEA", yahooId: "5" });
    // Every lookup returns the merged record, never the first one.
    expect(idx.byId("yahoo", "5")).toBe(idx.get("00-1"));
    // The same player listed twice under one id and name is one entry, holding the later team.
    const twice = new PlayerIndex([
      { id: "name:marcus pollard|TE", name: "Marcus Pollard", position: "TE", team: "IND" },
      { id: "name:marcus pollard|TE", name: "Marcus Pollard", position: "TE", team: "ATL" },
    ]);
    expect(twice.byExactName("Marcus Pollard", "TE")).toMatchObject({ team: "ATL" });
  });

  it("an id two different players carry resolves to neither, whatever the order", () => {
    const a = { id: "00-0032606", name: "Kyle Carter", position: "TE" as const, espnId: "2582138", pfrId: "CartKy01" };
    const b = { id: "00-0032430", name: "David Morgan", position: "TE" as const, team: "MIN" as const, espnId: "2582138", pfrId: "CartKy01", sleeperId: "3161" };
    for (const recs of [[a, b], [b, a]]) {
      const idx = new PlayerIndex(recs);
      expect(idx.byId("espn", "2582138")).toBeUndefined();
      expect(idx.resolve({ kind: "pfr", id: "CartKy01" })).toBeUndefined();
      // Their own ids still work.
      expect(idx.byId("sleeper", "3161")?.id).toBe("00-0032430");
    }
    // The committed crosswalk carried exactly this conflict until an override gave Morgan his own ids (nflverse).
    expect(index.byId("espn", "2582138")?.name).toBe("Kyle Carter");
    expect(index.byId("pfr", "MorgDa01")?.name).toBe("David Morgan");
  });

  it("the build check lists ids shared by different players, not one player listed twice", () => {
    const conflicts = sharedIdConflicts([
      { id: "00-1", name: "A One", position: "WR", espnId: "9", pfrId: "OneA00" },
      { id: "00-2", name: "B Two", position: "WR", espnId: "9" },
      { id: "00-3", name: "C Three", position: "RB", gsisId: "00-3" },
      { id: "00-3", name: "D Four", position: "RB", gsisId: "00-3" },
      { id: "name:tim brown|WR", name: "Tim Brown", position: "WR", pfrId: "BrowTi00" },
      { id: "name:tim brown|WR", name: "Tim Brown", position: "WR", team: "LV", pfrId: "BrowTi00" },
    ]);
    expect(conflicts.map((c) => `${c.kind} ${c.value}: ${c.players.map((p) => p.name).join(" | ")}`)).toEqual(["espn 9: A One | B Two", "gsis 00-3: C Three | D Four"]);
    expect(describeSharedIdConflicts([])).toEqual(["shared ids: none"]);
  });

  it("the committed crosswalk shares no id: the three pairs DynastyProcess mixed up are fixed by overrides and an exclusion", () => {
    // tools/build-crosswalk.ts stops on a shared id. The three pairs of Nov 3 2026 (audit BUG-054) were all DynastyProcess
    // rows carrying another player's ids: Morgan and Ripkowski got their own from nflverse's players.csv (overrides),
    // and the "Fred Williams" row, every id of it Kevin Smith's, is left out (exclusions).
    const records = recordsFromCrosswalkCsv(readFileSync(fixtureCrosswalkPath(2026), "utf8"));
    expect(sharedIdConflicts(records)).toEqual([]);
    expect(index.byId("gsis", "00-0031320")?.name).toBe("Kevin Smith");
    expect(index.byId("espn", "2574010")?.name).toBe("Alonzo Harris");
    expect(index.byId("pfr", "RipkAa00")?.name).toBe("Aaron Ripkowski");
    expect(records.filter((r) => r.name === "Fred Williams")).toEqual([]);
    // The committed files re-apply cleanly: every exclusion is already out, every override already in.
    const excluded = applyExclusions(records, exclusionsFromFile(fixtureExclusionsPath()));
    expect(excluded.kept).toHaveLength(records.length);
    expect(unmatchedExclusions(excluded).map((e) => e.name)).toEqual(["Fred Williams"]);
    expect(applyOverrides(excluded.kept, overridesFromFile(fixtureOverridesPath())).replaced).toEqual([]);
  });

  it("an exclusion leaves out a source row by its gsis id and name together, and says when it matched nothing", () => {
    const kevin = { id: "00-0031320", gsisId: "00-0031320", name: "Kevin Smith", position: "WR" as const, team: "SEA" as const, sleeperId: "2295" };
    const fred = { ...kevin, name: "Fred Williams", team: "KC" as const };
    const rows = parseExclusions('gsis_id,name,source\n00-0031320,Fred Williams,"DynastyProcess row with Kevin Smith\'s ids"\n');
    const r = applyExclusions([fred, kevin], rows);
    expect(r.kept).toEqual([kevin]);
    expect(sharedIdConflicts(r.kept)).toEqual([]);
    expect(describeExclusions(r)).toEqual(["exclusions: 1 source row(s) left out", "  left out: Fred Williams carrying gsis 00-0031320 (1 row)"]);
    // Fixed at the source: nothing matches, which the build from the sources treats as an error.
    const fixed = applyExclusions([kevin, { ...fred, id: "00-0030622", gsisId: "00-0030622", sleeperId: undefined }], rows);
    expect(fixed.kept).toHaveLength(2);
    expect(unmatchedExclusions(fixed).map((e) => e.gsisId)).toEqual(["00-0031320"]);
    expect(describeExclusions(fixed)[1]).toMatch(/matched nothing/);
    expect(() => parseExclusions("gsis_id,name,source\n00-0031320,,x\n")).toThrow(CrosswalkOverrideError);
    expect(() => parseExclusions("gsis_id,name,source\n00-0031320,Fred Williams,\n")).toThrow(/no source/);
    expect(() => parseExclusions("gsis_id,name,source\n31320,Fred Williams,x\n")).toThrow(/not a gsis id/);
  });
});
