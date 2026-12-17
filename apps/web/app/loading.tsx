/**
 * Shown at once on every page without a loading file of its own (audit U-03, Dec 17 2026): Home, the inbox (where every
 * push lands), Activity, Exceptions, System, Autopilot, the report and the baseball pages sent nothing until all
 * their reads were in. The league pages have their own, the same line.
 */
export default function Loading() {
  return <main className="wrap"><p className="empty" role="status" aria-live="polite">Loading…</p></main>;
}
