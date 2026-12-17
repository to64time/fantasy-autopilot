/**
 * nflverse box scores -> canonical stat lines.
 * Source files: https://github.com/nflverse/nflverse-data/releases (CC-BY-4.0).
 * Rows are the raw CSV records (all values are strings), so this works on any CSV parser's output.
 */
import { type StatLine, strictNumber } from "@fa/core";

export type CsvRow = Readonly<Record<string, string | undefined>>;

export const NFLVERSE_RELEASE_BASE = "https://github.com/nflverse/nflverse-data/releases/download";
export const nflverseUrls = (season: number) => ({
  playerWeek: `${NFLVERSE_RELEASE_BASE}/stats_player/stats_player_week_${season}.csv`,
  teamWeek: `${NFLVERSE_RELEASE_BASE}/stats_team/stats_team_week_${season}.csv`,
  schedule: `${NFLVERSE_RELEASE_BASE}/schedules/games.csv`,
});

/** Defensive position groups in nflverse player rows. */
export const DEFENSIVE_GROUPS: ReadonlySet<string> = new Set(["DL", "LB", "DB"]);

/**
 * A box-score cell as a number, by the same strict reading as @fa/ingest (audit H-13): a missing, blank or "NA" cell
 * is 0 (nflverse leaves a stat a player did not record empty), and text that is not a plain decimal throws, since a
 * silently wrong stat is the worst kind in exact scoring ("0x10" read as 16 before).
 */
export function num(row: CsvRow, col: string): number {
  const n = strictNumber(row[col]);
  if (n === "missing") return 0;
  if (n === "invalid") throw new Error(`Column ${col} is not a number: "${row[col]}"`);
  return n;
}

function compact(stats: Record<string, number>): StatLine {
  return Object.fromEntries(Object.entries(stats).filter(([, v]) => v !== 0));
}

/** One offensive player or kicker for one week. */
export function playerWeekStats(row: CsvRow): StatLine {
  return compact({
    pass_att: num(row, "attempts"),
    pass_cmp: num(row, "completions"),
    pass_yd: num(row, "passing_yards"),
    pass_td: num(row, "passing_tds"),
    pass_int: num(row, "passing_interceptions"),
    pass_2pt: num(row, "passing_2pt_conversions"),
    rush_att: num(row, "carries"),
    rush_yd: num(row, "rushing_yards"),
    rush_td: num(row, "rushing_tds"),
    rush_2pt: num(row, "rushing_2pt_conversions"),
    targets: num(row, "targets"),
    rec: num(row, "receptions"),
    rec_yd: num(row, "receiving_yards"),
    rec_td: num(row, "receiving_tds"),
    rec_2pt: num(row, "receiving_2pt_conversions"),
    ret_td: num(row, "special_teams_tds"),
    fum_rec_td: num(row, "fumble_recovery_tds"),
    fum_lost: num(row, "sack_fumbles_lost") + num(row, "rushing_fumbles_lost") + num(row, "receiving_fumbles_lost"),
    fg_made_0_19: num(row, "fg_made_0_19"),
    fg_made_20_29: num(row, "fg_made_20_29"),
    fg_made_30_39: num(row, "fg_made_30_39"),
    fg_made_40_49: num(row, "fg_made_40_49"),
    fg_made_50_59: num(row, "fg_made_50_59"),
    fg_made_60p: num(row, "fg_made_60_"),
    fg_missed_0_19: num(row, "fg_missed_0_19"),
    fg_missed_20_29: num(row, "fg_missed_20_29"),
    fg_missed_30_39: num(row, "fg_missed_30_39"),
    fg_missed_40_49: num(row, "fg_missed_40_49"),
    fg_missed_50_59: num(row, "fg_missed_50_59"),
    fg_missed_60p: num(row, "fg_missed_60_"),
    pat_made: num(row, "pat_made"),
    pat_missed: num(row, "pat_missed"),
  });
}

/**
 * Fumble-return touchdowns scored by a team's defensive players in one week.
 * nflverse records these as `fumble_recovery_tds` on the defender's row, not in the team's `def_tds`.
 */
export function defensiveFumbleReturnTds(playerRows: Iterable<CsvRow>, team: string, week: number): number {
  let n = 0;
  for (const r of playerRows) {
    if (r.team === team && num(r, "week") === week && DEFENSIVE_GROUPS.has(r.position_group ?? "")) {
      n += num(r, "fumble_recovery_tds");
    }
  }
  return n;
}

/** A team defense/special teams unit for one game. `opponentScore` is the opponent's final score. */
export function teamDefenseStats(input: {
  teamRow: CsvRow;
  opponentScore: number;
  defensiveFumbleReturnTds: number;
}): StatLine {
  const t = input.teamRow;
  return {
    ...compact({
      def_sack: num(t, "def_sacks"),
      def_int: num(t, "def_interceptions"),
      def_fum_rec: num(t, "fumble_recovery_opp"),
      def_td: num(t, "def_tds") + input.defensiveFumbleReturnTds,
      def_safety: num(t, "def_safeties"),
      def_block_kick: num(t, "def_punt_blocks") + num(t, "def_fg_blocks") + num(t, "def_pat_blocks"),
      def_st_td: num(t, "special_teams_tds"),
      def_2pt_ret: num(t, "def_2pt_made"),
    }),
    // Always present (even when 0) so the points-allowed bracket applies.
    def_pts_allowed: input.opponentScore,
  };
}

/** Opponent's final score for a team in a week, from the nflverse schedule. Undefined on a bye or unfinished game. */
export function opponentScore(games: Iterable<CsvRow>, team: string, season: number, week: number): number | undefined {
  // nflverse writes "NA" for a game not played yet: no final score, never 0 points allowed.
  const final = (v: string | undefined) => v !== undefined && v !== "" && v !== "NA";
  for (const g of games) {
    if (num(g, "season") !== season || num(g, "week") !== week || g.game_type !== "REG") continue;
    if (g.home_team === team && final(g.away_score)) return num(g, "away_score");
    if (g.away_team === team && final(g.home_score)) return num(g, "home_score");
  }
  return undefined;
}
