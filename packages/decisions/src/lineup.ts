/**
 * Lineup optimizer: the legal lineup with the highest total value. Exact search over slot
 * assignments (rosters are small), with @fa/rules' validateLineup as the final gate.
 */
import { BENCH, INJURED_RESERVE, type RosterPlayer, type Ruleset, type SlotAssignment, hasErrors, validateLineup } from "@fa/rules";

export interface ValuedPlayer extends RosterPlayer {
  /** The number to maximize (expected points, or win-probability contribution). */
  value: number;
}

export interface LineupResult {
  lineup: SlotAssignment[];
  starters: SlotAssignment[];
  total: number;
  violations: ReturnType<typeof validateLineup>;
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
  let best: { total: number; assign: Map<string, string> } = { total: -Infinity, assign: new Map() };
  const used = new Set<string>();
  const assign = new Map<string, string>();
  const candidates = remainingSlots.map((slot) =>
    free.filter((p) => p.positions.some((pos) => eligible.get(slot)!.has(pos))).sort((x, y) => y.value - x.value),
  );
  // Upper bound for pruning: best possible remaining = sum of top candidate values per remaining slot.
  const bound: number[] = new Array(remainingSlots.length + 1).fill(0);
  for (let i = remainingSlots.length - 1; i >= 0; i--) bound[i] = bound[i + 1]! + (candidates[i]![0]?.value ?? 0);

  const dfs = (i: number, total: number) => {
    if (total + bound[i]! <= best.total) return;
    if (i === remainingSlots.length) {
      best = { total, assign: new Map(assign) };
      return;
    }
    let tried = false;
    for (const p of candidates[i]!) {
      if (used.has(p.id)) continue;
      tried = true;
      used.add(p.id);
      assign.set(p.id, remainingSlots[i]!);
      dfs(i + 1, total + p.value);
      used.delete(p.id);
      assign.delete(p.id);
    }
    if (!tried) dfs(i + 1, total); // slot left empty (short roster)
  };
  dfs(0, 0);

  const lineup: SlotAssignment[] = [];
  for (const p of roster) {
    const slot = fixed.get(p.id) ?? best.assign.get(p.id) ?? (prev.get(p.id) === INJURED_RESERVE ? INJURED_RESERVE : BENCH);
    lineup.push({ slot, playerId: p.id });
  }
  const starters = lineup.filter((a) => a.slot !== BENCH && a.slot !== INJURED_RESERVE);
  const byId = new Map(roster.map((p) => [p.id, p]));
  const total = starters.reduce((s, a) => s + (byId.get(a.playerId)?.value ?? 0), 0);
  const violations = validateLineup(rs, roster, lineup, { previous: opts.previous });
  if (hasErrors(violations)) {
    // Never return an illegal lineup: fall back to the previous lineup when one exists.
    if (opts.previous) return { lineup: [...opts.previous], starters: opts.previous.filter((a) => a.slot !== BENCH && a.slot !== INJURED_RESERVE), total: NaN, violations };
  }
  return { lineup, starters, total, violations };
}
