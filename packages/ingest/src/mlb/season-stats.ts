/**
 * MLB's season stats for every player, regular season (statsapi `/stats?stats=season`): the year to date the in-season
 * blend reads (mlb/src/fa_mlb/ros.py, studies/PREREG-model-v5.md stage 5; docs/BASEBALL-LINEUPS.md → In season).
 * The keys are the canonical b_* / p_* of `lines.ts` and the Python model's `lines.BAT_MAP` / `PIT_MAP`, plus
 * p_hld, p_bs, p_pko and p_irs (inherited runners stranded), which the AAA league scores. A traded player's row is
 * MLB's combined one.
 */

export type MlbStatGroup = "hitting" | "pitching";

export const mlbSeasonStatsUrl = (season: number, group: MlbStatGroup): string =>
  `https://statsapi.mlb.com/api/v1/stats?stats=season&group=${group}&sportId=1&season=${season}&gameType=R&playerPool=ALL&limit=10000`;

const BAT: Readonly<Record<string, string>> = {
  b_g: "gamesPlayed", b_pa: "plateAppearances", b_ab: "atBats", b_h: "hits", b_2b: "doubles", b_3b: "triples", b_hr: "homeRuns", b_r: "runs", b_rbi: "rbi",
  b_sb: "stolenBases", b_cs: "caughtStealing", b_bb: "baseOnBalls", b_ibb: "intentionalWalks", b_so: "strikeOuts", b_hbp: "hitByPitch", b_sh: "sacBunts",
  b_sf: "sacFlies", b_gidp: "groundIntoDoublePlay",
};
const PIT: Readonly<Record<string, string>> = {
  p_g: "gamesPitched", p_gs: "gamesStarted", p_gf: "gamesFinished", p_w: "wins", p_l: "losses", p_sv: "saves", p_hld: "holds", p_bs: "blownSaves",
  p_cg: "completeGames", p_sho: "shutouts", p_outs: "outs", p_bf: "battersFaced", p_h: "hits", p_r: "runs", p_er: "earnedRuns", p_hr: "homeRuns",
  p_bb: "baseOnBalls", p_ibb: "intentionalWalks", p_so: "strikeOuts", p_hbp: "hitBatsmen", p_wp: "wildPitches", p_bk: "balks", p_pko: "pickoffs",
  p_ir: "inheritedRunners",
};

const n = (v: unknown): number => {
  const x = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(x) ? x : 0;
};

/** One Stats API stat object → a b_* line (singles derived, as the Python model does). */
export function mlbBatLine(st: Readonly<Record<string, unknown>>): Record<string, number> {
  const b: Record<string, number> = {};
  for (const [k, v] of Object.entries(BAT)) b[k] = n(st[v]);
  b.b_1b = b.b_h! - b.b_2b! - b.b_3b! - b.b_hr!;
  return b;
}

/** One Stats API stat object → a p_* line (inherited runners stranded and innings derived, as the Python model does). */
export function mlbPitLine(st: Readonly<Record<string, unknown>>): Record<string, number> {
  const p: Record<string, number> = {};
  for (const [k, v] of Object.entries(PIT)) p[k] = n(st[v]);
  p.p_irs = Math.max(0, p.p_ir! - n(st.inheritedRunnersScored));
  p.p_ip = p.p_outs! / 3;
  return p;
}

/** The season stats answer → lines by MLBAM id. Throws on an answer that is not MLB's stats shape. */
export function parseMlbSeasonStats(json: unknown, group: MlbStatGroup): Map<number, Record<string, number>> {
  const stats = (json as { stats?: Array<{ splits?: unknown }> } | undefined)?.stats;
  if (!Array.isArray(stats)) throw new Error(`MLB's ${group} season stats: no stats in the answer`);
  const splits = stats[0]?.splits ?? [];
  if (!Array.isArray(splits)) throw new Error(`MLB's ${group} season stats: no splits`);
  const out = new Map<number, Record<string, number>>();
  for (const s of splits as Array<{ player?: { id?: unknown }; stat?: Record<string, unknown> }>) {
    const id = n(s.player?.id);
    if (!id || !s.stat) continue;
    out.set(id, group === "hitting" ? mlbBatLine(s.stat) : mlbPitLine(s.stat));
  }
  return out;
}
