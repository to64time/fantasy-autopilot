/**
 * The action ledger: record an intended move once, move it through its lifecycle safely.
 *
 * Guarantees:
 *  - recordIntent is idempotent: the same move (same idempotency key) returns the existing row; a caller may opt in to
 *    record it again as a new revision once that row has ended (audit BUG-004).
 *  - transition only moves a row from the status the caller expects, and only along ACTION_TRANSITIONS; a move is
 *    confirmed only with what the platform showed (`platformRef`, hard rule 3). Two racing callers get one winner; the
 *    loser learns the current status and does nothing. The database refuses the same (migration 0012).
 *  - every change appends an action_events row in the same transaction.
 */
import {
  ACTION_TRANSITIONS,
  APPROVAL_TRANSITIONS,
  type ApprovalDecision,
  type ActionStatus,
  type ActionType,
  type Period,
  TERMINAL_STATUSES,
  idempotencyKey,
  isKyleActor,
  keyRevision,
  periodKey,
  revisionKey,
} from "@fa/core";
import { and, eq, inArray, isNull, like, lt, notInArray, or, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { Db } from "./client";
import { boundWaits, lockKey } from "./locks";
import { type Action, type ActionEvent, type ActionProvenance, actionEvents, actions, pauses } from "./schema";

/** The step that ended a row: its newest status change (notes that leave the status alone are skipped). */
export type EndingEvent = Pick<ActionEvent, "fromStatus" | "toStatus" | "actor" | "note" | "at">;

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
  /**
   * Opt-in (audit BUG-004): when the move's latest row has ended (confirmed, reported done, failed, expired, cancelled)
   * and this returns true, the move is recorded again as a new row, its next revision (`revisionKey`). Without it, or
   * when it returns false, the ended row is returned unchanged, as before. An open row is always returned as it is.
   */
  reopenTerminal?: (existing: Action, ending: EndingEvent | undefined) => boolean;
  /**
   * The row's first step out of `proposed` (to `awaiting_approval`, `alerted` or `submitted`), made in the same
   * transaction as the insert, so a failure between the two can no longer strand the row in `proposed` (audit R-01).
   * A row found still `proposed` (stranded by an earlier run) takes the step now, and the result says `placed`.
   */
  firstStep?: FirstStep;
}

export interface FirstStep {
  to: ActionStatus;
  actor: string;
  note?: string;
  data?: unknown;
}

export interface RecordResult {
  action: Action;
  /** False when the move was already in the ledger; the existing row (its latest revision) is returned unchanged. */
  created: boolean;
  /** 1 for the base key; n for the row keyed `<base>:r<n>`. */
  revision: number;
  /** Set when this row is a new revision: the ended row it follows. */
  reopenedFrom?: string;
  /**
   * True when `firstStep` was applied by this call: on the new row, or on an existing row found still `proposed`
   * (`created` false then: the caller goes on to arm the wake token and push, as for a new row). Audit R-01.
   */
  placed?: boolean;
}

export function isAllowedTransition(from: ActionStatus, to: ActionStatus): boolean {
  return ACTION_TRANSITIONS[from].includes(to);
}

/** Kyle himself turned the row down (a Reject / Skip from an alert, the site or Slack): a reopen rule never overrides that. */
export function rejectedByKyle(existing: Pick<Action, "status">, ending: EndingEvent | undefined): boolean {
  return existing.status === "cancelled" && isKyleActor(ending?.actor);
}

/**
 * The row may have reached the platform: it was confirmed, Kyle said he made it, or a save was posted and not confirmed
 * (a failed note starting "posted"). A reopen rule recording such a move again should first know the platform still
 * differs (a read newer than the row's end), so a duplicate is never sent on stale information.
 */
export function mayHaveReachedPlatform(existing: Pick<Action, "status">, ending: EndingEvent | undefined): boolean {
  if (existing.status === "confirmed" || existing.status === "reported_done") return true;
  return existing.status === "failed" && /^posted\b/.test(ending?.note ?? "");
}

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * The latest revision of a move by its base key (the row keyed `<base>` or `<base>:r<n>` with the largest n). The prefix
 * LIKE is served by `actions_idempotency_key_prefix` (text_pattern_ops, migration 0011; audit BUG-208).
 */
async function latestRevisionIn(tx: Db | Tx, baseKey: string): Promise<{ action: Action; revision: number } | undefined> {
  const rows = await tx
    .select()
    .from(actions)
    .where(or(eq(actions.idempotencyKey, baseKey), like(actions.idempotencyKey, `${baseKey}:r%`)));
  let best: { action: Action; revision: number } | undefined;
  for (const r of rows) {
    const k = keyRevision(r.idempotencyKey);
    if (k.base !== baseKey) continue;
    if (!best || k.revision > best.revision) best = { action: r, revision: k.revision };
  }
  return best;
}

/**
 * The move's current row by its idempotency key (`@fa/core` idempotencyKey): its latest revision. Every lookup of a row
 * by key goes through here, since a move made again after an ended row lives under `<key>:r<n>` (audit BUG-004).
 */
export async function actionByKey(db: Db, baseKey: string): Promise<Action | undefined> {
  return (await latestRevisionIn(db, keyRevision(baseKey).base))?.action;
}

/**
 * Record an intended move. A duplicate (same league, period, type and contents) returns the existing row: its latest
 * revision. When that row has ended and `reopenTerminal` says so, the move is recorded again under its next revision
 * key (audit BUG-004); the unique constraint keeps every revision single, so two racing callers get one row.
 */
export async function recordIntent(db: Db, input: IntentInput): Promise<RecordResult> {
  const base = idempotencyKey({ leagueId: input.leagueId, period: input.period, type: input.type, payload: input.payload });
  const step = input.firstStep;
  if (step && (step.to === "proposed" || !isAllowedTransition("proposed", step.to))) {
    throw new Error(`recordIntent: a row's first step cannot go from proposed to ${step.to}.`);
  }
  return db.transaction(async (tx) => {
    /** The first step on a row still `proposed`: the status and its event, in this transaction. */
    const place = async (row: Action, restamp: boolean): Promise<Action | undefined> => {
      if (!step) return undefined;
      const [moved] = await tx
        .update(actions)
        .set({ status: step.to, updatedAt: new Date(), ...(restamp && input.approvalExpiresAt ? { approvalExpiresAt: input.approvalExpiresAt } : {}) })
        .where(and(eq(actions.id, row.id), eq(actions.status, "proposed")))
        .returning();
      if (!moved) return undefined;
      await tx.insert(actionEvents).values({
        id: randomUUID(),
        actionId: moved.id,
        fromStatus: "proposed",
        toStatus: step.to,
        actor: step.actor,
        note: step.note ?? null,
        data: step.data ?? null,
        // now() is the transaction's start for every statement in it: the step must sort after the creation event.
        at: sql`clock_timestamp()`,
      });
      return moved;
    };
    const insert = async (key: string): Promise<Action | undefined> => {
      const inserted = await tx
        .insert(actions)
        .values({
          id: randomUUID(),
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
      }
      return row;
    };
    const first = await insert(base);
    if (first) {
      const placed = await place(first, false);
      return { action: placed ?? first, created: true, revision: 1, ...(placed ? { placed: true } : {}) };
    }
    const latest = await latestRevisionIn(tx, base);
    if (!latest) throw new Error("Insert conflicted but no row with that idempotency key exists.");
    if (step && latest.action.status === "proposed") {
      // Stranded by an earlier run that died before its first step (audit R-01): finish the step now.
      const placed = await place(latest.action, true);
      if (placed) return { action: placed, created: false, revision: latest.revision, placed: true };
      const [now] = await tx.select().from(actions).where(eq(actions.id, latest.action.id));
      return { action: now ?? latest.action, created: false, revision: latest.revision };
    }
    const unchanged = { action: latest.action, created: false, revision: latest.revision };
    if (!input.reopenTerminal || !TERMINAL_STATUSES.has(latest.action.status)) return unchanged;
    const events = await tx.select().from(actionEvents).where(eq(actionEvents.actionId, latest.action.id)).orderBy(actionEvents.at);
    const ending = events.filter((e) => e.fromStatus !== e.toStatus).at(-1);
    if (!input.reopenTerminal(latest.action, ending)) return unchanged;
    const next = latest.revision + 1;
    const key = revisionKey(base, next);
    const row = await insert(key);
    if (row) {
      const placed = await place(row, false);
      return { action: placed ?? row, created: true, revision: next, reopenedFrom: latest.action.id, ...(placed ? { placed: true } : {}) };
    }
    // Another caller recorded the same revision first: that row is the move.
    const [raced] = await tx.select().from(actions).where(eq(actions.idempotencyKey, key));
    if (!raced) throw new Error("Insert conflicted but no row with that idempotency key exists.");
    return { action: raced, created: false, revision: next };
  });
}

export type TransitionResult =
  | { ok: true; action: Action }
  | { ok: false; reason: "illegal-transition"; from: ActionStatus; to: ActionStatus }
  /** `to: "confirmed"` without what the platform showed on its re-read (audit BUG-208). */
  | { ok: false; reason: "no-platform-ref"; from: ActionStatus; to: ActionStatus }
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
  /** Set when the platform confirmed the move: what it showed. Required for `to: "confirmed"`. */
  platformRef?: string;
}

/**
 * Move an action from one status to another. Refused (without touching the database) when the
 * lifecycle does not allow it, or when it would confirm a move without `platformRef` (audit BUG-208: hard rule 3, a
 * move is confirmed only from a platform re-read); a no-op (reporting the current status) when another caller got there
 * first.
 */
export async function transition(db: Db, input: TransitionInput): Promise<TransitionResult> {
  if (!isAllowedTransition(input.from, input.to)) {
    return { ok: false, reason: "illegal-transition", from: input.from, to: input.to };
  }
  if (input.to === "confirmed" && !input.platformRef?.trim()) {
    return { ok: false, reason: "no-platform-ref", from: input.from, to: input.to };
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

/**
 * Re-point a still-open row at the plan now alerting it: its explanation (the summary Kyle reads), its provenance
 * (the plan snapshot, whose roster read is the base the Yahoo executor merges against) and, when given, that plan's
 * approval expiry. A later plan that wants the same move returns the existing row, and its alert lists its own changes,
 * so the row must carry that plan, not the one that first recorded it (audit BUG-002). Rows past `proposed` /
 * `awaiting_approval` / `alerted` are left alone. The change appends a same-status event in the same transaction
 * (audit BUG-208: it left no trace in the history), with the snapshots it now points at in `data` and no note, so the
 * site's "latest note" stays the alert's.
 */
export async function restampOpenAction(
  db: Db,
  input: { actionId: string; explanation: unknown; provenance: ActionProvenance; approvalExpiresAt?: Date | null; actor?: string },
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(actions)
      .set({ explanation: input.explanation, provenance: input.provenance, ...(input.approvalExpiresAt !== undefined ? { approvalExpiresAt: input.approvalExpiresAt } : {}), updatedAt: new Date() })
      .where(and(eq(actions.id, input.actionId), inArray(actions.status, ["proposed", "awaiting_approval", "alerted"])))
      .returning();
    if (!row) return false;
    const restamped = { snapshotIds: input.provenance.snapshotIds ?? [], ...(input.approvalExpiresAt !== undefined ? { approvalExpiresAt: input.approvalExpiresAt?.toISOString() ?? null } : {}) };
    await tx.insert(actionEvents).values({ id: randomUUID(), actionId: row.id, fromStatus: row.status, toStatus: row.status, actor: input.actor ?? "planner", note: null, data: { restamped } });
    return true;
  });
}

/**
 * An event that changes nothing: the row stays in `status` (a move the executor held for a later pass, with why).
 * Written only while the row is still in that status; returns whether it was written.
 */
export async function recordNote(db: Db, input: { actionId: string; status: ActionStatus; actor: string; note: string; data?: unknown }): Promise<boolean> {
  return db.transaction(async (tx) => {
    // FOR UPDATE (audit BUG-053): a transition racing this note waits for it, so a "still submitted" note can never be
    // written after another executor moved the row on; the check and the insert are one step.
    await boundWaits(tx);
    const [row] = await tx.select({ status: actions.status }).from(actions).where(eq(actions.id, input.actionId)).for("update");
    if (row?.status !== input.status) return false;
    await tx.insert(actionEvents).values({ id: randomUUID(), actionId: input.actionId, fromStatus: input.status, toStatus: input.status, actor: input.actor, note: input.note, data: input.data ?? null });
    return true;
  });
}

export type ClaimResult =
  | { claimed: true }
  /** The row is no longer in the status the caller expected. */
  | { claimed: false; reason: "status-mismatch"; current: ActionStatus | null }
  /** Another pass holds the claim: when it was written (the database's clock) and by whom. */
  | { claimed: false; reason: "claimed"; at: Date; actor: string };

/**
 * A claim on a row (audit R-10): the note is written only while the row is in `status` AND no event with the same note
 * in that status is on it yet, checked and written under the row's lock in one transaction. Two passes that both want
 * to send the same row get one winner; the loser learns when the claim was made. `recordNote` alone is not a claim: it
 * checks only the status, so two passes could both write it and both send.
 */
export async function claimNote(db: Db, input: { actionId: string; status: ActionStatus; actor: string; note: string; data?: unknown }): Promise<ClaimResult> {
  return db.transaction(async (tx) => {
    await boundWaits(tx);
    const [row] = await tx.select({ status: actions.status }).from(actions).where(eq(actions.id, input.actionId)).for("update");
    if (row?.status !== input.status) return { claimed: false as const, reason: "status-mismatch" as const, current: row?.status ?? null };
    const [held] = await tx
      .select({ at: actionEvents.at, actor: actionEvents.actor })
      .from(actionEvents)
      .where(and(eq(actionEvents.actionId, input.actionId), eq(actionEvents.note, input.note), eq(actionEvents.fromStatus, input.status), eq(actionEvents.toStatus, input.status)))
      .orderBy(actionEvents.at)
      .limit(1);
    if (held) return { claimed: false as const, reason: "claimed" as const, at: new Date(held.at), actor: held.actor };
    await tx.insert(actionEvents).values({ id: randomUUID(), actionId: input.actionId, fromStatus: input.status, toStatus: input.status, actor: input.actor, note: input.note, data: input.data ?? null });
    return { claimed: true as const };
  });
}

/**
 * The platform took a write on a row that ended while the executor was sending it (audit B-06: Kyle's Reject, or the
 * period's expiry, landed inside the save, so the executor's `submitted → confirmed` was refused). The row keeps the
 * status it ended in (the lifecycle allows nothing else) and gets an event that says what the platform shows, with the
 * platform's reference in `data`, so the ledger no longer reads as if nothing went out. Written only on an ended row;
 * the caller also raises a non-blocking exception and tells Kyle.
 */
export async function recordWriteAfterEnd(db: Db, input: { actionId: string; actor: string; note: string; platformRef: string }): Promise<{ recorded: boolean; status: ActionStatus | null }> {
  return db.transaction(async (tx) => {
    await boundWaits(tx);
    const [row] = await tx.select({ status: actions.status }).from(actions).where(eq(actions.id, input.actionId)).for("update");
    if (!row || !TERMINAL_STATUSES.has(row.status)) return { recorded: false, status: row?.status ?? null };
    await tx.insert(actionEvents).values({ id: randomUUID(), actionId: input.actionId, fromStatus: row.status, toStatus: row.status, actor: input.actor, note: input.note, data: { wroteAfterEnd: true, platformRef: input.platformRef } });
    return { recorded: true, status: row.status };
  });
}

/** The database's clock, which stamps every ledger event: compare event times with this, not with a PC's own clock. */
export async function databaseNow(db: Db): Promise<Date> {
  // postgres-js answers with the rows themselves, PGlite (tests) with { rows }.
  const res = (await db.execute(sql`select now() as now`)) as unknown as Array<{ now: Date | string }> | { rows: Array<{ now: Date | string }> };
  const row = Array.isArray(res) ? res[0] : res.rows[0];
  return new Date(row!.now);
}

/** Full history of one action, oldest first. */
export async function history(db: Db, actionId: string) {
  return db.select().from(actionEvents).where(eq(actionEvents.actionId, actionId)).orderBy(actionEvents.at);
}

/**
 * The full histories of several actions in one query, each oldest first (audit H-05: the executors and the plans asked
 * for one row's history at a time, a round trip a row). Every id asked for is in the map, with no events when it has none.
 */
export async function histories(db: Db, actionIds: readonly string[]): Promise<Map<string, Awaited<ReturnType<typeof history>>>> {
  const out = new Map<string, Awaited<ReturnType<typeof history>>>(actionIds.map((id) => [id, []]));
  if (!actionIds.length) return out;
  const rows = await db.select().from(actionEvents).where(inArray(actionEvents.actionId, [...new Set(actionIds)])).orderBy(actionEvents.at);
  for (const r of rows) out.get(r.actionId)?.push(r);
  return out;
}

export interface DecisionOutcome {
  actionId: string;
  ok: boolean;
  /** The action's type and new status when applied; its current status when it was already past the decision. */
  type?: ActionType;
  status?: ActionStatus;
  reason?: "not-found" | "already-handled";
}

/**
 * Apply what a tap on an alert button means (APPROVAL_TRANSITIONS) to every action the token names:
 * for each, the step from its current status; an action with no such step (already past the
 * decision, or never alerted) is reported as `already-handled` with its status and left alone. Used by the approval link and the Slack button,
 * so both read the same table and a token covering several moves settles all of them.
 */
export async function applyDecision(db: Db, input: { actionIds: readonly string[]; decision: ApprovalDecision; actor: string; note?: string }): Promise<{ applied: number; outcomes: DecisionOutcome[] }> {
  const outcomes: DecisionOutcome[] = [];
  for (const actionId of new Set(input.actionIds)) {
    const current = (await db.select({ status: actions.status, type: actions.type }).from(actions).where(eq(actions.id, actionId)))[0];
    if (!current) {
      outcomes.push({ actionId, ok: false, reason: "not-found" });
      continue;
    }
    const step = APPROVAL_TRANSITIONS[input.decision].find((t) => t.from === current.status);
    if (!step) {
      outcomes.push({ actionId, ok: false, reason: "already-handled", type: current.type, status: current.status });
      continue;
    }
    const r = await transition(db, { actionId, from: step.from, to: step.to, actor: input.actor, note: input.note });
    if (r.ok) outcomes.push({ actionId, ok: true, type: r.action.type, status: r.action.status });
    else if (r.reason === "not-found") outcomes.push({ actionId, ok: false, reason: "not-found" });
    else outcomes.push({ actionId, ok: false, reason: "already-handled", type: current.type, status: r.reason === "status-mismatch" ? r.current ?? undefined : current.status });
  }
  return { applied: outcomes.filter((o) => o.ok).length, outcomes };
}

/** How long after Kyle's own Done the site's Undo may take it back (audit U-08; his card Dec 22 2026, "Undo for 24 hours"). */
export const UNDO_DONE_HOURS = 24;

type DoneStep = Pick<ActionEvent, "fromStatus" | "toStatus" | "actor" | "at">;

/** The Done an Undo would take back: the newest step into `reported_done`. */
function doneStep(events: readonly DoneStep[]): DoneStep | undefined {
  return events.filter((e) => e.toStatus === "reported_done" && e.fromStatus !== "reported_done").sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime()).at(-1);
}

/**
 * Until when the site's Undo may take back this row's Done, or undefined when it may not: the row is still
 * `reported_done`, its Done was Kyle's own tap (`isKyleActor`: the site, an alert link, Slack), and UNDO_DONE_HOURS
 * have not passed since. A Done recorded by anything else, or a row the platform has confirmed since, has no Undo.
 */
export function undoDoneUntil(row: { status: ActionStatus }, events: readonly DoneStep[], now: Date, hours = UNDO_DONE_HOURS): Date | undefined {
  const done = row.status === "reported_done" ? doneStep(events) : undefined;
  if (!done || !isKyleActor(done.actor)) return undefined;
  const until = new Date(new Date(done.at).getTime() + hours * 3_600_000);
  return until.getTime() > now.getTime() ? until : undefined;
}

export type UndoDoneResult =
  | { ok: true; action: Action }
  | { ok: false; reason: "not-found" | "not-done" | "not-kyles" | "too-late"; status?: ActionStatus; doneAt?: Date };

/**
 * Take back a Done Kyle tapped by mistake (audit U-08; his card Dec 22 2026, "Undo for 24 hours"): `reported_done`
 * steps back to `alerted`, the by-hand card it came from, so the to-do shows it again and the planner and the site
 * treat the move as not made. Only Kyle's own Done (`undoDoneUntil`), and only by Kyle; a row the platform confirmed
 * since, or one that moved on in the meantime, is left as it is. The by-hand card's 7-day clock (`expireStaleByHand`)
 * still runs from when it first went out.
 */
export async function undoDone(db: Db, input: { actionId: string; actor: string; now: Date; note?: string }): Promise<UndoDoneResult> {
  if (!isKyleActor(input.actor)) return { ok: false, reason: "not-kyles" };
  const [row] = await db.select({ status: actions.status }).from(actions).where(eq(actions.id, input.actionId));
  if (!row) return { ok: false, reason: "not-found" };
  if (row.status !== "reported_done") return { ok: false, reason: "not-done", status: row.status };
  const events = await db.select({ fromStatus: actionEvents.fromStatus, toStatus: actionEvents.toStatus, actor: actionEvents.actor, at: actionEvents.at }).from(actionEvents).where(eq(actionEvents.actionId, input.actionId));
  const done = doneStep(events);
  if (!done || !isKyleActor(done.actor)) return { ok: false, reason: "not-kyles", ...(done ? { doneAt: done.at } : {}) };
  if (!undoDoneUntil(row, events, input.now)) return { ok: false, reason: "too-late", doneAt: done.at };
  const t = await transition(db, { actionId: input.actionId, from: "reported_done", to: "alerted", actor: input.actor, note: input.note ?? "Done undone: not made after all, back on the to-do" });
  if (t.ok) return { ok: true, action: t.action };
  return { ok: false, reason: t.reason === "not-found" ? "not-found" : "not-done", ...(t.reason === "status-mismatch" && t.current ? { status: t.current } : {}) };
}

/**
 * Close what a finished period left open: every proposed / alerted / awaiting-approval action of
 * the league and period becomes `expired` (actor "policy"). Run after the week is graded, so the
 * ledger does not carry moves nobody can act on any more.
 */
export async function expireOpen(db: Db, leagueId: string, period: string, note = "period over"): Promise<string[]> {
  // `submitted` too: an approved move the executor never ran before its week was graded must not run against a
  // later week's roster (the executor also expires a submitted row from an earlier week on its own).
  const open: ActionStatus[] = ["proposed", "alerted", "awaiting_approval", "submitted"];
  const rows = await db
    .select({ id: actions.id, status: actions.status })
    .from(actions)
    .where(and(eq(actions.leagueId, leagueId), eq(actions.periodKey, period), inArray(actions.status, open)));
  const expired: string[] = [];
  for (const r of rows) {
    const t = await transition(db, { actionId: r.id, from: r.status, to: "expired", actor: "policy", note });
    if (t.ok) expired.push(r.id);
  }
  return expired;
}

/**
 * Close what Kyle did not approve in time (audit B-02): every `proposed` / `awaiting_approval` row whose
 * `approvalExpiresAt` is before `now` becomes `expired` (actor "policy"). Rows already `alerted` (his to make by hand)
 * or `submitted` (approved; the executors check the expiry themselves) are left alone. `exceptTypes` leaves move kinds
 * out. Returns the ids expired.
 */
export async function expireLapsed(db: Db, now: Date, opts: { leagueId?: string; exceptTypes?: readonly ActionType[]; note?: string } = {}): Promise<string[]> {
  const rows = await db
    .select({ id: actions.id, status: actions.status })
    .from(actions)
    .where(
      and(
        inArray(actions.status, ["proposed", "awaiting_approval"]),
        lt(actions.approvalExpiresAt, now),
        opts.leagueId !== undefined ? eq(actions.leagueId, opts.leagueId) : undefined,
        opts.exceptTypes?.length ? notInArray(actions.type, [...opts.exceptTypes]) : undefined,
      ),
    );
  const expired: string[] = [];
  for (const r of rows) {
    const t = await transition(db, { actionId: r.id, from: r.status, to: "expired", actor: "policy", note: opts.note ?? "not approved in time" });
    if (t.ok) expired.push(r.id);
  }
  return expired;
}

/** A by-hand reminder Kyle has not answered clears itself after this many days (Kyle, Dec 21 2026: "2. yes"). */
export const BY_HAND_DAYS = 7;
/**
 * Move kinds whose by-hand rows are never swept, whatever they hold: none since Dec 28 2026 (audit BUG-018 of Dec 27).
 * The `contract` rows that close by their own rule are kept by `BY_HAND_KEPT_PAYLOAD_KEYS` instead, so a drafted
 * signing (a `contract` row with a `freeAgent` payload, liked on the League tab) clears itself after 7 days like
 * every other by-hand card.
 */
export const BY_HAND_KEPT: readonly ActionType[] = [];

/**
 * `contract` rows that close by their own rule and are never swept, by their payload's key: `deadline` (a contract
 * deadline's reminders end with the deadline, `contractReminders`) and `fee` (a trade's fee row closes only when FODS
 * shows it paid, `fodsFeeCheck`).
 */
export const BY_HAND_KEPT_PAYLOAD_KEYS = ["deadline", "fee"] as const;

/**
 * Close the by-hand reminders nobody answered (audit B-02's second half): every `alerted` row that first became
 * `alerted` more than `days` ago becomes `expired` (actor "policy"). A note on the row does not restart its clock.
 * `exceptTypes` leaves move kinds out; a `contract` deadline or fee row is never swept (`BY_HAND_KEPT_PAYLOAD_KEYS`).
 * Returns the ids expired.
 */
export async function expireStaleByHand(db: Db, now: Date, opts: { days?: number; leagueId?: string; exceptTypes?: readonly ActionType[] } = {}): Promise<string[]> {
  const days = opts.days ?? BY_HAND_DAYS;
  const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString();
  const except = opts.exceptTypes ?? BY_HAND_KEPT;
  const rows = await db
    .select({ id: actions.id })
    .from(actions)
    .where(
      and(
        eq(actions.status, "alerted"),
        sql`(select min(e.at) from action_events e where e.action_id = ${actions.id} and e.to_status = 'alerted' and e.from_status is distinct from 'alerted') < ${cutoff}::timestamptz`,
        opts.leagueId !== undefined ? eq(actions.leagueId, opts.leagueId) : undefined,
        except.length ? notInArray(actions.type, [...except]) : undefined,
        sql`not (${actions.type} = 'contract' and (${sql.join(
          BY_HAND_KEPT_PAYLOAD_KEYS.map((k) => sql`${actions.payload}->>${k} is not null`),
          sql` or `,
        )}))`,
      ),
    );
  const expired: string[] = [];
  for (const r of rows) {
    const t = await transition(db, { actionId: r.id, from: "alerted", to: "expired", actor: "policy", note: `by hand, not done in ${days} days` });
    if (t.ok) expired.push(r.id);
  }
  return expired;
}

/** Open actions for a league (anything not terminal), filtered in SQL rather than after loading every row. */
export async function openActions(db: Db, leagueId: string): Promise<Action[]> {
  return db
    .select()
    .from(actions)
    .where(and(eq(actions.leagueId, leagueId), notInArray(actions.status, [...TERMINAL_STATUSES])));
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

/**
 * Is the whole league paused (a global pause, or a league pause with no action type)? A pause on one action type alone
 * is not this: a plan run still goes ahead and only that type's moves wait (audit BUG-055).
 */
export async function isLeaguePaused(db: Db, leagueId: string): Promise<boolean> {
  const rows = await db
    .select({ id: pauses.id })
    .from(pauses)
    .where(and(isNull(pauses.clearedAt), or(isNull(pauses.leagueId), and(eq(pauses.leagueId, leagueId), isNull(pauses.actionType)))))
    .limit(1);
  return rows.length > 0;
}

/**
 * The league's own whole-league pause, when one is active: a pause of this league with no move type. Never the global
 * Stop (a pause with no league) and never a pause of one move type. On an NFL league it is the offseason switch (Kyle,
 * Dec 27 2026: "my fantasy football season hypeseason is over"): the daily planner books nothing for the league, its
 * cloud reads and its PC loop's Yahoo reads stop, the Tuesday grade keeps the history without a push, the Sunday report
 * leaves it out and the watchdog stops watching its rosters and its loop. The site's Unpause turns it all back on. The
 * global Stop is not this: it is lifted within a day, and must not cost that day's bookings.
 */
export async function ownLeaguePause(db: Db, leagueId: string): Promise<{ id: string; reason: string; createdAt: Date } | undefined> {
  const [row] = await db
    .select({ id: pauses.id, reason: pauses.reason, createdAt: pauses.createdAt })
    .from(pauses)
    .where(and(isNull(pauses.clearedAt), eq(pauses.leagueId, leagueId), isNull(pauses.actionType)))
    .orderBy(pauses.createdAt)
    .limit(1);
  return row;
}

/**
 * Pause a league, one of its move types, or everything (no league). An active pause of the same scope is returned
 * instead of a second one (audit BUG-200: a double tap made two, and one Unpause left the other in force); the check and
 * the insert run under an advisory lock on the scope.
 */
export async function pause(
  db: Db,
  input: { leagueId?: string; actionType?: ActionType; reason: string; createdBy: string },
): Promise<string> {
  return db.transaction(async (tx) => {
    await lockKey(tx, `pause|${input.leagueId ?? ""}|${input.actionType ?? ""}`);
    const [active] = await tx
      .select({ id: pauses.id })
      .from(pauses)
      .where(
        and(
          isNull(pauses.clearedAt),
          input.leagueId ? eq(pauses.leagueId, input.leagueId) : isNull(pauses.leagueId),
          input.actionType ? eq(pauses.actionType, input.actionType) : isNull(pauses.actionType),
        ),
      )
      .limit(1);
    if (active) return active.id;
    const id = randomUUID();
    await tx.insert(pauses).values({
      id,
      leagueId: input.leagueId ?? null,
      actionType: input.actionType ?? null,
      reason: input.reason,
      createdBy: input.createdBy,
    });
    return id;
  });
}

/**
 * Clear an active pause; returns whether it was active. With `leagueId` (the site's Unpause on a league's page), only a
 * pause of that league or a global one, the pauses that page lists (audit BUG-200: any id was cleared, and a cleared
 * pause was stamped again).
 */
export async function clearPause(db: Db, id: string, opts: { leagueId?: string } = {}): Promise<boolean> {
  const cleared = await db
    .update(pauses)
    .set({ clearedAt: new Date() })
    .where(and(eq(pauses.id, id), isNull(pauses.clearedAt), opts.leagueId !== undefined ? or(eq(pauses.leagueId, opts.leagueId), isNull(pauses.leagueId)) : undefined))
    .returning();
  return cleared.length > 0;
}
