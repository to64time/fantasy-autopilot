import { describe, expect, it } from "vitest";
import type { FinishOdds, FinishSnapshot } from "@fa/planner/nba-finish-odds";
import { chance, finishLine, moved, oddsByConference, oddsNotes, pickSummary, slotChances, tradeLotteryView } from "../lib/finish-odds";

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

describe("a trade's lottery effect on the Trades page", () => {
  const dist = (first: number) => [first, ...Array(15).fill((1 - first) / 15)];
  const before = { sims: 6000, teams: [odds("atl", "East", 24.7, { pPlayIn: 0.128, pBottomThree: 0.067, pFirstPick: 0.076, pickDist: dist(0.076) }), odds("ind", "East", 39.4, { pPlayoffs: 0.651, pLottery: 0.632, pFirstPick: 0.026, pickDist: dist(0.026) }), odds("okc", "West", 20.2, { pFirstPick: 0.064, pickDist: dist(0.064) }), odds("cle", "East", 16.1, { pFirstPick: 0.055, pickDist: dist(0.055) })] };
  const after = { teams: [odds("atl", "East", 22.5, { pPlayIn: 0.029, pBottomThree: 0.191, pFirstPick: 0.075, pickDist: dist(0.075) }), odds("ind", "East", 40.9, { pPlayoffs: 0.747, pLottery: 0.511, pFirstPick: 0.02, pickDist: dist(0.02) }), before.teams[2]!, before.teams[3]!] };
  const v = tradeLotteryView({ before, after, myTeamId: "atl", theirTeamId: "ind", myFirsts: [{ from: "ATL", fromTeamId: "atl" }, { from: "CLE", fromTeamId: "cle" }], giveCodes: ["CLE"], getFirsts: [{ from: "OKC", fromTeamId: "okc", fromName: "Oklahoma City Thunder" }], year: 2027 });

  it("shows both teams before → after, mine first", () => {
    expect(v.teams.map((t) => [t.teamId, t.me])).toEqual([["atl", true], ["ind", false]]);
    expect(moved(v.teams[0]!.playIn)).toBe("13% → 3%");
    expect(moved(v.teams[1]!.playoffs)).toBe("65% → 75%");
    expect(moved(v.teams[0]!.wins, (x) => x.toFixed(1))).toBe("24.7 → 22.5");
  });

  it("lists my firsts (the one I send marked) and the ones I get, each by its own team's finish", () => {
    expect(v.picks.map((p) => [p.label, p.side])).toEqual([["2027 1st (ATL)", "yours"], ["2027 1st (CLE)", "you give"], ["2027 1st (OKC)", "you get"]]);
    expect(moved(v.picks[2]!.firstPick)).toBe("6%");
    expect(v.sims).toBe(6000);
  });
});

describe("a pick chart's bars in words (audit U-02)", () => {
  it("lists every slot with a chance, from the chart's first slot, and says so when there is none", () => {
    expect(slotChances([0.5, 0.003, 0, 0.497])).toBe("#1 50%, #2 <1%, #4 50%");
    expect(slotChances([0, 1], 30)).toBe("#32 100%");
    expect(slotChances([0, 0])).toBe("no chance at any of these picks");
  });
});
