/**
 * Observation mode: store the plan as a snapshot and its intents in the action ledger, so the
 * Week 6 log shows exactly what the system would have done, when, and from which inputs.
 * Recording twice for the same plan contents is a no-op thanks to the idempotency key.
 */
import type { Db } from "@fa/db";
import { recordIntent, restampOpenAction, transition } from "@fa/db";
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
  actions: Array<{ id: string; type: string; created: boolean; summary: string }>;
}

export async function recordPlan(db: Db, plan: Plan, opts: { actor?: string; mode: "observe" | "recommend" } = { mode: "observe" }): Promise<RecordedPlan> {
  const snapshotId = await saveSnapshot(db, {
    leagueId: plan.leagueId,
    source: "planner",
    kind: "plan",
    periodKey: plan.periodKey,
    fetchedAt: new Date(plan.generatedAt),
    payload: plan,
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
    });
    // In observe mode nothing is sent: the intent is recorded, then closed as cancelled with the reason.
    if (r.created && opts.mode === "observe") {
      await transition(db, { actionId: r.action.id, from: "proposed", to: "cancelled", actor: "policy", note: "observe mode: recorded only" });
    }
    actions.push({ id: r.action.id, type: intent.type, created: r.created, summary: intent.summary });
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
