/**
 * Shown at once while the page's own reads run (audit, Dec 1 2026: a tap showed nothing until the slowest snapshot was
 * in). The layout around it (the header, the tabs) is already on screen.
 */
export default function Loading() {
  return <p className="empty" role="status" aria-live="polite">Loading…</p>;
}
