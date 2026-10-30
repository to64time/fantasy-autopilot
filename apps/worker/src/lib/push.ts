/**
 * Every push the jobs send goes through here: ntfy and, when set up, a Slack DM (docs/SETUP.md §4-5), each tried on
 * its own. A channel that fails goes to `warn`; only every channel failing throws (`PushFailedError`).
 */
import { type PushMessage, type PushOutcome, sendPush } from "@fa/notify";
import { env } from "./env";

export async function push(m: PushMessage, opts: { fetch?: typeof fetch; warn?: (message: string, data: Record<string, unknown>) => void } = {}): Promise<PushOutcome> {
  const outcome = await sendPush(env.pushChannels(), m, opts.fetch);
  if (outcome.failed.length) opts.warn?.("push channel failed", { failed: outcome.failed, delivered: outcome.delivered });
  return outcome;
}
