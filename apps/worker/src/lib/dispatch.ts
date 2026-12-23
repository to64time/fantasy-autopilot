/**
 * Whether the cloud dispatcher (trigger/yahoo-cloud.ts, every 10 minutes) starts a run for a league, as a pure function
 * of what it read, so it can be tested without Trigger.dev. The task itself first checks YAHOO_CLOUD=run; a run then
 * starts only when a usable session is stored, an approved move is due (not paused, and not a held move before its next
 * try), and nothing blocks automation.
 *
 * Page errors from a held move are paced per move, not here: a held move is tried again 10 minutes after its last
 * hold at the earliest and fails after its hold limit (execute.ts), so a move Yahoo keeps refusing costs a handful of
 * tries, while a move never tried (a lineup approved after a stuck pickup) is never kept waiting behind it. A page error
 * no hold explains (the pass threw, or Yahoo's team page never loaded) has nothing pacing it, so the dispatcher waits
 * 30 minutes after it (audit #6: otherwise a run every 10 minutes, each a Browserless connection).
 */

/** After a pass that could not reach Browserless or open the session, wait this long: retrying sooner cannot help. */
export const DISPATCH_BACKOFF_MS = 30 * 60_000;

/** A hold this long before a page error's record came from the same pass (a pass ends within its 15-minute lease). */
export const PASS_WINDOW_MS = 15 * 60_000;

export interface DispatchState {
  /** The stored session's last check (a SessionCheck; text in the database). */
  session?: { lastCheck: string | null; lastCheckedAt: Date | null };
  /**
   * The league's approved (submitted) moves: whether its type is paused, and for a held move when it may be tried again
   * (`retryAt`, only while in the future) and when it was last held (`lastHoldAt`).
   */
  waiting: ReadonlyArray<{ paused: boolean; retryAt?: Date; lastHoldAt?: Date }>;
  openExceptions: number;
  now: Date;
}

/**
 * Why the cloud browser cannot save a Yahoo move right now, in Kyle's words; undefined when the stored session looks
 * usable (audit X-02). The states only a fresh `export-session` or a fixed key clears: a 30-minute back-off after a
 * Browserless outage is not one of them.
 */
export function cloudCannotAct(session: DispatchState["session"]): string | undefined {
  if (!session) return "no Yahoo session is stored for the cloud browser (run export-session on your PC)";
  if (session.lastCheck === "login-page") return "Yahoo asked the cloud browser to sign in (run export-session on your PC)";
  if (session.lastCheck === "bad-key") return "the cloud browser cannot open the stored Yahoo session (YAHOO_SESSION_KEY does not match)";
  return undefined;
}

export function dispatchDecision(s: DispatchState): { start: true } | { start: false; reason: string } {
  if (!s.session) return { start: false, reason: "no Yahoo session exported" };
  if (s.session.lastCheck === "login-page") return { start: false, reason: "waiting for a fresh export-session" };
  if ((s.session.lastCheck === "browser-unavailable" || s.session.lastCheck === "bad-key") && s.session.lastCheckedAt && s.now.getTime() - s.session.lastCheckedAt.getTime() < DISPATCH_BACKOFF_MS) {
    return { start: false, reason: `backing off 30 min after ${s.session.lastCheck}` };
  }
  if (s.session.lastCheck === "page-error" && s.session.lastCheckedAt && s.now.getTime() - s.session.lastCheckedAt.getTime() < DISPATCH_BACKOFF_MS) {
    const passBegan = s.session.lastCheckedAt.getTime() - PASS_WINDOW_MS;
    const explained = s.waiting.some((w) => w.lastHoldAt && w.lastHoldAt.getTime() >= passBegan);
    if (!explained) return { start: false, reason: "backing off 30 min after a page error no held move explains" };
  }
  if (!s.waiting.some((w) => !w.paused && !(w.retryAt && w.retryAt > s.now))) return { start: false, reason: "no approved move due (none waiting, or only held ones before their next try)" };
  if (s.openExceptions) return { start: false, reason: "an open exception blocks automation" };
  return { start: true };
}
