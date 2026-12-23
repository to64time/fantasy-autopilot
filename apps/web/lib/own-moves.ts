/**
 * Moves Kyle builds himself on the site (BUILD-QUEUE item 8; Kyle, Oct 27 2026): his lineup, a pickup or drop, a trade
 * proposal. His tap is his approval, so a move the ladder lets an executor run goes straight to `submitted` (actor
 * `kyle:site`, which the executors count as his own); a move whose type is off the ladder waits as a by-hand move
 * (`alerted`: he makes it on Yahoo, then Done); a drop of a player the latest plan marks valuable stops at
 * `awaiting_approval` for one more Approve; a protected player is refused. A lineup is checked by `@fa/rules`
 * `validateLineup` before anything is recorded, and it holds for its week (the planner's `heldLineup`).
 */
import { type ActionType, SITE_ACTOR, TERMINAL_STATUSES, executionPolicy } from "@fa/core";
import { type Db, type RecordResult, actionEvents, actions, isAllowedTransition, recordIntent, settingsInForce, transition } from "@fa/db";
import { type RosterPlayer, type Ruleset, type SlotAssignment, hasErrors, validateLineup } from "@fa/rules";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { statusLabel } from "./format";
import { afterApproveText } from "./holds";

export type OwnMoveStatus = "submitted" | "awaiting_approval" | "alerted";

export interface OwnMoveResult {
  ok: boolean;
  text: string;
  actionId?: string;
  status?: OwnMoveStatus;
}

/** Where a move Kyle built goes: by hand while its type is off the ladder, one more Approve for a valuable drop, else sent. */
export function ownMoveStatus(level: Parameters<typeof executionPolicy>[0], opts: { valuableDrop?: string } = {}): OwnMoveStatus {
  if (executionPolicy(level) === "never") return "alerted";
  return opts.valuableDrop ? "awaiting_approval" : "submitted";
}

function periodOf(periodKey: string): { season: number; week: number } {
  const m = /^(\d{4})-w(\d{2})$/.exec(periodKey);
  if (!m) throw new Error(`not a week: ${periodKey}`);
  return { season: Number(m[1]), week: Number(m[2]) };
}

export interface OwnRecordInput {
  leagueId: string;
  periodKey: string;
  type: ActionType;
  payload: unknown;
  explanation: unknown;
  /** Where Kyle's move waits: sent (`submitted`), one more Approve, or by hand. */
  status: "submitted" | "awaiting_approval" | "alerted";
  /** The recording event's note ("set on the site"). */
  note: string;
  /** The note on the step to `status`. */
  waitNote: string;
}

/**
 * How Kyle's move reached the ledger: `new` (a row recorded now: a new move, a new revision of one whose row ended, or
 * his own row replacing the plan's lineup), `advanced` (the plan's open row of the same move, moved on as his own) or
 * `already` (an open row of the same move already waits where his would, or was approved already).
 */
export type OwnRecordResult =
  | { ok: true; actionId: string; status: string; how: "new" | "advanced" | "already"; reopenedFrom?: string; replaced?: string }
  | { ok: false; actionId?: string; text: string };

/**
 * Record a move Kyle built (his lineup, a pickup, a trade proposal or reply) and move it to where it waits. His moves use
 * the planner's payload shapes, so the same move has the same idempotency key as a plan row (audit BUG-003: the tap then
 * found that row and answered "Already on the ledger" in green with nothing queued, and after a failed, rejected or
 * expired row the move could never be queued again that week). Now:
 *  - an open row of the same move is advanced as Kyle's own to where his tap sends it (`kyle:site`, which the executors
 *    count as his approval); one already there, or already approved, is reported as it stands;
 *  - the plan's open lineup is replaced by a row of his own (recorded by `kyle:site`), so his lineup holds for the week
 *    (`@fa/db` heldLineup) and is saved whole, as his lineups are; any row that cannot step to where his would (a by-hand
 *    row once its type is on the ladder) is replaced the same way;
 *  - a row that ended is followed by a new revision (`recordIntent` reopenTerminal, audit BUG-004), except a pickup or
 *    trade already made on the platform (confirmed or reported done), which is never sent twice: that answer is red.
 */
export async function recordOwnMove(db: Db, input: OwnRecordInput): Promise<OwnRecordResult> {
  const base = { leagueId: input.leagueId, period: periodOf(input.periodKey), type: input.type, payload: input.payload, actor: SITE_ACTOR, note: input.note, explanation: input.explanation };
  const changed = (actionId: string, current: string | null | undefined): OwnRecordResult => ({ ok: false, actionId, text: `Not queued: that move changed meanwhile (now ${statusLabel(current ?? "unknown")}); look at the to-do and try again.` });
  const place = async (r: RecordResult, extra: { replaced?: string } = {}): Promise<OwnRecordResult> => {
    const t = await transition(db, { actionId: r.action.id, from: "proposed", to: input.status, actor: SITE_ACTOR, note: input.waitNote });
    if (!t.ok) return changed(r.action.id, t.reason === "status-mismatch" ? t.current : undefined);
    return { ok: true, actionId: r.action.id, status: input.status, how: "new", ...(r.reopenedFrom ? { reopenedFrom: r.reopenedFrom } : {}), ...extra };
  };
  const r = await recordIntent(db, { ...base, reopenTerminal: (existing) => input.type === "set_lineup" || (existing.status !== "confirmed" && existing.status !== "reported_done") });
  if (r.created) return place(r);
  const row = r.action;
  if (TERMINAL_STATUSES.has(row.status)) return { ok: false, actionId: row.id, text: `Not queued: this exact move is already ${statusLabel(row.status)} this week, so it is not sent again.` };
  const replace = async (why: string): Promise<OwnRecordResult> => {
    const c = await transition(db, { actionId: row.id, from: row.status, to: "cancelled", actor: SITE_ACTOR, note: why });
    if (!c.ok) return changed(row.id, c.reason === "status-mismatch" ? c.current : undefined);
    const again = await recordIntent(db, { ...base, reopenTerminal: () => true });
    if (!again.created) return changed(again.action.id, again.action.status);
    return place(again, { replaced: row.id });
  };
  const [first] = await db.select({ actor: actionEvents.actor }).from(actionEvents).where(and(eq(actionEvents.actionId, row.id), isNull(actionEvents.fromStatus))).limit(1);
  // Before the "already approved" answer: the plan's lineup Kyle approved is not his own row, so it held nothing for the
  // week while the site said it did (audit BUG-147). It is withdrawn and recorded again as his.
  if (input.type === "set_lineup" && first?.actor !== SITE_ACTOR) return replace("replaced by Kyle's own lineup (the same lineup, set on the site)");
  if (row.status === "submitted") return { ok: true, actionId: row.id, status: row.status, how: "already" };
  if (row.status === input.status) return { ok: true, actionId: row.id, status: row.status, how: "already" };
  if (!isAllowedTransition(row.status, input.status)) return replace("replaced by Kyle's own move (the same move, from the site)");
  const t = await transition(db, { actionId: row.id, from: row.status, to: input.status, actor: SITE_ACTOR, note: input.waitNote });
  if (!t.ok) return changed(row.id, t.reason === "status-mismatch" ? t.current : undefined);
  return { ok: true, actionId: row.id, status: input.status, how: "advanced" };
}

const WAIT_NOTES: Record<OwnMoveStatus, string> = {
  alerted: "this move type is not on the ladder: made by hand on Yahoo",
  awaiting_approval: "drops a valuable player: one more Approve",
  submitted: "Kyle's own move: his tap is the approval",
};

/** Record Kyle's move and move it to where it waits (`recordOwnMove`). */
function record(db: Db, input: { leagueId: string; periodKey: string; type: ActionType; payload: unknown; summary: string; status: OwnMoveStatus; note: string }): Promise<OwnRecordResult> {
  return recordOwnMove(db, { leagueId: input.leagueId, periodKey: input.periodKey, type: input.type, payload: input.payload, explanation: { summary: input.summary, own: true }, status: input.status, note: input.note, waitNote: WAIT_NOTES[input.status] });
}

/** The answer when Kyle's move was already on the ledger, waiting where his tap would put it (or approved already). */
function alreadyText(what: string, status: string): string {
  return status === "submitted" ? `${what} is already approved and waiting for the executor.` : status === "awaiting_approval" ? `${what} is already waiting for your Approve on the to-do.` : `${what} is already on your to-do, to make by hand.`;
}

const STATUS_TEXT: Record<OwnMoveStatus, string> = {
  submitted: "Sent to the executor: it saves it at its next pass (within a minute while your PC's loop runs) and confirms it from Yahoo's re-read.",
  awaiting_approval: "It drops a player the plan marks valuable, so it waits on your to-do for one more Approve.",
  alerted: "This kind of move is not on the ladder yet: it is on your to-do; make it on Yahoo, then tap Done.",
};

/**
 * The same warning an Approve gets (Kyle, Nov 22 2026: "Warn me right away") for a move he built on the site that
 * went straight to the executor: said when the PC loop has not passed in 20 minutes (audit, Dec 1 2026), and what holds
 * it when Stop, a pause or a blocking exception will (audit Dec 22 2026, U-01).
 */
const loopWarning = (db: Db, r: { actionId: string }, status: string): Promise<string> => (status === "submitted" ? afterApproveText(db, [r.actionId], [], new Date(), { wake: false }) : Promise.resolve(""));

async function levelOf(db: Db, leagueId: string, type: ActionType) {
  const { settings } = await settingsInForce(db, leagueId);
  return settings.automation?.[type as keyof NonNullable<typeof settings.automation>];
}

/**
 * Kyle's lineup for the week. Refused before anything is recorded when `@fa/rules` finds an error (a slot over its
 * count, a player ineligible at a slot, a locked player moved). The week's lineups still waiting on him (the plan's,
 * not approved) are cancelled: his lineup replaces them.
 */
export async function setOwnLineup(db: Db, input: { leagueId: string; periodKey: string; ruleset: Ruleset; roster: readonly RosterPlayer[]; previous: readonly SlotAssignment[]; lineup: readonly SlotAssignment[]; nameOf: (id: string) => string }): Promise<OwnMoveResult> {
  const errors = validateLineup(input.ruleset, input.roster, input.lineup, { previous: input.previous }).filter((v) => v.severity === "error");
  if (hasErrors(errors)) return { ok: false, text: `Not saved: ${errors.map((e) => (e.playerId ? e.message.replace(e.playerId, input.nameOf(e.playerId)) : e.message)).join("; ")}` };
  const moves = input.lineup.filter((a) => input.previous.find((p) => p.playerId === a.playerId)?.slot !== a.slot);
  if (!moves.length) {
    // Setting it back to Yahoo's lineup saves nothing, and an earlier lineup of his still approved would be saved at
    // the next pass: said, so he can cancel it (audit, Dec 1 2026).
    const waiting = await db.select({ id: actions.id }).from(actions).where(and(eq(actions.leagueId, input.leagueId), eq(actions.type, "set_lineup"), eq(actions.periodKey, input.periodKey), eq(actions.status, "submitted"))).limit(1);
    return { ok: false, text: `Nothing to save: that is the lineup Yahoo had at the last roster read.${waiting[0] ? " A lineup you already approved for this week still waits to be saved: cancel it on the to-do if you no longer want it." : ""}`, ...(waiting[0] ? { actionId: waiting[0].id } : {}) };
  }
  const summary = `Your lineup: ${moves.map((a) => `${input.nameOf(a.playerId)} ${input.previous.find((p) => p.playerId === a.playerId)?.slot ?? "?"}→${a.slot}`).join(", ")}`;
  const status = ownMoveStatus(await levelOf(db, input.leagueId, "set_lineup"));
  // The planner's own payload shape, in the planner's order (the roster's), so the same lineup is the same move.
  const order = new Map(input.previous.map((p, i) => [p.playerId, i]));
  const lineup = [...input.lineup].sort((a, b) => (order.get(a.playerId) ?? 999) - (order.get(b.playerId) ?? 999)).map((a) => ({ slot: a.slot, playerId: a.playerId }));
  const r = await record(db, { leagueId: input.leagueId, periodKey: input.periodKey, type: "set_lineup", payload: { lineup }, summary, status, note: "set on the site" });
  if (!r.ok) return { ok: false, text: r.text, actionId: r.actionId };
  const open = await db
    .select({ id: actions.id, status: actions.status })
    .from(actions)
    .where(and(eq(actions.leagueId, input.leagueId), eq(actions.type, "set_lineup"), eq(actions.periodKey, input.periodKey), inArray(actions.status, ["proposed", "awaiting_approval", "alerted"])));
  for (const o of open) if (o.id !== r.actionId) await transition(db, { actionId: o.id, from: o.status as "proposed", to: "cancelled", actor: SITE_ACTOR, note: `replaced by Kyle's own lineup (${r.actionId})` });
  if (r.how === "already") return { ok: true, text: `${alreadyText("That lineup", r.status)} It holds for the week.${await loopWarning(db, r, r.status)}`, actionId: r.actionId, status: r.status as OwnMoveStatus };
  return { ok: true, text: `${summary}. ${STATUS_TEXT[status]} It holds for the week: later plans only swap out a starter ruled out.${await loopWarning(db, r, status)}`, actionId: r.actionId, status };
}

/**
 * A pickup, a drop, or both, Kyle's own. `add` must be off every roster at the latest read, `drop` on his. A valuable
 * drop waits for one more Approve; a protected one is refused.
 */
export async function ownPickup(db: Db, input: { leagueId: string; periodKey: string; add?: { id: string; name: string; position: string }; drop?: { id: string; name: string }; myRosterIds: ReadonlySet<string>; rosteredIds: ReadonlySet<string>; protectedIds: readonly string[]; valuable: ReadonlyMap<string, string> }): Promise<OwnMoveResult> {
  const { add, drop } = input;
  if (!add && !drop) return { ok: false, text: "Pick a player to add, to drop, or both." };
  if (add && input.rosteredIds.has(add.id)) return { ok: false, text: `${add.name} is on a roster at the last read, not a free agent.` };
  if (drop && !input.myRosterIds.has(drop.id)) return { ok: false, text: `${drop.name} is not on your roster at the last read.` };
  if (drop && input.protectedIds.includes(drop.id)) return { ok: false, text: `Not queued: ${drop.name} is protected.` };
  const type: ActionType = add && drop ? "add_drop" : add ? "add" : "drop";
  const valuableDrop = drop ? input.valuable.get(drop.id) : undefined;
  const status = ownMoveStatus(await levelOf(db, input.leagueId, type), { valuableDrop });
  const summary = add && drop ? `Add ${add.name}, drop ${drop.name}` : add ? `Add ${add.name}` : `Drop ${drop!.name}`;
  // The planner's payload shape; no expected gain, so the executor files it as a waiver claim when he is on waivers.
  const r = await record(db, { leagueId: input.leagueId, periodKey: input.periodKey, type, payload: { add: add?.id ?? null, drop: drop?.id ?? null, ...(add ? { position: add.position } : {}) }, summary, status, note: "picked on the site" });
  if (!r.ok) return { ok: false, text: r.text, actionId: r.actionId };
  if (r.how === "already") return { ok: true, text: alreadyText(summary, r.status), actionId: r.actionId, status: r.status as OwnMoveStatus };
  return { ok: true, text: `${summary}. ${STATUS_TEXT[status]}${valuableDrop && status !== "alerted" ? ` (${valuableDrop})` : ""}${await loopWarning(db, r, status)}`, actionId: r.actionId, status };
}

/**
 * A trade Kyle built and graded on the Trades page: a proposal of his own, sent on his tap once trade proposals are on
 * the ladder (by hand until then). A protected player of his is refused.
 */
export async function ownTradeProposal(db: Db, input: { leagueId: string; periodKey: string; team: number; teamName: string; give: readonly string[]; get: readonly string[]; nameOf: (id: string) => string; protectedIds: readonly string[] }): Promise<OwnMoveResult> {
  if (!input.give.length && !input.get.length) return { ok: false, text: "Pick the players first." };
  const guarded = input.give.filter((id) => input.protectedIds.includes(id));
  if (guarded.length) return { ok: false, text: `Not queued: ${guarded.map(input.nameOf).join(", ")} is protected.` };
  const status = ownMoveStatus(await levelOf(db, input.leagueId, "trade_propose"));
  const list = (ids: readonly string[]) => (ids.length ? ids.map(input.nameOf).join(" + ") : "nobody");
  const summary = `Propose to ${input.teamName}: give ${list(input.give)} for ${list(input.get)}`;
  const r = await record(db, { leagueId: input.leagueId, periodKey: input.periodKey, type: "trade_propose", payload: { team: input.team, give: [...input.give], get: [...input.get] }, summary, status, note: "built on the site" });
  if (!r.ok) return { ok: false, text: r.text, actionId: r.actionId };
  if (r.how === "already") return { ok: true, text: alreadyText(summary, r.status), actionId: r.actionId, status: r.status as OwnMoveStatus };
  return { ok: true, text: `${summary}. ${status === "submitted" ? "Sent to the executor: it proposes it on Yahoo at its next pass and confirms it from the re-read." : STATUS_TEXT[status]}${await loopWarning(db, r, status)}`, actionId: r.actionId, status };
}
