/**
 * A 👍 that drafts a by-hand move for the Hawks (the League tab's ideas, league talk, the Brainstorm page, the free
 * agents): the same draft twice the same day is one ledger row. While that row is open it is on the to-do already. Once
 * it has ended, a new 👍 is Kyle asking again: a draft he skipped (or one that expired or failed) comes back as a new
 * revision (`recordIntent`'s `reopenTerminal`, audit BUG-004), and one he marked Done, or one the platform shows made,
 * is answered as done and not drafted twice. Before this, every 👍 on an ended row answered "Already on your to-do."
 * with nothing on it.
 */
import type { ActionStatus } from "@fa/core";
import { type Action, type Db, type FirstStep, type RecordResult, actions, transition } from "@fa/db";
import { and, desc, eq, inArray } from "drizzle-orm";

/** `reopenTerminal` for a 👍 draft: anything that ended without being made is drafted again. */
export function redraftAfter(existing: Pick<Action, "status">): boolean {
  return existing.status !== "reported_done" && existing.status !== "confirmed";
}

/** The answer when the 👍 found its row and drafted nothing: open (on the to-do), or made already. */
export function alreadyDraftedText(status: ActionStatus, opts: { earlier?: boolean } = {}): string {
  if (status === "reported_done") return opts.earlier ? "Already done: you marked this one Done." : "Already done: you marked this one Done today.";
  if (status === "confirmed") return "Already made: the platform shows it.";
  return "Already on your to-do.";
}

/** A sentence for a draft recorded again after an ended one ("" for a first draft). */
export async function redraftNote(db: Db, recorded: Pick<RecordResult, "reopenedFrom">): Promise<string> {
  if (!recorded.reopenedFrom) return "";
  const [prev] = await db.select({ status: actions.status }).from(actions).where(eq(actions.id, recorded.reopenedFrom));
  const why = prev?.status === "cancelled" ? "you skipped the earlier one" : prev?.status === "expired" ? "the earlier one expired" : prev?.status === "failed" ? "the earlier one failed" : "the earlier one was closed";
  return ` Drafted again: ${why}.`;
}

/** A payload with its keys in order and its lists of ids sorted, so the same players in another order are the same move. */
function canonical(x: unknown): string {
  if (Array.isArray(x)) return `[${(x.every((v) => typeof v === "string") ? [...x].sort() : x).map(canonical).join(",")}]`;
  if (x && typeof x === "object") return `{${Object.entries(x as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  return JSON.stringify(x) ?? "null";
}

/**
 * A draft found still `proposed` was stranded: its first step (to the to-do) never happened, so it is live in the
 * ledger and on no list (audit B-31: every later 👍 answered "Already on your to-do." with nothing on it). Finish the
 * step now. `placed` says this call put it on the to-do; `status` is the row's status after the call.
 */
export async function finishDraft(db: Db, live: { id: string; status: ActionStatus }, step: FirstStep): Promise<{ placed: boolean; status: ActionStatus }> {
  if (live.status !== "proposed") return { placed: false, status: live.status };
  const t = await transition(db, { actionId: live.id, from: "proposed", to: step.to, actor: step.actor, ...(step.note !== undefined ? { note: step.note } : {}) });
  if (t.ok) return { placed: true, status: step.to };
  return { placed: false, status: t.reason === "status-mismatch" && t.current ? t.current : live.status };
}

const LIVE_DRAFT: ActionStatus[] = ["proposed", "awaiting_approval", "alerted", "submitted", "reported_done", "confirmed"];

/**
 * A draft of this very move from any night, still open or already made (audit BUG-151). A 👍 draft's key carries its
 * snapshot's date, so the same idea liked again the next night was a second, identical row on the to-do. The 👍 asks
 * here first (`date`: the night it is asked on) and answers from the row found; one that was skipped, expired or failed is not found, so it is drafted again.
 */
export async function liveDraft(db: Db, leagueId: string, type: Action["type"], payload: unknown, date: string): Promise<{ id: string; status: ActionStatus; earlier: boolean } | undefined> {
  const rows = await db
    .select({ id: actions.id, status: actions.status, payload: actions.payload, periodKey: actions.periodKey })
    .from(actions)
    .where(and(eq(actions.leagueId, leagueId), eq(actions.type, type), inArray(actions.status, LIVE_DRAFT)))
    .orderBy(desc(actions.createdAt));
  const want = canonical(payload);
  const found = rows.find((r) => canonical(r.payload) === want);
  return found ? { id: found.id, status: found.status as ActionStatus, earlier: !found.periodKey.endsWith(date) } : undefined;
}
