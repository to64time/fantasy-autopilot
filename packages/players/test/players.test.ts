import { describe, expect, it } from "vitest";
import {
  CrosswalkOverrideError,
  PlayerIndex,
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
  recordsFromCrosswalkCsv,
  crosswalkCsv,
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
