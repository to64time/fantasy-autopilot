/**
 * The lineup Kyle approved, carried out on top of Yahoo's lineup as it is now (Kyle, Nov 2 2026: "keep my edits").
 *
 * A plan's lineup is built from a roster read, and Kyle may change his lineup on Yahoo after that read (Week 8, Sun
 * Nov 1: he benched Egbuka, ruled out, and moved Rice and Sutton up after the 8:13 AM read; the 11:35 AM plan, built on
 * that read, still had Egbuka at WR, so its whole-lineup save would have moved a locked player and Yahoo's page refused
 * it). The alert he approves lists the plan's changes against its read ("Worthy W/T→BN, Rice BN→W/T"), so the save
 * makes exactly those changes and leaves every other row as Yahoo shows it, his own edits included. When a listed
 * change touches a player he moved himself, a player whose game has started, or one no longer on the roster, nothing is
 * saved: his lineup stands, and the reason names the players.
 */
import type { SlotAssignment } from "@fa/rules";
import { normalizeSlot } from "./roster-form";

export interface SlotChange {
  playerId: string;
  from: string;
  to: string;
}

export interface MergeConflict {
  playerId: string;
  /** moved-on-yahoo: Kyle moved him since the read; locked: his game has started; gone: no longer on the roster. */
  why: "moved-on-yahoo" | "locked" | "gone";
  /** His slot in the plan's read, in the approved lineup, and on Yahoo now (absent when gone). */
  base: string;
  wanted: string;
  live?: string;
}

export type LineupMerge =
  | {
      ok: true;
      /** The whole lineup to leave on Yahoo: the page's lineup with the approved changes made. */
      lineup: SlotAssignment[];
      /** The approved changes still to make on Yahoo. */
      apply: SlotChange[];
      /** Approved changes Yahoo already shows. */
      alreadySet: string[];
      /** Kyle's own changes on Yahoo since the plan's read, kept. */
      ownEdits: SlotChange[];
    }
  | { ok: false; conflicts: MergeConflict[]; ownEdits: SlotChange[] };

/** A player on Yahoo who was not in the plan's read (added since) shows `from` as this. */
export const NOT_IN_READ = "not in the read";

export function mergeApprovedLineup(input: {
  /** The lineup the plan was built from (its roster read: the plan's `previousLineup`). */
  base: readonly SlotAssignment[];
  /** The lineup Kyle approved (the row's payload). */
  wanted: readonly SlotAssignment[];
  /** Yahoo's lineup now, from the page read right before the save. */
  live: readonly SlotAssignment[];
  /** Canonical ids whose row Yahoo shows locked (game started). */
  locked: ReadonlySet<string>;
}): LineupMerge {
  const baseSlot = new Map(input.base.map((a) => [a.playerId, normalizeSlot(a.slot)]));
  const liveSlot = new Map(input.live.map((a) => [a.playerId, normalizeSlot(a.slot)]));

  const ownEdits: SlotChange[] = [];
  for (const a of input.live) {
    const was = baseSlot.get(a.playerId);
    const now = normalizeSlot(a.slot);
    if (was === undefined) ownEdits.push({ playerId: a.playerId, from: NOT_IN_READ, to: now });
    else if (was !== now) ownEdits.push({ playerId: a.playerId, from: was, to: now });
  }

  const conflicts: MergeConflict[] = [];
  const apply: SlotChange[] = [];
  const alreadySet: string[] = [];
  for (const a of input.wanted) {
    const wanted = normalizeSlot(a.slot);
    const base = baseSlot.get(a.playerId);
    // Only the plan's own changes are carried out; a row it left alone stays as Yahoo shows it.
    if (base === wanted) continue;
    const live = liveSlot.get(a.playerId);
    const was = base ?? NOT_IN_READ;
    if (live === undefined) conflicts.push({ playerId: a.playerId, why: "gone", base: was, wanted });
    else if (live === wanted) alreadySet.push(a.playerId);
    else if (live !== base) conflicts.push({ playerId: a.playerId, why: "moved-on-yahoo", base: was, wanted, live });
    else if (input.locked.has(a.playerId)) conflicts.push({ playerId: a.playerId, why: "locked", base: was, wanted, live });
    else apply.push({ playerId: a.playerId, from: live, to: wanted });
  }
  if (conflicts.length) return { ok: false, conflicts, ownEdits };

  const to = new Map(apply.map((c) => [c.playerId, c.to]));
  const lineup = input.live.map((a) => (to.has(a.playerId) ? { slot: to.get(a.playerId)!, playerId: a.playerId } : { slot: a.slot, playerId: a.playerId }));
  return { ok: true, lineup, apply, alreadySet, ownEdits };
}

/** The ledger note for a merge that saved nothing: what overlapped, and Kyle's own edits since the read. */
export function describeMergeConflict(m: Extract<LineupMerge, { ok: false }>, nameOf: (id: string) => string): string {
  const parts = m.conflicts.map((c) => {
    const who = nameOf(c.playerId);
    if (c.why === "gone") return `${who} is no longer on the roster (the plan wanted ${c.base}→${c.wanted})`;
    if (c.why === "locked") return `${who}'s game has started (on Yahoo at ${c.live}; the plan wanted ${c.wanted})`;
    return `${who}: you moved him ${c.base}→${c.live} on Yahoo; the plan wanted ${c.wanted}`;
  });
  return `not saved: the plan's change overlaps your lineup on Yahoo, which stands as you set it. ${parts.join("; ")}.${describeOwnEdits(m.ownEdits, nameOf)}`;
}

/** " Your own changes since the plan's roster read: ..." (empty when there are none). */
export function describeOwnEdits(edits: readonly SlotChange[], nameOf: (id: string) => string): string {
  if (!edits.length) return "";
  return ` Your own changes since the plan's roster read: ${edits.map((e) => (e.from === NOT_IN_READ ? `${nameOf(e.playerId)} (new) at ${e.to}` : `${nameOf(e.playerId)} ${e.from}→${e.to}`)).join(", ")}.`;
}
