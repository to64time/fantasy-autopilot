/**
 * Does a roster, as any import shows it, carry out a recorded move? Shared by the Yahoo connector's
 * read-back confirmation and the counterfactual grader (a later import showing a move Kyle made himself).
 */
import type { ActionType } from "@fa/core";
import type { ImportedPlayer } from "./roster";

/** A slot label as a page or import shows it, normalized to our ruleset's name. */
export function normalizeSlot(label: string): string {
  const s = label.trim().toUpperCase();
  if (s === "IR+" || s === "IL") return "IR";
  if (s === "FLEX") return "W/R/T";
  return s;
}

export interface MovePayloadShape {
  lineup?: Array<{ slot: string; playerId: string }>;
  add?: string | null;
  drop?: string | null;
  /** Trades: canonical ids leaving my roster and joining it. */
  give?: string[];
  get?: string[];
  decision?: "accept" | "reject";
}

/**
 * A lineup: every wanted slot. A pickup: the added player is on the roster and the dropped one is gone.
 * A trade (an accepted offer, or a proposal the other side took): every player received is on the roster
 * and every player given is gone. A rejected offer, or anything else, cannot be read off the roster.
 *
 * "Gone" is read from absence, which proves nothing when the read left rows unresolved: the dropped player may be one
 * of them (`RosterSnapshot.players` holds only the resolved rows). Pass the read's `unresolved` rows; while there are
 * any, no drop or trade away is confirmed from it (audit BUG-051, Rule 3). A caller that passes none keeps the old reading.
 */
export function moveShowsOnRoster(
  a: { type: ActionType; payload: unknown },
  roster: readonly ImportedPlayer[],
  read: { unresolved?: readonly unknown[] } = {},
): boolean {
  const slot = new Map(roster.map((p) => [p.id, normalizeSlot(p.slot)]));
  const payload = (a.payload ?? {}) as MovePayloadShape;
  const gone = (id: string) => !read.unresolved?.length && !slot.has(id);
  if (a.type === "set_lineup") {
    const wanted = payload.lineup ?? [];
    return wanted.length > 0 && wanted.every((w) => slot.get(w.playerId) === normalizeSlot(w.slot));
  }
  if (a.type === "add" || a.type === "add_drop" || a.type === "waiver_claim" || a.type === "drop") {
    const addOk = payload.add ? slot.has(payload.add) : a.type !== "add" && a.type !== "add_drop" && a.type !== "waiver_claim";
    const dropOk = payload.drop ? gone(payload.drop) : a.type !== "drop";
    return addOk && dropOk;
  }
  if (a.type === "trade_propose" || (a.type === "trade_respond" && payload.decision === "accept")) {
    const give = payload.give ?? [];
    const get = payload.get ?? [];
    if (!give.length && !get.length) return false;
    return get.every((id) => slot.has(id)) && give.every(gone);
  }
  return false;
}

/**
 * Where a waiver claim stands, from the roster imports after it was placed: won once an import shows the move, lost
 * once an import from `settleMs` after it (the waiver period plus a day, `@fa/core` WAIVER_CLAIM_SETTLE_MS) still does
 * not, pending until then. Returns the import that decided it.
 *
 * An import carrying its read's `unresolved` rows (the roster-import snapshot keeps them, audit BUG-051) never shows a
 * drop by absence; one that would show the claim but for those rows decides nothing either way.
 */
export function waiverClaimOutcome<I extends { fetchedAt: Date; roster: readonly ImportedPlayer[]; unresolved?: readonly unknown[] }>(
  move: { type: ActionType; payload: unknown },
  placedAt: Date,
  imports: readonly I[],
  settleMs: number,
): { state: "won" | "lost" | "pending"; by?: I } {
  const shows = (i: I) => moveShowsOnRoster(move, i.roster, { unresolved: i.unresolved });
  const inconclusive = (i: I) => !shows(i) && moveShowsOnRoster(move, i.roster);
  const won = imports.find((i) => i.fetchedAt.getTime() > placedAt.getTime() && shows(i));
  if (won) return { state: "won", by: won };
  const settled = imports.find((i) => i.fetchedAt.getTime() >= placedAt.getTime() + settleMs && !inconclusive(i));
  if (settled) return { state: "lost", by: settled };
  return { state: "pending" };
}
