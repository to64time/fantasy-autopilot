/**
 * Every push the jobs send goes through here: ntfy and, when set up, a Slack DM (docs/SETUP.md §4-5), each tried on
 * its own. A channel that fails goes to `warn`; only every channel failing throws (`PushFailedError`).
 */
import { type Db, snapshots } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import { type PushMessage, type PushOutcome, sendPush } from "@fa/notify";
import { and, desc, eq, gte, like } from "drizzle-orm";
import { env } from "./env";

export async function push(m: PushMessage, opts: { fetch?: typeof fetch; warn?: (message: string, data: Record<string, unknown>) => void } = {}): Promise<PushOutcome> {
  const outcome = await sendPush(env.pushChannels(), m, opts.fetch);
  if (outcome.failed.length) opts.warn?.("push channel failed", { failed: outcome.failed, delivered: outcome.delivered });
  return outcome;
}

/** A push that must reach Kyle once, as kept until it does: the text only (the topic and tokens come from the env). */
export interface OutboxPush {
  title: string;
  body: string;
  priority?: 1 | 2 | 3 | 4 | 5;
  tags?: string[];
}

/** The stored text of a push not yet delivered, and the note that it was (snapshots keyed by the push's key). */
export const OUTBOX_KIND = "push-outbox";
export const SENT_KIND = "push-sent";

async function sentAlready(db: Db, leagueId: string, key: string): Promise<boolean> {
  const rows = await db.select({ id: snapshots.id }).from(snapshots).where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, SENT_KIND), eq(snapshots.periodKey, key))).limit(1);
  return rows.length > 0;
}

/**
 * Sends a push that must reach Kyle once, keyed by `key` (the Tuesday scorecard, `scorecard|<period>`): its text is
 * stored first, and its delivery noted only after a channel took it, so a push that fails stays pending for
 * `pendingPushes` (the job's retry, or its next run) instead of being lost, and one already delivered is never sent
 * again (audit BUG-059: the scorecard push was uncaught, and the retry skipped the league as already graded).
 */
export async function deliverOnce(db: Db, input: { leagueId: string; key: string; message: OutboxPush; now?: Date }, send: (m: OutboxPush) => Promise<unknown>): Promise<{ status: "sent" | "already" | "failed"; error?: string }> {
  if (await sentAlready(db, input.leagueId, input.key)) return { status: "already" };
  const now = input.now ?? new Date();
  const [stored] = await db
    .select({ payload: snapshots.payload })
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, input.leagueId), eq(snapshots.kind, OUTBOX_KIND), eq(snapshots.periodKey, input.key)))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  if (JSON.stringify(stored?.payload) !== JSON.stringify(input.message)) await saveSnapshot(db, { leagueId: input.leagueId, source: "worker", kind: OUTBOX_KIND, periodKey: input.key, fetchedAt: now, payload: input.message });
  try {
    await send(input.message);
  } catch (e) {
    return { status: "failed", error: (e as Error).message };
  }
  await saveSnapshot(db, { leagueId: input.leagueId, source: "worker", kind: SENT_KIND, periodKey: input.key, fetchedAt: new Date(), payload: { at: new Date().toISOString() } });
  return { status: "sent" };
}

/** Pushes stored since `since` whose key starts with `prefix` and that never reached Kyle, oldest first, newest text each. */
export async function pendingPushes(db: Db, leagueId: string, opts: { prefix: string; since: Date }): Promise<Array<{ key: string; message: OutboxPush }>> {
  const rows = await db
    .select({ key: snapshots.periodKey, payload: snapshots.payload, at: snapshots.fetchedAt })
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, OUTBOX_KIND), like(snapshots.periodKey, `${opts.prefix}%`), gte(snapshots.fetchedAt, opts.since)))
    .orderBy(snapshots.fetchedAt);
  const latest = new Map<string, OutboxPush>();
  for (const r of rows) if (r.key) latest.set(r.key, r.payload as OutboxPush);
  const out: Array<{ key: string; message: OutboxPush }> = [];
  for (const [key, message] of latest) if (!(await sentAlready(db, leagueId, key))) out.push({ key, message });
  return out;
}
