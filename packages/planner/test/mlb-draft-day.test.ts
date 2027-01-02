/**
 * Gwinnett's rookie draft day board (`mlb/draft-day.ts`; docs/BASEBALL-DRAFT-DAY.md): the rules and class files, the
 * draft room read by words (closed, open with its picks, pools and the pick on the clock, done), Gwinnett's picks and
 * pool, the knapsack over its picks still to come (who is still there, what the pool pays, the CBA's reversed pick), the
 * candidates weighed over seeded simulations (never a long shot, never one the pool cannot pay), the board before the
 * order is known (a plan for each slot it can be), the pushes (each event once), σ learned from the room's own picks,
 * and the trades the CBA allows (another team's competitive-balance pick, both sides gaining) through the trade agent.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { seededRandom } from "@fa/core";
import { describe, expect, it } from "vitest";
import type { BaseballPageState, BaseballRosterPage } from "../src/mlb/desk";
import {
  type ClassFile,
  type ClassPlayer,
  type DraftBoard,
  type DraftConfig,
  type DraftRoom,
  LONG_SHOT,
  bestFuture,
  buildDraftBoard,
  draftSheetOffers,
  draftSummary,
  observedSigma,
  parseClassFile,
  parseDraftConfig,
  pickNumber,
  planFor,
  poolFromSlots,
  readDraftRoom,
  slotPicks,
  weighCandidates,
  withDraftPitches,
} from "../src/mlb/draft-day";
import type { MlbValuesFile } from "../src/mlb/strength";
import { type PickInput, type RosterView, nameKey, parseTradeAgentConfig, parseTradeSheet, pickPitches } from "../src/mlb/trade-agent";

const root = resolve(import.meta.dirname, "../../..");
const repoJson = (p: string) => JSON.parse(readFileSync(resolve(root, p), "utf8")) as unknown;
const ME = "Gwinnett Stripers";
const desk = { myTeam: { id: "gw-id", name: ME }, teams: [{ id: "gw-id", name: ME }, { id: "dur-id", name: "Durham Bulls" }, { id: "mem-id", name: "Memphis Redbirds" }] };
const realConfig = () => parseDraftConfig(repoJson("leagues/baseball/draft.json"), desk);
const realFile = () => parseClassFile(repoJson("fixtures/models/mlb-fypd-2026.json"));
const NOW = new Date("2026-12-17T20:00:00Z"); // noon Pacific
const state = (o: Partial<BaseballPageState>): BaseballPageState => ({ title: "Draft Room", text: "", tables: [], ...o });

describe("the files", () => {
  it("parses the rules file with the slots Gwinnett can have and the questions", () => {
    const c = realConfig();
    expect(c.draftYear).toBe(2026);
    expect([c.rounds, c.teams]).toEqual([6, 30]);
    // The commissioner's draft sheet (Dec 29 2026): Gwinnett 24th, its first pick about 22 after the tax slides.
    expect(c.order.slotRange).toEqual([22, 24]);
    expect(c.order.slot).toBe(24);
    expect(c.pool.amount).toBeNull();
    expect(c.myTeam.name).toBe(ME);
    expect(c.franchises.map((t) => t.id)).toEqual(["gw-id", "dur-id", "mem-id"]);
    expect(c.questions!.length).toBeGreaterThanOrEqual(3);
    expect(() => parseDraftConfig(repoJson("leagues/baseball/draft.json"), {})).toThrow(/myTeam/);
    const raw = repoJson("leagues/baseball/draft.json") as { order: Record<string, unknown> };
    expect(() => parseDraftConfig({ ...raw, order: { ...raw.order, slotRange: [28, 19] } }, desk)).toThrow(/slotRange/);
  });

  it("parses the class file: every signed 2026 pick with his bonus and value, the slot table", () => {
    const f = realFile();
    expect(f.draftYear).toBe(2026);
    expect(f.reading).toBe("pick");
    expect(f.players.length).toBeGreaterThan(500);
    expect(f.players.every((p) => p.bonus > 0 && p.valueM >= 0)).toBe(true);
    expect(f.slots["25"]).toBe(3_696_000);
    // The reading in use is the pick's: valueM is valuePickM.
    expect(f.players.every((p) => p.valueM === p.valuePickM)).toBe(true);
    expect(() => parseClassFile({ ...f, players: [] })).toThrow(/players/);
  });
});

describe("the draft room", () => {
  const o = { teams: 30, rounds: 6, myTeam: ME };

  it("reads pick numbers the ways a draft room writes them", () => {
    expect(pickNumber("1.05", 30)).toEqual({ round: "1", roundPick: 5, overall: 5 });
    expect(pickNumber("2.03", 30)).toEqual({ round: "2", roundPick: 3, overall: 33 });
    expect(pickNumber("R2 P3", 30)).toMatchObject({ overall: 33 });
    expect(pickNumber("Rd 2, Pick 3", 30)).toMatchObject({ overall: 33 });
    expect(pickNumber("#12", 30)).toEqual({ overall: 12 });
    expect(pickNumber("12", 30)).toEqual({ overall: 12 });
    expect(pickNumber("Gwinnett", 30)).toEqual({});
  });

  it("reads the closed room FODS shows today", () => {
    const r = readDraftRoom(state({ title: "Draft Room", text: "🔒 Draft Room is Closed The commissioner team has not opened the draft room yet. Please check back later or contact league management for the draft schedule." }), o);
    expect(r.status).toBe("closed");
    expect(r.picks).toEqual([]);
    expect(r.words).toMatch(/not opened the draft room/);
  });

  it("reads an open room: the picks made and to come, Gwinnett's pool, the pick on the clock", () => {
    const r = readDraftRoom(
      state({
        text: "Round 1 On the clock: Pick 1.03 Memphis Redbirds",
        lines: ["Round 1", "On the clock: Pick 1.03 Memphis Redbirds"],
        tables: [
          {
            headers: ["Pick", "Team", "Player", "Bonus"],
            rows: [
              { cells: { Pick: "1.01", Team: "Durham Bulls", Player: "Roch Cholowsky", Bonus: "$10,350,000" }, playerId: "f-1" },
              { cells: { Pick: "1.02", Team: ME, Player: "Grady Emerson", Bonus: "$9.5M" } },
              { cells: { Pick: "1.03", Team: "Memphis Redbirds", Player: "—", Bonus: "" } },
              { cells: { Pick: "CB-A 1", Team: "Durham Bulls", Player: "", Bonus: "" } },
            ],
          },
          { headers: ["Team", "Bonus Pool", "Remaining"], rows: [{ cells: { Team: "Durham Bulls", "Bonus Pool": "$9,000,000", Remaining: "$0" } }, { cells: { Team: ME, "Bonus Pool": "$12,000,000", Remaining: "$2,500,000" } }] },
        ],
      }),
      o,
    );
    expect(r.status).toBe("open");
    expect(r.layoutKnown).toBe(true);
    expect(r.picks.filter((p) => p.player).map((p) => [p.overall, p.player, p.bonus])).toEqual([
      [1, "Roch Cholowsky", 10_350_000],
      [2, "Grady Emerson", 9_500_000],
    ]);
    expect(r.picks[0]!.playerId).toBe("f-1");
    expect(r.picks.find((p) => p.overall === 3)!.player).toBeUndefined();
    expect(r.onTheClock).toEqual({ overall: 3, team: "Memphis Redbirds" });
    expect(r.pool).toEqual({ total: 12_000_000, left: 2_500_000 });
  });

  it("marks a competitive-balance pick and knows a room it cannot read", () => {
    const r = readDraftRoom(state({ tables: [{ headers: ["Round", "Pick in round", "Team", "Player"], rows: [{ cells: { Round: "CB-A", "Pick in round": "2", Team: "Durham Bulls", Player: "" } }, { cells: { Round: "2", "Pick in round": "1", Team: ME, Player: "" } }] }] }), o);
    expect(r.picks.map((p) => [p.round, p.cb ?? false])).toEqual([
      ["2", false],
      ["CB-A", true],
    ]);
    expect(r.picks[0]!.overall).toBe(31);
    const blank = readDraftRoom(state({ text: "Welcome to the draft. Picks will appear here." }), o);
    expect(blank).toMatchObject({ status: "open", layoutKnown: false, picks: [] });
  });

  it("reads where a traded pick came from: its own column, or \"(from X)\" / \"via X\" by the holder (audit BUG-055)", () => {
    const rows = [
      { cells: { Round: "CB-A", "Pick in round": "1", Team: "Durham Bulls (from Toledo Mud Hens)", Player: "" } },
      { cells: { Round: "CB-A", "Pick in round": "2", Team: "Iowa Cubs via Reno Aces", Player: "" } },
      { cells: { Round: "CB-B", "Pick in round": "1", Team: "Memphis Redbirds", Player: "" } },
    ];
    const r = readDraftRoom(state({ tables: [{ headers: ["Round", "Pick in round", "Team", "Player"], rows }] }), o);
    expect(r.picks.map((p) => [p.team, p.from])).toEqual([
      ["Durham Bulls", "Toledo Mud Hens"],
      ["Iowa Cubs", "Reno Aces"],
      ["Memphis Redbirds", undefined],
    ]);
    const col = readDraftRoom(state({ tables: [{ headers: ["Round", "Pick in round", "Team", "Original Team", "Player"], rows: [{ cells: { Round: "CB-A", "Pick in round": "1", Team: "Durham Bulls", "Original Team": "Toledo Mud Hens", Player: "" } }] }] }), o);
    expect(col.picks[0]).toMatchObject({ team: "Durham Bulls", from: "Toledo Mud Hens", cb: true });
  });

  it("is done when it says so or lists every pick made, not when it lists only the picks so far", () => {
    expect(readDraftRoom(state({ text: "The draft is complete." }), o).status).toBe("done");
    const rows = (n: number, made: boolean) => Array.from({ length: n }, (_, i) => ({ cells: { "#": String(i + 1), Player: made ? `P${i + 1}` : "" } }));
    expect(readDraftRoom(state({ tables: [{ headers: ["#", "Player"], rows: rows(180, true) }] }), o).status).toBe("done");
    expect(readDraftRoom(state({ tables: [{ headers: ["#", "Player"], rows: rows(40, true) }] }), o).status).toBe("open");
  });
});

describe("the arithmetic", () => {
  it("gives Gwinnett the same slot every round (or a snake when told) and its pool from the slot table", () => {
    expect(slotPicks(24, 6, 30)).toEqual([24, 54, 84, 114, 144, 174]);
    expect(slotPicks(24, 3, 30, false)).toEqual([24, 37, 84]);
    expect(poolFromSlots([1, 2, 999], { "1": 100, "2": 50 })).toBe(150);
    const f = realFile();
    expect(poolFromSlots(slotPicks(25, 6, 30), f.slots)).toBe(3_696_000 + 1_763_000 + 958_500 + 677_500 + 506_100 + 383_400);
  });

  // Players in queue order 0..n−1; values and costs in units of 1.
  const value = [10, 5, 1, 0.5];
  const cost = [1, 1, 1, 1];
  const queue = [0, 1, 2, 3];

  it("takes the best player still there inside the pool", () => {
    expect(bestFuture(queue, value, cost, [0], 1, 1)).toMatchObject({ value: 10, made: 1, first: 0 });
    // One other pick first: the best is gone.
    expect(bestFuture(queue, value, cost, [1], 1, 1)).toMatchObject({ value: 5, first: 1 });
    // The pool cannot pay the best: the next.
    expect(bestFuture(queue, value, [3, 1, 1, 1], [0], 2, 1)).toMatchObject({ value: 5, first: 1 });
    // Two picks with one other between: the best now, then the third.
    expect(bestFuture(queue, value, cost, [0, 1], 2, 1)).toMatchObject({ value: 11, made: 2, first: 0 });
    // A pool under zero makes no pick (the CBA reverses it); a pool for one pick makes one.
    expect(bestFuture(queue, value, cost, [0, 1], -1, 1)).toEqual({ value: 0, made: 0 });
    expect(bestFuture(queue, value, cost, [0, 1], 1, 1)).toMatchObject({ value: 10, made: 1 });
    // A bonus rounds up to the unit.
    expect(bestFuture(queue, value, [1.5, 1, 1, 1], [0], 1, 1)).toMatchObject({ value: 5 });
  });

  it("agrees with every way to make the picks by hand (random small drafts)", () => {
    const rnd = seededRandom(7);
    for (let t = 0; t < 60; t++) {
      const n = 7;
      const v = Array.from({ length: n }, () => Math.round(rnd() * 20));
      const c = Array.from({ length: n }, () => 1 + Math.floor(rnd() * 3));
      const q = Array.from({ length: n }, (_, i) => i).sort(() => rnd() - 0.5);
      const ob = [Math.floor(rnd() * 2), 2 + Math.floor(rnd() * 2)];
      const pool = 2 + Math.floor(rnd() * 4);
      // By hand: Gwinnett's j-th pick may take queue place p when p − j ≥ ob[j]; places in order.
      let best = 0;
      for (let a = 0; a < n; a++) {
        if (a < ob[0]! || c[q[a]!]! > pool) continue;
        best = Math.max(best, v[q[a]!]!);
        for (let b = a + 1; b < n; b++) if (b - 1 >= ob[1]! && c[q[a]!]! + c[q[b]!]! <= pool) best = Math.max(best, v[q[a]!]! + v[q[b]!]!);
      }
      expect(bestFuture(q, v, c, ob, pool, 1).value).toBe(best);
    }
  });
});

/** A small class: real picks 1..n, values falling, bonuses by slot. */
function smallClass(n = 40, slots: Record<string, number> = {}): ClassFile {
  const players: ClassPlayer[] = Array.from({ length: n }, (_, i) => ({
    mlbamId: 1000 + i,
    name: `Player ${i + 1}`,
    pos: i % 2 ? "RHP" : "SS",
    kind: i % 3 ? "college" : "HS",
    pick: i + 1,
    round: String(Math.floor(i / 10) + 1),
    bonus: Math.max(100_000, 3_000_000 - i * 70_000),
    bonusPick: i + 1,
    valueM: Math.max(0.5, 40 - i),
    valuePickM: Math.max(0.5, 40 - i),
    valueBonusM: Math.max(0.5, 40 - i),
  }));
  return { version: 1, draftYear: 2026, builtAt: "2026-12-17T00:00:00Z", reading: "pick", model: "test", inputs: {}, curve: {}, slots, players };
}

describe("the plans and the weighing", () => {
  it("plans each slot's picks inside its pool, in draft order", () => {
    const f = realFile();
    const picks = slotPicks(24, 6, 30);
    const pool = poolFromSlots(picks, f.slots);
    const plan = planFor(f.players, picks, pool, 25_000);
    expect(plan.picks.length).toBe(6);
    expect(plan.spent).toBeLessThanOrEqual(pool);
    // Each pick is a player the real draft took at or after it (the σ = 0 reading: the league takes them in that order).
    plan.picks.forEach((p, j) => expect(p.player.pick).toBeGreaterThanOrEqual(p.overall - j));
    expect(plan.valueM).toBeCloseTo(plan.picks.reduce((s, p) => s + p.player.valueM, 0), 6);
  });

  const w = (o: Partial<Parameters<typeof weighCandidates>[0]> = {}) =>
    weighCandidates({ players: smallClass().players, myPicks: [12, 25], current: 1, poolLeft: 5_000_000, sigma: 0.3, sims: 60, candidates: 6, unit: 25_000, seed: 11, ...o });

  it("on the clock: everyone is there, the pool pays the pick and the next, and the same seed gives the same answer", () => {
    const now = w({ current: 12, players: smallClass().players.slice(11) });
    expect(now.ranked.length).toBeGreaterThan(0);
    expect(now.ranked.every((p) => p.there === 1)).toBe(true);
    const cheapestNext = Math.min(...smallClass().players.slice(11).map((p) => p.bonus));
    expect(now.ranked.every((p) => p.bonus <= 5_000_000 - cheapestNext)).toBe(true);
    expect(w({ current: 12, players: smallClass().players.slice(11) })).toEqual(now);
    // Ranked by the plan's total, each total at least the player's own value.
    for (let i = 1; i < now.ranked.length; i++) expect(now.ranked[i - 1]!.totalM!).toBeGreaterThanOrEqual(now.ranked[i]!.totalM!);
    expect(now.ranked.every((p) => p.totalM! >= p.valueM - 1e-9)).toBe(true);
  });

  it("before the clock: never a long shot, and the chances fall with the real draft's order", () => {
    const r = w();
    expect(r.ranked.length).toBeGreaterThan(0);
    expect(r.ranked.every((p) => p.there! >= LONG_SHOT)).toBe(true);
    expect(r.there.get(1000)).toBe(0); // the first pick is gone by the 12th
    expect(r.there.get(1039)).toBe(1); // the last is there
    expect(r.ranked.map((p) => p.pick).every((p) => p >= 6)).toBe(true);
  });
});

/** A room listing every pick of rounds 1-2 and Gwinnett at 24 and 54, the first `made` picks taken in the real draft's order. */
function roomWith(file: ClassFile, made: number, o: { mine?: number[]; extra?: DraftRoom["picks"]; pool?: DraftRoom["pool"] } = {}): DraftRoom {
  const byPick = [...file.players].sort((a, b) => a.pick - b.pick);
  const mine = new Set(o.mine ?? [24, 54]);
  const picks: DraftRoom["picks"] = Array.from({ length: 60 }, (_, i) => ({
    overall: i + 1,
    round: String(Math.floor(i / 30) + 1),
    team: mine.has(i + 1) ? ME : `Team ${(i % 30) + 1}`,
    ...(i < made ? { player: byPick[i]!.name } : {}),
  }));
  return { status: "open", title: "Draft Room", picks: [...picks, ...(o.extra ?? [])].sort((a, b) => (a.overall ?? 0) - (b.overall ?? 0)), layoutKnown: true, onTheClock: { overall: made + 1 }, ...(o.pool ? { pool: o.pool } : {}) };
}

describe("the board", () => {
  const c = realConfig();
  const f = realFile();

  it("before the room opens: a plan for every slot Gwinnett can have, no pick named, no push", () => {
    const b = buildDraftBoard({ now: NOW, config: c, file: f, room: { state: readDraftRoom(state({ text: "Draft Room is Closed" }), { teams: 30, rounds: 6, myTeam: ME }), readAt: NOW.toISOString(), source: "desk" } });
    expect(b.status).toBe("closed");
    expect(b.source).toBe("desk");
    expect(b.order).toMatchObject({ known: false, assumed: false, slot: 24, myPicks: [24, 54, 84, 114, 144, 174] });
    expect(b.plans.map((p) => p.slot)).toEqual([22, 23, 24]);
    for (const p of b.plans) {
      expect(p.picks.length).toBe(6);
      expect(p.spentM).toBeLessThanOrEqual(p.poolM + 0.01);
    }
    expect(b.recommend).toBeUndefined();
    expect(b.push).toBeUndefined();
    expect(b.pool.source).toBe("slots");
    expect(b.trades.ideas).toEqual([]);
    expect(b.trades.note).toMatch(/Regular draft picks CANNOT be traded/);
    expect(draftSummary(b)).toMatch(/closed/);
  });

  it("when the room opens with Gwinnett near the clock: the pick, the backups, one push, and no second push for the same", () => {
    const closed = buildDraftBoard({ now: NOW, config: c, file: f });
    const room = roomWith(f, 21);
    const b = buildDraftBoard({ now: NOW, config: c, file: f, room: { state: room, readAt: NOW.toISOString(), source: "room" }, previous: closed });
    expect(b.status).toBe("open");
    expect(b.order).toMatchObject({ known: true, myPicks: [24, 54] });
    expect(b.current).toBe(22);
    expect(b.next).toEqual({ overall: 24, picksAway: 2, round: 1 });
    expect(b.made.length).toBe(21);
    expect(b.made.every((m) => !m.unmatched)).toBe(true);
    expect(b.recommend!.overall).toBe(24);
    expect(b.recommend!.player.there!).toBeGreaterThanOrEqual(LONG_SHOT);
    const gone = new Set(b.made.map((m) => m.mlbamId));
    expect(gone.has(b.recommend!.player.mlbamId)).toBe(false);
    expect(b.available.every((p) => !gone.has(p.mlbamId))).toBe(true);
    expect(b.push!.keys).toEqual(expect.arrayContaining(["open", "next-24-3"]));
    expect(b.push!.body).toMatch(/Take /);
    expect(b.push!.body).toMatch(/Pool: /);
    // The same room read again: nothing new to tell.
    const again = buildDraftBoard({ now: NOW, config: c, file: f, room: { state: room, readAt: NOW.toISOString(), source: "room" }, previous: b });
    expect(again.push).toBeUndefined();
    // On the clock: told once more.
    const clock = buildDraftBoard({ now: NOW, config: c, file: f, room: { state: roomWith(f, 23), readAt: NOW.toISOString(), source: "room" }, previous: again });
    expect(clock.push!.title).toBe("Gwinnett is on the clock (No. 24)");
    expect(clock.recommend!.player.there).toBe(1);
    expect(draftSummary(clock)).toMatch(/Gwinnett's next is No. 24 \(now\)/);
  });

  it("tells Gwinnett's pick once, and a pick that puts the pool under zero", () => {
    const room = roomWith(f, 30);
    room.picks.find((p) => p.overall === 24)!.bonus = 3_000_000;
    const b = buildDraftBoard({ now: NOW, config: c, file: f, room: { state: room, readAt: NOW.toISOString(), source: "room" }, previous: { ...buildDraftBoard({ now: NOW, config: c, file: f }), status: "open", told: ["open"] } as DraftBoard });
    const mine = b.made.find((m) => m.mine)!;
    expect(mine.overall).toBe(24);
    expect(b.push!.title).toBe(`Gwinnett took ${mine.player}`);
    expect(b.push!.keys).toContain("made-24");
    expect(b.pool.spent).toBe(3_000_000);
    const broke = { ...room, pool: { total: 8_000_000, left: -250_000 } };
    const b2 = buildDraftBoard({ now: NOW, config: c, file: f, room: { state: broke, readAt: NOW.toISOString(), source: "room" } });
    expect(b2.push!.title).toBe("Gwinnett's pick puts the pool under $0");
    expect(b2.notes.join(" ")).toMatch(/reverses the pick/);
  });

  it("says when the room is open but unreadable, and when the draft is over", () => {
    const open = buildDraftBoard({ now: NOW, config: c, file: f, room: { state: { status: "open", title: "Draft Room", picks: [], layoutKnown: false }, readAt: NOW.toISOString(), source: "room" } });
    expect(open.recommend).toBeUndefined();
    expect(open.push!.keys).toEqual(["open", "layout"]);
    expect(open.notes.join(" ")).toMatch(/could not find its pick table/);
    const done = buildDraftBoard({ now: NOW, config: c, file: f, room: { state: { ...roomWith(f, 60), status: "done" }, readAt: NOW.toISOString(), source: "room" }, previous: open });
    expect(done.push!.keys).toContain("done");
    expect(done.push!.body).toMatch(/Gwinnett's picks: /);
  });

  it("names a pick the class file does not know instead of guessing", () => {
    const room = roomWith(f, 5);
    room.picks[2]!.player = "Somebody Unknown";
    const b = buildDraftBoard({ now: NOW, config: c, file: f, room: { state: room, readAt: NOW.toISOString(), source: "room" } });
    expect(b.made.find((m) => m.player === "Somebody Unknown")!.unmatched).toBe(true);
    expect(b.notes.join(" ")).toMatch(/does not know by name \(Somebody Unknown\)/);
  });
});

describe("σ from the room's own picks", () => {
  it("needs five picks, then recovers the noise it was drawn with", () => {
    const left = Array.from({ length: 200 }, (_, i) => i + 1);
    expect(observedSigma([{ chosen: 1, left }], 1)).toBeUndefined();
    for (const truth of [0.15, 0.65]) {
      const rnd = seededRandom(3);
      const steps: Array<{ chosen: number; left: number[] }> = [];
      let pool = [...left];
      for (let k = 0; k < 60; k++) {
        let best = 0;
        let score = Infinity;
        pool.forEach((p, i) => {
          const u = Math.max(rnd(), 1e-12);
          const s = Math.log(p) + truth * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd());
          if (s < score) {
            score = s;
            best = i;
          }
        });
        steps.push({ chosen: pool[best]!, left: [...pool] });
        pool = pool.filter((_, i) => i !== best);
      }
      const got = observedSigma(steps, 5)!;
      expect(Math.abs(got - truth)).toBeLessThanOrEqual(0.2);
    }
  });
});

describe("trades: another team's competitive-balance pick, both sides gaining", () => {
  // Four teams, two rounds; Gwinnett picks 2nd; Durham holds a competitive-balance pick at No. 3 worth $3M of pool.
  const players: ClassPlayer[] = [
    ["A", 40, 3_000_000],
    ["B", 30, 3_000_000],
    ["C", 8, 500_000],
    ["D", 6, 500_000],
    ["E", 4, 500_000],
    ...Array.from({ length: 20 }, (_, i) => [`F${i}`, 1, 100_000] as [string, number, number]),
  ].map(([name, v, bonus], i) => ({ mlbamId: 2000 + i, name: name as string, pos: "SS", kind: "college", pick: i + 1, round: "1", bonus: bonus as number, bonusPick: i + 1, valueM: v as number, valuePickM: v as number, valueBonusM: v as number }));
  const file: ClassFile = { version: 1, draftYear: 2026, builtAt: "2026-12-17T00:00:00Z", reading: "pick", model: "test", inputs: {}, curve: {}, slots: { "3": 3_000_000 }, players };
  const config: DraftConfig = { ...realConfig(), rounds: 2, teams: 4, order: { straight: true, slot: null, slotRange: [2, 2] }, pool: { amount: 1_000_000 }, availability: { sigma: 0.05, priorPicks: 20 }, sims: 60 };
  const room: DraftRoom = {
    status: "open",
    title: "Draft Room",
    layoutKnown: true,
    onTheClock: { overall: 1 },
    picks: [
      { overall: 1, round: "1", team: "Memphis Redbirds" },
      { overall: 2, round: "1", team: ME },
      { overall: 3, round: "CB-A", team: "Durham Bulls", cb: true },
      { overall: 4, round: "1", team: "Team 4" },
      { overall: 5, round: "2", team: "Memphis Redbirds" },
      { overall: 6, round: "2", team: ME },
    ],
  };
  const gwinnett: BaseballRosterPage = {
    team: ME,
    counts: {},
    financials: {},
    years: [],
    deadCap: [],
    sections: [],
    players: [
      { id: "pros-1-aaaa", name: "Small Prospect", milb: true, positions: ["SS"], status: "", statusText: "", section: "Minors", contract: {} },
      { id: "pros-2-bbbb", name: "Middle Prospect", milb: true, positions: ["OF"], status: "", statusText: "", section: "Minors", contract: {} },
      { id: "pros-3-cccc", name: "Top Prospect", milb: true, positions: ["C"], status: "", statusText: "", section: "Minors", contract: {} },
      { id: "mlb-1-dddd", name: "Big Leaguer", milb: false, positions: ["SP"], status: "", statusText: "", section: "Active", contract: {} },
    ],
  };
  const values = {
    season: 2027,
    modelDate: "2026-12-16",
    model: "test",
    sources: {},
    replacement: {},
    players: {
      "pros-1-aaaa": { name: "Small Prospect", elig: ["SS"], prospect: { valueM: 5 } },
      "pros-2-bbbb": { name: "Middle Prospect", elig: ["OF"], prospect: { valueM: 9 } },
      "pros-3-cccc": { name: "Top Prospect", elig: ["C"], prospect: { valueM: 40 } },
      "mlb-1-dddd": { name: "Big Leaguer", elig: ["SP"], valueM: 30, prospect: { valueM: 12 } },
    },
  } satisfies MlbValuesFile;

  const board = () => buildDraftBoard({ now: NOW, config, file, room: { state: room, readAt: NOW.toISOString(), source: "room" }, gwinnett, values });

  it("offers the cheapest package worth more to Durham than the pick, less to Gwinnett than the pick adds", () => {
    const b = board();
    expect(b.trades.cbPicks).toEqual([{ overall: 3, round: "CB-A", team: "Durham Bulls", gainM: expect.any(Number) }]);
    const [idea] = b.trades.ideas;
    expect(idea).toBeDefined();
    expect(idea!.teamId).toBe("dur-id");
    expect(idea!.give.map((g) => g.name)).toEqual(["Middle Prospect"]);
    expect(idea!.holderValueM).toBe(8);
    expect(idea!.partnerGainM).toBe(1);
    expect(idea!.gwinnettGainM).toBeGreaterThan(config.trade.minGainM);
    expect(idea!.text).toBe("Would you do Middle Prospect for your CB-A pick (No. 3)?");
    // A big leaguer is never offered as a prospect.
    expect(b.trades.ideas.flatMap((i) => i.give.map((g) => g.name))).not.toContain("Big Leaguer");
  });

  it("offers nothing without the slot money when the pick adds too little, and never for Gwinnett's own picks", () => {
    const b = buildDraftBoard({ now: NOW, config: { ...config, cbPicks: { addPool: false } }, file, room: { state: room, readAt: NOW.toISOString(), source: "room" }, gwinnett, values });
    expect(b.trades.ideas).toEqual([]);
    const own = buildDraftBoard({ now: NOW, config, file, room: { state: { ...room, picks: room.picks.map((p) => (p.overall === 3 ? { ...p, team: ME } : p)) }, readAt: NOW.toISOString(), source: "room" }, gwinnett, values });
    expect(own.trades.cbPicks).toEqual([]);
  });

  it("never offers for a competitive-balance pick already traded once: only the team it was given to may trade it (audit BUG-055)", () => {
    const via = (from: string) => ({ ...room, picks: room.picks.map((p) => (p.overall === 3 ? { ...p, from } : p)) });
    const traded = buildDraftBoard({ now: NOW, config, file, room: { state: via("Toledo Mud Hens"), readAt: NOW.toISOString(), source: "room" }, gwinnett, values });
    expect(traded.trades.ideas).toEqual([]);
    expect(traded.trades.cbPicks).toEqual([]);
    expect(traded.trades.note).toMatch(/1 competitive-balance pick was traded once already \(No\. 3, Durham Bulls from Toledo Mud Hens\): no longer tradeable, so not offered/);
    // Still with the team it was given to: offered as before, and Justin's list (draft.json) says the same.
    expect(buildDraftBoard({ now: NOW, config, file, room: { state: via("Durham Bulls"), readAt: NOW.toISOString(), source: "room" }, gwinnett, values }).trades.ideas).toHaveLength(1);
    const listed = (team: string) => buildDraftBoard({ now: NOW, config: { ...config, cbPicks: { ...config.cbPicks, awards: [{ overall: 3, team }] } }, file, room: { state: room, readAt: NOW.toISOString(), source: "room" }, gwinnett, values });
    expect(listed("Toledo Mud Hens").trades.ideas).toEqual([]);
    expect(listed("Durham Bulls").trades.ideas).toHaveLength(1);
    // Nobody says where it came from: offered, with a line to check it before the Approve.
    expect(board().trades.note).toMatch(/The room does not show where one of these picks came from: the CBA lets only the team a pick was given to trade it/);
  });

  it("goes to the trade agent first, a pick on the get side needing no roster read of theirs", () => {
    const ideas = board().trades.ideas;
    const finder = parseTradeSheet(repoJson("leagues/baseball/trade-offers.json"));
    const s = parseTradeSheet(withDraftPitches(finder, ideas, "2026-12-17"));
    expect(s.offers[0]!.source).toBe("draft");
    expect(s.offers[0]!.get).toEqual([{ name: "your CB-A pick (No. 3)", pick: { overall: 3, round: "CB-A" } }]);
    expect(s.offers[0]!.priority).toBe(1);
    expect(s.offers.slice(1).map((o) => o.priority)).toEqual(finder.offers.map((o) => o.priority + 1));
    expect(withDraftPitches(finder, [], "2026-12-17")).toBe(finder);

    const config = parseTradeAgentConfig({
      ...(repoJson("leagues/baseball/trade-agent.json") as object),
      owners: [{ team: "Durham Bulls", teamId: "dur-id", slackUser: "U0AH3F44V44", slackName: "Durham Bulls (Mike)" }],
    });
    const view: RosterView = { team: ME, readAt: "2026-12-17T16:30:00Z", ids: new Set(gwinnett.players.map((p) => p.id)), names: new Set(gwinnett.players.map((p) => nameKey(p.name))) };
    const input: PickInput = { sheet: { ...s, offers: draftSheetOffers(ideas), asOf: "2026-12-17" }, config, now: NOW, today: "2026-12-17", rows: [], talks: [], gwinnett: view, rosters: [] };
    const r = pickPitches(input);
    expect(r.skipped).toEqual([]);
    expect(r.picks.map((p) => [p.owner.slackUser, p.text])).toEqual([["U0AH3F44V44", "Would you do Middle Prospect for your CB-A pick (No. 3)?"]]);
  });
});
