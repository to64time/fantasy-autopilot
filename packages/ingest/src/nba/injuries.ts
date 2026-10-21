/**
 * sportsdataverse espn_nba_injuries/injuries_<season>.parquet -> daily snapshots of ESPN's injury list.
 * Every row is one player on one snapshot day (`as_of_date`); a player absent from a day's snapshot is healthy
 * as far as ESPN knows. `status` is Out / Day-To-Day; `detail_fantasy_status` is OUT / GTD / OFS (out for season).
 * The history (daily since Sep 8 2026) is the training set for an NBA injury-persistence fit later.
 */
import { type Row, num } from "../csv";
import { ESPN_TEAM_IDS, type NbaTeam } from "./teams";

export type NbaInjuryStatus = "OUT" | "GTD" | "OFS" | "unknown";

export interface NbaInjuryRow {
  /** Snapshot day, YYYY-MM-DD. */
  asOf: string;
  athleteId: string;
  name: string;
  team?: NbaTeam;
  position: string;
  /** ESPN's status label: "Out", "Day-To-Day". */
  status: string;
  fantasyStatus: NbaInjuryStatus;
  /** YYYY-MM-DD when ESPN expects a return, if given. */
  returnDate?: string;
  injury?: string;
  comment?: string;
}

const FANTASY: Record<string, NbaInjuryStatus> = { OUT: "OUT", GTD: "GTD", OFS: "OFS" };

function day(v: string | undefined): string | undefined {
  if (!v) return undefined;
  const m = v.match(/^\d{4}-\d{2}-\d{2}/);
  return m ? m[0] : undefined;
}

export function parseNbaInjuries(rows: Iterable<Row>): NbaInjuryRow[] {
  const out: NbaInjuryRow[] = [];
  for (const r of rows) {
    const asOf = day(r.as_of_date);
    const athleteId = r.athlete_id;
    if (!asOf || !athleteId) continue;
    const teamId = num(r, "team_id");
    out.push({
      asOf,
      athleteId,
      name: r.athlete_display_name ?? "",
      team: teamId !== undefined ? ESPN_TEAM_IDS[teamId] : undefined,
      position: r.athlete_position ?? "",
      status: r.status ?? "",
      fantasyStatus: FANTASY[(r.detail_fantasy_status ?? "").toUpperCase()] ?? "unknown",
      returnDate: day(r.detail_return_date),
      injury: [r.detail_side, r.detail_type].filter(Boolean).join(" ") || undefined,
      comment: r.short_comment || undefined,
    });
  }
  return out;
}

/** The newest snapshot day in the file and its rows, keyed by athlete id. */
export function latestNbaInjuries(rows: readonly NbaInjuryRow[]): { asOf: string | undefined; byAthlete: Map<string, NbaInjuryRow> } {
  let asOf: string | undefined;
  for (const r of rows) if (!asOf || r.asOf > asOf) asOf = r.asOf;
  const byAthlete = new Map<string, NbaInjuryRow>();
  if (asOf) for (const r of rows) if (r.asOf === asOf) byAthlete.set(r.athleteId, r);
  return { asOf, byAthlete };
}
