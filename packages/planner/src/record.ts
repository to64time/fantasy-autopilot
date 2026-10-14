/**
 * Observation mode: store the plan as a snapshot and its intents in the action ledger, so the
 * Week 6 log shows exactly what the system would have done, when, and from which inputs.
 * Recording twice for the same plan contents is a no-op thanks to the idempotency key.
 */
import type { Db } from "@fa/db";
import { recordIntent, transition } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import type { Plan } from "./index";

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
      // `expected` lives here, never in the payload: the idempotency key must not change when a forecast does.
      explanation: { summary: intent.summary, winProbability: plan.winProbability, myTotal: plan.myTotal, ...(intent.expected ? { expected: intent.expected } : {}), ...(intent.approval ? { approval: intent.approval } : {}) },
      provenance: { snapshotIds: [snapshotId], modelVersion: plan.modelVersion, seed: plan.seed },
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
