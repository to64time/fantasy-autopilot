/**
 * The Hawks' daily lineup: the exact optimizer against brute force, locks and IR respected, and the availability
 * baseline's arithmetic.
 */
import { readFileSync } from "node:fs";
import fc from "fast-check";
import { requireRuleset } from "@fa/rules";
import { describe, expect, it } from "vitest";
import { type DailyPlayer, dailyExpectation, optimizeDailyLineup, planDailyLineup } from "../src/nba";

const ruleset = requireRuleset(JSON.parse(readFileSync(new URL("../../../leagues/hawks/ruleset.v1.json", import.meta.url), "utf8")));
const POS = [["G"], ["F"], ["C"], ["G", "F"], ["F", "C"], ["PG", "SG"], ["SF", "PF"]];

function player(id: string, positions: string[], expected: number, extra: Partial<DailyPlayer> = {}): DailyPlayer {
  return { id, name: id, positions, currentSlot: "BN", expected, note: "", ...extra };
}

/** Brute force over every injective slot assignment. */
function bruteForce(players: DailyPlayer[]): number {
  const slots: string[] = [];
  for (const s of ruleset.roster.starters) for (let i = 0; i < s.count; i++) slots.push(s.slot);
  const elig = new Map(ruleset.roster.starters.map((s) => [s.slot, s.eligible]));
  const pool = players.filter((p) => p.currentSlot !== "IR");
  let best = -Infinity;
  const used = new Set<string>();
  const go = (k: number, v: number) => {
    if (k === slots.length) {
      best = Math.max(best, v);
      return;
    }
    const lockedHere = pool.filter((p) => p.locked && p.currentSlot === slots[k] && !used.has(p.id));
    const candidates = lockedHere.length ? [lockedHere[0]!] : pool.filter((p) => !used.has(p.id) && !p.locked && p.positions.some((x) => elig.get(slots[k]!)!.includes(x)));
    for (const c of candidates) {
      used.add(c.id);
      go(k + 1, v + c.expected);
      used.delete(c.id);
    }
    if (!lockedHere.length) go(k + 1, v);
  };
  go(0, 0);
  return best;
}

describe("optimizeDailyLineup", () => {
  it("starts the six best eligible players and benches the ones without a game", () => {
    const players = [
      player("poole", ["G"], 30, { currentSlot: "FLX" }),
      player("topic", ["G"], 25, { currentSlot: "G" }),
      player("peterson", ["G"], 0, { currentSlot: "G", note: "no game today" }),
      player("kuzma", ["F"], 28, { currentSlot: "F" }),
      player("bogi", ["G", "F"], 22, { currentSlot: "F" }),
      player("jackson", ["C"], 18, { currentSlot: "C" }),
      player("thomas", ["G", "F"], 26),
      player("achiuwa", ["F", "C"], 20),
      player("trent", ["G", "F"], 15),
      player("williams", ["F"], 0, { note: "no game today" }),
    ];
    const plan = planDailyLineup(ruleset, players);
    expect(plan.expected).toBe(30 + 25 + 26 + 28 + 22 + 20);
    const slots = new Map(plan.lineup.map((a) => [a.playerId, a.slot]));
    expect(slots.get("peterson")).toBe("BN");
    expect(slots.get("williams")).toBe("BN");
    expect(slots.get("achiuwa")).toBe("C");
    expect(slots.get("jackson")).toBe("BN");
    expect(plan.starters.map((s) => s.player.id).sort()).toEqual(["achiuwa", "bogi", "kuzma", "poole", "thomas", "topic"]);
    // Slot placement among equivalent optima is the optimizer's; the moves must at least bench the two without games.
    expect(plan.moves.some((m) => m.name === "peterson" && m.to === "BN")).toBe(true);
    expect(plan.moves.some((m) => m.name === "jackson" && m.to === "BN")).toBe(true);
    expect(plan.moves.length).toBeGreaterThanOrEqual(4);
    expect(plan.violations.filter((v) => v.severity === "error")).toEqual([]);
    expect(plan.currentExpected).toBe(30 + 25 + 0 + 28 + 22 + 18);
    expect(plan.emptyValueSlots).toEqual([]);
  });

  it("keeps a locked starter in place and never moves a locked bench player or IR", () => {
    const players = [
      player("a", ["G"], 1, { currentSlot: "G", locked: true }),
      player("b", ["G"], 40),
      player("c", ["G"], 35),
      player("d", ["F"], 10, { currentSlot: "F" }),
      player("e", ["F"], 50, { locked: true }),
      player("f", ["C"], 5, { currentSlot: "IR", status: "IL" }),
      player("g", ["C"], 4),
    ];
    const plan = planDailyLineup(ruleset, players);
    const slots = new Map(plan.lineup.map((x) => [x.playerId, x.slot]));
    expect(slots.get("a")).toBe("G");
    expect(slots.get("e")).toBe("BN");
    expect(slots.get("f")).toBe("IR");
    expect(slots.get("b")).toBe("G");
    expect(slots.get("c")).toBe("FLX");
    expect(plan.violations.filter((v) => v.severity === "error")).toEqual([]);
    expect(plan.emptyValueSlots).toEqual(["F"]);
  });

  it("matches brute force on random rosters", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            pos: fc.constantFrom(...POS),
            expected: fc.integer({ min: 0, max: 40 }),
            slot: fc.constantFrom("BN", "BN", "BN", "G", "F", "C", "FLX", "IR"),
            locked: fc.boolean(),
          }),
          { minLength: 1, maxLength: 11 },
        ),
        (rows) => {
          // A legal current lineup: at most the slot's count per slot; IR only with a status.
          const count = new Map<string, number>();
          const players: DailyPlayer[] = rows.map((r, i) => {
            const cap = r.slot === "BN" ? 99 : r.slot === "IR" ? 99 : ruleset.roster.starters.find((s) => s.slot === r.slot)!.count;
            const n = count.get(r.slot) ?? 0;
            const eligible = r.slot === "BN" || r.slot === "IR" || ruleset.roster.starters.find((s) => s.slot === r.slot)!.eligible.some((x) => r.pos.includes(x));
            const slot = n < cap && eligible ? r.slot : "BN";
            count.set(slot, n + 1);
            return player(`p${i}`, r.pos, r.expected, { currentSlot: slot, locked: r.locked && slot !== "IR", status: slot === "IR" ? "IL" : undefined });
          });
          const { expected } = optimizeDailyLineup(ruleset, players);
          expect(expected).toBe(bruteForce(players));
          const plan = planDailyLineup(ruleset, players);
          expect(plan.violations.filter((v) => v.severity === "error")).toEqual([]);
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("dailyExpectation (availability baseline v0)", () => {
  const game = (min: number, pts: number, dnp = false) => ({
    gameId: "g", season: 2026, seasonType: 2, gameDate: "2026-01-01", athleteId: "x", name: "x", home: true, position: "G", starter: true, dnp,
    reason: dnp ? "COACH'S DECISION" : undefined,
    stats: { min, pts, reb: 0, ast: 0, stl: 0, blk: 0, tov: 0, fgm: 0, fga: 0, fg3m: 0, fg3a: 0, ftm: 0, fta: 0, pf: 0, plus_minus: 0 },
  });
  /** A ruleset whose scoring is all 0 placeholders, as the Hawks' was before Fantrax's values were read on Oct 21. */
  const placeholder = { ...ruleset, scoring: { ...ruleset.scoring, rules: ruleset.scoring.kind === "points" ? ruleset.scoring.rules.map((r) => ({ ...r, points: 0 })) : [] } } as typeof ruleset;
  it("is 0 without a game, falls back to minutes while the scoring is a placeholder, and halves a GTD", () => {
    const history = [game(30, 20), game(34, 25), game(0, 0, true)];
    expect(dailyExpectation({ ruleset: placeholder, position: "G", history })).toMatchObject({ expected: 0, note: "no game today", games: 2 });
    const healthy = dailyExpectation({ ruleset: placeholder, position: "G", history, tipoff: new Date() });
    expect(healthy).toMatchObject({ expected: 32, perGame: 32, availability: 1, minutesFallback: true });
    const gtd = dailyExpectation({ ruleset: placeholder, position: "G", history, tipoff: new Date(), injury: { asOf: "2026-10-20", athleteId: "x", name: "x", position: "G", status: "Day-To-Day", fantasyStatus: "GTD", injury: "Left Hamstring" } });
    expect(gtd).toMatchObject({ expected: 16, availability: 0.5 });
    expect(gtd.note).toMatch(/GTD \(Left Hamstring\)/);
    expect(dailyExpectation({ ruleset: placeholder, position: "G", history, tipoff: new Date(), onIl: true }).expected).toBe(0);
    const rookie = dailyExpectation({ ruleset: placeholder, position: "G", history: [], tipoff: new Date(), depthRank: 2 });
    expect(rookie).toMatchObject({ expected: 16, games: 0 });
    expect(rookie.note).toMatch(/depth rank 2 prior/);
    expect(dailyExpectation({ ruleset: placeholder, position: "G", history: [], tipoff: new Date() }).expected).toBe(0);
  });
  it("scores games under the real ruleset", () => {
    const e = dailyExpectation({ ruleset, position: "G", history: [game(30, 20), game(34, 26)], tipoff: new Date() });
    expect(e).toMatchObject({ expected: 23, minutesFallback: false });
    expect(e.note).toMatch(/pts\/g/);
  });
});
