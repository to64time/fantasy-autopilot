/**
 * FantasyPros weekly expert consensus ranks via DynastyProcess's fp_latest_weekly.csv (current week)
 * and db_fpecr.csv (history, ecr_type "wp" = weekly positional, with scrape dates).
 */
import { normalizePosition, normalizeTeam, type FantasyPosition } from "@fa/players";
import { type Row, num } from "./csv";

export interface EcrRow {
  scrapeDate: string;
  fantasyprosId: string;
  name: string;
  position: FantasyPosition;
  team?: string;
  /** Expert consensus rank within the position (1 = best). */
  ecr: number;
  sd?: number;
  best?: number;
  worst?: number;
  /** Consensus projected points when the file carries them (fp_latest_weekly's r2p_pts). */
  projectedPoints?: number;
  byeWeek?: number;
  gameStatus?: string;
}

export function parseWeeklyEcr(rows: Iterable<Row>): EcrRow[] {
  const out: EcrRow[] = [];
  for (const r of rows) {
    const position = normalizePosition(r.pos);
    const id = r.fantasypros_id ?? r.id;
    const name = r.player_name ?? r.player;
    const ecr = num(r, "ecr");
    if (!position || !id || !name || ecr === undefined) continue;
    out.push({
      scrapeDate: r.scrape_date ?? "",
      fantasyprosId: id,
      name,
      position,
      team: normalizeTeam(r.team ?? r.tm),
      ecr,
      sd: num(r, "sd"),
      best: num(r, "best"),
      worst: num(r, "worst"),
      projectedPoints: num(r, "r2p_pts"),
      byeWeek: num(r, "player_bye_week"),
      gameStatus: r.player_game_status || undefined,
    });
  }
  return out;
}

/** Historical weekly ranks only (db_fpecr.csv has every FantasyPros page type). */
export function parseEcrHistoryWeekly(rows: Iterable<Row>): EcrRow[] {
  const weekly: Row[] = [];
  for (const r of rows) if (r.ecr_type === "wp") weekly.push(r);
  return parseWeeklyEcr(weekly);
}
