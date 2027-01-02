/**
 * The nightly prune (Kyle, Dec 2 2026: "Rebuilt copies only"). Nothing deleted a snapshot before, and the table grew
 * about 1.2 MB a day against Supabase's 500 MB (the audit of Dec 1 2026). Only the kinds that are rebuilt whole each
 * time and never read again once replaced are pruned; every raw read (Fantrax rosters, injuries, Slack messages),
 * every plan a grader reads, every league map and everything a study reads stays. The newest row of each kind is
 * always kept, whatever its age.
 *
 * One table for every kind (audit P-03, P-04, P-05, Dec 17 2026): `SNAPSHOT_KEEP`. Before a kind goes on it, every
 * reader of that kind is checked and the days cover the longest look-back with room; the reader is named beside it.
 * Never on it, on purpose:
 *   - `slack-messages`, `baseball-slack-messages`: the message archives (the de-duplication, the talk window and the
 *     baseball digest read them back 30 to 120 days; their repeated directories are stored once instead);
 *   - `fantrax-roster`, `nba-injuries*`, `nba-depth`, `fods-my-team`, `fods-cap-tables`, `fods-gleague-fa`,
 *     `fods-fa-pool`, `espn-athlete-news`: raw reads (Kyle's rule);
 *   - `hawks-league`: the league map (Kyle's rule);
 *   - `hawks-plan`, `plan`, `hawks-grade`, `grade`, `gwinnett-lineup`: plans and grades (the graders, the scorecards
 *     and the studies read them);
 *   - `hawks-finish-odds`: the tank tracker's trend reads its history.
 */
import { type Db, pruneLedgerSideTables, snapshots } from "@fa/db";
import { sql } from "drizzle-orm";

export interface KeepRule {
  kind: string;
  /** Days a copy is kept. */
  days: number;
  /** Whose rows: a league's id, `null` for rows with no league, `"*"` for every league and none. */
  league: string | null;
  /** False: every row past its days goes, the newest too (a trail, not a rebuilt copy). */
  keepNewest?: false;
}

/** The working copies' default (the baseball desk's 45 days, Dec 10 2026). */
export const DEFAULT_KEEP_DAYS = 45;

const HAWKS = "hawks";
const GWINNETT = "gwinnett";

/** Every pruned kind with its days. A kind not listed here is never pruned. */
export const SNAPSHOT_KEEP: readonly KeepRule[] = [
  // Rewritten whole on every Slack read with news (about five a day, 200 KB each): 41% of the growth.
  { kind: "hawks-league-talk", days: 7, league: HAWKS },
  { kind: "hawks-brainstorm", days: 30, league: HAWKS },
  { kind: "hawks-contracts", days: 30, league: HAWKS },
  { kind: "hawks-free-agents", days: 30, league: HAWKS },
  { kind: "hawks-offseason", days: 30, league: HAWKS },
  { kind: "hawks-league-contracts", days: 30, league: HAWKS },
  // The lineup run's stand-ins for the NBA schedule and ESPN's rosters (audit R-08), one a day: read only when the
  // day's download fails, and then the newest (always kept).
  { kind: "nba-schedule-copy", days: 3, league: HAWKS },
  { kind: "nba-rosters-copy", days: 3, league: HAWKS },
  // The same-day refresh's trade list (build B), a row per change: three days of trades in each.
  { kind: "hawks-refresh", days: 7, league: HAWKS },
  // The tank tracker (Dec 10 2026): rebuilt whole each night and refresh; the trend reads the finish odds, not these.
  { kind: "hawks-tank", days: 30, league: HAWKS },
  // The scouting reports on the other GMs (Dec 27 2026), rebuilt each night. Read: the site's GMs pages (the newest) and
  // the next night's build (the newest, whose talks with Kyle it carries over; the newest is always kept).
  { kind: "hawks-scouting", days: 30, league: HAWKS },
  // The G-League plan, saved by the hourly Slack read and the nightly FODS read (199 rows in its first 10 days). Read:
  // the newest only (the weekly report, the named drops' standing).
  { kind: "hawks-gleague-plan", days: 14, league: HAWKS },
  // The G-League pushes already sent: each copy carries every id so far, and only the newest is read.
  { kind: "hawks-gleague-pushed", days: 14, league: HAWKS },
  // The pickups plan, nightly: nothing reads it back (the offers live in the ledger).
  { kind: "hawks-pickups-plan", days: DEFAULT_KEEP_DAYS, league: HAWKS },
  // The exceptions pushed about on a Pacific day: read for today only.
  { kind: "held-pushed", days: 14, league: "*" },
  // A FODS page kept whole for building a write, or beside a write that failed: looked at within days, by hand.
  { kind: "fods-page", days: DEFAULT_KEEP_DAYS, league: "*" },
  // A heartbeat per finished run. Read: the watchdog, 2 days back and 8 for Tuesday's scorecard check; each watched
  // feed's newest stays (the newest of each task is kept, by source).
  { kind: "job-heartbeat", days: 14, league: "*" },
  // One row per Browserless connection (audit R-05): the meter sums the calendar month.
  { kind: "browserless-use", days: 70, league: null },
  // The baseball desk's own three (Dec 10 2026: 45 days; the Sunday report and the trade agent read a week back, the
  // desk's baseline 7 mornings).
  { kind: "baseball-desk", days: DEFAULT_KEEP_DAYS, league: null },
  { kind: "baseball-desk-read", days: DEFAULT_KEEP_DAYS, league: null },
  { kind: "baseball-league-rosters", days: DEFAULT_KEEP_DAYS, league: null },
  // The baseball Slack digest: the whole 120-day digest rebuilt on each read with news. Read: the newest only.
  { kind: "baseball-slack-digest", days: 7, league: null },
  // The baseball Slack read's rolling copy of its last 120 days of batches, written when a batch is stored. Read: the
  // newest only, and only when level with the archive (which is never pruned and rebuilds it).
  { kind: "baseball-slack-window", days: 2, league: null },
  // Rebuilt each morning (the news twice a day in season). Read: the newest 3 or 4 (yesterday's, for what changed).
  { kind: "baseball-news", days: DEFAULT_KEEP_DAYS, league: null },
  { kind: "baseball-rivals", days: DEFAULT_KEEP_DAYS, league: null },
  { kind: "baseball-deadline", days: DEFAULT_KEEP_DAYS, league: null },
  // Gwinnett's offseason pass plan: today's passes and the newest (its market list).
  { kind: "baseball-moves-plan", days: DEFAULT_KEEP_DAYS, league: GWINNETT },
  // The pitching plan, rebuilt each season morning, read only: the site shows the newest.
  { kind: "gwinnett-pitching", days: DEFAULT_KEEP_DAYS, league: GWINNETT },
  // The site's tap trail (apps/web/lib/taps.ts, Dec 6 2026): one small row per button post, no league, kept 30 days.
  { kind: "site-tap", days: 30, league: null, keepNewest: false },
];

/** Days each of the Hawks' rebuilt kinds is kept (the table's rows for one league, as a record). */
export const PRUNE_KEEP_DAYS: Readonly<Record<string, number>> = Object.fromEntries(SNAPSHOT_KEEP.filter((r) => r.league === HAWKS).map((r) => [r.kind, r.days]));

/** The site's tap trail's days. */
export const SITE_TAP_KEEP_DAYS = SNAPSHOT_KEEP.find((r) => r.kind === "site-tap")!.days;

const count = (res: unknown): number => (Array.isArray(res) ? res.length : ((res as { rows?: unknown[] }).rows?.length ?? 0));

/** One rule's delete: the copies past their days, never the newest of the kind for its league and source. */
async function pruneRule(db: Db, rule: KeepRule, now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - rule.days * 86_400_000).toISOString();
  const scope = rule.league === "*" ? sql`true` : rule.league === null ? sql`s.league_id is null` : sql`s.league_id = ${rule.league}`;
  const newest =
    rule.keepNewest === false
      ? sql`true`
      : sql`exists (select 1 from ${snapshots} n where n.kind = s.kind and n.league_id is not distinct from s.league_id and n.source = s.source and (n.fetched_at > s.fetched_at or (n.fetched_at = s.fetched_at and n.id > s.id)))`;
  return count(await db.execute(sql`delete from ${snapshots} s where s.kind = ${rule.kind} and ${scope} and s.fetched_at < ${cutoff} and ${newest} returning s.id`));
}

async function pruneRules(db: Db, rules: readonly KeepRule[], now: Date): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const rule of rules) {
    const gone = await pruneRule(db, rule, now);
    if (gone) out[rule.kind] = (out[rule.kind] ?? 0) + gone;
  }
  return out;
}

/** The rules for some kinds (the baseball desk prunes its own three after each read). */
export async function pruneKinds(db: Db, kinds: readonly string[], now: Date): Promise<Record<string, number>> {
  return pruneRules(db, SNAPSHOT_KEEP.filter((r) => kinds.includes(r.kind)), now);
}

/**
 * The nightly prune: every rule of the table (the league's own kinds, the kinds with no league, the baseball ones),
 * then the small tables beside the ledger (`pruneLedgerSideTables`: used wake-up tokens, finished read requests; the
 * notices with no league are cleared by the 4 AM planner with the leagues'). `leagueId` is the league whose night this is: another league's own rows are left to its
 * night, as before. Returns the rows deleted per kind or table.
 */
export async function pruneSnapshots(db: Db, leagueId: string, now: Date): Promise<Record<string, number>> {
  const mine = SNAPSHOT_KEEP.filter((r) => r.league === leagueId || r.league === null || r.league === "*" || r.league === GWINNETT);
  const out = await pruneRules(db, mine, now);
  const side = await pruneLedgerSideTables(db, now);
  for (const [table, n] of Object.entries(side)) if (n) out[table] = n;
  return out;
}
