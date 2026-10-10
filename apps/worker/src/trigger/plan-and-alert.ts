/**
 * The core job: build the plan for a league and week, record it, and alert Kyle.
 * Observation mode (Week 6): record only. Recommend mode (Week 7+): record + one-tap alert.
 */
import { task, logger } from "@trigger.dev/sdk";
import { openPostgres, isPaused, openExceptions, raiseException } from "@fa/db";
import { checkFreshness, describeStale } from "@fa/ingest";
import { composeAlert, postSlackMessage, sendNtfy } from "@fa/notify";
import { describePickups, describePlan, pickupIntents, planWeek, recordPlan } from "@fa/planner";
import { buildPlanInput, latestWaiverPriority, type LeagueConfig } from "../lib/context";
import { env } from "../lib/env";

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
        if (payload.mode !== "observe") return { skipped: "exceptions", kinds: blocking.map((e) => e.kind) };
      }
      const now = new Date();
      const input = await buildPlanInput(db, payload.league, payload.week, now);
      const fresh = checkFreshness(input.inputAges, now);
      if (!fresh.ok) {
        const message = describeStale(fresh);
        await raiseException(db, { leagueId: payload.league.id, kind: "stale-data", message, blocks: { actionTypes: ["set_lineup", "add", "add_drop"], week: payload.week } });
        logger.error("stale inputs: holding", { message });
        return { skipped: "stale-data", message };
      }
      const plan = planWeek(input);
      const recorded = await recordPlan(db, plan, { mode: payload.mode });
      const waivers = payload.focus === "waivers";
      const picks = pickupIntents(plan);
      const text = waivers ? describePickups(plan, { waiverPriority: await latestWaiverPriority(db, payload.league.id, payload.league.myTeam), clearDays: input.ruleset.waivers.clearDays }) : describePlan(plan);
      logger.info(waivers ? "waiver run" : "plan", { text, intents: plan.intents.length, pickups: picks.length, mode: payload.mode });
      const alertable = waivers ? picks : plan.intents;
      if (payload.mode === "recommend" && alertable.length) {
        const first = waivers ? recorded.actions.find((a) => picks.some((p) => p.summary === a.summary)) ?? recorded.actions[0]! : recorded.actions[0]!;
        const alert = composeAlert({
          title: waivers ? `Waiver claims tonight: ${picks.length} pickup${picks.length > 1 ? "s" : ""}` : `${payload.reason}: ${plan.intents.length} move${plan.intents.length > 1 ? "s" : ""}`,
          body: text,
          actionId: first.id,
          mode: "manual",
          platformUrl: waivers ? "https://football.fantasysports.yahoo.com/f1/751011/players?status=A" : `https://football.fantasysports.yahoo.com/f1/751011/${payload.league.myTeam}`,
          approvalBaseUrl: env.approvalBaseUrl(),
          secret: env.approvalSecret(),
          expiresAt: new Date(now.getTime() + 6 * 3_600_000),
          ntfyTopic: env.ntfyTopic(),
        });
        await sendNtfy(env.ntfyServer(), alert.ntfy);
        const token = env.slackBotToken();
        const channel = env.slackChannel();
        if (token && channel) await postSlackMessage(token, channel, alert.slack.text, alert.slack.blocks);
      }
      return { snapshotId: recorded.snapshotId, actions: recorded.actions, winProbability: plan.winProbability };
    } finally {
      await close();
    }
  },
});
