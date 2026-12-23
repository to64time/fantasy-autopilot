/**
 * Exceptions: anything that stops automation and needs Kyle. Raising one is cheap and loud;
 * nothing in its path executes until it is resolved or overridden.
 */
import type { ActionType } from "@fa/core";
import { and, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { Db } from "./client";
import { lockKey } from "./locks";
import { actions, exceptions } from "./schema";

export interface RaiseInput {
  leagueId?: string;
  actionId?: string;
  kind: string;
  message: string;
  blocks?: unknown;
  /** When it was raised (default: the database's clock). A job that judges ages by its own `now` passes that `now`. */
  at?: Date;
  /**
   * Also count an identical one in any status raised at or after this instant (audit BUG-165): one Kyle cleared is not
   * raised, nor pushed, again while the same condition is still news (the watchdog's gaps are recomputed every pass).
   */
  dedupeSince?: Date;
  /**
   * The start of the message that names the exception (`"slack "` for a channel): one whose message starts with it
   * counts as this one, whatever the rest (an error text) says, and the lock is taken on it (audit BUG-208: two failures
   * of one channel with different errors opened two).
   */
  dedupeOn?: string;
}

/**
 * Open an exception, unless an identical open one (same league, kind and message) already exists, or, with
 * `dedupeSince`, an identical one in any status raised since then. The check and the insert run in one transaction under
 * an advisory lock on (league, kind, message), so two jobs raising the same one at once open it once (audit BUG-053: they
 * used to open two, and push twice).
 */
export async function raiseException(db: Db, input: RaiseInput): Promise<{ id: string; created: boolean }> {
  return db.transaction(async (tx) => {
    await lockKey(tx, `exception|${input.leagueId ?? ""}|${input.kind}|${input.dedupeOn !== undefined ? `prefix:${input.dedupeOn}` : input.message}`);
    const existing = await tx
      .select({ id: exceptions.id })
      .from(exceptions)
      .where(
        and(
          input.dedupeSince ? or(eq(exceptions.status, "open"), gte(exceptions.createdAt, input.dedupeSince)) : eq(exceptions.status, "open"),
          eq(exceptions.kind, input.kind),
          input.dedupeOn !== undefined ? sql`left(${exceptions.message}, ${input.dedupeOn.length}) = ${input.dedupeOn}` : eq(exceptions.message, input.message),
          input.leagueId ? eq(exceptions.leagueId, input.leagueId) : isNull(exceptions.leagueId),
        ),
      )
      .limit(1);
    if (existing[0]) return { id: existing[0].id, created: false };
    const id = randomUUID();
    await tx.insert(exceptions).values({ id, leagueId: input.leagueId ?? null, actionId: input.actionId ?? null, kind: input.kind, message: input.message, blocks: input.blocks ?? null, ...(input.at ? { createdAt: input.at } : {}) });
    return { id, created: true };
  });
}

/**
 * Resolve (or override) an open exception; returns whether it was open. One already closed keeps its resolution (audit
 * BUG-200: a second tap overwrote it, and an unknown id answered "Resolved.").
 */
export async function resolveException(db: Db, id: string, resolution: string, status: "resolved" | "overridden" = "resolved"): Promise<boolean> {
  const changed = await db
    .update(exceptions)
    .set({ status, resolvedAt: new Date(), resolution })
    .where(and(eq(exceptions.id, id), eq(exceptions.status, "open")))
    .returning();
  return changed.length > 0;
}

/**
 * Open exceptions that block this league (its own, or global ones with no league). One raised with `blocks: false` is
 * informational (on the site, never in automation's path) and is left out.
 */
export async function openExceptions(db: Db, leagueId: string) {
  const open = await db
    .select()
    .from(exceptions)
    .where(and(eq(exceptions.status, "open"), or(eq(exceptions.leagueId, leagueId), isNull(exceptions.leagueId))));
  return open.filter((e) => e.blocks !== false && !NEVER_BLOCKS.has(e.kind));
}

/**
 * The open exceptions that hold one kind of work (audit X-08): `openExceptions` without the ones raised on a row of a
 * type in `types`. A FODS move whose re-read did not confirm it holds the other FODS moves (they read `openExceptions`),
 * never the Fantrax lineups, which read this without the FODS move types. One raised on no row, or on a row of any other
 * type, still holds: a kind nobody listed blocks by default.
 */
export async function openExceptionsExcept(db: Db, leagueId: string, types: readonly ActionType[]) {
  const open = await openExceptions(db, leagueId);
  const ids = [...new Set(open.flatMap((e) => (e.actionId ? [e.actionId] : [])))];
  if (!ids.length || !types.length) return open;
  const other = await db
    .select({ id: actions.id })
    .from(actions)
    .where(and(inArray(actions.id, ids), inArray(actions.type, [...types])));
  const skip = new Set(other.map((a) => a.id));
  return open.filter((e) => !e.actionId || !skip.has(e.actionId));
}

/**
 * Kinds that only tell Kyle something and never hold a league, whatever their row says: a push that could not be sent
 * (Oct 29 2026: the Week 8 T-90's `alert-failed`, raised before it was marked non-blocking, held every HypeSeason run
 * and save after it, silently). `jobs-stopped` is the site's own notice that the jobs are not running (audit R-03); `ladder-drift` says the file's
 * move levels and the stored ones differ (audit R-17).
 */
export const NEVER_BLOCKS: ReadonlySet<string> = new Set(["alert-failed", "job-missed", "push-channel-failed", "jobs-stopped", "browserless-budget", "ladder-drift"]);

/** Resolve every open exception of `kind` for the league (e.g. login-challenge once Kyle has signed in); returns how many. */
export async function resolveOpenExceptions(db: Db, leagueId: string, kind: string, resolution: string): Promise<number> {
  const resolved = await db
    .update(exceptions)
    .set({ status: "resolved", resolvedAt: new Date(), resolution })
    .where(and(eq(exceptions.leagueId, leagueId), eq(exceptions.kind, kind), eq(exceptions.status, "open")))
    .returning();
  return resolved.length;
}
