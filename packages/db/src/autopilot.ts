/**
 * The autopilot's journal and its Stop button (Phase 0, Dec 6 2026). `recordDecision` writes every verdict
 * `@fa/autopilot` gives; `stopEverything` / `resumeEverything` are the site's one-tap kill switch: a global pause, which
 * every executor already honours (`isPaused` covers a pause with no league), and which `decide` turns into `log`.
 */
import { randomUUID } from "node:crypto";
import { and, count, desc, eq, gte, isNull, notInArray } from "drizzle-orm";
import type { Db } from "./client";
import { clearPause, pause } from "./ledger";
import { type AutopilotDecision, autopilotDecisions, pauses } from "./schema";

export const STOP_REASON = "Stop: the autopilot's kill switch";

export interface DecisionInput {
  leagueId?: string;
  kind: string;
  subject: string;
  tier: string;
  outcome: string;
  reasons: readonly string[];
  facts?: unknown;
  dueAt?: Date;
  actionId?: string;
  source: string;
}

/** Journal one verdict; returns its id. */
export async function recordDecision(db: Db, d: DecisionInput): Promise<string> {
  const id = randomUUID();
  await db.insert(autopilotDecisions).values({
    id,
    leagueId: d.leagueId ?? null,
    kind: d.kind,
    subject: d.subject.slice(0, 300),
    tier: d.tier,
    outcome: d.outcome,
    reasons: [...d.reasons],
    facts: (d.facts ?? null) as never,
    dueAt: d.dueAt ?? null,
    actionId: d.actionId ?? null,
    source: d.source,
  });
  return id;
}

/** Write what came of a decision (once: a result already written is kept). Returns whether it was written. */
export async function recordDecisionResult(db: Db, id: string, result: string, at = new Date()): Promise<boolean> {
  const rows = await db
    .update(autopilotDecisions)
    .set({ result: result.slice(0, 500), resultAt: at })
    .where(and(eq(autopilotDecisions.id, id), isNull(autopilotDecisions.result)))
    .returning();
  return rows.length > 0;
}

/**
 * How many moves the autopilot let go by themselves (`act`) for a league since a time, some kinds aside: the count
 * behind the policy's `autoMovesPerDay` (audit H-03). One indexed count.
 */
export async function autoActsSince(db: Db, leagueId: string, since: Date, exceptKinds: readonly string[] = []): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(autopilotDecisions)
    .where(and(eq(autopilotDecisions.leagueId, leagueId), eq(autopilotDecisions.outcome, "act"), gte(autopilotDecisions.createdAt, since), exceptKinds.length ? notInArray(autopilotDecisions.kind, [...exceptKinds]) : undefined));
  return Number(row?.n ?? 0);
}

/** The newest decisions first, optionally for one league. */
export async function recentDecisions(db: Db, opts: { leagueId?: string; limit?: number } = {}): Promise<AutopilotDecision[]> {
  return db
    .select()
    .from(autopilotDecisions)
    .where(opts.leagueId ? eq(autopilotDecisions.leagueId, opts.leagueId) : undefined)
    .orderBy(desc(autopilotDecisions.createdAt))
    .limit(Math.min(Math.max(opts.limit ?? 100, 1), 500));
}

/** The global pause in force, if any (the Stop button's or any other with no league and no move type). */
export async function globalStop(db: Db): Promise<{ id: string; reason: string; createdBy: string; createdAt: Date } | undefined> {
  const [row] = await db
    .select({ id: pauses.id, reason: pauses.reason, createdBy: pauses.createdBy, createdAt: pauses.createdAt })
    .from(pauses)
    .where(and(isNull(pauses.clearedAt), isNull(pauses.leagueId), isNull(pauses.actionType)))
    .orderBy(pauses.createdAt)
    .limit(1);
  return row;
}

/** Stop every league and every move at once. A second tap returns the same pause (the ledger's `pause` dedupes). */
export async function stopEverything(db: Db, createdBy: string, note?: string): Promise<string> {
  return pause(db, { reason: note ? `${STOP_REASON}: ${note.slice(0, 160)}` : STOP_REASON, createdBy });
}

/** Clear every global pause; returns how many were cleared. */
export async function resumeEverything(db: Db): Promise<number> {
  const active = await db.select({ id: pauses.id }).from(pauses).where(and(isNull(pauses.clearedAt), isNull(pauses.leagueId), isNull(pauses.actionType)));
  let n = 0;
  for (const p of active) if (await clearPause(db, p.id)) n++;
  return n;
}
