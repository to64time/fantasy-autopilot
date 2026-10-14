/**
 * The best legal lineup's total, fast: the roster-value simulation evaluates thousands of lineups
 * (one per draw and week), too many for `optimizeLineup`'s slot search. For single-position players
 * the optimum has a closed form: every flex slot takes one position or stays empty, so enumerate the
 * flex patterns (a handful for any real league), and within a position the slots always go to the
 * best-valued players. A roster with a multi-position player is not handled here: the caller falls
 * back to `optimizeLineup` (`canEvaluate`). Values are taken as non-negative (points), so filling a
 * slot never hurts; `optimizeLineup` fills every slot it can under the same assumption.
 * Property-tested against `optimizeLineup` in test/lineupValue.test.ts.
 */
import type { Ruleset } from "@fa/rules";

export interface CompiledSlots {
  positions: string[];
  /** Slots eligible for exactly one position: position -> count. */
  pure: Record<string, number>;
  /** Each flex pattern as position -> number of flex slots given to it (deduplicated). */
  patterns: Array<Record<string, number>>;
  /** Total starter slots (pure + flex). */
  starters: number;
  /** Position -> the most slots it can ever fill (pure + every flex slot it is eligible for). */
  maxPerPosition: Record<string, number>;
}

export function compileSlots(rs: Ruleset): CompiledSlots {
  const pure: Record<string, number> = {};
  const flex: string[][] = [];
  const positions = new Set<string>();
  let starters = 0;
  for (const s of rs.roster.starters) {
    for (const e of s.eligible) positions.add(e);
    starters += s.count;
    if (s.eligible.length === 1) pure[s.eligible[0]!] = (pure[s.eligible[0]!] ?? 0) + s.count;
    else for (let i = 0; i < s.count; i++) flex.push([...s.eligible]);
  }
  // Every way to hand the flex slots to positions (a slot may also stay empty: "" ), as count vectors.
  const seen = new Set<string>();
  const patterns: Array<Record<string, number>> = [];
  const current: Record<string, number> = {};
  const walk = (i: number) => {
    if (i === flex.length) {
      const key = [...positions].sort().map((p) => `${p}:${current[p] ?? 0}`).join(",");
      if (!seen.has(key)) {
        seen.add(key);
        patterns.push(Object.fromEntries(Object.entries(current).filter(([, n]) => n > 0)));
      }
      return;
    }
    for (const p of [...flex[i]!, ""]) {
      if (p) current[p] = (current[p] ?? 0) + 1;
      walk(i + 1);
      if (p) current[p]! -= 1;
    }
  };
  walk(0);
  // Fuller patterns first: with non-negative values the first full pattern that fits is the best of its kind.
  patterns.sort((a, b) => sum(b) - sum(a));
  const maxPerPosition: Record<string, number> = {};
  for (const p of positions) maxPerPosition[p] = (pure[p] ?? 0) + flex.filter((f) => f.includes(p)).length;
  return { positions: [...positions], pure, patterns, starters, maxPerPosition };
}

function sum(r: Record<string, number>): number {
  let t = 0;
  for (const v of Object.values(r)) t += v;
  return t;
}

export interface ValuedSlotPlayer {
  id: string;
  positions: readonly string[];
  value: number;
}

/** True when every player has one position: the fast evaluator applies. */
export function canEvaluate(players: readonly { positions: readonly string[] }[]): boolean {
  return players.every((p) => p.positions.length === 1);
}

/**
 * Values per position, sorted best first, as prefix sums: prefix[k] = the best k players' total.
 * Built once per evaluation; `bestTotal` then reads one number per position per pattern.
 */
export function prefixSums(compiled: CompiledSlots, players: readonly ValuedSlotPlayer[]): Map<string, Float64Array> {
  const byPos = new Map<string, number[]>();
  for (const p of players) {
    const pos = p.positions[0]!;
    if (!(pos in compiled.maxPerPosition)) continue; // a position with no slot never starts
    const list = byPos.get(pos);
    if (list) list.push(p.value);
    else byPos.set(pos, [p.value]);
  }
  const out = new Map<string, Float64Array>();
  for (const [pos, values] of byPos) {
    values.sort((a, b) => b - a);
    const n = Math.min(values.length, compiled.maxPerPosition[pos]!);
    const prefix = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i]! + values[i]!;
    out.set(pos, prefix);
  }
  return out;
}

const EMPTY = new Float64Array(1);

/** The best legal lineup's total for single-position players: the best flex pattern over the prefix sums. */
export function bestTotal(compiled: CompiledSlots, prefix: ReadonlyMap<string, Float64Array>): number {
  let best = -Infinity;
  for (const pattern of compiled.patterns) {
    let total = 0;
    for (const pos of compiled.positions) {
      const pre = prefix.get(pos) ?? EMPTY;
      const want = (compiled.pure[pos] ?? 0) + (pattern[pos] ?? 0);
      total += pre[Math.min(want, pre.length - 1)]!;
    }
    if (total > best) best = total;
  }
  return best;
}

/** Convenience: the best legal lineup's total for a roster of single-position players. */
export function lineupValue(compiled: CompiledSlots, players: readonly ValuedSlotPlayer[]): number {
  return bestTotal(compiled, prefixSums(compiled, players));
}

/**
 * The same optimum with the chosen players: used where the lineup itself is needed (the study's
 * realized target scores the lineup the forecast picks with the actual points). Ties within a
 * position go to the earlier player in the roster order.
 */
export function bestLineup(compiled: CompiledSlots, players: readonly ValuedSlotPlayer[]): { total: number; starters: string[] } {
  const byPos = new Map<string, ValuedSlotPlayer[]>();
  for (const p of players) {
    const pos = p.positions[0]!;
    if (!(pos in compiled.maxPerPosition)) continue;
    const list = byPos.get(pos);
    if (list) list.push(p);
    else byPos.set(pos, [p]);
  }
  for (const list of byPos.values()) list.sort((a, b) => b.value - a.value);
  let best = -Infinity;
  let bestPattern: Record<string, number> | undefined;
  for (const pattern of compiled.patterns) {
    let total = 0;
    for (const pos of compiled.positions) {
      const list = byPos.get(pos) ?? [];
      const want = Math.min(list.length, (compiled.pure[pos] ?? 0) + (pattern[pos] ?? 0));
      for (let i = 0; i < want; i++) total += list[i]!.value;
    }
    if (total > best) {
      best = total;
      bestPattern = pattern;
    }
  }
  const starters: string[] = [];
  for (const pos of compiled.positions) {
    const list = byPos.get(pos) ?? [];
    const want = Math.min(list.length, (compiled.pure[pos] ?? 0) + (bestPattern?.[pos] ?? 0));
    for (let i = 0; i < want; i++) starters.push(list[i]!.id);
  }
  return { total: best, starters };
}

/** True when the roster can fill every starter slot (ignoring values): some pattern has enough players at every position. */
export function canFillAll(compiled: CompiledSlots, players: readonly { positions: readonly string[] }[]): boolean {
  const count = new Map<string, number>();
  for (const p of players) count.set(p.positions[0]!, (count.get(p.positions[0]!) ?? 0) + 1);
  return compiled.patterns.some((pattern) => sum(pattern) + sum(compiled.pure) === compiled.starters && compiled.positions.every((pos) => (count.get(pos) ?? 0) >= (compiled.pure[pos] ?? 0) + (pattern[pos] ?? 0)));
}
