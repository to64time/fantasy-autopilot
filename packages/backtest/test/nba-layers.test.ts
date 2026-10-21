import { readFileSync } from "node:fs";
import type { NbaPlayerGame } from "@fa/ingest";
import type { NbaFit } from "@fa/models";
import { requireRuleset } from "@fa/rules";
import { describe, expect, it } from "vitest";
import { buildNbaDays, matchupStudy, playShareStudy, prescore } from "../src";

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
