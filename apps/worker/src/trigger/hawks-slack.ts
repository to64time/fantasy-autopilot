/**
 * The league's Slack, every hour 6 AM-11 PM Pacific (Kyle, Oct 28 2026; docs/SLACK-INTEL.md): one `search.messages`
 * read with his user token (`SLACK_USER_TOKEN`) for everything new, the league talk rebuilt for the League tab, a push
 * for a post that names one of his targets or a need his sells fill, one for a trade offered to him, and one for every
 * other DM to him with the system's read of it (lib/hawks-slack.ts). A few seconds a run, no Browserless (Slack's own API with a token is not a site we act on as
 * Kyle). Reads only: nothing is posted.
 */
import { logger, schedules } from "@trigger.dev/sdk";
import { SlackUserClient } from "@fa/connector-slack";
import { openPostgres } from "@fa/db";
import { env } from "../lib/env";
import { MissingSlackTokenError, readSlack, slackReadFailed, slackSettings } from "../lib/hawks-slack";
import { notifyHawks } from "./hawks-daily";

export const HAWKS_SLACK_TASK = "hawks-slack";

export const hawksSlack = schedules.task({
  id: HAWKS_SLACK_TASK,
  cron: { pattern: "0 6-23 * * *", timezone: "America/Los_Angeles" },
  retry: { maxAttempts: 1 },
  run: async () => {
    const { db, close } = openPostgres(env.databaseUrl());
    try {
      const token = env.slackUserToken();
      if (!token) throw new MissingSlackTokenError();
      // Kyle's Slack choices (front-office.json slack: the talk window in days, pushes on or off); the defaults (30 days,
      // pushes on) when the block is missing or the file cannot be read (audit BUG-021: both were ignored).
      const slack = slackSettings((m, d) => logger.warn(m, d));
      const r = await readSlack(db, {
        now: new Date(),
        client: new SlackUserClient(token),
        notify: (p) => notifyHawks(db, { group: "intel", kind: "league-talk", title: p.title, body: p.body, mode: "info", path: p.path, expiresAt: new Date(Date.now() + 86_400_000) }),
        // A trade offer to Kyle on Slack (Kyle, Nov 25 2026: "Push + trade page"): the trade, its versions, the salaries.
        notifyOffer: (p) => notifyHawks(db, { group: "intel", kind: "trade-offer", title: p.title, body: p.body, mode: "info", path: p.path, expiresAt: new Date(Date.now() + 2 * 86_400_000) }),
        // Every other DM to Kyle with the system's read of it (Kyle, Dec 3 2026: "any dm that is sent to me should be read
        // and analyzed"; "All but acks").
        notifyDm: (p) => notifyHawks(db, { group: "intel", kind: "hawks-dm", title: p.title, body: p.body, mode: "info", path: p.path, expiresAt: new Date(Date.now() + 2 * 86_400_000) }),
        ...slack,
      });
      logger.info("hawks slack", { note: r.note, fresh: r.fresh, pushed: r.pushed, backfill: r.backfill });
      return { note: r.note };
    } catch (e) {
      const f = await slackReadFailed(db, e, { notify: (title, body) => notifyHawks(db, { group: "warning", kind: "slack-login-required", path: "/exceptions", title, body, mode: "info" }) });
      logger.warn("hawks slack skipped", f);
      return { skipped: f.message };
    } finally {
      await close();
    }
  },
});
