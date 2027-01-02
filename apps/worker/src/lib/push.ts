/**
 * Every push the jobs send goes through here: recorded in the inbox first (`@fa/db` `deliverNotice`, Kyle Nov 5 2026,
 * docs/NOTIFICATIONS-APP.md), then rung on ntfy and, when set up, a Slack DM (docs/SETUP.md §4-5), each tried on its
 * own, or held to 7 AM for the quiet hours, or left in the inbox, by the league's switch for its group. A channel that
 * fails goes to `warn`; only every channel failing throws (`PushFailedError`).
 */
import { type Db, type NoticeDelivery, type NoticeGroup, type Notification, actions, activePushSubscriptions, claimHeldNotices, deliverNotice, leagues, markNoticesSent, markPushResults, noteChannelHealth, releaseHeldClaim, settleHeldNotices, snapshots, waitingOnKyleCount } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import { type PushChannels, type PushMessage, type PushOutcome, fromStored, sendAppPush, sendPush, storedMessage } from "@fa/notify";
import { and, desc, eq, gte, inArray, like } from "drizzle-orm";
import { env } from "./env";

/** What a push is about, for the inbox: its league (null = the whole system), group, kind, the page a tap opens, the move. */
export interface PushNotice {
  leagueId: string | null;
  group: NoticeGroup;
  kind: string;
  path?: string;
  actionId?: string;
  /** When a decision must be made by: one due before the quiet hours end still rings. */
  dueBy?: Date;
  /** After this a ring is wrong (a lock check after its lock): no later release or sweep rings it (audit BUG-059). */
  goodUntil?: Date;
  /** Rings whatever the switches and the quiet hours say (the test push). */
  alwaysRings?: boolean;
}

/** Where the app's notification goes when tapped, and the tag that lets a newer push about the same move replace it. */
export interface AppTarget {
  url: string;
  tag?: string;
}

/**
 * The app channel for one push (docs/NOTIFICATIONS-APP.md step 2): every phone signed up, with the badge (what waits on
 * Kyle). None until the VAPID keys are set and a phone has signed up, so nothing changes before then.
 */
export async function appChannel(db: Db, target: AppTarget, opts: { warn?: (message: string, data: Record<string, unknown>) => void } = {}): Promise<PushChannels["app"]> {
  return (await appChannelState(db, target, opts)).app;
}

/** The app channel, and whether it is known to be set up or not (false when the phones could not be read). */
async function appChannelState(db: Db, target: AppTarget, opts: { warn?: (message: string, data: Record<string, unknown>) => void }): Promise<{ app: PushChannels["app"]; known: boolean }> {
  const vapid = env.vapid();
  if (!vapid) return { app: undefined, known: true };
  let known = true;
  const subs = await activePushSubscriptions(db).catch((e: unknown) => {
    opts.warn?.("app push: the phones were not read", { error: (e as Error).message });
    known = false;
    return [];
  });
  if (!subs.length) return { app: undefined, known };
  const app: NonNullable<PushChannels["app"]> = {
    send: async (m) => {
      const badge = await waitingOnKyleCount(db).catch(() => undefined);
      const results = await sendAppPush(vapid, subs, { title: m.ntfy.title, body: m.ntfy.body, url: target.url, ...(target.tag ? { tag: target.tag } : {}), ...(badge !== undefined ? { badge } : {}) });
      await markPushResults(db, results).catch(() => undefined);
      if (!results.some((r) => r.ok)) throw new Error(results.map((r) => r.error).join("; ") || "no phone took it");
    },
  };
  return { app, known: true };
}

/**
 * One push on every channel: ntfy, the Slack DM when set up, and the app's phones when signed up. The outcome names the
 * channels set up (`configured`), so an exception about one that is not (ntfy turned off, the app's last phone gone)
 * closes (audit BUG-204); left out when the phones could not be read, since then nobody knows about the app's.
 */
export async function sendEverywhere(db: Db, m: PushMessage, target: AppTarget, opts: { fetch?: typeof fetch; warn?: (message: string, data: Record<string, unknown>) => void } = {}): Promise<PushOutcome> {
  const { app, known } = await appChannelState(db, target, opts);
  const channels: PushChannels = { ...env.pushChannels(), ...(app ? { app } : {}) };
  const out = await sendPush(channels, m, opts.fetch);
  if (!known) return out;
  const configured: PushOutcome["delivered"] = [...(channels.ntfyServer ? (["ntfy"] as const) : []), ...(channels.slack ? (["slack"] as const) : []), ...(channels.app ? (["app"] as const) : [])];
  return { ...out, configured };
}

export async function push(
  db: Db,
  notice: PushNotice,
  m: PushMessage,
  opts: {
    fetch?: typeof fetch;
    warn?: (message: string, data: Record<string, unknown>) => void;
    now?: Date;
    /** The inbox row's id, the same on every try of one push (audit BUG-105): a retry reuses the row, and sends nothing once it shows as sent. */
    noticeId?: string;
  } = {},
): Promise<PushOutcome & { delivery: NoticeDelivery }> {
  const out = await deliverNotice(
    db,
    { ...notice, title: m.ntfy.title, body: m.ntfy.body },
    storedMessage(m),
    async (id) => {
      // A tap opens the inbox row, which marks it read and opens its page; without a row, the page itself.
      const target = { url: id ? `/n/${id}` : (notice.path ?? "/inbox"), ...(notice.actionId ? { tag: `move-${notice.actionId}` } : {}) };
      const outcome = await sendEverywhere(db, m, target, opts);
      if (outcome.failed.length) opts.warn?.("push channel failed", { failed: outcome.failed, delivered: outcome.delivered });
      return outcome;
    },
    { warn: opts.warn, ...(opts.now ? { now: opts.now } : {}), ...(opts.noticeId ? { id: opts.noticeId } : {}) },
  );
  // A channel that just started failing while another delivered (audit BUG-084): one warning on every channel, outside
  // the inbox (no loop through this function); the exception it opened stays on the to-do until the channel delivers.
  if (out.newlyFailing?.length && out.result?.delivered.length) {
    const failing = out.result.failed.filter((f) => out.newlyFailing!.includes(f.channel));
    const warning: PushMessage = {
      ntfy: {
        topic: m.ntfy.topic,
        title: `Pushes are failing on ${failing.map((f) => f.channel).join(" and ")}`,
        body: `${failing.map((f) => `• ${f.channel}: ${f.error.slice(0, 200)}`).join("\n")}\nThis push reached you on ${out.result.delivered.join(" and ")}. Fix the failing channel (docs/SETUP.md §5 for Slack, §14 for the app); it is on the to-do until it delivers again.`,
        priority: 4,
      },
    };
    await sendEverywhere(db, warning, { url: "/exceptions" }, opts).catch((e: unknown) => opts.warn?.("channel warning not sent", { error: (e as Error).message }));
  }
  return { delivered: (out.result?.delivered ?? []) as PushOutcome["delivered"], failed: (out.result?.failed ?? []) as PushOutcome["failed"], delivery: out.delivery };
}

/** More than this many held pushes for one league go out at 7 AM as one summary (decisions always on their own). */
export const HELD_SUMMARY_OVER = 3;

/** The ledger statuses in which a move still waits for Kyle's answer. */
const AWAITING: ReadonlySet<string> = new Set(["proposed", "awaiting_approval", "alerted"]);

/**
 * The pushes the quiet hours held, sent once 7 AM has come: a decision on its own (its buttons), the rest on their own
 * too unless more than three wait for a league, then one summary naming them. Booked by `daily-planner` for 7:00 AM
 * Pacific, and swept by `scans-dispatch` every 15 minutes, so a missed booking still goes out. Each release claims its
 * rows first (`claimHeldNotices`, audit BUG-101), so the 7 AM run and a sweep at the same moment never both send one. A
 * send that fails hands its rows back: held for the next sweep (two days at most). A decision whose move was settled
 * while it waited (saved, cancelled, expired, or approved on the site: no longer open) does not ring (audit BUG-102);
 * it stays in the inbox.
 */

export async function releaseHeld(
  db: Db,
  deps: { now?: Date; topic: string; send: (m: PushMessage, target: AppTarget) => Promise<PushOutcome>; warn?: (message: string, data: Record<string, unknown>) => void },
): Promise<{ sent: number; failed: number }> {
  const now = deps.now ?? new Date();
  const claimed = await claimHeldNotices(db, now);
  if (!claimed.length) return { sent: 0, failed: 0 };
  let due = claimed;
  const moveIds = [...new Set(claimed.filter((n) => n.group === "decision" && n.actionId).map((n) => n.actionId!))];
  if (moveIds.length) {
    try {
      const status = new Map((await db.select({ id: actions.id, status: actions.status }).from(actions).where(inArray(actions.id, moveIds))).map((a) => [a.id, a.status]));
      const settled = claimed.filter((n) => n.group === "decision" && n.actionId && status.has(n.actionId) && !AWAITING.has(status.get(n.actionId)!));
      if (settled.length) {
        await settleHeldNotices(db, settled.map((n) => n.id));
        due = claimed.filter((n) => !settled.includes(n));
      }
    } catch (e) {
      // The ledger was not read: the decisions ring as they always did (never silent).
      deps.warn?.("held decisions not checked against the ledger; they ring", { error: (e as Error).message });
    }
  }
  if (!due.length) return { sent: 0, failed: 0 };
  const heldAt = new Map(due.map((n) => [n.id, n.heldUntil]));
  const names = new Map((await db.select({ id: leagues.id, name: leagues.name }).from(leagues)).map((l) => [l.id, l.name]));
  const byLeague = new Map<string | null, Notification[]>();
  for (const n of due) byLeague.set(n.leagueId, [...(byLeague.get(n.leagueId) ?? []), n]);
  const batches: Array<{ ids: string[]; message: PushMessage; target: AppTarget }> = [];
  for (const [leagueId, rows] of byLeague) {
    const decisions = rows.filter((r) => r.group === "decision");
    const rest = rows.filter((r) => r.group !== "decision");
    const one = (r: Notification) => ({ ids: [r.id], message: fromStored(r, deps.topic), target: { url: `/n/${r.id}`, ...(r.actionId ? { tag: `move-${r.actionId}` } : {}) } });
    for (const r of decisions) batches.push(one(r));
    if (rest.length > HELD_SUMMARY_OVER) {
      const who = (leagueId && names.get(leagueId)) || "Fantasy Autopilot";
      batches.push({
        ids: rest.map((r) => r.id),
        message: { ntfy: { topic: deps.topic, title: `${who}: ${rest.length} alerts ${rest.some((r) => r.delivery === "ring") ? "that could not ring earlier" : "from overnight"}`, body: `${rest.map((r) => `• ${r.title}`).join("\n")}\nEach is in the inbox.`, priority: 3, tags: ["bell"] } },
        target: { url: leagueId ? `/inbox/${encodeURIComponent(leagueId)}` : "/inbox" },
      });
    } else for (const r of rest) batches.push(one(r));
  }
  let sent = 0;
  let failed = 0;
  for (const b of batches) {
    let outcome: PushOutcome;
    try {
      outcome = await deps.send(b.message, b.target);
    } catch (e) {
      await releaseHeldClaim(db, b.ids.map((id) => ({ id, heldUntil: heldAt.get(id) ?? now })), (e as Error).message).catch(() => undefined);
      // Every channel refused the held push: each is on the to-do (audit BUG-084).
      const refused = (e as { failed?: Array<{ channel: string; error: string }> }).failed;
      await noteChannelHealth(db, { delivered: [], failed: refused?.length ? refused : [{ channel: "every", error: (e as Error).message }] });
      deps.warn?.("held push not sent; the next sweep tries again", { title: b.message.ntfy.title, error: (e as Error).message });
      failed += b.ids.length;
      continue;
    }
    // It went out: a mark that fails is tried once more, and is never read as a failed send (the claim used to be handed
    // back, so the next sweep sent the push again, and an "every channel" exception was opened for a push that was sent).
    // If both fail, the claim keeps it from going out again until it runs out.
    try {
      await markNoticesSent(db, b.ids, outcome, new Date());
    } catch {
      await markNoticesSent(db, b.ids, outcome, new Date()).catch((e: unknown) =>
        deps.warn?.("held push sent but not marked sent; its claim holds it for 10 minutes", { title: b.message.ntfy.title, error: (e as Error).message }),
      );
    }
    sent += b.ids.length;
  }
  return { sent, failed };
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

/** An error that reads as the database being unreachable (the connection, not a query's own fault). */
export function databaseDown(e: unknown): boolean {
  const text = `${(e as { code?: string })?.code ?? ""} ${(e as Error)?.message ?? ""}`;
  return /ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|CONNECT_TIMEOUT|CONNECTION_(CLOSED|ENDED|DESTROYED)|connection terminated|too many clients|max client|remaining connection slots|the database system is|failed to connect/i.test(text);
}

/**
 * A push that needs no database (audit, Dec 1 2026: with Supabase unreachable every job failed before it could push,
 * the watchdog too, and nothing told Kyle): straight to the channels set in the environment (the Slack DM; ntfy when
 * on). No inbox row and no app push, since both live in the database. Never throws.
 */
export async function pushDirect(title: string, body: string, opts: { fetch?: typeof fetch; warn?: (message: string, data: Record<string, unknown>) => void } = {}): Promise<PushOutcome> {
  try {
    const out = await sendPush(env.pushChannels(), { ntfy: { topic: env.ntfyTopic(), title, body, priority: 5, tags: ["warning"] } }, opts.fetch ?? fetch);
    for (const f of out.failed) opts.warn?.("direct push failed on a channel", f);
    return out;
  } catch (e) {
    opts.warn?.("direct push failed", { error: (e as Error).message });
    return { delivered: [], failed: [] };
  }
}
