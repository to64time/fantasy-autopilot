/**
 * The later-week rank maps from the study's data (docs/MODEL.md → "The later-week rank — deep dive (round 2 item 10)"):
 * the season's id-keyed pages handed to the planner's `laterRanks`, shared by the per-player harness and the roster study.
 */
import { type LaterRankRule, type RankPage, laterRanks } from "@fa/planner";
import type { FantasyPosition } from "@fa/players";
import type { SeasonData } from "./load";

/** A page of the study's data (id-keyed) as the rank rules read it. */
function rankPage(rows: Map<string, { position: FantasyPosition; ecr: number }> | undefined): RankPage {
  const out = new Map<string, { position: FantasyPosition; ecr: number }>();
  for (const [id, r] of rows ?? []) out.set(id, { position: r.position, ecr: r.ecr });
  return out;
}

/** The later-week rank map an arm's rule gives at origin W0 (empty when the ROS page is missing that week). */
export function laterRankAt(s: SeasonData, W0: number, rule: LaterRankRule): Map<string, number> {
  const earlier = [...s.ecr.keys()].filter((w) => w < W0).sort((a, b) => b - a).map((w) => rankPage(s.ecr.get(w)));
  const ros = s.ros.get(W0);
  if (rule !== "median4" && !ros) return new Map();
  return laterRanks(rule, { thisWeek: rankPage(s.ecr.get(W0)), earlier, ...(ros ? { ros: rankPage(ros) } : {}) });
}
