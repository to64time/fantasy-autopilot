/**
 * The market view for trade proposals: Yahoo's ranks (the latest `market` snapshot) within each
 * position, mapped onto our rest-of-season value-over-replacement curve. The replacement at a
 * position is the best free agent (the same replacement `valuable.ts` uses), weeks played =
 * week − 1, and each player's availability comes from the rest-of-season forecast.
 */
import type { MarketSnapshot } from "@fa/core";
import { MARKET_V1, type MarketParams, type MarketPlayerView, type MarketView, marketCurve, marketValue, positionalRanks, unrankedMarketValue, valueOverReplacement } from "@fa/decisions";
import type { FantasyPosition } from "@fa/players";
import { type PlanInput, type RestOfSeason, makeForecaster } from "./index";

const OFFENSE = new Set<string>(["QB", "RB", "WR", "TE"]);

/** Free agents this week's consensus page ranks (not rostered, not K/DEF): the candidates for the replacement level. */
export function freeAgentCandidates(input: PlanInput): Array<{ id: string; name: string; position: FantasyPosition; team?: string }> {
  const rostered = new Set<string>();
  for (const roster of input.rosters.values()) for (const p of roster) rostered.add(p.id);
  const out: Array<{ id: string; name: string; position: FantasyPosition; team?: string }> = [];
  for (const [id, r] of makeForecaster(input).ecrById) {
    if (rostered.has(id) || !OFFENSE.has(r.position)) continue;
    const rec = input.index.get(id);
    // This week's FantasyPros row carries today's team; the crosswalk's is from its last build (audit BUG-006).
    out.push({ id, name: rec?.name ?? r.name, position: r.position, team: r.team ?? rec?.team });
  }
  return out;
}

/** The best free agent's rest-of-season value per position (0 where the page lists none). */
export function replacementLevels(ros: RestOfSeason, freeAgents: ReadonlyArray<{ id: string; position: string }>): Map<string, number> {
  const out = new Map<string, number>();
  for (const fa of freeAgents) {
    const v = ros.players.get(fa.id)?.total ?? 0;
    if ((out.get(fa.position) ?? -1) < v) out.set(fa.position, v);
  }
  return out;
}

export interface MarketViewResult extends MarketView {
  /** Where the ranks came from, for the snapshot and the notes. */
  source: { source: string; fetchedAt: string; week: number; ranked: number; unranked: number };
  replacement: Map<string, number>;
  notes: string[];
}

/**
 * Build the view: every rostered offensive player's market value and our own value over
 * replacement. `ros` must already hold the free agents (pass them as `extra` to `restOfSeason`).
 */
export function marketView(input: PlanInput, snapshot: MarketSnapshot, ros: RestOfSeason, freeAgents: ReadonlyArray<{ id: string; position: string }>, params: MarketParams = input.marketParams ?? MARKET_V1): MarketViewResult {
  const replacement = replacementLevels(ros, freeAgents);
  const rostered: Array<{ id: string; position: string; value: number }> = [];
  for (const roster of input.rosters.values()) for (const p of roster) if (OFFENSE.has(p.position)) rostered.push({ id: p.id, position: p.position, value: ros.players.get(p.id)?.total ?? 0 });
  const curve = marketCurve(rostered, replacement);
  const ranks = positionalRanks(snapshot.rows.map((r) => ({ id: r.id, position: r.position, preRank: r.preRank, curRank: r.curRank })));
  const weeksPlayed = Math.max(0, (input.period.week ?? 1) - 1);
  const players = new Map<string, MarketPlayerView>();
  let ranked = 0;
  for (const p of rostered) {
    const ownValue = valueOverReplacement(p, replacement);
    const r = ranks.get(p.id);
    const availability = ros.players.get(p.id)?.availability ?? 1;
    if (r) {
      ranked++;
      players.set(p.id, { position: p.position, market: marketValue(params, r, curve, weeksPlayed, availability), ownValue, prePosRank: r.prePosRank, curPosRank: r.curPosRank });
    } else players.set(p.id, { position: p.position, market: unrankedMarketValue(params, ownValue), ownValue });
  }
  const unranked = rostered.length - ranked;
  const notes = [`Market (${params.version}): Yahoo's ranks from the ${snapshot.source} read of ${snapshot.fetchedAt.slice(0, 10)} (week ${snapshot.week}) on the rest-of-season curve, current rank weight ${(Math.min(params.wCurMax, weeksPlayed / params.wCurWeeksToMax)).toFixed(2)} after ${weeksPlayed} week(s); ${ranked} rostered players ranked, ${unranked} unranked (${Math.round(100 * params.unrankedFactor)}% of our value); proposals ordered by gain × P(accept) (a prior until refit), dropped when the other side loses over ${Math.round(100 * params.vetoBand)}% of market value.`];
  if (snapshot.week !== input.period.week) notes.push(`The market snapshot is from week ${snapshot.week}, the plan is for week ${input.period.week}.`);
  return { params, players, source: { source: snapshot.source, fetchedAt: snapshot.fetchedAt, week: snapshot.week, ranked, unranked }, replacement, notes };
}
