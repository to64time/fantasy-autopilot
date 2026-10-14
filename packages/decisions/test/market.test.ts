/**
 * Market value and P(accept) (docs/MODEL.md item B). Properties with fast-check, the versioned
 * parameters against fixtures/models/market-v1.json, B3 and the ATMFL proposals on the Week 5
 * market view (fixtures/hypeseason/market-view-2026-w05.json, from the real pipeline), and B4:
 * without a market `proposeTrades` is byte-identical to the pre-market algorithm.
 */
import { readFileSync } from "node:fs";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { requireRuleset } from "@fa/rules";
import {
  MARKET_V1, type MarketParams, type MarketPlayerView, type MarketView, type TradePlayer, assessMarket, availabilityDiscount, curveAt, currentRankWeight, gradeTrade, marketCurve, marketValue, pAccept,
  positionalMove, positionalRanks, proposeTrades, unrankedMarketValue,
} from "../src/index";

const root = new URL("../../../", import.meta.url).pathname;
const rs = requireRuleset(JSON.parse(readFileSync(`${root}leagues/hypeseason/ruleset.v1.json`, "utf8")));
const P = MARKET_V1;

describe("the versioned parameters", () => {
  it("are exactly fixtures/models/market-v1.json, as pre-registered", () => {
    const { note: _note, ...file } = JSON.parse(readFileSync(`${root}fixtures/models/market-v1.json`, "utf8")) as MarketParams & { note: string };
    expect(file).toEqual(P);
    expect(P.accept).toEqual({ intercept: 0.25, perMarketPoint: 1 / 8, perLineupPointPerWeek: 1 / 2 });
    expect(P.vetoBand).toBe(0.35);
    expect(P.parityBand).toBe(0.15);
    expect(P.positional).toEqual({ spots: { QB: 4, RB: 8, WR: 8, TE: 4 }, valueMargin: 8 });
  });
});

describe("positionalRanks and the curve", () => {
  it("ranks within each position by Yahoo's overall ranks", () => {
    const r = positionalRanks([
      { id: "a", position: "RB", preRank: 1, curRank: 40 }, { id: "b", position: "RB", preRank: 5, curRank: 2 }, { id: "c", position: "WR", preRank: 3, curRank: 3 }, { id: "d", position: "RB", preRank: 9, curRank: 9 },
    ]);
    expect(r.get("a")).toEqual({ id: "a", position: "RB", prePosRank: 1, curPosRank: 3 });
    expect(r.get("b")).toEqual({ id: "b", position: "RB", prePosRank: 2, curPosRank: 1 });
    expect(r.get("c")).toEqual({ id: "c", position: "WR", prePosRank: 1, curPosRank: 1 });
  });
  it("is value over the replacement, best first, clamped at 0 and 0 beyond its end", () => {
    const curve = marketCurve([{ position: "RB", value: 50 }, { position: "RB", value: 90 }, { position: "RB", value: 10 }, { position: "WR", value: 70 }], new Map([["RB", 20], ["WR", 80]]));
    expect(curve.get("RB")).toEqual([70, 30, 0]);
    expect(curve.get("WR")).toEqual([0]);
    expect(curveAt(curve, "RB", 1)).toBe(70);
    expect(curveAt(curve, "RB", 0)).toBe(70);
    expect(curveAt(curve, "RB", 3)).toBe(0);
    expect(curveAt(curve, "RB", 99)).toBe(0);
    expect(curveAt(curve, "TE", 1)).toBe(0);
  });
});

describe("marketValue properties", () => {
  const curveArb = fc.array(fc.double({ min: 0, max: 200, noNaN: true }), { minLength: 1, maxLength: 60 }).map((xs) => new Map([["RB", [...xs].sort((a, b) => b - a)]]));
  it("is monotone non-increasing in both ranks", () => {
    fc.assert(fc.property(curveArb, fc.integer({ min: 1, max: 70 }), fc.integer({ min: 1, max: 70 }), fc.integer({ min: 0, max: 17 }), fc.double({ min: 0, max: 1, noNaN: true }), (curve, pre, cur, weeks, avail) => {
      const v = (a: number, b: number) => marketValue(P, { position: "RB", prePosRank: a, curPosRank: b }, curve, weeks, avail);
      expect(v(pre + 1, cur)).toBeLessThanOrEqual(v(pre, cur) + 1e-9);
      expect(v(pre, cur + 1)).toBeLessThanOrEqual(v(pre, cur) + 1e-9);
      expect(v(pre, cur)).toBeGreaterThanOrEqual(0);
      expect(v(pre, cur)).toBeLessThanOrEqual(Math.max(...curve.get("RB")!) + 1e-9);
    }));
  });
  it("weights the current rank by min(0.7, weeksPlayed / 6), never below 0", () => {
    fc.assert(fc.property(fc.double({ min: -5, max: 40, noNaN: true }), (weeks) => {
      const w = currentRankWeight(P, weeks);
      expect(w).toBeGreaterThanOrEqual(0);
      expect(w).toBeLessThanOrEqual(0.7);
      expect(w).toBeCloseTo(Math.min(0.7, Math.max(0, weeks) / 6), 12);
    }));
    expect(currentRankWeight(P, 0)).toBe(0);
    expect(currentRankWeight(P, 3)).toBeCloseTo(0.5, 12);
    expect(currentRankWeight(P, 4)).toBeCloseTo(2 / 3, 12);
    expect(currentRankWeight(P, 6)).toBe(0.7);
  });
  it("discounts by availability within [0, 1], flat above the 0.8 floor", () => {
    fc.assert(fc.property(fc.double({ min: -1, max: 2, noNaN: true }), (a) => {
      const d = availabilityDiscount(P, a);
      expect(d).toBeGreaterThanOrEqual(0);
      expect(d).toBeLessThanOrEqual(1);
      if (a >= 0.8) expect(d).toBe(1);
      if (a >= 0 && a < 0.8) expect(d).toBeCloseTo(a / 0.8, 12);
    }));
    expect(availabilityDiscount(P, Number.NaN)).toBe(1);
    expect(unrankedMarketValue(P, 10)).toBeCloseTo(8, 12);
    expect(unrankedMarketValue(P, -3)).toBe(0);
  });
});

describe("pAccept", () => {
  it("is a probability, increasing in both deltas, 0.5 where the logit is 0", () => {
    fc.assert(fc.property(fc.double({ min: -200, max: 200, noNaN: true }), fc.double({ min: -20, max: 20, noNaN: true }), fc.double({ min: 0, max: 50, noNaN: true }), (m, l, d) => {
      const p = pAccept(P, m, l);
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThanOrEqual(1);
      expect(pAccept(P, m + d, l)).toBeGreaterThanOrEqual(p);
      expect(pAccept(P, m, l + d)).toBeGreaterThanOrEqual(p);
    }));
    expect(pAccept(P, -2, 0)).toBeCloseTo(0.5, 12);
    expect(pAccept(P, 0, 0)).toBeCloseTo(1 / (1 + Math.exp(-0.25)), 12);
    expect(pAccept(P, 8, 0)).toBeCloseTo(1 / (1 + Math.exp(-1.25)), 12);
    expect(pAccept(P, 0, 2)).toBeCloseTo(1 / (1 + Math.exp(-1.25)), 12);
  });
});

describe("assessMarket tags", () => {
  const view = (players: Record<string, MarketPlayerView>): MarketView => ({ params: P, players: new Map(Object.entries(players)) });
  it("buy-low on a player I get who fell at his position and we value 8+ over the market; sell-high on the mirror", () => {
    const v = view({
      fell: { position: "RB", market: 20, ownValue: 30, prePosRank: 4, curPosRank: 12 },
      fellLittle: { position: "RB", market: 20, ownValue: 30, prePosRank: 4, curPosRank: 11 },
      fellCheap: { position: "RB", market: 25, ownValue: 30, prePosRank: 4, curPosRank: 12 },
      rose: { position: "TE", market: 30, ownValue: 20, prePosRank: 8, curPosRank: 4 },
      flat: { position: "WR", market: 28, ownValue: 28, prePosRank: 5, curPosRank: 5 },
    });
    expect(assessMarket(v, ["flat"], ["fell"]).tags).toEqual(["buy-low"]);
    expect(assessMarket(v, ["flat"], ["fellLittle"]).tags).toEqual([]);
    expect(assessMarket(v, ["flat"], ["fellCheap"]).tags).toEqual([]);
    expect(assessMarket(v, ["rose"], ["flat"]).tags).toEqual(["sell-high"]);
    expect(assessMarket(v, ["fell"], ["rose"]).tags).toEqual(["parity-band"]); // the directions matter: a faller given, a riser got (and they lose 10 of 30 = 33%)
    expect(assessMarket(v, ["rose"], ["fell"]).tags).toEqual(["buy-low", "sell-high"]);
  });
  it("veto-risk beyond 35% of market value lost by the other side, parity-band from 15%, nothing when they gain", () => {
    const v = view({ a: { position: "RB", market: 100, ownValue: 0 }, b: { position: "RB", market: 70, ownValue: 0 }, c: { position: "RB", market: 60, ownValue: 0 }, d: { position: "RB", market: 84, ownValue: 0 } });
    expect(assessMarket(v, ["c"], ["a"])).toMatchObject({ marketGive: 60, marketGet: 100, theirMarketDelta: -40, theirLossShare: 0.4, tags: ["veto-risk"] });
    expect(assessMarket(v, ["b"], ["a"])).toMatchObject({ theirLossShare: 0.3, tags: ["parity-band"] });
    expect(assessMarket(v, ["d"], ["a"])).toMatchObject({ theirLossShare: 0.16, tags: ["parity-band"] });
    expect(assessMarket(v, ["a"], ["c"])).toMatchObject({ theirMarketDelta: 40, theirLossShare: 0, tags: [] });
    expect(assessMarket(v, ["a"], ["nobody"])).toMatchObject({ marketGet: 0, theirMarketDelta: 100, tags: [] });
  });
});

interface ViewFixture {
  week: number;
  weeksPlayed: number;
  replacement: Record<string, number>;
  players: Record<string, { name: string; team: number; position: string; ownValue: number; availability: number; preRank?: number; curRank?: number; prePosRank?: number; curPosRank?: number; market: number }>;
  snapshotRows: Array<{ id: string; position: string; preRank: number; curRank: number }>;
  proposals: Array<{ date: string; team: number; give: string[]; get: string[]; giveIds: string[]; getIds: string[]; atmflPAccept?: number; outcome: string; myLineupPerWeek: number; theirLineupPerWeek: number }>;
}

describe("the Week 5 market view (real pipeline, fixtures/hypeseason/market-view-2026-w05.json)", () => {
  const fx = JSON.parse(readFileSync(`${root}fixtures/hypeseason/market-view-2026-w05.json`, "utf8")) as ViewFixture;
  const entries = Object.entries(fx.players);
  const ranked = entries.filter(([, p]) => p.preRank !== undefined);
  const replacement = new Map(Object.entries(fx.replacement));
  it("reproduces every market value from the ranks, the curve and the availability", () => {
    const curve = marketCurve(entries.map(([, p]) => ({ position: p.position, value: p.ownValue + (replacement.get(p.position) ?? 0) })), replacement);
    const ranks = positionalRanks(fx.snapshotRows);
    expect(fx.snapshotRows.length).toBe(165);
    for (const [id, p] of ranked) {
      const r = ranks.get(id)!;
      expect([r.prePosRank, r.curPosRank]).toEqual([p.prePosRank, p.curPosRank]);
      expect(marketValue(P, r, curve, fx.weeksPlayed, p.availability)).toBeCloseTo(p.market, 2); // the fixture rounds ownValue to 4 decimals
    }
    for (const [, p] of entries.filter(([, p]) => p.preRank === undefined)) expect(unrankedMarketValue(P, p.ownValue)).toBeCloseTo(p.market, 3);
    expect(ranked.length).toBe(162);
    expect(entries.length).toBe(165);
  });
  it("B3: the positional buy-low / sell-high tag fires on ≤ 20% of rostered players (ATMFL's 30-spot overall rule: 67%)", () => {
    let move = 0, buyLow = 0, sellHigh = 0, overall30 = 0;
    for (const [, p] of ranked) {
      const spots = P.positional.spots[p.position]!;
      if (positionalMove(P, { position: p.position, prePosRank: p.prePosRank!, curPosRank: p.curPosRank! })) move++;
      if (p.curPosRank! - p.prePosRank! >= spots && p.ownValue - p.market >= P.positional.valueMargin) buyLow++;
      if (p.prePosRank! - p.curPosRank! >= spots && p.market - p.ownValue >= P.positional.valueMargin) sellHigh++;
      if (Math.abs(p.curRank! - p.preRank!) >= 30) overall30++;
    }
    const n = entries.length;
    // Measured Oct 13 2026: buy-low 11, sell-high 10 (21 of 165 = 12.7%); the rank part alone 79 (47.9%); ATMFL's overall rule 122 (73.9%).
    expect(buyLow + sellHigh).toBe(21);
    expect((buyLow + sellHigh) / n).toBeLessThanOrEqual(0.2);
    expect(move / n).toBeGreaterThan(0.4);
    expect(overall30 / n).toBeGreaterThan(0.6);
  });
  it("re-scores ATMFL's proposals with the prior: 0/3 accepted at P(accept) 0.79-1.00 (two-for-ones the prior does not penalize)", () => {
    const view: MarketView = { params: P, players: new Map(entries.map(([id, p]) => [id, { position: p.position, market: p.market, ownValue: p.ownValue, prePosRank: p.prePosRank, curPosRank: p.curPosRank }])) };
    const scored = fx.proposals.map((pr) => {
      const a = assessMarket(view, pr.giveIds, pr.getIds);
      return { date: pr.date, get: pr.get.join("+"), p: pAccept(P, a.theirMarketDelta, pr.theirLineupPerWeek), delta: a.theirMarketDelta, tags: a.tags, atmfl: pr.atmflPAccept };
    });
    expect(scored.map((s) => s.p.toFixed(2))).toEqual(["0.96", "1.00", "0.79"]);
    expect(scored.map((s) => s.delta.toFixed(1))).toEqual(["10.1", "63.7", "5.5"]);
    expect(scored[0]!.tags).toEqual(["sell-high"]);
    expect(scored[1]!.tags).toEqual(["buy-low", "sell-high"]);
    for (const pr of fx.proposals) expect(pr.outcome).not.toMatch(/accepted$/);
  });
});

/** The pre-market algorithm, kept here verbatim as the reference for B4 (plus the `shape` key every idea carries since the two-for-one build, Oct 14 2026). */
function proposeTradesBefore(mine: readonly TradePlayer[], others: ReadonlyMap<number, readonly TradePlayer[]>, opts: { protectedIds?: readonly string[]; limit?: number; minTheirPerWeek?: number; acceptPerWeek?: number }) {
  const ideas: ReturnType<typeof proposeTrades> = [];
  const minTheirs = opts.minTheirPerWeek ?? 0;
  const acceptAt = opts.acceptPerWeek ?? 1.5;
  const offerable = mine.filter((p) => !opts.protectedIds?.includes(p.id));
  const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
  for (const [team, theirs] of others) {
    const weeks = Math.max(0, ...mine.map((p) => p.weekly.length), ...theirs.map((p) => p.weekly.length));
    for (const g of offerable) {
      for (const t of theirs) {
        if (sum(t.weekly) / weeks < acceptAt) continue;
        if (g.positions[0] === t.positions[0] && Math.abs(sum(g.weekly) - sum(t.weekly)) < 1e-9) continue;
        const grade = gradeTrade(rs, mine, theirs, { give: [g.id], get: [t.id] }, opts);
        if (grade.mine.perWeek < acceptAt || grade.theirs.perWeek < minTheirs || grade.issues.length) continue;
        ideas.push({ team, shape: "1-for-1", offer: { give: [g.id], get: [t.id] }, giveNames: [g.name], getNames: [t.name], grade });
      }
    }
  }
  ideas.sort((a, b) => b.grade.mine.perWeek + b.grade.theirs.perWeek - (a.grade.mine.perWeek + a.grade.theirs.perWeek));
  return ideas.slice(0, opts.limit ?? 10);
}

describe("B4: without a market, proposeTrades is byte-identical to before", () => {
  const W = 4;
  const p = (id: string, pos: string, perWeek: number): TradePlayer => ({ id, name: id, positions: [pos], weekly: Array.from({ length: W }, () => perWeek) });
  const mine: TradePlayer[] = [
    p("qb1", "QB", 20), p("rb1", "RB", 15), p("rb2", "RB", 13), p("rb3", "RB", 12), p("rb4", "RB", 10), p("wr1", "WR", 12), p("wr2", "WR", 6), p("wr3", "WR", 5), p("te1", "TE", 8), p("te2", "TE", 4),
    p("k1", "K", 8), p("DEF:A", "DEF", 7), p("qb2", "QB", 14), p("wr4", "WR", 4), p("rb5", "RB", 3), p("te3", "TE", 2),
  ];
  const theirs: TradePlayer[] = [
    p("oqb", "QB", 18), p("orb1", "RB", 9), p("orb2", "RB", 5), p("owr1", "WR", 15), p("owr2", "WR", 14), p("owr3", "WR", 13), p("owr4", "WR", 11), p("ote", "TE", 7), p("ok", "K", 7), p("DEF:B", "DEF", 6),
    p("oqb2", "QB", 10), p("owr5", "WR", 9), p("orb3", "RB", 4), p("ote2", "TE", 3), p("owr6", "WR", 8), p("orb4", "RB", 2),
  ];
  const others = new Map([[3, theirs], [4, theirs.map((x) => ({ ...x, id: `t4-${x.id}`, name: `t4-${x.name}` }))]]);
  it("same JSON bytes, no acceptance or tags keys (one-for-one shape only: `shapes: [\"1-for-1\"]` or `maxPairsPerTeam: 0`)", () => {
    for (const opts of [{}, { protectedIds: ["rb1"], limit: 3 }, { minTheirPerWeek: 1, acceptPerWeek: 1 }]) {
      const now = proposeTrades(rs, mine, others, { ...opts, shapes: ["1-for-1"] });
      expect(now.length).toBeGreaterThan(0);
      expect(JSON.stringify(now)).toBe(JSON.stringify(proposeTradesBefore(mine, others, opts)));
      expect(JSON.stringify(proposeTrades(rs, mine, others, { ...opts, maxPairsPerTeam: 0 }))).toBe(JSON.stringify(now));
      for (const i of now) {
        expect("acceptance" in i).toBe(false);
        expect("tags" in i).toBe(false);
      }
    }
  });
  it("with a market: ordered by gain × P(accept), veto-risk ideas dropped, the parity band tagged (one-for-one shape)", () => {
    const players = new Map<string, MarketPlayerView>();
    for (const x of [...mine, ...others.get(3)!, ...others.get(4)!]) players.set(x.id, { position: x.positions[0]!, market: x.weekly[0]! * 10, ownValue: x.weekly[0]! * 10 });
    players.set("owr2", { position: "WR", market: 400, ownValue: 140 }); // they would lose > 35% giving owr2 for any of mine
    const market: MarketView = { params: P, players };
    const ideas = proposeTrades(rs, mine, others, { market, limit: 1000, shapes: ["1-for-1"] });
    const plain = proposeTrades(rs, mine, others, { limit: 1000, shapes: ["1-for-1"] });
    expect(ideas.every((i) => i.acceptance && i.tags)).toBe(true);
    expect(ideas.some((i) => i.offer.get.includes("owr2"))).toBe(false);
    expect(plain.some((i) => i.offer.get.includes("owr2"))).toBe(true);
    for (let k = 1; k < ideas.length; k++) expect(ideas[k - 1]!.acceptance!.ev).toBeGreaterThanOrEqual(ideas[k]!.acceptance!.ev);
    for (const i of ideas) {
      expect(i.acceptance!.ev).toBeCloseTo(i.grade.mine.perWeek * i.acceptance!.pAccept, 12);
      expect(i.acceptance!.pAccept).toBeCloseTo(pAccept(P, i.acceptance!.theirMarketDelta, i.grade.theirs.perWeek), 12);
      expect(i.tags).not.toContain("veto-risk");
    }
    expect(new Set(ideas.map((i) => `${i.team}:${i.offer.give}:${i.offer.get}`)).size).toBe(ideas.length);
    const kept = plain.filter((i) => !assessMarket(market, i.offer.give, i.offer.get).tags.includes("veto-risk"));
    expect(ideas.length).toBe(kept.length);
    expect(ideas.length).toBeLessThan(plain.length - 1);
    expect(ideas.some((i) => i.tags!.includes("parity-band"))).toBe(true);
  });
});
