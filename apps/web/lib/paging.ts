/**
 * "Older" paging for the two lists that only showed their newest rows (audit U-05, Dec 17 2026): Activity's newest
 * 100 moves and the inbox's newest 200 alerts had no way to anything older. A page is the rows made before a time
 * (`?before=<ISO time>`), newest first. Pure, so it is tested without a page.
 */
export const ACTIVITY_PAGE = 100;
export const INBOX_PAGE = 50;

/** The `before` of a page's address: a real time, or nothing (the newest page). */
export function parseBefore(x: string | string[] | undefined): Date | undefined {
  const s = Array.isArray(x) ? x[0] : x;
  if (!s || s.length > 40) return undefined;
  const t = Date.parse(s);
  return Number.isFinite(t) ? new Date(t) : undefined;
}

/**
 * One page out of `limit + 1` rows read newest first: the rows to show and, when there are more, the address of the
 * next older page (the rows made before the last one shown).
 */
export function pageOf<T extends { createdAt: Date }>(rows: readonly T[], limit: number, base: string): { rows: T[]; older?: string } {
  const shown = rows.slice(0, limit);
  const last = shown[shown.length - 1];
  return rows.length > limit && last ? { rows: shown, older: `${base}?before=${encodeURIComponent(last.createdAt.toISOString())}` } : { rows: shown };
}
