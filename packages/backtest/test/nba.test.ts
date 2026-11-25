import { readFileSync } from "node:fs";
import type { NbaPlayerGame } from "@fa/ingest";
import { requireRuleset } from "@fa/rules";
import { describe, expect, it } from "vitest";
import { type NbaVariant, buildNbaDays, fitContext, leaguePriors, lineupStudy, prescore, runPass } from "../src/nba";

const ruleset = requireRuleset(JSON.parse(readFileSync(new URL("../../../leagues/hawks/ruleset.v1.json", import.meta.url), "utf8")));

function row(gameDate: string, athleteId: string, team: "ATL" | "BOS", min: number, pts: number, extra: Partial<NbaPlayerGame> = {}): NbaPlayerGame {
  return {
    gameId: `${gameDate}-${team}`,
    season: 2026,
    seasonType: 2,
    gameDate,
    athleteId,
    name: athleteId,
    team,
    opponent: team === "ATL" ? "BOS" : "ATL",
    home: team === "ATL",
    position: athleteId.startsWith("c") ? "C" : athleteId.startsWith("f") ? "F" : "G",
    starter: min > 20,
    dnp: min === 0,
    reason: min === 0 ? "COACH'S DECISION" : undefined,
    stats: { min, pts, reb: 0, oreb: 0, dreb: 0, ast: 0, stl: 0, blk: 0, tov: 0, fgm: 0, fga: 0, fg_miss: 0, fg3m: 0, fg3a: 0, ftm: 0, fta: 0, ft_miss: 0, pf: 0, plus_minus: 0 },
    ...extra,
  };
}

describe("NBA backtest samples", () => {
  it("pools players from the team's recent games, counts an absence as not played, and sees a back-to-back", () => {
    const d1 = "2025-11-01";
    const d2 = "2025-11-02";
    const d3 = "2025-11-05";
    const games = [
      row(d1, "g1", "ATL", 30, 20), row(d1, "g2", "ATL", 0, 0), row(d1, "c1", "BOS", 25, 15),
      row(d2, "g1", "ATL", 32, 22), /* g2 absent */ row(d2, "c1", "BOS", 0, 0),
      row(d3, "g1", "ATL", 28, 18), row(d3, "g2", "ATL", 10, 4), row(d3, "c1", "BOS", 30, 20),
    ];
    const days = buildNbaDays(games, ruleset);
    expect(days.map((d) => d.gameDate)).toEqual([d1, d2, d3]);
    // Nobody had appeared before: each first game is a sample with no flags yet (audit BUG-145; it used to be skipped).
    expect(days[0]!.samples.map((s) => [s.athleteId, s.played, s.appearances.length])).toEqual([["g1", true, 0], ["g2", false, 0], ["c1", true, 0]]);
    const day2 = new Map(days[1]!.samples.map((s) => [s.athleteId, s]));
    expect(day2.get("g1")).toMatchObject({ played: true, points: 22, team: "ATL", context: { home: true, backToBack: true }, appearances: [true] });
    expect(day2.get("g2")).toMatchObject({ played: false, points: 0, appearances: [false] });
    expect(day2.get("c1")).toMatchObject({ played: false, context: { home: false, backToBack: true } });
    const day3 = new Map(days[2]!.samples.map((s) => [s.athleteId, s]));
    expect(day3.get("g2")).toMatchObject({ played: true, points: 4, appearances: [false, false], context: { backToBack: false } });
    expect(day3.get("g1")!.appearances).toEqual([true, true]);
  });
  it("runs the passes: V0 is the mean of the last games, M2 projects, errors and Brier are scored, context is fitted", () => {
    const games: NbaPlayerGame[] = [];
    const dates = Array.from({ length: 30 }, (_, i) => `2025-11-${String(i + 1).padStart(2, "0")}`);
    for (const d of dates) {
      games.push(row(d, "g1", "ATL", 30, 20), row(d, "g2", "ATL", 20, 10), row(d, "f1", "ATL", 25, 15), row(d, "f2", "ATL", 15, 8), row(d, "c1", "ATL", 28, 22));
      games.push(row(d, "g3", "BOS", 30, 25), row(d, "g4", "BOS", 20, 12), row(d, "f3", "BOS", 25, 14), row(d, "f4", "BOS", 15, 6), row(d, "c2", "BOS", 28, 18), row(d, "c3", "BOS", 0, 0));
    }
    const days = buildNbaDays(games, ruleset);
    prescore(days, ruleset);
    const league = leaguePriors(days, [2026], ruleset);
    expect(league.playRate).toBeCloseTo(10 / 11, 6);
    const params = { points: { halfLife: 0, shrinkGames: 0 }, minutes: { halfLife: 3, shrinkGames: 0 }, rate: { halfLife: 15, shrinkMinutes: 100 }, seasonCarry: 1, league, appearance: { games: 3, shrinkGames: 1 } };
    const variants: NbaVariant[] = [
      { name: "v0", kind: "v0" },
      { name: "m2", kind: "fit", method: "minutes-rate", params },
      { name: "m2+a1", kind: "fit", method: "minutes-rate", params, useAppearance: true },
    ];
    const pass = runPass(days, variants, { score: [2026], detail: true, contextFacts: 1 });
    // Every line repeats, so V0's error is 0 once a player has history; M2's rate is shrunk toward the league, so it is not.
    expect(pass.errors[0]!.rmse).toBeCloseTo(0, 9);
    expect(pass.errors[1]!.rmse).toBeGreaterThan(0);
    expect(pass.errors[0]!.band.n).toBeGreaterThan(0);
    // c3 never plays: V0 says P=1 for him, A1 learns ~0.
    expect(pass.brier[0]!).toBeGreaterThan(pass.brier[2]!);
    expect(pass.calibration!.some((b) => b.n > 0)).toBe(true);
    const ctx = fitContext(pass.contextFacts!)!;
    expect(ctx.home * ctx.away).toBeGreaterThan(0);
    expect(Number.isFinite(ctx.opponentExponent)).toBe(true);
    // The lineup study needs 40 players a day; with 11 it reports nothing, without throwing.
    const study = lineupStudy(ruleset, pass.details!, variants, 5);
    expect(study.rosterDays).toBe(0);
  });
  it("refuses a pass over days nobody scored, instead of folding every game as 0 points (audit BUG-230)", () => {
    const games: NbaPlayerGame[] = [];
    for (const d of ["2025-11-01", "2025-11-02"]) games.push(row(d, "g1", "ATL", 30, 20), row(d, "c1", "BOS", 28, 22));
    const days = buildNbaDays(games, ruleset);
    const variants: NbaVariant[] = [{ name: "v0", kind: "v0" }];
    expect(() => runPass(days, variants, { score: [2026] })).toThrow(/prescore/);
    prescore(days, ruleset);
    expect(runPass(days, variants, { score: [2026] }).errors[0]!.n).toBeGreaterThan(0);
  });
  it("averages each variant's Spearman over the days it was computed on (audit BUG-230)", () => {
    // Two days of 40 players who all played; V0 projects everyone (rank order = points), the other variant only 5 players
    // on the second day (fewer than 10 pairs: no Spearman that day). Both are perfect wherever computed.
    const dayOf = (gameDate: string, projected: number) => ({
      gameDate,
      season: 2026,
      players: Array.from({ length: 40 }, (_, j) => ({ athleteId: `p${j}`, position: "G", played: true, points: j, appearances: [], expected: [j, j < projected ? j : undefined], pPlay: [1, 1], v0Weight: j })),
    });
    const variants: NbaVariant[] = [{ name: "v0", kind: "v0" }, { name: "sparse", kind: "v0" }];
    const study = lineupStudy(ruleset, [dayOf("2025-11-01", 40), dayOf("2025-11-02", 5)], variants, 1);
    expect(study.spearman[0]).toBeCloseTo(1, 12);
    expect(study.spearman[1]).toBeCloseTo(1, 12); // was 0.5: the second day counted in its divisor
  });
});
