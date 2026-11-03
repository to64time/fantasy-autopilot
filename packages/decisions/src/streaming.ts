/**
 * K/DEF streaming and late-scratch swaps. Both are "swap only when the edge is clear" rules:
 * churn on small gaps costs roster spots and waiver position for nothing (projections explain
 * only a small share of weekly outcomes).
 */
export interface Candidate {
  id: string;
  name: string;
  /** Expected points this week (mean × P(play)). */
  expected: number;
  /** True when the player's game has started (cannot be added/started now). */
  locked?: boolean;
}

export interface StreamDecision {
  position: "K" | "DEF";
  current?: Candidate;
  best?: Candidate;
  gain: number;
  threshold: number;
  recommend: boolean;
  reason: string;
}

/**
 * Stream when the best free agent beats the current starter by at least `threshold` points. Never once the current
 * starter's game has started: his points already count for this week (Week 8, Sun Nov 1 2026: the 11:35 AM run
 * proposed dropping Spencer Shrader, whose 10 AM game was under way, for a 1:05 PM kicker).
 */
export function streamingDecision(position: "K" | "DEF", current: Candidate | undefined, freeAgents: readonly Candidate[], threshold = 1.5): StreamDecision {
  const pool = freeAgents.filter((c) => !c.locked);
  const best = pool.reduce<Candidate | undefined>((b, c) => (!b || c.expected > b.expected ? c : b), undefined);
  if (current?.locked) return { position, current, best, gain: 0, threshold, recommend: false, reason: `${current.name}'s game has started; keep ${current.name}` };
  if (!best) return { position, current, best: undefined, gain: 0, threshold, recommend: false, reason: "no available free agent" };
  if (!current) return { position, current, best, gain: best.expected, threshold, recommend: true, reason: `empty ${position} slot` };
  const gain = best.expected - current.expected;
  const recommend = gain >= threshold;
  return {
    position, current, best, gain, threshold, recommend,
    reason: recommend
      ? `${best.name} projects ${gain.toFixed(1)} more than ${current.name} (threshold ${threshold})`
      : `${best.name} projects only ${gain.toFixed(1)} more than ${current.name} (threshold ${threshold}); keep ${current.name}`,
  };
}

export interface ScratchSwap {
  out: Candidate;
  slot: string;
  replacement?: Candidate;
  reason: string;
}

/**
 * A starter is ruled out (inactive list, or status Out/Doubtful inside the lock window): swap in the
 * best unlocked bench player eligible for his slot. Returns one swap per ruled-out starter.
 */
export function lateScratchSwaps(input: {
  starters: Array<Candidate & { slot: string; eligible: readonly string[]; ruledOut: boolean }>;
  bench: Array<Candidate & { positions: readonly string[] }>;
  slotEligibility: (slot: string, positions: readonly string[]) => boolean;
}): ScratchSwap[] {
  const used = new Set<string>();
  const out: ScratchSwap[] = [];
  const scratched = input.starters.filter((s) => s.ruledOut).sort((a, b) => b.expected - a.expected);
  for (const s of scratched) {
    const options = input.bench
      .filter((b) => !b.locked && !used.has(b.id) && input.slotEligibility(s.slot, b.positions))
      .sort((a, b) => b.expected - a.expected);
    const rep = options[0];
    if (rep) used.add(rep.id);
    out.push({
      out: s,
      slot: s.slot,
      replacement: rep,
      reason: rep ? `${s.name} is out; start ${rep.name} (${rep.expected.toFixed(1)}) at ${s.slot}` : `${s.name} is out and no unlocked bench player can fill ${s.slot}`,
    });
  }
  return out;
}
