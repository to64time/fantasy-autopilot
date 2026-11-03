/**
 * The core job: build the plan for a league and week, record it, and alert Kyle.
 * Observe mode: record only. Recommend mode (live since Kyle's Oct 14 decision): record + one-tap alert, or, for a move
 * whose level in force is `auto` (HypeSeason lineups once the first lineup save is confirmed, Kyle Oct 27), the row
 * submitted by the planner and a push saying so.
 */
import { task, logger } from "@trigger.dev/sdk";
import { type LeagueSettings, leagues, openPostgres, isPaused, openExceptions, raiseException, settingsInForce, transition } from "@fa/db";
import { eq } from "drizzle-orm";
import { checkFreshness, describeStale } from "@fa/ingest";
import { composeAlert } from "@fa/notify";
import { describePickups, describePlan, pickupIntents, planWeek, recordPlan, stampAlertedRows } from "@fa/planner";
import { autoMoves, clearStale, heldPush, holdOnStale, splitByPolicy } from "../lib/alerts";
import { autoSaveLine, executorLastPass, submitAutoMoves } from "../lib/auto";
import { buildPlanInput, latestWaiverPriority, type LeagueConfig } from "../lib/context";
import { env } from "../lib/env";
import { push } from "../lib/push";
import { cloudMode } from "../lib/cloud-browser";

export interface PlanJobPayload {
  league: LeagueConfig;
  week: number;
  mode: "observe" | "recommend";
  /** Why this run fired, shown in the alert title: "Sunday 8:30 plan", "T-90 BUF@LA"... */
  reason: string;
  /** "waivers": the evening-before-claims run; only pickups are alerted, with the waiver priority. Default: the lineup. */
  focus?: "lineup" | "waivers";
}

export const planAndAlert = task({
  id: "plan-and-alert",
  run: async (payload: PlanJobPayload) => {
    const { db, close } = openPostgres(env.databaseUrl());
    try {
      if (await isPaused(db, payload.league.id, "set_lineup")) {
        logger.warn("paused; nothing proposed", { league: payload.league.id });
        return { skipped: "paused" };
      }
      const blocking = await openExceptions(db, payload.league.id);
      if (blocking.length) {
        logger.warn("open exceptions block automation", { count: blocking.length, kinds: blocking.map((e) => e.kind) });
        if (payload.mode !== "observe") {
          // Never silently (Oct 29 2026: a held league proposed nothing and nobody knew): Kyle hears it at every run it holds.
          const held = heldPush(payload.league.id, payload.reason, blocking);
          await push({ ntfy: { topic: env.ntfyTopic(), title: held.title, body: held.body, priority: 4, tags: ["warning"] } }, { warn: (m, d) => logger.warn(m, d) }).catch((e) =>
            logger.error("held push failed", { message: (e as Error).message }),
          );
          return { skipped: "exceptions", kinds: blocking.map((e) => e.kind) };
        }
      }
      const now = new Date();
      const input = await buildPlanInput(db, payload.league, payload.week, now);
      const fresh = checkFreshness(input.inputAges, now);
      if (!fresh.ok) {
        // The ages are the data's own now (lib/context.ts), so this can fire. The run holds and Kyle hears it at every run
        // it holds; the exception is informational, since a blocking one (its `blocks` scope is ignored by
        // openExceptions) held the whole league, silently, even after the data was fresh again (audit BUG-023).
        const held = await holdOnStale(db, {
          leagueId: payload.league.id,
          reason: payload.reason,
          mode: payload.mode,
          fresh,
          tz: env.timezone(),
          send: (p) => push({ ntfy: { topic: env.ntfyTopic(), title: p.title, body: p.body, priority: 4, tags: ["warning"] } }, { warn: (m, d) => logger.warn(m, d) }),
          warn: (m, d) => logger.error(m, d),
        });
        logger.error("stale inputs: holding", { message: describeStale(fresh), pushed: held.pushed });
        return { skipped: "stale-data", message: held.message };
      }
      await clearStale(db, payload.league.id, now);
      const plan = planWeek(input);
      const recorded = await recordPlan(db, plan, { mode: payload.mode });
      const waivers = payload.focus === "waivers";
      const picks = pickupIntents(plan);
      const text = waivers ? describePickups(plan, { waiverPriority: await latestWaiverPriority(db, payload.league.id, payload.league.myTeam), clearDays: input.ruleset.waivers.clearDays }) : describePlan(plan);
      logger.info(waivers ? "waiver run" : "plan", { text, intents: plan.intents.length, pickups: picks.length, mode: payload.mode });
      const alertable = waivers ? picks : plan.intents;
      const alertedActions = recorded.actions.filter((a) => alertable.some((p) => p.summary === a.summary));
      // A T-90 run is the late-scratch check: it alerts only when it found something new. The scheduled plan
      // and the waiver run always alert.
      const lateCheck = payload.reason.startsWith("T-90");
      const shouldAlert = payload.mode === "recommend" && alertedActions.length > 0 && (!lateCheck || alertedActions.some((a) => a.created));
      if (shouldAlert) {
        // A row an earlier plan recorded (the same move) now carries this plan: its summary, and the roster read the
        // executor merges against, are the ones this alert shows (audit BUG-002).
        await stampAlertedRows(db, plan, recorded, alertedActions.map((a) => a.id));
        // Three kinds of move, by the league's ladder in force (leagues.settings.automation, with the after-first-save
        // levels once a lineup save is confirmed: settingsInForce): a move at `auto` is submitted by the planner and
        // pushed as information; one the executor may run after Approve gets Approve / Reject and waits in
        // `awaiting_approval` (Approve -> submitted -> the executor); one the ladder does not allow gets Open Yahoo /
        // Done / Skip and waits in `alerted` (Done -> reported_done).
        const [row] = await db.select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, payload.league.id));
        const { settings } = await settingsInForce(db, payload.league.id, (row?.settings ?? {}) as LeagueSettings);
        const auto = autoMoves(alertedActions, settings);
        const groups = splitByPolicy(alertedActions.filter((a) => !auto.includes(a)), settings);
        const title = waivers ? `Waiver claims tonight: ${picks.length} pickup${picks.length > 1 ? "s" : ""}` : `${payload.reason}: ${plan.intents.length} move${plan.intents.length > 1 ? "s" : ""}`;
        const platformUrl = waivers ? "https://football.fantasysports.yahoo.com/f1/751011/players?status=A" : `https://football.fantasysports.yahoo.com/f1/751011/${payload.league.myTeam}`;
        const send = async (alert: ReturnType<typeof composeAlert>, onFail: (error: string) => Promise<unknown>) => {
          try {
            await push(alert, { warn: (m, d) => logger.warn(m, d) });
          } catch (e) {
            await onFail((e as Error).message);
            logger.error("alert failed", { message: (e as Error).message });
          }
        };
        const alertFields = { platformUrl, approvalBaseUrl: env.approvalBaseUrl(), secret: env.approvalSecret(), expiresAt: new Date(now.getTime() + 6 * 3_600_000), ntfyTopic: env.ntfyTopic() };
        const submitted = await submitAutoMoves(db, auto, { leagueId: payload.league.id, periodKey: plan.periodKey, reason: payload.reason });
        const split = groups.length + (submitted.length ? 1 : 0) > 1;
        if (submitted.length) {
          // No tap needed: the push says what is being saved and whether an executor is around to save it.
          const line = autoSaveLine(await executorLastPass(db, payload.league.id), now, { cloud: cloudMode(process.env.YAHOO_CLOUD) === "run" });
          const alert = composeAlert({ title: `${title} (saving automatically)`, body: `${text}\n\n${line}`, mode: "info", ...alertFields });
          await send(alert, (error) =>
            // Informational: the moves run anyway, so a missed push must not stop automation.
            raiseException(db, { leagueId: payload.league.id, kind: "alert-failed", message: `${title}: the push for ${submitted.length} automatic move(s) could not be sent (${error}); the Activity page shows them.`, blocks: false }),
          );
        }
        for (const g of groups) {
          // The rows move first, so a tap that arrives before the second channel is posted still finds them.
          for (const a of g.actions) await transition(db, { actionId: a.id, from: "proposed", to: g.mode === "approve" ? "awaiting_approval" : "alerted", actor: "notifier", note: payload.reason });
          const alert = composeAlert({
            title: split ? `${title} (${g.mode === "approve" ? "approve to run" : "by hand"})` : title,
            body: text,
            actionId: g.actions[0]!.id,
            actionIds: g.actions.map((a) => a.id),
            mode: g.mode,
            ...alertFields,
          });
          // Kyle could not be reached: the rows are waiting on him and nobody knows. An exception puts it on the site; it
          // never blocks (Oct 29 2026: the Week 8 T-90's held the league, so nothing after it would have run or saved).
          await send(alert, (error) => raiseException(db, { leagueId: payload.league.id, kind: "alert-failed", message: `${title}: the alert could not be sent (${error}); ${g.actions.length} move(s) are waiting on the site's to-do.`, blocks: false }));
        }
      }
      return { snapshotId: recorded.snapshotId, actions: recorded.actions, winProbability: plan.winProbability, alerted: shouldAlert };
    } finally {
      await close();
    }
  },
});

