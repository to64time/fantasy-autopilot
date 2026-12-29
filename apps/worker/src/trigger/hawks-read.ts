/**
 * The Hawks' reads (Kyle, Oct 27 2026): `hawks-read` runs one request from the site (another team's roster from
 * Fantrax for a trade grade, or the salaries from FODS), started with the token `armReadToken` keeps in `task_tokens`
 * or by the quarter-hour executor pass; `hawks-cap` reads the salaries every night and refreshes that token. Both
 * only read, through Browserless, in the Hawks executor's concurrency slot (one Browserless browser for the Hawks at a
 * time besides the planner). A failed read closes its request with the reason; nothing is retried by the platform.
 * After the salary read, `hawks-cap` starts `hawks-league` (Kyle, Oct 27 2026: nightly): the league map, every team's
 * values and the trade ideas (`lib/hawks-league.ts`), in the same slot once the salary read has let go of it. A
 * `league-refresh` request (Kyle, Dec 3 2026, build B) runs both in the day: from the site's button, or from the hourly
 * Slack read when the site's feed posts a trade (`lib/hawks-refresh.ts`).
 */
import { idempotencyKeys, logger, schedules, task, tasks } from "@trigger.dev/sdk";
import { type Db, failStuckReads, openPostgres, requestRead } from "@fa/db";
import { fetchJsonsInBrowser } from "../lib/browserless";
import { env } from "../lib/env";
import { MissingBrowserlessTokenError, MissingFantraxCookieError, hawksConfig, loadHawksSources, openFantrax } from "../lib/hawks";
import { LoginRequiredError as FantraxLoginRequiredError } from "@fa/connector-fantrax";
import { withHeartbeat } from "../lib/watchdog";
import { HAWKS_LEAGUE_ID, HAWKS_LEAGUE_TASK, sweepHawksLeague } from "../lib/hawks-league";
import { refreshWatchList } from "../lib/hawks-prospects";
import { type RefreshPush, finishSweep, refreshFailed } from "../lib/hawks-refresh";
import { FEE_NOTICE } from "../lib/hawks-fees";
import { pruneSnapshots } from "../lib/prune";
import { HAWKS_LEAGUE, HAWKS_READ, type ReadDeps, armReadToken, openFods, readRequestIdOf, runReadRequest } from "../lib/hawks-reads";
import { readGleagueFa } from "../lib/hawks-gleague";
import { fodsSessionState } from "../lib/fods-session";
import { readPickupPool } from "../lib/hawks-pickups";
import { nightlyFodsReads } from "../lib/hawks-nightly-fods";
import { runGleaguePlan, runPickupPlan } from "./hawks-slack";
import { HAWKS_EXECUTE_NOW, notifyHawks } from "./hawks-daily";
import { runGmIntake } from "../lib/gm-session";
import { armWakeup } from "../lib/wake";
import { readFileSync } from "node:fs";
import { requireRuleset } from "@fa/rules";
import { repoFile } from "../lib/env";
import { hawksExecutorLimit } from "./hawks-execute";

/** The tank tracker's push (Kyle, Dec 10 2026; docs/TANK-TRACKER.md): opens the Tank tab. */
const tankPushTo = (db: Db) => (p: { title: string; body: string }) => notifyHawks(db, { group: "intel", kind: "hawks-tank", title: p.title, body: p.body, mode: "info", path: "/l/hawks/tank", expiresAt: new Date(Date.now() + 2 * 86_400_000) });

/** A trade that touches one of Kyle's open offers, after the read that covered it (build B, Dec 3 2026). */
const tradePush = (db: Db) => (p: RefreshPush) => notifyHawks(db, { group: "intel", kind: "hawks-trade-refresh", title: p.title, body: p.body, mode: "info", path: p.path, expiresAt: new Date(Date.now() + 86_400_000) });

async function readDeps(db: Db): Promise<ReadDeps> {
  // The kept FODS session and whether the stored login is on hold (lib/fods-session.ts), read once for the request.
  const state = await fodsSessionState(db, { warn: (m, d) => logger.warn(m, d ?? {}) });
  return {
    openFods: () => openFods({ state }),
    openFantrax: () => openFantrax(),
    // A file that does not download falls back to its copy in the database, as in the lineup run (audit BUG-014).
    sources: () => loadHawksSources(env.nbaSeason(), { dynasty: hawksConfig().ruleset, fallback: { db } }),
    notify: (title, body, about) => notifyHawks(db, { group: "warning", kind: about?.kind ?? "fods-login-required", path: about?.path ?? "/exceptions", title, body, mode: "info" }),
    // The same-day refresh (Kyle, Dec 3 2026: "Button + auto on trades"): the nightly sweep again, without ESPN's news
    // (its per-player read stays nightly), then the trades it covers and their pushes.
    refresh: {
      sweep: async (now) => {
        const season = env.nbaSeason();
        // No pitches from a refresh (audit BUG-021): the night's sweep drafts the day's three.
        const r = await sweepHawksLeague(db, { now, season, openFantrax: () => openFantrax(), sources: () => loadHawksSources(season, { dynasty: hawksConfig().ruleset, fallback: { db } }), watchList: refreshWatchList, tankNotify: tankPushTo(db), pitches: false });
        const trades = await finishSweep(db, { now: new Date(), sweptAt: new Date(r.snapshot.generatedAt), by: "refresh", rosters: r.snapshot.values, myTeamId: r.snapshot.myTeamId, notify: tradePush(db) });
        return `league refreshed: ${r.text}; ${trades}`;
      },
      failed: (now) => refreshFailed(db, now),
    },
    // The fee after a trade (Kyle, Dec 3 2026: "Trade + FODS"): a rise FODS shows, a nudge due.
    feeNotify: (p) => notifyHawks(db, { ...FEE_NOTICE, title: p.title, body: p.body, mode: "info", path: p.path, expiresAt: new Date(Date.now() + 2 * 86_400_000) }),
    // The daily GM session's output (Kyle, Dec 8 2026; docs/GM-SESSION.md): checked, graded, each reply behind his Approve.
    gm: async (draftId, requestId) => {
      const r = await runGmIntake(db, draftId, {
        now: new Date(),
        requestId,
        ruleset: requireRuleset(JSON.parse(readFileSync(repoFile("leagues/hawks/ruleset.v1.json"), "utf8"))),
        notify: (p) =>
          p.mode === "approve"
            ? notifyHawks(db, { group: "decision", kind: p.kind, title: p.title, body: p.body, mode: "approve", ...(p.actionId ? { actionId: p.actionId } : {}), ...(p.expiresAt ? { expiresAt: p.expiresAt } : {}), priority: 4 })
            : notifyHawks(db, { group: "intel", kind: p.kind, title: p.title, body: p.body, mode: "info", ...(p.path ? { path: p.path } : {}), ...(p.expiresAt ? { expiresAt: p.expiresAt } : {}) }),
        arm: (id, expiresAt) => armWakeup(db, { actionId: id, taskId: HAWKS_EXECUTE_NOW, expiresAt, warn: (m, d) => logger.warn(m, d) }),
        warn: (m, d) => logger.warn(m, d),
      });
      return r.note;
    },
  };
}

export const hawksRead = task({
  id: HAWKS_READ,
  concurrency: hawksExecutorLimit,
  retry: { maxAttempts: 1 },
  // A refresh (build B) is the salary read and the whole nightly sweep: 12 minutes, under a stuck read's 15
  // (`STUCK_READ_MS`). The other reads take seconds.
  maxDuration: 720,
  // An object from the SDK; a JSON string from the site's REST start (`readRequestIdOf`).
  run: async (payload: { requestId: string } | string) => {
    const requestId = readRequestIdOf(payload);
    const { db, close } = openPostgres(env.databaseUrl());
    try {
      const r = await runReadRequest(db, requestId, await readDeps(db));
      logger.info("hawks read", { requestId, kind: r.request?.kind, target: r.request?.target, status: r.status, note: r.note });
      return { status: r.status, note: r.note };
    } finally {
      await close();
    }
  },
});

export const hawksCap = schedules.task({
  id: "hawks-cap",
  // Nightly, after the day's signings and trades are posted; the site's "Read from FODS" button reads in between.
  cron: { pattern: "40 22 * * *", timezone: "America/Los_Angeles" },
  concurrency: hawksExecutorLimit,
  // One attempt (audit BUG-182): a retry 5 s after a throw would type the stored FODS login a second time, against
  // "once per run" (a refused login is never retried, so a wrong password cannot lock the account); rule 4's spirit.
  retry: { maxAttempts: 1 },
  run: async () => {
    const { db, close } = openPostgres(env.databaseUrl());
    try {
      await armReadToken(db, { warn: (m, d) => logger.warn(m, d) });
      const stuck = await failStuckReads(db);
      if (stuck) logger.warn("read requests closed as stuck", { stuck });
      const { request } = await requestRead(db, { leagueId: HAWKS_LEAGUE, kind: "fods-cap", by: "schedule:hawks-cap" });
      const r = await runReadRequest(db, request.id, await readDeps(db));
      logger.info("hawks cap read", { status: r.status, note: r.note });
      // G-League free agency (Kyle, Dec 6 2026): FODS's page and the best targets' searches (reads only, about one
      // Browserless unit), then the plan on Kyle's to-do; the pickups (Kyle, Dec 7 2026: "Auto NBA waivers"): FODS's
      // free-agent pool and My Offers, in the same connection. Never fails the salary read. A stop is told (audit
      // BUG-026: a sign-in opens the hold, any other failure one exception and one push a day).
      // Opened after the salary read: a login it had refused is on hold now, never typed a second time (R-05).
      const gleague = await nightlyFodsReads(db, {
        now: new Date(),
        open: async () => openFods({ state: await fodsSessionState(db, { warn: (m, d) => logger.warn(m, d ?? {}) }) }),
        readGleague: async (fods) => {
          const g = await readGleagueFa(db, fods, { now: new Date() });
          return `${g.page.live.length} live auction(s), ${Object.keys(g.searched).length} target(s) searched`;
        },
        readPool: async (fods) => {
          const pool = await readPickupPool(db, fods, { now: new Date() });
          return `pool ${pool.pool.length}, my offers ${pool.offers.length}`;
        },
        notify: (title, body, about) => notifyHawks(db, { group: "warning", kind: about?.kind ?? "fods-login-required", path: about?.path ?? "/exceptions", title, body, mode: "info" }),
        warn: (m, d) => logger.warn(m, d),
      });
      logger.info("hawks g-league read", { gleague, plan: await runGleaguePlan(db, "nightly") });
      // The league map runs after it (the salary read failing or not: the map stands on Fantrax), once per night.
      try {
        const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date());
        const idempotencyKey = await idempotencyKeys.create(`hawks-league-${day}`, { scope: "global" });
        await tasks.trigger<typeof hawksLeague>(HAWKS_LEAGUE_TASK, undefined, { idempotencyKey });
      } catch (e) {
        logger.warn("hawks-league not started", { error: (e as Error).message });
      }
      return { status: r.status, note: r.note };
    } finally {
      await close();
    }
  },
});

/** The nightly league map (started by `hawks-cap`; also runnable from Trigger.dev's dashboard). Reads only. */
export const hawksLeague = task({
  id: HAWKS_LEAGUE_TASK,
  concurrency: hawksExecutorLimit,
  retry: { maxAttempts: 1 },
  // The finish odds and each idea's lottery effect add about a minute (Nov 30 2026; the ideas' own budget is 60 s):
  // 10 minutes instead of the project's 5, so a slow night never cuts the map off. About $0.12 a month more of the free
  // plan's $5 credit at small-2x.
  maxDuration: 600,
  run: async () =>
    withHeartbeat(
      {
        task: HAWKS_LEAGUE_TASK,
        leagueId: null,
        databaseUrl: env.databaseUrl(),
        tz: env.timezone(),
        warn: (m, d) => logger.warn(m, d),
        // The watchdog's view (audit R-17): the sweep used to catch every error, code bugs included, and return a
        // success, so a broken sweep was noticed a day late by the 30-hour map check with its cause in a log line.
        beat: (out) => ("failed" in out && out.failed ? { ok: false, error: out.failed.slice(0, 300), ...(out.told ? { told: true } : {}) } : {}),
      },
      () => runHawksLeague(),
    ),
});

/**
 * A sweep stopped by a missing cookie, a missing Browserless token or a login bounce: the Hawks' plan run raises those
 * itself (its exception and push), so the watchdog does not tell them again. Anything else it tells.
 */
export const leagueFailureTold = (e: unknown): boolean => e instanceof MissingFantraxCookieError || e instanceof MissingBrowserlessTokenError || e instanceof FantraxLoginRequiredError;

/** The nightly prune. Its own failure costs nothing but a night's growth. */
async function prune(db: Db): Promise<Record<string, number>> {
  const pruned = await pruneSnapshots(db, HAWKS_LEAGUE_ID, new Date()).catch((e: unknown) => {
    logger.warn("snapshot prune failed", { error: (e as Error).message });
    return {} as Record<string, number>;
  });
  if (Object.keys(pruned).length) logger.info("snapshots pruned", pruned);
  return pruned;
}

async function runHawksLeague(): Promise<{ text: string; pruned: Record<string, number> } | { failed: string; told: boolean }> {
  {
    const { db, close } = openPostgres(env.databaseUrl());
    try {
      const season = env.nbaSeason();
      const r = await sweepHawksLeague(db, {
        now: new Date(),
        season,
        openFantrax: () => openFantrax(),
        // A file that does not download falls back to its copy in the database, as in the lineup run (audit BUG-014).
        sources: () => loadHawksSources(season, { dynasty: hawksConfig().ruleset, fallback: { db } }),
        // The college watch list (docs/PROSPECT-RATING.md): sportsdataverse's free files, no Browserless.
        watchList: refreshWatchList,
        // ESPN's per-player news (Kyle, Nov 22 2026: "Add ESPN nightly"), one Browserless connection for all of them.
        espnNews: {
          fetchJsons: (urls) => fetchJsonsInBrowser(urls, { userAgent: env.fantraxUserAgent(), label: "espn" }),
          notify: (p) => notifyHawks(db, { group: "intel", kind: "nba-contract-news", title: p.title, body: p.body, mode: "info", path: p.path, expiresAt: new Date(Date.now() + 2 * 86_400_000) }),
        },
        // The tank tracker's alerts (Kyle, Dec 10 2026): one push a build at most, only when something moved the tank.
        tankNotify: tankPushTo(db),
      });
      logger.info("hawks league", { text: r.text, failures: r.snapshot.failures.length, ideas: r.snapshot.ideas.length });
      // The day's trades the sweep covers (build B): their Fantrax check, and a push for one that touches an open offer.
      const trades = await finishSweep(db, { now: new Date(), sweptAt: new Date(r.snapshot.generatedAt), by: "nightly", rosters: r.snapshot.values, myTeamId: r.snapshot.myTeamId, notify: tradePush(db) });
      logger.info("hawks league trades", { trades });
      // After the night's rebuilds: the old copies of the kinds rebuilt whole each time (lib/prune.ts).
      const pruned = await prune(db);
      // The pickups plan on tonight's free-agent lists (no browser): offers through the autopilot, shadow at first.
      logger.info("hawks pickups", await runPickupPlan(db, "nightly"));
      return { text: r.text, pruned };
    } catch (e) {
      // The map waits a night. The failure goes into the run's heartbeat (`failed`), and the watchdog pushes it at its
      // next pass unless the plan run tells this kind itself (a missing cookie, a login bounce).
      logger.warn("hawks league failed", { error: (e as Error).message });
      // The prune is the whole database's (the baseball kinds, the heartbeats): a failed sweep does not skip it.
      await prune(db);
      return { failed: (e as Error).message, told: leagueFailureTold(e) };
    } finally {
      await close();
    }
  }
}
