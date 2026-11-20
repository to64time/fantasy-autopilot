/**
 * The Hawks' daily lineup (FODS, head-to-head points, 2 G / 2 F / C / FLX).
 *
 * `planDailyLineup` takes the roster as the Lineup page shows it, each player's expected points for the day
 * (0 when he has no game or is out), and returns the best legal lineup under the ruleset, exact by enumeration
 * (13 main-roster players over 6 slots is a few thousand cases). Locked players keep their slot; IR and the
 * G-League unit are never touched. The result lists the moves from the current lineup, with the expected gain, so
 * an alert can say "Thomas in for Poole: +4.1 expected" and the executor can post exactly those moves. Ties go to the
 * slots players hold now, and a lineup that gains nothing lists no moves (audit BUG-024).
 */
import { type RosterPlayer, type Ruleset, type SlotAssignment, validateLineup } from "@fa/rules";

export interface DailyPlayer extends RosterPlayer {
  name: string;
  /** The slot FODS shows now (ruleset slot: G, F, C, FLX, BN, IR). */
  currentSlot: string;
  /** Expected fantasy points today; 0 when no game, out, or unknown. */
  expected: number;
  /** Why `expected` is what it is, for the alert ("no game", "OUT (knee)", "proj 31.2"). */
  note: string;
  /** Tip-off of his game today, if any. */
  tipoff?: Date;
  /** ESPN athlete id when resolved (for grading the day against the box scores). */
  athleteId?: string;
  /**
   * The parts of `expected`, kept with the plan so a live check need not parse the note (audit BUG-158): P(plays) today,
   * the per-game projection when he plays, and its projected minutes (when the fit gives them).
   */
  pPlay?: number;
  perGame?: number;
  minutes?: number;
}

export interface DailyMove {
  playerId: string;
  name: string;
  from: string;
  to: string;
}

export interface DailyPlan {
  lineup: SlotAssignment[];
  starters: Array<{ slot: string; player: DailyPlayer }>;
  /** Expected points of the chosen starters. */
  expected: number;
  /** Expected points of the lineup as FODS shows it now. */
  currentExpected: number;
  moves: DailyMove[];
  /** Starters with no game or 0 expected, which no legal swap could improve. */
  emptyValueSlots: string[];
  violations: ReturnType<typeof validateLineup>;
}

const BENCH = "BN";
const IR = "IR";

/**
 * Values closer than this are a tie: the same players summed in another order can differ in the last bits, and a
 * swap that gains nothing must not count as a gain (audit BUG-024).
 */
export const DAILY_TIE = 1e-6;

/**
 * Exact search: the assignment of players to starter slots that maximizes expected points; among assignments of equal
 * value (to `DAILY_TIE`), the one that moves the fewest players from the slot they hold now (audit BUG-024: a swap that
 * gains nothing costs a save, a push, and the whole row when one of its players has tipped off).
 */
export function optimizeDailyLineup(ruleset: Ruleset, players: readonly DailyPlayer[]): { assignment: Map<string, string>; expected: number } {
  const slots: string[] = [];
  for (const s of ruleset.roster.starters) for (let i = 0; i < s.count; i++) slots.push(s.slot);
  const eligible = new Map(ruleset.roster.starters.map((s) => [s.slot, new Set(s.eligible)]));
  // Candidates: main-roster players not on IR. A locked player stays where he is.
  const pool = players.filter((p) => p.currentSlot !== IR);
  const lockedStarters = pool.filter((p) => p.locked && p.currentSlot !== BENCH);
  const lockedBench = new Set(pool.filter((p) => p.locked && p.currentSlot === BENCH).map((p) => p.id));
  const fixed = new Map<string, string>(); // slot index -> player id, for locked starters
  const freeSlots: number[] = [];
  const usedLocked = new Set<string>();
  slots.forEach((slot, i) => {
    const l = lockedStarters.find((p) => p.currentSlot === slot && !usedLocked.has(p.id));
    if (l) {
      fixed.set(String(i), l.id);
      usedLocked.add(l.id);
    } else freeSlots.push(i);
  });
  const candidates = pool.filter((p) => !usedLocked.has(p.id) && !lockedBench.has(p.id));
  // Order candidates by expected points, so the first full assignment is a good bound.
  candidates.sort((a, b) => b.expected - a.expected || a.name.localeCompare(b.name));
  // Per slot, the same order with the player who holds that slot now first among equals: the no-move lineup is
  // found early, and the move bound below then prunes most of the tree.
  const tryOrder = new Map([...eligible.keys()].map((slot) => [slot, [...candidates].sort((a, b) => b.expected - a.expected || Number(b.currentSlot === slot) - Number(a.currentSlot === slot) || a.name.localeCompare(b.name))]));

  let best: { ids: (string | undefined)[]; value: number; moves: number } = { ids: [], value: -Infinity, moves: Infinity };
  const chosen: (string | undefined)[] = Array(freeSlots.length).fill(undefined);
  const used = new Set<string>();
  const prefixMax = (from: number) => {
    // Optimistic bound: the best remaining candidates regardless of slot.
    let bound = 0;
    let taken = 0;
    for (const c of candidates) {
      if (used.has(c.id)) continue;
      bound += Math.max(0, c.expected);
      if (++taken >= freeSlots.length - from) break;
    }
    return bound;
  };
  // `moves`: candidates placed so far in a slot other than their own; it only grows down the tree.
  const recurse = (k: number, value: number, moves: number) => {
    if (k === freeSlots.length) {
      // A candidate left out goes to the bench: a move unless he is there now.
      let total = moves;
      for (const c of candidates) if (!used.has(c.id) && c.currentSlot !== BENCH) total++;
      if (value > best.value + DAILY_TIE || (value >= best.value - DAILY_TIE && total < best.moves)) best = { ids: [...chosen], value, moves: total };
      return;
    }
    const bound = value + prefixMax(k);
    if (bound < best.value - DAILY_TIE) return; // cannot reach the best value
    if (bound <= best.value + DAILY_TIE && moves >= best.moves) return; // at most a tie, and no fewer moves
    const slot = slots[freeSlots[k]!]!;
    const ok = eligible.get(slot)!;
    for (const c of tryOrder.get(slot)!) {
      if (used.has(c.id) || !c.positions.some((p) => ok.has(p))) continue;
      used.add(c.id);
      chosen[k] = c.id;
      recurse(k + 1, value + c.expected, moves + (c.currentSlot === slot ? 0 : 1));
      used.delete(c.id);
      chosen[k] = undefined;
    }
    // An empty slot (fewer eligible players than slots) is allowed, worth 0.
    chosen[k] = undefined;
    recurse(k + 1, value, moves);
  };
  recurse(0, 0, 0);

  const assignment = new Map<string, string>();
  for (const [i, id] of fixed) assignment.set(id, slots[Number(i)]!);
  freeSlots.forEach((slotIndex, k) => {
    const id = best.ids[k];
    if (id) assignment.set(id, slots[slotIndex]!);
  });
  let expected = 0;
  for (const [id] of assignment) expected += players.find((p) => p.id === id)?.expected ?? 0;
  return { assignment, expected };
}

export function planDailyLineup(ruleset: Ruleset, players: readonly DailyPlayer[]): DailyPlan {
  const { assignment, expected } = optimizeDailyLineup(ruleset, players);
  const current: SlotAssignment[] = players.map((p) => ({ slot: p.currentSlot, playerId: p.id }));
  const currentExpected = players.filter((p) => p.currentSlot !== BENCH && p.currentSlot !== IR).reduce((s, p) => s + p.expected, 0);
  let lineup: SlotAssignment[] = players.map((p) => ({ slot: p.currentSlot === IR ? IR : assignment.get(p.id) ?? BENCH, playerId: p.id }));
  // No gain, no moves (audit BUG-024): when the best value is the lineup's own and that lineup is legal, it stays as it
  // is. (The tie-break above already lands there; this keeps the rule explicit for any equal-value path.)
  if (expected <= currentExpected + DAILY_TIE && !validateLineup(ruleset, players, current, { previous: current }).some((v) => v.severity === "error")) lineup = current;
  const byId = new Map(players.map((p) => [p.id, p]));
  const moves: DailyMove[] = [];
  for (const a of lineup) {
    const p = byId.get(a.playerId)!;
    if (a.slot !== p.currentSlot) moves.push({ playerId: p.id, name: p.name, from: p.currentSlot, to: a.slot });
  }
  const starters = lineup
    .filter((a) => a.slot !== BENCH && a.slot !== IR)
    .map((a) => ({ slot: a.slot, player: byId.get(a.playerId)! }))
    .sort((a, b) => slotOrder(ruleset, a.slot) - slotOrder(ruleset, b.slot) || b.player.expected - a.player.expected);
  const filled = new Map<string, number>();
  for (const s of starters) if (s.player.expected > 0) filled.set(s.slot, (filled.get(s.slot) ?? 0) + 1);
  const emptyValueSlots: string[] = [];
  for (const s of ruleset.roster.starters) for (let i = filled.get(s.slot) ?? 0; i < s.count; i++) emptyValueSlots.push(s.slot);
  const violations = validateLineup(ruleset, players, lineup, { previous: current });
  return { lineup, starters, expected: lineup === current ? currentExpected : expected, currentExpected, moves, emptyValueSlots, violations };
}

function slotOrder(ruleset: Ruleset, slot: string): number {
  const i = ruleset.roster.starters.findIndex((s) => s.slot === slot);
  return i < 0 ? 99 : i;
}
