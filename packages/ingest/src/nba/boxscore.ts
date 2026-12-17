/**
 * sportsdataverse espn_nba_player_boxscores/player_box_<season>.csv -> one canonical stat line per player-game.
 *
 * Canonical NBA stat keys: `min pts reb oreb dreb ast stl blk tov fgm fga fg_miss fg3m fg3a ftm fta ft_miss pf plus_minus`
 * (`fg_miss` = fga - fgm and `ft_miss` = fta - ftm, which the Hawks' Fantrax scoring charges).
 * The Hawks' scoring (leagues/hawks/ruleset.v1.json) is a linear function of a subset of these; `@fa/scoring`
 * scores a line against the ruleset. `dnp` marks a player on the roster who did not play (reason given).
 */
import type { StatLine } from "@fa/core";
import { type Row, num, num0, requireColumns, requireSomeRows } from "../csv";
import { ESPN_TEAM_IDS, type NbaTeam, normalizeNbaTeam } from "./teams";

export const NBA_STAT_KEYS = ["min", "pts", "reb", "oreb", "dreb", "ast", "stl", "blk", "tov", "fgm", "fga", "fg_miss", "fg3m", "fg3a", "ftm", "fta", "ft_miss", "pf", "plus_minus"] as const;

export interface NbaPlayerGame {
  gameId: string;
  season: number;
  seasonType: number;
  /** Eastern calendar day. */
  gameDate: string;
  athleteId: string;
  name: string;
  team?: NbaTeam;
  opponent?: NbaTeam;
  home: boolean;
  position: string;
  starter: boolean;
  dnp: boolean;
  reason?: string;
  /** Final margin from his team's side (team score − opponent score), when the file has both scores. */
  margin?: number;
  stats: StatLine;
}

function bool(v: string | undefined): boolean {
  return (v ?? "").toLowerCase() === "true";
}

/** The box-score file's columns the parser cannot work without. */
export const NBA_PLAYER_BOX_COLUMNS = ["game_id", "athlete_id", "game_date", "minutes", "points"] as const;

export function parseNbaPlayerBox(rows: Iterable<Row>): NbaPlayerGame[] {
  const out: NbaPlayerGame[] = [];
  let seen = 0;
  for (const r of rows) {
    if (seen++ === 0) requireColumns("the NBA box scores (sportsdataverse)", r, NBA_PLAYER_BOX_COLUMNS);
    if (!r.game_id || !r.athlete_id) continue;
    const teamId = num(r, "team_id");
    const oppId = num(r, "opponent_team_id");
    const team = (teamId !== undefined && ESPN_TEAM_IDS[teamId]) || normalizeNbaTeam(r.team_abbreviation);
    const opponent = (oppId !== undefined && ESPN_TEAM_IDS[oppId]) || normalizeNbaTeam(r.opponent_team_abbreviation);
    // Only games between two of the 30 NBA teams (audit BUG-079): sportsdataverse files the All-Star events as
    // season_type 2 with teams such as EAST / WEST, STARS / STRIPES / WORLD or the Rising Stars' CHK / SHQ, and their
    // short minutes would drag every All-Star's projection down for a week. The backtest and the dynasty lines never
    // had them; now production does not either.
    if (!team || !opponent) continue;
    const dnp = bool(r.did_not_play);
    const stats: Record<string, number> = {
      min: num0(r, "minutes"),
      pts: num0(r, "points"),
      reb: num0(r, "rebounds"),
      oreb: num0(r, "offensive_rebounds"),
      dreb: num0(r, "defensive_rebounds"),
      ast: num0(r, "assists"),
      stl: num0(r, "steals"),
      blk: num0(r, "blocks"),
      tov: num0(r, "turnovers"),
      fgm: num0(r, "field_goals_made"),
      fga: num0(r, "field_goals_attempted"),
      fg3m: num0(r, "three_point_field_goals_made"),
      fg3a: num0(r, "three_point_field_goals_attempted"),
      ftm: num0(r, "free_throws_made"),
      fta: num0(r, "free_throws_attempted"),
      pf: num0(r, "fouls"),
      plus_minus: Number((r.plus_minus ?? "0").replace("+", "")) || 0,
    };
    stats.fg_miss = stats.fga! - stats.fgm!;
    stats.ft_miss = stats.fta! - stats.ftm!;
    const teamScore = num(r, "team_score");
    const oppScore = num(r, "opponent_team_score");
    out.push({
      margin: teamScore !== undefined && oppScore !== undefined ? teamScore - oppScore : undefined,
      gameId: r.game_id,
      season: num(r, "season") ?? 0,
      seasonType: num(r, "season_type") ?? 2,
      gameDate: (r.game_date ?? "").slice(0, 10),
      athleteId: r.athlete_id,
      name: r.athlete_display_name ?? "",
      team,
      opponent,
      home: (r.home_away ?? "") === "home",
      position: r.athlete_position_abbreviation ?? "",
      starter: bool(r.starter),
      dnp,
      reason: dnp ? r.reason || undefined : undefined,
      stats,
    });
  }
  // Rows came in and none was a player's game: a renamed column value, never "nobody has played" (audit R-28).
  requireSomeRows("the NBA box scores (sportsdataverse)", seen, out.length);
  return out;
}
