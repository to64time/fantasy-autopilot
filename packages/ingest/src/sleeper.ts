/**
 * Sleeper's undocumented stats/projections endpoints -> canonical stat lines keyed by Sleeper id.
 * Shape (verified in the ATMFL repo, Sep 2026): [{ player_id, team, opponent, stats: {...} }].
 * NOTE: unreachable from the build sandbox; verify the mapping against a live pull from Trigger.dev.
 */
import type { StatLine } from "@fa/core";

export interface SleeperRow {
  sleeperId: string;
  team?: string;
  opponent?: string;
  stats: StatLine;
  /** Sleeper's own points under default scoring (not used for decisions). */
  sleeperPoints?: number;
  gamesPlayed?: number;
}

/** Sleeper stat key -> canonical stat key. Unlisted keys are dropped. */
export const SLEEPER_TO_CANONICAL: Readonly<Record<string, string>> = {
  pass_att: "pass_att", pass_cmp: "pass_cmp", pass_yd: "pass_yd", pass_td: "pass_td", pass_int: "pass_int", pass_2pt: "pass_2pt",
  rush_att: "rush_att", rush_yd: "rush_yd", rush_td: "rush_td", rush_2pt: "rush_2pt",
  rec_tgt: "targets", rec: "rec", rec_yd: "rec_yd", rec_td: "rec_td", rec_2pt: "rec_2pt",
  fum_lost: "fum_lost", fum_rec_td: "fum_rec_td",
  fgm_0_19: "fg_made_0_19", fgm_20_29: "fg_made_20_29", fgm_30_39: "fg_made_30_39", fgm_40_49: "fg_made_40_49",
  fgm_50_59: "fg_made_50_59", fgm_60p: "fg_made_60p",
  fgmiss_0_19: "fg_missed_0_19", fgmiss_20_29: "fg_missed_20_29", fgmiss_30_39: "fg_missed_30_39", fgmiss_40_49: "fg_missed_40_49",
  fgmiss_50_59: "fg_missed_50_59", fgmiss_60p: "fg_missed_60p",
  xpm: "pat_made", xpmiss: "pat_missed",
  sack: "def_sack", int: "def_int", fum_rec: "def_fum_rec", def_td: "def_td", safe: "def_safety", blk_kick: "def_block_kick",
  def_st_td: "def_st_td", def_2pt: "def_2pt_ret", pts_allow: "def_pts_allowed",
};

export function sleeperStatsToCanonical(stats: Record<string, number | null | undefined>): StatLine {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(stats)) {
    if (v === null || v === undefined || !Number.isFinite(v)) continue;
    const c = SLEEPER_TO_CANONICAL[k];
    if (c) out[c] = (out[c] ?? 0) + v;
  }
  // Return TDs: Sleeper splits kick and punt returns.
  const ret = (stats.kr_td ?? 0) + (stats.pr_td ?? 0);
  if (ret) out.ret_td = ret;
  // Sleeper tags a 60-yarder as both fgm_50p and fgm_60p; when only the aggregate exists, use it as 50-59.
  if (out.fg_made_50_59 === undefined && out.fg_made_60p === undefined && typeof stats.fgm_50p === "number" && stats.fgm_50p) {
    out.fg_made_50_59 = stats.fgm_50p;
  }
  return out;
}

/** Not wired (audit H-16): no job calls this; kept, with its test, for the day a Sleeper projection source is added back (Sleeper leagues are out of scope). */
export function parseSleeper(json: unknown): SleeperRow[] {
  if (!Array.isArray(json)) throw new Error("Sleeper payload is not an array");
  const out: SleeperRow[] = [];
  for (const r of json as Array<Record<string, unknown>>) {
    const id = r.player_id;
    const stats = (r.stats ?? {}) as Record<string, number | null | undefined>;
    if (typeof id !== "string" || !id) continue;
    out.push({
      sleeperId: id,
      team: typeof r.team === "string" ? r.team : undefined,
      opponent: typeof r.opponent === "string" ? r.opponent : undefined,
      stats: sleeperStatsToCanonical(stats),
      sleeperPoints: typeof stats.pts_half_ppr === "number" ? stats.pts_half_ppr : undefined,
      gamesPlayed: typeof stats.gp === "number" ? stats.gp : undefined,
    });
  }
  return out;
}
