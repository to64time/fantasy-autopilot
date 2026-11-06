/**
 * 7 AM Pacific: the pushes the quiet hours held (11 PM-7 AM, Kyle Nov 5 2026; docs/NOTIFICATIONS-APP.md) ring now, on
 * every channel, through `releaseHeld` (a decision on its own, more than three others for a league as one summary).
 * A delayed run `daily-planner` books each morning, so it uses none of the free plan's 10 schedules; `scans-dispatch`
 * sweeps the same every 15 minutes in case this run is missed.
 */
import { logger, task } from "@trigger.dev/sdk";
import { openPostgres } from "@fa/db";
import { sendPush } from "@fa/notify";
import { env } from "../lib/env";
import { releaseHeld } from "../lib/push";

export const NOTIFY_RELEASE = "notify-release";

export const notifyRelease = task({
  id: NOTIFY_RELEASE,
  machine: "micro",
  retry: { maxAttempts: 2 },
  run: async () => {
    const { db, close } = openPostgres(env.databaseUrl());
    try {
      const r = await releaseHeld(db, { topic: env.ntfyTopic(), send: (m) => sendPush(env.pushChannels(), m), warn: (m, d) => logger.warn(m, d) });
      logger.info("held pushes released", r);
      return r;
    } finally {
      await close();
    }
  },
});
