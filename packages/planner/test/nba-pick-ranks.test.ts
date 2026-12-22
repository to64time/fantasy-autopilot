/**
 * A team's own first by its strength now (the brainstorm study's B2, nba-dynasty-v1.3; Kyle, Nov 5 2026): the ratio by
 * bucket and horizon, the live fit's table, `pickWindowValues` with an owner rank, and the league map pricing each pick
 * by its original team's rank (the map's own `nowRank`).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { DynastyFit } from "@fa/models";
import { type LeagueTeamInput, type PickRankRatios, dynastyPickTable, leagueMap, pickRankRatio, pickWindowValues, rankedPickValues, tradePickValues } from "../src";

const fit = JSON.parse(readFileSync(join(__dirname, "../../../fixtures/models/nba-dynasty-v1.json"), "utf8")) as DynastyFit;
const byRank: PickRankRatios = { rule: "own-first-by-rank", bucket: 5, horizons: [{ k: 0, ratios: [0.6, 0.8, 1, 1.05, 1.2, 1.3] }, { k: 1, ratios: [0.75, 0.9, 1, 1.05, 1.05, 1.2] }] };

describe("the owner-rank ratio", () => {
  it("prices a first this season and next by its owner's bucket; a second without its own row, later drafts and unknown owners keep the round's value", () => {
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
  it("the live fit (nba-dynasty-v1.6; B2 since v1.3, re-derived on the real picks in v1.6) carries B2's tables: firsts and seconds, this season and next, monotone at the ends", () => {
    const live = fit.draft.byRank!;
    expect(fit.version).toBe("nba-dynasty-v1.6");
    expect(live.horizons.map((h) => `${h.round ?? 1}/${h.k}`)).toEqual(["1/0", "1/1", "2/0", "2/1"]);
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
    // Seconds by their own row (v1.4); a pick two seasons out keeps the round's value.
    const r2 = fit.draft.byRank!.horizons.find((h) => h.round === 2 && h.k === 0)!.ratios;
    expect(pickWindowValues(fit, { year: 2027, round: 2 }, 2027, 1)).toEqual(pickWindowValues(fit, { year: 2027, round: 2 }, 2027).map((v) => Math.round(v * r2[0]!)));
    expect(pickWindowValues(fit, { year: 2029, round: 1 }, 2027, 1)).toEqual(pickWindowValues(fit, { year: 2029, round: 1 }, 2027));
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

describe("seconds by their own row (B2-2nd, nba-dynasty-v1.4)", () => {
  it("reads the row for the pick's round; v1.3's rows without a round are firsts", () => {
    const both: PickRankRatios = { rule: "own-first-by-rank", bucket: 5, horizons: [{ k: 0, ratios: [0.6, 1, 1, 1, 1, 1.3] }, { k: 0, round: 2, ratios: [0.7, 1, 1, 1, 1, 1.2] }] };
    expect(pickRankRatio(both, { year: 2027, round: 1 }, 2027, 1)).toBe(0.6);
    expect(pickRankRatio(both, { year: 2027, round: 2 }, 2027, 1)).toBe(0.7);
    expect(pickRankRatio(both, { year: 2027, round: 2 }, 2027, 30)).toBe(1.2);
    expect(pickRankRatio(both, { year: 2028, round: 2 }, 2027, 30)).toBe(1);
  });
});


describe("far-off picks in trades (Kyle's card, Dec 22 2026)", () => {
  const table = dynastyPickTable(fit, 2027);
  const sum = (a: readonly number[]) => a.reduce((s, v) => s + v, 0);
  const now1 = table.find((x) => x.year === 2027 && x.round === 1)!.values;

  it("keeps this draft's picks as the window values them, rank included", () => {
    expect(tradePickValues(table, byRank, { year: 2027, round: 1 }, 2027, 1)).toEqual(rankedPickValues(now1, byRank, { year: 2027, round: 1 }, 2027, 1));
    expect(tradePickValues(table, undefined, { year: 2027, round: 2 }, 2027, undefined)).toEqual(pickWindowValues(fit, { year: 2027, round: 2 }, 2027));
  });

  it("counts a later pick as this draft's of its round ×0.9 a year (its rank ratio kept), never zero past the window", () => {
    const y31 = tradePickValues(table, undefined, { year: 2031, round: 1 }, 2027, undefined);
    expect(sum(pickWindowValues(fit, { year: 2031, round: 1 }, 2027))).toBe(0);
    expect(sum(y31)).toBeCloseTo(sum(now1) * 0.9 ** 4, -1);
    expect(sum(tradePickValues(table, undefined, { year: 2040, round: 1 }, 2027, undefined))).toBeGreaterThan(0);
    // Next year's 1st of the best team: the ratio for k = 1 (0.75) still applies.
    expect(sum(tradePickValues(table, byRank, { year: 2028, round: 1 }, 2027, 1))).toBeCloseTo(sum(now1) * 0.9 * 0.75, -1);
    // A 2029 1st now counts more than the window gave it (two of its seasons were cut off).
    expect(sum(tradePickValues(table, undefined, { year: 2029, round: 1 }, 2027, undefined))).toBeGreaterThan(sum(pickWindowValues(fit, { year: 2029, round: 1 }, 2027)));
  });
});
