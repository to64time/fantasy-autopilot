/**
 * The app's own web push (notifications step 2, Kyle Nov 5 2026; docs/NOTIFICATIONS-APP.md): the phones signed up from
 * the home-screen app, and the number its badge shows (what waits on Kyle, the to-do's "Needs you").
 */
import { randomUUID } from "node:crypto";
import { and, desc, eq, gt, isNull, or, sql } from "drizzle-orm";
import type { Db } from "./client";
import { type PushSubscription, actions, exceptions, pushSubscriptions, scanHits } from "./schema";

export interface NewPushSubscription {
  endpoint: string;
  p256dh: string;
  auth: string;
  device: string;
  userAgent?: string;
}

export class PushSubscriptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PushSubscriptionError";
  }
}

/** Only an https push service endpoint with both keys, each a plausible size. */
export function checkPushSubscription(s: Partial<NewPushSubscription>): NewPushSubscription {
  let url: URL;
  try {
    url = new URL(String(s.endpoint ?? ""));
  } catch {
    throw new PushSubscriptionError("That is not a push endpoint.");
  }
  if (url.protocol !== "https:" || String(s.endpoint).length > 1000) throw new PushSubscriptionError("That is not a push endpoint.");
  const key = (x: unknown, max: number) => typeof x === "string" && /^[A-Za-z0-9_-]+=*$/.test(x) && x.length <= max;
  if (!key(s.p256dh, 200) || !key(s.auth, 100)) throw new PushSubscriptionError("The subscription's keys are missing.");
  return { endpoint: String(s.endpoint), p256dh: s.p256dh!, auth: s.auth!, device: String(s.device ?? "This phone").slice(0, 60) || "This phone", ...(s.userAgent ? { userAgent: String(s.userAgent).slice(0, 300) } : {}) };
}

/** Sign a phone up, or take it back on (the same endpoint signed up again, keys renewed, its errors forgotten). */
export async function savePushSubscription(db: Db, input: NewPushSubscription, now: Date = new Date()): Promise<PushSubscription> {
  const s = checkPushSubscription(input);
  const [row] = await db
    .insert(pushSubscriptions)
    .values({ id: randomUUID(), endpoint: s.endpoint, p256dh: s.p256dh, auth: s.auth, device: s.device, userAgent: s.userAgent ?? null, createdAt: now })
    .onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: { p256dh: s.p256dh, auth: s.auth, device: s.device, userAgent: s.userAgent ?? null, disabledAt: null, lastError: null, lastErrorAt: null } })
    .returning();
  return row!;
}

/** The phones pushes go to. */
export async function activePushSubscriptions(db: Db): Promise<PushSubscription[]> {
  return db.select().from(pushSubscriptions).where(isNull(pushSubscriptions.disabledAt)).orderBy(pushSubscriptions.createdAt);
}

/** Every phone ever signed up, newest first (Settings' list). */
export async function listPushSubscriptions(db: Db): Promise<PushSubscription[]> {
  return db.select().from(pushSubscriptions).orderBy(desc(pushSubscriptions.createdAt));
}

/** Kyle turns a phone off from the list; signing it up again turns it back on. */
export async function disablePushSubscription(db: Db, id: string, now: Date = new Date()): Promise<boolean> {
  const out = await db.update(pushSubscriptions).set({ disabledAt: now }).where(and(eq(pushSubscriptions.id, id), isNull(pushSubscriptions.disabledAt))).returning();
  return out.length > 0;
}

export interface PushResult {
  id: string;
  ok: boolean;
  /** The push service says the subscription no longer exists (404 / 410): it is switched off. */
  gone?: boolean;
  error?: string;
}

/** Note each phone's answer: its last success, or its error (and off when gone). */
export async function markPushResults(db: Db, results: readonly PushResult[], now: Date = new Date()): Promise<void> {
  for (const r of results) {
    if (r.ok) await db.update(pushSubscriptions).set({ lastOkAt: now }).where(eq(pushSubscriptions.id, r.id));
    else await db.update(pushSubscriptions).set({ lastError: (r.error ?? "failed").slice(0, 300), lastErrorAt: now, ...(r.gone ? { disabledAt: now } : {}) }).where(eq(pushSubscriptions.id, r.id));
  }
}

/**
 * What waits on Kyle, the to-do's "Needs you": open exceptions, moves waiting for his Approve (not expired) or by
 * hand, and scan findings not cleared. The app's badge shows it.
 */
export async function waitingOnKyleCount(db: Db, now: Date = new Date()): Promise<number> {
  const count = sql<number>`count(*)::int`;
  // The three counts are independent: asked together, not one after another (audit P-08). The scan findings keep
  // their own fallback (a database without that table yet has none), so they stay a statement of their own.
  const [[x], [a], hits] = await Promise.all([
    db.select({ n: count }).from(exceptions).where(eq(exceptions.status, "open")),
    db
      .select({ n: count })
      .from(actions)
      .where(or(eq(actions.status, "alerted"), and(eq(actions.status, "awaiting_approval"), or(isNull(actions.approvalExpiresAt), gt(actions.approvalExpiresAt, now))))),
    db
      .select({ n: count })
      .from(scanHits)
      .where(isNull(scanHits.clearedAt))
      .then(([h]) => Number(h?.n ?? 0))
      .catch(() => 0),
  ]);
  return Number(x?.n ?? 0) + Number(a?.n ?? 0) + hits;
}
