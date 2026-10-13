/**
 * Market value: how the league's managers price a player, from Yahoo's own ranks (preseason and
 * current = season-to-date points) mapped within each position onto our value-over-replacement
 * curve, blended toward the current rank as the season goes and discounted by our availability.
 * Pure arithmetic; the planner supplies the ranks, the curve (rest-of-season values with the best
 * free agent per position as the replacement, as `valuable.ts` defines it) and the availability.
 *
 * P(accept) is a pre-registered prior (docs/MODEL.md item B) that orders proposals by my gain ×
 * P(accept) and never removes one until it is refit from logged outcomes. The parameters are
 * versioned in fixtures/models/market-v1.json.
 */

export interface MarketParams {
  version: string;
  /** Weight on the current rank tops out here (0.7)... */
  wCurMax: number;
  /** ...reached after this many weeks played (6): wCur = min(wCurMax, weeksPlayed / wCurWeeksToMax). */
  wCurWeeksToMax: number;
  /** Market value × min(1, availability / floor): the market discounts the injured too. */
  availabilityFloor: number;
  /** A player Yahoo does not rank (not on the market list) is worth this share of our own value-over-replacement. */
  unrankedFactor: number;
  accept: {
    intercept: number;
    /** Logit per point of market value the other side gains. */
    perMarketPoint: number;
    /** Logit per point per week the other side's best lineup gains. */
    perLineupPointPerWeek: number;
  };
  /** Other side loses more than this share of market value: veto risk, the idea is dropped. */
  vetoBand: number;
  /** Between this and vetoBand: tagged "parity-band". */
  parityBand: number;
  positional: {
    /** Positional rank spots a player must have moved for buy-low / sell-high. */
    spots: Record<string, number>;
    /** Our value must differ from the market's by at least this many points as well. */
    valueMargin: number;
  };
}

/** One market row as the planner hands it to the pricing: ranks are Yahoo's overall ranks. */
export interface RankedPlayer {
  id: string;
  position: string;
  preRank: number;
  curRank: number;
}

export interface PositionalRank {
  id: string;
  position: string;
  /** 1 = best preseason rank at the position among the ranked players. */
  prePosRank: number;
  curPosRank: number;
}

/** Yahoo's overall ranks -> ranks within each position (ties keep the input order). */
export function positionalRanks(rows: readonly RankedPlayer[]): Map<string, PositionalRank> {
  const byPos = new Map<string, RankedPlayer[]>();
  for (const r of rows) byPos.set(r.position, [...(byPos.get(r.position) ?? []), r]);
  const out = new Map<string, PositionalRank>();
  for (const [position, ps] of byPos) {
    const pre = [...ps].sort((a, b) => a.preRank - b.preRank);
    const cur = [...ps].sort((a, b) => a.curRank - b.curRank);
    const preRank = new Map(pre.map((p, i) => [p.id, i + 1]));
    const curRank = new Map(cur.map((p, i) => [p.id, i + 1]));
    for (const p of ps) out.set(p.id, { id: p.id, position, prePosRank: preRank.get(p.id)!, curPosRank: curRank.get(p.id)! });
  }
  return out;
}

/** Per position: value over replacement, best first (index 0 = positional rank 1). */
export type MarketCurve = ReadonlyMap<string, readonly number[]>;

/**
 * The curve: every valued player's value over the replacement at his position (the best free
 * agent), sorted best first within the position. Negative values clamp to 0.
 */
export function marketCurve(players: ReadonlyArray<{ position: string; value: number }>, replacement: ReadonlyMap<string, number>): MarketCurve {
  const byPos = new Map<string, number[]>();
  for (const p of players) byPos.set(p.position, [...(byPos.get(p.position) ?? []), valueOverReplacement(p, replacement)]);
  for (const list of byPos.values()) list.sort((a, b) => b - a);
  return byPos;
}

export function valueOverReplacement(p: { position: string; value: number }, replacement: ReadonlyMap<string, number>): number {
  return Math.max(0, p.value - (replacement.get(p.position) ?? 0));
}

/** The curve's value at a positional rank (clamped to the curve; beyond its end = 0). */
export function curveAt(curve: MarketCurve, position: string, rank: number): number {
  const list = curve.get(position);
  if (!list?.length) return 0;
  const i = Math.max(1, Math.round(rank)) - 1;
  return i < list.length ? list[i]! : 0;
}

export function currentRankWeight(params: MarketParams, weeksPlayed: number): number {
  if (!(params.wCurWeeksToMax > 0)) return params.wCurMax;
  return Math.max(0, Math.min(params.wCurMax, Math.max(0, weeksPlayed) / params.wCurWeeksToMax));
}

/**
 * Market value of a ranked player: the curve at his positional preseason rank and at his current
 * one, blended by weeks played, times the availability discount (availability = our expected
 * rest-of-season points over the healthy expectation, 0..1).
 */
export function marketValue(params: MarketParams, row: Pick<PositionalRank, "position" | "prePosRank" | "curPosRank">, curve: MarketCurve, weeksPlayed: number, availability = 1): number {
  const w = currentRankWeight(params, weeksPlayed);
  const base = (1 - w) * curveAt(curve, row.position, row.prePosRank) + w * curveAt(curve, row.position, row.curPosRank);
  return base * availabilityDiscount(params, availability);
}

export function availabilityDiscount(params: MarketParams, availability: number): number {
  const a = Number.isFinite(availability) ? Math.max(0, Math.min(1, availability)) : 1;
  return params.availabilityFloor > 0 ? Math.min(1, a / params.availabilityFloor) : 1;
}

/** Market value of a player Yahoo does not rank: a share of our own value over replacement. */
export function unrankedMarketValue(params: MarketParams, ownValueOverReplacement: number): number {
  return params.unrankedFactor * Math.max(0, ownValueOverReplacement);
}

/**
 * P(the other side accepts): logistic in the market value they gain and the per-week change to
 * their own best lineup. A prior until it is refit (docs/MODEL.md B5-B7).
 */
export function pAccept(params: MarketParams, theirMarketDelta: number, theirLineupDeltaPerWeek: number): number {
  const z = params.accept.intercept + params.accept.perMarketPoint * theirMarketDelta + params.accept.perLineupPointPerWeek * theirLineupDeltaPerWeek;
  return 1 / (1 + Math.exp(-z));
}

/** What the planner knows about one player for pricing a trade. */
export interface MarketPlayerView {
  position: string;
  /** Market value (points over replacement scale). */
  market: number;
  /** Our own weighted rest-of-season value over the replacement at his position. */
  ownValue: number;
  /** Positional ranks when Yahoo ranks him. */
  prePosRank?: number;
  curPosRank?: number;
}

export interface MarketView {
  params: MarketParams;
  players: ReadonlyMap<string, MarketPlayerView>;
}

export type MarketTag = "buy-low" | "sell-high" | "parity-band" | "veto-risk";

export interface MarketAssessment {
  marketGive: number;
  marketGet: number;
  /** Market value the other side gains (what I give minus what I get). */
  theirMarketDelta: number;
  /** Share of market value the other side loses, 0 when they gain. */
  theirLossShare: number;
  tags: MarketTag[];
}

/** Players missing from the view are worth 0 on the market (unranked and unvalued). */
export function assessMarket(view: MarketView, give: readonly string[], get: readonly string[]): MarketAssessment {
  const p = view.params;
  const at = (id: string) => view.players.get(id);
  const marketGive = give.reduce((a, id) => a + (at(id)?.market ?? 0), 0);
  const marketGet = get.reduce((a, id) => a + (at(id)?.market ?? 0), 0);
  const theirMarketDelta = marketGive - marketGet;
  const theirLossShare = theirMarketDelta < 0 ? -theirMarketDelta / Math.max(marketGive, marketGet, 1) : 0;
  const tags: MarketTag[] = [];
  const spots = (pos: string) => p.positional.spots[pos] ?? Number.POSITIVE_INFINITY;
  // buy-low: a player I get has fallen at his position and we value him well above the market.
  if (get.some((id) => {
    const v = at(id);
    return !!v && v.prePosRank !== undefined && v.curPosRank !== undefined && v.curPosRank - v.prePosRank >= spots(v.position) && v.ownValue - v.market >= p.positional.valueMargin;
  })) tags.push("buy-low");
  // sell-high: a player I give has risen at his position and the market prices him well above us.
  if (give.some((id) => {
    const v = at(id);
    return !!v && v.prePosRank !== undefined && v.curPosRank !== undefined && v.prePosRank - v.curPosRank >= spots(v.position) && v.market - v.ownValue >= p.positional.valueMargin;
  })) tags.push("sell-high");
  if (theirLossShare > p.vetoBand) tags.push("veto-risk");
  else if (theirLossShare >= p.parityBand) tags.push("parity-band");
  return { marketGive, marketGet, theirMarketDelta, theirLossShare, tags };
}

/** True when the positional move rule (the rank part of buy-low / sell-high) fires on a player, either direction. */
export function positionalMove(params: MarketParams, row: Pick<PositionalRank, "position" | "prePosRank" | "curPosRank">): boolean {
  const spots = params.positional.spots[row.position];
  return spots !== undefined && Math.abs(row.curPosRank - row.prePosRank) >= spots;
}

/** fixtures/models/market-v1.json, as pre-registered (a test keeps the two identical). */
export const MARKET_V1: MarketParams = {
  version: "market-v1",
  wCurMax: 0.7,
  wCurWeeksToMax: 6,
  availabilityFloor: 0.8,
  unrankedFactor: 0.8,
  accept: { intercept: 0.25, perMarketPoint: 0.125, perLineupPointPerWeek: 0.5 },
  vetoBand: 0.35,
  parityBand: 0.15,
  positional: { spots: { QB: 4, RB: 8, WR: 8, TE: 4 }, valueMargin: 8 },
};
