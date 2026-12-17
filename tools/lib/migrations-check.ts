/**
 * Which migrations in the repo's journal the database has not applied (audit BUG-185's open part, Dec 1 2026: Deploy
 * jobs must not put jobs on a schema older than the code). drizzle's migrator records each applied migration's journal
 * `when` as `created_at`.
 *
 * The whole journal is compared with the whole applied set (audit R-08, Dec 17 2026). drizzle itself applies only the
 * entries newer than the newest one recorded, and this check used to read the same way: a migration generated on one
 * branch before another branch's but merged after it has an older `when`, so drizzle never applies it and the check
 * said the database had everything. Such an entry is now pending, and marked `skippedByDrizzle`: Set up database will
 * not apply it as it stands, so the migration has to be generated again (a newer `when`), never edited in place.
 */
export interface JournalEntry {
  idx: number;
  tag: string;
  when: number;
}

export interface PendingMigration extends JournalEntry {
  /** Older than the newest applied migration: drizzle's migrator passes over it, so running the migrations does not help. */
  skippedByDrizzle: boolean;
}

export function pendingMigrations(journal: readonly JournalEntry[], appliedCreatedAt: readonly number[]): PendingMigration[] {
  const applied = new Set(appliedCreatedAt.map(Number));
  const newest = appliedCreatedAt.length ? Math.max(...appliedCreatedAt.map(Number)) : Number.NEGATIVE_INFINITY;
  return journal
    .filter((e) => !applied.has(e.when))
    .map((e) => ({ ...e, skippedByDrizzle: e.when < newest }))
    .sort((a, b) => a.idx - b.idx);
}

/**
 * Journal entries whose `when` is not newer than an earlier entry's (by `idx`): on a fresh database drizzle applies
 * them in `idx` order, but on a database that already has the later one it never applies them. Empty when in order.
 */
export function journalOutOfOrder(journal: readonly JournalEntry[]): JournalEntry[] {
  const sorted = [...journal].sort((a, b) => a.idx - b.idx);
  let newest = Number.NEGATIVE_INFINITY;
  const out: JournalEntry[] = [];
  for (const e of sorted) {
    if (!(e.when > newest)) out.push(e);
    newest = Math.max(newest, e.when);
  }
  return out;
}
