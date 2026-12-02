/**
 * Which migrations in the repo's journal the database has not applied (audit BUG-185's open part, Dec 1 2026: Deploy
 * jobs must not put jobs on a schema older than the code). drizzle's migrator records each applied migration's journal
 * `when` as `created_at` and applies every entry newer than the newest one recorded; this reads the same way.
 */
export interface JournalEntry {
  idx: number;
  tag: string;
  when: number;
}

export function pendingMigrations(journal: readonly JournalEntry[], appliedCreatedAt: readonly number[]): JournalEntry[] {
  const newest = appliedCreatedAt.length ? Math.max(...appliedCreatedAt) : Number.NEGATIVE_INFINITY;
  return journal.filter((e) => e.when > newest).sort((a, b) => a.idx - b.idx);
}
