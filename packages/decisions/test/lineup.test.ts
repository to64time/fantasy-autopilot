import { readFileSync } from "node:fs";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { hasErrors, requireRuleset } from "@fa/rules";
import { optimizeLineup, type ValuedPlayer } from "../src/index";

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
