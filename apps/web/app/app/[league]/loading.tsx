/**
 * Shown at once while the page's own reads run (audit, Dec 1 2026: a tap showed nothing until the slowest snapshot was
 * in). The layout around it (the header, the tabs) is on screen with it: the layout's own slower reads (the freshness
 * strip, the inbox's count) sit behind their own Suspense boundaries since Dec 17 2026 (audit P-07).
 */
export default function Loading() {
  return <p className="empty" role="status" aria-live="polite">Loading…</p>;
}
