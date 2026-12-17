/**
 * After an Approve: start each approved move's executor task now with the wake token its alert stored
 * (`executor_wakeups`, written by the worker's lib/wake.ts). The token may trigger that one task once and nothing
 * else. Best effort: a move without a token, or a trigger that fails, runs at the executor's next scheduled pass.
 */
import { type Db, actions, executorLeases, leagues, takeWakeups } from "@fa/db";
import { and, eq, inArray } from "drizzle-orm";
import { siteStamp } from "./site-time";

const TRIGGER_API = "https://api.trigger.dev";

/**
 * An approved move's run goes ahead of the reads queued for the same browser slot (audit R-14): Trigger.dev's
 * `priority` is a head start in seconds, here an hour (the worker's own saves use the same: `EXECUTE_NOW_PRIORITY`,
 * apps/worker/src/trigger/hawks-daily.ts). It cannot interrupt the read already running.
 */
export const WAKE_PRIORITY = 3_600;

export async function wakeExecutors(db: Db, actionIds: readonly string[], deps: { fetch?: typeof fetch; apiUrl?: string; timeoutMs?: number } = {}): Promise<{ woken: string[]; failed: string[] }> {
  const doFetch = deps.fetch ?? fetch;
  const api = (deps.apiUrl ?? process.env.TRIGGER_API_URL ?? TRIGGER_API).replace(/\/$/, "");
  const woken: string[] = [];
  const failed: string[] = [];
  let wakeups: Awaited<ReturnType<typeof takeWakeups>>;
  try {
    wakeups = await takeWakeups(db, actionIds);
  } catch (e) {
    console.error(`wake: reading the tokens failed: ${(e as Error).message}`);
    return { woken, failed: [...actionIds] };
  }
  // All at once (audit R-20): one after another, an alert with six moves and a slow Trigger.dev outlasted the function
  // after the tokens were already taken, and the answer to Kyle waited for every one. Now the worst case is one timeout.
  await Promise.all(
    wakeups.map(async (w) => {
      try {
        const res = await doFetch(`${api}/api/v1/tasks/${encodeURIComponent(w.taskId)}/trigger`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${w.token}` },
          // The SDK's own shape: the payload as a JSON string with its type.
          body: JSON.stringify({ payload: JSON.stringify({ actionIds: [w.actionId] }), options: { payloadType: "application/json", idempotencyKey: `wake-${w.actionId}`, priority: WAKE_PRIORITY } }),
          signal: AbortSignal.timeout(deps.timeoutMs ?? 5_000),
        });
        if (res.ok) woken.push(w.actionId);
        else {
          failed.push(w.actionId);
          console.error(`wake: ${w.taskId} for ${w.actionId} answered ${res.status}`);
        }
      } catch (e) {
        failed.push(w.actionId);
        console.error(`wake: ${w.taskId} for ${w.actionId} failed: ${(e as Error).message}`);
      }
    }),
  );
  return { woken, failed };
}

/** The PC loop passes every few minutes (and within seconds of an Approve): this long without a pass, it is off. */
export const EXECUTOR_STALE_MINUTES = 20;

/**
 * Kyle, Nov 22 2026 ("Warn me right away", after his 9:30 AM Approve waited for a PC loop that had been off since the
 * night before): the line added to an Approve's answer when a move it approved waits for an executor that has not run
 * lately. Only moves nothing woke (the Hawks' are started at once); per league, from its executor lease's last pass. A
 * league whose last executor is the cloud browser is left alone (its dispatcher runs on its own schedule), and so is
 * every league whose executor is not the PC at all: only Yahoo's moves wait for the PC loop (audit BUG-199: a Hawks
 * move whose wake failed has no lease and waits for the quarter-hour hawks-execute pass on Trigger.dev). Never
 * throws: no line is better than a failed Approve answer.
 */
export async function staleExecutorLine(db: Db, approvedIds: readonly string[], wokenIds: readonly string[], now: Date = new Date()): Promise<string> {
  const waiting = approvedIds.filter((id) => !wokenIds.includes(id));
  if (!waiting.length) return "";
  try {
    const rows = await db.select({ leagueId: actions.leagueId }).from(actions).innerJoin(leagues, eq(leagues.id, actions.leagueId)).where(and(inArray(actions.id, waiting), eq(leagues.platform, "yahoo")));
    const leagueIds = [...new Set(rows.map((r) => r.leagueId))];
    if (!leagueIds.length) return "";
    const leases = await db.select({ leagueId: executorLeases.leagueId, holder: executorLeases.holder, lastPassAt: executorLeases.lastPassAt }).from(executorLeases).where(inArray(executorLeases.leagueId, leagueIds));
    const lines: string[] = [];
    for (const id of leagueIds) {
      const lease = leases.find((l) => l.leagueId === id);
      if (lease && !lease.holder.startsWith("pc:")) continue;
      const last = lease?.lastPassAt;
      if (!last) {
        lines.push("No executor pass is on record: nothing saves it until the PC loop runs. Start it, or make the move yourself.");
        continue;
      }
      const minutes = Math.round((now.getTime() - last.getTime()) / 60_000);
      if (minutes <= EXECUTOR_STALE_MINUTES) continue;
      const ago = minutes < 120 ? `${minutes} minutes` : minutes < 48 * 60 ? `${Math.round(minutes / 60)} hours` : `${Math.round(minutes / 1440)} days`;
      lines.push(`But your PC loop last ran ${ago} ago (${siteStamp(last)}): nothing saves it until the loop runs again. Start it on your PC, or make the move yourself.`);
    }
    return lines.length ? ` ${[...new Set(lines)].join(" ")}` : "";
  } catch (e) {
    console.error(`wake: checking the executor failed: ${(e as Error).message}`);
    return "";
  }
}

/** The line added to the tap's answer. */
export function wakeLine(approved: number, woken: number): string {
  if (!approved) return "";
  if (woken >= approved) return " Saving it now; a push follows when the platform confirms it.";
  return " It runs at the executor's next pass.";
}
