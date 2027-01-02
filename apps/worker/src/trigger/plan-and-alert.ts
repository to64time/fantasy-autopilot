/**
 * The core job: build the plan for a league and week, record it, and alert Kyle.
 * Observe mode: record only. Recommend mode (live since Kyle's Oct 14 decision): record + one-tap alert, or, for a move
 * whose level in force is `auto` (HypeSeason lineups once the first lineup save is confirmed, Kyle Oct 27), the row
 * submitted by the planner and a push saying so.
 */
import { idempotencyKeys, task, tasks, logger } from "@trigger.dev/sdk";
import { type ActionType, needsSecondTap } from "@fa/core";
import { type Db, type LeagueSettings, leagues, openPostgres, isLeaguePaused, isPaused, openExceptions, raiseException, settingsInForce, transition } from "@fa/db";
import { eq } from "drizzle-orm";
import { checkFreshness, describeStale } from "@fa/ingest";
import { composeAlert } from "@fa/notify";
import { type RecordedPlan, describePickups, describePlan, pickupIntents, planWeek, recordPlan, stampAlertedRows } from "@fa/planner";
import { autoMoves, clearStale, heldPush, holdOnStale, splitByPolicy, yahooLinks } from "../lib/alerts";
import { autoSaveLine, executorLastPass, submitAutoMoves } from "../lib/auto";
import { buildPlanInput, latestWaiverPriority, type LeagueConfig } from "../lib/context";
import { env } from "../lib/env";
import { type PushNotice, push } from "../lib/push";
import { cloudMode, cloudPermits } from "../lib/cloud-browser";
import { inactivesFollowUp, isLateCheck } from "../lib/inactives";
import type { yahooCloud } from "./yahoo-cloud";
import { armYahooWake } from "../lib/yahoo-wake";
import { withHeartbeat } from "../lib/watchdog";

export interface PlanJobPayload {
  league: LeagueConfig;
  week: number;
  mode: "observe" | "recommend";
  /** Why this run fired, shown in the alert title: "Sunday 8:30 plan", "T-90 BUF@LA"... */
  reason: string;
  /** "waivers": the evening-before-claims run; only pickups are alerted, with the waiver priority. Default: the lineup. */
  focus?: "lineup" | "waivers";
  /**
   * The kickoff this run is the check before (a T-90, or the Sunday plan standing in for one), ISO: its decision and
   * warnings are due then, so one made before a 6:30 AM PT kickoff rings through the quiet hours (audit BUG-085).
   */
  lockAt?: string;
}

/** When a push from this run must be seen by: the kickoff when the run is a check before one, else `fallback`. */
export function dueByOf(payload: Pick<PlanJobPayload, "lockAt">, fallback?: Date): Date | undefined {
  const lock = payload.lockAt ? new Date(payload.lockAt) : undefined;
  if (lock && !Number.isNaN(lock.getTime())) return fallback && fallback < lock ? fallback : lock;
  return fallback;
}

export const planAndAlert = task({
  id: "plan-and-alert",
  // The heartbeat after each run that returns is the watchdog's (lib/watchdog.ts, audit BUG-080): a booked run that throws
  // or never starts is told.
  run: async (payload: PlanJobPayload) =>
    withHeartbeat({ task: "plan-and-alert", leagueId: payload.league.id, reason: payload.reason, databaseUrl: env.databaseUrl(), tz: env.timezone(), warn: (m, d) => logger.warn(m, d) }, () => planAndAlertRun(payload)),
});

async function planAndAlertRun(payload: PlanJobPayload) {
  const { db, close } = openPostgres(env.databaseUrl());
  try {
    // A pause on the whole league (or a global one) stops the run; a pause on one move type only holds that type's
    // moves below (audit BUG-055: pausing lineups used to stop the waiver-claims alert too).
    if (await isLeaguePaused(db, payload.league.id)) {
      logger.warn("paused; nothing proposed", { league: payload.league.id });
      return { skipped: "paused" };
    }
    const blocking = await openExceptions(db, payload.league.id);
    if (blocking.length) {
      logger.warn("open exceptions block automation", { count: blocking.length, kinds: blocking.map((e) => e.kind) });
      if (payload.mode !== "observe") {
        // Never silently (Oct 29 2026: a held league proposed nothing and nobody knew): Kyle hears it at every run it holds.
        const held = heldPush(payload.league.id, payload.reason, blocking);
        await push(db, { leagueId: payload.league.id, group: "warning", kind: "plan-held", path: "/exceptions", ...(payload.lockAt ? { dueBy: dueByOf(payload) } : {}) }, { ntfy: { topic: env.ntfyTopic(), title: held.title, body: held.body, priority: 4, tags: ["warning"] } }, { warn: (m, d) => logger.warn(m, d) }).catch((e) =>
          logger.error("held push failed", { message: (e as Error).message }),
        );
        return { skipped: "exceptions", kinds: blocking.map((e) => e.kind) };
      }
    }
    const now = new Date();
    const input = await buildPlanInput(db, payload.league, payload.week, now);
    // A rank page for another week holds a lineup run (audit D-07). The waiver run goes ahead and says so: early in
    // the week the page can still be last week's, and its pickups are valued on the rest of the season.
    const otherWeek = payload.focus === "waivers" ? input.inputAges.find((a) => a.otherPeriod)?.otherPeriod : undefined;
    const fresh = checkFreshness(input.inputAges, now, { period: payload.focus !== "waivers" });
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
        ...(input.rosterImport ? { roster: { periodKey: input.rosterImport.periodKey, season: input.period.season } } : {}),
        send: (p) => push(db, { leagueId: payload.league.id, group: "warning", kind: "plan-stale", path: "/exceptions", ...(payload.lockAt ? { dueBy: dueByOf(payload) } : {}) }, { ntfy: { topic: env.ntfyTopic(), title: p.title, body: p.body, priority: 4, tags: ["warning"] } }, { warn: (m, d) => logger.warn(m, d) }),
        warn: (m, d) => logger.error(m, d),
      });
      logger.error("stale inputs: holding", { message: describeStale(fresh), pushed: held.pushed });
      return { skipped: "stale-data", message: held.message };
    }
    await clearStale(db, payload.league.id, now);
    const plan = planWeek(input);
    // The roster read the plan stands on: a move that may already be on Yahoo is proposed again only from a newer read
    // (audit BUG-004, `planReopenRule`).
    const recorded = await recordPlan(db, plan, { mode: payload.mode, rosterReadAt: input.rosterImport?.fetchedAt });
    const waivers = payload.focus === "waivers";
    const picks = pickupIntents(plan);
    const planText = waivers ? describePickups(plan, { waiverPriority: await latestWaiverPriority(db, payload.league.id, payload.league.myTeam), clearDays: input.ruleset.waivers.clearDays }) : describePlan(plan);
    const text = otherWeek ? `${planText}\nNote: this week's rank page is still another week's (${otherWeek}); this week's numbers lean on it.` : planText;
    logger.info(waivers ? "waiver run" : "plan", { text, intents: plan.intents.length, pickups: picks.length, mode: payload.mode });
    const alertable = waivers ? picks : plan.intents;
    const { rows: alertedActions, paused } = await rowsToAlert(db, payload.league.id, recorded.actions, alertable);
    if (paused.length) logger.warn("paused move types: recorded, not alerted", { types: paused });
    // A T-90 run is the late-scratch check: it alerts only when it found something Kyle has not been alerted about.
    // The scheduled plan and the waiver run always alert.
    const lateCheck = isLateCheck(payload.reason);
    const shouldAlert = shouldAlertRun(payload.mode, lateCheck, alertedActions);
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
      // A move that needs Kyle's own approval whatever the ladder says (a valuable player's drop, a trade) is never
      // submitted by the planner: it gets the Approve alert instead, since the executor would only refuse it.
      const auto = autoMoves(alertedActions.filter(mayAutoSubmit), settings);
      const groups = splitByPolicy(alertedActions.filter((a) => !auto.includes(a)), settings);
      const title = waivers ? `Waiver claims tonight: ${picks.length} pickup${picks.length > 1 ? "s" : ""}` : `${payload.reason}: ${plan.intents.length} move${plan.intents.length > 1 ? "s" : ""}`;
      const links = await yahooLinks(db, payload.league.id, payload.league.myTeam).catch(() => undefined);
      const platformUrl = waivers ? links?.players : links?.team;
      const kind = waivers ? "nfl-waivers" : "nfl-plan";
      const send = async (alert: ReturnType<typeof composeAlert>, notice: Omit<PushNotice, "leagueId" | "kind">, onFail: (error: string) => Promise<unknown>) => {
        try {
          await push(db, { leagueId: payload.league.id, kind, ...notice }, alert, { warn: (m, d) => logger.warn(m, d) });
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
        await send(alert, { group: "outcome", path: `/l/${payload.league.id}/activity` }, (error) =>
          // Informational: the moves run anyway, so a missed push must not stop automation.
          raiseException(db, { leagueId: payload.league.id, kind: "alert-failed", message: `${title}: the push for ${submitted.length} automatic move(s) could not be sent (${error}); the Activity page shows them.`, blocks: false }),
        );
      }
      for (const g of groups) {
        // The rows move first, so a tap that arrives before the second channel is posted still finds them. Only rows
        // that wait on Kyle with this alert's buttons go in it: never one that ended or was already approved (audit
        // BUG-004: those answered every tap with "already handled").
        const ready = await readyForAlert(db, g.actions, g.mode, payload.reason);
        if (!ready.length) {
          logger.info("nothing in this group waits on Kyle; no alert", { mode: g.mode, ids: g.actions.map((a) => a.id) });
          continue;
        }
        const alert = composeAlert({
          title: split ? `${title} (${g.mode === "approve" ? "approve to run" : "by hand"})` : title,
          body: text,
          actionId: ready[0]!.id,
          actionIds: ready.map((a) => a.id),
          mode: g.mode,
          // A drop or a trade answer asks "Yes, send it" on its Approve; a lineup stays one tap (audit U-09).
          secondTap: g.mode === "approve" && ready.some((a) => needsSecondTap(a.type)),
          ...alertFields,
        });
        // Kyle could not be reached: the rows are waiting on him and nobody knows. An exception puts it on the site; it
        // never blocks (Oct 29 2026: the Week 8 T-90's held the league, so nothing after it would have run or saved).
        // A decision: its buttons expire with the alert, so one made in the quiet hours that would expire first still rings.
        // An Approve starts the cloud run at once when the cloud saves the moves (lib/yahoo-wake.ts, audit X-02).
        if (g.mode === "approve") await armYahooWake(db, { actionIds: ready.map((a) => a.id), expiresAt: alertFields.expiresAt, warn: (m, d) => logger.warn(m, d) });
        // Past its buttons' expiry the push is dead buttons: the sweep never rings it again after that (audit BUG-059).
        const decision = { group: "decision" as const, actionId: ready[0]!.id, path: `/l/${payload.league.id}/activity/${ready[0]!.id}`, dueBy: dueByOf(payload, alertFields.expiresAt), goodUntil: alertFields.expiresAt };
        await send(alert, decision, (error) => raiseException(db, { leagueId: payload.league.id, kind: "alert-failed", message: `${title}: the alert could not be sent (${error}); ${ready.length} move(s) are waiting on the site's to-do.`, blocks: false }));
      }
    }
    // The inactives check (lib/inactives.ts, audit D-01): a T-90 whose slot starts a Questionable player says so, and
    // books one more Yahoo read and plan run before the kickoff when the cloud browser may read. A failure here never
    // fails the run: the plan and its alerts above are already out.
    let inactivesCheck: string | undefined;
    if (payload.mode === "recommend" && !waivers) {
      const followInput = { reason: payload.reason, lockAt: payload.lockAt, now, tz: env.timezone(), leagueId: payload.league.id, questionable: plan.questionable ?? [], cloudRead: cloudPermits(cloudMode(process.env.YAHOO_CLOUD), "read") };
      const follow = inactivesFollowUp(followInput);
      if (follow) {
        let booked = false;
        try {
          if (follow.plan && follow.read) {
            await tasks.trigger<typeof yahooCloud>("yahoo-cloud", { leagueId: payload.league.id, mode: "read", week: payload.week, reason: follow.read.reason }, { ...(follow.read.at > now ? { delay: follow.read.at } : {}), idempotencyKey: await idempotencyKeys.create(follow.read.idempotencyKey, { scope: "global" }) });
            await planAndAlert.trigger({ ...payload, reason: follow.plan.reason }, { delay: follow.plan.at, idempotencyKey: await idempotencyKeys.create(follow.plan.idempotencyKey, { scope: "global" }) });
            booked = true;
            inactivesCheck = follow.plan.at.toISOString();
          }
        } catch (e) {
          logger.error("inactives check not booked", { message: (e as Error).message });
        }
        // The push promises the second run only when it was booked.
        const said = booked || !follow.plan ? follow.push : inactivesFollowUp({ ...followInput, bookingFailed: true })!.push;
        await push(db, { leagueId: payload.league.id, group: "warning", kind: "nfl-questionable", path: `/l/${payload.league.id}/lineup`, dueBy: dueByOf(payload), ...(payload.lockAt ? { goodUntil: dueByOf(payload) } : {}) }, { ntfy: { topic: env.ntfyTopic(), title: said.title, body: said.body, priority: 4, tags: ["warning"] } }, { warn: (m, d) => logger.warn(m, d) }).catch((e) =>
          logger.error("questionable push failed", { message: (e as Error).message }),
        );
      }
    }
    return { snapshotId: recorded.snapshotId, actions: recorded.actions, winProbability: plan.winProbability, alerted: shouldAlert, ...(inactivesCheck ? { inactivesCheck } : {}), ...(paused.length ? { paused } : {}) };
  } finally {
    await close();
  }
}

type RecordedRow = RecordedPlan["actions"][number];

/**
 * The rows a run alerts: its alertable intents' rows (the pickups only, on the waiver run), less the move types paused
 * for the league. A paused type's moves are still recorded and wait `proposed` until the pause is cleared, when the
 * next run alerts them (audit BUG-055: a pause used to be checked once, for `set_lineup`, for the whole run).
 */
export async function rowsToAlert(db: Db, leagueId: string, recorded: readonly RecordedRow[], alertable: ReadonlyArray<{ summary: string }>): Promise<{ rows: RecordedRow[]; paused: string[] }> {
  const rows: RecordedRow[] = [];
  const paused = new Set<string>();
  for (const a of recorded) {
    if (!alertable.some((p) => p.summary === a.summary)) continue;
    if (await isPaused(db, leagueId, a.type as ActionType)) {
      paused.add(a.type);
      continue;
    }
    rows.push(a);
  }
  return { rows, paused: [...paused] };
}

/**
 * Whether a run alerts: recommend mode with something to alert. A T-90 run (the late-scratch check) alerts only when it
 * has something Kyle has not been alerted about: a row it recorded now (a new move, or a new revision of one that ended)
 * or a row still `proposed` (recorded by the waiver run, which alerts pickups only, or by a run that stopped before its
 * alert went out; audit BUG-022).
 */
export function shouldAlertRun(mode: "observe" | "recommend", lateCheck: boolean, rows: ReadonlyArray<Pick<RecordedRow, "created" | "status">>): boolean {
  if (mode !== "recommend" || rows.length === 0) return false;
  return !lateCheck || rows.some((a) => a.created || a.status === "proposed");
}

/** A move the planner may submit itself at level `auto`: never one that needs Kyle's own approval (a valuable drop, a trade). */
export function mayAutoSubmit(a: Pick<RecordedRow, "type" | "approval">): boolean {
  return !a.approval && a.type !== "trade_propose" && a.type !== "trade_respond";
}

/**
 * Move a group's rows to where they wait (`awaiting_approval` for Approve / Reject, `alerted` for Done / Skip) and return
 * the ones the alert may carry: those just moved, and those already waiting there from an earlier alert (re-alerted with
 * fresh buttons). A by-hand group also takes a row left waiting for Approve once its type left the ladder. Never a row
 * that ended, was approved already, or waits with other buttons: its buttons would be dead (audit BUG-004).
 */
export async function readyForAlert<A extends { id: string }>(db: Db, actions: readonly A[], mode: "approve" | "manual", note: string): Promise<A[]> {
  const to = mode === "approve" ? "awaiting_approval" : "alerted";
  const ready: A[] = [];
  for (const a of actions) {
    const t = await transition(db, { actionId: a.id, from: "proposed", to, actor: "notifier", note });
    if (t.ok) {
      ready.push(a);
      continue;
    }
    if (t.reason !== "status-mismatch") continue;
    if (t.current === to) ready.push(a);
    else if (mode === "manual" && t.current === "awaiting_approval") {
      const m = await transition(db, { actionId: a.id, from: "awaiting_approval", to: "alerted", actor: "notifier", note: `${note}: no longer on the ladder, by hand` });
      if (m.ok) ready.push(a);
    }
  }
  return ready;
}

