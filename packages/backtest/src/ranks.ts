/**
 * The later-week rank maps from the study's data (docs/MODEL.md → "The later-week rank — deep dive (round 2 item 10)"):
 * the season's id-keyed pages handed to the planner's `laterRanks`, shared by the per-player harness and the roster study.
 * Skill positions only: K and DEF keep the live rule in every arm.
 */
import { type LaterRankRule, type RankPage, laterRanks } from "@fa/planner";
import type { FantasyPosition } from "@fa/players";
import type { SeasonData } from "./load";

const SKILL = new Set<FantasyPosition>(["QB", "RB", "WR", "TE"]);

/** An arm's rule, and for the lagged arms how many weeks back the ROS page is mapped (1 = the page that ranked W−1). */
export interface RankArm { rule: LaterRankRule; rosLag?: number }

/** A page of the study's data (id-keyed, skill positions) as the rank rules read it. */
function rankPage(rows: Map<string, { position: FantasyPosition; ecr: number }> | undefined): RankPage {
  const out = new Map<string, { position: FantasyPosition; ecr: number }>();
  for (const [id, r] of rows ?? []) if (SKILL.has(r.position)) out.set(id, { position: r.position, ecr: r.ecr });
  return out;
}

/** The later-week rank map an arm gives at origin W0 (empty when the ROS page it reads is missing). */
export function laterRankAt(s: SeasonData, W0: number, arm: RankArm | LaterRankRule): Map<string, number> {
  const { rule, rosLag = 0 } = typeof arm === "string" ? { rule: arm } : arm;
  const earlier = [...s.ecr.keys()].filter((w) => w < W0).sort((a, b) => b - a).map((w) => rankPage(s.ecr.get(w)));
  const ros = s.ros.get(W0 - rosLag);
  if (rule !== "median4" && !ros) return new Map();
  return laterRanks(rule, { thisWeek: rankPage(s.ecr.get(W0)), earlier, ...(ros ? { ros: rankPage(ros) } : {}) });
}
