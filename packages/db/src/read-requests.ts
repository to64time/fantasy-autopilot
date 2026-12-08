/**
 * Reads Kyle asks for from the site (`read_requests`) and the tokens that let the site start the worker's read task
 * (`task_tokens`). The site never reads Fantrax or FODS itself (Vercel never talks to a platform): it writes the
 * request and starts the task; the task claims, reads through Browserless and closes the row.
 */
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, gt, inArray, isNull, lt, sql } from "drizzle-orm";
import type { Db } from "./client";
import { lockKey } from "./locks";
import { type ReadRequest, readRequests, taskTokens } from "./schema";

/**
 * `fantrax-team`: another team's roster (a trade grade); `fods-cap`: the salaries; `league-refresh` (Kyle, Dec 3 2026):
 * the salaries and the whole league map again in the day, after a trade (apps/worker/src/lib/hawks-refresh.ts).
 */
/** `fods-page`: one FODS page kept whole (target = its path; GETs only), for building a write against the real form. */
/**
 * `gm-session` (Dec 8 2026, docs/GM-SESSION.md): no read at all, the daily GM session's output handed to the worker
 * (target = its `gm-session-draft` snapshot's id); the read request is only the hand-off, with its status and note.
 */
export type ReadKind = "fantrax-team" | "fods-cap" | "league-refresh" | "fods-page" | "gm-session";

/** A read running this long died with its task (`hawks-read`'s maxDuration is 12 minutes): it is closed as failed. */
export const STUCK_READ_MS = 15 * 60_000;
/** A read nobody started in a day never will be (the quarter-hour pass runs 9 AM-7:45 PM PT): a new request replaces it. */
export const UNSTARTED_READ_MS = 24 * 3_600_000;
const STUCK_NOTE = "the read did not finish (the task stopped); ask again";

/**
 * A request for the same read still pending or running is returned instead of a new one, however long ago it was made
 * (audit BUG-205: a 10-minute window, shorter than a request's life, let a second tap start a second Browserless read
 * and a second FODS sign-in); one whose task died (running over `STUCK_READ_MS`, as `failStuckReads` judges it) or that
 * nobody started in `UNSTARTED_READ_MS` is closed as failed first, so it never blocks a new tap. An empty target is no
 * target, on the check and on the row. The check and the insert run in one transaction under an advisory lock on
 * (league, kind, target), so two taps at once ask for one read (audit BUG-053: they used to start two Browserless reads).
 */
export async function requestRead(
  db: Db,
  input: { leagueId: string; kind: ReadKind; target?: string; by: string; now?: Date },
): Promise<{ request: ReadRequest; created: boolean }> {
  const now = input.now ?? new Date();
  const target = input.target || null;
  return db.transaction(async (tx) => {
    await lockKey(tx, `read|${input.leagueId}|${input.kind}|${target ?? ""}`);
    const same = and(eq(readRequests.leagueId, input.leagueId), eq(readRequests.kind, input.kind), target ? eq(readRequests.target, target) : isNull(readRequests.target));
    await tx
      .update(readRequests)
      .set({ status: "failed", note: STUCK_NOTE, finishedAt: now })
      .where(and(same, eq(readRequests.status, "running"), lt(readRequests.startedAt, new Date(now.getTime() - STUCK_READ_MS))));
    await tx
      .update(readRequests)
      .set({ status: "failed", note: "nobody started the read in a day; asked again", finishedAt: now })
      .where(and(same, eq(readRequests.status, "pending"), lt(readRequests.requestedAt, new Date(now.getTime() - UNSTARTED_READ_MS))));
    const [open] = await tx
      .select()
      .from(readRequests)
      .where(and(same, inArray(readRequests.status, ["pending", "running"])))
      .orderBy(desc(readRequests.requestedAt))
      .limit(1);
    if (open) return { request: open, created: false };
    const [row] = await tx
      .insert(readRequests)
      .values({ id: randomUUID(), leagueId: input.leagueId, kind: input.kind, target, requestedBy: input.by, requestedAt: now })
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
    .set({ status: "failed", note: STUCK_NOTE, finishedAt: now })
    .where(and(eq(readRequests.status, "running"), lt(readRequests.startedAt, new Date(now.getTime() - (opts.staleMs ?? STUCK_READ_MS)))))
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
