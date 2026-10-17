/**
 * The cloud browser on Yahoo (lib/yahoo-cloud.ts has the pass, lib/cloud-browser.ts the Browserless connection).
 *   yahoo-cloud           one pass: probe / read / run. Booked by the daily planner (a read before each plan run) and
 *                         by the dispatcher (a run when approved moves wait); Kyle can start a probe from the dashboard.
 *   yahoo-cloud-dispatch  every 10 minutes: when YAHOO_CLOUD=run, an approved move is waiting (not paused, no open
 *                         exception) and the session is usable, starts a run; after a failed pass it waits 30 minutes,
 *                         up to 3 hours while Yahoo keeps refusing pages (lib/dispatch.ts).
 * One run at a time (queue limit 1), never retried by the platform: a write is never blind-retried (CLAUDE.md rule 4);
 * the next dispatch re-reads Yahoo first.
 */
import { logger, schedules, task } from "@trigger.dev/sdk";
import { readFileSync } from "node:fs";
import { holdState } from "@fa/connector-yahoo";
import { actions, isPaused, leagues, loadBrowserSession, openExceptions, openPostgres, snapshots } from "@fa/db";
import { sendNtfy } from "@fa/notify";
import { crosswalkRelativePath, indexFromCrosswalkFile } from "@fa/players";
import { requireRuleset } from "@fa/rules";
import { and, desc, eq } from "drizzle-orm";
import { browserlessEndpoint, cloudMode, type RemoteBrowser } from "../lib/cloud-browser";
import { dispatchDecision } from "../lib/dispatch";
import { env, repoFile } from "../lib/env";
import { cloudPass } from "../lib/yahoo-cloud";
import type { LeagueFile } from "./daily-planner";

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

/** The Browserless browser, over CDP. playwright-core is loaded here only, so no other job (the 4 AM planner) loads it. */
async function connectBrowserless(): Promise<RemoteBrowser> {
  const { chromium } = await import("playwright-core");
  return chromium.connectOverCDP(browserlessEndpoint(env.browserlessUrl(), env.browserlessToken()));
}

export const yahooCloud = task({
  id: "yahoo-cloud",
  concurrency: { total: 1 },
  retry: { maxAttempts: 1 },
  maxDuration: MAX_DURATION_S,
  run: async (payload: YahooCloudPayload, { ctx }) => {
    const config = JSON.parse(readFileSync(env.leaguesFile(), "utf8")) as LeagueFile;
    const league = config.leagues.find((l) => l.id === payload.leagueId);
    if (!league) throw new Error(`league ${payload.leagueId} is not in leagues.json`);
    const { db, close } = openPostgres(env.databaseUrl());
    try {
      const result = await cloudPass({
        db,
        leagueId: league.id,
        mode: payload.mode,
        week: payload.week,
        setting: cloudMode(process.env.YAHOO_CLOUD),
        sessionKey: process.env.YAHOO_SESSION_KEY,
        connect: connectBrowserless,
        holder: `cloud:${ctx.run.id}`,
        deadline: new Date(Date.now() + MAX_DURATION_S * 1000 - MOVE_ROOM_MS),
        season: env.season(),
        ruleset: requireRuleset(JSON.parse(readFileSync(repoFile(league.rulesetPath), "utf8"))),
        index: indexFromCrosswalkFile(repoFile(crosswalkRelativePath(env.season()))),
        teams: Array.from({ length: env.yahooTeams() }, (_, i) => i + 1),
        notify: (title, body) => sendNtfy(env.ntfyServer(), { topic: env.ntfyTopic(), title, body, priority: 4, tags: ["warning"] }),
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
      // No usable session: nothing to start (the pass that found it already pushed Kyle once).
      const session = await loadBrowserSession(db, "yahoo");
      const now = new Date();
      for (const l of await db.select({ id: leagues.id }).from(leagues).where(eq(leagues.platform, "yahoo"))) {
        const waiting = await db.select({ id: actions.id, type: actions.type }).from(actions).where(and(eq(actions.leagueId, l.id), eq(actions.status, "submitted")));
        const decision = dispatchDecision({
          session,
          waiting: await Promise.all(waiting.map(async (w) => ({ paused: await isPaused(db, l.id, w.type), retryAt: (await holdState(db, w.id, now)).retryAt }))),
          openExceptions: (await openExceptions(db, l.id)).length,
          lastImportAt: session?.lastCheck === "page-error" ? (await db.select({ at: snapshots.fetchedAt }).from(snapshots).where(and(eq(snapshots.leagueId, l.id), eq(snapshots.kind, "roster-import"))).orderBy(desc(snapshots.fetchedAt)).limit(1))[0]?.at : undefined,
          now,
        });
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
