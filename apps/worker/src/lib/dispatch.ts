/**
 * Whether the cloud dispatcher (trigger/yahoo-cloud.ts, every 10 minutes) starts a run for a league, as a pure function
 * of what it read, so it can be tested without Trigger.dev. A run starts only when YAHOO_CLOUD=run, a usable session is
 * stored, an approved move that is not paused waits, nothing blocks automation, and the wait after a failed pass is over.
 */
/** After a failed pass, wait at least this long before the next. */
export const DISPATCH_BACKOFF_MS = 30 * 60_000;
/** The longest wait after repeated page errors (a booked read that succeeds ends it at once). */
export const MAX_PAGE_ERROR_BACKOFF_MS = 3 * 3_600_000;

/**
 * The wait after the last check. A page error costs Browserless units on every retry, so its wait grows with how long
 * Yahoo has been failing, read from the age of the latest roster import (none for a day: the longest wait): a quarter
 * of that age, between DISPATCH_BACKOFF_MS and MAX_PAGE_ERROR_BACKOFF_MS. An unreachable Browserless or a session that
 * does not open costs nothing to retry, so its wait stays DISPATCH_BACKOFF_MS.
 */
export function dispatchBackoffMs(lastCheck: string, lastImportAt: Date | undefined, now: Date): number {
  if (lastCheck !== "page-error") return DISPATCH_BACKOFF_MS;
  const failingFor = lastImportAt ? now.getTime() - lastImportAt.getTime() : Infinity;
  return Math.min(MAX_PAGE_ERROR_BACKOFF_MS, Math.max(DISPATCH_BACKOFF_MS, failingFor / 4));
}

export interface DispatchState {
  /** The stored session's last check (a SessionCheck; text in the database). */
  session?: { lastCheck: string | null; lastCheckedAt: Date | null };
  /** The league's approved (submitted) moves: whether its type is paused, and for a held move when it may be tried again. */
  waiting: ReadonlyArray<{ paused: boolean; retryAt?: Date }>;
  openExceptions: number;
  /** When the league's latest roster import was taken (by either executor); read only after a page error. */
  lastImportAt?: Date;
  now: Date;
}

export function dispatchDecision(s: DispatchState): { start: true } | { start: false; reason: string } {
  if (!s.session) return { start: false, reason: "no Yahoo session exported" };
  if (s.session.lastCheck === "login-page") return { start: false, reason: "waiting for a fresh export-session" };
  if (s.session.lastCheck && s.session.lastCheck !== "signed-in" && s.session.lastCheckedAt) {
    const wait = dispatchBackoffMs(s.session.lastCheck, s.lastImportAt, s.now);
    if (s.now.getTime() - s.session.lastCheckedAt.getTime() < wait) return { start: false, reason: `backing off ${Math.round(wait / 60_000)} min after ${s.session.lastCheck}` };
  }
  if (!s.waiting.some((w) => !w.paused && !(w.retryAt && w.retryAt > s.now))) return { start: false, reason: "no approved move waiting (or only held ones before their next try)" };
  if (s.openExceptions) return { start: false, reason: "an open exception blocks automation" };
  return { start: true };
}
