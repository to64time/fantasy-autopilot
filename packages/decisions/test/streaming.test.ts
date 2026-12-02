import { describe, expect, it } from "vitest";
import { lateScratchSwaps, streamingDecision } from "../src/index";

describe("streamingDecision", () => {
  it("two untagged kickers are compared on their points if they play, not on a rank tier's play rate (Kyle, Dec 2 2026: the stopgap)", () => {
    // K15 at the deep tier's 64%: 8.1 if he plays, 5.2 expected. K14 at the startable rate: 8.4 either way.
    const mine = { id: "k15", name: "My Kicker", expected: 5.2, ifHealthy: 8.1 };
    const fa = { id: "k14", name: "FA Kicker", expected: 8.4, ifHealthy: 8.4 };
    const d = streamingDecision("K", mine, [fa]);
    expect(d.recommend).toBe(false);
    expect(d.gain).toBeCloseTo(0.3, 6);
    // A real edge still streams, and the best free agent is the best on the same measure.
    const better = streamingDecision("K", mine, [fa, { id: "k3", name: "Top Kicker", expected: 9.9, ifHealthy: 10.2 }, { id: "k20", name: "Deep Kicker", expected: 6.0, ifHealthy: 9.4 }]);
    expect(better).toMatchObject({ recommend: true, best: { id: "k3" } });
    expect(better.gain).toBeCloseTo(2.1, 6);
    // A starter with a tag (no ifHealthy) keeps the expectation on both sides: his chance of playing is real news.
    const hurt = streamingDecision("K", { id: "k15", name: "My Kicker", expected: 4.0 }, [fa]);
    expect(hurt).toMatchObject({ recommend: true });
    expect(hurt.gain).toBeCloseTo(4.4, 6);
    // A free agent with a tag is measured on his expectation against the healthy starter.
    expect(streamingDecision("K", mine, [{ id: "kq", name: "Questionable Kicker", expected: 5.0 }]).recommend).toBe(false);
  });
  const cur = { id: "k1", name: "Current K", expected: 7.5 };
  it("streams only when the gain clears the threshold", () => {
    const small = streamingDecision("K", cur, [{ id: "k2", name: "FA K", expected: 8.5 }]);
    expect(small.recommend).toBe(false);
    expect(small.gain).toBeCloseTo(1.0);
    const big = streamingDecision("K", cur, [{ id: "k2", name: "FA K", expected: 9.2 }, { id: "k3", name: "Other", expected: 8.0 }]);
    expect(big.recommend).toBe(true);
    expect(big.best?.id).toBe("k2");
  });
  it("fills an empty slot with anyone and ignores locked free agents", () => {
    const empty = streamingDecision("DEF", undefined, [{ id: "d1", name: "D1", expected: 6 }]);
    expect(empty.recommend).toBe(true);
    const locked = streamingDecision("DEF", cur, [{ id: "d1", name: "D1", expected: 20, locked: true }]);
    expect(locked.recommend).toBe(false);
    expect(locked.reason).toContain("no available");
  });
  it("never streams out a starter whose game has started (Week 8: Shrader for McManus at 11:35 AM)", () => {
    const shrader = { id: "00-0039576", name: "Spencer Shrader", expected: 5.02, locked: true };
    const d = streamingDecision("K", shrader, [{ id: "00-0029822", name: "Brandon McManus", expected: 8.89 }]);
    expect(d).toMatchObject({ recommend: false, gain: 0, reason: "Spencer Shrader's game has started; keep Spencer Shrader" });
    expect(d.best?.id).toBe("00-0029822");
    expect(streamingDecision("K", { ...shrader, locked: false }, [{ id: "00-0029822", name: "Brandon McManus", expected: 8.89 }]).recommend).toBe(true);
  });
  it("honors a per-league threshold", () => {
    const d = streamingDecision("K", cur, [{ id: "k2", name: "FA K", expected: 8.5 }], 0.5);
    expect(d.recommend).toBe(true);
  });
});

describe("lateScratchSwaps", () => {
  const elig = (slot: string, positions: readonly string[]) => {
    const table: Record<string, string[]> = { QB: ["QB"], RB: ["RB"], WR: ["WR"], TE: ["TE"], "W/T": ["WR", "TE"], "W/R": ["WR", "RB"], K: ["K"], DEF: ["DEF"] };
    return positions.some((p) => table[slot]?.includes(p));
  };
  it("replaces each ruled-out starter with the best eligible unlocked bench player, no double use", () => {
    // A ruled-out starter's `expected` carries his small chance of playing (audit BUG-073: a replacement must beat it).
    const swaps = lateScratchSwaps({
      starters: [
        { id: "wr1", name: "WR1", expected: 1.2, slot: "WR", eligible: ["WR"], ruledOut: true },
        { id: "rb1", name: "RB1", expected: 0, slot: "W/R", eligible: ["WR", "RB"], ruledOut: true },
        { id: "qb", name: "QB", expected: 18, slot: "QB", eligible: ["QB"], ruledOut: false },
      ],
      bench: [
        { id: "wr5", name: "WR5", expected: 7, positions: ["WR"] },
        { id: "rb4", name: "RB4", expected: 6, positions: ["RB"] },
        { id: "wr6", name: "WR6", expected: 9, positions: ["WR"], locked: true },
      ],
      slotEligibility: elig,
    });
    expect(swaps).toHaveLength(2);
    expect(swaps[0]).toMatchObject({ out: { id: "wr1" }, replacement: { id: "wr5" } });
    expect(swaps[1]).toMatchObject({ out: { id: "rb1" }, replacement: { id: "rb4" } });
  });
  it("reports when nobody can fill the slot", () => {
    const swaps = lateScratchSwaps({
      starters: [{ id: "te", name: "TE1", expected: 6, slot: "TE", eligible: ["TE"], ruledOut: true }],
      bench: [{ id: "rb", name: "RB", expected: 6, positions: ["RB"] }],
      slotEligibility: elig,
    });
    expect(swaps[0]?.replacement).toBeUndefined();
    expect(swaps[0]?.reason).toContain("no unlocked bench player");
  });
  it("never swaps in a bench player who projects less than the starter, and keeps him for the next slot (audit BUG-073)", () => {
    const swaps = lateScratchSwaps({
      starters: [
        { id: "wr1", name: "Doubtful WR", expected: 4.1, status: "D", slot: "WR", eligible: ["WR"], ruledOut: true },
        { id: "wr2", name: "Out WR", expected: 0, status: "O", slot: "W/T", eligible: ["WR", "TE"], ruledOut: true },
      ],
      bench: [{ id: "wr5", name: "WR5", expected: 3.5, positions: ["WR"] }],
      slotEligibility: elig,
    });
    expect(swaps[0]).toMatchObject({ out: { id: "wr1" }, replacement: undefined });
    expect(swaps[0]!.reason).toBe("Doubtful WR is doubtful (4.1 expected), but no unlocked bench player at WR projects more than his 4.1 (best: WR5, 3.5); keep him");
    // WR5 was not used up by the refused swap.
    expect(swaps[1]).toMatchObject({ out: { id: "wr2" }, replacement: { id: "wr5" } });
    expect(swaps[1]!.reason).toBe("Out WR is out; start WR5 (3.5) at W/T");
  });
  it("words a bye, a Doubtful and an Out starter apart; without a status, not expected to play", () => {
    const one = (s: { status?: string; onBye?: boolean }) =>
      lateScratchSwaps({ starters: [{ id: "x", name: "X", expected: 0.4, slot: "WR", eligible: ["WR"], ruledOut: true, ...s }], bench: [{ id: "b", name: "B", expected: 6, positions: ["WR"] }], slotEligibility: elig })[0]!.reason;
    expect(one({ onBye: true })).toBe("X is on a bye; start B (6.0) at WR");
    expect(one({ status: "D" })).toBe("X is doubtful (0.4 expected); start B (6.0) at WR");
    expect(one({ status: "O" })).toBe("X is out; start B (6.0) at WR");
    expect(one({})).toBe("X is not expected to play; start B (6.0) at WR");
  });
});
