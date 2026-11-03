/**
 * Approve → executor now. The cloud: the alerting job stores a single-use trigger token per move (`executor_wakeups`);
 * the approval endpoint takes the approved moves' tokens and starts their task. Taking is one UPDATE, so two taps on
 * the same move (ntfy and Slack) never take a token twice. Kyle's PC polls `approvedSinceLastPass` between passes.
 */
import { and, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import type { Db } from "./client";
import { actionEvents, actions, executorLeases, executorWakeups } from "./schema";

export interface Wakeup {
  actionId: string;
  taskId: string;
  token: string;
}

/** Store (or replace) the move's token. */
export async function saveWakeup(db: Db, input: Wakeup & { expiresAt: Date }): Promise<void> {
  const row = { actionId: input.actionId, taskId: input.taskId, token: input.token, expiresAt: input.expiresAt, usedAt: null };
  await db.insert(executorWakeups).values(row).onConflictDoUpdate({ target: executorWakeups.actionId, set: row });
}

/** The unused, unexpired tokens of these moves, marked used in the same statement (database clock unless `now`). */
export async function takeWakeups(db: Db, actionIds: readonly string[], opts: { now?: Date } = {}): Promise<Wakeup[]> {
  if (!actionIds.length) return [];
  const now = opts.now ? sql`${opts.now.toISOString()}::timestamptz` : sql`now()`;
  const rows = await db
    .update(executorWakeups)
    .set({ usedAt: now })
    .where(and(inArray(executorWakeups.actionId, [...actionIds]), isNull(executorWakeups.usedAt), gt(executorWakeups.expiresAt, now)))
    .returning();
  return rows.map((r) => ({ actionId: r.actionId, taskId: r.taskId, token: r.token }));
}

/**
 * For an executor that polls (Kyle's PC): is there a move approved after the league's latest executor pass that ran the
 * moves started, and still waiting? Database clock on both sides (`action_events.at`, the lease's `last_pass_at`), so a
 * PC clock that runs fast or slow neither misses a tap nor wakes twice. Only Kyle's approvals count (a status change into
 * `submitted` from another status), not the notes an executor writes on a held move. A read-only pass (the cloud's
 * roster read) leaves `last_pass_at` alone (`acquireLease` `runsMoves: false`), so a tap made just before it still wakes
 * the PC (audit BUG-049).
 */
export async function approvedSinceLastPass(db: Db, leagueId: string): Promise<boolean> {
  const rows = await db
    .select({ id: actionEvents.id })
    .from(actionEvents)
    .innerJoin(actions, eq(actions.id, actionEvents.actionId))
    .leftJoin(executorLeases, eq(executorLeases.leagueId, actions.leagueId))
    .where(
      and(
        eq(actions.leagueId, leagueId),
        eq(actions.status, "submitted"),
        eq(actionEvents.toStatus, "submitted"),
        sql`${actionEvents.fromStatus} is distinct from 'submitted'`,
        or(isNull(executorLeases.lastPassAt), gt(actionEvents.at, executorLeases.lastPassAt)),
      ),
    )
    .limit(1);
  return rows.length > 0;
}
