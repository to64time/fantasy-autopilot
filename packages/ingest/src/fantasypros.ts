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
  /** The kickoff of the game the page ranks him for (fp_latest_weekly's player_game_kickoff_ts): which week the page is (audit D-07). */
  kickoffAt?: Date;
}

export function parseWeeklyEcr(rows: Iterable<Row>): EcrRow[] {
  const out: EcrRow[] = [];
  for (const r of rows) {
    const position = normalizePosition(r.pos);
    const id = r.fantasypros_id ?? r.id;
    const name = r.player_name ?? r.player;
    const ecr = num(r, "ecr");
    if (!position || !id || !name || ecr === undefined) continue;
    const ts = num(r, "player_game_kickoff_ts");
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
      // Epoch seconds; anything else (blank, "NA", a bye) is left out.
      ...(ts !== undefined && ts > 1_000_000_000 && ts < 10_000_000_000 ? { kickoffAt: new Date(ts * 1000) } : {}),
    });
  }
  return out;
}

/** The rest-of-season positional pages and the position each one ranks (the overall `ro` page and the preseason cheatsheets are left out). */
const ROS_PAGES: Record<string, string> = { "ros-qb": "QB", "ros-ppr-rb": "RB", "ros-ppr-wr": "WR", "ros-ppr-te": "TE", "ros-k": "K", "ros-dst": "DST" };

/** A row of a positional ROS page for a player of that page's own position (a back listed on the WR page as well keeps his RB-page row only). */
export function isRosPositionalRow(r: Readonly<Record<string, string | undefined>>): boolean {
  if (r.ecr_type !== "rp") return false;
  const page = /(?:^|\/)(ros-[a-z-]+?)(?:\.php)?$/.exec(r.fp_page ?? "")?.[1];
  const pos = page ? ROS_PAGES[page] : undefined;
  return !!pos && (r.pos ?? "").trim().toUpperCase() === pos;
}

/**
 * FantasyPros rest-of-season positional ranks from a DynastyProcess `db_fpecr` file (the live `db_fpecr_latest.csv`
 * or the history): the `rp` ros-* pages only, each player's row from his own position's page.
 */
export function parseRosPositional(rows: Iterable<Row>): EcrRow[] {
  const keep: Row[] = [];
  for (const r of rows) if (isRosPositionalRow(r)) keep.push(r);
  return parseWeeklyEcr(keep);
}

/** Historical weekly ranks only (db_fpecr.csv has every FantasyPros page type). */
export function parseEcrHistoryWeekly(rows: Iterable<Row>): EcrRow[] {
  const weekly: Row[] = [];
  for (const r of rows) if (r.ecr_type === "wp") weekly.push(r);
  return parseWeeklyEcr(weekly);
}
