/**
 * The executor lease: one executor at a time per league (Kyle's PC or the cloud browser). Taken before an executor
 * reads the platform or runs a move, renewed between moves, given back at the end. A holder that dies keeps it only
 * until `expires_at`; the next executor then re-reads the platform before anything, as every write already does.
 */
import { and, eq, or, sql } from "drizzle-orm";
import type { Db } from "./client";
import { executorLeases } from "./schema";

/** Long enough for a full pass (12 rosters plus a few moves at a polite pace), short enough to recover from a crash. */
export const EXECUTOR_LEASE_MS = 15 * 60_000;

export type LeaseResult = { ok: true; expiresAt: Date } | { ok: false; holder: string; expiresAt: Date };

/**
 * Take the league's lease for `holder`, or extend it if `holder` already has it. Fails while another holder's lease
 * runs. Times are the database's clock (`now()`), so a PC clock that runs fast cannot take a lease early; `now` is for tests.
 */
export async function acquireLease(db: Db, leagueId: string, holder: string, opts: { now?: Date; ttlMs?: number } = {}): Promise<LeaseResult> {
  const now = opts.now ? sql`${opts.now.toISOString()}::timestamptz` : sql`now()`;
  const expiresAt = sql`${now} + ${opts.ttlMs ?? EXECUTOR_LEASE_MS} * interval '1 millisecond'`;
  const taken = await db
    .insert(executorLeases)
    .values({ leagueId, holder, acquiredAt: now, expiresAt })
    .onConflictDoUpdate({
      target: executorLeases.leagueId,
      set: { holder, expiresAt, acquiredAt: sql`case when ${executorLeases.holder} = ${holder} then ${executorLeases.acquiredAt} else ${now} end` },
      setWhere: or(eq(executorLeases.holder, holder), sql`${executorLeases.expiresAt} <= ${now}`),
    })
    .returning();
  if (taken[0]) return { ok: true, expiresAt: taken[0].expiresAt };
  const [other] = await db.select().from(executorLeases).where(eq(executorLeases.leagueId, leagueId));
  return { ok: false, holder: other?.holder ?? "unknown", expiresAt: other?.expiresAt ?? new Date(0) };
}

/** Give the lease back (only `holder`'s own); the next executor can take it at once. */
export async function releaseLease(db: Db, leagueId: string, holder: string): Promise<void> {
  await db.update(executorLeases).set({ expiresAt: new Date(0) }).where(and(eq(executorLeases.leagueId, leagueId), eq(executorLeases.holder, holder)));
}

/**
 * Run `fn` holding the league's lease. Returns `{ ran: false }` without calling it when another holder has the lease.
 * `renew` extends the lease (call it between moves); it throws if the lease was lost, so no move runs without it.
 */
export async function withLease<T>(
  db: Db,
  leagueId: string,
  holder: string,
  fn: (renew: () => Promise<void>) => Promise<T>,
  opts: { ttlMs?: number } = {},
): Promise<{ ran: true; value: T } | { ran: false; holder: string; expiresAt: Date }> {
  const first = await acquireLease(db, leagueId, holder, opts);
  if (!first.ok) return { ran: false, holder: first.holder, expiresAt: first.expiresAt };
  const renew = async () => {
    const r = await acquireLease(db, leagueId, holder, opts);
    if (!r.ok) throw new Error(`executor lease for ${leagueId} lost to ${r.holder}; stopping before the next move`);
  };
  try {
    return { ran: true, value: await fn(renew) };
  } finally {
    await releaseLease(db, leagueId, holder);
  }
}
