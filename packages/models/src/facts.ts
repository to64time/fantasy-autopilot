/**
 * Player-week facts: what actually happened, in canonical stats, for every fantasy-relevant
 * player and team defense. Built from nflverse box scores; the same rows the golden test scores.
 */
import type { StatLine } from "@fa/core";
import { type CsvRow, defensiveFumbleReturnTds, playerWeekStats, teamDefenseStats } from "@fa/data-nflverse";
import { type FantasyPosition, type NflTeam, normalizePosition, normalizeTeam } from "@fa/players";
import { type Game } from "@fa/ingest";

export interface PlayerWeekFact {
  season: number;
  week: number;
  id: string;
  name: string;
  position: FantasyPosition;
  team: NflTeam;
  opponent?: NflTeam;
  stats: StatLine;
  /** True when the player appeared in the box score (offense: any attempt/target/snap; K: any kick; DEF: team played). */
  played: boolean;
  offenseSnaps?: number;
}

const OFFENSE = new Set(["QB", "RB", "WR", "TE", "K"]);

export function playerFacts(rows: readonly CsvRow[], season: number): PlayerWeekFact[] {
  const out: PlayerWeekFact[] = [];
  for (const r of rows) {
    if (r.season_type !== "REG") continue;
    const position = normalizePosition(r.position);
    if (!position || !OFFENSE.has(position) || !r.player_id) continue;
    const team = normalizeTeam(r.team);
    if (!team) continue;
    const stats = playerWeekStats(r);
    const played = Object.keys(stats).length > 0 || Number(r.attempts ?? 0) + Number(r.carries ?? 0) + Number(r.targets ?? 0) > 0;
    out.push({
      season,
      week: Number(r.week),
      id: r.player_id,
      name: r.player_display_name ?? "",
      position,
      team,
      opponent: normalizeTeam(r.opponent_team),
      stats,
      played,
    });
  }
  return out;
}

export function defenseFacts(teamRows: readonly CsvRow[], playerRows: readonly CsvRow[], games: readonly Game[], season: number): PlayerWeekFact[] {
  const out: PlayerWeekFact[] = [];
  const finals = new Map<string, Game>();
  for (const g of games) if (g.season === season && g.gameType === "REG" && g.homeScore !== undefined) {
    finals.set(`${g.week}|${g.home}`, g);
    finals.set(`${g.week}|${g.away}`, g);
  }
  const defPlayers = playerRows.filter((r) => r.season_type === "REG" && ["DL", "LB", "DB"].includes(r.position_group ?? ""));
  for (const t of teamRows) {
    if (t.season_type !== "REG") continue;
    const team = normalizeTeam(t.team);
    const week = Number(t.week);
    if (!team) continue;
    const g = finals.get(`${week}|${team}`);
    if (!g) continue;
    const opponentScore = g.home === team ? g.awayScore! : g.homeScore!;
    out.push({
      season,
      week,
      id: `DEF:${team}`,
      name: `${team} D/ST`,
      position: "DEF",
      team,
      opponent: g.home === team ? g.away : g.home,
      stats: teamDefenseStats({ teamRow: t, opponentScore, defensiveFumbleReturnTds: defensiveFumbleReturnTds(defPlayers, team, week) }),
      played: true,
    });
  }
  return out;
}
