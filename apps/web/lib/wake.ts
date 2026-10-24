/**
 * After an Approve: start each approved move's executor task now with the wake token its alert stored
 * (`executor_wakeups`, written by the worker's lib/wake.ts). The token may trigger that one task once and nothing
 * else. Best effort: a move without a token, or a trigger that fails, runs at the executor's next scheduled pass.
 */
import { type Db, takeWakeups } from "@fa/db";

const TRIGGER_API = "https://api.trigger.dev";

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
  for (const w of wakeups) {
    try {
      const res = await doFetch(`${api}/api/v1/tasks/${encodeURIComponent(w.taskId)}/trigger`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${w.token}` },
        // The SDK's own shape: the payload as a JSON string with its type.
        body: JSON.stringify({ payload: JSON.stringify({ actionIds: [w.actionId] }), options: { payloadType: "application/json", idempotencyKey: `wake-${w.actionId}` } }),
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
  }
  return { woken, failed };
}

/** The line added to the tap's answer. */
export function wakeLine(approved: number, woken: number): string {
  if (!approved) return "";
  if (woken >= approved) return " Saving it now; a push follows when the platform confirms it.";
  return " It runs at the executor's next pass.";
}
