/**
 * Observation mode: store the plan as a snapshot and its intents in the action ledger, so the
 * Week 6 log shows exactly what the system would have done, when, and from which inputs.
 * Recording twice for the same plan contents is a no-op thanks to the idempotency key.
 */
import { type ActionStatus, isKyleActor, periodKey } from "@fa/core";
import type { Action, Db, EndingEvent } from "@fa/db";
import { actionEvents, actions as actionsTable, mayHaveReachedPlatform, recordIntent, rejectedByKyle, restampOpenAction, transition } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import { and, eq, inArray } from "drizzle-orm";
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
  /**
   * Older rows still waiting on Kyle that this plan replaces (cancelled): pickups it no longer proposes (audit BUG-132,
   * BUG-195) and the period's other lineups when it records one (audit BUG-044).
   */
  superseded?: string[];
}

const PICKUP_TYPES = ["add", "add_drop", "waiver_claim"] as const;
const WAITING: ActionStatus[] = ["proposed", "awaiting_approval", "alerted"];

/** The rows among `ids` that Kyle built or answered himself (any event of his), which a newer plan never closes. */
async function kylesRows(db: Db, ids: readonly string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const events = await db.select({ actionId: actionEvents.actionId, actor: actionEvents.actor }).from(actionEvents).where(inArray(actionEvents.actionId, [...ids]));
  return new Set(events.filter((e) => isKyleActor(e.actor)).map((e) => e.actionId));
}

/**
 * A plan closes the period's older pickup rows still waiting on Kyle (proposed, alerted, awaiting approval) that it no
 * longer proposes: a stream of A for X, then a plan that streams B for X, leaves only B approvable (audit BUG-132), and
 * a pickup whose edge is gone loses its Approve button too, shared player or not (audit BUG-195). Rows Kyle built or
 * answered himself on the site, and approved ones (`submitted`), are left alone. Lineups: `supersedeLineups`.
 */
async function supersedePickups(db: Db, plan: Plan, recorded: RecordedPlan["actions"], actor: string): Promise<string[]> {
  const mine = plan.intents.map((intent, i) => ({ intent, row: recorded[i]! })).filter((x) => (PICKUP_TYPES as readonly string[]).includes(x.intent.type));
  const sides = (payload: unknown) => {
    const p = (payload ?? {}) as { add?: unknown; drop?: unknown };
    return [p.add, p.drop].filter((x): x is string => typeof x === "string" && x.length > 0);
  };
  const keep = new Set(recorded.map((a) => a.id));
  const open = await db
    .select({ id: actionsTable.id, status: actionsTable.status, payload: actionsTable.payload })
    .from(actionsTable)
    .where(and(eq(actionsTable.leagueId, plan.leagueId), eq(actionsTable.periodKey, periodKey(plan.period)), inArray(actionsTable.type, [...PICKUP_TYPES]), inArray(actionsTable.status, WAITING)));
  const stale = open.filter((o) => !keep.has(o.id)).map((o) => ({ ...o, by: mine.find((m) => sides(m.intent.payload).some((id) => sides(o.payload).includes(id))) }));
  if (!stale.length) return [];
  // Kyle's rows: any event of his (a move he built on the site, or a plan row he answered there and that still waits).
  const kyles = await kylesRows(db, stale.map((o) => o.id));
  const done: string[] = [];
  for (const o of stale) {
    if (kyles.has(o.id)) continue;
    const note = o.by ? `superseded by ${o.by.row.id}, a newer plan's pickup with the same player (${o.by.intent.summary})` : "superseded: a newer plan no longer proposes this pickup";
    const r = await transition(db, { actionId: o.id, from: o.status, to: "cancelled", actor, note: note.slice(0, 500) });
    if (r.ok) done.push(o.id);
  }
  return done;
}

/** The statuses of this plan's own lineup row that make it the week's lineup: waiting, approved or saved. */
const LIVE_LINEUP: ActionStatus[] = [...WAITING, "submitted", "confirmed", "reported_done"];

/**
 * A plan that records a lineup closes the period's other lineups still waiting on Kyle (proposed, alerted, awaiting
 * approval), as the auto path's `cancelOpenLineups` and the Hawks' `supersedeOpenLineups` do (audit BUG-044, Kyle's
 * answer by the audit's option (a), Dec 28 2026): a Sunday plan's lineup and the T-90 plan's that benches a player
 * ruled out since are never both approvable, so the older one cannot be tapped after the newer and saved over it.
 * Rows Kyle built or answered himself, and approved ones (`submitted`, which the executor orders by approval), are
 * left alone; so is everything when this plan's own lineup row is not live (Kyle rejected it, or it ended).
 */
async function supersedeLineups(db: Db, plan: Plan, recorded: RecordedPlan["actions"], actor: string): Promise<string[]> {
  const mine = recorded.find((a, i) => plan.intents[i]?.type === "set_lineup" && LIVE_LINEUP.includes(a.status));
  if (!mine) return [];
  const open = await db
    .select({ id: actionsTable.id, status: actionsTable.status })
    .from(actionsTable)
    .where(and(eq(actionsTable.leagueId, plan.leagueId), eq(actionsTable.periodKey, periodKey(plan.period)), eq(actionsTable.type, "set_lineup"), inArray(actionsTable.status, WAITING)));
  const stale = open.filter((o) => o.id !== mine.id);
  if (!stale.length) return [];
  const kyles = await kylesRows(db, stale.map((o) => o.id));
  const done: string[] = [];
  for (const o of stale) {
    if (kyles.has(o.id)) continue;
    const note = `superseded by ${mine.id}, a newer plan's lineup for the week (${mine.summary})`;
    const r = await transition(db, { actionId: o.id, from: o.status, to: "cancelled", actor, note: note.slice(0, 500) });
    if (r.ok) done.push(o.id);
  }
  return done;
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
  // Observe mode closes every row at once, so only a recommending plan has older rows to replace.
  const superseded = opts.mode === "recommend" ? [...(await supersedePickups(db, plan, actions, opts.actor ?? "planner")), ...(await supersedeLineups(db, plan, actions, opts.actor ?? "planner"))] : [];
  return { snapshotId, actions, ...(superseded.length ? { superseded } : {}) };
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
