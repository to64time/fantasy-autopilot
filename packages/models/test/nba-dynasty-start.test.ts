/**
 * Study C's model pieces (docs/NBA-DYNASTY.md → C): the season's start after each team's first N games, the start
 * features, the C1 / C2 design rows, and the projection that uses a shipped checkpoint only for k ≥ 2, only for a player
 * with a game, and only from the smallest shipped checkpoint on.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { NbaPlayerGame } from "@fa/ingest";
import { requireRuleset } from "@fa/rules";
import { type DynastyFit, agingDesign, projectSeasonAhead, projectSeasonAheadStart, seasonStartLines, startCheckpoint, startDesign, startFeatures } from "../src/nba/dynasty";

const root = new URL("../../../", import.meta.url).pathname;
const ruleset = requireRuleset(JSON.parse(readFileSync(`${root}leagues/hawks/ruleset.v1.json`, "utf8")));
const game = (gameId: string, date: string, team: string, athleteId: string, pts: number, min = 30): NbaPlayerGame => ({ gameId, season: 2027, seasonType: 2, gameDate: date, athleteId, name: athleteId, team: team as NbaPlayerGame["team"], home: true, position: "G", starter: true, dnp: min === 0, stats: { min, pts, reb: 0, ast: 0 } });

describe("the season's start", () => {
  const games = [
    game("g1", "2026-10-21", "ATL", "a", 20), game("g1", "2026-10-21", "ATL", "b", 0, 0),
    game("g2", "2026-10-23", "ATL", "a", 30), game("g2", "2026-10-23", "ATL", "b", 10),
    game("g3", "2026-10-25", "ATL", "a", 10), game("g3", "2026-10-25", "ATL", "b", 12),
    game("g4", "2026-10-20", "BOS", "c", 25),
    game("x1", "2026-10-15", "ATL", "a", 99, 30), // preseason: not counted
  ].map((g, i) => (g.gameId === "x1" ? { ...g, seasonType: 1 } : g));
  it("takes each team's first N games by date and counts a player's games (minutes > 0) and points among them", () => {
    const two = seasonStartLines(games, ruleset, 2);
    expect(two.teamGames.get("ATL")).toBe(2);
    expect(two.teamGames.get("BOS")).toBe(1);
    expect(two.players.get("a")!.g).toBe(2);
    expect(two.players.get("b")!.g).toBe(1); // a DNP in g1 is not a game
    expect(startFeatures(two.players, "a", 2)).toMatchObject({ n: 2, g: 2, avail: 1 });
    expect(startFeatures(two.players, "b", 2)).toMatchObject({ n: 2, g: 1, avail: 0.5 });
    expect(startFeatures(two.players, "zz", 2)).toEqual({ n: 2, g: 0, rate: 0, avail: 0 });
    const all = seasonStartLines(games, ruleset, 60);
    expect(all.teamGames.get("ATL")).toBe(3);
    expect(all.players.get("a")!.points).toBeGreaterThan(two.players.get("a")!.points);
  });
  it("a player traded this season has games among two teams' first N: his availability stays a share, at most 1 (audit BUG-121)", () => {
    const traded = [
      game("a1", "2026-10-21", "ATL", "t", 20), game("a2", "2026-10-23", "ATL", "t", 20),
      game("b1", "2026-10-26", "BOS", "t", 20), game("b2", "2026-10-28", "BOS", "t", 20),
    ];
    const lines = seasonStartLines(traded, ruleset, 2);
    expect(lines.players.get("t")!.g).toBe(4); // two of ATL's first two and two of BOS's
    const f = startFeatures(lines.players, "t", 2);
    expect(f.g).toBe(4);
    expect(f.avail).toBe(1);
    expect(f.rate).toBeGreaterThan(0);
  });

  it("C1 blends the rate, C2 adds six terms; the projection uses the largest checkpoint at or under n, for k ≥ 2 with a game", () => {
    const f = { p0: 1500, p1: 1400, p2: 1300, rate: 1600, age: 25 };
    const s = { n: 12, g: 10, rate: 2000, avail: 10 / 12 };
    const c1 = startDesign("C1", f, s, undefined, 20);
    expect(c1).toHaveLength(15);
    expect(c1[12]).toBeCloseTo((10 * 2000 + 20 * 1600) / 30, 6); // the blended rate × 1
    const c2 = startDesign("C2", f, s);
    expect(c2).toHaveLength(21);
    expect(c2.slice(0, 15)).toEqual(agingDesign("A2", f));
    expect(c2[15]).toBe(2000);
    expect(c2[18]).toBeCloseTo(10 / 12, 9);
    const fit: DynastyFit = {
      version: "t", fittedAt: "", window: { seasons: 5, decay: 0.9 }, seasonGames: 82, draft: { rule: "R0", years: [] },
      aging: {
        rule: "A2", ageCenter: 27, ageMin: 19, ageMax: 39,
        horizons: [2, 3, 4, 5].map((k) => ({ k, coef: [1000, ...new Array(14).fill(0)] })),
        start: { rule: "C2", checkpoints: [{ n: 5, horizons: [{ k: 2, coef: [500, ...new Array(14).fill(0), 0.5, ...new Array(5).fill(0)] }] }, { n: 10, horizons: [{ k: 2, coef: [600, ...new Array(14).fill(0), 0.25, ...new Array(5).fill(0)] }] }] },
      },
    };
    expect(startCheckpoint(fit, 4)).toBeUndefined();
    expect(startCheckpoint(fit, 7)!.n).toBe(5);
    expect(startCheckpoint(fit, 60)!.n).toBe(10);
    expect(projectSeasonAhead(fit, f, 2)).toBe(1000);
    expect(projectSeasonAheadStart(fit, f, s, 2)).toEqual({ value: 600 + 0.25 * 2000, used: true, checkpoint: 10 });
    expect(projectSeasonAheadStart(fit, f, { ...s, n: 6 }, 2)).toEqual({ value: 500 + 0.5 * 2000, used: true, checkpoint: 5 });
    expect(projectSeasonAheadStart(fit, f, { ...s, n: 3 }, 2)).toEqual({ value: 1000, used: false }); // below the smallest checkpoint
    expect(projectSeasonAheadStart(fit, f, { n: 12, g: 0, rate: 0, avail: 0 }, 2)).toEqual({ value: 1000, used: false }); // no game yet
    expect(projectSeasonAheadStart(fit, f, s, 1)).toEqual({ value: 1000, used: false }); // this season is the daily projection's
    expect(projectSeasonAheadStart(fit, f, s, 3)).toEqual({ value: 1000, used: false }); // no k=3 fit at that checkpoint
    expect(projectSeasonAheadStart(fit, f, undefined, 2)).toEqual({ value: 1000, used: false });
    expect(projectSeasonAheadStart({ ...fit, aging: { ...fit.aging, start: undefined } }, f, s, 2)).toEqual({ value: 1000, used: false });
  });
});
