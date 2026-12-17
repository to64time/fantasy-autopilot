/**
 * A write the platform took although its ledger row had ended meanwhile (audit B-06): Kyle's Reject, or an expiry,
 * landed while an executor was mid-save, so the executor's `submitted → confirmed` was refused. The row keeps its
 * status; here the ledger gets an event with what the platform shows and an exception that holds nothing
 * (`blocks: false`), so the move no longer reads as never made. The caller tells Kyle.
 */
import type { Db } from "./client";
import { raiseException } from "./exceptions";
import { recordWriteAfterEnd } from "./ledger";

/** The exception's kind. It never holds a league: it only says what happened. */
export const WROTE_AFTER_END = "wrote-after-end";

export async function reportWriteAfterEnd(
  db: Db,
  input: { leagueId: string; actionId: string; actor: string; note: string; platformRef: string },
): Promise<{ recorded: boolean; status: string | null; exceptionId?: string; created?: boolean }> {
  const r = await recordWriteAfterEnd(db, { actionId: input.actionId, actor: input.actor, note: input.note.slice(0, 2000), platformRef: input.platformRef });
  // A row still open is the caller's to confirm the usual way: nothing to report.
  if (!r.recorded) return r;
  const raised = await raiseException(db, { leagueId: input.leagueId, actionId: input.actionId, kind: WROTE_AFTER_END, message: input.note.slice(0, 2000), blocks: false });
  return { ...r, exceptionId: raised.id, created: raised.created };
}
