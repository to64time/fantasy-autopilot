import { actUrl } from "@/lib/act";
import { when } from "@/lib/format";

/**
 * The buttons a move waiting on Kyle gets on the site: Approve / Reject for one an executor may run, Done / Skip for one
 * he makes by hand, Cancel for one he approved that no executor has run yet. Each posts to `decideMove` through the fixed
 * `/api/act/decideMove` (lib/act.ts: a page opened before a deploy still works), which applies it like the alert's own
 * buttons.
 *
 * `executable` is whether the ladder in force lets an executor run the move's type (`lib/decide.ts` canRunType): a move
 * still waiting on Kyle whose type is off the ladder gets Done / Skip, never an Approve that no executor would honour
 * (audit BUG-012: it used to send the row to `submitted`, where the executor's ladder stop held the league).
 */
export function DecisionButtons({ actionId, status, back, executable = true }: { actionId: string; status: string; back: string; executable?: boolean }) {
  const byHand = [{ decision: "done", label: "Done", go: true }, { decision: "reject", label: "Skip" }];
  const buttons: Array<{ decision: string; label: string; go?: boolean }> =
    status === "awaiting_approval" || status === "proposed"
      ? executable
        ? [{ decision: "approve", label: "Approve", go: true }, { decision: "reject", label: "Reject" }]
        : byHand
      : status === "alerted"
        ? byHand
        : status === "submitted"
          ? // Kyle withdraws his Approve before an executor runs it (audit BUG-014).
            [{ decision: "reject", label: "Cancel" }]
          : [];
  if (!buttons.length) return null;
  return (
    <form action={actUrl("decideMove")} method="post" className="row" style={{ gap: 8 }}>
      <input type="hidden" name="id" value={actionId} />
      <input type="hidden" name="back" value={back} />
      {buttons.map((b) => <button key={b.decision} type="submit" name="decision" value={b.decision} className={`btn${b.go ? " go" : ""}`}>{b.label}</button>)}
    </form>
  );
}

/**
 * Undo on a Done Kyle tapped himself, while it is open (audit U-08; his card Dec 22 2026, "Undo for 24 hours"; `until`
 * from `@fa/db` undoDoneUntil): it posts to `undoDoneMove`, which checks again, and the by-hand card is back on the
 * to-do. Nothing once the 24 hours are over, the platform confirmed the move, or the Done was not his tap.
 */
export function UndoDoneButton({ actionId, until, back }: { actionId: string; until: Date | undefined; back: string }) {
  if (!until) return null;
  return (
    <form action={actUrl("undoDoneMove")} method="post" className="row" style={{ gap: 8 }}>
      <input type="hidden" name="id" value={actionId} />
      <input type="hidden" name="back" value={back} />
      <button type="submit" className="btn">Undo Done</button>
      <span className="muted">if you tapped it by mistake: open until {when(until)}</span>
    </form>
  );
}
