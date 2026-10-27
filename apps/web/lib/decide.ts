/**
 * Approve / Reject / Done / Skip from the site (BUILD-QUEUE item 4): the same ledger step as the alert links
 * (`applyDecision`, `@fa/core` APPROVAL_TRANSITIONS) with actor `kyle:site`, which the executors count as Kyle's own
 * approval (a valuable player's drop, a trade send). An Approve starts the executor at once when the move's alert
 * stored a wake token (the Hawks); otherwise it runs at the executor's next pass (the PC loop checks every 15 s).
 */
import type { ApprovalDecision } from "@fa/core";
import { type Db, applyDecision } from "@fa/db";
import { statusLabel } from "./format";
import { wakeExecutors, wakeLine } from "./wake";

export const SITE_ACTOR = "kyle:site";
export const SITE_DECISIONS = ["approve", "reject", "done"] as const satisfies readonly ApprovalDecision[];

export function isSiteDecision(x: string): x is ApprovalDecision {
  return (SITE_DECISIONS as readonly string[]).includes(x);
}

export async function decideFromSite(db: Db, input: { actionId: string; decision: ApprovalDecision }, deps: { wake?: typeof wakeExecutors } = {}): Promise<{ ok: boolean; text: string }> {
  const r = await applyDecision(db, { actionIds: [input.actionId], decision: input.decision, actor: SITE_ACTOR });
  const o = r.outcomes[0];
  if (!o || o.reason === "not-found") return { ok: false, text: "That move no longer exists." };
  if (!o.ok) return { ok: false, text: `That move was already handled: it is ${statusLabel(o.status ?? "unknown")}.` };
  if (o.status === "submitted") {
    const wake = await (deps.wake ?? wakeExecutors)(db, [o.actionId]);
    return { ok: true, text: `Approved.${wakeLine(1, wake.woken.length)}` };
  }
  if (o.status === "reported_done") return { ok: true, text: "Marked done: you made it yourself." };
  return { ok: true, text: "Rejected: it will not be made." };
}
