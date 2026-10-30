/**
 * The test push, started by hand: Trigger.dev → Tasks → push-test → Test (empty payload). No schedule, so it uses none
 * of the free plan's 10. Returns which channels delivered (ntfy, slack) and any channel's error.
 */
import { logger, task } from "@trigger.dev/sdk";
import { env } from "../lib/env";
import { push } from "../lib/push";
import { testPushMessage } from "../lib/push-test";

export const pushTest = task({
  id: "push-test",
  machine: "micro",
  retry: { maxAttempts: 1 },
  run: async () => {
    const outcome = await push(testPushMessage(env.ntfyTopic(), new Date(), env.timezone()), { warn: (m, d) => logger.warn(m, d) });
    logger.info("test push", { delivered: outcome.delivered, failed: outcome.failed });
    return outcome;
  },
});
