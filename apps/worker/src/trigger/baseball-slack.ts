/**
 * The baseball league's Slack, hourly (Kyle, Dec 9 2026; docs/SLACK-INTEL.md → The baseball league's workspace;
 * lib/baseball-slack.ts). A task of its own, started by each `hawks-slack` run (no schedule of its own: the free plan's
 * 10 stay as they are), so a slow or failed baseball read never touches the Hawks' read or its pushes. No token yet
 * (`SLACK_BASEBALL_USER_TOKEN`, SETUP §16): the run says so and stops, with no push. Reads only: nothing is posted.
 */
import { logger, task } from "@trigger.dev/sdk";
import { SlackUserClient } from "@fa/connector-slack";
import { openPostgres } from "@fa/db";
import { env } from "../lib/env";
import { push } from "../lib/push";
import { MissingBaseballTokenError, baseballSlackFailed, readBaseballSlack } from "../lib/baseball-slack";

export const BASEBALL_SLACK_TASK = "baseball-slack";

export const baseballSlack = task({
  id: BASEBALL_SLACK_TASK,
  machine: "micro",
  retry: { maxAttempts: 1 },
  maxDuration: 180,
  run: async (payload: { reason?: string } | undefined) => {
    const { db, close } = openPostgres(env.databaseUrl());
    const notify = (title: string, body: string, noticeId?: string) =>
      push(
        db,
        { leagueId: null, group: "intel", kind: "baseball-slack" },
        { ntfy: { topic: env.ntfyTopic(), title, body, priority: 3, tags: ["baseball"] } },
        { warn: (m, d) => logger.warn(m, d), ...(noticeId ? { noticeId } : {}) },
      ).then(() => undefined);
    try {
      const token = env.slackBaseballToken();
      if (!token) throw new MissingBaseballTokenError();
      const r = await readBaseballSlack(db, {
        now: new Date(),
        client: new SlackUserClient(token),
        // One inbox row per post (its id), so a retried push never shows twice.
        notify: (p) => notify(p.title, p.link ? `${p.body}\nIn Slack: ${p.link}` : p.body, p.postId ? `baseball-slack-${p.postId}` : undefined),
      });
      logger.info("baseball slack", { reason: payload?.reason, note: r.note, fresh: r.fresh, pushed: r.pushed, backfill: r.backfill });
      return { note: r.note };
    } catch (e) {
      const f = await baseballSlackFailed(db, e, { notify: (title, body) => notify(title, body) });
      logger.warn("baseball slack skipped", f);
      return { skipped: f.message };
    } finally {
      await close();
    }
  },
});
