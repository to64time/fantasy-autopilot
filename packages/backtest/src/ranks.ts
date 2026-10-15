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
  // The pages W, W−1, …, W−5 that exist this season.
  const earlier = [...s.ecr.keys()].filter((w) => w < W0 && w >= W0 - 5).sort((a, b) => b - a).map((w) => rankPage(s.ecr.get(w)));
  const thisWeek = rankPage(s.ecr.get(W0));
  const rosRows = s.ros.get(W0 - rosLag);
  if (rule !== "median4" && !rosRows) return new Map();
  // A ROS row counts only at the player's position at W (this week's page, else his most recent earlier page): a lagged
  // page can list him at another position.
  let ros: RankPage | undefined;
  if (rosRows) {
    const all = rankPage(rosRows);
    const positionAt = (id: string) => thisWeek.get(id)?.position ?? earlier.map((p) => p.get(id)?.position).find((x) => x !== undefined);
    ros = new Map([...all].filter(([id, r]) => { const at = positionAt(id); return at === undefined || at === r.position; }));
  }
  return laterRanks(rule, { thisWeek, earlier, ...(ros ? { ros } : {}) });
}
