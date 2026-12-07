import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { MatchupPeriod, StandingsRow } from "@fa/connector-fantrax";
import type { NbaGame } from "@fa/ingest";
import { HAWKS_ALIGNMENT } from "@fa/planner/nba-race";
import { requireRuleset } from "@fa/rules";
import { buildFinishOdds, finishFit, finishPlayers, ideaLotteries } from "../src/lib/hawks-finish";

const ruleset = requireRuleset(JSON.parse(readFileSync(new URL("../../../leagues/hawks/ruleset.v1.json", import.meta.url), "utf8")));
const HAWKS = "ey8ec4urmo1jpsti";
const CLE = "z76sg6tsmo1jpsti";
const teams = HAWKS_ALIGNMENT.conferences.flatMap((c) => c.divisions.flatMap((d) => d.teams));
const standings: StandingsRow[] = teams.map((t, i) => ({ teamId: t.id, name: t.name, rank: i + 1, wins: 20, losses: 23, ties: 0, pointsFor: 5000, pointsAgainst: 5000 }));
const period = (n: number, start: string, end: string, dates: string[]): MatchupPeriod => ({ period: n, start, end, dates, label: `${n}` });
const periods: MatchupPeriod[] = [
  period(24, "2026-11-30", "2026-12-01", ["2026-11-30", "2026-12-01"]),
  period(25, "2026-12-02", "2026-12-02", ["2026-12-02"]),
  period(62, "2027-02-10", "2027-02-10", ["2027-02-10"]),
  period(63, "2027-02-11", "2027-02-12", ["2027-02-11", "2027-02-12"]),
];
const game = (day: string, home: string, away: string): NbaGame => ({ id: `${day}${home}`, season: 2027, seasonType: 2, gameDate: day, tipoff: new Date(`${day}T23:00:00Z`), home: home as NbaGame["home"], away: away as NbaGame["away"], completed: false });
const schedule = ["2026-12-01", "2026-12-02", "2027-02-10"].map((d) => game(d, "BOS", "LAL"));
const roster = (teamId: string, teamName: string, perGame: number) => ({
  teamId,
  teamName,
  players: ["G", "G", "F", "F", "C", "G"].map((pos, i) => ({ id: `${teamId}-${i}`, name: `P${i}`, positions: [pos], status: "active" as const, nbaTeam: "BOS" })),
  ros: ["G", "G", "F", "F", "C", "G"].map((_, i) => ({ id: `${teamId}-${i}`, name: `P${i}`, team: "BOS" as const, gamesRemaining: 40, perGame, pPlay: 1, ros: 0, horizonGames: 0, horizon: 0, note: "" })),
  picks: teamId === HAWKS ? [{ year: 2027, round: 1 as const, from: "CLE", fromTeamId: CLE }, { year: 2028, round: 1 as const, from: "ATL", fromTeamId: HAWKS }] : [],
});
const values = teams.map((t) => roster(t.id, t.name, t.id === CLE ? 5 : 25));

describe("the nightly finish odds (buildFinishOdds)", () => {
  const snap = buildFinishOdds({ ruleset, fit: finishFit(), date: "2026-12-01", now: new Date("2026-12-01T07:39:00Z"), myTeamId: HAWKS, standings, periods, values, schedule, sims: 1500, seed: 3 });

  it("plays out the regular season's periods left (to period 62) and reads the season's end", () => {
    expect(snap.periodsLeft).toBe(3); // 24 (its last day), 25 and 62
    expect(snap.seasonEnds).toBe("2027-02-10");
    expect(snap.model).toBe("nba-finish-v1");
    expect(snap.odds).toHaveLength(30);
    expect(snap.notes.some((n) => /period 24 is under way/.test(n))).toBe(true);
  });

  it("gives each 2027 first the Hawks hold its team's lottery chances, the weak team's first near the top", () => {
    expect(snap.picks).toHaveLength(1);
    const cle = snap.picks[0]!;
    expect(cle).toMatchObject({ year: 2027, from: "CLE", fromTeamId: CLE, fromName: "Cleveland Cavaliers" });
    expect(cle.pLottery).toBeGreaterThan(0.5);
    expect(cle.pickDist).toHaveLength(16);
  });

  it("builds the rookie draft board for that draft's picks only, when given the slot curve (docs/DRAFT-BOARD.md)", () => {
    expect(snap.board).toBeUndefined();
    const withBoard = buildFinishOdds({ ruleset, fit: finishFit(), date: "2026-12-01", now: new Date("2026-12-01T07:39:00Z"), myTeamId: HAWKS, standings, periods, values, schedule, sims: 300, seed: 3, board: { slotValue: (n, y) => (61 - n) * 10 * y, scale: [10e6, 9e6] } });
    const b = withBoard.board!;
    expect(b.year).toBe(2027);
    expect(b.picks.map((p) => p.from)).toEqual(["CLE"]);
    expect(b.picks[0]!.dist).toHaveLength(30);
    expect(b.picks[0]!.salary).toBeGreaterThan(0);
    expect(b.tank).toBeDefined();
    expect(b.notes.some((n) => /own first is not on their roster/.test(n))).toBe(true);
    // The board adds nothing to the odds themselves.
    expect(withBoard.picks).toEqual(buildFinishOdds({ ruleset, fit: finishFit(), date: "2026-12-01", now: new Date("2026-12-01T07:39:00Z"), myTeamId: HAWKS, standings, periods, values, schedule, sims: 300, seed: 3 }).picks);
  });

  it("starts the habit from the fit and saves no pending period while one is under way", () => {
    expect(snap.habit.throughPeriod).toBe(finishFit().throughPeriod);
    expect(snap.pending).toBeUndefined();
  });

  it("saves the period starting tomorrow-Eastern with its M, and folds it the night after it ends", () => {
    const night = buildFinishOdds({ ruleset, fit: finishFit(), date: "2026-12-02", now: new Date("2026-12-02T07:39:00Z"), myTeamId: HAWKS, standings, periods, values, schedule, sims: 200, seed: 3, previous: { habit: snap.habit } });
    expect(night.pending).toMatchObject({ period: 25, start: "2026-12-02", end: "2026-12-02" });
    expect(night.pending!.m[HAWKS]).toBeCloseTo(25 * 6, 6);
    const after = standings.map((s) => ({ ...s, wins: s.wins + 1, pointsFor: s.pointsFor + 140 }));
    const next = buildFinishOdds({ ruleset, fit: finishFit(), date: "2026-12-03", now: new Date("2026-12-03T07:39:00Z"), myTeamId: HAWKS, standings: after, periods, values, schedule, sims: 200, seed: 3, previous: night });
    expect(next.habit.throughPeriod).toBe(25);
    expect(next.habit.teams[HAWKS]!.periods).toBe(finishFit().teams[HAWKS]!.periods + 1);
    expect(next.notes).toContain("period 25 folded into each manager's habit");
  });

  it("saves what a trade's replay needs: rosters, ratios, the days and who plays, each team's μ per period left", () => {
    const i = snap.inputs!;
    expect(i.standings).toHaveLength(30);
    expect(Object.keys(i.rosters)).toHaveLength(30);
    expect(i.periods.map((p) => p.period)).toEqual([24, 25, 62]);
    expect(i.periods[0]!.dates).toEqual(["2026-12-01"]); // period 24's day left
    expect(i.playing["2026-12-01"]).toEqual(["BOS", "LAL"]);
    expect(i.mu[HAWKS]).toHaveLength(3);
    expect(i.mu[HAWKS]![0]).toBeCloseTo(25 * 6 * i.ratios[HAWKS]!, 1);
  });

  it("says when a team's roster was not read tonight", () => {
    const partial = buildFinishOdds({ ruleset, fit: finishFit(), date: "2026-12-01", now: new Date(), myTeamId: HAWKS, standings, periods, values: values.filter((v) => v.teamId !== CLE), schedule, sims: 100 });
    expect(partial.notes.some((n) => n.includes("Cleveland Cavaliers"))).toBe(true);
  });

  it("reads a roster's positions and status from Fantrax and its numbers from the projection", () => {
    expect(finishPlayers(values[0]!)[0]).toEqual({ id: values[0]!.players[0]!.id, name: "P0", positions: ["G"], status: "active", nbaTeam: "BOS", perGame: 25, pPlay: 1 });
  });
});

describe("each nightly idea's lottery effect (ideaLotteries)", () => {
  const snap = buildFinishOdds({ ruleset, fit: finishFit(), date: "2026-12-01", now: new Date("2026-12-01T07:39:00Z"), myTeamId: HAWKS, standings, periods, values, schedule, sims: 200, seed: 3 });
  const OKC = teams.find((t) => t.name === "Oklahoma City Thunder")!.id;
  const okcPicks = () => [{ year: 2027, round: 1 as const, from: "OKC", fromTeamId: OKC }];
  const sell = { key: "a", teamId: CLE, give: [`${HAWKS}-0`], get: ["pick:2027|1|OKC"] };

  it("plays each idea once, reuses a repeated trade, and names the firsts that change hands", () => {
    const r = ideaLotteries({ finish: snap, ruleset, trades: [sell, { ...sell, key: "b" }], theirPicks: okcPicks, sims: 300 });
    expect(r).toMatchObject({ done: 1, skipped: 0 });
    expect(r.byKey.get("b")).toBe(r.byKey.get("a"));
    const v = r.byKey.get("a")!;
    expect(v.teams.map((t) => t.me)).toEqual([true, false]);
    expect(v.picks.find((p) => p.side === "you get")?.label).toBe("2027 1st (OKC)");
    expect(v.picks.find((p) => p.side === "yours")?.label).toBe("2027 1st (CLE)");
  });

  it("stops at its time budget and says how many it left out", () => {
    let t = 0;
    const r = ideaLotteries({ finish: snap, ruleset, trades: [sell, { key: "c", teamId: CLE, give: [`${HAWKS}-1`], get: [] }], theirPicks: okcPicks, sims: 100, budgetMs: 10, clock: () => (t += 20) });
    expect(r).toMatchObject({ done: 0, skipped: 2 });
  });

  it("gives none without the finish odds' inputs", () => {
    const { inputs: _drop, ...bare } = snap;
    expect(ideaLotteries({ finish: bare, ruleset, trades: [sell], theirPicks: okcPicks })).toMatchObject({ done: 0, skipped: 1 });
  });
});
