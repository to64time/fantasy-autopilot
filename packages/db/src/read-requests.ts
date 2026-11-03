/**
 * Reads Kyle asks for from the site (`read_requests`) and the tokens that let the site start the worker's read task
 * (`task_tokens`). The site never reads Fantrax or FODS itself (Vercel never talks to a platform): it writes the
 * request and starts the task; the task claims, reads through Browserless and closes the row.
 */
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, gt, inArray, lt, sql } from "drizzle-orm";
import type { Db } from "./client";
import { lockKey } from "./locks";
import { type ReadRequest, readRequests, taskTokens } from "./schema";

export type ReadKind = "fantrax-team" | "fods-cap";

/**
 * A request for the same read still pending or running from the last `dedupeMs` is returned instead of a new one. The
 * check and the insert run in one transaction under an advisory lock on (league, kind, target), so two taps at once ask
 * for one read (audit BUG-053: they used to start two Browserless reads).
 */
export async function requestRead(
  db: Db,
  input: { leagueId: string; kind: ReadKind; target?: string; by: string; now?: Date; dedupeMs?: number },
): Promise<{ request: ReadRequest; created: boolean }> {
  const now = input.now ?? new Date();
  const since = new Date(now.getTime() - (input.dedupeMs ?? 10 * 60_000));
  return db.transaction(async (tx) => {
    await lockKey(tx, `read|${input.leagueId}|${input.kind}|${input.target ?? ""}`);
    const [open] = await tx
      .select()
      .from(readRequests)
      .where(
        and(
          eq(readRequests.leagueId, input.leagueId),
          eq(readRequests.kind, input.kind),
          input.target ? eq(readRequests.target, input.target) : sql`${readRequests.target} is null`,
          inArray(readRequests.status, ["pending", "running"]),
          gt(readRequests.requestedAt, since),
        ),
      )
      .orderBy(desc(readRequests.requestedAt))
      .limit(1);
    if (open) return { request: open, created: false };
    const [row] = await tx
      .insert(readRequests)
      .values({ id: randomUUID(), leagueId: input.leagueId, kind: input.kind, target: input.target ?? null, requestedBy: input.by, requestedAt: now })
      .returning();
    return { request: row!, created: true };
  });
}

/** pending → running, once: a second claim (the fallback sweep and a site start racing) gets nothing. */
export async function claimReadRequest(db: Db, id: string, now: Date = new Date()): Promise<ReadRequest | undefined> {
  const [row] = await db
    .update(readRequests)
    .set({ status: "running", startedAt: now })
    .where(and(eq(readRequests.id, id), eq(readRequests.status, "pending")))
    .returning();
  return row;
}

export async function finishReadRequest(db: Db, id: string, outcome: { ok: boolean; note: string; now?: Date }): Promise<void> {
  await db
    .update(readRequests)
    .set({ status: outcome.ok ? "done" : "failed", note: outcome.note, finishedAt: outcome.now ?? new Date() })
    .where(and(eq(readRequests.id, id), eq(readRequests.status, "running")));
}

/** Requests nobody started: pending for over `olderThanMs` (the site's start failed, or there was no token). */
export async function stalePendingReads(db: Db, opts: { now?: Date; olderThanMs?: number } = {}): Promise<ReadRequest[]> {
  const now = opts.now ?? new Date();
  return db
    .select()
    .from(readRequests)
    .where(and(eq(readRequests.status, "pending"), lt(readRequests.requestedAt, new Date(now.getTime() - (opts.olderThanMs ?? 2 * 60_000)))))
    .orderBy(asc(readRequests.requestedAt))
    .limit(10);
}

/** A running request whose task died never finishes: after `staleMs` it is closed as failed, so the page stops waiting. */
export async function failStuckReads(db: Db, opts: { now?: Date; staleMs?: number } = {}): Promise<number> {
  const now = opts.now ?? new Date();
  const rows = await db
    .update(readRequests)
    .set({ status: "failed", note: "the read did not finish (the task stopped); ask again", finishedAt: now })
    .where(and(eq(readRequests.status, "running"), lt(readRequests.startedAt, new Date(now.getTime() - (opts.staleMs ?? 15 * 60_000)))))
    .returning();
  return rows.length;
}

/** The newest requests of a league (and kind), newest first, for the site. */
export async function recentReadRequests(db: Db, leagueId: string, opts: { kind?: ReadKind; limit?: number } = {}): Promise<ReadRequest[]> {
  return db
    .select()
    .from(readRequests)
    .where(and(eq(readRequests.leagueId, leagueId), opts.kind ? eq(readRequests.kind, opts.kind) : undefined))
    .orderBy(desc(readRequests.requestedAt))
    .limit(opts.limit ?? 20);
}

export async function saveTaskToken(db: Db, input: { taskId: string; token: string; expiresAt: Date }): Promise<void> {
  await db
    .insert(taskTokens)
    .values(input)
    .onConflictDoUpdate({ target: taskTokens.taskId, set: { token: input.token, expiresAt: input.expiresAt, createdAt: sql`now()` } });
}

/** The task's token while it has at least `marginMs` left, else nothing. */
export async function validTaskToken(db: Db, taskId: string, opts: { now?: Date; marginMs?: number } = {}): Promise<string | undefined> {
  const now = opts.now ?? new Date();
  const [row] = await db
    .select({ token: taskTokens.token })
    .from(taskTokens)
    .where(and(eq(taskTokens.taskId, taskId), gt(taskTokens.expiresAt, new Date(now.getTime() + (opts.marginMs ?? 60_000)))))
    .limit(1);
  return row?.token;
}
