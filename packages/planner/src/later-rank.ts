/**
 * Candidate ranks for the weeks after this one (docs/MODEL.md → "The later-week rank — deep dive (round 2 item 10)").
 * The live rule feeds every later week this week's weekly positional rank (else the most recent earlier one); these
 * rules build `PlanInput.laterRank` instead, for the mean only. Pure: the backtest harness and the live planner call the
 * same function on id-keyed pages.
 */
import type { FantasyPosition } from "@fa/players";

export type LaterRankRule = "median4" | "ros" | "ros-order";

export const LATER_RANK_RULES: readonly LaterRankRule[] = ["median4", "ros", "ros-order"];

/** One page: player id -> position and positional rank (FantasyPros ecr, fractional). */
export type RankPage = ReadonlyMap<string, { position: FantasyPosition; ecr: number }>;

export interface LaterRankPages {
  /** This week's weekly page. */
  thisWeek: RankPage;
  /** This season's earlier weekly pages, newest first. */
  earlier: readonly RankPage[];
  /** This week's rest-of-season positional pages (one map over every position); required by "ros" and "ros-order". */
  ros?: RankPage;
}

/** M4's window: the last pages up to and including this week where the player is ranked, at most this many ranks... */
export const MEDIAN_RANKS = 4;
/** ...looking back at most this many pages of the season (this week's included). */
export const MEDIAN_PAGES = 6;

const median = (xs: readonly number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/**
 * The later-week rank per player under a rule; a player the rule cannot rank is absent (he keeps the live rule).
 * - median4: the median of his ranks at his own position (the most recent page's) on the last pages (this week's
 *   included) where he is ranked, at most 4 ranks, looking back at most 6 pages.
 * - ros: his rest-of-season positional rank this week.
 * - ros-order: his rest-of-season order on the weekly scale: 1 + the number of other players of his position who are on
 *   both this week's ROS page and this week's weekly page with a better ROS rank.
 */
export function laterRanks(rule: LaterRankRule, pages: LaterRankPages): Map<string, number> {
  const out = new Map<string, number>();
  if (rule === "median4") {
    const window = [pages.thisWeek, ...pages.earlier].slice(0, MEDIAN_PAGES);
    const ids = new Set<string>();
    for (const page of window) for (const id of page.keys()) ids.add(id);
    for (const id of ids) {
      // His position is the one on the most recent page that lists him; a rank from another position's page is skipped.
      const ranks: number[] = [];
      let position: FantasyPosition | undefined;
      for (const page of window) {
        const r = page.get(id);
        if (!r) continue;
        position ??= r.position;
        if (r.position !== position) continue;
        ranks.push(r.ecr);
        if (ranks.length === MEDIAN_RANKS) break;
      }
      if (ranks.length) out.set(id, median(ranks));
    }
    return out;
  }
  const ros = pages.ros;
  if (!ros) throw new Error(`laterRanks("${rule}") needs this week's rest-of-season page`);
  if (rule === "ros") {
    for (const [id, r] of ros) out.set(id, r.ecr);
    return out;
  }
  // ros-order: per position, the ROS ranks of the players on both pages, sorted, so a player's place among them is a count.
  const both = new Map<FantasyPosition, number[]>();
  for (const [id, r] of ros) {
    const w = pages.thisWeek.get(id);
    if (!w || w.position !== r.position) continue;
    if (!both.has(r.position)) both.set(r.position, []);
    both.get(r.position)!.push(r.ecr);
  }
  for (const list of both.values()) list.sort((a, b) => a - b);
  for (const [id, r] of ros) {
    // Players on both pages with a strictly better ROS rank (binary search for the first rank not below his own); the
    // player himself is never counted, his rank not being below itself.
    const list = both.get(r.position) ?? [];
    let lo = 0, hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid]! < r.ecr) lo = mid + 1;
      else hi = mid;
    }
    out.set(id, 1 + lo);
  }
  return out;
}
