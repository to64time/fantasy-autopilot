/**
 * A team's own first by its strength now (the brainstorm study's B2, nba-dynasty-v1.3; Kyle, Nov 5 2026): the ratio by
 * bucket and horizon, the live fit's table, `pickWindowValues` with an owner rank, and the league map pricing each pick
 * by its original team's rank (the map's own `nowRank`).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { DynastyFit } from "@fa/models";
import { type LeagueTeamInput, type PickRankRatios, leagueMap, pickRankRatio, pickWindowValues, rankedPickValues } from "../src";

const fit = JSON.parse(readFileSync(join(__dirname, "../../../fixtures/models/nba-dynasty-v1.json"), "utf8")) as DynastyFit;
const byRank: PickRankRatios = { rule: "own-first-by-rank", bucket: 5, horizons: [{ k: 0, ratios: [0.6, 0.8, 1, 1.05, 1.2, 1.3] }, { k: 1, ratios: [0.75, 0.9, 1, 1.05, 1.05, 1.2] }] };

describe("the owner-rank ratio", () => {
  it("prices a first this season and next by its owner's bucket; seconds, later drafts and unknown owners keep the round's value", () => {
    expect(pickRankRatio(byRank, { year: 2027, round: 1 }, 2027, 1)).toBe(0.6);
    expect(pickRankRatio(byRank, { year: 2027, round: 1 }, 2027, 5)).toBe(0.6);
    expect(pickRankRatio(byRank, { year: 2027, round: 1 }, 2027, 6)).toBe(0.8);
    expect(pickRankRatio(byRank, { year: 2027, round: 1 }, 2027, 30)).toBe(1.3);
    expect(pickRankRatio(byRank, { year: 2028, round: 1 }, 2027, 30)).toBe(1.2);
    expect(pickRankRatio(byRank, { year: 2029, round: 1 }, 2027, 30)).toBe(1);
    expect(pickRankRatio(byRank, { year: 2027, round: 2 }, 2027, 30)).toBe(1);
    expect(pickRankRatio(byRank, { year: 2027, round: 1 }, 2027, undefined)).toBe(1);
    expect(pickRankRatio(undefined, { year: 2027, round: 1 }, 2027, 30)).toBe(1);
    expect(rankedPickValues([0, 1000, 1001], byRank, { year: 2027, round: 1 }, 2027, 1)).toEqual([0, 600, 601]);
  });
  it("the live fit (nba-dynasty-v1.3) carries B2's table: this season and next, monotone at the ends", () => {
    const live = fit.draft.byRank!;
    expect(fit.version).toBe("nba-dynasty-v1.3");
    expect(live.horizons.map((h) => h.k)).toEqual([0, 1]);
    for (const h of live.horizons) {
      expect(h.ratios).toHaveLength(6);
      expect(h.ratios[0]!).toBeLessThan(1);
      expect(h.ratios[5]!).toBeGreaterThan(1);
    }
    // v1.2's round values stay underneath.
    expect(fit.draft.round?.rule).toBe("spread");
  });
  it("pickWindowValues scales the round's values by the owner's rank, and leaves them without one", () => {
    const plain = pickWindowValues(fit, { year: 2027, round: 1 }, 2027);
    const top = pickWindowValues(fit, { year: 2027, round: 1 }, 2027, 1);
    const bottom = pickWindowValues(fit, { year: 2027, round: 1 }, 2027, 30);
    const r = fit.draft.byRank!.horizons[0]!.ratios;
    expect(top).toEqual(plain.map((v) => Math.round(v * r[0]!)));
    expect(bottom).toEqual(plain.map((v) => Math.round(v * r[5]!)));
    expect(pickWindowValues(fit, { year: 2027, round: 2 }, 2027, 1)).toEqual(pickWindowValues(fit, { year: 2027, round: 2 }, 2027));
  });
});

describe("the map prices each pick by its original team's rank", () => {
  const team = (i: number, level: number): LeagueTeamInput => ({
    teamId: `t${i}`,
    name: `Team ${i}`,
    players: Array.from({ length: 8 }, (_, j) => ({ id: `t${i}p${j}`, name: `P${i}-${j}`, positions: ["G", "F", "C"], status: "active" as const })),
    assets: Array.from({ length: 8 }, (_, j) => ({ id: `t${i}p${j}`, name: `P${i}-${j}`, kind: "player" as const, values: [level, level, level, level, level] })),
  });
  it("hands pickValues the owner's nowRank, by team id or by the pick's code", () => {
    const strong = { ...team(0, 1000), picks: [{ year: 2027, round: 1 as const, from: "WEA", fromTeamId: "t1" }] };
    const weak = { ...team(1, 100), picks: [{ year: 2027, round: 1 as const, from: "STR", fromTeamId: "t0" }, { year: 2028, round: 1 as const, from: "WEA" }] };
    const mid = team(2, 500);
    const seen: Array<[string, number | undefined]> = [];
    const map = leagueMap([strong, weak, mid], { decay: 0.9, seasons: 5, pickValues: (p, rank) => (seen.push([`${p.year}${p.from}`, rank]), [0, 0, 0, 0, 0]) });
    const nowRank = new Map(map.map((t) => [t.teamId, t.nowRank]));
    expect(nowRank.get("t0")).toBe(1);
    expect(nowRank.get("t1")).toBe(3);
    // The strong team holds the weak team's first (rank 3); the weak team holds the strong team's (rank 1) and its own
    // 2028 first by code ("WEA" → t1, read from the other pick that names it).
    expect(seen).toEqual([["2027WEA", 3], ["2027STR", 1], ["2028WEA", 3]]);
  });
});
