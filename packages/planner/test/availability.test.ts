import { describe, expect, it } from "vitest";
import { gradeTrade } from "@fa/decisions";
import type { HealthyHazard } from "@fa/models";
import { hazardAhead, makeForecaster, restOfSeason, tradeContext } from "../src/index";
import { fit, mine, regressionInput, theirs } from "./regression-input";

const curve = Array.from({ length: 14 }, (_, i) => 0.94 - 0.012 * i);
const flatK = Array.from({ length: 14 }, () => 0.97);
const zeros = Array.from({ length: 14 }, () => 0);
const hazard: HealthyHazard = {
  horizon: 14,
  byPosition: { QB: curve, RB: curve, WR: curve, TE: curve, K: flatK, DEF: Array.from({ length: 14 }, () => 1) },
  pooled: curve, counts: { QB: zeros, RB: zeros, WR: zeros, TE: zeros, K: zeros, DEF: zeros }, shrink: 10, fitSeasons: [],
};
const withHazard = () => {
  const input = regressionInput();
  return { ...input, fit: { ...fit, persistence: { ...fit.persistence!, hazard } } };
};

describe("the healthy-player hazard in the rest-of-season forecast", () => {
  it("hazardAhead clamps to the horizon, gives DEF 1 and no curve for a position without one", () => {
    expect(hazardAhead(hazard, "RB", 1)).toBeCloseTo(0.94, 9);
    expect(hazardAhead(hazard, "RB", 0)).toBeCloseTo(0.94, 9);
    expect(hazardAhead(hazard, "RB", 99)).toBeCloseTo(0.94 - 0.012 * 13, 9);
    expect(hazardAhead(hazard, "DEF", 5)).toBe(1);
    expect(hazardAhead({ horizon: 14, byPosition: {} }, "WR", 2)).toBeUndefined();
  });
  it("enters the simulation's P(play) only (v1.4): untagged players in later weeks, scaled by the tier; the expectation, tagged, IR and this-week numbers are untouched", () => {
    const plain = makeForecaster({ ...regressionInput(), fit: { ...fit, persistence: { ...fit.persistence!, hazard: undefined } } });
    const hz = makeForecaster(withHazard());
    const gibbs = mine.find((p) => p.id === "rb1")!; // healthy, startable
    expect(hz.forecastFor(gibbs, 6).pPlaySim).toBe(plain.forecastFor(gibbs, 6).pPlay);
    expect(hz.forecastFor(gibbs, 7).pPlay).toBe(plain.forecastFor(gibbs, 7).pPlay); // the expectation keeps the flat rate
    expect(hz.forecastFor(gibbs, 7).expected).toBe(plain.forecastFor(gibbs, 7).expected);
    expect(hz.forecastFor(gibbs, 7).pPlaySim).toBeCloseTo(0.94 * (plain.forecastFor(gibbs, 7).pPlay / fit.playRates.start[""]), 9);
    expect(hz.forecastFor(gibbs, 10).pPlaySim).toBeLessThan(hz.forecastFor(gibbs, 7).pPlaySim);
    expect(hz.forecastFor(gibbs, 7).meanIfPlays).toBe(plain.forecastFor(gibbs, 7).meanIfPlays);
    expect(plain.forecastFor(gibbs, 7).pPlaySim).toBe(plain.forecastFor(gibbs, 7).pPlay); // no hazard block: the two agree
    const charbonnet = mine.find((p) => p.id === "rb4")!; // deep tier: the hazard scaled by his tier's healthy rate
    expect(hz.forecastFor(charbonnet, 7).pPlaySim).toBeCloseTo(0.94 * (fit.playRates.deep[""] / fit.playRates.start[""]), 9);
    const hall = mine.find((p) => p.id === "rb2")!; // Q this week: the persistence curve, in both
    expect(hz.forecastFor(hall, 8).pPlay).toBe(plain.forecastFor(hall, 8).pPlay);
    expect(hz.forecastFor(hall, 8).pPlaySim).toBe(hz.forecastFor(hall, 8).pPlay);
    const allen = theirs.find((p) => p.id === "orb4")!; // on IR: the return curve
    expect(hz.forecastFor(allen, 9).pPlay).toBe(plain.forecastFor(allen, 9).pPlay);
    expect(hz.forecastFor(allen, 9).pPlaySim).toBe(hz.forecastFor(allen, 9).pPlay);
    expect(hz.forecastFor(mine.find((p) => p.id === "DEF:NYJ")!, 9).pPlaySim).toBe(1);
    // restOfSeason: the simulation inputs carry the hazard, the weekly values do not; the lead's P(play) is the simulation's.
    const ros = restOfSeason(withHazard());
    const g = ros.players.get("rb1")!;
    expect(g.simPPlay![1]).toBeCloseTo(hz.forecastFor(gibbs, 7).pPlaySim, 9);
    expect(g.pPlay[1]).toBe(plain.forecastFor(gibbs, 7).pPlay);
    expect(g.weekly[1]).toBeCloseTo(g.meanIfPlays[1]! * g.pPlay[1]!, 9);
    expect(ros.players.get("rb4")!.lead!.pPlay[1]).toBeCloseTo(ros.players.get("rb3")!.simPPlay![1]!, 9);
    const ctx = tradeContext(withHazard());
    expect(ctx.players.get(6)!.find((x) => x.id === "rb1")!.sim!.pPlay).toEqual(g.simPPlay);
  });
  it("restOfSeason carries the simulation inputs and the lead of a backup running back", () => {
    const ros = restOfSeason(regressionInput());
    const p = ros.players.get("rb4")!; // Charbonnet, SEA RB45; Walker (SEA RB15) is his lead
    expect(p.meanIfPlays).toHaveLength(ros.weeks.length);
    expect(p.pPlay).toHaveLength(ros.weeks.length);
    expect(p.weekly.map((w, i) => w - p.meanIfPlays[i]! * p.pPlay[i]!).every((d) => Math.abs(d) < 1e-9)).toBe(true);
    expect(p.lead?.id).toBe("rb3");
    expect(p.lead!.meanIfPlays[1]).toBe(ros.players.get("rb3")!.meanIfPlays[1]);
    expect(ros.players.get("rb3")!.lead).toBeUndefined(); // the lead himself has none
    expect(ros.players.get("wr5")!.lead).toBeUndefined(); // not a running back
    const cin = ros.players.get("DEF:CIN")!; // bye this week
    expect(cin.pPlay[0]).toBe(0);
    expect(cin.meanIfPlays[0]).toBe(0);
    const ctx = tradeContext(regressionInput());
    const t = ctx.players.get(6)!.find((x) => x.id === "rb4")!;
    expect(t.sim).toEqual({ meanIfPlays: p.meanIfPlays, pPlay: p.simPPlay, lead: p.lead });
    // The simulated valuation runs on these inputs (every player carries sim); the default stays the expectation.
    const input = regressionInput();
    const e = gradeTrade(input.ruleset, ctx.players.get(6)!, ctx.players.get(4)!, { give: ["rb4"], get: ["orb4"] });
    const s = gradeTrade(input.ruleset, ctx.players.get(6)!, ctx.players.get(4)!, { give: ["rb4"], get: ["orb4"] }, { valuation: "simulated", draws: 200, seedKey: "2026|test", firstWeek: ctx.weeks[0] });
    expect(Number.isFinite(s.mine.delta)).toBe(true);
    expect(s.mine.delta).not.toBe(e.mine.delta);
  });
});
