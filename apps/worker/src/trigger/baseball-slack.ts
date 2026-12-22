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
import { withHeartbeat } from "../lib/watchdog";
import { push } from "../lib/push";
import { MissingBaseballTokenError, baseballSlackFailed, readBaseballSlack } from "../lib/baseball-slack";
import { GWINNETT, notifyTradeAgent, planBaseballPitches, trackBaseballTalks } from "../lib/baseball-trades";
import { armWakeup } from "../lib/wake";
import { HAWKS_EXECUTE_NOW } from "./hawks-daily";

export const BASEBALL_SLACK_TASK = "baseball-slack";

export const baseballSlack = task({
  id: BASEBALL_SLACK_TASK,
  machine: "micro",
  retry: { maxAttempts: 1 },
  maxDuration: 180,
  run: async (payload: { reason?: string } | undefined) => 
    withHeartbeat(
      {
        task: BASEBALL_SLACK_TASK,
        leagueId: null,
        ...(payload?.reason ? { reason: payload.reason } : {}),
        databaseUrl: env.databaseUrl(),
        tz: env.timezone(),
        warn: (m, d) => logger.warn(m, d),
        // The watchdog's view (audit R-04): hourly from hawks-slack, so a day without one is a gap; a refused token told
        // Kyle itself, a missing token is a skip, and any other failure counts toward the watchdog's three in a row.
        beat: (out) => ({
          ...(out.failure && out.failure.kind !== "missing" ? { ok: false, error: out.failure.message.slice(0, 300), ...(out.failure.kind === "auth" ? { told: true } : {}) } : {}),
          nextBy: new Date(Date.now() + 26 * 3_600_000).toISOString(),
        }),
      },
      async () => {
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
          // Gwinnett's trade talks (lib/baseball-trades.ts): the answers to Kyle's pitches, pushed as such.
          talks: ({ messages, me }) =>
            trackBaseballTalks(db, {
              now: new Date(),
              messages,
              ...(me ? { me } : {}),
              notify: (t) => notifyTradeAgent(db, { kind: "baseball-trade-reply", title: t.title, body: t.body, actionId: t.actionId, mode: "info", noticeId: `baseball-trade-reply-${t.postIds[t.postIds.length - 1]}`, warn: (m, d) => logger.warn(m, d) }),
            }),
        });
        logger.info("baseball slack", { reason: payload?.reason, note: r.note, fresh: r.fresh, pushed: r.pushed, backfill: r.backfill });
        return { note: r.note, trades: await pitches(db, payload?.reason) };
      } catch (e) {
        const f = await baseballSlackFailed(db, e, { notify: (title, body) => notify(title, body) });
        logger.warn("baseball slack skipped", f);
        return { skipped: f.message, failure: { kind: f.kind, message: f.message }, trades: await pitches(db, payload?.reason) };
      } finally {
        await close();
      }
      },
    ),
});

/**
 * Gwinnett's trade agent, each hour after the Slack read (lib/baseball-trades.ts): today's pitches picked from the
 * trade finder's sheet in the pick hours and pushed with Approve / Reject. It needs no Slack read of its own, so it runs
 * after a failed read too. Never throws: a failure is logged and the next hour tries again.
 */
async function pitches(db: Parameters<typeof planBaseballPitches>[0], reason: string | undefined): Promise<string> {
  try {
    const r = await planBaseballPitches(db, {
      now: new Date(),
      notify: (p) => notifyTradeAgent(db, { kind: "baseball-trade-pitch", title: p.title, body: p.body, actionId: p.actionId, mode: "approve", ...(p.expiresAt ? { expiresAt: p.expiresAt } : {}), noticeId: `baseball-trade-pitch-${p.actionId}`, warn: (m, d) => logger.warn(m, d) }),
      arm: (actionId, expiresAt) => armWakeup(db, { actionId, taskId: HAWKS_EXECUTE_NOW, expiresAt, warn: (m, d) => logger.warn(m, d) }),
      warn: (m, d) => logger.warn(m, d),
      sendReady: !!env.slackBaseballSendToken(),
    });
    logger.info("gwinnett trade agent", { reason, league: GWINNETT, note: r.note, recorded: r.recorded, pushed: r.pushed });
    return r.note;
  } catch (e) {
    logger.warn("gwinnett trade agent failed", { reason, error: (e as Error).message });
    return `failed: ${(e as Error).message.slice(0, 200)}`;
  }
}
