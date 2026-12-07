import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type DynastyFit, draftSlotValue } from "@fa/models";
import { buildDraftBoard, rankDraftClass, slotStats } from "../src/nba/draft-board";
import { simulateFinish } from "../src/nba/finish-odds";
import { HAWKS_ALIGNMENT } from "../src/nba/race";

const fit = JSON.parse(readFileSync(new URL("../../../fixtures/models/nba-dynasty-v1.json", import.meta.url), "utf8")) as DynastyFit;
const slotValue = (n: number, y: number) => draftSlotValue(fit, n, y);
const HAWKS = "ey8ec4urmo1jpsti";
const ids = HAWKS_ALIGNMENT.conferences.flatMap((c) => c.divisions.flatMap((d) => d.teams));

describe("the whole draft order (finish odds, both rounds)", () => {
  // Records spread out; the Hawks among the weakest.
  const teams = ids.map((t, i) => ({ teamId: t.id, name: t.name, wins: t.id === HAWKS ? 12 : 10 + (i % 9) * 3, losses: 30, ties: 0, pointsFor: 5000 + i, mu: Array(15).fill(t.id === HAWKS ? 60 : 90 + 10 * (i % 9)) }));
  const run = simulateFinish({ teams, c: 0.28, tau: 0.1, sims: 3000, seed: 9 });

  it("gives every slot of both rounds to exactly one team, and every team one pick a round", () => {
    for (let k = 0; k < 30; k++) {
      expect(run.teams.reduce((s, t) => s + t.firstDist![k]!, 0)).toBeCloseTo(1, 9);
      expect(run.teams.reduce((s, t) => s + t.secondDist![k]!, 0)).toBeCloseTo(1, 9);
    }
    for (const t of run.teams) {
      expect(t.firstDist!.reduce((s, x) => s + x, 0)).toBeCloseTo(1, 9);
      expect(t.secondDist!.reduce((s, x) => s + x, 0)).toBeCloseTo(1, 9);
      // The lottery's 16 are the first-round distribution's first 16 slots.
      t.pickDist.forEach((p, k) => expect(t.firstDist![k]).toBeCloseTo(p, 12));
    }
  });

  it("orders the second round as CBA Pg. 10 (D): the lottery reversed, so the #1 pick picks 46th", () => {
    for (const t of run.teams) for (let k = 0; k < 16; k++) expect(t.secondDist![15 - k]).toBeCloseTo(t.firstDist![k]!, 12);
  });

  it("keeps a bottom-3 team at 12th or better, and its conditional distributions are proper", () => {
    const h = run.teams.find((t) => t.teamId === HAWKS)!;
    expect(h.pBottomThree).toBeGreaterThan(0.3);
    expect(h.firstDistIfBottomThree!.slice(12).reduce((s, x) => s + x, 0)).toBe(0);
    expect(h.firstDistIfBottomThree!.reduce((s, x) => s + x, 0)).toBeCloseTo(1, 9);
    if (h.pThreeBalls > 0) expect(h.firstDistIfThreeBalls!.reduce((s, x) => s + x, 0)).toBeCloseTo(1, 9);
  });

  it("builds the board for every pick held, and prices the tank", () => {
    const other = run.teams.find((t) => t.teamId !== HAWKS && t.pLottery === 0) ?? run.teams.find((t) => t.teamId !== HAWKS)!;
    const board = buildDraftBoard({
      year: 2027,
      myTeamId: HAWKS,
      picks: [
        { year: 2027, round: 1, from: "ATL", fromTeamId: HAWKS },
        { year: 2027, round: 2, from: "ATL", fromTeamId: HAWKS },
        { year: 2027, round: 1, from: "XXX", fromTeamId: other.teamId },
        { year: 2028, round: 1, from: "ATL", fromTeamId: HAWKS },
      ],
      odds: run.teams,
      slotValue,
      scale: [14_700_000, 13_100_000, 11_800_000, 2_900_000],
    });
    expect(board.picks.map((p) => `${p.round}${p.from}`)).toEqual(["1ATL", "1XXX", "2ATL"]);
    const first = board.picks[0]!;
    expect(first.range[0]).toBeLessThanOrEqual(first.likelySlot);
    expect(first.range[1]).toBeGreaterThanOrEqual(first.likelySlot);
    expect(first.salary).toBeGreaterThan(2_900_000);
    expect(board.picks[2]!.salary).toBe(2_000_000);
    expect(board.picks[2]!.expectedSlot).toBeGreaterThan(30);
    // Bottom 3 trades a ball for the floor (CBA Pg. 10): never below 12th, but it can be worth less on average.
    const t = board.tank!;
    expect(t.gain).toBe(t.bottomThree!.value - t.threeBalls!.value);
    expect(t.bottomThree!.range[1]).toBeLessThanOrEqual(12);
    expect(board.curve).toHaveLength(60);
    expect(board.curve[0]!).toBeGreaterThan(board.curve[29]!);
  });
});

describe("a slot distribution's stats", () => {
  it("reads a sure pick as itself", () => {
    const d = new Array(30).fill(0);
    d[4] = 1;
    const s = slotStats(d, 1, slotValue)!;
    expect(s.expectedSlot).toBe(5);
    expect(s.range).toEqual([5, 5]);
    expect(s.pTop5).toBe(1);
    expect(s.pTop3).toBe(0);
    expect(s.value).toBe(Math.round([1, 2, 3, 4].reduce((x, y) => x + slotValue(5, y), 0)));
    expect(s.salary).toBeUndefined();
  });
  it("gives nothing for an empty distribution", () => expect(slotStats(new Array(30).fill(0), 1, slotValue)).toBeUndefined());
});

describe("the June board (real draftees by slot)", () => {
  it("ranks the class left by slot value, best first", () => {
    const rows = rankDraftClass(
      [
        { name: "C", slot: 14 },
        { name: "A", slot: 2 },
        { name: "T", slot: 1, taken: true },
        { name: "B", slot: 40 },
      ],
      slotValue,
    );
    expect(rows.map((r) => `${r.rank}${r.name}`)).toEqual(["1A", "2C", "3B"]);
  });
});
