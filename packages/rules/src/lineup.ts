/**
 * Deterministic lineup and roster legality checks. These run on every proposed lineup,
 * whatever produced it, and do not rely on the platform to catch mistakes.
 */
import type { Ruleset } from "./schema";

export const BENCH = "BN";
export const INJURED_RESERVE = "IR";
/** Minor-league (prospect) slots of a dynasty baseball league (`roster.minors`). */
export const MINORS = "MIN";

export interface RosterPlayer {
  id: string;
  /** Positions the platform lists the player as eligible at, e.g. ["RB"] or ["WR", "TE"]. */
  positions: readonly string[];
  /** Platform injury designation, e.g. "Q", "O", "IR". Empty or undefined when healthy. */
  status?: string;
  /** True once the player's game has started (or the lineup period has locked). */
  locked?: boolean;
  /** The platform says he may sit in a minor-league slot (the league's prospect rule), when the league has them. */
  minorsEligible?: boolean;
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
    | "bench-overflow-empty-slot"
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
  if (rs.roster.minors && rs.roster.minors.count > 0) specs.set(MINORS, { count: rs.roster.minors.count, eligible: null });
  return specs;
}

export function rosterCapacity(rs: Ruleset): number {
  return rs.roster.starters.reduce((n, s) => n + s.count, 0) + rs.roster.bench + rs.roster.ir.count + (rs.roster.minors?.count ?? 0);
}

export function isEligible(rs: Ruleset, player: RosterPlayer, slot: string): boolean {
  if (slot === BENCH) return rs.roster.bench > 0;
  if (slot === INJURED_RESERVE) {
    return rs.roster.ir.count > 0 && !!player.status && rs.roster.ir.eligibleStatuses.includes(player.status);
  }
  if (slot === MINORS) return (rs.roster.minors?.count ?? 0) > 0 && player.minorsEligible === true;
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
  return excuseBenchOverflow(rs, byId, lineup, out);
}

/**
 * Could the lineup's movable players fill an empty spot in starter slot `slot` without anyone leaving the lineup? Directly
 * (a movable bench player eligible for it) or by a chain of reassignments: a movable starter eligible for it moves
 * over and a bench player takes the spot he frees, and so on (audit BUG-135: C empty, a centre at FLX, a guard on the
 * bench is two steps from legal). `movable` says who may change slot (not locked, not fixed).
 */
export function fillableFromBench(rs: Ruleset, byId: ReadonlyMap<string, RosterPlayer>, lineup: readonly SlotAssignment[], slot: string, movable: (playerId: string) => boolean): boolean {
  const eligible = new Map(rs.roster.starters.map((s) => [s.slot, s.eligible]));
  const can = (playerId: string, to: string) => !!byId.get(playerId)?.positions.some((pos) => eligible.get(to)?.includes(pos));
  const movers = lineup.filter((a) => movable(a.playerId) && byId.has(a.playerId));
  // Slots where a spot can be opened: the empty one, then any slot a movable starter can leave for one already open.
  const open = new Set([slot]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const a of movers) {
      if (a.slot === BENCH || a.slot === INJURED_RESERVE || a.slot === MINORS || open.has(a.slot) || !eligible.has(a.slot)) continue;
      if ([...open].some((to) => can(a.playerId, to))) {
        open.add(a.slot);
        grew = true;
      }
    }
  }
  return movers.some((a) => a.slot === BENCH && [...open].some((to) => can(a.playerId, to)));
}

/**
 * A bench over its count only because starter slots sit empty with nobody on the roster able to fill them (e.g. no
 * kicker after a drop) is not a rule broken: those players have nowhere else to go. When that is the lineup's only
 * error and every empty starter spot has no movable (unlocked) bench player eligible for it, with at least as many such
 * spots as the overflow, the bench error becomes a warning (audit BUG-072; the same allowance as @fa/decisions
 * `emptySlotOverflow`, so the optimizer's lineup is not refused by the Yahoo save or the site). A spot that a
 * reassignment of unlocked starters would let a bench player fill is no excuse (`fillableFromBench`, audit BUG-135).
 */
function excuseBenchOverflow(rs: Ruleset, byId: ReadonlyMap<string, RosterPlayer>, lineup: readonly SlotAssignment[], out: Violation[]): Violation[] {
  const errors = out.filter((v) => v.severity === "error");
  if (!errors.length || !errors.every((v) => v.code === "slot-over-capacity" && v.slot === BENCH)) return out;
  const count = (slot: string) => lineup.filter((a) => a.slot === slot).length;
  const over = count(BENCH) - rs.roster.bench;
  let empty = 0;
  for (const s of rs.roster.starters) {
    const open = s.count - count(s.slot);
    if (open <= 0) continue;
    if (fillableFromBench(rs, byId, lineup, s.slot, (id) => !byId.get(id)?.locked)) return out;
    empty += open;
  }
  if (over < 1 || over > empty) return out;
  return out.map((v) =>
    v.severity === "error" ? { ...v, severity: "warning", code: "bench-overflow-empty-slot", message: `${v.message} Allowed: ${over} player(s) would start in a slot nobody on the roster can fill.` } : v,
  );
}

/**
 * The errors no lineup change can fix (audit O-03), when they are the lineup's only errors: the roster over its limit
 * (`roster-too-large`), or the bench over its count with every starter spot filled, because more players are off IR
 * and the minors than the starter and bench spots hold (the usual state the day a 2-for-1 trade lands). Only a roster
 * move clears them (a drop, an IR stint: Kyle's), and the best lineup of the others is legal in every other respect, so
 * it may still be saved. Returns those errors; undefined when there is no error or any error is of another kind.
 */
export function rosterCountOnly(rs: Ruleset, lineup: readonly SlotAssignment[], violations: readonly Violation[]): Violation[] | undefined {
  const errors = violations.filter((v) => v.severity === "error");
  if (!errors.length) return undefined;
  const starterSlots = new Set(rs.roster.starters.map((s) => s.slot));
  const starterSpots = rs.roster.starters.reduce((n, s) => n + s.count, 0);
  const startersFilled = lineup.filter((a) => starterSlots.has(a.slot)).length;
  const active = lineup.filter((a) => a.slot !== INJURED_RESERVE && a.slot !== MINORS).length;
  const benchIsCount = startersFilled === starterSpots && active > starterSpots + rs.roster.bench;
  return errors.every((v) => v.code === "roster-too-large" || (v.code === "slot-over-capacity" && v.slot === BENCH && benchIsCount)) ? errors : undefined;
}

export function hasErrors(violations: readonly Violation[]): boolean {
  return violations.some((v) => v.severity === "error");
}
