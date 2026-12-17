/**
 * The league's Slack, every hour 6 AM-11 PM Pacific (Kyle, Oct 28 2026; docs/SLACK-INTEL.md): one `search.messages`
 * read with his user token (`SLACK_USER_TOKEN`) for everything new, the league talk rebuilt for the League tab, a push
 * for a post that names one of his targets or a need his sells fill, one for a trade offered to him, and one for every
 * other DM to him with the system's read of it (lib/hawks-slack.ts). A few seconds a run, no Browserless (Slack's own API with a token is not a site we act on as
 * Kyle). Reads only: nothing is posted. A trade in the site's feed starts a same-day refresh of the league map (build B,
 * Dec 3 2026; lib/hawks-refresh.ts `autoRefresh`: at most 2 a day, in `hawks-read`'s Browserless slot).
 */
import { idempotencyKeys, logger, schedules, tasks } from "@trigger.dev/sdk";
import { SlackUserClient } from "@fa/connector-slack";
import { openPostgres, requestRead } from "@fa/db";
import { env } from "../lib/env";
import { HAWKS_LEAGUE, HAWKS_READ } from "../lib/hawks-reads";
import { FEE_NOTICE, tradeFeeDues } from "../lib/hawks-fees";
import { autoRefresh } from "../lib/hawks-refresh";
import { MissingSlackTokenError, offerCloses, readSlack, slackReadFailed, slackSettings, talkRows } from "../lib/hawks-slack";
import { draftCounterReplies } from "../lib/counter-replies";
import { scanRulings } from "../lib/admin-desk";
import { readFileSync } from "node:fs";
import { requireRuleset } from "@fa/rules";
import { repoFile } from "../lib/env";
import { type GleagueRunResult, planGleagueRun } from "../lib/hawks-gleague";
import { recordGleagueDrops } from "../lib/hawks-gleague-drops";
import { planPickupRun } from "../lib/hawks-pickups";
import { hawksConfig } from "../lib/hawks";
import { armWakeup } from "../lib/wake";
import { withHeartbeat } from "../lib/watchdog";
import { EXECUTE_NOW_PRIORITY, HAWKS_EXECUTE_NOW, notifyHawks } from "./hawks-daily";
import type { hawksExecuteNow } from "./hawks-execute";
import type { hawksRead } from "./hawks-read";
import { BASEBALL_SLACK_TASK, type baseballSlack } from "./baseball-slack";
import { BASEBALL_DESK_TASK, type baseballDesk } from "./baseball-desk";
import { baseballDeskConfig, deskStartIfDue } from "../lib/baseball-desk";

export const HAWKS_SLACK_TASK = "hawks-slack";

export const hawksSlack = schedules.task({
  id: HAWKS_SLACK_TASK,
  cron: { pattern: "0 6-23 * * *", timezone: "America/Los_Angeles" },
  retry: { maxAttempts: 1 },
  run: async () =>
    withHeartbeat(
      {
        task: HAWKS_SLACK_TASK,
        leagueId: null,
        databaseUrl: env.databaseUrl(),
        tz: env.timezone(),
        warn: (m, d) => logger.warn(m, d),
        // The watchdog's view (audit R-06): a read that failed used to return a success with nothing watching it. A
        // refused or missing token told Kyle itself (its own exception and push); any other failure counts toward the
        // watchdog's three in a row. Hourly 6 AM-11 PM PT, each fired up to an hour late: the next read is at most
        // eight hours off (11:59 PM to 7 AM), nine with room.
        beat: (out) => ({
          ...(out.failure ? { ok: false, error: out.failure.message.slice(0, 300), ...(out.failure.kind === "auth" ? { told: true } : {}) } : {}),
          nextBy: new Date(Date.now() + HAWKS_SLACK_NEXT_BY_MS).toISOString(),
        }),
      },
      () => runHawksSlack(),
    ),
});

/** The next hourly read is due within this long of a read (the overnight gap, the schedule's hour of lag, and room). */
export const HAWKS_SLACK_NEXT_BY_MS = 9 * 3_600_000;

async function runHawksSlack(): Promise<{ note?: string; skipped?: string; failure?: { kind: "auth" | "other"; message: string }; refresh?: string; counters?: string; desk?: string; fees?: unknown; gleague: Awaited<ReturnType<typeof runGleaguePlan>> }> {
  {
    // The baseball league's own workspace (Kyle, Dec 9 2026): read by its own task, started here once an hour when its
    // token is set, so it needs no schedule of its own and its failures never touch this read.
    // Every key below is created in the global scope: a plain string from inside a task is scoped to this run in
    // Trigger.dev v4 and dedupes nothing across the hourly runs (audit B-01).
    if (env.slackBaseballToken()) {
      try {
        await tasks.trigger<typeof baseballSlack>(BASEBALL_SLACK_TASK, { reason: "hourly" }, { idempotencyKey: await idempotencyKeys.create(`baseball-slack-${new Date().toISOString().slice(0, 13)}`, { scope: "global" }) });
      } catch (e) {
        logger.warn("baseball slack not started", { error: (e as Error).message });
      }
    }
    const { db, close } = openPostgres(env.databaseUrl());
    // The baseball GM desk (Kyle, Dec 10 2026: "and start on 1"): once a Pacific day, started by the first run at or after
    // its hour (leagues/baseball/desk.json readAfterHour) that finds no read of today stored, and again each hour up to
    // three more times when the morning's read failed (lib/baseball-desk.ts deskStartIfDue). In its own task and its own
    // try, so its FODS read never touches the Slack read and a Slack fault never skips it.
    try {
      const key = process.env.BROWSERLESS_TOKEN ? await deskStartIfDue(db, new Date(), baseballDeskConfig()) : undefined;
      if (key) {
        await tasks.trigger<typeof baseballDesk>(BASEBALL_DESK_TASK, { reason: "morning" }, { idempotencyKey: await idempotencyKeys.create(key, { scope: "global" }) });
        logger.info("started the baseball desk", { key });
      }
    } catch (e) {
      logger.warn("baseball desk not started", { error: (e as Error).message });
    }
    let out: Omit<Awaited<ReturnType<typeof runHawksSlack>>, "gleague">;
    try {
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
        notifySummer: (p) => notifyHawks(db, { group: "intel", kind: "summer-date", title: p.title, body: p.body, mode: "info", path: p.path, expiresAt: new Date(Date.now() + 7 * 86_400_000) }),
        // Talk of joining another league, any sport (Kyle, Dec 6 2026).
        notifyOtherLeague: (p) => notifyHawks(db, { group: "intel", kind: "other-league", title: p.title, body: p.body, mode: "info", path: p.path, expiresAt: new Date(Date.now() + 3 * 86_400_000) }),
        // Every other DM to Kyle with the system's read of it (Kyle, Dec 3 2026: "any dm that is sent to me should be read
        // and analyzed"; "All but acks").
        notifyDm: (p) => notifyHawks(db, { group: "intel", kind: "hawks-dm", title: p.title, body: p.body, mode: "info", path: p.path, expiresAt: new Date(Date.now() + 2 * 86_400_000) }),
        ...slack,
      });
      logger.info("hawks slack", { note: r.note, fresh: r.fresh, pushed: r.pushed, backfill: r.backfill });
      // The counter-offer autopilot (Kyle, Dec 6 2026: "when someone counters a pitch, it drafts a short reply for your one
      // tap"): one drafted reply per counter, behind his Approve, pushed now; his tap sends it as him. Never fails the read.
      let counters = "";
      if (r.talk && !r.backfill) {
        try {
          const now = new Date();
          const c = await draftCounterReplies(db, {
            now,
            talk: r.talk,
            rows: talkRows(r.talk, await offerCloses(db), now),
            ruleset: requireRuleset(JSON.parse(readFileSync(repoFile("leagues/hawks/ruleset.v1.json"), "utf8"))),
            notify: (p) => notifyHawks(db, { group: "decision", kind: "trade-counter", title: p.title, body: p.body, mode: "approve", actionId: p.actionId, ...(p.expiresAt ? { expiresAt: p.expiresAt } : {}), priority: 4 }),
            arm: (id, expiresAt) => armWakeup(db, { actionId: id, taskId: HAWKS_EXECUTE_NOW, expiresAt, warn: (m, d) => logger.warn(m, d) }),
            warn: (m, d) => logger.warn(m, d),
          });
          counters = c.note.replace(/^; /, "");
        } catch (e) {
          counters = `counter replies not drafted: ${(e as Error).message}`;
        }
        if (counters) logger.info("hawks counters", { counters });
      }
      // The league admin desk (Kyle, Dec 8 2026): the commissioner's new posts that touch an open rules question, as
      // Possible rulings for his Confirm on the Admin tab, one push each. Never fails the read.
      let desk = "";
      if (r.talk && !r.backfill) {
        const d = await scanRulings(db, { talk: r.talk, now: new Date(), notify: (p) => notifyHawks(db, { group: "intel", kind: "possible-ruling", title: p.title, body: p.body, mode: "info", path: p.path, expiresAt: new Date(Date.now() + 3 * 86_400_000) }) });
        desk = d.note;
        if (desk) logger.info("hawks admin desk", { desk });
      }
      // A trade in the site's feed (Kyle, Dec 3 2026: "Button + auto on trades", "2 a day", "Only if it touches my
      // offers"): the league read again in the day. Its own failure never fails the Slack read.
      let refresh = "";
      if (r.talk && !r.backfill) {
        try {
          const now = new Date();
          const a = await autoRefresh(db, {
            now,
            talk: r.talk,
            notify: (p) => notifyHawks(db, { group: "intel", kind: "hawks-trade-refresh", title: p.title, body: p.body, mode: "info", path: p.path, expiresAt: new Date(Date.now() + 86_400_000) }),
            request: async () => {
              const q = await requestRead(db, { leagueId: HAWKS_LEAGUE, kind: "league-refresh", by: "auto:slack-trade", now });
              return { id: q.request.id, created: q.created };
            },
          });
          refresh = a.note;
          // The same idempotency key as the site's start, so the quarter-hour pass never starts it twice.
          if (a.requestId) await tasks.trigger<typeof hawksRead>(HAWKS_READ, { requestId: a.requestId }, { idempotencyKey: await idempotencyKeys.create(`read-${a.requestId}`, { scope: "global" }) });
        } catch (e) {
          refresh = `refresh not started: ${(e as Error).message}`;
        }
        logger.info("hawks refresh", { refresh });
      }
      // The fee after a trade (Kyle, Dec 3 2026: "Fee after a trade", "Trade + FODS", "Push + 12h-left nudge"): his trade
      // in the feed on his to-do with one push, and the nudge 12 hours before its 48 hours run out. Never throws.
      const fees = await tradeFeeDues(db, {
        now: new Date(),
        ...(r.talk && !r.backfill ? { talk: r.talk } : {}),
        notify: (p) => notifyHawks(db, { ...FEE_NOTICE, title: p.title, body: p.body, mode: "info", path: p.path, expiresAt: new Date(Date.now() + 2 * 86_400_000) }),
      });
      logger.info("hawks fees", { fees });
      out = { note: r.note, ...(refresh ? { refresh } : {}), ...(counters ? { counters } : {}), ...(desk ? { desk } : {}), fees };
     } catch (e) {
      const f = await slackReadFailed(db, e, { notify: (title, body) => notifyHawks(db, { group: "warning", kind: "slack-login-required", path: "/exceptions", title, body, mode: "info" }) });
      logger.warn("hawks slack skipped", f);
      // `failure` goes into the run's heartbeat, where the watchdog counts it (audit R-06).
      out = { skipped: f.message, failure: { kind: f.kind, message: f.message } };
     }
      // The G-League roster (Kyle, Dec 6 2026): the bot's posts the read stored, the bids and two-way switches wanted on
      // his to-do. After the read whether or not it worked (audit R-06: a Slack fault used to skip the hourly plan,
      // and with it the answer to an outbid and Kyle's named drops); it never throws.
      const gleague = await runGleaguePlan(db as Parameters<typeof planGleagueRun>[0], "hourly");
      return { ...out, gleague };
    } finally {
      await close();
    }
  }
}

/**
 * The G-League plan with the worker's pushes and executor start (lib/hawks-gleague.ts), from the hourly Slack read and
 * the nightly FODS read. Never throws: a failure is logged and the next run plans again.
 */
export async function runGleaguePlan(db: Parameters<typeof planGleagueRun>[0], reason: string): Promise<{ note: string; recorded?: number; pushed?: number }> {
  try {
    const r: GleagueRunResult = await planGleagueRun(db, {
      now: new Date(),
      notify: (p) => notifyHawks(db, { group: "decision", kind: "hawks-gleague", title: p.title, body: p.body, mode: "info", ...(p.path ? { path: p.path } : {}), expiresAt: new Date(Date.now() + 86_400_000) }),
      start: async (id) => tasks.trigger<typeof hawksExecuteNow>(HAWKS_EXECUTE_NOW, { actionIds: [id] }, { idempotencyKey: await idempotencyKeys.create(`auto-${id}`, { scope: "global" }), priority: EXECUTE_NOW_PRIORITY }),
      arm: (id, expiresAt) => armWakeup(db, { actionId: id, taskId: HAWKS_EXECUTE_NOW, expiresAt, warn: (m, d) => logger.warn(m, d) }),
      warn: (m, d) => logger.warn(m, d),
    });
    // Kyle's named drops (Dec 7 2026; lib/hawks-gleague-drops.ts): one row each on his to-do, waived on FODS on Approve.
    const drops = await recordGleagueDrops(db, {
      now: new Date(),
      notify: (p) => notifyHawks(db, { group: "decision", kind: "hawks-gleague-drop", title: p.title, body: p.body, mode: "info", ...(p.path ? { path: p.path } : {}), expiresAt: new Date(Date.now() + 86_400_000) }),
      start: async (id) => tasks.trigger<typeof hawksExecuteNow>(HAWKS_EXECUTE_NOW, { actionIds: [id] }, { idempotencyKey: await idempotencyKeys.create(`auto-${id}`, { scope: "global" }), priority: EXECUTE_NOW_PRIORITY }),
      arm: (id, expiresAt) => armWakeup(db, { actionId: id, taskId: HAWKS_EXECUTE_NOW, expiresAt, warn: (m, d) => logger.warn(m, d) }),
      warn: (m, d) => logger.warn(m, d),
    }).catch((e: unknown) => ({ recorded: [] as string[], pushed: 0, notes: [`drops failed: ${(e as Error).message.slice(0, 200)}`] }));
    const note = `${r.skipped ?? `${r.plan?.bids.length ?? 0} bid(s), ${r.plan?.twoWays.length ?? 0} two-way(s) planned`}${drops.recorded.length ? `; ${drops.recorded.length} drop(s) on the to-do` : ""}`;
    logger.info("hawks g-league", { reason, note, recorded: r.recorded.length, pushed: r.pushed, notes: r.plan?.notes, drops });
    return { note, recorded: r.recorded.length + drops.recorded.length, pushed: r.pushed + drops.pushed };
  } catch (e) {
    logger.warn("hawks g-league plan failed", { reason, error: (e as Error).message });
    return { note: `failed: ${(e as Error).message.slice(0, 200)}` };
  }
}

/**
 * The pickups plan with the worker's pushes and executor start (lib/hawks-pickups.ts; Kyle, Dec 7 2026: "Auto NBA
 * waivers"), nightly after the league map. Never throws: a failure is logged and the next night plans again.
 */
export async function runPickupPlan(db: Parameters<typeof planPickupRun>[0], reason: string): Promise<{ note: string; recorded?: number; pushed?: number }> {
  try {
    const ruleset = hawksConfig().ruleset;
    const cap = ruleset.cap;
    const r = await planPickupRun(db, {
      now: new Date(),
      ruleset,
      ...(cap ? { cap } : {}),
      notify: (p) => notifyHawks(db, { group: "decision", kind: "hawks-pickups", title: p.title, body: p.body, mode: "info", ...(p.path ? { path: p.path } : {}), expiresAt: new Date(Date.now() + 86_400_000) }),
      start: async (id) => tasks.trigger<typeof hawksExecuteNow>(HAWKS_EXECUTE_NOW, { actionIds: [id] }, { idempotencyKey: await idempotencyKeys.create(`auto-${id}`, { scope: "global" }), priority: EXECUTE_NOW_PRIORITY }),
      arm: (id, expiresAt) => armWakeup(db, { actionId: id, taskId: HAWKS_EXECUTE_NOW, expiresAt, warn: (m, d) => logger.warn(m, d) }),
      warn: (m, d) => logger.warn(m, d),
    });
    const note = r.skipped ?? `${r.plan?.offers.length ?? 0} offer(s) (${r.verdicts.map((v) => `${v.player}: ${v.outcome}`).join(", ") || "none"})`;
    logger.info("hawks pickups", { reason, note, recorded: r.recorded.length, pushed: r.pushed, notes: r.plan?.notes });
    return { note, recorded: r.recorded.length, pushed: r.pushed };
  } catch (e) {
    logger.warn("hawks pickups plan failed", { reason, error: (e as Error).message });
    return { note: `failed: ${(e as Error).message.slice(0, 200)}` };
  }
}
