/**
 * A Hawks run skipped because Browserless (or Fantrax through it) could not be reached (audit R-01, Dec 22 2026). The
 * skip used to push only when its notice was new, and nothing ever closed the notice: with Browserless out of units
 * Kyle heard once, then every skipped plan run for the rest of the month was silent. Now: the first skip of each
 * Pacific day pushes, a skipped pre-tip run always does (it is the last run before the lock), each skipped run is tried
 * once more a few minutes later, and the notice closes on the next read that goes through. Pure here.
 */
import { type Db, snapshots } from "@fa/db";
import { localParts } from "@fa/planner";
import { and, eq } from "drizzle-orm";
import { HEARTBEAT_KIND, type HeartbeatPayload } from "./watchdog";

export const BROWSER_UNAVAILABLE = "browser-unavailable";
export const SKIP_OUTCOME = `skipped: ${BROWSER_UNAVAILABLE}`;
export const SKIP_RETRY_MINUTES = 5;
/** How the plan run's notice starts: one notice for the outage whatever the error text after it says. */
export const BROWSER_NOTICE_START = "Browserless could not open a browser for the Hawks planner";
/** How the executor's notice starts (a lineup save that could not open a browser). */
export const EXECUTOR_BROWSER_NOTICE = "Browserless could not open a browser for an approved Hawks lineup";
const RETRY_MARK = " (retry)";

export interface BrowserSkip {
  push?: { title: string; body: string };
  retry?: { at: Date; reason: string; idempotencyKey: string };
}

export function browserSkip(input: { leagueId: string; reason: string; date: string; created: boolean; skipsToday: number; now: Date }): BrowserSkip {
  const isRetry = input.reason.endsWith(RETRY_MARK);
  const preTip = /pre-tip/i.test(input.reason);
  const retry = isRetry ? undefined : { at: new Date(input.now.getTime() + SKIP_RETRY_MINUTES * 60_000), reason: `${input.reason}${RETRY_MARK}`, idempotencyKey: `${input.leagueId}|plan-retry|${input.date}|${input.reason}` };
  // The first run's own skip waits for its retry before it rings, unless the notice is new or nothing was said today.
  const tell = input.created || input.skipsToday === 0 || (preTip && isRetry);
  if (!tell) return { ...(retry ? { retry } : {}) };
  const again = !input.created;
  const next = retry ? `It is tried once more in ${SKIP_RETRY_MINUTES} minutes; after that the next scheduled run tries again.` : preTip ? "This was the last run before your first tip-off: check the lineup on Fantrax yourself." : "The next scheduled run tries again.";
  return {
    push: {
      title: again ? "Hawks: Browserless is still unavailable" : "Hawks: Browserless unavailable",
      body: `The ${input.date} plan run "${input.reason}" was skipped: Browserless could not open a browser, or Fantrax answered busy, so no lineup was planned or saved by it.${again ? ` ${input.skipsToday === 0 ? "The notice from an earlier day is still open" : `${input.skipsToday} earlier run(s) were skipped today`}: if Browserless is out of its monthly units, lineups are yours to set until the 1st.` : ""} ${next}`,
    },
    ...(retry ? { retry } : {}),
  };
}

/** How many of this league's plan runs were skipped for Browserless earlier this Pacific day (their heartbeats). */
export async function browserSkipsToday(db: Db, leagueId: string, task: string, now: Date, tz: string): Promise<number> {
  const rows = await db
    .select({ payload: snapshots.payload })
    .from(snapshots)
    .where(and(eq(snapshots.kind, HEARTBEAT_KIND), eq(snapshots.source, `worker:${task}`), eq(snapshots.leagueId, leagueId), eq(snapshots.periodKey, localParts(now, tz).date)));
  return rows.filter((r) => (r.payload as HeartbeatPayload).outcome === SKIP_OUTCOME).length;
}

/** The kind and opening words of the notice that Fantrax sees a headless browser's own user agent (audit X-14). */
export const FANTRAX_AGENT_KIND = "fantrax-user-agent";
export const FANTRAX_AGENT_NOTICE = "FANTRAX_USER_AGENT is not set on Trigger.dev";
/**
 * What to say when no user agent is set for the Fantrax browser: it then presents itself as headless Chrome, the first
 * thing a site screening for automation would match. Undefined when one is set. The notice holds nothing.
 */
export function fantraxAgentNotice(userAgent: string | undefined): string | undefined {
  if (userAgent?.trim()) return undefined;
  return `${FANTRAX_AGENT_NOTICE}, so the cloud browser tells Fantrax it is headless Chrome. Set it to your own Chrome's user agent (chrome://version, not a secret; docs/SETUP.md §8) and redeploy. Lineups keep saving meanwhile.`;
}
