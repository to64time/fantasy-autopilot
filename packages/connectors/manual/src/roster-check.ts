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

/** What a read that had the player says of him: enough to tell whether an unresolved row could be him. */
export interface KnownPlayer {
  name?: string;
  yahooId?: string;
}

const nameKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Could this unresolved row be the player? Yes unless both are identified (Yahoo id or name) and neither matches. */
function couldBe(row: unknown, known: KnownPlayer | undefined): boolean {
  const r = (row ?? {}) as { name?: unknown; yahooId?: unknown };
  const rowId = typeof r.yahooId === "string" && r.yahooId ? r.yahooId : undefined;
  const rowName = typeof r.name === "string" && nameKey(r.name) ? nameKey(r.name) : undefined;
  const knownName = known?.name && nameKey(known.name) ? nameKey(known.name) : undefined;
  if (!known || (!known.yahooId && !knownName) || (!rowId && !rowName)) return true;
  if (rowId && known.yahooId && rowId === known.yahooId) return true;
  if (rowName && knownName && rowName === knownName) return true;
  // Told apart only on a field both carry: a row with a name against a player known by id alone is still unsure.
  return !((rowId && known.yahooId) || (rowName && knownName));
}

/** Every player these rosters name, by canonical id (the newest read wins): `moveShowsOnRoster`'s `known`. */
export function knownPlayers(rosters: ReadonlyArray<ReadonlyArray<{ id: string }>>): Map<string, KnownPlayer> {
  const out = new Map<string, KnownPlayer>();
  for (const roster of rosters) {
    for (const p of roster as ReadonlyArray<{ id: string; name?: unknown; yahooId?: unknown }>) {
      const name = typeof p.name === "string" && p.name ? p.name : undefined;
      const yahooId = typeof p.yahooId === "string" && p.yahooId ? p.yahooId : undefined;
      if (name || yahooId) out.set(p.id, { ...out.get(p.id), ...(name ? { name } : {}), ...(yahooId ? { yahooId } : {}) });
    }
  }
  return out;
}

/**
 * A lineup: every wanted slot. A pickup: the added player is on the roster and the dropped one is gone.
 * A trade (an accepted offer, or a proposal the other side took): every player received is on the roster
 * and every player given is gone. A rejected offer, or anything else, cannot be read off the roster.
 *
 * "Gone" is read from absence, which proves nothing when the read left rows unresolved: the dropped player may be one
 * of them (`RosterSnapshot.players` holds only the resolved rows). Pass the read's `unresolved` rows; while there are
 * any, no drop or trade away is confirmed from it (audit BUG-051, Rule 3), unless `known` says who the missing player
 * is (his name or Yahoo id, from a read that had him) and no unresolved row could be him (audit BUG-114). A caller
 * that passes none keeps the old reading. An empty roster (an import that missed my team) shows nothing gone (audit
 * BUG-113).
 */
export function moveShowsOnRoster(
  a: { type: ActionType; payload: unknown },
  roster: readonly ImportedPlayer[],
  read: { unresolved?: readonly unknown[]; known?: ReadonlyMap<string, KnownPlayer> } = {},
): boolean {
  const slot = new Map(roster.map((p) => [p.id, normalizeSlot(p.slot)]));
  const payload = (a.payload ?? {}) as MovePayloadShape;
  const gone = (id: string) => roster.length > 0 && !slot.has(id) && !(read.unresolved ?? []).some((row) => couldBe(row, read.known?.get(id)));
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
 * drop by absence when one of them could be the dropped player (by Yahoo id or name, as the other imports name him;
 * audit BUG-114); one that would show the claim but for those rows decides nothing either way. An import with no
 * roster at all (it missed my team) decides nothing (audit BUG-113).
 */
export function waiverClaimOutcome<I extends { fetchedAt: Date; roster: readonly ImportedPlayer[]; unresolved?: readonly unknown[] }>(
  move: { type: ActionType; payload: unknown },
  placedAt: Date,
  imports: readonly I[],
  settleMs: number,
): { state: "won" | "lost" | "pending"; by?: I } {
  const read = imports.filter((i) => i.roster.length > 0);
  const known = knownPlayers(read.map((i) => i.roster));
  const shows = (i: I) => moveShowsOnRoster(move, i.roster, { unresolved: i.unresolved, known });
  const inconclusive = (i: I) => !shows(i) && moveShowsOnRoster(move, i.roster);
  const won = read.find((i) => i.fetchedAt.getTime() > placedAt.getTime() && shows(i));
  if (won) return { state: "won", by: won };
  const settled = read.find((i) => i.fetchedAt.getTime() >= placedAt.getTime() + settleMs && !inconclusive(i));
  if (settled) return { state: "lost", by: settled };
  return { state: "pending" };
}
