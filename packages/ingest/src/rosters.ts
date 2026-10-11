/**
 * nflverse roster_weekly_<season>.csv -> one roster status per player-week: the NFL roster status
 * (ACT, INA, RES, DEV, CUT, ...) and the league's status code (`status_description_abbr`: R01 =
 * Reserve/Injured, R48 = Reserve/Injured designated for return, R04 = Reserve/PUP, R05 = Reserve/NFI).
 * Used by the IR return-timing study (docs/MODEL.md): players on reserve leave the weekly injury report.
 */
import { type Row, num } from "./csv";

export type ReserveKind = "ir" | "ir-return" | "pup" | "nfi";

export interface RosterStatusRow {
  season: number;
  week: number;
  gsisId: string;
  team: string;
  position: string;
  name: string;
  /** NFL roster status: ACT, INA, RES, DEV, CUT, RET, ... */
  status: string;
  /** The league's status code (R01, R48, A01, ...), "" when missing. */
  code: string;
  gameType: string;
}

const RESERVE_CODES: Record<string, ReserveKind> = { R01: "ir", R48: "ir-return", R04: "pup", R05: "nfi" };

/** The injured-reserve kind of a roster row, undefined when the player is not on an injury reserve list. */
export function reserveKind(row: Pick<RosterStatusRow, "status" | "code">): ReserveKind | undefined {
  if (row.status !== "RES") return undefined;
  return RESERVE_CODES[row.code];
}

export function parseWeeklyRosters(rows: Iterable<Row>): RosterStatusRow[] {
  const out: RosterStatusRow[] = [];
  for (const r of rows) {
    if (!r.gsis_id) continue;
    const season = num(r, "season");
    const week = num(r, "week");
    if (season === undefined || week === undefined) continue;
    out.push({
      season,
      week,
      gsisId: r.gsis_id,
      team: r.team ?? "",
      position: r.position ?? "",
      name: r.full_name ?? "",
      status: r.status ?? "",
      code: r.status_description_abbr ?? "",
      gameType: r.game_type ?? "",
    });
  }
  return out;
}
