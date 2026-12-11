/**
 * The nightly prune (Kyle, Dec 2 2026: "Rebuilt copies only"). Nothing deleted a snapshot before, and the table grew
 * about 1.2 MB a day against Supabase's 500 MB (the audit of Dec 1 2026). Only the kinds that are rebuilt whole each
 * time and never read again once replaced are pruned; every raw read (Fantrax rosters, injuries, Slack messages),
 * every plan, every league map and everything a study or a grader reads stays. The newest row of each kind is always
 * kept, whatever its age.
 */
import { type Db, snapshots } from "@fa/db";
import { and, desc, eq, isNull, lt, ne } from "drizzle-orm";

/** Days each rebuilt kind is kept. A kind not listed here is never pruned. */
export const PRUNE_KEEP_DAYS: Readonly<Record<string, number>> = {
  // Rewritten whole on every Slack read with news (about five a day, 200 KB each): 41% of the growth.
  "hawks-league-talk": 7,
  "hawks-brainstorm": 30,
  "hawks-contracts": 30,
  "hawks-free-agents": 30,
  "hawks-offseason": 30,
  "hawks-league-contracts": 30,
  // The same-day refresh's trade list (build B), a row per change: three days of trades in each.
  "hawks-refresh": 7,
  // The tank tracker (Dec 10 2026): rebuilt whole each night and refresh; the trend reads the finish odds, not these.
  "hawks-tank": 30,
};

/** The site's tap trail (apps/web/lib/taps.ts, Dec 6 2026): one small row per button post, no league, kept 30 days. */
export const SITE_TAP_KEEP_DAYS = 30;

/** Delete the rebuilt copies older than their keep days, never the newest of a kind. Returns the rows deleted per kind. */
export async function pruneSnapshots(db: Db, leagueId: string, now: Date): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const [kind, days] of Object.entries(PRUNE_KEEP_DAYS)) {
    const [newest] = await db.select({ id: snapshots.id }).from(snapshots).where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, kind))).orderBy(desc(snapshots.fetchedAt)).limit(1);
    if (!newest) continue;
    const gone = await db
      .delete(snapshots)
      .where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, kind), lt(snapshots.fetchedAt, new Date(now.getTime() - days * 86_400_000)), ne(snapshots.id, newest.id)))
      .returning();
    if (gone.length) out[kind] = gone.length;
  }
  const taps = await db
    .delete(snapshots)
    .where(and(isNull(snapshots.leagueId), eq(snapshots.kind, "site-tap"), lt(snapshots.fetchedAt, new Date(now.getTime() - SITE_TAP_KEEP_DAYS * 86_400_000))))
    .returning();
  if (taps.length) out["site-tap"] = taps.length;
  return out;
}
