import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { playProbability } from "@fa/models";
import { describePlan, makeForecaster, overridePlayAhead, planWeek, restOfSeason } from "../src/index";
import { fit, mine, regressionInput, regressionNumbers } from "./regression-input";

const golden = JSON.parse(readFileSync(new URL("./fixtures/regression-w06.json", import.meta.url), "utf8")) as { forecasts: Record<string, unknown>; restOfSeason: Record<string, unknown>; tradeWeekly: Record<string, Array<{ id: string; weekly: number[] }>> };
const scale = fit.playRates.start[""];
const gibbs = mine.find((p) => p.id === "rb1")!; // healthy, ranked RB2: startable tier
const charbonnet = mine.find((p) => p.id === "rb4")!; // ranked RB45: a deeper tier, so the tier scale bites
const higgins = mine.find((p) => p.id === "wr5")!; // CIN, on bye in week 6

describe("owner injury overrides", () => {
  it("follows ATMFL's rule: 0 through outThrough, pReturn the week after, then 1 − (1 − pReturn) × 0.4^k", () => {
    const o = { outThrough: 7, pReturn: 0.6 };
    expect([5, 6, 7, 8, 9, 10].map((w) => overridePlayAhead(o, w))).toEqual([0, 0, 0, 0.6, 1 - 0.4 * 0.4, 1 - 0.4 * 0.4 * 0.4]);
    expect(overridePlayAhead({ outThrough: 7, pReturn: 1 }, 8)).toBe(1);
    expect(overridePlayAhead({ outThrough: 7, pReturn: 0 }, 9)).toBeCloseTo(0.6, 12);
  });
  it("benches a healthy fixture player overridden as out this week, and his later weeks rise from pReturn × tier scale, never above healthy", () => {
    const input = { ...regressionInput(), preferences: { injuryOverrides: [{ playerId: gibbs.id, name: gibbs.name, outThrough: 7, pReturn: 0.6 }] } };
    const fc = makeForecaster(input);
    const healthy = playProbability(fit.playRates, "RB", 2, "");
    const at = (w: number) => fc.forecastFor(gibbs, w);
    expect(at(6).pPlay).toBe(0);
    expect(at(6).expected).toBe(0);
    expect(at(6).override).toEqual({ outThrough: 7, pReturn: 0.6 });
    expect(at(6).status).toBe(""); // the report is untouched: the override decided P(play), not the tag
    expect(at(7).pPlay).toBe(0);
    expect(at(8).pPlay).toBeCloseTo(0.6 * (healthy / scale), 12);
    expect(at(9).pPlay).toBeCloseTo((1 - 0.4 * 0.4) * (healthy / scale), 12);
    expect(at(10).pPlay).toBeGreaterThan(at(9).pPlay);
    for (let w = 6; w <= 14; w++) expect(at(w).pPlay).toBeLessThanOrEqual(healthy + 1e-12);
    expect(at(14).pPlay).toBeCloseTo(healthy, 3);
    const plan = planWeek(input);
    expect(plan.lineup.find((a) => a.playerId === gibbs.id)!.slot).toBe("BN");
    expect(plan.forecasts[gibbs.id]!.expected).toBe(0);
    expect(plan.notes).toContain("Injury overrides from leagues.json: Jahmyr Gibbs out through week 7, P(return) 0.6.");
    expect(describePlan(plan)).toContain("Note: Injury overrides from leagues.json: Jahmyr Gibbs out through week 7, P(return) 0.6.");
    expect(describePlan(plan)).toMatch(/Jahmyr Gibbs.*\(override: out through wk7\)/);
    const ros = restOfSeason(input);
    expect(ros.notes).toContain("Injury overrides from leagues.json: Jahmyr Gibbs out through week 7, P(return) 0.6.");
    expect(ros.players.get(gibbs.id)!.weekly.slice(0, 2)).toEqual([0, 0]);
    expect(ros.players.get(gibbs.id)!.weekly[2]).toBeGreaterThan(0);
  });
  it("applies the tier scale to a deeper-ranked player and caps at his healthy rate", () => {
    const healthy = playProbability(fit.playRates, "RB", 45, "");
    expect(healthy).toBeLessThan(scale);
    const half = makeForecaster({ ...regressionInput(), preferences: { injuryOverrides: [{ playerId: charbonnet.id, name: charbonnet.name, outThrough: 6, pReturn: 0.5 }] } });
    expect(half.forecastFor(charbonnet, 7).pPlay).toBeCloseTo(0.5 * (healthy / scale), 12);
    const sure = makeForecaster({ ...regressionInput(), preferences: { injuryOverrides: [{ playerId: charbonnet.id, name: charbonnet.name, outThrough: 6, pReturn: 1 }] } });
    expect(sure.forecastFor(charbonnet, 7).pPlay).toBeCloseTo(healthy, 12); // 1 × healthy / start[""] would exceed the healthy rate: capped
  });
  it("a bye still zeroes the week", () => {
    const input = { ...regressionInput(), preferences: { injuryOverrides: [{ playerId: higgins.id, name: higgins.name, outThrough: 5, pReturn: 1 }] } };
    const fc = makeForecaster(input);
    expect(fc.forecastFor(higgins, 6).onBye).toBe(true);
    expect(fc.forecastFor(higgins, 6).pPlay).toBe(0);
    expect(fc.forecastFor(higgins, 7).pPlay).toBeGreaterThan(0);
  });
  it("ignores a stale override (return week already past) with a note, and leaves that player as before", () => {
    const input = { ...regressionInput(), preferences: { injuryOverrides: [{ playerId: gibbs.id, name: gibbs.name, outThrough: 3, pReturn: 0.5 }] } };
    const plan = planWeek(input);
    expect(plan.forecasts[gibbs.id]!.override).toBeUndefined();
    expect(plan.notes.some((n) => n.startsWith("Stale injury overrides ignored") && n.includes("Jahmyr Gibbs"))).toBe(true);
    expect(regressionNumbers(input).forecasts).toEqual(golden.forecasts);
    // One week back is still honoured: he is back this week with pReturn.
    const back = makeForecaster({ ...regressionInput(), preferences: { injuryOverrides: [{ playerId: gibbs.id, name: gibbs.name, outThrough: 5, pReturn: 0.5 }] } });
    expect(back.forecastFor(gibbs, 6).pPlay).toBeCloseTo(0.5 * (playProbability(fit.playRates, "RB", 2, "") / scale), 12);
  });
  it("leaves every other player's numbers byte-identical to the regression fixture", () => {
    const input = { ...regressionInput(), preferences: { injuryOverrides: [{ playerId: gibbs.id, name: gibbs.name, outThrough: 7, pReturn: 0.6 }] } };
    const n = regressionNumbers(input) as typeof golden;
    const drop = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([id]) => id !== gibbs.id));
    expect(JSON.stringify(drop(n.forecasts))).toBe(JSON.stringify(drop(golden.forecasts)));
    expect(JSON.stringify(drop(n.restOfSeason))).toBe(JSON.stringify(drop(golden.restOfSeason)));
    for (const [t, ps] of Object.entries(golden.tradeWeekly)) expect(n.tradeWeekly[t]!.filter((p) => p.id !== gibbs.id)).toEqual(ps.filter((p) => p.id !== gibbs.id));
    expect(n.forecasts[gibbs.id]).not.toEqual(golden.forecasts[gibbs.id]);
    // And with no overrides at all the whole fixture still matches.
    expect(JSON.stringify(regressionNumbers({ ...regressionInput(), preferences: { injuryOverrides: [] } }), null, 1)).toBe(JSON.stringify(golden, null, 1));
  });
});
