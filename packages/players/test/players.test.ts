import { describe, expect, it } from "vitest";
import {
  PlayerIndex,
  canonicalId,
  defenseTeam,
  fixtureCrosswalkPath,
  indexFromCrosswalkFile,
  mergeRecords,
  normalizeName,
  normalizePosition,
  normalizeTeam,
} from "../src/index";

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
