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
/** ESPN's own status, read when a row has no fantasy status (the daily file and the live list alike: audit BUG-082). */
const LIVE_STATUS: Record<string, NbaInjuryStatus> = { out: "OUT", "day-to-day": "GTD", "out for season": "OFS", suspension: "OUT", suspended: "OUT" };

function day(v: unknown): string | undefined {
  if (typeof v !== "string" || !v) return undefined;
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
      fantasyStatus: FANTASY[(r.detail_fantasy_status ?? "").toUpperCase()] ?? LIVE_STATUS[(r.status ?? "").trim().toLowerCase()] ?? "unknown",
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

/** One player on ESPN's live injury list, with the time ESPN last updated his entry. */
export interface NbaLiveInjury extends NbaInjuryRow {
  updatedAt?: Date;
}

/**
 * ESPN's live league-wide list (`site.api.espn.com/.../basketball/nba/injuries`), the same data the daily
 * sportsdataverse file snapshots, but current: `{ injuries: [ { injuries: [ { date, status, athlete, details:
 * { fantasyStatus, type, side, returnDate }, shortComment } ] } ] }` per team. The athlete id is `athlete.id` or the
 * `/id/<n>/` in the athlete's links. Undefined when the answer is not in that shape or yields no player at all (an
 * empty NBA injury list in season is not believable): the caller keeps the daily file. Unverified until the first
 * live read (Kyle, Oct 24 2026); every raw answer is archived (`nba-injuries-live` snapshots) so the shape can be checked.
 */
export function parseEspnLiveInjuries(json: unknown, fetchedAt: Date): NbaLiveInjury[] | undefined {
  const teams = (json as { injuries?: unknown })?.injuries;
  if (!Array.isArray(teams)) return undefined;
  const out: NbaLiveInjury[] = [];
  // Never throws on an odd entry (audit BUG-168): anything not an object is skipped, every field is type-checked.
  const isObject = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);
  for (const team of teams as unknown[]) {
    if (!isObject(team)) continue;
    const entries = team.injuries;
    if (!Array.isArray(entries)) continue;
    const teamId = Number(team.id);
    for (const e of entries as unknown[]) {
      if (!isObject(e)) continue;
      const athlete = isObject(e.athlete) ? e.athlete : {};
      const links = Array.isArray(athlete.links) ? (athlete.links as unknown[]) : [];
      const ownId = typeof athlete.id === "string" || typeof athlete.id === "number" ? String(athlete.id) : undefined;
      const athleteId = ownId || links.map((l) => (isObject(l) && typeof l.href === "string" ? l.href.match(/\/id\/(\d+)/)?.[1] : undefined)).find(Boolean);
      if (!athleteId) continue;
      const details = isObject(e.details) ? e.details : {};
      const fs = isObject(details.fantasyStatus) ? details.fantasyStatus : {};
      const fantasy = String(fs.abbreviation ?? fs.description ?? "").toUpperCase();
      const status = String(e.status ?? "");
      const updatedAt = typeof e.date === "string" && !Number.isNaN(Date.parse(e.date)) ? new Date(e.date) : undefined;
      out.push({
        asOf: day(typeof e.date === "string" ? e.date : undefined) ?? fetchedAt.toISOString().slice(0, 10),
        athleteId,
        name: String(athlete.displayName ?? ""),
        team: Number.isFinite(teamId) ? ESPN_TEAM_IDS[teamId] : undefined,
        position: String((isObject(athlete.position) ? athlete.position.abbreviation : undefined) ?? ""),
        status,
        fantasyStatus: FANTASY[fantasy] ?? LIVE_STATUS[status.trim().toLowerCase()] ?? "unknown",
        returnDate: day(typeof details.returnDate === "string" ? details.returnDate : undefined),
        injury: [details.side, details.type].filter((x) => typeof x === "string" && x).join(" ") || undefined,
        comment: typeof e.shortComment === "string" ? e.shortComment : undefined,
        updatedAt,
      });
    }
  }
  return out.length ? out : undefined;
}

