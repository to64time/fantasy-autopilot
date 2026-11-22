/**
 * The lock check (lib/lock-check.ts), booked by `daily-planner` 30 minutes before each kickoff slot it booked a T-90
 * for, and again 10 minutes before it (`final`, Nov 22 2026): one look at the week's newest lineup row, and a push
 * unless it is saved (the final one only for a lineup still waiting or approved but not saved). A delayed run, not a
 * schedule (the free plan's schedules fire up to an hour late, and this has to land before the lock).
 */
import { logger, task } from "@trigger.dev/sdk";
import { isPaused, openExceptions, openPostgres } from "@fa/db";
import { composeAlert } from "@fa/notify";
import { T_MINUS_MINUTES } from "../lib/bookings";
import { cloudMode } from "../lib/cloud-browser";
import { env } from "../lib/env";
import { lineupAtLock, lockCheckPush } from "../lib/lock-check";
import { push } from "../lib/push";

export interface LockCheckPayload {
  leagueId: string;
  myTeam: number;
  week: number;
  /** The kickoff the check is for (ISO) and its games ("CAR@GB"). */
  lockAt: string;
  slot: string;
  /** The final check, 10 minutes before the lock: speaks only for a lineup still waiting or approved but not saved. */
  final?: boolean;
}

export const lineupLockCheck = task({
  id: "lineup-lock-check",
  machine: "micro",
  retry: { maxAttempts: 2 },
  run: async (payload: LockCheckPayload) => {
    const { db, close } = openPostgres(env.databaseUrl());
    try {
      // Kyle paused the lineups himself: nothing to warn about.
      if (await isPaused(db, payload.leagueId, "set_lineup")) return { check: "paused", pushed: false };
      const now = new Date();
      const lockAt = new Date(payload.lockAt);
      // The T-90 ran 90 minutes before the lock; a few minutes' margin for a late start.
      const since = new Date(lockAt.getTime() - (T_MINUS_MINUTES + 10) * 60_000);
      const check = await lineupAtLock(db, { leagueId: payload.leagueId, season: env.season(), week: payload.week, since });
      const blocking = (await openExceptions(db, payload.leagueId)).map((e) => ({ kind: e.kind, message: e.message }));
      const message = lockCheckPush(check, { week: payload.week, lockAt, slot: payload.slot, now, tz: env.timezone(), blocking, final: payload.final === true, cloud: cloudMode(process.env.YAHOO_CLOUD) === "run" });
      logger.info("lock check", { league: payload.leagueId, final: payload.final === true, check: check.kind, blocking: blocking.length, push: message?.title });
      if (!message) return { check: check.kind, pushed: false };
      const alert = composeAlert({
        title: message.title,
        body: message.body,
        ...(message.actionId ? { actionId: message.actionId } : {}),
        mode: message.mode,
        platformUrl: `https://football.fantasysports.yahoo.com/f1/751011/${payload.myTeam}`,
        approvalBaseUrl: env.approvalBaseUrl(),
        secret: env.approvalSecret(),
        // The buttons are good until the lock; after it Yahoo would refuse the locked slots anyway.
        expiresAt: lockAt,
        ntfyTopic: env.ntfyTopic(),
        priority: 5,
      });
      const notice = {
        leagueId: payload.leagueId,
        group: message.mode === "approve" ? ("decision" as const) : ("warning" as const),
        kind: `lock-check-${payload.final ? "final-" : ""}${check.kind}`,
        path: message.actionId ? `/l/${payload.leagueId}/activity/${message.actionId}` : "/",
        ...(message.actionId ? { actionId: message.actionId } : {}),
        dueBy: lockAt,
      };
      const outcome = await push(db, notice, alert, { warn: (m, d) => logger.warn(m, d) });
      return { check: check.kind, pushed: true, delivery: outcome.delivery, delivered: outcome.delivered };
    } finally {
      await close();
    }
  },
});
