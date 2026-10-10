/**
 * The action ledger: record an intended move once, move it through its lifecycle safely.
 *
 * Guarantees:
 *  - recordIntent is idempotent: the same move (same idempotency key) returns the existing row.
 *  - transition only moves a row from the status the caller expects, and only along ACTION_TRANSITIONS.
 *    Two racing callers get one winner; the loser learns the current status and does nothing.
 *  - every change appends an action_events row in the same transaction.
 */
import {
  ACTION_TRANSITIONS,
  type ActionStatus,
  type ActionType,
  type Period,
  idempotencyKey,
  periodKey,
} from "@fa/core";
import { and, eq, isNull, or } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { Db } from "./client";
import { type Action, type ActionProvenance, actionEvents, actions, pauses } from "./schema";

export interface IntentInput {
  leagueId: string;
  period: Period;
  type: ActionType;
  payload: unknown;
  /** Who proposed it: "planner", "kyle", "reconciler"... */
  actor: string;
  explanation?: unknown;
  provenance?: ActionProvenance;
  planId?: string;
  approvalExpiresAt?: Date;
  note?: string;
}

export interface RecordResult {
  action: Action;
  /** False when the move was already in the ledger; the existing row is returned unchanged. */
  created: boolean;
}

export function isAllowedTransition(from: ActionStatus, to: ActionStatus): boolean {
  return ACTION_TRANSITIONS[from].includes(to);
}

/** Record an intended move. A duplicate (same league, period, type and contents) returns the existing row. */
export async function recordIntent(db: Db, input: IntentInput): Promise<RecordResult> {
  const key = idempotencyKey({ leagueId: input.leagueId, period: input.period, type: input.type, payload: input.payload });
  const id = randomUUID();
  return db.transaction(async (tx) => {
    const inserted = await tx
      .insert(actions)
      .values({
        id,
        leagueId: input.leagueId,
        periodKey: periodKey(input.period),
        type: input.type,
        status: "proposed",
        idempotencyKey: key,
        payload: input.payload,
        explanation: input.explanation ?? null,
        provenance: input.provenance ?? null,
        planId: input.planId ?? null,
        approvalExpiresAt: input.approvalExpiresAt ?? null,
      })
      .onConflictDoNothing({ target: actions.idempotencyKey })
      .returning();
    const row = inserted[0];
    if (row) {
      await tx.insert(actionEvents).values({
        id: randomUUID(),
        actionId: row.id,
        fromStatus: null,
        toStatus: "proposed",
        actor: input.actor,
        note: input.note ?? null,
      });
      return { action: row, created: true };
    }
    const existing = await tx.select().from(actions).where(eq(actions.idempotencyKey, key));
    const found = existing[0];
    if (!found) throw new Error("Insert conflicted but no row with that idempotency key exists.");
    return { action: found, created: false };
  });
}

export type TransitionResult =
  | { ok: true; action: Action }
  | { ok: false; reason: "illegal-transition"; from: ActionStatus; to: ActionStatus }
  | { ok: false; reason: "status-mismatch"; expected: ActionStatus; current: ActionStatus | null }
  | { ok: false; reason: "not-found" };

export interface TransitionInput {
  actionId: string;
  /** The status the caller believes the action is in. The update only happens if that is still true. */
  from: ActionStatus;
  to: ActionStatus;
  actor: string;
  note?: string;
  data?: unknown;
  /** Set when the platform confirmed the move: what it showed. */
  platformRef?: string;
}

/**
 * Move an action from one status to another. Refused (without touching the database) when the
 * lifecycle does not allow it; a no-op (reporting the current status) when another caller got there first.
 */
export async function transition(db: Db, input: TransitionInput): Promise<TransitionResult> {
  if (!isAllowedTransition(input.from, input.to)) {
    return { ok: false, reason: "illegal-transition", from: input.from, to: input.to };
  }
  return db.transaction(async (tx) => {
    const updated = await tx
      .update(actions)
      .set({
        status: input.to,
        updatedAt: new Date(),
        ...(input.platformRef !== undefined ? { platformRef: input.platformRef } : {}),
      })
      .where(and(eq(actions.id, input.actionId), eq(actions.status, input.from)))
      .returning();
    const row = updated[0];
    if (!row) {
      const current = await tx.select({ status: actions.status }).from(actions).where(eq(actions.id, input.actionId));
      const c = current[0];
      if (!c) return { ok: false as const, reason: "not-found" as const };
      return { ok: false as const, reason: "status-mismatch" as const, expected: input.from, current: c.status };
    }
    await tx.insert(actionEvents).values({
      id: randomUUID(),
      actionId: row.id,
      fromStatus: input.from,
      toStatus: input.to,
      actor: input.actor,
      note: input.note ?? null,
      data: input.data ?? null,
    });
    return { ok: true as const, action: row };
  });
}

/** Full history of one action, oldest first. */
export async function history(db: Db, actionId: string) {
  return db.select().from(actionEvents).where(eq(actionEvents.actionId, actionId)).orderBy(actionEvents.at);
}

/** Open actions for a league (anything not terminal). */
export async function openActions(db: Db, leagueId: string): Promise<Action[]> {
  const rows = await db.select().from(actions).where(eq(actions.leagueId, leagueId));
  return rows.filter((r) => !["confirmed", "reported_done", "failed", "expired", "cancelled"].includes(r.status));
}

/**
 * Is this action type paused for this league? True if a global pause, a league pause, or a pause
 * on exactly this action type is active.
 */
export async function isPaused(db: Db, leagueId: string, actionType: ActionType): Promise<boolean> {
  const rows = await db
    .select({ id: pauses.id })
    .from(pauses)
    .where(
      and(
        isNull(pauses.clearedAt),
        or(
          isNull(pauses.leagueId),
          and(eq(pauses.leagueId, leagueId), isNull(pauses.actionType)),
          and(eq(pauses.leagueId, leagueId), eq(pauses.actionType, actionType)),
        ),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

export async function pause(
  db: Db,
  input: { leagueId?: string; actionType?: ActionType; reason: string; createdBy: string },
): Promise<string> {
  const id = randomUUID();
  await db.insert(pauses).values({
    id,
    leagueId: input.leagueId ?? null,
    actionType: input.actionType ?? null,
    reason: input.reason,
    createdBy: input.createdBy,
  });
  return id;
}

export async function clearPause(db: Db, id: string): Promise<void> {
  await db.update(pauses).set({ clearedAt: new Date() }).where(eq(pauses.id, id));
}
