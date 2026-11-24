/**
 * Playoff planning (phase 4): which of my players count as "valuable" (dropping one always needs
 * Kyle's own approval, a guardrail from the plan), and which free agents are worth stashing for the
 * playoff weeks. Both read the rest-of-season values with the playoff weeks weighted by my chance of
 * playing them (`playoffWeights`), so a player who only matters in week 17 counts for as much as the
 * odds of being there.
 */
import { tierOf } from "@fa/models";
import type { FantasyPosition } from "@fa/players";

export interface ValuedRosterPlayer {
  id: string;
  name: string;
  position: FantasyPosition;
  /** Weighted rest-of-season value (regular season + playoff weeks × my chance of playing them). */
  value: number;
  /** Value in the playoff weeks alone, weighted the same way. */
  playoffValue: number;
  starter: boolean;
  protected: boolean;
  /** His best consensus rank on the earlier weekly pages of the last month (not this week's), when ranked on any. */
  recentRank?: { ecr: number; scrapeDate: string };
}

export interface ValuablePlayer {
  id: string;
  name: string;
  position: FantasyPosition;
  reason: string;
}

export interface ValuableOptions {
  /** Points of weighted rest-of-season value over the best free agent at the position that make a player valuable (default 10). */
  margin?: number;
}

/**
 * A player is valuable when he is protected, starts in this week's best lineup, was ranked in the
 * startable tier on an earlier weekly consensus page within the last month (a bye or an injury this
 * week does not make a starter droppable), or is worth at least `margin` points more over the rest of the season
 * than the best free agent at his position (the replacement a drop would leave me with). Kickers and
 * defenses are streamed by design and are never valuable unless protected. Everything else on the
 * roster can be dropped by the ladder.
 */
export function valuablePlayers(mine: readonly ValuedRosterPlayer[], replacement: ReadonlyMap<FantasyPosition, { name: string; value: number }>, opts: ValuableOptions = {}): ValuablePlayer[] {
  const margin = opts.margin ?? 10;
  const out: ValuablePlayer[] = [];
  for (const p of mine) {
    if (p.protected) out.push({ id: p.id, name: p.name, position: p.position, reason: "protected (owner preference)" });
    else if (p.position === "K" || p.position === "DEF") continue;
    else if (p.starter) out.push({ id: p.id, name: p.name, position: p.position, reason: "starts in this week's best lineup" });
    else if (p.recentRank && tierOf(p.position, p.recentRank.ecr) === "start") out.push({ id: p.id, name: p.name, position: p.position, reason: `ranked ${p.position}${Math.round(p.recentRank.ecr)} on the ${p.recentRank.scrapeDate} weekly page: startable within the last month` });
    else {
      const rep = replacement.get(p.position);
      const over = p.value - (rep?.value ?? 0);
      if (over >= margin) out.push({ id: p.id, name: p.name, position: p.position, reason: `${over.toFixed(0)} pts over the best free agent at ${p.position}${rep ? ` (${rep.name})` : ""} for the rest of the season` });
    }
  }
  return out;
}

export interface StashIdea {
  add: { id: string; name: string; position: FantasyPosition; value: number; playoffValue: number };
  drop: { id: string; name: string; position: FantasyPosition; value: number; playoffValue: number };
  /** Weighted rest-of-season gain of the swap. */
  gain: number;
  /** The same in the playoff weeks alone. */
  playoffGain: number;
  summary: string;
}

export interface StashOptions {
  /** Weighted rest-of-season gain a stash must clear (default 8 points). */
  margin?: number;
  limit?: number;
  /** Positions never suggested (owner preference). */
  hiddenPositions?: readonly string[];
  /** Players whose game has started this week: Yahoo refuses to drop or add them, so they are neither drop nor add (audit BUG-068). */
  locked?: ReadonlySet<string>;
}

/**
 * Free agents worth more over the rest of the season, playoff weeks weighted, than my weakest
 * droppable bench players (not a starter, not protected, not valuable, not K/DEF: those stream).
 * Free agents are taken best first and each one is paired with the weakest bench player still
 * unused, so no two ideas drop the same player. A player whose game has started (`locked`) is neither
 * dropped nor added. Nothing here is sent: the ideas become pickup intents that follow the waiver ladder.
 */
export function playoffStashes(mine: readonly ValuedRosterPlayer[], freeAgents: readonly ValuedRosterPlayer[], valuableIds: ReadonlySet<string>, opts: StashOptions = {}): StashIdea[] {
  const margin = opts.margin ?? 8;
  const limit = opts.limit ?? 2;
  const hidden = new Set(opts.hiddenPositions ?? []);
  const locked = opts.locked ?? new Set<string>();
  const droppable = droppableBench(mine, valuableIds, opts);
  const ideas: StashIdea[] = [];
  const candidates = freeAgents.filter((fa) => !hidden.has(fa.position) && fa.position !== "K" && fa.position !== "DEF" && !locked.has(fa.id)).sort((a, b) => b.value - a.value);
  for (const fa of candidates) {
    if (ideas.length >= limit || !droppable.length) break;
    const weakest = droppable[0]!;
    const gain = fa.value - weakest.value;
    if (gain < margin) break; // sorted best first: nothing further clears the bar either
    droppable.shift();
    const playoffGain = fa.playoffValue - weakest.playoffValue;
    ideas.push({
      add: pick(fa), drop: pick(weakest), gain, playoffGain,
      summary: `Pick up ${fa.name} (${fa.position}) for ${weakest.name}: +${gain.toFixed(0)} rest of season (${playoffGain >= 0 ? "+" : ""}${playoffGain.toFixed(0)} in the playoff weeks)`,
    });
  }
  return ideas;
}

/**
 * My droppable bench players, weakest (lowest value) first: not a starter, not protected, not valuable, not at a hidden
 * position, not K/DEF (those stream), not locked. The stash rule's drops, and the drop for a pickup on a full roster.
 */
export function droppableBench(mine: readonly ValuedRosterPlayer[], valuableIds: ReadonlySet<string>, opts: Pick<StashOptions, "hiddenPositions" | "locked"> = {}): ValuedRosterPlayer[] {
  const hidden = new Set(opts.hiddenPositions ?? []);
  const locked = opts.locked ?? new Set<string>();
  return mine
    .filter((p) => !p.starter && !p.protected && !valuableIds.has(p.id) && !hidden.has(p.position) && p.position !== "K" && p.position !== "DEF" && !locked.has(p.id))
    .sort((a, b) => a.value - b.value);
}

function pick(p: ValuedRosterPlayer) {
  return { id: p.id, name: p.name, position: p.position, value: p.value, playoffValue: p.playoffValue };
}
