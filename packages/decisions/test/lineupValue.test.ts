import { readFileSync } from "node:fs";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { requireRuleset } from "@fa/rules";
import { bestLineup, canEvaluate, canFillAll, compileSlots, lineupValue, optimizeLineup, type ValuedPlayer } from "../src/index";

const root = new URL("../../../", import.meta.url).pathname;
const rs = requireRuleset(JSON.parse(readFileSync(`${root}leagues/hypeseason/ruleset.v1.json`, "utf8")));
const POS = ["QB", "RB", "WR", "TE", "K", "DEF"] as const;

describe("compileSlots", () => {
  it("separates the pure slots from the flex patterns of the HypeSeason lineup", () => {
    const c = compileSlots(rs);
    expect(c.pure).toEqual({ QB: 1, RB: 2, WR: 2, TE: 1, K: 1, DEF: 1 });
    expect(c.starters).toBe(10);
    // W/T × W/R: {WR,TE,empty} × {WR,RB,empty} = 9 combinations, 8 distinct count vectors ({WR:1} twice).
    expect(c.patterns).toHaveLength(8);
    expect(c.patterns.slice(0, 4)).toEqual(expect.arrayContaining([{ WR: 2 }, { WR: 1, RB: 1 }, { TE: 1, WR: 1 }, { TE: 1, RB: 1 }]));
    expect(c.maxPerPosition).toEqual({ QB: 1, RB: 3, WR: 4, TE: 2, K: 1, DEF: 1 });
  });
});

const rosterArb = fc.array(
  fc.record({ pos: fc.constantFrom(...POS), value: fc.double({ min: 0, max: 40, noNaN: true }) }),
  { minLength: 0, maxLength: 18 },
).map((xs) => xs.map((x, i): ValuedPlayer => ({ id: `p${i}`, positions: [x.pos], value: x.value })));

describe("lineupValue vs optimizeLineup", () => {
  it("gives the same best total on random single-position rosters", () => {
    const c = compileSlots(rs);
    fc.assert(
      fc.property(rosterArb, (roster) => {
        const fast = lineupValue(c, roster);
        const slow = optimizeLineup(rs, roster).total;
        expect(fast).toBeCloseTo(slow, 9);
        const pick = bestLineup(c, roster);
        expect(pick.total).toBeCloseTo(slow, 9);
        const byId = new Map(roster.map((p) => [p.id, p.value]));
        expect(pick.starters.reduce((t, id) => t + byId.get(id)!, 0)).toBeCloseTo(slow, 9);
        expect(new Set(pick.starters).size).toBe(pick.starters.length);
        expect(canFillAll(c, roster)).toBe(!optimizeLineup(rs, roster).violations.some((v) => v.code === "empty-starter-slot"));
      }),
      { numRuns: 400 },
    );
  });
  it("is fast: a 15-player roster evaluates in microseconds", () => {
    const c = compileSlots(rs);
    const roster: ValuedPlayer[] = ["QB", "QB", "RB", "RB", "RB", "RB", "WR", "WR", "WR", "WR", "WR", "TE", "TE", "K", "DEF"].map((pos, i) => ({ id: `p${i}`, positions: [pos], value: (i * 7) % 23 }));
    const t0 = performance.now();
    for (let i = 0; i < 20_000; i++) lineupValue(c, roster);
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(2000);
  });
  it("refuses a multi-position player (the caller falls back to optimizeLineup)", () => {
    expect(canEvaluate([{ positions: ["WR", "TE"] }])).toBe(false);
    expect(canEvaluate([{ positions: ["WR"] }])).toBe(true);
  });
});
