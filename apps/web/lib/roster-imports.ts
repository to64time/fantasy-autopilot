/**
 * My roster in each Yahoo roster import since a time, oldest first, for the Activity pages' claim states and the Trades
 * page's history (audit P-10, Dec 17 2026). Both loaded every import since the oldest listed row: there is one import
 * per PC read, the kind is never pruned, and one claim or trade from September stays on the list all season.
 *
 * Most reads find the league unchanged, and a snapshot's `sha256` is the hash of its whole payload (the rosters, the
 * standings, the offers; no timestamp), so a run of reads with the same hash holds the same rosters. Only the first
 * and the last import of each run are loaded, and their rosters are taken out of the payload only for those. The
 * answers are the same as with every import: "an import after the move shows it" and "an import three days later
 * still does not" are each true of some import of a run exactly when they are true of the run's last one (same roster,
 * the latest time), and the players the imports name are the same.
 */
import { type Db, snapshots } from "@fa/db";
import { asc, sql } from "drizzle-orm";

/** My roster in one import, with the read's unresolved rows (a missing player may be one of them: audit BUG-051). */
export interface RosterImport {
  fetchedAt: Date;
  roster: ReadonlyArray<{ id: string; slot: string }>;
  unresolved?: readonly unknown[];
}

export async function myRosterImportsSince(db: Db, leagueId: string, myTeam: number | string, since: Date): Promise<RosterImport[]> {
  const kept = sql`(
    select x.id from (
      select ${snapshots.id} as id, ${snapshots.sha256} as sha,
        lag(${snapshots.sha256}) over w as prev, lead(${snapshots.sha256}) over w as next
      from ${snapshots}
      where ${snapshots.leagueId} = ${leagueId} and ${snapshots.kind} = 'roster-import' and ${snapshots.fetchedAt} > ${since.toISOString()}::timestamptz
      window w as (order by ${snapshots.fetchedAt}, ${snapshots.id})
    ) x
    where x.prev is distinct from x.sha or x.next is distinct from x.sha
  )`;
  const found = await db
    .select({
      fetchedAt: snapshots.fetchedAt,
      roster: sql<RosterImport["roster"] | null>`${snapshots.payload}->'rosters'->(${String(myTeam)}::text)`,
      unresolved: sql<unknown[] | null>`${snapshots.payload}->'unresolved'->(${String(myTeam)}::text)`,
    })
    .from(snapshots)
    .where(sql`${snapshots.id} in ${kept}`)
    .orderBy(asc(snapshots.fetchedAt));
  return found.map((f) => ({ fetchedAt: f.fetchedAt, roster: f.roster ?? [], ...(f.unresolved?.length ? { unresolved: f.unresolved } : {}) }));
}
