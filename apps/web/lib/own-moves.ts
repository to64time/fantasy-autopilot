/**
 * Moves Kyle builds himself on the site (BUILD-QUEUE item 8; Kyle, Oct 27 2026): his lineup, a pickup or drop, a trade
 * proposal. His tap is his approval, so a move the ladder lets an executor run goes straight to `submitted` (actor
 * `kyle:site`, which the executors count as his own); a move whose type is off the ladder waits as a by-hand move
 * (`alerted`: he makes it on Yahoo, then Done); a drop of a player the latest plan marks valuable stops at
 * `awaiting_approval` for one more Approve; a protected player is refused. A lineup is checked by `@fa/rules`
 * `validateLineup` before anything is recorded, and it holds for its week (the planner's `heldLineup`).
 */
import { type ActionType, SITE_ACTOR, executionPolicy } from "@fa/core";
import { type Db, actions, recordIntent, settingsInForce, transition } from "@fa/db";
import { type RosterPlayer, type Ruleset, type SlotAssignment, hasErrors, validateLineup } from "@fa/rules";
import { and, eq, inArray } from "drizzle-orm";
import { statusLabel } from "./format";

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

/** Record Kyle's move and move it to where it waits; the same move twice in a week is the one row. */
async function record(db: Db, input: { leagueId: string; periodKey: string; type: ActionType; payload: unknown; summary: string; status: OwnMoveStatus; note: string }): Promise<{ actionId: string; created: boolean; status: string }> {
  const r = await recordIntent(db, { leagueId: input.leagueId, period: periodOf(input.periodKey), type: input.type, payload: input.payload, actor: SITE_ACTOR, note: input.note, explanation: { summary: input.summary, own: true } });
  if (!r.created) return { actionId: r.action.id, created: false, status: r.action.status };
  await transition(db, { actionId: r.action.id, from: "proposed", to: input.status, actor: SITE_ACTOR, note: input.status === "alerted" ? "this move type is not on the ladder: made by hand on Yahoo" : input.status === "awaiting_approval" ? "drops a valuable player: one more Approve" : "Kyle's own move: his tap is the approval" });
  return { actionId: r.action.id, created: true, status: input.status };
}

const STATUS_TEXT: Record<OwnMoveStatus, string> = {
  submitted: "Sent to the executor: your PC's loop saves it within a minute and confirms it from Yahoo's re-read.",
  awaiting_approval: "It drops a player the plan marks valuable, so it waits on your to-do for one more Approve.",
  alerted: "This kind of move is not on the ladder yet: it is on your to-do; make it on Yahoo, then tap Done.",
};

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
  if (!moves.length) return { ok: false, text: "Nothing to save: that is the lineup Yahoo had at the last roster read." };
  const summary = `Your lineup: ${moves.map((a) => `${input.nameOf(a.playerId)} ${input.previous.find((p) => p.playerId === a.playerId)?.slot ?? "?"}→${a.slot}`).join(", ")}`;
  const status = ownMoveStatus(await levelOf(db, input.leagueId, "set_lineup"));
  // The planner's own payload shape, in the planner's order (the roster's), so the same lineup is the same move.
  const order = new Map(input.previous.map((p, i) => [p.playerId, i]));
  const lineup = [...input.lineup].sort((a, b) => (order.get(a.playerId) ?? 999) - (order.get(b.playerId) ?? 999)).map((a) => ({ slot: a.slot, playerId: a.playerId }));
  const r = await record(db, { leagueId: input.leagueId, periodKey: input.periodKey, type: "set_lineup", payload: { lineup }, summary, status, note: "set on the site" });
  if (!r.created) return { ok: true, text: `Already on the ledger (${statusLabel(r.status)}).`, actionId: r.actionId };
  const open = await db
    .select({ id: actions.id, status: actions.status })
    .from(actions)
    .where(and(eq(actions.leagueId, input.leagueId), eq(actions.type, "set_lineup"), eq(actions.periodKey, input.periodKey), inArray(actions.status, ["proposed", "awaiting_approval", "alerted"])));
  for (const o of open) if (o.id !== r.actionId) await transition(db, { actionId: o.id, from: o.status as "proposed", to: "cancelled", actor: SITE_ACTOR, note: `replaced by Kyle's own lineup (${r.actionId})` });
  return { ok: true, text: `${summary}. ${STATUS_TEXT[status]} It holds for the week: later plans only swap out a starter ruled out.`, actionId: r.actionId, status };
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
  if (!r.created) return { ok: true, text: `Already on the ledger (${statusLabel(r.status)}).`, actionId: r.actionId };
  return { ok: true, text: `${summary}. ${STATUS_TEXT[status]}${valuableDrop && status !== "alerted" ? ` (${valuableDrop})` : ""}`, actionId: r.actionId, status };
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
  if (!r.created) return { ok: true, text: `Already on the ledger this week (${statusLabel(r.status)}).`, actionId: r.actionId };
  return { ok: true, text: `${summary}. ${status === "submitted" ? "Sent to the executor: your PC's loop proposes it on Yahoo and confirms it from the re-read." : STATUS_TEXT[status]}`, actionId: r.actionId, status };
}
