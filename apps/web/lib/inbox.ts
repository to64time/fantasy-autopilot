/**
 * The inbox's words (Kyle, Nov 5 2026; docs/NOTIFICATIONS-APP.md): each push's group, how it went out, the state of the
 * move it is about, and where a tap goes. Pure, so tested without a page.
 */
import { type Db, type InboxItem, NOTICE_GROUP_LABELS, type NoticeGroup, actions, isNoticeGroup, notifications } from "@fa/db";
import { and, desc, eq, getTableColumns, gt, lt, sql } from "drizzle-orm";
import { INBOX_PAGE } from "./paging";
import { sitePath } from "./session";
import { when } from "./format";

export function groupLabel(g: string): string {
  return isNoticeGroup(g) ? NOTICE_GROUP_LABELS[g] : g;
}

/** The tag's tone per group: decisions and warnings stand out. */
export function groupTone(g: string): "" | "warn" | "bad" | "good" {
  return g === "decision" ? "warn" : g === "warning" ? "bad" : g === "outcome" ? "good" : "";
}

/** How a push went out, in a few words. */
export function deliveryText(n: { delivery: string; sentAt: Date | null; heldUntil: Date | null; channels: string[]; error: string | null }, now: Date = new Date()): string {
  if (n.delivery === "inbox") return "Inbox only";
  if (n.delivery === "held" && !n.sentAt) return n.heldUntil ? `Quiet hours: rings ${when(n.heldUntil, now)}` : "Quiet hours";
  // A channel that failed while another rang is said, not hidden (audit BUG-084).
  // A held push says when it rang: the release after the quiet hours can run later than 7 AM.
  if (n.sentAt) return `Rang${n.delivery === "held" ? ` after quiet hours, ${when(n.sentAt, now)}` : ""} (${n.channels.join(" + ") || "sent"})${n.error ? `; failed on ${n.error.slice(0, 120)}` : ""}`;
  return n.error ? `Not delivered: ${n.error.slice(0, 120)}` : "Sending";
}

const STATUS: Record<string, string> = {
  proposed: "proposed",
  awaiting_approval: "waiting for your Approve",
  alerted: "waiting for you (by hand)",
  submitted: "approved, waiting for an executor",
  confirmed: "saved (confirmed on the platform)",
  reported_done: "done (you said so)",
  failed: "not made",
  expired: "expired",
  cancelled: "cancelled",
};

export function moveStateText(status: string): string {
  return `The move: ${STATUS[status] ?? status}.`;
}

/** Where a tap on a row (or, from step 2, on its notification) goes: `/n/<id>` marks it read, then opens its page. */
export function noticeHref(id: string): string {
  return `/n/${encodeURIComponent(id)}`;
}

/**
 * The page `/n/<id>` opens: the push's own page when it is a path on this site, else its league's inbox, on the page
 * of older alerts that holds its row when `olderFrom` is given (the inbox shows 50 at a time: audit U-05).
 */
export function noticeTarget(n: { id: string; path: string | null; leagueId: string | null }, olderFrom?: Date): string {
  const u = n.path ? sitePath(n.path) : undefined;
  if (u) return `${u.pathname}${u.search}${u.hash}`;
  const page = olderFrom ? `?before=${encodeURIComponent(new Date(olderFrom.getTime() + 1).toISOString())}` : "";
  return `${n.leagueId ? `/inbox/${encodeURIComponent(n.leagueId)}` : "/inbox"}${page}#n-${n.id}`;
}

const { message: _message, ...inboxColumns } = getTableColumns(notifications);

/** One page of the inbox, newest first: `@fa/db` inboxNotices with a `before` (the rows made before that time). */
export async function inboxPage(db: Db, opts: { leagueId?: string; before?: Date; limit: number }): Promise<InboxItem[]> {
  const rows = await db
    .select({ n: inboxColumns, a: { id: actions.id, status: actions.status, type: actions.type } })
    .from(notifications)
    .leftJoin(actions, eq(actions.id, notifications.actionId))
    .where(and(opts.leagueId ? eq(notifications.leagueId, opts.leagueId) : undefined, opts.before ? lt(notifications.createdAt, opts.before) : undefined))
    .orderBy(desc(notifications.createdAt))
    .limit(opts.limit);
  return rows.map((r) => ({ ...r.n, ...(r.a?.id ? { action: { id: r.a.id, status: r.a.status, type: r.a.type } } : {}) }));
}

/** Whether a row with no page of its own is past the inbox's first page (its league's tab, as `noticeTarget` opens). */
export async function pastFirstInboxPage(db: Db, n: { leagueId: string | null; createdAt: Date }): Promise<boolean> {
  const [row] = await db
    .select({ newer: sql<number>`count(*)::int` })
    .from(notifications)
    .where(and(n.leagueId ? eq(notifications.leagueId, n.leagueId) : undefined, gt(notifications.createdAt, n.createdAt)));
  return (row?.newer ?? 0) >= INBOX_PAGE;
}

/** The groups in Settings' order, with a line on what each holds. */
export const GROUP_HELP: ReadonlyArray<{ group: NoticeGroup; help: string }> = [
  { group: "decision", help: "Approve / Reject on lineups, pickups and trades, and the reminder before a lock" },
  { group: "warning", help: "Sign-in needed, stale data, a held plan, a lineup not saved before its lock" },
  { group: "outcome", help: "Saved on the platform, could not be confirmed, not made, the Hawks' lineup changes" },
  { group: "intel", help: "League talk on Slack, free agents who would start, trade ideas and digests, your scans" },
  { group: "reminder", help: "Contract and trade deadlines, 14 and 3 days out" },
  { group: "report", help: "The Tuesday scorecard" },
];
