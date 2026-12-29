/**
 * The inbox (Kyle, Nov 5 2026; docs/NOTIFICATIONS-APP.md). Every push the system makes is recorded here first, then
 * rings, waits out the quiet hours, or stays in the inbox, by the league's switch for its group:
 * - six groups (decisions, system warnings, move outcomes, league intel, reminders, reports); per league each rings or
 *   only lands in the inbox (`settings.notify.groups`, default `DEFAULT_RING`: reminders and reports inbox only);
 * - quiet hours 11 PM-7 AM Pacific: a ringing push made then is held to 7 AM, except one due before then (a decision's
 *   lock or its buttons' expiry; the lock check's warning before an early kickoff);
 * - recording never stops a push: when the row cannot be written, the push rings as it always did (never silent).
 * The channels (ntfy, the Slack DM) stay the caller's (`send`); this package only records and decides.
 */
import { randomUUID } from "node:crypto";
import { getTableColumns, and, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import type { Db } from "./client";
import { raiseException, resolveException } from "./exceptions";
import { JOBS_STOPPED_KIND } from "./jobs-alive";
import { editLeagueSettings, SettingsError } from "./site-settings";
import { type LeagueSettings, NOTICE_GROUPS, NOTICE_RINGS, type NoticeDelivery, type NoticeGroup, type NoticeRing, type Notification, actions, exceptions, leagues, notifications } from "./schema";

/** Kyle's defaults (Nov 5 2026): decisions, warnings, outcomes and intel ring; reminders and reports wait in the inbox. */
export const DEFAULT_RING: Readonly<Record<NoticeGroup, NoticeRing>> = { decision: "ring", warning: "ring", outcome: "ring", intel: "ring", reminder: "inbox", report: "inbox" };

export const NOTICE_GROUP_LABELS: Readonly<Record<NoticeGroup, string>> = {
  decision: "Decisions",
  warning: "System warnings",
  outcome: "Move outcomes",
  intel: "League intel",
  reminder: "Reminders",
  report: "Reports",
};

/** The quiet hours (Kyle, Nov 5 2026): 11 PM to 7 AM Pacific. */
export const QUIET_HOURS = { from: 23, to: 7, tz: "America/Los_Angeles" } as const;

export function isNoticeGroup(x: unknown): x is NoticeGroup {
  return typeof x === "string" && (NOTICE_GROUPS as readonly string[]).includes(x);
}

/** Whether a group rings for a league: its switch, else the default. */
export function ringFor(settings: LeagueSettings | undefined, group: NoticeGroup): NoticeRing {
  const set = settings?.notify?.groups?.[group];
  return set && (NOTICE_RINGS as readonly string[]).includes(set) ? set : DEFAULT_RING[group];
}

/** Every group's switch for a league, defaults filled in. */
export function noticeGroups(settings: LeagueSettings | undefined): Record<NoticeGroup, NoticeRing> {
  return Object.fromEntries(NOTICE_GROUPS.map((g) => [g, ringFor(settings, g)])) as Record<NoticeGroup, NoticeRing>;
}

function localParts(d: Date, tz: string): { date: string; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, hour: Number(get("hour")), minute: Number(get("minute")) };
}

/** The instant `hour`:00 reads on calendar day `date` in `tz` (DST-safe through Intl; the planner's `localInstant`). */
function localHour(date: string, hour: number, tz: string): Date {
  let guess = new Date(`${date}T${String(hour).padStart(2, "0")}:00:00Z`);
  for (let i = 0; i < 3; i++) {
    const lp = localParts(guess, tz);
    const diffMin = (hour - lp.hour) * 60 - lp.minute + (lp.date < date ? 1440 : lp.date > date ? -1440 : 0);
    if (!diffMin) break;
    guess = new Date(guess.getTime() + diffMin * 60_000);
  }
  return guess;
}

/** The end of the quiet hours `now` falls in (the next 7 AM Pacific), or undefined outside them. */
export function quietUntil(now: Date, q: { from: number; to: number; tz: string } = QUIET_HOURS): Date | undefined {
  const lp = localParts(now, q.tz);
  if (lp.hour >= q.from) {
    const tomorrow = localParts(new Date(localHour(lp.date, 12, q.tz).getTime() + 86_400_000), q.tz).date;
    return localHour(tomorrow, q.to, q.tz);
  }
  if (lp.hour < q.to) return localHour(lp.date, q.to, q.tz);
  return undefined;
}

export interface NoticeInput {
  /** The league it is about; null for one about the whole system. */
  leagueId: string | null;
  group: NoticeGroup;
  /** What made it ("nfl-plan", "lock-check", ...). */
  kind: string;
  title: string;
  body: string;
  /** The site page a tap opens. */
  path?: string;
  /** The ledger move it is about. */
  actionId?: string;
  /** When it must be acted on by (a decision's lock or buttons' expiry, a lock warning's lock): due before 7 AM, it still rings. */
  dueBy?: Date;
  /**
   * After this, ringing it is wrong (a lock check after its lock): the 7 AM release and the sweep that rings failed
   * pushes again leave it in the inbox unrung (audit BUG-059). Kept in the stored message's JSON as `goodUntil` (ISO),
   * which no channel reads, so the table needs no new column.
   */
  goodUntil?: Date;
  /** Rings whatever the switches and the quiet hours say (the test push Kyle starts by hand); still recorded. */
  alwaysRings?: boolean;
}

/** How a push goes out: the league's switch for its group, then the quiet hours (a push due before 7 AM excepted). */
export function deliveryFor(n: Pick<NoticeInput, "group" | "dueBy" | "alwaysRings">, ring: NoticeRing, now: Date): { delivery: NoticeDelivery; heldUntil?: Date } {
  if (n.alwaysRings) return { delivery: "ring" };
  if (ring === "inbox") return { delivery: "inbox" };
  const until = quietUntil(now);
  if (!until) return { delivery: "ring" };
  // Anything due before 7 AM still rings: a decision, or the lock check's warning before an early kickoff (a London
  // game's lineup locks at 6:30 AM Pacific; held to 7 AM, the warning would come after the lock).
  if (n.dueBy && n.dueBy.getTime() <= until.getTime()) return { delivery: "ring" };
  return { delivery: "held", heldUntil: until };
}

export interface NoticeSendResult {
  delivered: string[];
  failed: Array<{ channel: string; error: string }>;
  /** Every channel this send tried (`@fa/notify` sendPush): one not listed is no longer set up (audit BUG-204). */
  configured?: string[];
}

export interface NoticeOutcome {
  /** The inbox row; undefined when it could not be written (the push rang anyway). */
  id?: string;
  delivery: NoticeDelivery;
  /** The channels' answer, when it rang. */
  result?: NoticeSendResult;
  /** Channels that started failing with this push (a `push-channel-failed` exception was opened for each). */
  newlyFailing?: string[];
}

/** One open exception per failing push channel (audit BUG-084): never blocks a league. */
export const CHANNEL_FAILED = "push-channel-failed";
const channelPrefix = (channel: string) => `${channel} `;

/**
 * Each push's channel answers, kept where Kyle sees them (audit BUG-084: from Nov 6 to Nov 13 ntfy refused every push
 * while Slack delivered, and the error sat unseen in the inbox rows). A channel that fails opens one non-blocking
 * `push-channel-failed` exception on the to-do (kept while it keeps failing); the next push it delivers closes it, and so
 * does the next push whose answer lists the channels it tried without it (`configured`; audit BUG-204: the app's after a
 * 404/410 took its phone off, or ntfy once NTFY_ON was turned off, never delivered again, so theirs stayed open).
 * Returns the channels that started failing with this answer. Never throws.
 */
export async function noteChannelHealth(db: Db, result: NoticeSendResult, opts: { warn?: (message: string, data: Record<string, unknown>) => void } = {}): Promise<string[]> {
  try {
    const open = await db
      .select({ id: exceptions.id, message: exceptions.message })
      .from(exceptions)
      .where(and(eq(exceptions.kind, CHANNEL_FAILED), eq(exceptions.status, "open")));
    const newly: string[] = [];
    for (const f of result.failed) {
      if (newly.includes(f.channel)) continue;
      // One per channel whatever the error says: deduped on the channel's prefix under a lock on it, so two pushes
      // failing at once with different errors open one (audit BUG-208: the check here ran before, outside any lock).
      const raised = await raiseException(db, { kind: CHANNEL_FAILED, message: `${f.channel} is not delivering pushes: ${f.error.slice(0, 300)}`, blocks: false, dedupeOn: channelPrefix(f.channel) });
      if (raised.created) newly.push(f.channel);
    }
    for (const c of result.delivered) {
      for (const e of open.filter((x) => x.message.startsWith(channelPrefix(c)))) await resolveException(db, e.id, `${c} delivered a push again`);
    }
    if (result.configured) {
      for (const e of open) {
        const c = e.message.slice(0, e.message.indexOf(" "));
        if (c && c !== "every" && !result.configured.includes(c) && !result.delivered.includes(c)) await resolveException(db, e.id, `${c} is no longer set up as a push channel`);
      }
    }
    return newly;
  } catch (e) {
    opts.warn?.("push channel health not noted", { error: (e as Error).message });
    return [];
  }
}

/** The channels a send error names (a `PushFailedError`'s `failed`), else none. */
const failedOf = (e: unknown): NoticeSendResult["failed"] => {
  const f = (e as { failed?: unknown }).failed;
  return Array.isArray(f) ? (f as NoticeSendResult["failed"]) : [];
};

const errorText = (r: NoticeSendResult) => (r.failed.length ? r.failed.map((f) => `${f.channel}: ${f.error}`).join("; ") : null);

/**
 * Record a push, then ring it (`send`), hold it to 7 AM, or leave it in the inbox. `message` is what `send` sends,
 * without any secret (no ntfy topic): a held push is sent from it later. `send` gets the row's id (the app's link to it,
 * `/n/<id>`; undefined when the row could not be written) and throws when no channel took the push;
 * the error is noted on the row and thrown on, as callers expect of a push.
 */
export async function deliverNotice(
  db: Db,
  n: NoticeInput,
  message: unknown,
  send: (id: string | undefined) => Promise<NoticeSendResult>,
  opts: {
    now?: Date;
    warn?: (message: string, data: Record<string, unknown>) => void;
    /**
     * The row's id, chosen by a caller that retries the same push (audit BUG-105): the first try writes the row, a
     * retry reuses it (no second inbox row) and sends nothing when the row shows an earlier try got through after all.
     */
    id?: string;
  } = {},
): Promise<NoticeOutcome> {
  const now = opts.now ?? new Date();
  if (opts.id) {
    const [earlier] = await db
      .select()
      .from(notifications)
      .where(eq(notifications.id, opts.id))
      .catch((e: unknown) => {
        opts.warn?.("inbox: the earlier try's row was not read", { id: opts.id, error: (e as Error).message });
        return [];
      });
    if (earlier?.sentAt) return { id: earlier.id, delivery: earlier.delivery, result: { delivered: earlier.channels, failed: [] } };
    if (earlier && earlier.delivery !== "ring") return { id: earlier.id, delivery: earlier.delivery };
    if (earlier) return ringNotice(db, earlier.id, send, opts);
  }
  let ring = DEFAULT_RING[n.group];
  if (n.leagueId) {
    try {
      const [row] = await db.select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, n.leagueId));
      ring = ringFor(row?.settings, n.group);
    } catch (e) {
      opts.warn?.("inbox: league settings not read; the group's default applies", { league: n.leagueId, error: (e as Error).message });
    }
  }
  const decided = deliveryFor(n, ring, now);
  let id: string | undefined = opts.id ?? randomUUID();
  const stored = n.goodUntil ? { ...((message ?? {}) as Record<string, unknown>), goodUntil: n.goodUntil.toISOString() } : message;
  try {
    await db.insert(notifications).values({
      id,
      leagueId: n.leagueId,
      group: n.group,
      kind: n.kind,
      title: n.title,
      body: n.body,
      path: n.path ?? null,
      actionId: n.actionId ?? null,
      message: stored ?? null,
      delivery: decided.delivery,
      heldUntil: decided.heldUntil ?? null,
      createdAt: now,
    });
  } catch (e) {
    opts.warn?.("inbox: the push was not recorded; it rings anyway", { kind: n.kind, error: (e as Error).message });
    id = undefined;
  }
  if (id && decided.delivery !== "ring") return { id, delivery: decided.delivery };
  return ringNotice(db, id, send, opts);
}

/** Ring a recorded push now and note the channels' answer on its row (`id` undefined: the row could not be written). */
async function ringNotice(
  db: Db,
  id: string | undefined,
  send: (id: string | undefined) => Promise<NoticeSendResult>,
  opts: { warn?: (message: string, data: Record<string, unknown>) => void },
): Promise<NoticeOutcome> {
  let result: NoticeSendResult;
  try {
    result = await send(id);
  } catch (e) {
    if (id) await db.update(notifications).set({ error: (e as Error).message }).where(eq(notifications.id, id)).catch(() => undefined);
    // Every channel failed: each is on the to-do (or no channel is set up at all: the error says so).
    await noteChannelHealth(db, { delivered: [], failed: failedOf(e).length ? failedOf(e) : [{ channel: "every", error: (e as Error).message }] }, opts);
    throw e;
  }
  if (id) {
    await db
      .update(notifications)
      .set({ sentAt: new Date(), channels: result.delivered, error: errorText(result) })
      .where(eq(notifications.id, id))
      .catch((e: unknown) => opts.warn?.("inbox: the delivery was not noted", { id, error: (e as Error).message }));
  }
  const newlyFailing = await noteChannelHealth(db, { delivered: [...result.delivered, ...(result.delivered.length ? ["every"] : [])], failed: result.failed, ...(result.configured ? { configured: result.configured } : {}) }, opts);
  return { id, delivery: "ring", result, ...(newlyFailing.length ? { newlyFailing } : {}) };
}

/** When ringing a stored push stops being right (`NoticeInput.goodUntil`), or undefined when it has no such time. */
export function goodUntilOf(row: Pick<Notification, "message">): Date | undefined {
  const raw = (row.message as { goodUntil?: unknown } | null)?.goodUntil;
  if (typeof raw !== "string") return undefined;
  const at = new Date(raw);
  return Number.isNaN(at.getTime()) ? undefined : at;
}

const stillGood = (now: Date) => (row: Notification) => {
  const until = goodUntilOf(row);
  return !until || until.getTime() > now.getTime();
};

/**
 * Held pushes whose time has come and that have not gone out, oldest first. Only those made in the last two days: a
 * push that keeps failing is in the inbox and stops being retried. One past its good-until time stays in the inbox.
 */
export async function dueHeldNotices(db: Db, now: Date = new Date()): Promise<Notification[]> {
  const rows = await db
    .select()
    .from(notifications)
    .where(and(eq(notifications.delivery, "held"), isNull(notifications.sentAt), lte(notifications.heldUntil, now), gte(notifications.createdAt, new Date(now.getTime() - 2 * 86_400_000))))
    .orderBy(notifications.createdAt);
  return rows.filter(stillGood(now));
}

/** A push meant to ring at once that every channel refused is tried again by the sweep for this long (audit R-18). */
export const FAILED_RING_RETRY_MS = 3 * 3_600_000;
/** ... and not in its first minutes: the job that sent it may still be retrying it itself. */
export const FAILED_RING_WAIT_MS = 5 * 60_000;

/**
 * Pushes that were to ring at once and that no channel took (audit R-18): recorded with their error, never marked
 * sent, and until Dec 22 2026 never tried again, so "Approve this bid" could stay in the inbox unrung while Slack and
 * the app's push service both had a bad minute. The sweep that releases held pushes now takes these too, for three
 * hours, with the same claim (`held_until`, unused on a ring row, is the claim's clock). Never one past its good-until
 * time (audit BUG-059: a lock check whose every channel failed at 9:50 is not rung at 10:05, after the 10:00 lock).
 */
export async function dueFailedRings(db: Db, now: Date = new Date()): Promise<Notification[]> {
  const rows = await db
    .select()
    .from(notifications)
    .where(
      and(
        eq(notifications.delivery, "ring"),
        // The site's "jobs have stopped" (audit BUG-066): the sweep runs on those jobs, so by the time it could ring
        // that push, it is false.
        ne(notifications.kind, JOBS_STOPPED_KIND),
        isNull(notifications.sentAt),
        isNotNull(notifications.error),
        or(isNull(notifications.heldUntil), lte(notifications.heldUntil, now)),
        gte(notifications.createdAt, new Date(now.getTime() - FAILED_RING_RETRY_MS)),
        lte(notifications.createdAt, new Date(now.getTime() - FAILED_RING_WAIT_MS)),
      ),
    )
    .orderBy(notifications.createdAt);
  return rows.filter(stillGood(now));
}

/** How long a release keeps the held pushes it claimed: one that dies before sending leaves them to a sweep after this. */
export const HELD_CLAIM_MS = 10 * 60_000;

/**
 * The due held pushes, claimed for this release (audit BUG-101: the 7 AM run and the 15-minute sweep read the same
 * unsent rows and both sent them). The claim is one UPDATE that moves `held_until` ahead by `HELD_CLAIM_MS` on the rows
 * still due, so of two releases at the same moment only one gets each row. The caller then marks them sent
 * (`markNoticesSent`), hands back the ones it could not send (`releaseHeldClaim`: due again at once), or lets a decision
 * that was settled meanwhile rest in the inbox (`settleHeldNotices`). A release that dies in between loses nothing: its
 * rows are due again when the claim runs out. Each row comes back with the `heldUntil` it had before the claim.
 */
export async function claimHeldNotices(db: Db, now: Date = new Date()): Promise<Notification[]> {
  const held = await dueHeldNotices(db, now);
  // The pushes that were to ring at once and reached no channel (audit R-18), claimed the same way.
  const rings = await dueFailedRings(db, now);
  if (!held.length && !rings.length) return [];
  const until = new Date(now.getTime() + HELD_CLAIM_MS);
  const claimed = held.length
    ? await db
        .update(notifications)
        .set({ heldUntil: until })
        .where(and(inArray(notifications.id, held.map((n) => n.id)), eq(notifications.delivery, "held"), isNull(notifications.sentAt), lte(notifications.heldUntil, now)))
        .returning()
    : [];
  const claimedRings = rings.length
    ? await db
        .update(notifications)
        .set({ heldUntil: until })
        .where(and(inArray(notifications.id, rings.map((n) => n.id)), eq(notifications.delivery, "ring"), isNull(notifications.sentAt), or(isNull(notifications.heldUntil), lte(notifications.heldUntil, now))))
        .returning()
    : [];
  const mine = new Set([...claimed, ...claimedRings].map((c) => c.id));
  return [...held, ...rings].filter((n) => mine.has(n.id));
}

/** A claimed held push that was not sent is due again at once (the next sweep retries it), its error noted. */
export async function releaseHeldClaim(db: Db, rows: ReadonlyArray<Pick<Notification, "id" | "heldUntil">>, error: string): Promise<void> {
  for (const r of rows) await db.update(notifications).set({ heldUntil: r.heldUntil, error }).where(and(eq(notifications.id, r.id), isNull(notifications.sentAt)));
}

/**
 * Held decisions whose move was settled while they waited (audit BUG-102): they stay in the inbox and never ring.
 */
export async function settleHeldNotices(db: Db, ids: readonly string[]): Promise<void> {
  if (!ids.length) return;
  await db.update(notifications).set({ delivery: "inbox", heldUntil: null }).where(and(inArray(notifications.id, [...ids]), isNull(notifications.sentAt)));
}

/** A held push went out (or was folded into a summary that did). A row marked sent already keeps its first mark (audit BUG-200). */
export async function markNoticesSent(db: Db, ids: readonly string[], result: NoticeSendResult, now: Date = new Date()): Promise<void> {
  if (!ids.length) return;
  await db.update(notifications).set({ sentAt: now, channels: result.delivered, error: errorText(result) }).where(and(inArray(notifications.id, [...ids]), isNull(notifications.sentAt)));
  await noteChannelHealth(db, { delivered: [...result.delivered, ...(result.delivered.length ? ["every"] : [])], failed: result.failed, ...(result.configured ? { configured: result.configured } : {}) });
}

export async function markNoticesFailed(db: Db, ids: readonly string[], error: string): Promise<void> {
  if (!ids.length) return;
  await db.update(notifications).set({ error }).where(inArray(notifications.id, [...ids]));
}

/** A notice as the inbox lists it: every column but the stored push `message` (the body three times over, never shown there). */
export interface InboxItem extends Omit<Notification, "message"> {
  /** The move it is about, as the ledger has it now. */
  action?: { id: string; status: string; type: string };
}

const { message: _message, ...inboxColumns } = getTableColumns(notifications);

/** The inbox, newest first: every league, or one. */
export async function inboxNotices(db: Db, opts: { leagueId?: string; limit?: number } = {}): Promise<InboxItem[]> {
  const rows = await db
    .select({ n: inboxColumns, a: { id: actions.id, status: actions.status, type: actions.type } })
    .from(notifications)
    .leftJoin(actions, eq(actions.id, notifications.actionId))
    .where(opts.leagueId ? eq(notifications.leagueId, opts.leagueId) : undefined)
    .orderBy(desc(notifications.createdAt))
    .limit(opts.limit ?? 200);
  return rows.map((r) => ({ ...r.n, ...(r.a?.id ? { action: { id: r.a.id, status: r.a.status, type: r.a.type } } : {}) }));
}

/** Unread rows per league (`null` for the system-wide ones). */
export async function unreadNoticeCounts(db: Db): Promise<Map<string | null, number>> {
  const rows = await db
    .select({ leagueId: notifications.leagueId, n: sql<number>`count(*)::int` })
    .from(notifications)
    .where(isNull(notifications.readAt))
    .groupBy(notifications.leagueId);
  return new Map(rows.map((r) => [r.leagueId, Number(r.n)]));
}

/** Mark rows read: the ids given, or every unread row (of one league). Returns how many changed. */
export async function markNoticesRead(db: Db, opts: { ids?: readonly string[]; leagueId?: string; now?: Date } = {}): Promise<number> {
  if (opts.ids && !opts.ids.length) return 0;
  const conds = [isNull(notifications.readAt)];
  if (opts.ids) conds.push(inArray(notifications.id, [...opts.ids]));
  if (opts.leagueId) conds.push(eq(notifications.leagueId, opts.leagueId));
  const out = await db
    .update(notifications)
    .set({ readAt: opts.now ?? new Date() })
    .where(and(...conds))
    .returning();
  return out.length;
}

export async function noticeById(db: Db, id: string): Promise<Notification | undefined> {
  const [row] = await db.select().from(notifications).where(eq(notifications.id, id));
  return row;
}

/**
 * The inbox keeps a league's season (Kyle, Nov 5 2026): rows made before `before` (the league's season start) are
 * removed. Returns how many. `null` is the notices of no league (the watchdog's, the baseball Slack's, the weekly
 * reports'): nothing cleared those (audit P-03), so the planner clears them before the earliest of the leagues' season
 * starts.
 */
export async function clearNoticesBefore(db: Db, leagueId: string | null, before: Date): Promise<number> {
  const out = await db
    .delete(notifications)
    .where(and(leagueId === null ? isNull(notifications.leagueId) : eq(notifications.leagueId, leagueId), lt(notifications.createdAt, before)))
    .returning();
  return out.length;
}

/**
 * Before a season's first games: NFL season 2026 → Aug 1 2026; NBA season 2027 (2026-27) → Aug 1 2026; MLB season 2027
 * → Nov 1 2026 (the winter after the World Series, when a dynasty baseball league's offseason moves start).
 */
export function noticeSeasonStart(sport: "nfl" | "nba" | "mlb" | string, season: number): Date {
  if (sport === "mlb") return localHour(`${season - 1}-11-01`, 0, QUIET_HOURS.tz);
  const year = sport === "nba" ? season - 1 : season;
  return localHour(`${year}-08-01`, 0, QUIET_HOURS.tz);
}

/**
 * Set a league's ring / inbox switches from the site. Every group named must exist and every value be ring or inbox,
 * or nothing is written. Set up database never touches them.
 */
export async function updateNotifyGroups(db: Db, leagueId: string, groups: Partial<Record<string, string>>): Promise<Record<NoticeGroup, NoticeRing>> {
  const entries = Object.entries(groups);
  for (const [g, v] of entries) {
    if (!isNoticeGroup(g)) throw new SettingsError(`"${g}" is not a notification group`);
    if (!(NOTICE_RINGS as readonly string[]).includes(v ?? "")) throw new SettingsError(`"${v}" is not ring or inbox`);
  }
  return editLeagueSettings(db, leagueId, (current) => {
    if (!entries.length) return { result: noticeGroups(current) };
    const next: LeagueSettings = { ...current, notify: { ...current.notify, groups: { ...current.notify?.groups, ...(Object.fromEntries(entries) as Partial<Record<NoticeGroup, NoticeRing>>) } } };
    return { next, result: noticeGroups(next) };
  });
}
