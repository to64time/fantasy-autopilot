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

/** The lease went to another executor during a pass: stop before the next move. */
export class LeaseLostError extends Error {
  constructor(public readonly leagueId: string, public readonly holder: string) {
    super(`executor lease for ${leagueId} lost to ${holder}; stopping before the next move`);
    this.name = "LeaseLostError";
  }
}

export interface LeaseOptions {
  now?: Date;
  ttlMs?: number;
  /**
   * Whether this lease starts a pass that runs the approved moves (default true): only such a pass stamps `last_pass_at`.
   * `approvedSinceLastPass` counts an Approve as handled once a pass started after it, so a read-only pass (the cloud's
   * roster read, `read`) or a lease taken without running the queue passes false: stamping there would hide a tap made
   * just before it from the PC's quick wake, and the move would wait for the loop's next interval (audit BUG-049).
   */
  runsMoves?: boolean;
}

/**
 * Take the league's lease for `holder`, or extend it if `holder` already has it. Fails while another holder's lease
 * runs. Times are the database's clock (`now()`), so a PC clock that runs fast cannot take a lease early; `now` is for tests.
 */
export async function acquireLease(db: Db, leagueId: string, holder: string, opts: LeaseOptions = {}): Promise<LeaseResult> {
  const stamp = opts.runsMoves !== false;
  for (let attempt = 0; ; attempt++) {
    const now = opts.now ? sql`${opts.now.toISOString()}::timestamptz` : sql`now()`;
    const expiresAt = sql`${now} + ${opts.ttlMs ?? EXECUTOR_LEASE_MS} * interval '1 millisecond'`;
    const taken = await db
      .insert(executorLeases)
      .values({ leagueId, holder, acquiredAt: now, expiresAt, lastPassAt: stamp ? now : null })
      .onConflictDoUpdate({
        target: executorLeases.leagueId,
        set: { holder, expiresAt, lastPassAt: stamp ? now : sql`${executorLeases.lastPassAt}`, acquiredAt: sql`case when ${executorLeases.holder} = ${holder} then ${executorLeases.acquiredAt} else ${now} end` },
        setWhere: or(eq(executorLeases.holder, holder), sql`${executorLeases.expiresAt} <= ${now}`),
      })
      .returning();
    if (taken[0]) return { ok: true, expiresAt: taken[0].expiresAt };
    const [other] = await db.select().from(executorLeases).where(eq(executorLeases.leagueId, leagueId));
    // Released between the two statements: try once more rather than report a lease that ended in 1970.
    if (attempt === 0 && (!other || other.expiresAt.getTime() <= (opts.now ?? new Date()).getTime())) continue;
    return { ok: false, holder: other?.holder ?? "unknown", expiresAt: other?.expiresAt ?? new Date() };
  }
}

/**
 * Extend `holder`'s lease. Never takes one over: every acquire writes its own holder, so a row still naming `holder` proves
 * no other executor took the lease in between (even if it ran out while this one slept). Throws LeaseLostError otherwise.
 */
export async function renewLease(db: Db, leagueId: string, holder: string, opts: { ttlMs?: number } = {}): Promise<void> {
  const renewed = await db
    .update(executorLeases)
    .set({ expiresAt: sql`now() + ${opts.ttlMs ?? EXECUTOR_LEASE_MS} * interval '1 millisecond'` })
    .where(and(eq(executorLeases.leagueId, leagueId), eq(executorLeases.holder, holder)))
    .returning();
  if (!renewed[0]) {
    const [other] = await db.select().from(executorLeases).where(eq(executorLeases.leagueId, leagueId));
    throw new LeaseLostError(leagueId, other?.holder ?? "nobody");
  }
}

/** Give the lease back (only `holder`'s own); the next executor can take it at once. */
export async function releaseLease(db: Db, leagueId: string, holder: string): Promise<void> {
  await db.update(executorLeases).set({ expiresAt: new Date(0) }).where(and(eq(executorLeases.leagueId, leagueId), eq(executorLeases.holder, holder)));
}

/**
 * Whether `lease` is one an earlier run of this PC executor left behind when it was stopped mid-pass (Ctrl+C, a closed
 * window): a "pc:<host>:<pid>" holder on this host, still unexpired, from another pid that is no longer running. A
 * released or expired lease, another machine's, the cloud's, or a live process's is never one.
 */
export function ownStoppedLease(lease: { holder: string; expiresAt: Date } | undefined, me: { host: string; pid: number }, isAlive: (pid: number) => boolean, now = new Date()): boolean {
  const m = lease?.holder.match(/^pc:(.+):(\d+)$/);
  if (!lease || !m || lease.expiresAt.getTime() <= now.getTime()) return false;
  return m[1] === me.host && Number(m[2]) !== me.pid && !isAlive(Number(m[2]));
}

/** The league's lease row, if any. */
export async function currentLease(db: Db, leagueId: string): Promise<{ holder: string; expiresAt: Date } | undefined> {
  const [row] = await db.select().from(executorLeases).where(eq(executorLeases.leagueId, leagueId));
  return row ? { holder: row.holder, expiresAt: row.expiresAt } : undefined;
}

/**
 * Run `fn` holding the league's lease. Returns `{ ran: false }` without calling it when another holder has the lease.
 * `renew` extends the lease (call it between moves; it never stamps `last_pass_at`); it throws LeaseLostError if another
 * executor took it, so no move runs without it. `runsMoves: false` for a pass that does not run the approved moves (audit
 * BUG-049). A failed release is logged, not thrown: the lease runs out on its own, and the pass's own result (or error) is
 * what the caller needs.
 */
export async function withLease<T>(
  db: Db,
  leagueId: string,
  holder: string,
  fn: (renew: () => Promise<void>) => Promise<T>,
  opts: { ttlMs?: number; runsMoves?: boolean; onReleaseError?: (e: unknown) => void } = {},
): Promise<{ ran: true; value: T } | { ran: false; holder: string; expiresAt: Date }> {
  const first = await acquireLease(db, leagueId, holder, opts);
  if (!first.ok) return { ran: false, holder: first.holder, expiresAt: first.expiresAt };
  try {
    return { ran: true, value: await fn(() => renewLease(db, leagueId, holder, opts)) };
  } finally {
    await releaseLease(db, leagueId, holder).catch((e) => (opts.onReleaseError ?? ((err) => console.error(`executor lease release failed (it runs out on its own): ${(err as Error).message}`)))(e));
  }
}
