import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { requireRuleset } from "@fa/rules";
import { gradeTrade, proposeTrades, seasonValue, type TradePlayer } from "../src/index";

const root = new URL("../../../", import.meta.url).pathname;
const rs = requireRuleset(JSON.parse(readFileSync(`${root}leagues/hypeseason/ruleset.v1.json`, "utf8")));
const W = 4;
const p = (id: string, pos: string, perWeek: number, bye?: number): TradePlayer => ({ id, name: id, positions: [pos], weekly: Array.from({ length: W }, (_, w) => (w === bye ? 0 : perWeek)) });

// A full 16-man roster for each side; mine is thin at WR, theirs is thin at RB.
const mine: TradePlayer[] = [
  p("qb1", "QB", 20), p("rb1", "RB", 15), p("rb2", "RB", 13), p("rb3", "RB", 12), p("rb4", "RB", 10),
  p("wr1", "WR", 12), p("wr2", "WR", 6), p("wr3", "WR", 5), p("te1", "TE", 8), p("te2", "TE", 4),
  p("k1", "K", 8), p("DEF:A", "DEF", 7), p("qb2", "QB", 14), p("wr4", "WR", 4), p("rb5", "RB", 3), p("te3", "TE", 2),
];
const theirs: TradePlayer[] = [
  p("oqb", "QB", 18), p("orb1", "RB", 9), p("orb2", "RB", 5), p("owr1", "WR", 15), p("owr2", "WR", 14), p("owr3", "WR", 13), p("owr4", "WR", 11),
  p("ote", "TE", 7), p("ok", "K", 7), p("DEF:B", "DEF", 6), p("oqb2", "QB", 10), p("owr5", "WR", 9), p("orb3", "RB", 4), p("ote2", "TE", 3), p("owr6", "WR", 8), p("orb4", "RB", 2),
];

describe("gradeTrade", () => {
  it("values a roster by its best lineup each week, byes included", () => {
    const v = seasonValue(rs, mine, W);
    // QB 20 + RB 15,13 + WR 12,6 + TE 8 + W/T 5 (wr3) + W/R 12 (rb3) + K 8 + DEF 7 = 106 per week.
    expect(v.total).toBeCloseTo(106 * W, 6);
    expect(v.unfillable).toEqual([]);
    const withBye = seasonValue(rs, mine.map((x) => (x.id === "qb1" ? p("qb1", "QB", 20, 1) : x)), W);
    expect(withBye.total).toBeCloseTo(106 * W - 6, 6); // qb2 (14) starts in the bye week
  });
  it("divides the per-week numbers by the week-equivalents when the weekly values are weighted", () => {
    const g = gradeTrade(rs, mine, theirs, { give: ["rb3"], get: ["owr2"] });
    const weighted = gradeTrade(rs, mine, theirs, { give: ["rb3"], get: ["owr2"] }, { weeksEquivalent: W / 2 });
    expect(weighted.mine.delta).toBeCloseTo(g.mine.delta, 9);
    expect(weighted.mine.perWeek).toBeCloseTo(g.mine.perWeek * 2, 9);
    expect(weighted.theirs.perWeek).toBeCloseTo(g.theirs.perWeek * 2, 9);
  });
  it("recommends a swap that fills my need and does not hurt them, and reports both sides", () => {
    const g = gradeTrade(rs, mine, theirs, { give: ["rb3"], get: ["owr2"] });
    expect(g.weeks).toBe(W);
    expect(g.mine.perWeek).toBeGreaterThanOrEqual(1.5);
    expect(g.theirs.perWeek).toBeGreaterThan(0);
    expect(g.verdict).toBe("accept");
    expect(g.issues).toEqual([]);
    expect(g.reason).toMatch(/pts\/week to my best lineup over 4 weeks/);
    expect(g.mine.rosterAfter).toBe(16);
  });
  it("rejects a clearly losing offer and anything that gives up a protected player", () => {
    const losing = gradeTrade(rs, mine, theirs, { give: ["rb1"], get: ["orb4"] });
    expect(losing.verdict).toBe("reject");
    expect(losing.reason).toMatch(/clearly losing/);
    expect(losing.mine.perWeek).toBeLessThan(-2);
    const prot = gradeTrade(rs, mine, theirs, { give: ["rb3"], get: ["owr2"] }, { protectedIds: ["rb3"] });
    expect(prot.verdict).toBe("reject");
    expect(prot.issues).toEqual(["rb3 is protected and is never offered"]);
  });
  it("flags a lopsided proposal, an unknown player, and a roster that would go over the limit", () => {
    const unfair = gradeTrade(rs, mine, theirs, { give: ["te3"], get: ["owr1"] });
    expect(unfair.verdict).toBe("accept");
    expect(unfair.issues.some((i) => /other side loses .* league-vote risk/.test(i))).toBe(true);
    expect(gradeTrade(rs, mine, theirs, { give: ["nobody"], get: ["owr1"] }).issues).toContain("nobody is not on my roster");
    const twoForOne = gradeTrade(rs, mine, theirs, { give: ["te3"], get: ["owr1", "owr5"] });
    expect(twoForOne.mine.overCapacity).toBe(1);
    expect(twoForOne.issues.some((i) => /1 over the roster limit/.test(i))).toBe(true);
    const inBand = gradeTrade(rs, mine, theirs, { give: ["wr3"], get: ["owr5"] });
    expect(["consider", "accept"]).toContain(inBand.verdict);
  });
  it("proposes one-for-one trades that help me without hurting them, best first, never a protected player", () => {
    const ideas = proposeTrades(rs, mine, new Map([[3, theirs]]), { limit: 5 });
    expect(ideas.length).toBeGreaterThan(0);
    for (const i of ideas) {
      expect(i.team).toBe(3);
      expect(i.grade.mine.perWeek).toBeGreaterThanOrEqual(1.5);
      expect(i.grade.theirs.perWeek).toBeGreaterThanOrEqual(0);
      expect(i.grade.issues).toEqual([]);
    }
    const scores = ideas.map((i) => i.grade.mine.perWeek + i.grade.theirs.perWeek);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
    const without = proposeTrades(rs, mine, new Map([[3, theirs]]), { protectedIds: ideas.map((i) => i.offer.give[0]!) });
    expect(without.every((i) => !ideas.some((j) => j.offer.give[0] === i.offer.give[0]))).toBe(true);
  });
});
