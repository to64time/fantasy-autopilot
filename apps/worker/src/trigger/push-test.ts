/**
 * The test push, started by hand: Trigger.dev → Tasks → push-test → Test (empty payload). No schedule, so it uses none
 * of the free plan's 10. Returns which channels delivered (ntfy, slack) and any channel's error.
 */
import { logger, task } from "@trigger.dev/sdk";
import { openPostgres } from "@fa/db";
import { env } from "../lib/env";
import { push } from "../lib/push";
import { testPushMessage } from "../lib/push-test";

export const pushTest = task({
  id: "push-test",
  machine: "micro",
  retry: { maxAttempts: 1 },
  run: async () => {
    const { db, close } = openPostgres(env.databaseUrl());
    try {
      // Recorded in the inbox like every push, and rung whatever the switches and the quiet hours say.
      const notice = { leagueId: null, group: "report" as const, kind: "push-test", alwaysRings: true };
      const outcome = await push(db, notice, testPushMessage(env.ntfyTopic(), new Date(), env.timezone()), { warn: (m, d) => logger.warn(m, d) });
      logger.info("test push", { delivered: outcome.delivered, failed: outcome.failed });
      return outcome;
    } finally {
      await close();
    }
  },
});
