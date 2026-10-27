import { decideMove } from "@/app/actions";

/**
 * The buttons a move waiting on Kyle gets on the site: Approve / Reject for one the executor may run, Done / Skip for
 * one he makes by hand. Each posts to `decideMove`, which applies it like the alert's own buttons.
 */
export function DecisionButtons({ actionId, status, back }: { actionId: string; status: string; back: string }) {
  const buttons: Array<{ decision: string; label: string; go?: boolean }> =
    status === "awaiting_approval" || status === "proposed"
      ? [{ decision: "approve", label: "Approve", go: true }, { decision: "reject", label: "Reject" }]
      : status === "alerted"
        ? [{ decision: "done", label: "Done", go: true }, { decision: "reject", label: "Skip" }]
        : [];
  if (!buttons.length) return null;
  return (
    <form action={decideMove} className="row" style={{ gap: 8 }}>
      <input type="hidden" name="id" value={actionId} />
      <input type="hidden" name="back" value={back} />
      {buttons.map((b) => <button key={b.decision} type="submit" name="decision" value={b.decision} className={`btn${b.go ? " go" : ""}`}>{b.label}</button>)}
    </form>
  );
}
