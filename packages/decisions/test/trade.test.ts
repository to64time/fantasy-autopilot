import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { requireRuleset } from "@fa/rules";
import { MARKET_V1, type MarketPlayerView, type MarketView, gradeTrade, proposeTrades, seasonValue, type TradePlayer } from "../src/index";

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

describe("two-for-one proposals", () => {
  // Their tight end is weak and their bench is thin: two of my depth players for one of their starters helps both sides.
  const theirsThin: TradePlayer[] = theirs.map((x) => (x.id === "ote" ? p("ote", "TE", 2) : x.id === "owr6" ? p("owr6", "WR", 1) : x));
  const others = new Map([[3, theirsThin]]);
  const both = proposeTrades(rs, mine, others, { limit: 1000 });
  it("proposes a pair that upgrades a starter while every slot stays fillable, graded as the trade itself", () => {
    const pairs = both.filter((i) => i.shape === "2-for-1");
    expect(pairs.length).toBeGreaterThan(0);
    expect(both.some((i) => i.shape === "1-for-1")).toBe(true);
    for (const i of pairs) {
      expect(i.offer.give).toHaveLength(2);
      expect(i.offer.get).toHaveLength(1);
      expect(i.giveNames).toEqual(i.offer.give);
      expect(i.grade.mine.perWeek).toBeGreaterThanOrEqual(1.5);
      expect(i.grade.theirs.perWeek).toBeGreaterThanOrEqual(0);
      expect(i.grade.mine.rosterAfter).toBe(15);
      expect(i.grade.mine.unfillableWeeks).toEqual([]);
      // The only issue a pair may carry is the other side's roster spot (they drop someone before it goes through).
      expect(i.grade.theirs.overCapacity).toBe(1);
      expect(i.grade.issues).toEqual(["they would be 1 over the roster limit"]);
      // Graded exactly as the trade itself.
      const direct = gradeTrade(rs, mine, theirsThin, i.offer);
      expect(i.grade.mine.delta).toBeCloseTo(direct.mine.delta, 9);
      expect(i.grade.theirs.delta).toBeCloseTo(direct.theirs.delta, 9);
      // Not a throw-in: neither half alone does as well for both sides.
      for (const g of i.offer.give) {
        const half = gradeTrade(rs, mine, theirsThin, { give: [g], get: i.offer.get });
        expect(half.issues.length > 0 || half.mine.perWeek < 1.5 || half.theirs.perWeek < 0 || half.mine.perWeek < i.grade.mine.perWeek - 1e-9 || half.theirs.perWeek < i.grade.theirs.perWeek - 1e-9).toBe(true);
      }
    }
    // te2 (my second tight end) plus a bench back for one of their starting receivers is the textbook case: they fill TE, I upgrade WR.
    const textbook = pairs.find((i) => i.offer.give.includes("te2") && i.offer.get[0] === "owr2");
    expect(textbook).toBeDefined();
    expect(textbook!.grade.theirs.perWeek).toBeGreaterThan(gradeTrade(rs, mine, theirsThin, { give: [textbook!.offer.give.find((g) => g !== "te2")!], get: ["owr2"] }).theirs.perWeek);
  });
  it("never proposes a pair that would empty a starter slot, nor a kicker, a defense or a protected player in one", () => {
    // Their star is worth more than my QB1, so both quarterbacks are in the pool; giving both would empty QB.
    // Every pair is tried (no budget, no one-for-one halves to dominate them) so the quarterback pair is enumerated and must fall out.
    const star = p("ostar", "WR", 30);
    const withStar = new Map([[3, [...theirsThin, star]]]);
    const ideas = proposeTrades(rs, mine, withStar, { limit: 1000, minTheirPerWeek: -10, unfairPerWeek: -100, shapes: ["2-for-1"], maxPairsPerTeam: 10_000 });
    expect(ideas.some((i) => i.offer.get[0] === "ostar")).toBe(true);
    expect(ideas.some((i) => i.offer.give.includes("qb1"))).toBe(true);
    expect(ideas.some((i) => i.offer.give.includes("qb1") && i.offer.give.includes("qb2"))).toBe(false);
    expect(gradeTrade(rs, mine, [...theirsThin, star], { give: ["qb1", "qb2"], get: ["ostar"] }).issues).toContain("a starter slot would be empty in 4 week(s) after the trade");
    for (const i of ideas) {
      expect(i.grade.mine.unfillableWeeks).toEqual([]);
      if (i.shape === "2-for-1") expect(i.offer.give.some((g) => g === "k1" || g === "DEF:A")).toBe(false);
    }
    const prot = proposeTrades(rs, mine, withStar, { limit: 1000, minTheirPerWeek: -10, unfairPerWeek: -100, maxPairsPerTeam: 10_000, protectedIds: ["rb4", "te2", "wr4"] });
    expect(prot.length).toBeGreaterThan(0);
    for (const i of prot) expect(i.offer.give.some((g) => ["rb4", "te2", "wr4"].includes(g))).toBe(false);
  });
  it("bounds the search: at most maxPairsPerTeam pairs graded per team, their top `topGets` as the get", () => {
    const few = proposeTrades(rs, mine, others, { limit: 1000, maxPairsPerTeam: 3 });
    expect(few.filter((i) => i.shape === "2-for-1").length).toBeLessThanOrEqual(3);
    expect(few.filter((i) => i.shape === "1-for-1")).toEqual(both.filter((i) => i.shape === "1-for-1"));
    const one = proposeTrades(rs, mine, others, { limit: 1000, topGets: 1 });
    expect(new Set(one.filter((i) => i.shape === "2-for-1").map((i) => i.offer.get[0])).size).toBeLessThanOrEqual(1);
    expect(one.filter((i) => i.shape === "2-for-1").every((i) => i.offer.get[0] === "owr1")).toBe(true);
  });
  it("with shapes [\"1-for-1\"] or maxPairsPerTeam 0 the output is byte-identical to the one-for-one list", () => {
    const only = proposeTrades(rs, mine, others, { limit: 1000, shapes: ["1-for-1"] });
    expect(only.length).toBeGreaterThan(0);
    expect(only.every((i) => i.shape === "1-for-1" && i.offer.give.length === 1)).toBe(true);
    expect(JSON.stringify(proposeTrades(rs, mine, others, { limit: 1000, maxPairsPerTeam: 0 }))).toBe(JSON.stringify(only));
    // The one-for-ones in the merged list are the same ideas in the same order; the pairs are mixed in by the same score.
    expect(JSON.stringify(both.filter((i) => i.shape === "1-for-1"))).toBe(JSON.stringify(only));
    const scores = both.map((i) => i.grade.mine.perWeek + i.grade.theirs.perWeek);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
    expect(proposeTrades(rs, mine, others, { limit: 1000, shapes: ["2-for-1"] }).every((i) => i.shape === "2-for-1")).toBe(true);
  });
  it("with a market the two shapes are ranked together by ev, the pair's market delta being give1 + give2 − get", () => {
    const players = new Map<string, MarketPlayerView>();
    for (const x of [...mine, ...theirsThin]) players.set(x.id, { position: x.positions[0]!, market: x.weekly[0]! * 8, ownValue: x.weekly[0]! * 8 });
    const market: MarketView = { params: MARKET_V1, players };
    const ideas = proposeTrades(rs, mine, others, { limit: 1000, market });
    expect(ideas.some((i) => i.shape === "2-for-1")).toBe(true);
    expect(ideas.some((i) => i.shape === "1-for-1")).toBe(true);
    for (let k = 1; k < ideas.length; k++) expect(ideas[k - 1]!.acceptance!.ev).toBeGreaterThanOrEqual(ideas[k]!.acceptance!.ev);
    for (const i of ideas) {
      const give = i.offer.give.reduce((a, id) => a + players.get(id)!.market, 0);
      const get = players.get(i.offer.get[0]!)!.market;
      expect(i.acceptance!.marketGive).toBeCloseTo(give, 9);
      expect(i.acceptance!.marketGet).toBeCloseTo(get, 9);
      expect(i.acceptance!.theirMarketDelta).toBeCloseTo(give - get, 9);
      expect(i.tags).not.toContain("veto-risk");
    }
    // The shapes interleave: a pair outranks at least one single.
    const lastPair = ideas.map((i) => i.shape).lastIndexOf("2-for-1");
    const firstSingle = ideas.map((i) => i.shape).indexOf("1-for-1");
    expect(lastPair).toBeGreaterThan(firstSingle);
    expect(ideas.findIndex((i) => i.shape === "2-for-1")).toBeLessThan(ideas.length - 1);
  });
});

describe("the simulated valuation", () => {
  const WEEKS = 6;
  const sim = (id: string, pos: string, mean: number, pPlay: number, lead?: { id: string; mean: number; pPlay: number }): TradePlayer => ({
    id, name: id, positions: [pos], weekly: Array.from({ length: WEEKS }, () => mean * pPlay),
    sim: {
      meanIfPlays: Array.from({ length: WEEKS }, () => mean), pPlay: Array.from({ length: WEEKS }, () => pPlay),
      lead: lead ? { id: lead.id, meanIfPlays: Array.from({ length: WEEKS }, () => lead.mean), pPlay: Array.from({ length: WEEKS }, () => lead.pPlay) } : undefined,
    },
  });
  const mineS: TradePlayer[] = [
    sim("qb1", "QB", 20, 0.95), sim("qb2", "QB", 14, 0.95), sim("rb1", "RB", 15, 0.9), sim("rb2", "RB", 13, 0.9), sim("rb3", "RB", 10, 0.9),
    sim("wr1", "WR", 14, 0.9), sim("wr2", "WR", 12, 0.9), sim("wr3", "WR", 9, 0.9), sim("wr4", "WR", 7, 0.9), sim("wr5", "WR", 5, 0.9),
    sim("te1", "TE", 8, 0.9), sim("te2", "TE", 4, 0.9), sim("k1", "K", 8, 1), sim("DEF:A", "DEF", 7, 1), sim("rb4", "RB", 8, 0.9, { id: "orb1", mean: 16, pPlay: 0.9 }),
  ];
  const theirsS: TradePlayer[] = [
    sim("oqb", "QB", 18, 0.95), sim("orb1", "RB", 16, 0.9), sim("orb2", "RB", 9, 0.9), sim("orb3", "RB", 8, 0.9), sim("orb4", "RB", 6, 0.9),
    sim("owr1", "WR", 15, 0.9), sim("owr2", "WR", 13, 0.9), sim("owr3", "WR", 11, 0.9), sim("owr4", "WR", 10, 0.9), sim("owr5", "WR", 9, 0.9),
    sim("ote", "TE", 7, 0.9), sim("ote2", "TE", 3, 0.9), sim("ok", "K", 7, 1), sim("DEF:B", "DEF", 6, 1), sim("oqb2", "QB", 10, 0.95),
  ];
  const simOpts = { valuation: "simulated" as const, draws: 300, seedKey: "2026|v1", firstWeek: 6 };
  it("with draws 0 grades exactly as the expectation, and a no-op trade grades exactly 0", () => {
    const e = gradeTrade(rs, mineS, theirsS, { give: ["rb3"], get: ["owr2"] });
    const z = gradeTrade(rs, mineS, theirsS, { give: ["rb3"], get: ["owr2"] }, { ...simOpts, draws: 0 });
    expect(z.mine.delta).toBe(e.mine.delta);
    expect(z.theirs.delta).toBe(e.theirs.delta);
    const noop = gradeTrade(rs, mineS, [...theirsS, mineS.find((p) => p.id === "wr4")!], { give: ["wr4"], get: ["wr4"] }, simOpts);
    expect(noop.mine.delta).toBe(0);
  });
  it("is deterministic and values the same player with identical draws on both rosters", () => {
    const a = gradeTrade(rs, mineS, theirsS, { give: ["rb3"], get: ["owr2"] }, simOpts);
    const b = gradeTrade(rs, mineS, theirsS, { give: ["rb3"], get: ["owr2"] }, simOpts);
    expect(b).toEqual(a);
    // Swapping a player for an identical twin (same means and P(play), a different id) is not 0: the twin's draws differ.
    // Swapping him for himself (common random numbers) is exactly 0 on both sides.
    const twin = { ...mineS.find((p) => p.id === "rb3")! };
    const self = gradeTrade(rs, mineS, [...theirsS, twin], { give: ["rb3"], get: ["rb3"] }, simOpts);
    expect(self.mine.delta).toBe(0);
    expect(self.theirs.delta).toBe(0);
  });
  it("gives a 4th running back value the expectation does not see", () => {
    const e = gradeTrade(rs, mineS, theirsS, { give: ["rb4"], get: ["ote2"] });
    const s = gradeTrade(rs, mineS, theirsS, { give: ["rb4"], get: ["ote2"] }, simOpts);
    expect(e.mine.delta).toBe(0); // rb4 never starts on expectations (RB 15, 13, 10 ahead of him), ote2 neither
    expect(s.mine.delta).toBeLessThan(-0.5); // under the simulation he covers the weeks a starter sits
  });
  it("pays the handcuff only with a share, and only when the lead can be out", () => {
    const base = gradeTrade(rs, mineS, theirsS, { give: ["wr5"], get: ["orb4"] }, simOpts);
    const cuffed = gradeTrade(rs, mineS, theirsS, { give: ["wr5"], get: ["orb4"] }, { ...simOpts, handcuffShare: 0.3 });
    // rb4 backs up orb1 (on the other roster): with a share his roster is worth more in both baselines, the delta on my side is unchanged in sign.
    expect(cuffed.mine.before).toBeGreaterThan(base.mine.before);
    expect(cuffed.theirs.before).toBe(base.theirs.before);
  });
  it("proposeTrades screens on the expectation and re-grades the survivors by the simulation", () => {
    const others = new Map([[2, theirsS]]);
    const e = proposeTrades(rs, mineS, others, { limit: 5, minTheirPerWeek: -3 });
    const s = proposeTrades(rs, mineS, others, { ...simOpts, limit: 5, minTheirPerWeek: -3 });
    expect(s.length).toBeGreaterThan(0);
    for (const i of s) expect(i.grade.mine.perWeek).toBeGreaterThanOrEqual(1.5);
    expect(e.length).toBeGreaterThan(0);
  });
});

describe("each side in its own weeks (audit BUG-032)", () => {
  // My weights: every week counts. Theirs: they are out of it in the last two weeks (their playoff odds).
  const mineW = [1, 1, 1, 1];
  const theirW = [1, 1, 0, 0];
  const withBase = (ps: readonly TradePlayer[]) => ps.map((x) => ({ ...x, base: [...x.weekly] }));
  const m = withBase(mine), t = withBase(theirs);
  const offer = { give: ["rb3"], get: ["owr2"] };
  it("values the other side with its own weights and divides by its own week-equivalents; mine is untouched", () => {
    const old = gradeTrade(rs, m, t, offer, { weeksEquivalent: 4, weights: mineW });
    const own = gradeTrade(rs, m, t, offer, { weeksEquivalent: 4, weights: mineW, theirs: { weights: theirW, weeksEquivalent: 2 } });
    expect(own.mine).toEqual(old.mine);
    // Two of the four weeks count for them: half the delta, over two week-equivalents (the same per week here).
    expect(own.theirs.delta).toBeCloseTo(old.theirs.delta / 2, 9);
    expect(own.theirs.perWeek).toBeCloseTo(own.theirs.delta / 2, 9);
    expect(own.theirs.before).toBeCloseTo(seasonValue(rs, t, 2).total, 9);
    // A week they will not play is worth nothing to them, whatever it is worth to me.
    const late = gradeTrade(rs, m, t, offer, { weeksEquivalent: 4, theirs: { weights: [0, 0, 0, 1], weeksEquivalent: 1 } });
    expect(late.theirs.delta).toBeCloseTo(old.theirs.delta / 4, 9);
    expect(late.theirs.perWeek).toBeCloseTo(late.theirs.delta, 9);
  });
  it("without their weights the grade is exactly as before, base or not", () => {
    expect(gradeTrade(rs, m, t, offer, { weeksEquivalent: 4 })).toEqual(gradeTrade(rs, mine, theirs, offer, { weeksEquivalent: 4 }));
  });
  it("proposeTrades screens and grades each team on its own weights", () => {
    const others = new Map([[2, t]]);
    const plain = proposeTrades(rs, m, others, { limit: 50 });
    const own = proposeTrades(rs, m, others, { limit: 50, teamWeights: new Map([[2, { weights: theirW, weeksEquivalent: 2 }]]) });
    expect(own.length).toBeGreaterThan(0);
    const key = (i: (typeof own)[number]) => `${i.offer.give.join("+")}|${i.offer.get.join("+")}`;
    for (const idea of own) {
      const again = gradeTrade(rs, m, t, idea.offer, { theirs: { weights: theirW, weeksEquivalent: 2 } });
      expect(idea.grade.theirs.delta).toBeCloseTo(again.theirs.delta, 9);
      expect(idea.grade.mine).toEqual(again.mine);
      // The same idea on my weights for them had twice the delta: two of their four weeks count now.
      const before = plain.find((x) => key(x) === key(idea));
      if (before) expect(idea.grade.theirs.delta).toBeCloseTo(before.grade.theirs.delta / 2, 9);
    }
    expect(proposeTrades(rs, m, others, { limit: 50, teamWeights: new Map() })).toEqual(plain);
  });
});
