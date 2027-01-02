/**
 * The cloud browser on Yahoo (lib/yahoo-cloud.ts has the pass, lib/cloud-browser.ts the Browserless connection).
 *   yahoo-cloud           one pass: probe / read / run. Booked by the daily planner (a read before each plan run) and
 *                         by the dispatcher (a run when approved moves wait); Kyle can start a probe from the dashboard.
 *   yahoo-cloud-dispatch  every 10 minutes: when YAHOO_CLOUD=run, an approved move is due (not paused, not a held move
 *                         before its next try, no open exception) and the session is usable, starts a run; after
 *                         Browserless or the session failed it waits 30 minutes (lib/dispatch.ts).
 *   yahoo-execute-now     started by the site's Approve with the move's wake token (lib/yahoo-wake.ts, audit X-02):
 *                         the dispatcher's own check for that move's league, now, instead of at the next 10-minute pass.
 * One run at a time (queue limit 1), never retried by the platform: a write is never blind-retried (CLAUDE.md rule 4);
 * the next dispatch re-reads Yahoo first.
 */
import { logger, schedules, task } from "@trigger.dev/sdk";
import { readFileSync } from "node:fs";
import { holdState, scheduleWeek } from "@fa/connector-yahoo";
import { type BrowserSession, type Db, actions, isPaused, leagues, loadBrowserSession, openExceptions, openPostgres, ownLeaguePause } from "@fa/db";
import { crosswalkRelativePath, indexFromCrosswalkFile } from "@fa/players";
import { requireRuleset } from "@fa/rules";
import { and, eq, inArray } from "drizzle-orm";
import { connectBrowserless } from "../lib/browserless";
import { cloudMode, type RemoteBrowser } from "../lib/cloud-browser";
import { dispatchDecision } from "../lib/dispatch";
import { env, repoFile } from "../lib/env";
import { push } from "../lib/push";
import { cloudPass } from "../lib/yahoo-cloud";
import { loadJobLeagues } from "../lib/registry";
import { YAHOO_EXECUTE_NOW } from "../lib/yahoo-wake";

export interface YahooCloudPayload {
  leagueId: string;
  mode: "probe" | "read" | "run";
  /** The week to read (default: the latest plan's). */
  week?: number;
  reason: string;
}

/** The task's time limit (maxDuration), and how long before it a pass stops starting moves (a move takes up to ~2 min). */
const MAX_DURATION_S = 600;
const MOVE_ROOM_MS = 180_000;

/** The Browserless browser, over CDP (lib/browserless.ts; shared with the Hawks' Fantrax calls). */
const connectYahooBrowser = (): Promise<RemoteBrowser> => connectBrowserless({ label: "yahoo" });

export const yahooCloud = task({
  id: "yahoo-cloud",
  concurrency: { total: 1 },
  retry: { maxAttempts: 1 },
  maxDuration: MAX_DURATION_S,
  run: async (payload: YahooCloudPayload, { ctx }) => {
    const { db, close } = openPostgres(env.databaseUrl());
    try {
      const league = (await loadJobLeagues(db, { warn: (m, d) => logger.warn(m, d) })).find((l) => l.id === payload.leagueId);
      if (!league) throw new Error(`league ${payload.leagueId} is not in the league registry`);
      // A read for a league paused as a whole (the offseason switch, `ownLeaguePause`; Dec 27 2026) opens no browser and
      // spends no Browserless unit: one booked before the pause ends here. A run is left as it was: the pause holds its moves.
      if (payload.mode === "read") {
        const off = await ownLeaguePause(db, league.id);
        if (off) {
          logger.info(`yahoo-cloud read (${payload.reason}): skipped, the league is paused`, { league: league.id, reason: off.reason });
          return { outcome: "skipped", reason: "the league is paused" };
        }
      }
      const result = await cloudPass({
        db,
        leagueId: league.id,
        mode: payload.mode,
        week: payload.week,
        setting: cloudMode(process.env.YAHOO_CLOUD),
        sessionKey: process.env.YAHOO_SESSION_KEY,
        connect: connectYahooBrowser,
        holder: `cloud:${ctx.run.id}`,
        deadline: new Date(Date.now() + MAX_DURATION_S * 1000 - MOVE_ROOM_MS),
        season: env.season(),
        ruleset: requireRuleset(JSON.parse(readFileSync(repoFile(league.rulesetPath), "utf8"))),
        index: indexFromCrosswalkFile(repoFile(crosswalkRelativePath(env.season()))),
        teams: Array.from({ length: env.yahooTeams() }, (_, i) => i + 1),
        // A new season with no plan yet reads the schedule's upcoming week (audit BUG-067): nflverse, not Yahoo.
        scheduleWeek: () => scheduleWeek(env.season(), new Date(), { cacheDir: env.rawDir() }),
        notify: async (title, body, signal, about) => {
          const notice = { leagueId: league.id, group: about?.group ?? ("warning" as const), kind: about?.kind ?? "yahoo-cloud", path: about?.group === "outcome" ? `/l/${league.id}/activity` : "/exceptions" };
          await push(db, notice, { ntfy: { topic: env.ntfyTopic(), title, body, priority: 4, tags: ["warning"] } }, { fetch: (url, init) => fetch(url, { ...init, signal }), warn: (m, d) => logger.warn(m, d), ...(about?.noticeId ? { noticeId: about.noticeId } : {}) });
        },
        log: (line) => logger.info(line),
        error: (line) => logger.error(line),
      });
      logger.info(`yahoo-cloud ${payload.mode} (${payload.reason}): ${result.outcome}`, { result });
      return result;
    } finally {
      await close();
    }
  },
});

/** Every approved move waiting on a Yahoo league (the `actions_status` index, then the league's platform). */
export async function yahooQueue(db: Db): Promise<Array<{ id: string; type: (typeof actions.$inferSelect)["type"]; leagueId: string }>> {
  return db
    .select({ id: actions.id, type: actions.type, leagueId: actions.leagueId })
    .from(actions)
    .innerJoin(leagues, eq(leagues.id, actions.leagueId))
    .where(and(eq(actions.status, "submitted"), eq(leagues.platform, "yahoo")));
}

type YahooQueue = Awaited<ReturnType<typeof yahooQueue>>;

/** The dispatcher's decision for one league (lib/dispatch.ts) from what the database holds now. */
export async function leagueDispatch(db: Db, leagueId: string, queue: YahooQueue, session: BrowserSession | undefined, now: Date): Promise<ReturnType<typeof dispatchDecision>> {
  const waiting = queue.filter((w) => w.leagueId === leagueId);
  return dispatchDecision({
    session,
    waiting: await Promise.all(
      waiting.map(async (w) => {
        const h = await holdState(db, w.id);
        return { paused: await isPaused(db, leagueId, w.type), retryAt: h.retryAt, lastHoldAt: h.lastHoldAt };
      }),
    ),
    openExceptions: (await openExceptions(db, leagueId)).length,
    now,
  });
}

/**
 * Which leagues a wake starts a run for (audit X-02): the leagues of the approved moves it names that still wait, each
 * under the dispatcher's own rule. Nothing unless YAHOO_CLOUD=run.
 */
export async function wakeDispatch(db: Db, actionIds: readonly string[], opts: { setting?: string; now?: Date } = {}): Promise<{ start: string[]; skipped: Record<string, string> }> {
  const out = { start: [] as string[], skipped: {} as Record<string, string> };
  if (cloudMode(opts.setting ?? process.env.YAHOO_CLOUD) !== "run") return { ...out, skipped: { all: "YAHOO_CLOUD is not run" } };
  if (!actionIds.length) return { ...out, skipped: { all: "no move named" } };
  const queue = await yahooQueue(db);
  const named = new Set((await db.select({ id: actions.id }).from(actions).where(inArray(actions.id, [...actionIds]))).map((r) => r.id));
  const leagueIds = [...new Set(queue.filter((w) => named.has(w.id)).map((w) => w.leagueId))];
  if (!leagueIds.length) return { ...out, skipped: { all: "the named moves are not waiting on Yahoo" } };
  const session = await loadBrowserSession(db, "yahoo");
  const now = opts.now ?? new Date();
  for (const id of leagueIds) {
    const decision = await leagueDispatch(db, id, queue, session, now);
    if (decision.start) out.start.push(id);
    else out.skipped[id] = decision.reason;
  }
  return out;
}

/** Started by the site's Approve with the move's wake token. Starts a run and nothing else; never retried by the platform. */
export const yahooExecuteNow = task({
  id: YAHOO_EXECUTE_NOW,
  machine: "micro",
  retry: { maxAttempts: 1 },
  run: async (payload: { actionIds?: string[] }, { ctx }) => {
    const { db, close } = openPostgres(env.databaseUrl());
    try {
      const decided = await wakeDispatch(db, payload?.actionIds ?? []);
      for (const leagueId of decided.start) {
        // Keyed on this wake, and queued behind any run already going (queue limit 1): the lease covers the PC loop.
        await yahooCloud.trigger({ leagueId, mode: "run", reason: "approved just now" }, { idempotencyKey: `${leagueId}|yahoo-run|${ctx.run.id}` });
      }
      logger.info("yahoo-execute-now", decided);
      return decided;
    } finally {
      await close();
    }
  },
});

export const yahooCloudDispatch = schedules.task({
  id: "yahoo-cloud-dispatch",
  cron: "*/10 * * * *",
  machine: "micro",
  run: async (_payload, { ctx }) => {
    if (cloudMode(process.env.YAHOO_CLOUD) !== "run") return { skipped: "YAHOO_CLOUD is not run" };
    const { db, close } = openPostgres(env.databaseUrl());
    try {
      const started: string[] = [];
      const skipped: Record<string, string> = {};
      // One query first (audit O-03): the approved Yahoo moves waiting, for every Yahoo league. With none, which is
      // nearly every one of the day's 144 passes, the pass ends here: `dispatchDecision` starts nothing without one, so
      // the session, the holds, the pauses and the exceptions need not be read. An Approve is seen as soon as before.
      const queue = await yahooQueue(db);
      if (!queue.length) return { started, skipped: "no approved Yahoo move is waiting" };
      // No usable session: nothing to start (the pass that found it already pushed Kyle once).
      const session = await loadBrowserSession(db, "yahoo");
      const now = new Date();
      for (const l of await db.select({ id: leagues.id }).from(leagues).where(eq(leagues.platform, "yahoo"))) {
        const decision = await leagueDispatch(db, l.id, queue, session, now);
        if (!decision.start) {
          skipped[l.id] = decision.reason;
          continue;
        }
        // Keyed on this dispatch, so a retried dispatch starts nothing twice; the queue runs them one at a time.
        await yahooCloud.trigger({ leagueId: l.id, mode: "run", reason: "approved moves waiting" }, { idempotencyKey: `${l.id}|yahoo-run|${ctx.run.id}` });
        started.push(l.id);
      }
      return { started, skipped };
    } finally {
      await close();
    }
  },
});
