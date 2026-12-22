/**
 * nflverse injuries_<season>.csv -> one status per player-week, plus the practice pattern.
 * Game status: "" (healthy), Questionable, Doubtful, Out. Practice: Full / Limited / DNP, latest report.
 */
import { type Row, num, requireColumns, requireSomeRows } from "./csv";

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
  /**
   * The report's status word when it is not one the parser knows (audit R-28). `status` stays "" for it, as it always
   * read, because the play-rate fit is keyed on `GameStatus` and a new bucket would be a model change; the word is kept
   * here so nothing downstream takes "no known tag" for "healthy" without saying so (`unknownInjuryStatuses`).
   */
  statusUnknown?: string;
  practice: PracticeStatus;
  injury?: string;
}

const STATUS: Record<string, GameStatus> = { "": "", Questionable: "Q", Doubtful: "D", Out: "O" };
const PRACTICE: Record<string, PracticeStatus> = {
  "Full Participation in Practice": "full",
  "Limited Participation in Practice": "limited",
  "Did Not Participate In Practice": "dnp",
};

/** The injury file's columns the parser cannot work without. */
export const INJURIES_COLUMNS = ["season", "week", "gsis_id", "report_status"] as const;

export function parseInjuries(rows: Iterable<Row>): InjuryRow[] {
  const out: InjuryRow[] = [];
  let seen = 0;
  for (const r of rows) {
    if (seen++ === 0) requireColumns("the NFL injury report (nflverse injuries)", r, INJURIES_COLUMNS);
    if (!r.gsis_id) continue;
    const season = num(r, "season");
    const week = num(r, "week");
    if (season === undefined || week === undefined) continue;
    const word = (r.report_status ?? "").trim();
    out.push({
      season,
      week,
      gsisId: r.gsis_id,
      team: r.team ?? "",
      position: r.position ?? "",
      name: r.full_name ?? "",
      status: STATUS[word] ?? "",
      ...(word in STATUS ? {} : { statusUnknown: word }),
      practice: PRACTICE[r.practice_status ?? ""] ?? "unknown",
      injury: r.report_primary_injury || r.practice_primary_injury || undefined,
    });
  }
  requireSomeRows("the NFL injury report (nflverse injuries)", seen, out.length);
  return out;
}

/** The rows whose status word the parser does not know, for a warning: each is read as no tag, which is not "healthy". */
export function unknownInjuryStatuses(rows: Iterable<InjuryRow>): InjuryRow[] {
  return [...rows].filter((r) => r.statusUnknown !== undefined);
}

/** gsis id -> status row for one week (last row wins when a player appears twice). */
export function injuriesByPlayer(rows: readonly InjuryRow[], season: number, week: number): Map<string, InjuryRow> {
  const m = new Map<string, InjuryRow>();
  for (const r of rows) if (r.season === season && r.week === week) m.set(r.gsisId, r);
  return m;
}
