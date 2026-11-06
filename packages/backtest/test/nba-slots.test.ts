/**
 * The brainstorm study's B2 (docs/BRAINSTORM-STUDY.md): the lottery as read for the study (balls, the relegated floor,
 * the playoff teams' fixed slots), the ranks, and the variant's pairing and buckets on made-up seasons.
 */
import { describe, expect, it } from "vitest";
import { SLOTS_STUDY, type TeamSeason, earlyRanks, earlyStrength, finalRanks, lotteryExpectation, secondRoundSlot, slotsVariant } from "../src";

describe("the league's lottery as read for B2", () => {
  // The expected slot itself: value(slot) = slot.
  const slot = lotteryExpectation((s) => s, 40_000, 7);
  it("gives the playoff teams their inverse-record slots, 17th to 30th", () => {
    for (let w = 17; w <= 30; w++) expect(slot[w - 1]).toBe(w);
  });
  it("keeps the 3 worst no lower than 12th, and every lottery team within 1-16", () => {
    // P(slot > 12) for each team: 0 for the relegated; P(slot > 16) is 0 for every lottery team.
    const below12 = lotteryExpectation((s) => (s > 12 ? 1 : 0), 40_000, 5);
    const below16 = lotteryExpectation((s) => (s > 16 ? 1 : 0), 40_000, 5);
    for (let w = 1; w <= 3; w++) expect(below12[w - 1]).toBe(0);
    for (let w = 4; w <= 10; w++) expect(below12[w - 1]!).toBeGreaterThan(0); // the 3-ball teams can fall to 13th-16th
    for (let w = 1; w <= 16; w++) expect(below16[w - 1]).toBe(0);
    for (let w = 1; w <= 3; w++) expect(slot[w - 1]!).toBeLessThan(12);
  });
  it("orders the expected slots by balls: 3 balls best, then the relegated (2 + the floor), the 9/10 seeds (2), the 7-v-8 losers (1)", () => {
    const three = slot.slice(3, 10);
    const relegated = slot.slice(0, 3);
    const two = slot.slice(10, 14);
    const one = slot.slice(14, 16);
    const avg = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
    expect(avg(three)).toBeLessThan(avg(two));
    expect(avg(relegated)).toBeLessThan(avg(two));
    expect(avg(two)).toBeLessThan(avg(one));
    // The 16 lottery slots are each used once per draw: the expected slots sum to 1 + … + 16.
    expect(slot.slice(0, 16).reduce((s, x) => s + x, 0)).toBeCloseTo(136, 6);
  });
  it("is seeded: the same draws give the same numbers", () => {
    expect(lotteryExpectation((s) => s * s, 5_000, 11)).toEqual(lotteryExpectation((s) => s * s, 5_000, 11));
  });
});

describe("ranks and the variant", () => {
  const team = (teamId: string, season: number, diffs: number[]): TeamSeason => ({ teamId, season, games: diffs.map((d, i) => ({ date: `${season}-01-${String(i + 1).padStart(2, "0")}`, gameId: `${teamId}${i}`, diff: d, win: d > 0 })) });
  it("ranks by win share, ties by point differential; early strength by the first games in date order", () => {
    const s = [team("a", 2010, [5, 5, -1]), team("b", 2010, [1, 1, -20]), team("c", 2010, [-3, -3, -3])];
    expect([...finalRanks(s)]).toEqual([["a", 1], ["b", 2], ["c", 3]]);
    expect(earlyStrength(team("x", 2010, [10, -10, 50]), 2)).toBe(0);
    expect(earlyRanks(s, 1).get("a")).toBe(1);
  });
  it("pairs each origin with the final rank k seasons on, and R1 is the bucket's train mean of V", () => {
    // 30 teams whose strength never changes: team i is always rank i. V(final rank) = rank, so R1 recovers it by bucket.
    const seasons = new Map<number, TeamSeason[]>();
    for (let t = 2005; t <= 2026; t++) seasons.set(t, Array.from({ length: 30 }, (_, i) => team(`t${String(i).padStart(2, "0")}`, t, Array.from({ length: 12 }, () => 30 - i))));
    // V is indexed worst first: V[w − 1]; the variant reads V[30 − f].
    const V = Array.from({ length: 30 }, (_, w) => 30 - w);
    const v = slotsVariant("persistent", seasons, V, 15.5, (t) => earlyRanks(seasons.get(t)!));
    for (const h of v.horizons) {
      expect(h.table.map((x) => Math.round(x * 10) / 10)).toEqual([3, 8, 13, 18, 23, 28]);
      expect(h.rmse.R1).toBeLessThan(h.rmse.R0);
      expect(h.decision).toBe("R1");
      expect(h.testPairs).toBe(30 * (2026 - SLOTS_STUDY.testFirstOrigin - h.k + 1));
    }
  });
});

describe("the NBA's own 3-2-1 draw (Kyle, Nov 5 2026: study the NBA rules)", () => {
  const n = 100_000;
  const p = (f: (s: number) => boolean) => lotteryExpectation((s) => (f(s) ? 1 : 0), n, 13, "nba");
  it("reproduces the NBA's published odds within sampling error", () => {
    const one = p((s) => s === 1);
    const top10 = p((s) => s <= 10);
    const avg = lotteryExpectation((s) => s, n, 13, "nba");
    const near = (x: number, y: number, tol: number) => expect(Math.abs(x - y)).toBeLessThan(tol);
    near(one[0]!, 2 / 37, 0.005); // bottom three: 5.4%
    near(one[5]!, 3 / 37, 0.005); // 4th-10th worst: 8.1%
    near(one[12]!, 2 / 37, 0.005); // 9/10 seeds: 5.4%
    near(one[15]!, 1 / 37, 0.004); // 7-v-8 losers: 2.7%
    near(top10[0]!, 0.61, 0.02);
    near(top10[5]!, 0.73, 0.02);
    near(top10[12]!, 0.59, 0.02);
    near(top10[15]!, 0.35, 0.02);
    near(avg[0]!, 8, 0.3);
    near(avg[5]!, 7.4, 0.3);
    near(avg[12]!, 9, 0.3);
    near(avg[15]!, 11.6, 0.4);
  });
  it("never puts a relegated team below 12th, nor a lottery team below 16th", () => {
    const below12 = p((s) => s > 12);
    const below16 = p((s) => s > 16);
    for (let w = 1; w <= 3; w++) expect(below12[w - 1]).toBe(0);
    for (let w = 1; w <= 16; w++) expect(below16[w - 1]).toBe(0);
  });
});

describe("the second round's order (the NBA's 3-2-1, the league's CBA rule (D))", () => {
  it("inverts the lottery's order for its 16 teams (31st-46th), then the playoff teams 47th-60th worst first", () => {
    expect(secondRoundSlot(1)).toBe(46);
    expect(secondRoundSlot(16)).toBe(31);
    expect(secondRoundSlot(17)).toBe(47);
    expect(secondRoundSlot(30)).toBe(60);
    expect(new Set(Array.from({ length: 30 }, (_, i) => secondRoundSlot(i + 1))).size).toBe(30);
  });
});

