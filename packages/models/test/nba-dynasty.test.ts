import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { NbaPlayerGame } from "@fa/ingest";
import { requireRuleset } from "@fa/rules";
import { describe, expect, it } from "vitest";
import { type DynastyFit, ageInSeason, agingDesign, buildDynastySeason, draftSlotValue, dynastyFeatures, projectSeasonAhead, roundPickValue, windowWeights } from "../src";

const root = join(__dirname, "../../..");
const fit = JSON.parse(readFileSync(join(root, "fixtures/models/nba-dynasty-v1.json"), "utf8")) as DynastyFit;
const ruleset = requireRuleset(JSON.parse(readFileSync(join(root, "leagues/hawks/ruleset.v1.json"), "utf8")));

const game = (gameId: string, athleteId: string, team: "ATL" | "BOS", min: number, pts: number): NbaPlayerGame => ({
  gameId,
  season: 2026,
  seasonType: 2,
  gameDate: "2026-01-01",
  athleteId,
  name: athleteId,
  team,
  home: true,
  position: "G",
  starter: true,
  dnp: min === 0,
  stats: { min, pts, reb: 0, oreb: 0, dreb: 0, ast: 0, stl: 0, blk: 0, tov: 0, fgm: 0, fga: 0, fg_miss: 0, fg3m: 0, fg3a: 0, ftm: 0, fta: 0, ft_miss: 0, pf: 0, plus_minus: 0 },
});

describe("NBA dynasty model", () => {
  it("ages on June 30 of the season's end year (the NBA-Stats convention)", () => {
    expect(ageInSeason("2000-06-30", 2027)).toBe(27);
    expect(ageInSeason("2000-07-01", 2027)).toBe(26);
    expect(ageInSeason("not a date", 2027)).toBeUndefined();
  });

  it("builds the A2 design row: five terms times (1, x, x²), age clipped to 19-39", () => {
    const f = { p0: 2000, p1: 1800, p2: 1500, rate: 2100, age: 30 };
    expect(agingDesign("B1", f)).toEqual([1, 2000, 1800, 1500]);
    const row = agingDesign("A2", f);
    expect(row).toHaveLength(15);
    expect(row.slice(0, 3)).toEqual([1, 3, 9]);
    expect(row.slice(12)).toEqual([2100, 6300, 18900]);
    expect(agingDesign("A1", { ...f, age: 50 }).slice(0, 3)).toEqual([1, 12, 144]);
  });

  it("the shipped fit: A2 aging, S1 draft slots, Kyle's 5-season window at 0.9", () => {
    expect(fit.aging.rule).toBe("A2");
    expect(fit.aging.lostSeason).toBe("asIs");
    expect(fit.draft.rule).toBe("S1");
    expect(windowWeights(fit).map((w) => Math.round(w * 1000) / 1000)).toEqual([1, 0.9, 0.81, 0.729, 0.656]);
  });

  it("a younger player at the same level holds his value longer", () => {
    const at = (age: number) => [1, 2, 3, 4, 5].map((k) => projectSeasonAhead(fit, { p0: 2000, p1: 1900, p2: 1800, rate: 2100, age }, k));
    const young = at(22);
    const old = at(33);
    for (let k = 0; k < 5; k++) expect(young[k]!).toBeGreaterThan(old[k]!);
    expect(old[4]!).toBeLessThan(old[0]!);
    // never negative, B0 carries the season forward
    expect(projectSeasonAhead(fit, { p0: 0, p1: 0, p2: 0, rate: 0, age: 39 }, 5)).toBeGreaterThanOrEqual(0);
    expect(projectSeasonAhead({ ...fit, aging: { ...fit.aging, rule: "B0" } }, { p0: 1234, p1: 0, p2: 0, rate: 0, age: 30 }, 3)).toBe(1234);
  });

  it("an earlier draft slot is worth more, and a round's pick is its slots' mean (or the round's spread values, v1.2)", () => {
    expect(draftSlotValue(fit, 1, 3)).toBeGreaterThan(draftSlotValue(fit, 10, 3));
    expect(draftSlotValue(fit, 10, 3)).toBeGreaterThan(draftSlotValue(fit, 45, 3));
    // Without the spread values (v1.1 and before): the mean of the round's 30 slots.
    const slotsOnly = { ...fit, draft: { rule: fit.draft.rule, years: fit.draft.years } };
    const mean = Array.from({ length: 30 }, (_, i) => draftSlotValue(slotsOnly, i + 1, 2)).reduce((s, v) => s + v, 0) / 30;
    expect(roundPickValue(slotsOnly, 1, 2)).toBeCloseTo(mean, 6);
    expect(roundPickValue(slotsOnly, 1, 2)).toBeGreaterThan(roundPickValue(slotsOnly, 2, 2));
    // The live fit (nba-dynasty-v1.2, B1): the spread values, above the slot mean for a first.
    expect(fit.draft.round?.rule).toBe("spread");
    expect(roundPickValue(fit, 1, 2)).toBeGreaterThan(roundPickValue(slotsOnly, 1, 2));
    expect(roundPickValue(fit, 1, 2)).toBeGreaterThan(roundPickValue(fit, 2, 2));
    // A fit with the round's spread values (B1, Nov 5 2026) reads them; slot values are unchanged; a later year uses the last.
    const spread = { ...fit, draft: { ...fit.draft, round: { rule: "spread" as const, rosters: "test", years: [{ y: 1, round1: 900, round2: 150, sixth: 800 }, { y: 2, round1: 1000, round2: 200, sixth: 750 }] } } };
    expect(roundPickValue(spread, 1, 2)).toBe(1000);
    expect(roundPickValue(spread, 2, 1)).toBe(150);
    expect(roundPickValue(spread, 1, 5)).toBe(1000);
    expect(draftSlotValue(spread, 10, 3)).toBe(draftSlotValue(fit, 10, 3));
  });

  it("a pick is worth nothing before its rookie season, not the last career year's value (audit BUG-215)", () => {
    const spread = { ...fit, draft: { ...fit.draft, round: { rule: "spread" as const, rosters: "test", years: [{ y: 1, round1: 900, round2: 150, sixth: 800 }, { y: 2, round1: 1000, round2: 200, sixth: 750 }] } } };
    for (const y of [0, -1]) {
      expect(draftSlotValue(fit, 3, y)).toBe(0);
      expect(roundPickValue(fit, 1, y)).toBe(0);
      expect(roundPickValue(spread, 2, y)).toBe(0);
    }
    expect(draftSlotValue(fit, 3, 1)).toBeGreaterThan(0);
    expect(roundPickValue(spread, 1, 1)).toBe(900);
  });

  it("season lines scale a season's points to 82 games by the median team's count; DNPs are not games", () => {
    const games: NbaPlayerGame[] = [];
    for (let g = 0; g < 41; g++) {
      games.push(game(`g${g}`, "a", "ATL", 30, 20));
      games.push(game(`g${g}`, "b", "BOS", g < 10 ? 25 : 0, 10));
    }
    const s = buildDynastySeason(2012, games, ruleset);
    expect(s.length).toBe(41);
    expect(s.lines.get("a")).toMatchObject({ games: 41, points: 820, scaled: 1640 });
    expect(s.lines.get("b")).toMatchObject({ games: 10, points: 100, scaled: 200 });
    const f = dynastyFeatures("b", new Map([[2012, s]]), 2012, 25);
    expect(f).toEqual({ p0: 200, p1: 0, p2: 0, rate: 820, age: 25 });
  });
});
