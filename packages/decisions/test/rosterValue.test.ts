import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { requireRuleset } from "@fa/rules";
import { type RosterSimPlayer, rosterValue, seasonValue, type TradePlayer, uniformCache, uniforms } from "../src/index";

const root = new URL("../../../", import.meta.url).pathname;
const rs = requireRuleset(JSON.parse(readFileSync(`${root}leagues/hypeseason/ruleset.v1.json`, "utf8")));
const WEEKS = [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
const sp = (id: string, pos: string, mean: number, pPlay = 0.9, lead?: RosterSimPlayer["lead"]): RosterSimPlayer => ({
  id, positions: [pos], meanIfPlays: WEEKS.map(() => mean), pPlay: WEEKS.map(() => pPlay), lead,
});
const roster: RosterSimPlayer[] = [
  sp("qb1", "QB", 20), sp("qb2", "QB", 14),
  sp("rb1", "RB", 15), sp("rb2", "RB", 13), sp("rb3", "RB", 10), sp("rb4", "RB", 8),
  sp("wr1", "WR", 14), sp("wr2", "WR", 12), sp("wr3", "WR", 9), sp("wr4", "WR", 7), sp("wr5", "WR", 5),
  sp("te1", "TE", 8), sp("te2", "TE", 4), sp("k1", "K", 8, 1), sp("DEF:A", "DEF", 7, 1),
];
const toTrade = (p: RosterSimPlayer): TradePlayer => ({ id: p.id, name: p.id, positions: p.positions, weekly: p.meanIfPlays.map((m, i) => m * p.pPlay[i]!), sim: { meanIfPlays: p.meanIfPlays, pPlay: p.pPlay, lead: p.lead } });

describe("rosterValue", () => {
  it("with draws 0 equals the expectation path (seasonValue) exactly", () => {
    const v = rosterValue(rs, roster, { weeks: WEEKS, draws: 0, seedKey: "t" });
    const e = seasonValue(rs, roster.map(toTrade), WEEKS.length);
    expect(v.total).toBeCloseTo(e.total, 9);
    expect(v.se).toBe(0);
    expect(v.unfillable).toEqual([]);
    expect(seasonValue(rs, roster.map(toTrade), WEEKS.length, { valuation: "simulated", draws: 0, seedKey: "t" }).total).toBe(e.total);
  });
  it("is deterministic and reports a standard error that shrinks with the draws", () => {
    const a = rosterValue(rs, roster, { weeks: WEEKS, draws: 200, seedKey: "2026|v1" });
    const b = rosterValue(rs, roster, { weeks: WEEKS, draws: 200, seedKey: "2026|v1" });
    expect(b).toEqual(a);
    expect(a.perWeek).toHaveLength(WEEKS.length);
    expect(a.total).toBeCloseTo(a.perWeek.reduce((x, y) => x + y, 0), 9);
    expect(a.se).toBeGreaterThan(0);
    const c = rosterValue(rs, roster, { weeks: WEEKS, draws: 1000, seedKey: "2026|v1" });
    expect(c.se).toBeLessThan(a.se);
    expect(rosterValue(rs, roster, { weeks: WEEKS, draws: 200, seedKey: "other" }).total).not.toBe(a.total);
  });
  it("draws the same uniforms for a player on every roster (common random numbers)", () => {
    const u1 = uniforms("k", 7, "rb1", 50);
    const u2 = uniforms("k", 7, "rb1", 50, uniformCache());
    expect([...u2]).toEqual([...u1]);
    expect([...uniforms("k", 8, "rb1", 50)]).not.toEqual([...u1]);
    // A roster missing one player: everyone else's draws are unchanged, so the delta is the player's own contribution.
    const full = rosterValue(rs, roster, { weeks: WEEKS, draws: 300, seedKey: "k" });
    const without = rosterValue(rs, roster.filter((p) => p.id !== "wr5"), { weeks: WEEKS, draws: 300, seedKey: "k" });
    // wr5 only ever plays when enough WR/TE are out; his marginal value is small but never negative.
    expect(full.total - without.total).toBeGreaterThanOrEqual(0);
    expect(full.total - without.total).toBeLessThan(5 * WEEKS.length);
  });
  it("gives a 4th running back positive marginal value under the simulation and none under the expectation", () => {
    const without = roster.filter((p) => p.id !== "rb4");
    const simFull = rosterValue(rs, roster, { weeks: WEEKS, draws: 400, seedKey: "k" });
    const simLess = rosterValue(rs, without, { weeks: WEEKS, draws: 400, seedKey: "k" });
    expect(simFull.total - simLess.total).toBeGreaterThan(0.5);
    const expFull = rosterValue(rs, roster, { weeks: WEEKS, draws: 0, seedKey: "k" });
    const expLess = rosterValue(rs, without, { weeks: WEEKS, draws: 0, seedKey: "k" });
    expect(expFull.total - expLess.total).toBe(0);
  });
  it("pays the handcuff bonus only in draws where the lead is out and the backup in, and never this week", () => {
    const lead = sp("rb1", "RB", 20, 0.5);
    const backup = sp("rb4", "RB", 2, 1, { id: "rb1", share: 0.5 });
    const solo = [sp("qb1", "QB", 20), lead, sp("rb2", "RB", 13, 1), backup, sp("wr1", "WR", 14, 1), sp("wr2", "WR", 12, 1), sp("te1", "TE", 8, 1), sp("k1", "K", 8, 1), sp("DEF:A", "DEF", 7, 1)];
    const weeks = [6, 7];
    const draws = 1000;
    const withBonus = rosterValue(rs, solo, { weeks, draws, seedKey: "h" });
    const noBonus = rosterValue(rs, solo.map((p) => (p.id === "rb4" ? { ...p, lead: undefined } : p)), { weeks, draws, seedKey: "h" });
    expect(withBonus.perWeek[0]).toBe(noBonus.perWeek[0]); // this week: no bonus
    // Week 7: the lead is out in about half the draws; each pays 0.5 × 20 = 10 to the backup, who then starts.
    const u = uniforms("h", 7, "rb1", draws);
    const outDraws = [...u].filter((x) => !(x < 0.5)).length;
    expect(withBonus.perWeek[1]! - noBonus.perWeek[1]!).toBeCloseTo((outDraws / draws) * 10, 6);
    // A lead off the roster: his draws come from his own stream and his means from the lead block.
    const away = solo.filter((p) => p.id !== "rb1").map((p) => (p.id === "rb4" ? { ...p, lead: { id: "rb1", share: 0.5, meanIfPlays: lead.meanIfPlays, pPlay: lead.pPlay } } : p));
    const awayNo = solo.filter((p) => p.id !== "rb1");
    const a = rosterValue(rs, away, { weeks, draws, seedKey: "h" });
    const b = rosterValue(rs, awayNo, { weeks, draws, seedKey: "h" });
    expect(a.perWeek[1]! - b.perWeek[1]!).toBeCloseTo((outDraws / draws) * 10, 6);
    // The default share comes from the options when the lead block has none.
    const dflt = rosterValue(rs, solo.map((p) => (p.id === "rb4" ? { ...p, lead: { id: "rb1" } } : p)), { weeks, draws, seedKey: "h", handcuffShare: 0.5 });
    expect(dflt.total).toBe(withBonus.total);
  });
  it("one 15-player, 11-week valuation at 200 draws runs well under a second", () => {
    const t0 = performance.now();
    for (let i = 0; i < 10; i++) rosterValue(rs, roster, { weeks: WEEKS, draws: 200, seedKey: `t${i}` });
    const ms = (performance.now() - t0) / 10;
    console.log(`rosterValue 15 players × 11 weeks × 200 draws: ${ms.toFixed(1)} ms`);
    expect(ms).toBeLessThan(200);
  });
  it("falls back to optimizeLineup for a multi-position player", () => {
    const flex = roster.map((p) => (p.id === "te2" ? { ...p, positions: ["WR", "TE"] } : p));
    const v = rosterValue(rs, flex, { weeks: WEEKS.slice(0, 2), draws: 20, seedKey: "m" });
    expect(v.total).toBeGreaterThan(0);
    expect(rosterValue(rs, flex, { weeks: WEEKS.slice(0, 2), draws: 0, seedKey: "m" }).total).toBeCloseTo(seasonValue(rs, flex.map(toTrade), 2).total, 9);
  });
});
