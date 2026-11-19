/**
 * Observation mode: store the plan as a snapshot and its intents in the action ledger, so the
 * Week 6 log shows exactly what the system would have done, when, and from which inputs.
 * Recording twice for the same plan contents is a no-op thanks to the idempotency key.
 */
import type { ActionStatus } from "@fa/core";
import type { Action, Db, EndingEvent } from "@fa/db";
import { mayHaveReachedPlatform, recordIntent, rejectedByKyle, restampOpenAction, transition } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import type { Plan } from "./index";

type Intent = Plan["intents"][number];

function explanationOf(plan: Plan, intent: Intent) {
  // `expected` lives here, never in the payload: the idempotency key must not change when a forecast does.
  return { summary: intent.summary, winProbability: plan.winProbability, myTotal: plan.myTotal, ...(intent.expected ? { expected: intent.expected } : {}), ...(intent.approval ? { approval: intent.approval } : {}) };
}

function provenanceOf(plan: Plan, snapshotId: string) {
  return { snapshotIds: [snapshotId], modelVersion: plan.modelVersion, seed: plan.seed };
}

export interface RecordedPlan {
  snapshotId: string;
  /**
   * Each intent's ledger row: `created` when this plan recorded it (a new move, or a new revision of one whose earlier
   * row ended), `status` the row's status after recording, `approval` when the move needs Kyle's own approval whatever
   * the ladder says (a valuable player's drop).
   */
  actions: Array<{ id: string; type: string; created: boolean; summary: string; status: ActionStatus; reopenedFrom?: string; approval?: string }>;
}

/**
 * When a plan in recommend mode records a move again whose latest row has ended (audit BUG-004): the planner proposes a
 * move only when the roster read still differs from it, so a move that ended without reaching Yahoo (failed before
 * anything was posted, expired, closed by the system) is proposed again as a new revision, alerted with live buttons.
 * Never one Kyle rejected himself. One that may have reached Yahoo (confirmed, reported done, posted and not confirmed)
 * only when the roster read the plan stands on is newer than the row's end, so a stale read never re-proposes a move
 * already made; and a confirmed or reported-done move only when it is a lineup (a confirmed waiver claim stays pending
 * until Yahoo runs waivers, so the player still reads as a free agent).
 */
export function planReopenRule(intent: Pick<Intent, "type">, rosterReadAt: Date | undefined) {
  return (existing: Action, ending: EndingEvent | undefined): boolean => {
    if (rejectedByKyle(existing, ending)) return false;
    if (!mayHaveReachedPlatform(existing, ending)) return true;
    if (intent.type !== "set_lineup" && existing.status !== "failed") return false;
    const endedAt = ending?.at ?? existing.updatedAt;
    return !!rosterReadAt && rosterReadAt.getTime() > endedAt.getTime();
  };
}

export async function recordPlan(db: Db, plan: Plan, opts: { actor?: string; mode: "observe" | "recommend"; rosterReadAt?: Date } = { mode: "observe" }): Promise<RecordedPlan> {
  const snapshotId = await saveSnapshot(db, {
    leagueId: plan.leagueId,
    source: "planner",
    kind: "plan",
    periodKey: plan.periodKey,
    fetchedAt: new Date(plan.generatedAt),
    // When the roster the plan stands on was read from Yahoo: the executor merges a lineup against a newer save than
    // that read when one exists (audit BUG-090).
    payload: opts.rosterReadAt ? { ...plan, rosterReadAt: opts.rosterReadAt.toISOString() } : plan,
  });
  const actions: RecordedPlan["actions"] = [];
  for (const intent of plan.intents) {
    const r = await recordIntent(db, {
      leagueId: plan.leagueId,
      period: plan.period,
      type: intent.type,
      payload: intent.payload,
      actor: opts.actor ?? "planner",
      explanation: explanationOf(plan, intent),
      provenance: provenanceOf(plan, snapshotId),
      note: `${opts.mode} mode`,
      // Observe mode records only (each row is closed at once), so it never reopens: that would add a row per run.
      ...(opts.mode === "recommend" ? { reopenTerminal: planReopenRule(intent, opts.rosterReadAt) } : {}),
    });
    // In observe mode nothing is sent: the intent is recorded, then closed as cancelled with the reason.
    let status = r.action.status;
    if (r.created && opts.mode === "observe") {
      const t = await transition(db, { actionId: r.action.id, from: "proposed", to: "cancelled", actor: "policy", note: "observe mode: recorded only" });
      if (t.ok) status = t.action.status;
    }
    actions.push({ id: r.action.id, type: intent.type, created: r.created, summary: intent.summary, status, ...(r.reopenedFrom ? { reopenedFrom: r.reopenedFrom } : {}), ...(intent.approval ? { approval: intent.approval } : {}) });
  }
  return { snapshotId, actions };
}

/**
 * Before this plan's alert goes out: every row it alerts that an earlier plan recorded (same move, so the same row) is
 * re-pointed at this plan, so the summary Kyle approves and the roster read the executor merges against are this plan's
 * (audit BUG-002). Rows this plan created already carry it; rows past the open statuses are left as they are.
 */
export async function stampAlertedRows(db: Db, plan: Plan, recorded: RecordedPlan, actionIds: readonly string[]): Promise<number> {
  const wanted = new Set(actionIds);
  let n = 0;
  for (const [i, a] of recorded.actions.entries()) {
    if (a.created || !wanted.has(a.id)) continue;
    const intent = plan.intents[i];
    if (!intent) continue;
    if (await restampOpenAction(db, { actionId: a.id, explanation: explanationOf(plan, intent), provenance: provenanceOf(plan, recorded.snapshotId) })) n++;
  }
  return n;
}
