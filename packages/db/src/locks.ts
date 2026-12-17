/**
 * A transaction-scoped advisory lock on a text key (audit BUG-053): two callers doing check-then-insert on the same key
 * (raising the same exception, asking for the same read) run one after the other, so the second sees the first's row.
 * Released when the transaction ends; no table or migration needed, and it works through a transaction-mode pooler.
 */
import { sql } from "drizzle-orm";
import type { Db } from "./client";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** A lock-taking transaction waits this long for its lock, and each of its statements may run this long (audit R-11). */
export const LOCK_TIMEOUT_MS = 10_000;
export const LOCKED_STATEMENT_TIMEOUT_MS = 60_000;

const bounds = sql`select set_config('lock_timeout', ${String(LOCK_TIMEOUT_MS)}, true), set_config('statement_timeout', ${String(LOCKED_STATEMENT_TIMEOUT_MS)}, true)`;

/**
 * Bound this transaction's waits (audit R-11): a transaction left open by a frozen or killed process holds its row or
 * advisory lock until the server drops the session, and every caller behind it used to wait with no limit (a run until
 * its `maxDuration`, a site button until Vercel's function limit). `set_config(..., true)` is `SET LOCAL`: it ends with
 * the transaction, so it works through a pooler in either mode, where a session setting or a start-up parameter may
 * not reach the server. A wait past the limit fails the statement and with it the transaction; nothing is half
 * written. Call it first in a transaction that takes a lock.
 */
export async function boundWaits(tx: Db | Tx): Promise<void> {
  await tx.execute(bounds);
}

export async function lockKey(tx: Db | Tx, key: string): Promise<void> {
  // One statement: the subquery (volatile, so never flattened) sets the limits before the lock is asked for.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0)) from (${bounds}) as bounded`);
}
