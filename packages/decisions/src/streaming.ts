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
  /**
   * His points if he plays, set only for a player with no injury tag, no bye and no owner override this week. A K / DEF
   * stream between two such players is compared on it (Kyle, Dec 2 2026, "Stopgap now"): the model's pooled deep-tier
   * play rate (64% for a healthy kicker ranked 15th or worse) made a 3-point gain out of nothing. No forecast changes.
   */
  ifHealthy?: number;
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
  // An untagged starter against untagged free agents: both sides on their points if they play, so a rank-tier play
  // rate never decides a stream. Anyone with a tag, a bye or an override keeps his expectation (his chance of playing
  // is real news), and so does the whole comparison when the starter has one.
  const healthy = current?.ifHealthy !== undefined;
  const value = (c: Candidate) => (healthy && c.ifHealthy !== undefined ? c.ifHealthy : c.expected);
  const best = pool.reduce<Candidate | undefined>((b, c) => (!b || value(c) > value(b) ? c : b), undefined);
  if (current?.locked) return { position, current, best, gain: 0, threshold, recommend: false, reason: `${current.name}'s game has started; keep ${current.name}` };
  if (!best) return { position, current, best: undefined, gain: 0, threshold, recommend: false, reason: "no available free agent" };
  if (!current) return { position, current, best, gain: best.expected, threshold, recommend: true, reason: `empty ${position} slot` };
  const gain = value(best) - value(current);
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
 * best unlocked bench player eligible for his slot, only when that player projects more than the starter (a Doubtful
 * starter still carries his chance of playing in `expected`; a worse replacement is no swap). Returns one entry per
 * ruled-out starter, with or without a replacement. Pass the starter's `status` / `onBye` so the reason says what he is:
 * Doubtful is not Out (audit BUG-073).
 */
export function lateScratchSwaps(input: {
  starters: Array<Candidate & { slot: string; eligible: readonly string[]; ruledOut: boolean; status?: string; onBye?: boolean }>;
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
    const best = options[0];
    const rep = best && best.expected > s.expected ? best : undefined;
    if (rep) used.add(rep.id);
    const why = scratchWhy(s);
    out.push({
      out: s,
      slot: s.slot,
      replacement: rep,
      reason: rep
        ? `${why}; start ${rep.name} (${rep.expected.toFixed(1)}) at ${s.slot}`
        : best
          ? `${why}, but no unlocked bench player at ${s.slot} projects more than his ${s.expected.toFixed(1)} (best: ${best.name}, ${best.expected.toFixed(1)}); keep him`
          : `${why} and no unlocked bench player can fill ${s.slot}`,
    });
  }
  return out;
}

/** What the reason says about a ruled-out starter: on a bye, out, doubtful (with his projection), or, without a status, not expected to play. */
function scratchWhy(s: { name: string; expected: number; status?: string; onBye?: boolean }): string {
  if (s.onBye) return `${s.name} is on a bye`;
  const status = (s.status ?? "").trim().toUpperCase();
  if (status === "O" || status === "OUT") return `${s.name} is out`;
  if (status === "D" || status === "DOUBTFUL") return `${s.name} is doubtful (${s.expected.toFixed(1)} expected)`;
  return `${s.name} is not expected to play`;
}
