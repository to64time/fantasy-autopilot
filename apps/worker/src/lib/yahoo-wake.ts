/**
 * Approve → the Yahoo cloud run now (audit X-02, Dec 22 2026). An approved Yahoo move used to wait for the next
 * 10-minute `yahoo-cloud-dispatch` pass, so with the PC loop off an Approve a few minutes before a kickoff could be
 * saved after it. An alert with an Approve button on a Yahoo move now stores a wake token for `yahoo-execute-now`
 * (lib/wake.ts), as the Hawks' alerts do for their executor, and the site's Approve starts that task at once.
 *
 * Only when the cloud browser saves moves (YAHOO_CLOUD=run) and its stored session looks usable: the site answers a
 * woken Approve with "Saving it now" and leaves out its warning that the PC loop is off, and neither would be true
 * otherwise. Never throws: a move without a token waits for the PC loop or the next dispatch, as before.
 */
import { type Db, loadBrowserSession } from "@fa/db";
import { cloudMode } from "./cloud-browser";
import { cloudCannotAct } from "./dispatch";
import { type MintTriggerToken, armWakeup } from "./wake";

export const YAHOO_EXECUTE_NOW = "yahoo-execute-now";

/** Why the cloud browser cannot save a Yahoo move now; undefined when it can. "" stands for YAHOO_CLOUD not being `run`. */
export async function yahooCloudCannot(db: Db, setting: string | undefined = process.env.YAHOO_CLOUD): Promise<string | undefined> {
  if (cloudMode(setting) !== "run") return "";
  return cloudCannotAct(await loadBrowserSession(db, "yahoo"));
}

export async function armYahooWake(
  db: Db,
  input: { actionIds: readonly string[]; expiresAt: Date; setting?: string; mint?: MintTriggerToken; warn?: (message: string, data: Record<string, unknown>) => void },
): Promise<string[]> {
  const armed: string[] = [];
  try {
    if (!input.actionIds.length || input.expiresAt.getTime() <= Date.now()) return armed;
    if ((await yahooCloudCannot(db, input.setting ?? process.env.YAHOO_CLOUD)) !== undefined) return armed;
    for (const actionId of input.actionIds) {
      if (await armWakeup(db, { actionId, taskId: YAHOO_EXECUTE_NOW, expiresAt: input.expiresAt, mint: input.mint, warn: input.warn })) armed.push(actionId);
    }
  } catch (e) {
    input.warn?.("yahoo wake not armed; the PC loop or the next dispatch runs the move", { error: (e as Error).message });
  }
  return armed;
}
