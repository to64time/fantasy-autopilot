/**
 * Deterministic lineup and roster legality checks. These run on every proposed lineup,
 * whatever produced it, and do not rely on the platform to catch mistakes.
 */
import type { Ruleset } from "./schema";

export const BENCH = "BN";
export const INJURED_RESERVE = "IR";

export interface RosterPlayer {
  id: string;
  /** Positions the platform lists the player as eligible at, e.g. ["RB"] or ["WR", "TE"]. */
  positions: readonly string[];
  /** Platform injury designation, e.g. "Q", "O", "IR". Empty or undefined when healthy. */
  status?: string;
  /** True once the player's game has started (or the lineup period has locked). */
  locked?: boolean;
}

export interface SlotAssignment {
  slot: string;
  playerId: string;
}

export interface Violation {
  severity: "error" | "warning";
  code:
    | "unknown-player"
    | "duplicate-player"
    | "unassigned-player"
    | "unknown-slot"
    | "slot-over-capacity"
    | "ineligible"
    | "ir-ineligible"
    | "locked-player-moved"
    | "roster-too-large"
    | "empty-starter-slot";
  message: string;
  playerId?: string;
  slot?: string;
}

export interface SlotSpec {
  count: number;
  /** null = any position (bench). */
  eligible: readonly string[] | null;
}

export function slotSpecs(rs: Ruleset): Map<string, SlotSpec> {
  const specs = new Map<string, SlotSpec>();
  for (const s of rs.roster.starters) specs.set(s.slot, { count: s.count, eligible: s.eligible });
  if (rs.roster.bench > 0) specs.set(BENCH, { count: rs.roster.bench, eligible: null });
  if (rs.roster.ir.count > 0) specs.set(INJURED_RESERVE, { count: rs.roster.ir.count, eligible: null });
  return specs;
}

export function rosterCapacity(rs: Ruleset): number {
  return rs.roster.starters.reduce((n, s) => n + s.count, 0) + rs.roster.bench + rs.roster.ir.count;
}

export function isEligible(rs: Ruleset, player: RosterPlayer, slot: string): boolean {
  if (slot === BENCH) return rs.roster.bench > 0;
  if (slot === INJURED_RESERVE) {
    return rs.roster.ir.count > 0 && !!player.status && rs.roster.ir.eligibleStatuses.includes(player.status);
  }
  const spec = rs.roster.starters.find((s) => s.slot === slot);
  return !!spec && player.positions.some((p) => spec.eligible.includes(p));
}

export function validateLineup(
  rs: Ruleset,
  roster: readonly RosterPlayer[],
  lineup: readonly SlotAssignment[],
  opts: { previous?: readonly SlotAssignment[] } = {},
): Violation[] {
  const out: Violation[] = [];
  const specs = slotSpecs(rs);
  const byId = new Map(roster.map((p) => [p.id, p]));

  if (roster.length > rosterCapacity(rs)) {
    out.push({
      severity: "error",
      code: "roster-too-large",
      message: `Roster has ${roster.length} players; the limit is ${rosterCapacity(rs)}.`,
    });
  }

  const seen = new Set<string>();
  const used = new Map<string, number>();
  for (const a of lineup) {
    const player = byId.get(a.playerId);
    if (!player) {
      out.push({ severity: "error", code: "unknown-player", message: `Player ${a.playerId} is not on the roster.`, playerId: a.playerId });
      continue;
    }
    if (seen.has(a.playerId)) {
      out.push({ severity: "error", code: "duplicate-player", message: `Player ${a.playerId} is assigned twice.`, playerId: a.playerId });
      continue;
    }
    seen.add(a.playerId);
    const spec = specs.get(a.slot);
    if (!spec) {
      out.push({ severity: "error", code: "unknown-slot", message: `Slot ${a.slot} does not exist in this league.`, slot: a.slot, playerId: a.playerId });
      continue;
    }
    used.set(a.slot, (used.get(a.slot) ?? 0) + 1);
    if (!isEligible(rs, player, a.slot)) {
      out.push(
        a.slot === INJURED_RESERVE
          ? { severity: "error", code: "ir-ineligible", message: `Player ${a.playerId} (status "${player.status ?? ""}") cannot go on IR.`, playerId: a.playerId, slot: a.slot }
          : { severity: "error", code: "ineligible", message: `Player ${a.playerId} (${player.positions.join("/")}) cannot play ${a.slot}.`, playerId: a.playerId, slot: a.slot },
      );
    }
  }

  for (const [slot, n] of used) {
    const cap = specs.get(slot)?.count ?? 0;
    if (n > cap) out.push({ severity: "error", code: "slot-over-capacity", message: `Slot ${slot} has ${n} players; it holds ${cap}.`, slot });
  }

  for (const p of roster) {
    if (!seen.has(p.id)) out.push({ severity: "error", code: "unassigned-player", message: `Player ${p.id} has no slot.`, playerId: p.id });
  }

  if (opts.previous) {
    const before = new Map(opts.previous.map((a) => [a.playerId, a.slot]));
    const after = new Map(lineup.map((a) => [a.playerId, a.slot]));
    for (const p of roster) {
      if (p.locked && before.has(p.id) && before.get(p.id) !== after.get(p.id)) {
        out.push({
          severity: "error",
          code: "locked-player-moved",
          message: `Player ${p.id} is locked in ${before.get(p.id)} and cannot move.`,
          playerId: p.id,
        });
      }
    }
  }

  for (const s of rs.roster.starters) {
    const n = used.get(s.slot) ?? 0;
    if (n < s.count) {
      out.push({ severity: "warning", code: "empty-starter-slot", message: `Slot ${s.slot} has ${s.count - n} empty spot(s).`, slot: s.slot });
    }
  }
  return out;
}

export function hasErrors(violations: readonly Violation[]): boolean {
  return violations.some((v) => v.severity === "error");
}
