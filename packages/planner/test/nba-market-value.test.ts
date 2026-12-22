/**
 * The market value M (docs/NBA-MARKET-VALUES.md → MV): the form's arithmetic, picks never cut off, the contract and the
 * kept share counted once.
 */
import { describe, expect, it } from "vitest";
import { NBA_MARKET_FORM, type NbaMarketFit, marketLogRatio, marketPickValue, marketPlayValue, marketPlayerValue, marketSalaryCost, marketSeasons, marketSideValue } from "../src/nba/market-value";

const fit: NbaMarketFit = { version: "t", k: 0.01, replacement: 10, alpha: 2, second: 0.2, now: 1, salary: 0.1, form: { ...NBA_MARKET_FORM } };
const full = 82 * 0.75;

describe("marketSeasons", () => {
  it("reads this season's games from the rest of season, the dynasty seasons as points a game, and carries the last trend five more seasons", () => {
    const s = marketSeasons({ perGame: 20, ros: 600, later: [20 * full, 18 * full, 16 * full, 12 * full] });
    expect(s).toHaveLength(10);
    expect(s[0]).toEqual({ perGame: 20, games: 30 });
    expect(s.slice(1, 5).map((x) => x.perGame)).toEqual([20, 18, 16, 12].map((p) => expect.closeTo(p, 9)));
    // q = 12 / 16 = 0.75
    expect(s[5]!.perGame).toBeCloseTo(12 * 0.75, 9);
    expect(s[9]!.perGame).toBeCloseTo(12 * 0.75 ** 5, 9);
    expect(s.slice(1).every((x) => x.games === full)).toBe(true);
  });

  it("never grows the tail (q at most 1) and has no games this season without a projection", () => {
    const s = marketSeasons({ perGame: 0, ros: 0, later: [10 * full, 10 * full, 12 * full, 15 * full] });
    expect(s[0]!.games).toBe(0);
    expect(s[9]!.perGame).toBeCloseTo(15, 9);
  });
});

describe("marketPlayValue", () => {
  it("is k × (c·u₀ + Σ 0.9^s u_s) with u = games × max(0, p − R)^α ÷ 82", () => {
    const p = { perGame: 20, ros: 41 * 20, later: Array(4).fill(20 * full) };
    const u0 = (41 * 100) / 82;
    const u = (full * 100) / 82;
    let later = 0;
    for (let s = 1; s <= 9; s++) later += 0.9 ** s * u;
    expect(marketPlayValue(p, fit)).toBeCloseTo(0.01 * (u0 + later), 9);
    expect(marketPlayValue(p, { ...fit, now: 2 })).toBeCloseTo(0.01 * (2 * u0 + later), 9);
  });

  it("gives a star more than two role players with his points between them (α > 1)", () => {
    const star = { perGame: 30, ros: 30 * 41, later: Array(4).fill(30 * full) };
    const role = { perGame: 20, ros: 20 * 41, later: Array(4).fill(20 * full) };
    expect(marketPlayValue(star, fit)).toBeGreaterThan(2 * marketPlayValue(role, fit));
  });

  it("is nothing below replacement", () => {
    expect(marketPlayValue({ perGame: 9, ros: 9 * 41, later: Array(4).fill(9 * full) }, fit)).toBe(0);
  });
});

describe("the contract", () => {
  const p = { perGame: 20, ros: 820, later: Array(4).fill(20 * full), gamesRemaining: 41, salary: [20e6, 20e6, 0, 0, 0] };

  it("costs λ per $10M-season, this season by games left, ×0.9 a season", () => {
    expect(marketSalaryCost(p, fit)).toBeCloseTo(0.1 * (0.5 * 2 + 0.9 * 2), 9);
    expect(marketPlayerValue(p, fit)).toBeCloseTo(marketPlayValue(p, fit) - marketSalaryCost(p, fit), 9);
    expect(marketSalaryCost(p, { ...fit, salary: 0 })).toBe(0);
  });

  it("counts the share the sender keeps once: the receiver pays the rest, nothing added on the sender's side", () => {
    const kept = { ...p, keepShare: 0.5 };
    expect(marketSalaryCost(kept, fit)).toBeCloseTo(0.1 * (0.5 * 0.5 * 2 + 0.9 * 2), 9);
    expect(marketSideValue([{ kind: "player", ...kept }], fit)).toBeCloseTo(marketPlayValue(p, fit) - marketSalaryCost(kept, fit), 9);
  });
});

describe("picks", () => {
  it("are a 1st or P2, ×0.9 a year after the current draft, never cut off at a window", () => {
    expect(marketPickValue({ year: 2027, round: 1 }, fit)).toBe(1);
    expect(marketPickValue({ year: 2033, round: 1 }, fit)).toBeCloseTo(0.9 ** 6, 12);
    expect(marketPickValue({ year: 2029, round: 2 }, fit)).toBeCloseTo(0.2 * 0.81, 12);
    expect(marketPickValue({ year: 2026, round: 1 }, fit)).toBe(1);
  });
});

describe("marketLogRatio", () => {
  it("floors each side at 0 and adds a tenth of a 1st", () => {
    expect(marketLogRatio(1, 1)).toBe(0);
    expect(marketLogRatio(-3, 0)).toBe(0);
    expect(marketLogRatio(0.9, 0)).toBeCloseTo(Math.log(10), 12);
  });
});
