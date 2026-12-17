import { readFileSync } from "node:fs";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { hasErrors, requireRuleset, validateLineup } from "@fa/rules";
import { emptySlotOverflow, optimizeLineup, type ValuedPlayer } from "../src/index";

const rs = requireRuleset(JSON.parse(readFileSync(new URL("../../../leagues/hypeseason/ruleset.v1.json", import.meta.url), "utf8")));

const P = (id: string, pos: string, value: number, extra: Partial<ValuedPlayer> = {}): ValuedPlayer => ({ id, positions: [pos], value, ...extra });
const roster: ValuedPlayer[] = [
  P("qb1", "QB", 18), P("qb2", "QB", 15),
  P("rb1", "RB", 14), P("rb2", "RB", 12), P("rb3", "RB", 11), P("rb4", "RB", 5),
  P("wr1", "WR", 13), P("wr2", "WR", 10), P("wr3", "WR", 9), P("wr4", "WR", 8),
  P("te1", "TE", 7), P("te2", "TE", 6.5),
  P("k1", "K", 8), P("def1", "DEF", 7),
  P("wr5", "WR", 2), P("rb5", "RB", 1),
];

describe("optimizeLineup", () => {
  it("fills every slot with the best legal combination (flex-aware)", () => {
    const r = optimizeLineup(rs, roster);
    expect(hasErrors(r.violations)).toBe(false);
    const slotOf = Object.fromEntries(r.lineup.map((a) => [a.playerId, a.slot]));
    expect(slotOf.qb1).toBe("QB");
    expect([slotOf.rb1, slotOf.rb2]).toEqual(["RB", "RB"]);
    expect(slotOf.rb3).toBe("W/R"); // RB3 (11) beats WR4 (8) at W/R
    expect(slotOf.wr3).toBe("W/T"); // WR3 (9) beats TE2 (6.5) at W/T
    expect(slotOf.te1).toBe("TE");
    expect(slotOf.qb2).toBe("BN");
    expect(r.total).toBeCloseTo(18 + 14 + 12 + 13 + 10 + 7 + 9 + 11 + 8 + 7);
  });

  it("starts a player worth 0 (a bye) rather than leave a slot empty at the same total", () => {
    // Found by the lineupValue property test: the first lineup searched benched te2 and left W/R empty, and an equal
    // total never replaced it.
    const byes = [P("qb", "QB", 18), P("rb1", "RB", 12), P("rb2", "RB", 9), P("wr1", "WR", 14), P("wr2", "WR", 11), P("wr3", "WR", 0), P("te1", "TE", 7), P("te2", "TE", 0), P("k", "K", 8), P("def", "DEF", 6)];
    const r = optimizeLineup(rs, byes);
    expect(r.violations).toEqual([]);
    expect(r.lineup.filter((a) => a.slot === "BN")).toEqual([]);
    expect(r.total).toBe(18 + 12 + 9 + 14 + 11 + 7 + 8 + 6);
  });

  it("keeps locked players where they were", () => {
    const previous = optimizeLineup(rs, roster).lineup;
    const locked = roster.map((p) => (p.id === "qb2" || p.id === "qb1" ? { ...p, locked: true } : p));
    // qb1 locked as starter, qb2 locked on bench; even if qb2's value jumps, nothing moves.
    const bumped = locked.map((p) => (p.id === "qb2" ? { ...p, value: 40 } : p));
    const r = optimizeLineup(rs, bumped, { previous });
    expect(hasErrors(r.violations)).toBe(false);
    const slotOf = Object.fromEntries(r.lineup.map((a) => [a.playerId, a.slot]));
    expect(slotOf.qb1).toBe("QB");
    expect(slotOf.qb2).toBe("BN");
  });

  describe("a starter slot nobody on the roster can fill (audit BUG-072)", () => {
    // 16 players and no K: the K spot's player sits on the bench, 7 on a 6-man bench, while the roster still fits.
    const noK = roster.map((p) => (p.id === "k1" ? P("wr6", "WR", 3) : p));
    const best = optimizeLineup(rs, noK).lineup;
    // Yahoo's lineup this week: wr1 benched, wr5 starting.
    const previous = best.map((a) => (a.playerId === "wr1" ? { ...a, slot: "BN" } : a.playerId === "wr5" ? { ...a, slot: "WR" } : a));

    it("returns the best lineup, not the previous one, with the bench overflow allowed and a note", () => {
      const r = optimizeLineup(rs, noK, { previous });
      const slotOf = Object.fromEntries(r.lineup.map((a) => [a.playerId, a.slot]));
      expect(slotOf.wr1).toBe("WR");
      expect(slotOf.wr5).toBe("BN");
      expect(r.lineup.filter((a) => a.slot === "BN")).toHaveLength(7);
      expect(r.lineup.some((a) => a.slot === "K")).toBe(false);
      expect(r.total).toBeCloseTo(18 + 14 + 12 + 13 + 10 + 7 + 9 + 11 + 7);
      expect(hasErrors(r.violations)).toBe(false);
      expect(r.violations).toEqual(expect.arrayContaining([
        expect.objectContaining({ severity: "warning", code: "bench-overflow-empty-slot", slot: "BN" }),
        expect.objectContaining({ severity: "warning", code: "empty-starter-slot", slot: "K" }),
      ]));
      expect(r.note).toBe("Lineup: no player on the roster can fill K, so its spot goes to the bench (7 on a 6-man bench).");
    });

    it("a slot left empty while a bench player could take it is no excuse for the overflow", () => {
      // The search itself never leaves a fillable slot empty; a hand-made lineup with te1 benched and TE empty shows the guard.
      const lineup = best.map((a) => (a.playerId === "te1" ? { ...a, slot: "BN" } : a));
      expect(emptySlotOverflow(rs, noK, lineup, validateLineup(rs, noK, lineup))).toBeUndefined();
      // ...unless both tight ends are locked on the bench: then nobody movable can play TE either.
      expect(emptySlotOverflow(rs, noK, lineup, validateLineup(rs, noK, lineup), new Map([["te1", "BN"], ["te2", "BN"]]))?.note).toBe(
        "Lineup: no player on the roster can fill TE, K, so those spots go to the bench (8 on a 6-man bench).",
      );
      // The best lineup's own check, for comparison.
      expect(emptySlotOverflow(rs, noK, best, validateLineup(rs, noK, best))?.violations.every((v) => v.severity === "warning")).toBe(true);
    });

    it("a slot a two-step move would fill is no excuse either (audit BUG-135)", () => {
      // TE empty with a tight end sitting at W/T and wide receivers on the bench: te1 to TE, a receiver to W/T.
      const hasWt = best.some((a) => a.slot === "W/T");
      expect(hasWt).toBe(true);
      const wtNow = best.find((a) => a.slot === "W/T")!.playerId;
      const lineup = best.map((a) => (a.playerId === "te1" ? { ...a, slot: "W/T" } : a.playerId === wtNow ? { ...a, slot: "BN" } : a.playerId === "te2" ? { ...a, slot: "BN" } : a));
      const fixedTe2 = new Map([["te2", "BN"]]);
      expect(emptySlotOverflow(rs, noK, lineup, validateLineup(rs, noK, lineup), fixedTe2)).toBeUndefined();
      // te1 fixed at W/T as well: nobody movable can reach TE, so the overflow is allowed again.
      expect(emptySlotOverflow(rs, noK, lineup, validateLineup(rs, noK, lineup), new Map([...fixedTe2, ["te1", "W/T"]]))).toBeDefined();
    });

    it("a roster over its size still falls back, with the rule in the note", () => {
      const big = [...roster, P("wr7", "WR", 1)];
      const r = optimizeLineup(rs, big, { previous: [...optimizeLineup(rs, roster).lineup, { slot: "BN", playerId: "wr7" }] });
      expect(r.total).toBeNaN();
      expect(r.note).toContain("Roster has 17 players; the limit is 16.");
    });
  });

  it("never returns an illegal lineup for random rosters (property test)", () => {
    const pos = fc.constantFrom("QB", "RB", "WR", "TE", "K", "DEF");
    const player = fc.record({ pos, value: fc.double({ min: 0, max: 30, noNaN: true }), locked: fc.boolean() });
    fc.assert(
      fc.property(fc.array(player, { minLength: 1, maxLength: 16 }), (ps) => {
        // Skip rosters that cannot be legal: more players must sit than the bench holds.
        const c = (pos: string) => ps.filter((p) => p.pos === pos).length;
        let starters = Math.min(c("QB"), 1) + Math.min(c("K"), 1) + Math.min(c("DEF"), 1) + Math.min(c("RB"), 2) + Math.min(c("WR"), 2) + Math.min(c("TE"), 1);
        let rb = Math.max(0, c("RB") - 2), wr = Math.max(0, c("WR") - 2), te = Math.max(0, c("TE") - 1);
        if (te > 0) { starters++; te--; } else if (wr > 0) { starters++; wr--; } // W/T
        if (rb > 0) { starters++; rb--; } else if (wr > 0) { starters++; wr--; } // W/R
        fc.pre(ps.length - starters <= rs.roster.bench);
        const ros: ValuedPlayer[] = ps.map((p, i) => ({ id: `p${i}`, positions: [p.pos], value: p.value }));
        const first = optimizeLineup(rs, ros);
        expect(hasErrors(first.violations)).toBe(false);
        const withLocks = ros.map((p, i) => ({ ...p, locked: ps[i]!.locked, value: ps[i]!.value * 2 }));
        const second = optimizeLineup(rs, withLocks, { previous: first.lineup });
        expect(hasErrors(second.violations)).toBe(false);
      }),
      { numRuns: 300 },
    );
  });

  describe("negative values (actual points; audit BUG-216, Kyle's pick: always fill)", () => {
    const hawks = requireRuleset(JSON.parse(readFileSync(new URL("../../../leagues/hawks/ruleset.v1.json", import.meta.url), "utf8")));
    /** Brute force, independent of the search: every player to a starter slot type (within its count) or the bench; the
     * best is the most slots filled, then the highest total. */
    const bruteForce = (r: typeof rs, ps: readonly ValuedPlayer[]) => {
      const types = r.roster.starters;
      const left = types.map((t) => t.count);
      let best = { filled: -1, total: -Infinity };
      const go = (i: number, filled: number, total: number) => {
        if (i === ps.length) {
          if (filled > best.filled || (filled === best.filled && total > best.total)) best = { filled, total };
          return;
        }
        go(i + 1, filled, total); // bench
        const p = ps[i]!;
        types.forEach((t, k) => {
          if (!left[k] || !p.positions.some((pos) => t.eligible.includes(pos))) return;
          left[k]!--;
          go(i + 1, filled + 1, total + p.value);
          left[k]!++;
        });
      };
      go(0, 0, 0);
      return best;
    };
    const check = (r: typeof rs, ps: readonly ValuedPlayer[]) => {
      const got = optimizeLineup(r, ps);
      const want = bruteForce(r, ps);
      expect({ filled: got.starters.length, total: got.total }).toEqual(want);
    };

    it("fills a slot with a negative player rather than leave it empty, and still finds the best total", () => {
      // The flex goes to the least negative of the leftovers; W/T to the TE (-1) over WR3 (-3), W/R to RB3 (-2).
      const ps = [P("qb", "QB", 12), P("rb1", "RB", 9), P("rb2", "RB", 4), P("rb3", "RB", -2), P("wr1", "WR", 7), P("wr2", "WR", 3), P("wr3", "WR", -3), P("te", "TE", -1), P("k", "K", -1), P("def", "DEF", -4)];
      const r = optimizeLineup(rs, ps);
      expect(r.starters).toHaveLength(10);
      const slotOf = Object.fromEntries(r.lineup.map((a) => [a.playerId, a.slot]));
      expect(slotOf.def).toBe("DEF");
      expect(slotOf.k).toBe("K");
      expect(r.total).toBe(12 + 9 + 4 + 7 + 3 - 1 - 1 - 4 + -2 + -3);
      check(rs, ps);
      // Fewer players than slots: every one that can start starts, negatives included.
      check(rs, [P("rb1", "RB", -5), P("rb2", "RB", -6), P("rb3", "RB", -7), P("wr", "WR", -1)]);
    });

    it("property: the most slots filled, then the highest total, as brute force finds on the HypeSeason ruleset", () => {
      const pos = fc.constantFrom("QB", "RB", "WR", "TE", "K", "DEF");
      fc.assert(
        fc.property(fc.array(fc.record({ pos, value: fc.integer({ min: -10, max: 30 }) }), { minLength: 1, maxLength: 12 }), (ps) => {
          check(rs, ps.map((p, i) => P(`p${i}`, p.pos, p.value)));
        }),
        { numRuns: 500 },
      );
    });

    it("property: the same on the Hawks ruleset (multi-position players, G / F / C / FLX)", () => {
      const positions = fc.subarray(["PG", "SG", "SF", "PF", "C"], { minLength: 1, maxLength: 2 });
      fc.assert(
        fc.property(fc.array(fc.record({ positions, value: fc.integer({ min: -10, max: 30 }) }), { minLength: 1, maxLength: 9 }), (ps) => {
          check(hawks, ps.map((p, i) => ({ id: `p${i}`, positions: p.positions, value: p.value })));
        }),
        { numRuns: 300 },
      );
    });
  });

  it("is optimal: no single swap improves a found lineup", () => {
    fc.assert(
      fc.property(fc.array(fc.record({ pos: fc.constantFrom("RB", "WR", "TE"), value: fc.integer({ min: 0, max: 30 }) }), { minLength: 6, maxLength: 12 }), (ps) => {
        const ros: ValuedPlayer[] = [P("qb", "QB", 10), P("k", "K", 5), P("d", "DEF", 5), ...ps.map((p, i) => P(`x${i}`, p.pos, p.value))];
        const r = optimizeLineup(rs, ros);
        const starters = new Set(r.starters.map((a) => a.playerId));
        const bench = ros.filter((p) => !starters.has(p.id));
        for (const b of bench) {
          for (const s of r.starters) {
            const sp = ros.find((p) => p.id === s.playerId)!;
            const spec = rs.roster.starters.find((x) => x.slot === s.slot)!;
            if (spec.eligible.includes(b.positions[0]!) && b.value > sp.value) {
              throw new Error(`swap ${b.id} for ${sp.id} at ${s.slot} would gain`);
            }
          }
        }
      }),
      { numRuns: 200 },
    );
  });
});

describe("a player in an IR slot who is no longer IR-eligible (audit B-51)", () => {
  // HypeSeason's rules with two IR spots: no live league reaches this today.
  const withIr = requireRuleset({ ...JSON.parse(readFileSync(new URL("../../../leagues/hypeseason/ruleset.v1.json", import.meta.url), "utf8")), roster: { ...rs.roster, ir: { ...rs.roster.ir, count: 2, eligibleStatuses: ["IR", "O"] } } });
  const starters = [P("qb1", "QB", 18), P("rb1", "RB", 14), P("rb2", "RB", 12), P("wr1", "WR", 13), P("wr2", "WR", 10), P("te1", "TE", 7), P("wr3", "WR", 9), P("rb3", "RB", 11), P("k1", "K", 8), P("def1", "DEF", 7)];
  const previousOf = (players: readonly ValuedPlayer[], ir: string) => {
    // A poor previous lineup: everyone benched but the IR player, so any kept lineup is plainly not the optimum.
    return players.map((p) => ({ playerId: p.id, slot: p.id === ir ? "IR" : "BN" }));
  };

  it("benches him when the bench has room and keeps the optimum", () => {
    const players = [...starters, P("back", "RB", 1, { status: "Q" })];
    const r = optimizeLineup(withIr, players, { previous: previousOf(players, "back") });
    expect(hasErrors(r.violations)).toBe(false);
    expect(r.total).toBeCloseTo(109);
    expect(r.lineup.find((a) => a.playerId === "back")!.slot).toBe("BN");
    expect(r.note).toBeUndefined();
  });

  it("starts him when he is the best choice", () => {
    const players = [...starters, P("back", "RB", 30)];
    const r = optimizeLineup(withIr, players, { previous: previousOf(players, "back") });
    expect(hasErrors(r.violations)).toBe(false);
    expect(r.lineup.find((a) => a.playerId === "back")!.slot).not.toBe("IR");
    expect(r.total).toBeCloseTo(109 - 11 + 30);
  });

  it("with a full bench leaves him on IR, keeps the optimum and asks for a roster move", () => {
    const bench = Array.from({ length: withIr.roster.bench }, (_, i) => P(`bn${i}`, "WR", 0.5));
    const players = [...starters, ...bench, P("back", "RB", 1)];
    const r = optimizeLineup(withIr, players, { previous: previousOf(players, "back") });
    expect(Number.isNaN(r.total)).toBe(false);
    expect(r.total).toBeCloseTo(109);
    expect(r.lineup.find((a) => a.playerId === "back")!.slot).toBe("IR");
    expect(hasErrors(r.violations)).toBe(false);
    expect(r.violations.find((v) => v.code === "ir-ineligible")).toMatchObject({ severity: "warning", playerId: "back" });
    expect(r.note).toContain("Roster move needed: back");
    // The league's validator still calls the slot itself illegal.
    expect(hasErrors(validateLineup(withIr, players, r.lineup))).toBe(true);
  });

  it("a player still IR-eligible stays on IR untouched", () => {
    const players = [...starters, P("hurt", "RB", 30, { status: "IR" })];
    const r = optimizeLineup(withIr, players, { previous: previousOf(players, "hurt") });
    expect(r.lineup.find((a) => a.playerId === "hurt")!.slot).toBe("IR");
    expect(r.violations).toEqual([]);
    expect(r.total).toBeCloseTo(109);
  });
});
