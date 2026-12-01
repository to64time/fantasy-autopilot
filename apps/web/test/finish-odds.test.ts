import { describe, expect, it } from "vitest";
import type { FinishOdds, FinishSnapshot } from "@fa/planner/nba-finish-odds";
import { chance, finishLine, oddsByConference, oddsNotes, pickSummary } from "../lib/finish-odds";

const odds = (teamId: string, conference: string, expectedWins: number, over: Partial<FinishOdds> = {}): FinishOdds => ({
  teamId,
  name: teamId.toUpperCase(),
  conference,
  division: "D",
  wins: 13,
  losses: 30,
  expectedWins,
  expectedLosses: 82 - expectedWins,
  seeds: Array(15).fill(0),
  pTop6: 0,
  pPlayIn: 0.128,
  pPlayoffs: 0.007,
  pThreeBalls: 0.806,
  pBottomThree: 0.067,
  pLineTie: 0,
  pLottery: 1,
  expectedBalls: 2.8,
  pFirstPick: 0.076,
  pickDist: Array(16).fill(1 / 16),
  ...over,
});

describe("the finish odds on the site", () => {
  it("writes chances for a person, never 0% or 100% unless it always or never happened", () => {
    expect([chance(0), chance(0.003), chance(0.076), chance(0.997), chance(1), chance(undefined)]).toEqual(["0%", "<1%", "8%", ">99%", "100%", "—"]);
  });

  it("lists my conference first, most expected wins first, and marks my team", () => {
    const t = oddsByConference({ myTeamId: "atl", odds: [odds("lal", "West", 47), odds("bos", "East", 50), odds("atl", "East", 24.7)] });
    expect(t.map((c) => c.conference)).toEqual(["East", "West"]);
    expect(t[0]!.rows.map((r) => [r.teamId, r.me])).toEqual([["bos", false], ["atl", true]]);
  });

  it("says the likeliest zones first", () => {
    expect(finishLine(odds("atl", "East", 24.7))).toBe("3 lottery balls 81% · the play-in 13% · a bottom-3 record (2 balls) 7%");
  });

  it("sums a pick: in the lottery, #1, top 4 and its average spot; a playoff team's pick says so", () => {
    const dist = [0.08, 0.08, 0.07, 0.07, ...Array(12).fill(0.7 / 12)];
    const s = pickSummary({ year: 2027, round: 1, from: "ATL", fromName: "Atlanta Hawks", pLottery: 1, pFirstPick: 0.076, pickDist: dist });
    expect(s).toMatchObject({ inLottery: "100%", first: "8%", topFour: "30%" });
    expect(s.text).toMatch(/^Atlanta Hawks' first: in the lottery 100%; #1 8%, top 4 30%, about \d+\.\d on average/);
    expect(pickSummary({ year: 2027, round: 1, from: "LAC", pLottery: 0, pFirstPick: 0, pickDist: Array(16).fill(0) }).text).toMatch(/playoff team in every run/);
  });

  it("states the model's limits, from the snapshot", () => {
    const n = oddsNotes({ sims: 20000, periodsLeft: 39, schedule: "random-pairings", tau: 0, seasonEnds: "2027-02-10", notes: ["period 24 is under way"], habit: { throughPeriod: 23, teams: {} } } as Pick<FinishSnapshot, "sims" | "periodsLeft" | "schedule" | "tau" | "seasonEnds" | "notes" | "habit">);
    expect(n[0]).toMatch(/^20,000 seasons played out over the 39 periods left to Feb 10/);
    expect(n.some((x) => /pairs the teams at random/.test(x))).toBe(true);
    expect(n.some((x) => /too sure/.test(x))).toBe(true);
    expect(n.at(-1)).toBe("period 24 is under way");
  });
});
