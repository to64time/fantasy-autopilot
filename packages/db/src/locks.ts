/**
 * A transaction-scoped advisory lock on a text key (audit BUG-053): two callers doing check-then-insert on the same key
 * (raising the same exception, asking for the same read) run one after the other, so the second sees the first's row.
 * Released when the transaction ends; no table or migration needed, and it works through a transaction-mode pooler.
 */
import { sql } from "drizzle-orm";
import type { Db } from "./client";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export async function lockKey(tx: Db | Tx, key: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}
