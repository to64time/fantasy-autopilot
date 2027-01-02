/**
 * The NFL custom scans (Kyle, Oct 29 2026; docs/DASHBOARD.md step 6; lib/scans.ts). `scans-dispatch` runs every 15
 * minutes on the smallest machine and only reads the `scans` table; when a scan is due it starts `scans-run` for its
 * league, which builds a fresh plan from the latest roster read and the free feeds (no Yahoo visit, nothing in the
 * ledger), stores what each scan finds and pushes the new findings. 8 of the free plan's 10 schedules. Each pass also
 * sends the pushes the quiet hours held once 7 AM has come (`releaseHeld`), the fallback for the 7 AM `notify-release` run,
 * and runs the watchdog (`lib/watchdog.ts`: a booked run that did not finish is told), starts the planner again for an
 * NFL league unpaused after 4 AM (`lib/planner-retry.ts`), and starts Gwinnett's draft day board when it is due
 * (`lib/baseball-draft.ts`).
 */
import { idempotencyKeys, logger, schedules, task, tasks } from "@trigger.dev/sdk";
import { BROWSERLESS_BUDGET_KIND, DISPATCH_TASK, browserlessMonth, browserlessWarning, closeJobsStopped, openPostgres, ownLeaguePause, raiseException, readRegistry, stalePendingReads } from "@fa/db";
import { SOURCES, checkFreshness, describeStale, fetchText, parseCsv, parseGames, timedGames } from "@fa/ingest";
import { composeAlert } from "@fa/notify";
import { planWeek } from "@fa/planner";
import { upcomingWeek } from "../lib/bookings";
import { buildPlanInput } from "../lib/context";
import { env } from "../lib/env";
import { databaseDown, push, pushDirect, releaseHeld, sendEverywhere } from "../lib/push";
import { loadJobLeagues, planLeague } from "../lib/registry";
import { dueLeagues, runLeagueScans } from "../lib/scans";
import { recordHeartbeat, runWatchdog } from "../lib/watchdog";
import { APP_NO_PHONE, checkAppPhone } from "../lib/app-phone";
import { PLANNER_TASK, healPlanner, rebookUnpaused } from "../lib/planner-retry";
import { executorSweep, waitingMoves } from "../lib/executor-sweep";
import { EXECUTE_NOW_PRIORITY, HAWKS_EXECUTE_NOW } from "./hawks-daily";
import { BASEBALL_DRAFT_TASK, startBaseballDraftIfDue } from "../lib/baseball-draft";
import type { baseballDraft } from "./baseball-draft";

export const SCANS_RUN = "scans-run";

export const scansRun = task({
  id: SCANS_RUN,
  queue: { concurrencyLimit: 1 },
  retry: { maxAttempts: 2 },
  run: async (payload: { leagueId: string; scanIds: string[] }) => {
    const now = new Date();
    const { db, close } = openPostgres(env.databaseUrl());
    try {
      const entry = (await loadJobLeagues(db, { warn: (m, d) => logger.warn(m, d) })).find((l) => l.id === payload.leagueId);
      if (!entry) return { skipped: `league ${payload.leagueId} is not in the registry` };
      const name = (await readRegistry(db)).find((l) => l.id === payload.leagueId)?.name ?? payload.leagueId;
      const results = await runLeagueScans(db, payload.scanIds, {
        now,
        tz: env.timezone(),
        league: { id: entry.id, name, sport: entry.sport, teamNames: entry.teamNames },
        plan: async () => {
          const season = env.season();
          const schedule = await fetchText(SOURCES.nflverseSchedule.url({ season }), { cacheDir: env.rawDir(), cacheName: `nflverseSchedule-${season}.csv`, maxAgeMs: 6 * 3_600_000 });
          const week = upcomingWeek(timedGames(parseGames(parseCsv(schedule.text), season)), now);
          if (!week) throw new Error("no regular-season game left");
          const input = await buildPlanInput(db, planLeague(entry), week, now);
          const fresh = checkFreshness(input.inputAges, now);
          if (!fresh.ok) throw new Error(describeStale(fresh));
          return planWeek(input);
        },
        notify: async (p) => {
          const alert = composeAlert({
            title: p.title,
            body: p.body,
            mode: "info",
            platformUrl: `${env.approvalBaseUrl()}${p.path}`,
            approvalBaseUrl: env.approvalBaseUrl(),
            secret: env.approvalSecret(),
            expiresAt: new Date(now.getTime() + 86_400_000),
            ntfyTopic: env.ntfyTopic(),
          });
          alert.ntfy.tags = ["mag"];
          await push(db, { leagueId: payload.leagueId, group: "intel", kind: "scan", path: p.path }, alert, { warn: (m, d) => logger.warn(m, d) });
        },
        warn: (m, d) => logger.warn(m, d),
      });
      logger.info("scans", { league: payload.leagueId, results });
      return { results };
    } finally {
      await close();
    }
  },
});

export const scansDispatch = schedules.task({
  id: "scans-dispatch",
  cron: "*/15 * * * *",
  machine: "micro",
  retry: { maxAttempts: 1 },
  run: async () => {
    const now = new Date();
    const { db, close } = openPostgres(env.databaseUrl());
    try {
      // On its own: a scan row that will not parse or a Trigger.dev API error must not cost this pass its held-push
      // release and its watchdog below (audit, Dec 1 2026).
      let dbDown: string | undefined;
      let due: Awaited<ReturnType<typeof dueLeagues>> = [];
      try {
        due = await dueLeagues(db, now, env.timezone());
        for (const d of due) {
          // One run per league and slot, even if two dispatches see the same slot.
          const idempotencyKey = await idempotencyKeys.create(`scans|${d.leagueId}|${d.slot.toISOString()}`, { scope: "global" });
          await scansRun.trigger({ leagueId: d.leagueId, scanIds: d.scanIds }, { idempotencyKey });
        }
      } catch (e) {
        logger.error("scans not dispatched", { error: (e as Error).message });
        if (databaseDown(e)) dbDown = (e as Error).message;
      }
      if (due.length) logger.info("scans due", { due: due.map((d) => ({ league: d.leagueId, scans: d.scanIds.length, slot: d.slot.toISOString() })) });
      // The quiet hours' fallback: whatever they held and the 7 AM run (notify-release) did not send goes out here.
      const released = await releaseHeld(db, { now, topic: env.ntfyTopic(), send: (m, target) => sendEverywhere(db, m, target), warn: (m, d) => logger.warn(m, d) }).catch((e) => {
        logger.error("held pushes not released", { error: (e as Error).message });
        return { sent: 0, failed: 0 };
      });
      if (released.sent || released.failed) logger.info("held pushes released", released);
      // The watchdog (lib/watchdog.ts, audit BUG-080): a booked run that did not finish, a planner that did not run, a
      // night without the league map: one non-blocking exception and one push each.
      const watchdog = await runWatchdog(db, {
        now,
        tz: env.timezone(),
        warn: (m, d) => logger.warn(m, d),
        notify: (g) => {
          const alert = composeAlert({
            title: g.title,
            body: `${g.message}${g.detail ? `\n${g.detail}` : ""}\nOn the to-do until cleared.`,
            mode: "info",
            platformUrl: `${env.approvalBaseUrl()}/exceptions`,
            approvalBaseUrl: env.approvalBaseUrl(),
            secret: env.approvalSecret(),
            expiresAt: new Date(now.getTime() + 86_400_000),
            ntfyTopic: env.ntfyTopic(),
            // A system warning about any league (a Hawks run too), not a football alert (audit BUG-208).
            tags: ["warning"],
          });
          return push(db, { leagueId: g.leagueId, group: "warning", kind: "job-missed", path: "/exceptions", ...(g.dueBy ? { dueBy: g.dueBy } : {}) }, alert, { warn: (m, d) => logger.warn(m, d) });
        },
      }).catch((e: unknown) => {
        logger.error("watchdog pass failed", { error: (e as Error).message });
        if (databaseDown(e)) dbDown = (e as Error).message;
        return { gaps: 0, raised: 0 };
      });
      // The 4 AM planner heals itself (lib/planner-retry.ts, audit R-04): not run by 5:15 AM, or finished with a league's
      // bookings missing, it is started again from here every 30 minutes, six times a day at most; one push when the
      // day is whole again. Never fails the pass.
      try {
        const healed = await healPlanner(db, {
          now,
          tz: env.timezone(),
          warn: (m, d) => logger.warn(m, d),
          start: async (key) => {
            await tasks.trigger(PLANNER_TASK, {}, { idempotencyKey: await idempotencyKeys.create(key, { scope: "global" }) });
          },
          recovered: (r) => {
            const alert = composeAlert({
              title: "The planner recovered",
              // Runs whose time had passed and that nothing replaced are named (audit BUG-060), never "nothing to do".
              body: `The 4 AM planner ran again by itself (${r.tries} ${r.tries === 1 ? "try" : "tries"}) and finished clean: ${r.booked} run(s) booked for the rest of today. ${r.missed?.length ? `Already past and not run today: ${r.missed.join(", ")}. Check those lineups yourself.` : "Nothing for you to do."}`,
              mode: "info",
              platformUrl: `${env.approvalBaseUrl()}/system`,
              approvalBaseUrl: env.approvalBaseUrl(),
              secret: env.approvalSecret(),
              expiresAt: new Date(now.getTime() + 86_400_000),
              ntfyTopic: env.ntfyTopic(),
              tags: ["warning"],
            });
            return push(db, { leagueId: null, group: "warning", kind: "job-missed", path: "/system" }, alert, { warn: (m, d) => logger.warn(m, d) });
          },
        });
        if (healed.retry) logger.warn("started the planner again", { attempt: healed.attempt, why: healed.why });
      } catch (e) {
        logger.warn("planner self-heal not run", { error: (e as Error).message });
      }
      // An NFL league unpaused after the 4 AM planner skipped it (audit BUG-068): the planner runs again for today's runs.
      try {
        const rebooked = await rebookUnpaused(db, {
          now,
          tz: env.timezone(),
          paused: async (leagueId) => !!(await ownLeaguePause(db, leagueId)),
          start: async (key) => {
            await tasks.trigger(PLANNER_TASK, {}, { idempotencyKey: await idempotencyKeys.create(key, { scope: "global" }) });
          },
        });
        if (rebooked) logger.info("league unpaused since the planner: started it again for today's runs", rebooked);
      } catch (e) {
        logger.warn("unpaused leagues not re-booked", { error: (e as Error).message });
      }
      // The app with no phone signed up (audit BUG-028): one item on the to-do and one push (Slack) while it lasts,
      // since the site's "jobs have stopped" alarm rings the app's phones only. Never fails the pass.
      try {
        await checkAppPhone(db, {
          vapidSet: !!env.vapid(),
          warn: (m, d) => logger.warn(m, d),
          notify: (p) => {
            const alert = composeAlert({ title: p.title, body: p.body, mode: "info", platformUrl: `${env.approvalBaseUrl()}/devices`, approvalBaseUrl: env.approvalBaseUrl(), secret: env.approvalSecret(), expiresAt: new Date(now.getTime() + 86_400_000), ntfyTopic: env.ntfyTopic(), tags: ["warning"] });
            return push(db, { leagueId: null, group: "warning", kind: APP_NO_PHONE, path: "/devices" }, alert, { warn: (m, d) => logger.warn(m, d) });
          },
        });
      } catch (e) {
        logger.warn("app phones not checked", { error: (e as Error).message });
      }
      // The Browserless meter (audit R-05; `@fa/db` browserless-use.ts): one notice and one push when the month's use,
      // by the jobs' own count, passes 70%, and one at 90%. Never fails the pass.
      try {
        const warning = browserlessWarning(await browserlessMonth(db, now));
        if (warning) {
          // Any status since the month began: one Kyle cleared is not raised again for the same level.
          const raised = await raiseException(db, { kind: BROWSERLESS_BUDGET_KIND, message: warning.message, blocks: false, dedupeSince: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)) });
          if (raised.created) {
            const alert = composeAlert({ title: warning.title, body: warning.body, mode: "info", platformUrl: `${env.approvalBaseUrl()}/system`, approvalBaseUrl: env.approvalBaseUrl(), secret: env.approvalSecret(), expiresAt: new Date(now.getTime() + 86_400_000), ntfyTopic: env.ntfyTopic(), tags: ["warning"] });
            await push(db, { leagueId: null, group: "warning", kind: BROWSERLESS_BUDGET_KIND, path: "/system" }, alert, { warn: (m, d) => logger.warn(m, d) });
          }
        }
      } catch (e) {
        logger.warn("browserless meter not checked", { error: (e as Error).message });
      }
      // Approved Hawks and Gwinnett moves outside the executor's 9:00 AM-7:45 PM schedule (lib/executor-sweep.ts, audit
      // R-11): one whose own start failed is run from here after five minutes, instead of waiting for 9 AM (an early
      // tip-off's 8:30 lineup). The executor's ordinary pass; one start per quarter hour. Never fails the pass.
      try {
        const sweep = executorSweep(await waitingMoves(db), now, env.timezone());
        if (sweep) {
          await tasks.trigger(HAWKS_EXECUTE_NOW, { actionIds: sweep.actionIds }, { idempotencyKey: await idempotencyKeys.create(sweep.idempotencyKey, { scope: "global" }), priority: EXECUTE_NOW_PRIORITY });
          logger.info("started the Hawks executor for moves waiting outside its hours", { moves: sweep.actionIds.length });
        }
      } catch (e) {
        logger.warn("off-hours executor sweep not run", { error: (e as Error).message });
      }
      // Reads the site asked for whose start failed (no token, or Trigger.dev refused it): started from here at any
      // hour. Only the Hawks' executor pass did this, 9 AM-7:45 PM PT, so an evening "Read from FODS now" waited for the
      // morning (audit, Dec 1 2026). The same idempotency key as that pass: a read is never started twice.
      try {
        for (const r of await stalePendingReads(db, { now })) {
          await tasks.trigger("hawks-read", { requestId: r.id }, { idempotencyKey: await idempotencyKeys.create(`read-${r.id}`, { scope: "global" }) }).catch((e: unknown) => logger.warn("waiting read not started", { id: r.id, error: (e as Error).message }));
        }
      } catch (e) {
        logger.warn("waiting reads not checked", { error: (e as Error).message });
        if (databaseDown(e)) dbDown = (e as Error).message;
      }
      // Gwinnett's draft day board (lib/baseball-draft.ts; docs/BASEBALL-DRAFT-DAY.md): a live read of FODS's draft room
      // when one is due (open: hourly, every 15 minutes near Gwinnett's pick; closed: once an evening and after a
      // commissioner's Slack post about the draft), else the morning's build from the desk's read. Never fails the pass.
      try {
        const started = await startBaseballDraftIfDue(db, now, async (key, p) => tasks.trigger<typeof baseballDraft>(BASEBALL_DRAFT_TASK, p, { idempotencyKey: await idempotencyKeys.create(key, { scope: "global" }) }));
        if (started) logger.info("started the draft board", { key: started });
      } catch (e) {
        logger.warn("draft board not started", { error: (e as Error).message });
      }
      // The watchdog reads the database it would report on: with it unreachable nothing else can tell Kyle (audit,
      // Dec 1 2026). Once an hour while it lasts (the first pass of the hour), on the channels that need no database.
      if (dbDown && now.getUTCMinutes() < 15) {
        await pushDirect("The database is unreachable", `The jobs cannot read or write Supabase (${dbDown.slice(0, 120)}): plans, alerts and lineup saves are stopped until it is back. Check your lineups yourself; this repeats hourly while it lasts.`, { warn: (m, d) => logger.warn(m, d) });
      }
      // This pass's own heartbeat (audit R-03): the site, on Vercel, reads it, so something off Trigger.dev can say
      // "the jobs have stopped" (a red chip on every page, a push from the site's daily checks). Not with the
      // database down: there is nowhere to write it, and the push above has told him.
      if (!dbDown) await closeJobsStopped(db, now).catch((e: unknown) => logger.warn("jobs-stopped notices not closed", { error: (e as Error).message }));
      if (!dbDown) await recordHeartbeat(db, { task: DISPATCH_TASK, now, tz: env.timezone(), outcome: `${due.length} scan run(s) started, ${watchdog.gaps} gap(s)` }, { warn: (m, d) => logger.warn(m, d) });
      if (watchdog.gaps) logger.warn("watchdog", watchdog);
      return { due: due.length, released, watchdog };
    } finally {
      await close();
    }
  },
});
