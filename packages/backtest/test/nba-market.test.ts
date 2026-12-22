/**
 * MV (docs/NBA-MARKET-VALUES.md → MV): the study's machinery on made-up trades. The side parts reproduce the live value,
 * the fit recovers a known market, leaving a trade out never sees it, the gates read as written.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { DynastyFit } from "@fa/models";
import { NBA_MARKET_FORM, marketSideValue } from "@fa/planner";
import { describe, expect, it } from "vitest";
import { type MarketFileSide, type MarketFileTrade, MV_STUDY, MV_VARIANTS, agrees, b0SideValue, b1SideValue, beats, fitMv, goldenSection, leaveOneOut, mvFit, partsTable, sideParts, sideWorth } from "../src/nba-market";

const full = 82 * NBA_MARKET_FORM.availability;
const player = (name: string, p: number, salary = 10e6) => ({ name, perGame: p, gamesRemaining: 41, ros: p * 41, later: [p, p, p * 0.95, p * 0.9].map((x) => x * full), salary: [salary, salary, 0, 0, 0] });
const first = (year: number) => ({ pick: `${year} 1st`, year, round: 1 as const, from: "X" });
const second = (year: number) => ({ pick: `${year} 2nd`, year, round: 2 as const, from: "X" });

describe("sideParts", () => {
  it("adds up to the live marketSideValue for any parameters", () => {
    const side: MarketFileSide = { team: "A", sent: [player("a", 24, 30e6), { ...player("b", 15), keepShare: 0.5 }, first(2030), second(2028), { name: "c", missing: "no value" }] };
    const fit = mvFit({ k: 0.003, replacement: 8, alpha: 1.75, second: 0.15, now: 1.5, salary: 0.05 }, "t");
    const parts = sideParts(side, fit.replacement, fit.alpha);
    const live = marketSideValue(
      side.sent.map((a) => ("pick" in a ? { kind: "pick" as const, year: a.year, round: a.round } : "missing" in a ? { kind: "missing" as const } : { kind: "player" as const, ...a })),
      fit,
    );
    expect(sideWorth(parts, fit)).toBeCloseTo(live, 10);
  });
});

describe("goldenSection", () => {
  it("finds a parabola's floor to the tolerance", () => {
    expect(goldenSection((x) => (x - 0.3) ** 2, -16, 2, 1e-4)).toBeCloseTo(0.3, 4);
  });
});

describe("fitMv", () => {
  // A made-up market: R 10, α 2, P2 0.2, k so a 22-a-game starter is worth about a 1st; each trade even by it.
  const truth = { k: 0, replacement: 10, alpha: 2, second: 0.2, now: 1, salary: 0 };
  const probe = sideParts({ team: "", sent: [player("p", 22)] }, truth.replacement, truth.alpha);
  truth.k = 1 / (probe.now + probe.later);
  const worth = (side: MarketFileSide) => sideWorth(sideParts(side, truth.replacement, truth.alpha), truth);
  // For a list of players, find a 1st-year that makes a pick side even; for players vs players, pick a scorer that matches.
  const evenPlayerFor = (target: number) => {
    let lo = 10;
    let hi = 60;
    for (let i = 0; i < 80; i++) {
      const mid = (lo + hi) / 2;
      if (worth({ team: "", sent: [player("x", mid)] }) < target) lo = mid;
      else hi = mid;
    }
    return player("even", (lo + hi) / 2);
  };
  const trades: MarketFileTrade[] = [
    [[first(2027)], 1],
    [[first(2027), first(2029)], 1 + 0.81],
    [[first(2028), second(2027)], 0.9 + 0.2],
    [[second(2027), second(2028), second(2029)], 0.2 * (1 + 0.9 + 0.81)],
    [[first(2031)], 0.9 ** 4],
    [[first(2027), second(2030)], 1 + 0.2 * 0.729],
    [[first(2033), first(2032)], 0.9 ** 6 + 0.9 ** 5],
    [[second(2027)], 0.2],
  ].map(([sent, value], i) => ({ id: `T${i + 1}`, at: "", snapshot: "", sides: [{ team: "A", sent: sent as MarketFileSide["sent"] }, { team: "B", sent: [evenPlayerFor(value as number)] }] }));

  it("recovers the market's numbers on trades even by it", () => {
    const table = partsTable(trades);
    const r = fitMv(table, trades.map((_, i) => i), MV_VARIANTS.M1);
    expect(r.loss).toBeLessThan(1e-3);
    expect(r.replacement).toBe(10);
    expect(r.alpha).toBe(2);
    expect(r.second).toBe(0.2);
    expect(Math.log(r.k)).toBeCloseTo(Math.log(truth.k), 2);
  });

  it("scores a held-out trade on a fit that never saw it", () => {
    const table = partsTable(trades);
    const loo = leaveOneOut(table, trades.length, MV_VARIANTS.M1);
    expect(loo).toHaveLength(trades.length);
    expect(Math.max(...loo.map(Math.abs))).toBeLessThan(0.05);
  });

  it("has the pre-registered grid", () => {
    expect(MV_STUDY.alpha).toEqual([1, 1.25, 1.5, 1.75, 2, 2.5, 3]);
    expect(MV_STUDY.replacement).toHaveLength(11);
    expect(MV_STUDY.second[0]).toBe(0.05);
    expect(MV_STUDY.second.at(-1)).toBe(0.5);
    expect(MV_STUDY.now).toEqual([0.5, 1, 1.5, 2, 3]);
    expect(MV_STUDY.salary).toEqual([0, 0.01, 0.02, 0.05, 0.1, 0.2]);
    expect(MV_STUDY.eps).toBe(0.1);
  });
});

describe("the gates' reads", () => {
  it("keeps a variant only past one SE of the paired difference", () => {
    const base = [0.5, -0.4, 0.6, -0.5, 0.45];
    expect(beats(base.map((x) => x / 2), base).beats).toBe(true);
    expect(beats(base, base).beats).toBe(false);
  });

  it("reads an offer as agreeing at even or better and a pass only when he would give more", () => {
    expect(agrees("offer", 1, 1)).toBe(true);
    expect(agrees("offer", 0.9, 1)).toBe(false);
    expect(agrees("pass", 1, 1)).toBe(false);
    expect(agrees("pass", 0.9, 1)).toBe(true);
  });
});

describe("B0 and B1", () => {
  const dynasty = JSON.parse(readFileSync(join(__dirname, "../../../fixtures/models/nba-dynasty-v1.json"), "utf8")) as DynastyFit;
  const side = (sent: MarketFileSide["sent"]): MarketFileSide => ({ team: "A", sent });

  it("count the current draft's 1st as one, and agree on this draft's picks and on players", () => {
    expect(b0SideValue(side([first(2027)]), dynasty, 2027)).toBeCloseTo(1, 12);
    expect(b1SideValue(side([first(2027)]), dynasty, 2027)).toBeCloseTo(1, 12);
    expect(b1SideValue(side([second(2027)]), dynasty, 2027)).toBeCloseTo(b0SideValue(side([second(2027)]), dynasty, 2027), 12);
    const p = side([player("p", 20)]);
    expect(b1SideValue(p, dynasty, 2027)).toBeCloseTo(b0SideValue(p, dynasty, 2027), 12);
  });

  it("B0 cuts a pick off at the window; B1 takes ×0.9 a year and never cuts it off", () => {
    expect(b0SideValue(side([first(2031)]), dynasty, 2027)).toBe(0);
    expect(b1SideValue(side([first(2031)]), dynasty, 2027)).toBeCloseTo(0.9 ** 4, 12);
    expect(b1SideValue(side([first(2033)]), dynasty, 2027)).toBeCloseTo(0.9 ** 6, 12);
  });
});
