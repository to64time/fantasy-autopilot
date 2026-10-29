import { readFileSync } from "node:fs";
import type { NbaPlayerGame } from "@fa/ingest";
import type { NbaFit } from "@fa/models";
import { requireRuleset } from "@fa/rules";
import { describe, expect, it } from "vitest";
import { appearanceRate } from "@fa/models";
import { ROS_RETURN_BUCKETS, buildNbaDays, fitLiftRates, matchupStudy, playShareStudy, prescore, rosReturnSamples, scoreRosRule } from "../src";

const ruleset = requireRuleset(JSON.parse(readFileSync(new URL("../../../leagues/hawks/ruleset.v1.json", import.meta.url), "utf8")));
const fit = JSON.parse(readFileSync(new URL("../../../fixtures/models/nba-v1.json", import.meta.url), "utf8")) as NbaFit;

function row(gameDate: string, athleteId: string, team: "ATL" | "BOS", min: number, pts: number, position = "G"): NbaPlayerGame {
  return { gameId: `${gameDate}-${team}`, season: 2026, seasonType: 2, gameDate, athleteId, name: athleteId, team, opponent: team === "ATL" ? "BOS" : "ATL", home: team === "ATL", position, starter: min > 20, dnp: min === 0, reason: min === 0 ? "COACH'S DECISION" : undefined, stats: { min, pts, reb: 0, oreb: 0, dreb: 0, ast: 0, stl: 0, blk: 0, tov: 0, fgm: 0, fga: 0, fg_miss: 0, fg3m: 0, fg3a: 0, ftm: 0, fta: 0, ft_miss: 0, pf: 0, plus_minus: 0 } };
}

describe("round 3 studies on synthetic days", () => {
  // 40 game days; "a" always plays, "b" plays every other game, "c" never after the first game.
  const dates = Array.from({ length: 40 }, (_, i) => `2025-11-${String(1 + (i % 28)).padStart(2, "0")}`).map((d, i) => (i < 28 ? d : `2025-12-${String(i - 27).padStart(2, "0")}`));
  const games: NbaPlayerGame[] = [];
  dates.forEach((d, i) => {
    games.push(row(d, "a", "ATL", 30, 20), row(d, "b", "ATL", i % 2 ? 20 : 0, i % 2 ? 10 : 0), row(d, "c", "ATL", i === 0 ? 10 : 0, i === 0 ? 4 : 0));
    games.push(row(d, "x", "BOS", 30, 25), row(d, "y", "BOS", 25, 12));
  });
  const days = buildNbaDays(games, ruleset);
  prescore(days, ruleset);
  it("playShareStudy: a flat rule and a reactive rule are scored against the realized share over the next games", () => {
    const r = playShareStudy(days, fit, [2026], 20);
    expect(r).toHaveLength(5);
    expect(r[0]!.n).toBeGreaterThan(0);
    for (const x of r) expect(Number.isFinite(x.mse)).toBe(true);
    // The league-rate rule says 0.64 for everyone; "a" (always plays) and "c" (never) are both far off, so it is not the best.
    const league = r.find((x) => x.name.startsWith("P4"))!;
    const twenty = r.find((x) => x.name.startsWith("P3"))!;
    expect(twenty.mse).toBeLessThan(league.mse);
  });
  it("matchupStudy: too few players a day means no matchups, without throwing", () => {
    const r = matchupStudy(days, fit, ruleset, [2026], undefined, { pairsPerDay: 2, draws: 50 });
    expect(r).toHaveLength(5);
    expect(r[0]!.matchups).toBe(0);
  });
});

describe("round 5: the rest of the season after a return, on synthetic days", () => {
  // 40 game days; "r" plays the first 10, sits 7 (DNP rows: still in the pool), then plays every game; "a" always plays.
  const dates = Array.from({ length: 40 }, (_, i) => (i < 28 ? `2025-11-${String(1 + i).padStart(2, "0")}` : `2025-12-${String(i - 27).padStart(2, "0")}`));
  const games: NbaPlayerGame[] = [];
  dates.forEach((d, i) => {
    games.push(row(d, "r", "ATL", i >= 10 && i < 17 ? 0 : 28, 14), row(d, "a", "ATL", 30, 20));
    games.push(row(d, "x", "BOS", 30, 25));
  });
  const days = buildNbaDays(games, ruleset);
  const samples = rosReturnSamples(days, [2026], 5);
  it("marks the samples after his return with the games since, as a rotation player; the target is the realized share", () => {
    const back = samples.filter((s) => s.since !== undefined);
    expect(back.length).toBeGreaterThan(0);
    expect(Math.min(...back.map((s) => s.since!))).toBe(1);
    expect(back.every((s) => s.target === 1)).toBe(true);
    // A rotation player while 3+ of his games before the gap are still in the 20-game window (10 or fewer games since).
    expect(back.filter((s) => s.since! <= 10).every((s) => s.rotation)).toBe(true);
    expect(back.filter((s) => s.since! >= 11).every((s) => !s.rotation)).toBe(true);
    // Every sample has 10+ of the next 20 games on record.
    expect(samples.every((s) => s.target >= 0 && s.target <= 1)).toBe(true);
  });
  it("scores a rule on the returned samples by bucket; the lift's rates lean toward the realized share", () => {
    const live = (flags: readonly boolean[]) => appearanceRate(flags, fit.params);
    const score = scoreRosRule(samples, "live", live);
    expect(score.returned.n).toBe(samples.filter((s) => s.since !== undefined).length);
    expect(score.returned.bias).toBeLessThan(0); // he plays every game; the absence holds the rule down
    expect(score.byBucket).toHaveLength(ROS_RETURN_BUCKETS.length);
    expect(score.byBucket[0]!.n).toBe(1);
    const rates = fitLiftRates(score);
    expect(rates).toHaveLength(ROS_RETURN_BUCKETS.length);
    expect(rates[0]!).toBeGreaterThan(score.byBucket[0]!.predicted);
    expect(rates[0]!).toBeLessThan(1);
  });
});
