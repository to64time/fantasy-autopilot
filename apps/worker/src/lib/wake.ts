/**
 * Approve → the executor now (Kyle, Oct 23 2026: "when I push approve it makes all the changes for me"). With each
 * alert that has an Approve button, the job stores a Trigger.dev public trigger token for the league's executor task
 * (`executor_wakeups`): it may start that one task, once, until the approval expires, and nothing else. The approval
 * endpoint on the site takes it and starts the task, so the move runs within a minute instead of at the next
 * quarter-hour pass. No token (minting failed, an older alert) or a failed trigger: the scheduled pass still runs it.
 */
import { auth } from "@trigger.dev/sdk";
import { type Db, saveWakeup } from "@fa/db";

export type MintTriggerToken = (taskId: string, expiresAt: Date) => Promise<string>;

/** Inside a run the SDK signs with the environment's secret key; the token's scope is `trigger:tasks:<taskId>`, single use. */
export const mintTriggerToken: MintTriggerToken = (taskId, expiresAt) => auth.createTriggerPublicToken(taskId, { expirationTime: expiresAt });

/** Store the move's wake token. Never throws: a move without one waits for the scheduled pass, as before. */
export async function armWakeup(
  db: Db,
  input: { actionId: string; taskId: string; expiresAt: Date; mint?: MintTriggerToken; warn?: (message: string, data: Record<string, unknown>) => void },
): Promise<boolean> {
  try {
    const token = await (input.mint ?? mintTriggerToken)(input.taskId, input.expiresAt);
    await saveWakeup(db, { actionId: input.actionId, taskId: input.taskId, token, expiresAt: input.expiresAt });
    return true;
  } catch (e) {
    input.warn?.("wake token not stored; the scheduled pass runs the move", { actionId: input.actionId, error: (e as Error).message });
    return false;
  }
}
