/**
 * The tank tracker in the worker (lib/hawks-tank.ts; docs/TANK-TRACKER.md) against a database: the nightly build from
 * the stored finish odds and the runs before them, one push for the night's alerts and never the same alert twice, and
 * a move's cost (a trade, a pickup) and the day's game on the newest odds.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { leagues } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { saveSnapshot } from "@fa/ingest";
import { FINISH_KIND, FINISH_MODEL, type FinishInputs, type FinishPlayer, type FinishSnapshot, simulateFinish, teamPeriodMean } from "@fa/planner/nba-finish-odds";
import { TANK_KIND, type TankSnapshot } from "@fa/planner/nba-tank";
import { HAWKS_ALIGNMENT } from "@fa/planner/nba-race";
import { requireRuleset } from "@fa/rules";
import { refreshTank, pickupTankCost, tankGameFor, tankHistory, tradeTankCost } from "../src/lib/hawks-tank";

const ruleset = requireRuleset(JSON.parse(readFileSync(new URL("../../../leagues/hawks/ruleset.v1.json", import.meta.url), "utf8")));
const HAWKS = "ey8ec4urmo1jpsti";
const teams = HAWKS_ALIGNMENT.conferences.flatMap((c) => c.divisions.flatMap((d) => d.teams));
const idOf = (name: string) => teams.find((t) => t.name === name)!.id;
const CHA = idOf("Charlotte Hornets");
const CLE = idOf("Cleveland Cavaliers");
const OKC = idOf("Oklahoma City Thunder");
const RECORDS: Record<string, [number, number]> = { [CHA]: [6, 40], [CLE]: [7, 39], [HAWKS]: [13, 33], [OKC]: [13, 33] };
const days = ["2026-12-11", "2026-12-12"];
const periods = Array.from({ length: 10 }, (_, i) => ({ period: 27 + i, dates: [...days] }));
const p = (id: string, perGame: number, status = "active", name?: string): FinishPlayer => ({ id, ...(name ? { name } : {}), positions: ["G", "F", "C"], perGame, pPlay: 1, nbaTeam: "BOS", status });
const per = (id: string) => (id === CHA ? 10 : id === CLE ? 11 : id === HAWKS ? 12 : id === OKC ? 14 : 22);

function finishOn(date: string, hawksRecord: [number, number] = [13, 33]): FinishSnapshot {
  const rosters: Record<string, FinishPlayer[]> = Object.fromEntries(teams.map((t) => [t.id, Array.from({ length: 7 }, (_, k) => p(`${t.id}-${k}`, per(t.id), "active", `${t.name} ${k}`))]));
  const mu = Object.fromEntries(teams.map((t) => [t.id, periods.map((x) => teamPeriodMean(ruleset, rosters[t.id]!, x.dates, () => new Set(["BOS"])))]));
  const standings = teams.map((t, i) => {
    const [wins, losses] = t.id === HAWKS ? hawksRecord : (RECORDS[t.id] ?? [20 + (i % 10), 26 - (i % 10)]);
    return { teamId: t.id, name: t.name, wins, losses, ties: 0, pointsFor: 5000 };
  });
  const inputs: FinishInputs = { standings, rosters, ratios: Object.fromEntries(teams.map((t) => [t.id, 1])), periods, playing: Object.fromEntries(days.map((d) => [d, ["BOS"]])), mu, stash: { [HAWKS]: [p("peterson", 40, "minors", "Darryn Peterson")] } };
  const run = simulateFinish({ teams: standings.map((s) => ({ ...s, mu: mu[s.teamId]! })), c: 0.28, tau: 0, sims: 500, seed: 4 });
  return { date, generatedAt: `${date}T07:39:00Z`, model: FINISH_MODEL, myTeamId: HAWKS, c: 0.28, tau: 0, sims: 500, periodsLeft: periods.length, schedule: "random-pairings", odds: run.teams, picks: [], habit: { throughPeriod: 26, teams: {} }, notes: [], inputs };
}

async function db() {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values([{ id: "hawks", name: "Atlanta Hawks", sport: "nba", platform: "fantrax" }]);
  return h.db;
}

describe("the nightly tank build (refreshTank)", () => {
  it("waits for the finish odds, then builds, pushes once and saves; the next night pushes nothing new", async () => {
    const d = await db();
    const now = new Date("2026-12-10T07:45:00Z");
    expect((await refreshTank(d, { now, ruleset })).note).toBe("tank: no finish odds yet");
    await saveSnapshot(d, { leagueId: "hawks", source: "test", kind: FINISH_KIND, periodKey: "2026-12-03", fetchedAt: new Date("2026-12-03T07:39:00Z"), payload: finishOn("2026-12-03", [12, 30]) });
    await saveSnapshot(d, { leagueId: "hawks", source: "test", kind: FINISH_KIND, periodKey: "2026-12-10", fetchedAt: new Date("2026-12-10T07:39:00Z"), payload: finishOn("2026-12-10") });
    const pushes: Array<{ title: string; body: string }> = [];
    const notify = async (x: { title: string; body: string }) => void pushes.push(x);
    const first = await refreshTank(d, { now, ruleset, notify });
    expect(first.pushed).toBe(true);
    expect(pushes).toHaveLength(1);
    expect(pushes[0]!.title).toMatch(/^Tank tracker on: bottom 3 /);
    expect(pushes[0]!.body).toContain("Darryn Peterson");
    expect(first.note).toMatch(/^tank: bottom 3 \d+%, tied 3rd-4th worst/);
    const s = first.snapshot!;
    expect(s.trend.map((t) => t.date)).toEqual(["2026-12-03", "2026-12-10"]); // the week-old run is on the trend
    expect(s.race.find((r) => r.me)?.recent).toEqual({ wins: 1, losses: 3, since: "2026-12-03" });
    expect(s.pushed).toEqual(["start:2026-12-10"]);

    const second = await refreshTank(d, { now: new Date("2026-12-10T19:00:00Z"), ruleset, notify });
    expect(second.pushed).toBe(false);
    expect(pushes).toHaveLength(1);
    expect(second.snapshot!.pushed).toEqual(["start:2026-12-10"]);
  });

  it("keeps an alert un-pushed when the push fails, so the next build tries again", async () => {
    const d = await db();
    const finish = finishOn("2026-12-10");
    const warned: string[] = [];
    const r = await refreshTank(d, { now: new Date("2026-12-10T07:45:00Z"), ruleset, finish, notify: async () => { throw new Error("Slack down"); }, warn: (m) => void warned.push(m) });
    expect(r.pushed).toBe(false);
    expect(r.snapshot!.pushed).toEqual([]);
    expect(warned[0]).toMatch(/tank push failed/);
    const saved = await refreshTank(d, { now: new Date("2026-12-10T08:00:00Z"), ruleset, finish });
    expect((saved.snapshot as TankSnapshot).model).toBe("tank-v1");
  });

  it("reads only the history fields, with μ only for the runs about a week back", async () => {
    const d = await db();
    const now = new Date("2026-12-10T07:45:00Z");
    await saveSnapshot(d, { leagueId: "hawks", source: "test", kind: FINISH_KIND, fetchedAt: new Date("2026-12-03T07:39:00Z"), payload: finishOn("2026-12-03") });
    await saveSnapshot(d, { leagueId: "hawks", source: "test", kind: FINISH_KIND, fetchedAt: new Date("2026-12-09T07:39:00Z"), payload: finishOn("2026-12-09") });
    await saveSnapshot(d, { leagueId: "hawks", source: "test", kind: TANK_KIND, fetchedAt: new Date("2026-12-09T07:45:00Z"), payload: { not: "odds" } });
    const h = await tankHistory(d, now);
    expect(h.map((x) => x.date)).toEqual(["2026-12-03", "2026-12-09"]);
    expect(Object.keys(h[0]!.odds[0]!).sort()).toEqual(["expectedWins", "losses", "pBottomThree", "teamId", "wins"]);
    expect(h[0]!.mu).toBeDefined();
    expect(h[1]!.mu).toBeUndefined();
  });
});

describe("a move's cost to the tank on the newest odds", () => {
  const finish = finishOn("2026-12-10");
  it("prices a trade that brings the Hawks a starter, and none for picks only", () => {
    const c = tradeTankCost({ finish, ruleset, teamId: idOf("Boston Celtics"), give: [`${HAWKS}-6`], get: [`${idOf("Boston Celtics")}-0`, `${idOf("Boston Celtics")}-1`], sims: 600 })!;
    expect(c.wins[1]).toBeGreaterThan(c.wins[0]);
    expect(c.bottomThree[1]).toBeLessThanOrEqual(c.bottomThree[0]);
    expect(tradeTankCost({ finish, ruleset, teamId: OKC, give: ["pick:2027|2|ATL"], get: [] })).toBeUndefined();
    expect(tradeTankCost({ finish: undefined, ruleset, teamId: OKC, give: [`${HAWKS}-6`], get: [] })).toBeUndefined();
  });
  it("prices a pickup by how often he would play, and none without his NBA team", () => {
    const full = pickupTankCost({ finish, ruleset, player: { name: "Big FA", nbaTeam: "BOS", perGame: 45 } })!;
    const part = pickupTankCost({ finish, ruleset, player: { name: "Big FA", nbaTeam: "BOS", perGame: 45, ros: 45 * 5 } })!; // 5 of 20 games
    expect(full.wins[1] - full.wins[0]).toBeGreaterThan(part.wins[1] - part.wins[0]);
    expect(pickupTankCost({ finish, ruleset, player: { name: "No team", perGame: 45 } })).toBeUndefined();
  });
  it("splits the day's game for the lineup run", () => {
    const g = tankGameFor(finish, { date: "2026-12-11", opponentTeamId: OKC, opponentName: "Oklahoma City", period: 27, pWin: 0.4 })!;
    expect(g.period).toBe(27);
    expect(g.pWin).toBe(0.4);
    expect(g.ifLoss.pBottomThree).toBeGreaterThan(g.ifWin.pBottomThree);
    expect(tankGameFor(undefined, { date: "2026-12-11", opponentTeamId: OKC, opponentName: "Oklahoma City" })).toBeUndefined();
  });
});
