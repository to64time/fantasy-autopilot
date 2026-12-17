/**
 * Lineup optimizer: the legal lineup with the highest total value. Exact search over slot
 * assignments (rosters are small), with @fa/rules' validateLineup as the final gate.
 */
import { BENCH, INJURED_RESERVE, type RosterPlayer, type Ruleset, type SlotAssignment, fillableFromBench, hasErrors, validateLineup } from "@fa/rules";

export interface ValuedPlayer extends RosterPlayer {
  /** The number to maximize (expected points, or win-probability contribution). */
  value: number;
}

export interface LineupResult {
  lineup: SlotAssignment[];
  starters: SlotAssignment[];
  total: number;
  violations: ReturnType<typeof validateLineup>;
  /** Why the lineup is not the plain optimum: the previous lineup kept (`total` NaN), a bench over its count allowed (audit BUG-072), or a player left in an IR slot he is no longer eligible for (audit B-51). */
  note?: string;
}

/**
 * Choose starters to maximize summed value. Locked players keep their previous slot. Everyone else
 * goes to the bench (or IR when eligible and the previous lineup had them there).
 */
export function optimizeLineup(rs: Ruleset, roster: readonly ValuedPlayer[], opts: { previous?: readonly SlotAssignment[] } = {}): LineupResult {
  const prev = new Map((opts.previous ?? []).map((a) => [a.playerId, a.slot]));
  const slots: string[] = [];
  for (const s of rs.roster.starters) for (let i = 0; i < s.count; i++) slots.push(s.slot);
  const eligible = new Map(rs.roster.starters.map((s) => [s.slot, new Set(s.eligible)]));

  // Fixed assignments: locked players stay where they were (starter or bench).
  const fixed = new Map<string, string>();
  for (const p of roster) {
    if (p.locked && prev.has(p.id)) fixed.set(p.id, prev.get(p.id)!);
  }
  const remainingSlots = [...slots];
  for (const [, slot] of fixed) {
    const i = remainingSlots.indexOf(slot);
    if (i >= 0) remainingSlots.splice(i, 1);
  }
  const free = roster.filter((p) => !fixed.has(p.id) && !(prev.get(p.id) === INJURED_RESERVE && p.status && rs.roster.ir.eligibleStatuses.includes(p.status)));

  // Order slots most-constrained first so the search prunes well.
  remainingSlots.sort((a, b) => eligible.get(a)!.size - eligible.get(b)!.size);
  // The best lineup fills the most slots and, among those, has the highest total (Kyle, Nov 24 2026: always fill; audit
  // BUG-216): a player worth 0 or less (on a bye, ruled out, negative actual points) still beats an empty slot. With
  // values of 0 or more this is the same lineup as the highest total first.
  let best: { total: number; filled: number; assign: Map<string, string> } = { total: -Infinity, filled: -1, assign: new Map() };
  const beats = (total: number, filled: number) => filled > best.filled || (filled === best.filled && total > best.total);
  const used = new Set<string>();
  const assign = new Map<string, string>();
  const candidates = remainingSlots.map((slot) =>
    free.filter((p) => p.positions.some((pos) => eligible.get(slot)!.has(pos))).sort((x, y) => y.value - x.value),
  );
  // Upper bounds for pruning, from slot i on: `fillable`, the slots with any candidate (the most that can still be
  // filled), and `bound`, the sum of their top candidates' values. A branch filling fewer than `fillable` cannot beat a
  // best that already fills that many, and one filling them all adds at most `bound`: the pair never under-promises,
  // negative values included (an empty slot adds 0, more than a negative top, only in a branch that fills fewer).
  const fillable: number[] = new Array(remainingSlots.length + 1).fill(0);
  const bound: number[] = new Array(remainingSlots.length + 1).fill(0);
  for (let i = remainingSlots.length - 1; i >= 0; i--) {
    fillable[i] = fillable[i + 1]! + (candidates[i]!.length ? 1 : 0);
    bound[i] = bound[i + 1]! + (candidates[i]![0]?.value ?? 0);
  }

  const dfs = (i: number, total: number, filled: number) => {
    // Prune when even every remaining slot filled by its top candidate cannot beat the best found.
    if (!beats(total + bound[i]!, filled + fillable[i]!)) return;
    if (i === remainingSlots.length) {
      best = { total, filled, assign: new Map(assign) };
      return;
    }
    let tried = false;
    for (const p of candidates[i]!) {
      if (used.has(p.id)) continue;
      tried = true;
      used.add(p.id);
      assign.set(p.id, remainingSlots[i]!);
      dfs(i + 1, total + p.value, filled + 1);
      used.delete(p.id);
      assign.delete(p.id);
    }
    if (!tried) dfs(i + 1, total, filled); // slot left empty (short roster)
  };
  dfs(0, 0, 0);

  // A player sitting in an IR slot who is no longer IR-eligible (activated in real life) and is not chosen to start goes
  // to the bench while the bench has room. With no room he stays where he is: that was already true of the previous
  // lineup, so it is told as a note asking for a roster move, never a reason to throw the optimum away (audit B-51).
  const irNow = (p: ValuedPlayer) => !!p.status && rs.roster.ir.eligibleStatuses.includes(p.status);
  const staleIr = roster.filter((p) => !fixed.has(p.id) && !best.assign.has(p.id) && prev.get(p.id) === INJURED_RESERVE && !irNow(p));
  const stale = new Set(staleIr.map((p) => p.id));
  const slotOf = new Map<string, string>();
  for (const p of roster) {
    if (stale.has(p.id)) continue;
    slotOf.set(p.id, fixed.get(p.id) ?? best.assign.get(p.id) ?? (prev.get(p.id) === INJURED_RESERVE ? INJURED_RESERVE : BENCH));
  }
  let benchRoom = rs.roster.bench - [...slotOf.values()].filter((slot) => slot === BENCH).length;
  const stuckOnIr: string[] = [];
  for (const p of staleIr) {
    if (benchRoom > 0) {
      slotOf.set(p.id, BENCH);
      benchRoom--;
    } else {
      slotOf.set(p.id, INJURED_RESERVE);
      stuckOnIr.push(p.id);
    }
  }
  const lineup: SlotAssignment[] = roster.map((p) => ({ slot: slotOf.get(p.id)!, playerId: p.id }));
  const starters = lineup.filter((a) => a.slot !== BENCH && a.slot !== INJURED_RESERVE);
  const byId = new Map(roster.map((p) => [p.id, p]));
  const total = starters.reduce((s, a) => s + (byId.get(a.playerId)?.value ?? 0), 0);
  const stuck = new Set(stuckOnIr);
  const irNote = stuckOnIr.length
    ? `Roster move needed: ${stuckOnIr.join(", ")} ${stuckOnIr.length === 1 ? "is" : "are"} in an IR slot but no longer IR-eligible, and the bench is full. The lineup around ${stuckOnIr.length === 1 ? "him" : "them"} is still the best one.`
    : undefined;
  const violations = validateLineup(rs, roster, lineup, { previous: opts.previous }).map((v) =>
    v.code === "ir-ineligible" && v.playerId && stuck.has(v.playerId)
      ? { ...v, severity: "warning" as const, message: `${v.message} He was there already and the bench is full: make a roster move.` }
      : v,
  );
  // A starter slot no player on the roster can fill (no K at all) sends its spot to the bench: the bench then runs over
  // its count while the roster still fits. That is not an illegal lineup to throw away (audit BUG-072).
  const overflow = emptySlotOverflow(rs, roster, lineup, violations, fixed);
  if (overflow) return { lineup, starters, total, violations: overflow.violations, note: [overflow.note, irNote].filter(Boolean).join(" ") };
  if (hasErrors(violations)) {
    // Never return an illegal lineup: fall back to the previous lineup when one exists, and say why.
    if (opts.previous) {
      const why = violations.filter((v) => v.severity === "error").map((v) => v.message).join(" ");
      return { lineup: [...opts.previous], starters: opts.previous.filter((a) => a.slot !== BENCH && a.slot !== INJURED_RESERVE), total: NaN, violations, note: `Lineup kept as it was: the best lineup broke a rule (${why})` };
    }
  }
  return { lineup, starters, total, violations, ...(irNote ? { note: irNote } : {}) };
}

/**
 * When the lineup's only errors are the bench over its count, and every starter slot left empty has no movable bench
 * player eligible for it (nobody on the roster can play it), with at least as many such empty spots as the bench's
 * overflow: the overflow is those spots' players, not a rule broken. Returns the violations with the bench error as a
 * warning, and a note; undefined otherwise (audit BUG-072). `@fa/rules` `validateLineup` itself still calls it an error.
 */
export function emptySlotOverflow(
  rs: Ruleset,
  roster: readonly RosterPlayer[],
  lineup: readonly SlotAssignment[],
  violations: ReturnType<typeof validateLineup>,
  fixed: ReadonlyMap<string, string> = new Map(),
): { violations: ReturnType<typeof validateLineup>; note: string } | undefined {
  // The bench overflow shows either as @fa/rules' error or, now that validateLineup applies the same allowance, as its
  // "bench-overflow-empty-slot" warning; any other error means a rule really is broken.
  const benchOver = (v: (typeof violations)[number]) => (v.code === "slot-over-capacity" && v.slot === BENCH) || v.code === "bench-overflow-empty-slot";
  if (!violations.some(benchOver) || violations.some((v) => v.severity === "error" && !benchOver(v))) return undefined;
  const count = (slot: string) => lineup.filter((a) => a.slot === slot).length;
  const over = count(BENCH) - rs.roster.bench;
  const byId = new Map(roster.map((p) => [p.id, p]));
  const empty: string[] = [];
  for (const s of rs.roster.starters) {
    const open = s.count - count(s.slot);
    if (open <= 0) continue;
    // A slot a bench player could take, directly or once movable starters are reassigned (audit BUG-135), was left
    // empty by choice, not for want of a player: no excuse for the overflow.
    if (fillableFromBench(rs, byId, lineup, s.slot, (id) => !fixed.has(id))) return undefined;
    for (let i = 0; i < open; i++) empty.push(s.slot);
  }
  if (over < 1 || over > empty.length) return undefined;
  const slots = [...new Set(empty)].join(", ");
  const note = `no player on the roster can fill ${slots}, so ${over === 1 ? "its spot goes" : "those spots go"} to the bench (${count(BENCH)} on a ${rs.roster.bench}-man bench)`;
  return {
    violations: violations.map((v) => (v.severity === "error" ? { ...v, severity: "warning" as const, message: `${v.message} Allowed: ${note}.` } : v)),
    note: `Lineup: ${note}.`,
  };
}
