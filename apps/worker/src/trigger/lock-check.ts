/**
 * The lock check (lib/lock-check.ts), booked by `daily-planner` 30 minutes before each kickoff slot it booked a T-90
 * for, and again 10 minutes before it (`final`, Nov 22 2026): one look at the week's newest lineup row, and a push
 * unless it is saved (the final one only for a lineup still waiting or approved but not saved). A delayed run, not a
 * schedule (the free plan's schedules fire up to an hour late, and this has to land before the lock).
 */
import { logger, task } from "@trigger.dev/sdk";
import { isPaused, openExceptions, openPostgres } from "@fa/db";
import { composeAlert } from "@fa/notify";
import { secondTapFor, yahooLinks } from "../lib/alerts";
import { T_MINUS_MINUTES, lockCheckReason } from "../lib/bookings";
import { cloudMode } from "../lib/cloud-browser";
import { env } from "../lib/env";
import { lineupAtLock, lockCheckNoticeId, lockCheckPush } from "../lib/lock-check";
import { databaseDown, push, pushDirect } from "../lib/push";
import { withHeartbeat } from "../lib/watchdog";
import { armYahooWake, yahooCloudCannot } from "../lib/yahoo-wake";

export interface LockCheckPayload {
  leagueId: string;
  myTeam: number;
  week: number;
  /** The kickoff the check is for (ISO) and its games ("CAR@GB"). */
  lockAt: string;
  slot: string;
  /** The final check, 10 minutes before the lock: speaks only for a lineup still waiting or approved but not saved. */
  final?: boolean;
  /** The booking's name (`lockCheckReason`); a check booked before Dec 22 2026 carries none and derives the same. */
  reason?: string;
}

export const lineupLockCheck = task({
  id: "lineup-lock-check",
  machine: "micro",
  retry: { maxAttempts: 2 },
  // A heartbeat after each check that returns (audit R-19): the watchdog tells Kyle when the reminder itself failed.
  run: async (payload: LockCheckPayload) =>
    withHeartbeat({ task: "lineup-lock-check", leagueId: payload.leagueId, reason: payload.reason ?? lockCheckReason(payload.slot, payload.final === true), databaseUrl: env.databaseUrl(), tz: env.timezone(), warn: (m, d) => logger.warn(m, d) }, () => runLockCheck(payload)),
});

async function runLockCheck(payload: LockCheckPayload) {
  {
    const { db, close } = openPostgres(env.databaseUrl());
    try {
      const now = new Date();
      const lockAt = new Date(payload.lockAt);
      // Started after the lock (a platform delay the run's expiry did not catch): the slot has locked, the buttons have
      // expired, and "1 minute to lock" would be false (audit R-21). Quiet; the lineup's own outcome pushes say the rest.
      if (now.getTime() >= lockAt.getTime()) {
        logger.warn("lock check started after the lock; nothing sent", { league: payload.leagueId, slot: payload.slot, lockAt: payload.lockAt });
        return { check: "locked", pushed: false };
      }
      // The T-90 ran 90 minutes before the lock; a few minutes' margin for a late start.
      const since = new Date(lockAt.getTime() - (T_MINUS_MINUTES + 10) * 60_000);
      let check: Awaited<ReturnType<typeof lineupAtLock>>;
      let blocking: Array<{ kind: string; message: string }>;
      try {
        // Kyle paused the lineups himself: nothing to warn about.
        if (await isPaused(db, payload.leagueId, "set_lineup")) return { check: "paused", pushed: false };
        check = await lineupAtLock(db, { leagueId: payload.leagueId, season: env.season(), week: payload.week, since });
        blocking = (await openExceptions(db, payload.leagueId)).map((e) => ({ kind: e.kind, message: e.message }));
      } catch (e) {
        // The database is unreachable: the check cannot say whether the lineup is saved, so Kyle hears that, on the
        // channels that need no database (audit, Dec 1 2026). No retry: the next check is minutes away.
        if (!databaseDown(e)) throw e;
        logger.error("lock check: database unreachable", { error: (e as Error).message });
        const clock = new Intl.DateTimeFormat("en-US", { timeZone: env.timezone(), hour: "numeric", minute: "2-digit" }).format(lockAt);
        const out = await pushDirect(`Week ${payload.week} lineup: could not be checked`, `The database is unreachable, so the lock check for ${payload.slot} (${clock} PT) could not see whether your lineup is saved. Check it on Yahoo yourself.`, { warn: (m, d) => logger.warn(m, d) });
        return { check: "database-down", pushed: out.delivered.length > 0 };
      }
      // Whether the cloud browser can save an Approve (audit X-02): the push says when nothing can, and its Approve
      // starts the cloud run at once. A read that fails leaves the push as it was.
      const cloud = cloudMode(process.env.YAHOO_CLOUD) === "run";
      const cloudCannot = cloud ? await yahooCloudCannot(db).catch(() => undefined) : undefined;
      const message = lockCheckPush(check, { week: payload.week, lockAt, slot: payload.slot, now, tz: env.timezone(), blocking, final: payload.final === true, cloud, ...(cloudCannot ? { cloudCannot } : {}) });
      logger.info("lock check", { league: payload.leagueId, final: payload.final === true, check: check.kind, blocking: blocking.length, push: message?.title });
      if (!message) return { check: check.kind, pushed: false };
      const platformUrl = (await yahooLinks(db, payload.leagueId, payload.myTeam).catch(() => undefined))?.team;
      const alert = composeAlert({
        title: message.title,
        body: message.body,
        ...(message.actionId ? { actionId: message.actionId } : {}),
        mode: message.mode,
        // A lineup: one tap (audit U-09), read from its type like every other Approve.
        secondTap: message.mode === "approve" && (await secondTapFor(db, [message.actionId])),
        ...(platformUrl ? { platformUrl } : {}),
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
        // Past the lock it says "minutes to lock" with expired buttons: never rung again after it (audit BUG-059).
        goodUntil: lockAt,
      };
      if (message.mode === "approve" && message.actionId) await armYahooWake(db, { actionIds: [message.actionId], expiresAt: lockAt, warn: (m, d) => logger.warn(m, d) });
      // One inbox row per booking (audit BUG-074): the platform's second attempt reuses the first's row and sends
      // nothing once it shows as sent, so the sweep never rings an attempt-1 row beside attempt 2's.
      const outcome = await push(db, notice, alert, { warn: (m, d) => logger.warn(m, d), noticeId: lockCheckNoticeId(payload) });
      return { check: check.kind, pushed: true, delivery: outcome.delivery, delivered: outcome.delivered };
    } finally {
      await close();
    }
  }
}
