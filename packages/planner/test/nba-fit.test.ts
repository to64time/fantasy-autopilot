/** The fitted path of the daily expectation and the day-context helpers (docs/NBA-MODEL.md). */
import { readFileSync } from "node:fs";
import type { NbaGame, NbaPlayerGame } from "@fa/ingest";
import type { NbaFit } from "@fa/models";
import { requireRuleset } from "@fa/rules";
import { describe, expect, it } from "vitest";
import { dailyExpectation, latestBoxDay, nbaAppearances, nbaDayContexts } from "../src/nba";

const ruleset = requireRuleset(JSON.parse(readFileSync(new URL("../../../leagues/hawks/ruleset.v1.json", import.meta.url), "utf8")));
const fit = JSON.parse(readFileSync(new URL("../../../fixtures/models/nba-v1.json", import.meta.url), "utf8")) as NbaFit;

function row(gameDate: string, athleteId: string, team: "ATL" | "BOS" | "MIA", min: number, pts: number): NbaPlayerGame {
  return {
    gameId: `${gameDate}-${team}`,
    season: 2027,
    seasonType: 2,
    gameDate,
    athleteId,
    name: athleteId,
    team,
    opponent: team === "ATL" ? "BOS" : "ATL",
    home: team === "ATL",
    position: "G",
    starter: min > 20,
    dnp: min === 0,
    reason: min === 0 ? "COACH'S DECISION" : undefined,
    stats: { min, pts, reb: 0, oreb: 0, dreb: 0, ast: 0, stl: 0, blk: 0, tov: 0, fgm: 0, fga: 0, fg_miss: 0, fg3m: 0, fg3a: 0, ftm: 0, fta: 0, ft_miss: 0, pf: 0, plus_minus: 0 },
  };
}
function sched(gameDate: string, home: "ATL" | "BOS" | "MIA", away: "ATL" | "BOS" | "MIA", completed = true): NbaGame {
  return { id: `${gameDate}-${home}`, season: 2027, seasonType: 2, gameDate, tipoff: new Date(`${gameDate}T23:30:00Z`), home, away, completed };
}

describe("dailyExpectation with the fit", () => {
  const history = ["2026-10-22", "2026-10-24", "2026-10-25", "2026-10-27", "2026-10-29"].map((d) => row(d, "x", "ATL", 30, 24));
  it("projects minutes × rate, applies the injury factor to a tagged player and the appearance rate to an untagged one", () => {
    const healthy = dailyExpectation({ ruleset, position: "G", history, tipoff: new Date(), fit });
    expect(healthy.projection?.minutes).toBeCloseTo(30, 6);
    expect(healthy.availability).toBe(1);
    expect(healthy.expected).toBeGreaterThan(18);
    expect(healthy.expected).toBeLessThan(24.5);
    expect(healthy.note).toMatch(/healthy; .* proj \(30\.0 min × /);
    const gtd = dailyExpectation({ ruleset, position: "G", history, tipoff: new Date(), fit, injury: { asOf: "2026-10-30", athleteId: "x", name: "x", position: "G", status: "Day-To-Day", fantasyStatus: "GTD", injury: "Left Knee" } });
    expect(gtd.availability).toBe(0.5);
    expect(gtd.expected).toBeCloseTo(healthy.expected / 2, 1);
    expect(gtd.note).toMatch(/GTD \(Left Knee\)/);
    const bench = dailyExpectation({ ruleset, position: "G", history, tipoff: new Date(), fit, appearances: [true, false, false, false] });
    expect(bench.availability).toBeCloseTo((0 + 1 * fit.params.league.playRate) / 4, 6);
    expect(bench.note).toMatch(/P\(plays\) 0\.16 from 3 team games/);
    // A tag wins over the appearance rate.
    const out = dailyExpectation({ ruleset, position: "G", history, tipoff: new Date(), fit, appearances: [true, true, true], injury: { asOf: "2026-10-30", athleteId: "x", name: "x", position: "G", status: "Out", fantasyStatus: "OUT" } });
    expect(out.expected).toBe(0);
  });
  it("is 0 without a game or on IL, uses the depth prior in points for a player with no games, and applies context", () => {
    expect(dailyExpectation({ ruleset, position: "G", history, fit })).toMatchObject({ expected: 0, note: "no game today" });
    expect(dailyExpectation({ ruleset, position: "G", history, tipoff: new Date(), fit, onIl: true }).expected).toBe(0);
    const rookie = dailyExpectation({ ruleset, position: "G", history: [], tipoff: new Date(), fit, depthRank: 1 });
    expect(rookie.expected).toBeCloseTo(28 * fit.params.league.pointsPerMinute, 2);
    expect(rookie.note).toMatch(/depth rank 1 prior/);
    expect(dailyExpectation({ ruleset, position: "G", history: [], tipoff: new Date(), fit }).expected).toBe(0);
    const away = dailyExpectation({ ruleset, position: "G", history, tipoff: new Date(), fit, context: { home: false, backToBack: false, opponentAllowed: 0.9 } });
    const home = dailyExpectation({ ruleset, position: "G", history, tipoff: new Date(), fit, context: { home: true, backToBack: false, opponentAllowed: 1.1 } });
    expect(away.expected).toBeLessThan(home.expected);
    expect(home.note).toMatch(/context ×1\.\d\d/);
  });
});

describe("dailyExpectation with a return ramp in the fit", () => {
  it("scales the minutes for a player coming back from a long absence and says so in the note", () => {
    const history = ["2026-10-22", "2026-10-24"].map((d) => row(d, "x", "ATL", 30, 24));
    const ramped: NbaFit = { ...fit, params: { ...fit.params, returnRamp: { absence: 5, factors: [0.7, 0.85, 0.95] } } };
    const back = dailyExpectation({ ruleset, position: "G", history, tipoff: new Date(), fit: ramped, appearances: [true, true, false, false, false, false, false] });
    expect(back.projection?.minutes).toBeCloseTo(21, 6);
    expect(back.note).toMatch(/game 1 back from a 5\+ game absence/);
    const regular = dailyExpectation({ ruleset, position: "G", history, tipoff: new Date(), fit: ramped, appearances: [true, true, true] });
    expect(regular.projection?.minutes).toBeCloseTo(30, 6);
  });
});

describe("day context helpers", () => {
  const schedule = [sched("2026-10-22", "ATL", "BOS"), sched("2026-10-24", "BOS", "ATL"), sched("2026-10-25", "ATL", "MIA"), sched("2026-10-26", "MIA", "ATL", false)];
  const box = [
    row("2026-10-22", "a", "ATL", 30, 20), row("2026-10-22", "b", "BOS", 30, 30),
    row("2026-10-24", "a", "ATL", 0, 0), row("2026-10-24", "b", "BOS", 30, 32),
    row("2026-10-25", "a", "ATL", 28, 18),
  ];
  it("nbaAppearances: one flag per completed team game since the player's first row with the team; absence = not played", () => {
    const a = box.filter((g) => g.athleteId === "a");
    expect(nbaAppearances(a, "ATL", schedule, "2026-10-26")).toEqual([true, false, true]);
    expect(nbaAppearances(a, "ATL", schedule, "2026-10-25")).toEqual([true, false]);
    // A player new to MIA with no MIA row yet: his own rows stand in.
    expect(nbaAppearances(a, "MIA", schedule, "2026-10-26")).toEqual([true, false, true]);
    expect(nbaAppearances([], "ATL", schedule, "2026-10-26")).toEqual([]);
  });
  it("nbaAppearances: a completed game past the box scores' latest day is not a miss (audit BUG-025)", () => {
    // The schedule says Oct 26 and Oct 27 are played; the box file stops at Oct 25 (it lags the schedule).
    const lagging = [...schedule.slice(0, 3), sched("2026-10-26", "MIA", "ATL"), sched("2026-10-27", "ATL", "BOS")];
    const a = box.filter((g) => g.athleteId === "a");
    expect(latestBoxDay(box, "2026-10-28")).toBe("2026-10-25");
    expect(latestBoxDay(new Map([["a", a], ["b", box.filter((g) => g.athleteId === "b")]]), "2026-10-25")).toBe("2026-10-24");
    expect(latestBoxDay([], "2026-10-28")).toBeUndefined();
    // Without the cap the two lagging games read as two misses; with it they are left out.
    expect(nbaAppearances(a, "ATL", lagging, "2026-10-28")).toEqual([true, false, true, false, false]);
    expect(nbaAppearances(a, "ATL", lagging, "2026-10-28", latestBoxDay(box, "2026-10-28"))).toEqual([true, false, true]);
    // A game the box file does hold, with no row for him, is still a miss.
    expect(nbaAppearances(a, "ATL", lagging, "2026-10-28", "2026-10-26")).toEqual([true, false, true, false]);
  });
  it("nbaDayContexts: home/away, back-to-back from the schedule, opponent factor 1 before five games", () => {
    const ctx = nbaDayContexts(schedule, "2026-10-26", box, ruleset);
    expect(ctx.get("MIA")).toMatchObject({ home: true, backToBack: true, opponentAllowed: 1 });
    expect(ctx.get("ATL")).toMatchObject({ home: false, backToBack: true });
    expect(ctx.has("BOS")).toBe(false);
    expect(nbaDayContexts(schedule, "2026-10-24", box, ruleset).get("BOS")).toMatchObject({ home: true, backToBack: false });
  });
});
