/**
 * A 👍 that drafts a by-hand move for the Hawks (the League tab's ideas, league talk, the Brainstorm page, the free
 * agents): the same draft twice the same day is one ledger row. While that row is open it is on the to-do already. Once
 * it has ended, a new 👍 is Kyle asking again: a draft he skipped (or one that expired or failed) comes back as a new
 * revision (`recordIntent`'s `reopenTerminal`, audit BUG-004), and one he marked Done, or one the platform shows made,
 * is answered as done and not drafted twice. Before this, every 👍 on an ended row answered "Already on your to-do."
 * with nothing on it.
 */
import type { ActionStatus } from "@fa/core";
import { type Action, type Db, type RecordResult, actions } from "@fa/db";
import { eq } from "drizzle-orm";

/** `reopenTerminal` for a 👍 draft: anything that ended without being made is drafted again. */
export function redraftAfter(existing: Pick<Action, "status">): boolean {
  return existing.status !== "reported_done" && existing.status !== "confirmed";
}

/** The answer when the 👍 found its row and drafted nothing: open (on the to-do), or made already. */
export function alreadyDraftedText(status: ActionStatus): string {
  if (status === "reported_done") return "Already done: you marked this one Done today.";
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
