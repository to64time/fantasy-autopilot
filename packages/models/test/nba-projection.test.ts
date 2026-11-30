import { readFileSync } from "node:fs";
import type { NbaPlayerGame } from "@fa/ingest";
import { requireRuleset } from "@fa/rules";
import { describe, expect, it } from "vitest";
import {
  type NbaFit,
  type NbaFitParams,
  allowedFactor,
  allowedOnDay,
  appearanceFlagsOf,
  appearanceRate,
  emptyState,
  emptyTeamAllowed,
  lastAbsence,
  nbaSeasonOfDay,
  pointsOf,
  projectFromState,
  projectNba,
  returnRun,
  returnedRotation,
  rollState,
  rosBlendRate,
  rosPlayRate,
  tonightPlayRate,
  stepState,
  stepTeamAllowed,
} from "../src";

const ruleset = requireRuleset(JSON.parse(readFileSync(new URL("../../../leagues/hawks/ruleset.v1.json", import.meta.url), "utf8")));
const fixture = JSON.parse(readFileSync(new URL("../../../fixtures/models/nba-v1.json", import.meta.url), "utf8")) as NbaFit;

const league = { pointsPerGame: 16, minutesPerGame: 22, pointsPerMinute: 0.72, playRate: 0.64 };
const base: NbaFitParams = { points: { halfLife: 0, shrinkGames: 0 }, minutes: { halfLife: 0, shrinkGames: 0 }, rate: { halfLife: 0, shrinkMinutes: 0 }, seasonCarry: 1, league };

let n = 0;
function game(season: number, min: number, pts: number, extra: Partial<NbaPlayerGame> = {}): NbaPlayerGame {
  n += 1;
  return {
    gameId: `g${n}`,
    season,
    seasonType: 2,
    gameDate: `${season - 1}-11-${String(10 + (n % 19)).padStart(2, "0")}`,
    athleteId: "x",
    name: "x",
    team: "ATL",
    opponent: "BOS",
    home: true,
    position: "G",
    starter: true,
    dnp: false,
    stats: { min, pts, reb: 0, oreb: 0, dreb: 0, ast: 0, stl: 0, blk: 0, tov: 0, fgm: 0, fga: 0, fg_miss: 0, fg3m: 0, fg3a: 0, ftm: 0, fta: 0, ft_miss: 0, pf: 0, plus_minus: 0 },
    ...extra,
  };
}

describe("NBA projection", () => {
  it("a zero half-life is a flat mean; the points form and the minutes × rate form agree on it", () => {
    const history = [game(2026, 30, 20), game(2026, 20, 10), game(2026, 40, 30)];
    const fit: NbaFit = { version: "t", fittedAt: "t", method: "points", params: base };
    expect(projectNba({ ruleset, position: "G", history, fit })?.expected).toBeCloseTo(20, 6);
    const mr = projectNba({ ruleset, position: "G", history, fit: { ...fit, method: "minutes-rate" } })!;
    expect(mr.minutes).toBeCloseTo(30, 6);
    expect(mr.rate).toBeCloseTo(60 / 90, 6);
    expect(mr.expected).toBeCloseTo(20, 6);
  });
  it("weights recent games more with a short half-life and ignores DNPs and zero-minute rows", () => {
    const params: NbaFitParams = { ...base, points: { halfLife: 1, shrinkGames: 0 } };
    const history = [game(2026, 30, 10), game(2026, 30, 30), game(2026, 0, 0, { dnp: true, reason: "COACH'S DECISION" })];
    const p = projectNba({ ruleset, position: "G", history, fit: { version: "t", fittedAt: "t", method: "points", params } })!;
    // weights 0.5 and 1: (5 + 30) / 1.5
    expect(p.expected).toBeCloseTo(35 / 1.5, 6);
    expect(p.games).toBe(2);
  });
  it("shrinks toward the previous season when it had enough games, else toward the league", () => {
    const params: NbaFitParams = { ...base, minutes: { halfLife: 0, shrinkGames: 2 }, rate: { halfLife: 0, shrinkMinutes: 100 } };
    const prev = Array.from({ length: 12 }, () => game(2025, 30, 30)); // 360 minutes, 1 pt/min
    const thisSeason = [game(2026, 20, 10)];
    const p = projectNba({ ruleset, position: "G", history: [...prev, ...thisSeason], fit: { version: "t", fittedAt: "t", method: "minutes-rate", params } })!;
    expect(p.prior).toBe("previous-season");
    // seasonCarry 1: last season's 12 games stay in the EW sums. minutes: (12·30 + 20 + 2·30) / (13 + 2);
    // rate: (360 + 10 + 100·1) / (360 + 20 + 100)
    expect(p.minutes).toBeCloseTo(440 / 15, 6);
    expect(p.rate).toBeCloseTo(470 / 480, 6);
    const rookie = projectNba({ ruleset, position: "G", history: thisSeason, fit: { version: "t", fittedAt: "t", method: "minutes-rate", params } })!;
    expect(rookie.prior).toBe("league");
    expect(rookie.minutes).toBeCloseTo((20 + 2 * 22) / 3, 6);
    expect(projectNba({ ruleset, position: "G", history: [], fit: { version: "t", fittedAt: "t", method: "minutes-rate", params } })).toBeUndefined();
  });
  it("seasonCarry scales last season's weights at the season turn; the fold is the same incrementally", () => {
    const params: NbaFitParams = { ...base, seasonCarry: 0.25 };
    const history = [game(2025, 30, 30), game(2026, 30, 10)];
    const p = projectNba({ ruleset, position: "G", history, fit: { version: "t", fittedAt: "t", method: "points", params } })!;
    expect(p.expected).toBeCloseTo((0.25 * 30 + 10) / 1.25, 6);
    let state = emptyState();
    for (const g of history) state = stepState(state, g, pointsOf(ruleset, "G", g), params);
    expect(projectFromState(state, params, "points")?.expected).toBeCloseTo(p.expected, 9);
  });
  it("D4: a team change folds the new team's first games with the teamChange half-life; absent, nothing changes", () => {
    const params: NbaFitParams = { ...base, minutes: { halfLife: 3, shrinkGames: 0 }, rate: { halfLife: 0, shrinkMinutes: 0 } };
    const old = Array.from({ length: 10 }, () => game(2026, 32, 20, { team: "ATL" }));
    const moved = [game(2026, 18, 10, { team: "BOS" }), game(2026, 18, 10, { team: "BOS" })];
    const fit = (p: NbaFitParams): NbaFit => ({ version: "t", fittedAt: "t", method: "minutes-rate", params: p });
    const before = projectNba({ ruleset, position: "G", history: [...old, ...moved], fit: fit(params) })!;
    const faster = projectNba({ ruleset, position: "G", history: [...old, ...moved], fit: fit({ ...params, teamChange: { halfLife: 1, games: 5 } }) })!;
    // The faster window moves further toward the new team's 18 minutes; without a change it is the same as before.
    expect(faster.minutes!).toBeLessThan(before.minutes!);
    expect(faster.minutes!).toBeGreaterThan(18);
    const stayed = projectNba({ ruleset, position: "G", history: old, fit: fit({ ...params, teamChange: { halfLife: 1, games: 5 } }) })!;
    expect(stayed.minutes).toBeCloseTo(projectNba({ ruleset, position: "G", history: old, fit: fit(params) })!.minutes!, 9);
    // The first game for the new team is projected from the old window alone (no game for the new team folded yet).
    const firstNight = projectNba({ ruleset, position: "G", history: old, fit: fit({ ...params, teamChange: { halfLife: 1, games: 5 } }) })!;
    expect(firstNight.minutes).toBeCloseTo(32, 9);
    // After `games` new-team games the window's own half-life is back.
    let s = emptyState();
    for (const g of [...old, ...Array.from({ length: 7 }, () => game(2026, 18, 10, { team: "BOS" }))]) s = stepState(s, g, pointsOf(ruleset, "G", g), { ...params, teamChange: { halfLife: 1, games: 5 } });
    expect(s.sinceChange).toBe(7);
    expect(s.team).toBe("BOS");
  });
  it("applies the context factors multiplicatively", () => {
    const params: NbaFitParams = { ...base, context: { home: 1.02, away: 0.98, backToBack: 0.95, opponentExponent: 1 } };
    const history = [game(2026, 30, 20)];
    const fit: NbaFit = { version: "t", fittedAt: "t", method: "points", params };
    expect(projectNba({ ruleset, position: "G", history, fit })?.expected).toBeCloseTo(20, 6);
    const p = projectNba({ ruleset, position: "G", history, fit, context: { home: false, backToBack: true, opponentAllowed: 1.1 } })!;
    expect(p.base).toBeCloseTo(20, 6);
    expect(p.expected).toBeCloseTo(20 * 0.98 * 0.95 * 1.1, 6);
  });
  it("appearance rate: played share of the last n team games, shrunk toward the league rate", () => {
    const params: NbaFitParams = { ...base, appearance: { games: 3, shrinkGames: 1 } };
    expect(appearanceRate([], params)).toBeCloseTo(0.64, 6);
    expect(appearanceRate([false, false, true, true, true], params)).toBeCloseTo((3 + 0.64) / 4, 6);
    expect(appearanceRate([true, true, false], params)).toBeCloseTo((2 + 0.64) / 4, 6);
    expect(appearanceRate([true], base)).toBe(1);
  });
  it("appearance rate over zero games is the league rate, not every game on record (audit BUG-215: slice(-0))", () => {
    const zero: NbaFitParams = { ...base, appearance: { games: 0, shrinkGames: 1 } };
    expect(appearanceRate([false, false, false, false, true], zero)).toBeCloseTo(0.64, 6);
    // Any games > 0 reads as before (the live fit has 3).
    const three: NbaFitParams = { ...base, appearance: { games: 3, shrinkGames: 1 } };
    expect(appearanceRate([false, false, true, true, true], three)).toBeCloseTo((3 + 0.64) / 4, 6);
  });
  it("team allowed: the opponent factor is relative to the league and 1 before five games", () => {
    const state = emptyTeamAllowed(20);
    const day = [game(2026, 30, 20, { team: "ATL", opponent: "BOS" }), game(2026, 30, 40, { team: "BOS", opponent: "ATL" })];
    const allowed = allowedOnDay(day, (g) => g.stats.pts!);
    expect(allowed.get("BOS")).toBe(20);
    expect(allowed.get("ATL")).toBe(40);
    for (let i = 0; i < 5; i++) stepTeamAllowed(state, allowed);
    expect(allowedFactor(state, "ATL")).toBeCloseTo(40 / 30, 6);
    expect(allowedFactor(state, "BOS")).toBeCloseTo(20 / 30, 6);
    expect(allowedFactor(state, "MIA")).toBe(1);
    expect(allowedFactor(emptyTeamAllowed(), "ATL")).toBe(1);
  });
  it("the live fixture is the minutes × rate form with context and appearance, and projects a real line", () => {
    expect(fixture.method).toBe("minutes-rate");
    expect(fixture.params.context).toBeDefined();
    expect(fixture.params.appearance).toBeDefined();
    const history = Array.from({ length: 20 }, () => game(2027, 32, 24));
    const p = projectNba({ ruleset, position: "G", history, fit: fixture })!;
    expect(p.minutes).toBeCloseTo(32, 6);
    expect(p.expected).toBeGreaterThan(20);
    expect(p.expected).toBeLessThan(24.5); // the rate is shrunk toward the league's 0.72/min with 100 pseudo-minutes
  });
});

describe("NBA projection learns from regular-season games only", () => {
  it("ignores playoff and play-in rows, as the backtest did", () => {
    const history = [game(2026, 30, 20), game(2026, 40, 40, { seasonType: 3 }), game(2026, 5, 2, { seasonType: 5 })];
    const p = projectNba({ ruleset, position: "G", history, fit: { version: "t", fittedAt: "t", method: "minutes-rate", params: base } })!;
    expect(p.minutes).toBeCloseTo(30, 6);
    expect(p.games).toBe(1);
  });
});

describe("NBA projection round 2 minutes signals", () => {
  const params: NbaFitParams = { ...base, minutes: { halfLife: 0, shrinkGames: 0 } };
  it("returnRun: the trailing run of games played after an absence of at least `absence` team games", () => {
    expect(returnRun([true, true, false, false, false, false, false], 5)).toBe(0);
    expect(returnRun([false, false, false, false, false, true], 5)).toBe(1);
    expect(returnRun([false, false, false, false, false, true, true], 5)).toBe(2);
    expect(returnRun([false, false, false, false, false, true, true, true], 5)).toBeUndefined();
    expect(returnRun([true, false, false, true], 5)).toBeUndefined();
    expect(returnRun([], 5)).toBeUndefined();
    expect(returnRun([false, false, false, false, false], 6)).toBeUndefined();
  });
  it("byStart: predicts from the minutes of games with his last game's start status when that bucket has 2+ games", () => {
    const history = [game(2026, 34, 20, { starter: true }), game(2026, 12, 6, { starter: false }), game(2026, 32, 18, { starter: true }), game(2026, 14, 7, { starter: false }), game(2026, 10, 5, { starter: false })];
    const plain = projectNba({ ruleset, position: "G", history, fit: { version: "t", fittedAt: "t", method: "minutes-rate", params } })!;
    expect(plain.minutes).toBeCloseTo((34 + 12 + 32 + 14 + 10) / 5, 6);
    const byStart = projectNba({ ruleset, position: "G", history, fit: { version: "t", fittedAt: "t", method: "minutes-rate", params: { ...params, minutesModel: { byStart: true } } } })!;
    expect(byStart.minutes).toBeCloseTo((12 + 14 + 10) / 3, 6);
    // One bench game only: the pooled minutes stand.
    const one = [game(2026, 34, 20, { starter: true }), game(2026, 30, 20, { starter: true }), game(2026, 12, 6, { starter: false })];
    expect(projectNba({ ruleset, position: "G", history: one, fit: { version: "t", fittedAt: "t", method: "minutes-rate", params: { ...params, minutesModel: { byStart: true } } } })!.minutes).toBeCloseTo((34 + 30 + 12) / 3, 6);
  });
  it("blowout weight: a game decided by the margin or more counts less in the minutes, not in the rate", () => {
    const history = [game(2026, 20, 10, { margin: -25 }), game(2026, 30, 20, { margin: 3 })];
    const p = projectNba({ ruleset, position: "G", history, fit: { version: "t", fittedAt: "t", method: "minutes-rate", params: { ...params, minutesModel: { blowoutMargin: 20, blowoutWeight: 0.5 } } } })!;
    expect(p.minutes).toBeCloseTo((0.5 * 20 + 30) / 1.5, 6);
    expect(p.rate).toBeCloseTo(30 / 50, 6);
  });
  it("return ramp: the minutes are scaled by the run's factor only when the context says he is coming back", () => {
    const history = [game(2026, 30, 20), game(2026, 30, 20)];
    const fit: NbaFit = { version: "t", fittedAt: "t", method: "minutes-rate", params: { ...params, returnRamp: { absence: 5, factors: [0.7, 0.85, 0.95] } } };
    expect(projectNba({ ruleset, position: "G", history, fit })!.minutes).toBeCloseTo(30, 6);
    expect(projectNba({ ruleset, position: "G", history, fit, context: { returnRun: 0 } })!.minutes).toBeCloseTo(21, 6);
    expect(projectNba({ ruleset, position: "G", history, fit, context: { returnRun: 2 } })!.minutes).toBeCloseTo(28.5, 6);
    expect(projectNba({ ruleset, position: "G", history, fit, context: { returnRun: 3 } })!.minutes).toBeCloseTo(30, 6);
  });
});

describe("tonightPlayRate (round 3 D)", () => {
  const params: NbaFitParams = { ...base, appearance: { games: 3, shrinkGames: 1 }, returnedPlay: { absence: 5, rates: [0, 0.55, 0.72] } };
  it("lifts A1 to the returned rate one or two games into a return, and leaves everyone else on A1", () => {
    const oneBack = [false, false, false, false, false, true];
    expect(appearanceRate(oneBack, params)).toBeCloseTo((1 + 0.64) / 4, 6);
    expect(tonightPlayRate(oneBack, params)).toBe(0.55);
    expect(tonightPlayRate([false, false, false, false, false, true, true], params)).toBe(0.72);
    // Three games back: A1 (2.64/4 = 0.66... no: 3 trues -> (3 + 0.64)/4 = 0.91) stands, above any rate.
    expect(tonightPlayRate([false, false, false, false, false, true, true, true], params)).toBeCloseTo((3 + 0.64) / 4, 6);
    // First night back and a short gap: A1 as is.
    expect(tonightPlayRate([true, false, false, false, false, false], params)).toBeCloseTo(0.64 / 4, 6);
    expect(tonightPlayRate([true, false, true], params)).toBeCloseTo((2 + 0.64) / 4, 6);
    expect(tonightPlayRate(oneBack, base)).toBe(1);
  });
});

describe("vacated minutes (round 4)", () => {
  it("raises the minutes by beta × vacated / present, capped, only when both sums are given", () => {
    const params: NbaFitParams = { ...base, minutes: { halfLife: 0, shrinkGames: 0 }, vacated: { beta: 0.5, cap: 42 } };
    const history = [game(2026, 30, 20), game(2026, 30, 20)];
    const fit: NbaFit = { version: "t", fittedAt: "t", method: "minutes-rate", params };
    expect(projectNba({ ruleset, position: "G", history, fit })!.minutes).toBeCloseTo(30, 6);
    expect(projectNba({ ruleset, position: "G", history, fit, context: { vacatedMinutes: 30, presentMinutes: 150 } })!.minutes).toBeCloseTo(30 * (1 + 0.5 * 0.2), 6);
    expect(projectNba({ ruleset, position: "G", history, fit, context: { vacatedMinutes: 200, presentMinutes: 100 } })!.minutes).toBe(42);
    expect(projectNba({ ruleset, position: "G", history, fit, context: { vacatedMinutes: 30 } })!.minutes).toBeCloseTo(30, 6);
    expect(projectNba({ ruleset, position: "G", history, fit: { ...fit, params: base }, context: { vacatedMinutes: 30, presentMinutes: 150 } })!.minutes).toBeCloseTo(30, 6);
  });
});

describe("NBA rest-of-season P(plays) after a return (round 5)", () => {
  const params: NbaFitParams = { ...base, appearance: { games: 3, shrinkGames: 1 }, rosPlay: { games: [3, 20], shrinkGames: 1, weights: [0.5, 0.5] } };
  const T = true;
  const F = false;
  it("lastAbsence: the latest run of `absence`+ misses, the team games since it and the flags before it", () => {
    expect(lastAbsence([T, T, F, F, F, F, F, T, T], 5)).toEqual({ since: 2, before: [T, T] });
    expect(lastAbsence([T, F, F, F, F, F], 5)).toEqual({ since: 0, before: [T] });
    // A later short run of misses is not an absence: the long one before it counts.
    expect(lastAbsence([F, F, F, F, F, T, F, F, T], 5)).toEqual({ since: 4, before: [] });
    expect(lastAbsence([T, F, F, T], 5)).toBeUndefined();
    expect(lastAbsence([], 5)).toBeUndefined();
  });
  it("rosPlayRate: round 3 B's blend without the block or while he is still out; \"after\" drops the absence; \"lift\" raises to the bucket's rate", () => {
    const flags = [T, T, T, T, T, F, F, F, F, F, T];
    const live = rosPlayRate(flags, params);
    // Half A1 over [F, F, T] and half the 11-game share, 1 pseudo-game each toward 0.64.
    expect(live).toBeCloseTo(0.5 * ((1 + 0.64) / 4) + 0.5 * ((6 + 0.64) / 12), 10);
    expect(rosBlendRate(flags, params)).toBe(live);
    const after = { ...params, rosReturned: { absence: 5, rule: "after" as const } };
    expect(rosPlayRate(flags, after)).toBeCloseTo((1 + 0.64) / 2, 10);
    expect(rosPlayRate(flags.slice(0, -1), after)).toBe(rosBlendRate(flags.slice(0, -1), params));
    const lift = { ...params, rosReturned: { absence: 5, rule: "lift" as const, buckets: [1, 2, 5], rates: [0.9, 0.5, 0.1] } };
    expect(rosPlayRate(flags, lift)).toBe(0.9);
    const five = [...flags, T, T, T, T];
    expect(rosPlayRate(five, lift)).toBe(rosBlendRate(five, params)); // since 5: 0.1 is below the blend
    const seven = [...flags, T, T, T, T, T, T];
    expect(rosPlayRate(seven, lift)).toBe(rosBlendRate(seven, params)); // no bucket holds 7
  });
});

describe("NBA rest-of-season P(plays) of a rotation player back from an absence (round 6)", () => {
  const params: NbaFitParams = { ...base, appearance: { games: 3, shrinkGames: 1 }, rosPlay: { games: [3, 20], shrinkGames: 1, weights: [0.5, 0.5] } };
  const T = true;
  const F = false;
  const block = { absence: 5, minBefore: 3, share: 0.8 };
  // Played 4 of 5 before a 5-game absence, back one game.
  const starter = [T, F, T, T, T, F, F, F, F, F, T];
  const fringe = [T, F, F, T, T, F, F, F, F, F, T];
  it("returnedRotation: back 1+ games, 3+ flags before the gap played at the share or more", () => {
    expect(returnedRotation(starter, 5, 3, 0.8)).toEqual({ since: 1, share: 0.8 });
    expect(returnedRotation(fringe, 5, 3, 0.8)).toBeUndefined(); // 0.6 before
    expect(returnedRotation([T, T, F, F, F, F, F, T], 5, 3, 0.8)).toBeUndefined(); // 2 flags before
    expect(returnedRotation([T, T, T, F, F, F, F, F], 5, 3, 0.8)).toBeUndefined(); // still out
    expect(returnedRotation([T, T, T, T], 5, 3, 0.8)).toBeUndefined(); // no absence
  });
  it("rosPlayRate: \"blend\" mixes in the share before; \"offset\" adds the bucket's value (capped at 1); \"lift\" raises to it", () => {
    const live = rosBlendRate(starter, params);
    const blend = { ...params, rosRotation: { ...block, rule: "blend" as const, weight: 0.25 } };
    expect(rosPlayRate(starter, blend)).toBeCloseTo(0.75 * live + 0.25 * 0.8, 10);
    const offset = { ...params, rosRotation: { ...block, rule: "offset" as const, buckets: [1, 2], values: [0.2, 0.1] } };
    expect(rosPlayRate(starter, offset)).toBeCloseTo(live + 0.2, 10);
    expect(rosPlayRate([...starter, T], offset)).toBeCloseTo(rosBlendRate([...starter, T], params) + 0.1, 10);
    expect(rosPlayRate([...starter, T, T], offset)).toBe(rosBlendRate([...starter, T, T], params)); // no bucket holds 3
    expect(rosPlayRate(starter, { ...offset, rosRotation: { ...offset.rosRotation, values: [0.9, 0] } })).toBe(1);
    const lift = { ...params, rosRotation: { ...block, rule: "lift" as const, buckets: [1, 2], values: [0.95, 0.1] } };
    expect(rosPlayRate(starter, lift)).toBe(0.95);
    expect(rosPlayRate([...starter, T], lift)).toBe(rosBlendRate([...starter, T], params));
  });
  it("leaves everyone else to the live rule or round 5's block", () => {
    const offset = { ...params, rosRotation: { ...block, rule: "offset" as const, buckets: [1, 2], values: [0.2, 0.1] } };
    expect(rosPlayRate(fringe, offset)).toBe(rosBlendRate(fringe, params));
    const out = starter.slice(0, -1);
    expect(rosPlayRate(out, offset)).toBe(rosBlendRate(out, params));
    const both = { ...offset, rosReturned: { absence: 5, rule: "after" as const } };
    expect(rosPlayRate(fringe, both)).toBeCloseTo((1 + 0.64) / 2, 10);
    expect(rosPlayRate(starter, both)).toBeCloseTo(rosBlendRate(starter, params) + 0.2, 10);
  });
  it("the live fixture (v1.4's rules, v1.5 since Nov 30 2026: 23 flags, study F1) carries the offset rule", () => {
    expect(fixture.version).toBe("nba-daily-v1.5");
    expect(fixture.params.appearanceHistory).toBe(23);
    expect(fixture.params.seasonRoll).toBeUndefined();
    expect(fixture.params.rosRotation?.rule).toBe("offset");
    expect(fixture.params.rosReturned).toBeUndefined();
    const v = fixture.params.rosRotation!.values![0]!;
    expect(rosPlayRate(starter, fixture.params)).toBeCloseTo(Math.min(1, rosBlendRate(starter, fixture.params) + v), 10);
  });
});

// Last in the file: `game()` dates rows from a shared counter, so a test placed earlier shifts every later fixture.
describe("NBA projection skips exhibitions", () => {
  it("ignores an All-Star row (season_type 2, no NBA team), as the backtest did (audit BUG-079)", () => {
    const fit = { version: "t", fittedAt: "t", method: "minutes-rate" as const, params: base };
    const nba = [game(2026, 34, 30), game(2026, 36, 32)];
    const withAllStar = [...nba, game(2026, 8, 4, { team: undefined, opponent: undefined })];
    const a = projectNba({ ruleset, position: "G", history: nba, fit })!;
    const b = projectNba({ ruleset, position: "G", history: withAllStar, fit })!;
    expect(b.minutes).toBeCloseTo(a.minutes!, 9);
    expect(b.expected).toBeCloseTo(a.expected, 9);
    expect(b.games).toBe(2);
  });
});

describe("the season roll (audit BUG-119, study F1)", () => {
  const params: NbaFitParams = { ...base, minutes: { halfLife: 0, shrinkGames: 2 }, rate: { halfLife: 0, shrinkMinutes: 100 }, seasonCarry: 0.25 };
  // Built inside each test: `game` numbers its rows (and dates) from a counter the other tests share.
  const season2026 = () => Array.from({ length: 12 }, () => game(2026, 30, 30)); // 2025-26: 360 minutes at 1 pt/min
  const fit = (p: NbaFitParams): NbaFit => ({ version: "t", fittedAt: "t", method: "minutes-rate", params: p });

  it("a player with only last season's rows is projected from last season once the fit rolls the state", () => {
    const lastSeason = season2026();
    // v1.4 (no seasonRoll): still in 2025-26, last season is "current" and the prior is the season before (none here).
    const live = projectNba({ ruleset, position: "G", history: lastSeason, fit: fit(params), season: 2027 })!;
    expect(live.prior).toBe("league");
    const rolled = projectNba({ ruleset, position: "G", history: lastSeason, fit: fit({ ...params, seasonRoll: true }), season: 2027 })!;
    expect(rolled.prior).toBe("previous-season");
    // The 0.25 carry applies: minutes (0.25·12·30 + 2·30) / (0.25·12 + 2); rate (0.25·360 + 100·1) / (0.25·360 + 100).
    expect(rolled.minutes).toBeCloseTo((0.25 * 360 + 60) / (3 + 2), 9);
    expect(rolled.rate).toBeCloseTo(1, 9);
  });

  it("rolling is what a first row of the new season does before folding it (a DNP row rolls the same way)", () => {
    const lastSeason = season2026();
    const p = { ...params, seasonRoll: true };
    const rolled = projectNba({ ruleset, position: "G", history: lastSeason, fit: fit(p), season: 2027 })!;
    const dnp = projectNba({ ruleset, position: "G", history: [...lastSeason, game(2027, 0, 0, { dnp: true })], fit: fit(params) })!;
    expect(rolled.minutes).toBeCloseTo(dnp.minutes!, 9);
    expect(rolled.rate).toBeCloseTo(dnp.rate!, 9);
    expect(rolled.prior).toBe(dnp.prior);
  });

  it("no change for a state already in the season, an empty state, or a call without the season", () => {
    const lastSeason = season2026();
    const p = { ...params, seasonRoll: true };
    const withRow = [...lastSeason, game(2027, 20, 10)];
    expect(projectNba({ ruleset, position: "G", history: withRow, fit: fit(p), season: 2027 })).toEqual(projectNba({ ruleset, position: "G", history: withRow, fit: fit(params) }));
    expect(projectNba({ ruleset, position: "G", history: lastSeason, fit: fit(p) })).toEqual(projectNba({ ruleset, position: "G", history: lastSeason, fit: fit(params) }));
    expect(rollState(emptyState(), 2027, p)).toEqual(emptyState());
    let s = emptyState();
    for (const g of lastSeason) s = stepState(s, g, pointsOf(ruleset, "G", g), p);
    expect(rollState(s, 2026, p)).toBe(s);
  });

  it("nbaSeasonOfDay: from July on, the next season", () => {
    expect(nbaSeasonOfDay("2026-11-30")).toBe(2027);
    expect(nbaSeasonOfDay("2027-04-12")).toBe(2027);
    expect(nbaSeasonOfDay("2026-06-30")).toBe(2026);
    expect(nbaSeasonOfDay("2026-07-01")).toBe(2027);
  });
});

describe("the flags round 6 needs (audit BUG-122, study F1)", () => {
  const params: NbaFitParams = { ...fixture.params };
  const T = true;
  const F = false;
  it("a rotation player 15 games back is seen with 23 flags, and lost at 20", () => {
    const flags = [T, T, T, F, F, F, F, F, ...Array<boolean>(15).fill(T)]; // 3 before + a 5-game gap + 15 since
    expect(returnedRotation(flags, 5, 3, 0.8)).toMatchObject({ since: 15 });
    expect(returnedRotation(flags.slice(-20), 5, 3, 0.8)).toBeUndefined();
    // The shipped offsets: 11-15 games since is +0.008 over round 3 B's rule.
    expect(rosPlayRate(flags, params)).toBeCloseTo(Math.min(1, rosBlendRate(flags, params) + 0.008), 9);
    expect(rosPlayRate(flags.slice(-20), params)).toBeCloseTo(rosBlendRate(flags.slice(-20), params), 9);
  });
  it("the audit's case [T×3, F×5, T×12] fits in 20 flags and qualifies either way", () => {
    const flags = [T, T, T, F, F, F, F, F, ...Array<boolean>(12).fill(T)];
    expect(returnedRotation(flags, 5, 3, 0.8)).toMatchObject({ since: 12 });
  });
  it("tonight's rules read the same window from 20 or 23 flags", () => {
    const flags = [F, T, T, F, F, F, F, F, F, T, ...Array<boolean>(13).fill(T)];
    expect(appearanceRate(flags, params)).toBe(appearanceRate(flags.slice(-20), params));
    expect(tonightPlayRate(flags, params)).toBe(tonightPlayRate(flags.slice(-20), params));
    expect(rosBlendRate(flags, params)).toBe(rosBlendRate(flags.slice(-20), params));
    const { appearanceHistory: _kept, ...v14 } = params;
    expect(appearanceFlagsOf(v14)).toBe(20);
    expect(appearanceFlagsOf(fixture.params)).toBe(23); // nba-daily-v1.5
  });
});
