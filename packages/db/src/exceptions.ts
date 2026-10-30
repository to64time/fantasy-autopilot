/**
 * Exceptions: anything that stops automation and needs Kyle. Raising one is cheap and loud;
 * nothing in its path executes until it is resolved or overridden.
 */
import { and, eq, isNull, or } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { Db } from "./client";
import { exceptions } from "./schema";

export interface RaiseInput {
  leagueId?: string;
  actionId?: string;
  kind: string;
  message: string;
  blocks?: unknown;
}

/** Open an exception, unless an identical open one (same league, kind and message) already exists. */
export async function raiseException(db: Db, input: RaiseInput): Promise<{ id: string; created: boolean }> {
  const existing = await db
    .select({ id: exceptions.id })
    .from(exceptions)
    .where(and(eq(exceptions.status, "open"), eq(exceptions.kind, input.kind), eq(exceptions.message, input.message), input.leagueId ? eq(exceptions.leagueId, input.leagueId) : isNull(exceptions.leagueId)))
    .limit(1);
  if (existing[0]) return { id: existing[0].id, created: false };
  const id = randomUUID();
  await db.insert(exceptions).values({ id, leagueId: input.leagueId ?? null, actionId: input.actionId ?? null, kind: input.kind, message: input.message, blocks: input.blocks ?? null });
  return { id, created: true };
}

export async function resolveException(db: Db, id: string, resolution: string, status: "resolved" | "overridden" = "resolved"): Promise<void> {
  await db.update(exceptions).set({ status, resolvedAt: new Date(), resolution }).where(eq(exceptions.id, id));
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
 * Kinds that only tell Kyle something and never hold a league, whatever their row says: a push that could not be sent
 * (Oct 29 2026: the Week 8 T-90's `alert-failed`, raised before it was marked non-blocking, held every HypeSeason run
 * and save after it, silently).
 */
export const NEVER_BLOCKS: ReadonlySet<string> = new Set(["alert-failed"]);

/** Resolve every open exception of `kind` for the league (e.g. login-challenge once Kyle has signed in); returns how many. */
export async function resolveOpenExceptions(db: Db, leagueId: string, kind: string, resolution: string): Promise<number> {
  const resolved = await db
    .update(exceptions)
    .set({ status: "resolved", resolvedAt: new Date(), resolution })
    .where(and(eq(exceptions.leagueId, leagueId), eq(exceptions.kind, kind), eq(exceptions.status, "open")))
    .returning();
  return resolved.length;
}
