/**
 * sportsdataverse espn_nba_depthcharts/depthcharts_<season>.parquet -> daily snapshots of ESPN's depth charts:
 * one row per team, position (PG SG SF PF C) and rank. A minutes model reads the best rank per player as its
 * starter / rotation prior.
 */
import { type Row, num } from "../csv";
import { ESPN_TEAM_IDS, type NbaTeam, normalizeNbaTeam } from "./teams";

export interface NbaDepthRow {
  asOf: string;
  team?: NbaTeam;
  /** PG SG SF PF C. */
  position: string;
  rank: number;
  athleteId: string;
  name: string;
}

export function parseNbaDepthCharts(rows: Iterable<Row>): NbaDepthRow[] {
  const out: NbaDepthRow[] = [];
  for (const r of rows) {
    const asOf = r.as_of_date?.slice(0, 10);
    const rank = num(r, "depth_rank");
    if (!asOf || !r.athlete_id || rank === undefined) continue;
    const teamId = num(r, "team_id");
    out.push({
      asOf,
      team: (teamId !== undefined && ESPN_TEAM_IDS[teamId]) || normalizeNbaTeam(r.team_abbreviation),
      position: (r.position_abbreviation ?? "").toUpperCase(),
      rank,
      athleteId: r.athlete_id,
      name: r.athlete_display_name ?? "",
    });
  }
  return out;
}

/** The newest snapshot: each player's best (lowest) rank and the position it is at. */
export function latestNbaDepth(rows: readonly NbaDepthRow[]): { asOf: string | undefined; byAthlete: Map<string, { rank: number; position: string; team?: NbaTeam }> } {
  let asOf: string | undefined;
  for (const r of rows) if (!asOf || r.asOf > asOf) asOf = r.asOf;
  const byAthlete = new Map<string, { rank: number; position: string; team?: NbaTeam }>();
  if (asOf) {
    for (const r of rows) {
      if (r.asOf !== asOf) continue;
      const cur = byAthlete.get(r.athleteId);
      if (!cur || r.rank < cur.rank) byAthlete.set(r.athleteId, { rank: r.rank, position: r.position, team: r.team });
    }
  }
  return { asOf, byAthlete };
}
