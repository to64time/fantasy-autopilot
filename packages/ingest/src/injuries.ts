/**
 * nflverse injuries_<season>.csv -> one status per player-week, plus the practice pattern.
 * Game status: "" (healthy), Questionable, Doubtful, Out. Practice: Full / Limited / DNP, latest report.
 */
import { type Row, num } from "./csv";

export type GameStatus = "" | "Q" | "D" | "O";
export type PracticeStatus = "full" | "limited" | "dnp" | "unknown";

export interface InjuryRow {
  season: number;
  week: number;
  gsisId: string;
  team: string;
  position: string;
  name: string;
  status: GameStatus;
  practice: PracticeStatus;
  injury?: string;
}

const STATUS: Record<string, GameStatus> = { "": "", Questionable: "Q", Doubtful: "D", Out: "O" };
const PRACTICE: Record<string, PracticeStatus> = {
  "Full Participation in Practice": "full",
  "Limited Participation in Practice": "limited",
  "Did Not Participate In Practice": "dnp",
};

export function parseInjuries(rows: Iterable<Row>): InjuryRow[] {
  const out: InjuryRow[] = [];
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
      status: STATUS[r.report_status ?? ""] ?? "",
      practice: PRACTICE[r.practice_status ?? ""] ?? "unknown",
      injury: r.report_primary_injury || r.practice_primary_injury || undefined,
    });
  }
  return out;
}

/** gsis id -> status row for one week (last row wins when a player appears twice). */
export function injuriesByPlayer(rows: readonly InjuryRow[], season: number, week: number): Map<string, InjuryRow> {
  const m = new Map<string, InjuryRow>();
  for (const r of rows) if (r.season === season && r.week === week) m.set(r.gsisId, r);
  return m;
}
