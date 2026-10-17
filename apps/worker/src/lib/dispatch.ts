/**
 * Whether the cloud dispatcher (trigger/yahoo-cloud.ts, every 10 minutes) starts a run for a league, as a pure function
 * of what it read, so it can be tested without Trigger.dev. The task itself first checks YAHOO_CLOUD=run; a run then
 * starts only when a usable session is stored, an approved move is due (not paused, and not a held move before its next
 * try), and nothing blocks automation.
 *
 * Page errors are paced per move, not here: a held move is tried again 10 minutes after its last hold at the earliest
 * and fails after its hold limit (execute.ts), so a move Yahoo keeps refusing costs a handful of tries, while a move
 * never tried (a lineup approved after a stuck pickup) is never kept waiting behind it.
 */

/** After a pass that could not reach Browserless or open the session, wait this long: retrying sooner cannot help. */
export const DISPATCH_BACKOFF_MS = 30 * 60_000;

export interface DispatchState {
  /** The stored session's last check (a SessionCheck; text in the database). */
  session?: { lastCheck: string | null; lastCheckedAt: Date | null };
  /** The league's approved (submitted) moves: whether its type is paused, and for a held move when it may be tried again. */
  waiting: ReadonlyArray<{ paused: boolean; retryAt?: Date }>;
  openExceptions: number;
  now: Date;
}

export function dispatchDecision(s: DispatchState): { start: true } | { start: false; reason: string } {
  if (!s.session) return { start: false, reason: "no Yahoo session exported" };
  if (s.session.lastCheck === "login-page") return { start: false, reason: "waiting for a fresh export-session" };
  if ((s.session.lastCheck === "browser-unavailable" || s.session.lastCheck === "bad-key") && s.session.lastCheckedAt && s.now.getTime() - s.session.lastCheckedAt.getTime() < DISPATCH_BACKOFF_MS) {
    return { start: false, reason: `backing off 30 min after ${s.session.lastCheck}` };
  }
  if (!s.waiting.some((w) => !w.paused && !(w.retryAt && w.retryAt > s.now))) return { start: false, reason: "no approved move due (none waiting, or only held ones before their next try)" };
  if (s.openExceptions) return { start: false, reason: "an open exception blocks automation" };
  return { start: true };
}
