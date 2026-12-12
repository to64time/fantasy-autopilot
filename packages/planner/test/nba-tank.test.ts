import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { requireRuleset } from "@fa/rules";
import { type FinishInputs, type FinishOdds, type FinishPlayer, type FinishSnapshot, FINISH_MODEL, simulateFinish, teamPeriodMean } from "../src/nba/finish-odds";
import { HAWKS_ALIGNMENT } from "../src/nba/race";
import {
  DEFAULT_TANK_ALERTS,
  TANK_MODEL,
  buildTank,
  callUpLines,
  cushionText,
  gamesWorse,
  parseTankConfig,
  rankFromBottom,
  rosterChanges,
  strengthIndex,
  tankCost,
  tankCostOfView,
  tankGame,
  tankGameMatters,
  tankGuardFacts,
  tankLine,
  tankPush,
  tankSummary,
} from "../src/nba/tank";

const ruleset = requireRuleset(JSON.parse(readFileSync(new URL("../../../leagues/hawks/ruleset.v1.json", import.meta.url), "utf8")));
const HAWKS = "ey8ec4urmo1jpsti";
const teams = HAWKS_ALIGNMENT.conferences.flatMap((c) => c.divisions.flatMap((d) => d.teams));
const idOf = (name: string) => teams.find((t) => t.name === name)!.id;
const CHA = idOf("Charlotte Hornets");
const CLE = idOf("Cleveland Cavaliers");
const OKC = idOf("Oklahoma City Thunder");
const BKN = idOf("Brooklyn Nets");

/** Dec 10 2026's bottom, as production read it: CHA 6-40, CLE 7-39, the Hawks, OKC and Brooklyn 13-33. */
const RECORDS: Record<string, [number, number]> = { [CHA]: [6, 40], [CLE]: [7, 39], [HAWKS]: [13, 33], [OKC]: [13, 33], [BKN]: [14, 32] };
const record = (id: string, i: number): [number, number] => RECORDS[id] ?? [20 + (i % 10), 26 - (i % 10)];

const odd = (teamId: string, name: string, wins: number, losses: number, expectedWins: number, pBottomThree = 0): FinishOdds => ({ teamId, name, wins, losses, expectedWins, pBottomThree }) as unknown as FinishOdds;

describe("the line between the 3rd- and the 4th-worst record", () => {
  const odds = teams.map((t, i) => {
    const [w, l] = record(t.id, i);
    return odd(t.id, t.name, w, l, w + 18 * (w / (w + l)) + (t.id === OKC ? 6 : 0));
  });

  it("finds the team to stay below among the other 29, and the cushion in games", () => {
    const line = tankLine(odds, HAWKS, 36)!;
    expect(line.line.teamId).toBe(OKC); // CHA, CLE, then OKC (13-33, ahead of Brooklyn's 14-32)
    expect(line.cushion).toBe(0);
    expect(line.status).toBe("tied");
    expect(line.rank).toEqual({ from: 3, to: 4, text: "tied 3rd-4th worst" });
    expect(line.projectedCushion).toBeCloseTo(6, 6);
    expect(line.gamesLeft).toBe(36);
  });

  it("counts the magic number: Hawks losses plus the line team's wins to be sure of the 3 worst", () => {
    // 82 games each: clinched once the Hawks' losses and OKC's wins reach 83 (strict: a tie is a coin flip). 33 + 13 now.
    expect(tankLine(odds, HAWKS, 36)!.magic).toBe(37);
    const late = odds.map((o) => (o.teamId === HAWKS ? { ...o, wins: 14, losses: 66 } : o.teamId === OKC ? { ...o, wins: 17, losses: 63 } : o));
    expect(tankLine(late, HAWKS, 2)!.magic).toBe(0);
  });

  it("reads ranks, games back and the cushion's words", () => {
    expect(rankFromBottom(odds, CHA)).toEqual({ from: 1, to: 1, text: "1st-worst" });
    expect(gamesWorse({ wins: 13, losses: 33 }, { wins: 14, losses: 32 })).toBe(1);
    expect(gamesWorse({ wins: 14, losses: 32 }, { wins: 13, losses: 33 })).toBe(-1);
    expect(cushionText(2.5, "games")).toBe("2.5 games of cushion");
    expect(cushionText(-1, "projected wins")).toBe("1 projected wins short");
    expect(cushionText(0, "games")).toBe("level (0 games)");
  });
});

describe("a move's cost to the tank", () => {
  it("hurts when it adds a win or costs 2 points of bottom-3 chance, and says so", () => {
    const c = tankCost({ expectedWins: 15.6, pBottomThree: 0.975, pFirstPick: 0.054 }, { expectedWins: 16.9, pBottomThree: 0.9, pFirstPick: 0.054 });
    expect(c.hurts).toBe(true);
    expect(c.line).toBe("Hurts the tank: +1.3 wins, bottom 3 98% → 90%.");
    expect(tankGuardFacts(c)).toEqual({ winsAdded: 1.3, bottomThreeDrop: 0.075, line: c.line });
    expect(tankCost({ expectedWins: 15.6, pBottomThree: 0.975, pFirstPick: 0.05 }, { expectedWins: 15.9, pBottomThree: 0.95, pFirstPick: 0.05 }).hurts).toBe(true); // 2.5 points
  });

  it("helps when the wins go and the chance rises; about the same under the guard", () => {
    expect(tankCost({ expectedWins: 15.6, pBottomThree: 0.9, pFirstPick: 0.05 }, { expectedWins: 14.4, pBottomThree: 0.95, pFirstPick: 0.05 }).line).toBe("Helps the tank: -1.2 wins, bottom 3 90% → 95%.");
    const same = tankCost({ expectedWins: 15.6, pBottomThree: 0.975, pFirstPick: 0.05 }, { expectedWins: 15.8, pBottomThree: 0.97, pFirstPick: 0.05 });
    expect(same.hurts).toBe(false);
    expect(same.line).toMatch(/^Tank: about the same/);
    expect(tankCost({ expectedWins: 15, pBottomThree: 0.9, pFirstPick: 0 }, { expectedWins: 15.5, pBottomThree: 0.9, pFirstPick: 0 }, { winsAdded: 0.5, bottomThreeDrop: 0.02 }).hurts).toBe(true);
  });

  it("reads a trade's lottery view from the Hawks' side", () => {
    const c = tankCostOfView({ sims: 2000, teams: [{ teamId: HAWKS, name: "Atlanta Hawks", me: true, wins: [15.6, 17.1], playoffs: [0, 0], playIn: [0, 0], threeBalls: [0.02, 0.2], bottomThree: [0.975, 0.78], firstPick: [0.054, 0.06] }], picks: [] })!;
    expect(c.hurts).toBe(true);
    expect(c.wins).toEqual([15.6, 17.1]);
    expect(tankCostOfView(undefined)).toBeUndefined();
  });
});

describe("tonight's tank (buildTank)", () => {
  const days = ["2026-12-11", "2026-12-12"];
  const periods = Array.from({ length: 12 }, (_, i) => ({ period: 27 + i, dates: days.map((d) => d) }));
  const p = (id: string, perGame: number, status = "active", name?: string): FinishPlayer => ({ id, ...(name ? { name } : {}), positions: ["G", "F", "C"], perGame, pPlay: 1, nbaTeam: "BOS", status });
  const per = (id: string) => (id === CHA ? 10 : id === CLE ? 11 : id === HAWKS ? 12 : id === OKC ? 14 : id === BKN ? 15 : 22);
  const rosters: Record<string, FinishPlayer[]> = Object.fromEntries(teams.map((t) => [t.id, Array.from({ length: 7 }, (_, k) => p(`${t.id}-${k}`, per(t.id), "active", `${t.name} ${k}`))]));
  const playingOn = () => new Set(["BOS"]);
  const muOf = (players: readonly FinishPlayer[]) => periods.map((x) => teamPeriodMean(ruleset, players, x.dates, playingOn));
  const standings = teams.map((t, i) => {
    const [wins, losses] = record(t.id, i);
    return { teamId: t.id, name: t.name, wins, losses, ties: 0, pointsFor: 5000 };
  });
  const inputs: FinishInputs = {
    standings,
    rosters,
    ratios: Object.fromEntries(teams.map((t) => [t.id, 1])),
    periods,
    playing: Object.fromEntries(days.map((d) => [d, ["BOS"]])),
    mu: Object.fromEntries(teams.map((t) => [t.id, muOf(rosters[t.id]!)])),
    stash: { [HAWKS]: [p("peterson", 40, "minors", "Darryn Peterson"), { ...p("lewis", 0, "minors", "Lewis"), perGame: 0 }] },
  };
  const run = simulateFinish({ teams: standings.map((s) => ({ ...s, mu: inputs.mu[s.teamId]! })), c: 0.28, tau: 0, sims: 600, seed: 3 });
  const finish: FinishSnapshot = { date: "2026-12-10", generatedAt: "2026-12-10T07:39:00Z", model: FINISH_MODEL, myTeamId: HAWKS, c: 0.28, tau: 0, sims: 600, periodsLeft: 12, schedule: "random-pairings", odds: run.teams, picks: [], habit: { throughPeriod: 26, teams: {} }, notes: [], inputs };
  const first = buildTank({ finish, ruleset, now: new Date("2026-12-10T07:45:00Z"), sims: 600, seed: 3 });

  it("builds the line, the race and the Hawks' numbers from the finish odds", () => {
    expect(first.model).toBe(TANK_MODEL);
    expect(first.target).toBe("bottom3");
    expect(first.me).toMatchObject({ name: "Atlanta Hawks", wins: 13, losses: 33 });
    expect(first.me.pBottomThree).toBeGreaterThan(0.3);
    expect(first.race.some((r) => r.me)).toBe(true);
    expect(first.race.map((r) => r.teamId).slice(0, 2)).toEqual([CHA, CLE]);
    expect(first.race.length).toBeLessThanOrEqual(10);
    expect(first.line?.line.teamId).toBe(OKC);
    expect(first.trend).toEqual([{ date: "2026-12-10", wins: 13, losses: 33, expectedWins: first.me.expectedWins, pBottomThree: first.me.pBottomThree }]);
    expect(tankSummary(first)).toContain("tied 3rd-4th worst");
  });

  it("prices each projected G-League player's call-up on the same draws, worst for the tank first", () => {
    expect(first.callUps.map((c) => c.id)).toEqual(["peterson"]); // Lewis has no projection
    const c = first.callUps[0]!;
    expect(c.cost.wins[1]).toBeGreaterThan(c.cost.wins[0]);
    expect(c.cost.hurts).toBe(true);
    expect(callUpLines(first.callUps)[0]).toMatch(/^Darryn Peterson \(BOS\): Hurts the tank: \+/);
  });

  it("says the tracker is on the first night, then pushes only what moved", () => {
    expect(first.alerts.map((a) => a.kind)).toEqual(["start"]);
    expect(tankPush(first.alerts)?.title).toMatch(/^Tank tracker on: bottom 3 /);
    // The next night, nothing changed: no alert, and the start key carried so it never goes twice.
    const next = buildTank({ finish: { ...finish, date: "2026-12-11" }, ruleset, now: new Date("2026-12-11T07:45:00Z"), previous: { ...first, pushed: ["start:2026-12-10"] }, sims: 600, seed: 3 });
    expect(next.alerts).toEqual([]);
    expect(next.pushed).toEqual(["start:2026-12-10"]);
    // Out of the 3 worst by record and the chance down 10 points since the night before: one push, the record first.
    const worse = buildTank({ finish: { ...finish, date: "2026-12-12" }, ruleset, now: new Date("2026-12-12T07:45:00Z"), previous: { ...first, date: "2026-12-11", me: { ...first.me, pBottomThree: Math.min(1, first.me.pBottomThree + 0.1) }, line: { ...first.line!, status: "in" } }, sims: 600, seed: 3 });
    const kinds = worse.alerts.map((a) => a.kind);
    expect(kinds).toContain("drop");
    expect(worse.alerts.find((a) => a.kind === "drop")!.key).toBe("drop:2026-12-12");
  });

  it("flags a rival's strength falling and the Hawks' rising, with what changed on the roster", () => {
    const weakerMu = { ...inputs.mu, [OKC]: inputs.mu[OKC]!.map((x) => x * 0.8), [HAWKS]: inputs.mu[HAWKS]!.map((x) => x * 1.2) };
    const before = { ...first, date: "2026-12-09", roster: first.roster.filter((r) => r.id !== `${HAWKS}-6`) };
    const now = buildTank({ finish: { ...finish, inputs: { ...inputs, mu: weakerMu } }, ruleset, now: new Date("2026-12-10T07:45:00Z"), previous: before, sims: 600, seed: 3 });
    const kinds = now.alerts.map((a) => a.kind);
    expect(kinds).toContain("strength");
    expect(now.alerts.find((a) => a.kind === "strength")!.body).toContain("is on the main roster now");
    expect(kinds).toContain("rival");
    expect(now.alerts.find((a) => a.kind === "rival")!.key).toBe(`rival:${OKC}:2026-12-10`);
  });

  it("splits the day's game on its result: a loss to a rival keeps more of the 3 worst than a win", () => {
    const g = tankGame({ finish, date: "2026-12-11", opponentId: OKC, opponentName: "Oklahoma City", sims: 1500 })!;
    expect(g.period).toBeUndefined();
    expect(g.ifLoss.pBottomThree).toBeGreaterThan(g.ifWin.pBottomThree);
    expect(g.ifWin.expectedWins).toBeGreaterThan(g.ifLoss.expectedWins);
    expect(g.ifWin.opponentBottomThree).toBeGreaterThan(g.ifLoss.opponentBottomThree);
    expect(g.swing).toBeGreaterThan(0);
    expect(g.line).toMatch(/^Tank game vs Oklahoma City \(a rival for the 3 worst/);
    expect(tankGameMatters(g)).toBe(true);
    expect(tankGame({ finish, date: "2027-02-01", opponentId: OKC, opponentName: "Oklahoma City" })).toBeUndefined(); // not in the periods left
    expect(tankGame({ finish: { ...finish, inputs: undefined }, date: "2026-12-11", opponentId: OKC, opponentName: "Oklahoma City" })).toBeUndefined();
  });
});

describe("the watched game in the simulation (simulateFinish watch)", () => {
  const standings = teams.map((t, i) => ({ teamId: t.id, name: t.name, wins: record(t.id, i)[0], losses: record(t.id, i)[1], ties: 0, pointsFor: 5000, mu: Array(8).fill(t.id === HAWKS || t.id === OKC ? 90 : t.id === CHA || t.id === CLE ? 70 : 140) }));
  const watched = simulateFinish({ teams: standings, c: 0.28, tau: 0, sims: 1200, seed: 8, watch: { teamId: HAWKS, opponentId: OKC, period: 0 } });
  const plain = simulateFinish({ teams: standings, c: 0.28, tau: 0, sims: 1200, seed: 8 });

  it("splits every run into a win or a loss, and the split adds back to the whole", () => {
    const w = watched.watch!;
    expect(w.ifWin.runs + w.ifLoss.runs).toBe(1200);
    expect(w.pWin).toBeCloseTo(w.ifWin.runs / 1200, 9);
    const me = watched.teams.find((t) => t.teamId === HAWKS)!;
    expect(w.pWin * w.ifWin.pBottomThree + (1 - w.pWin) * w.ifLoss.pBottomThree).toBeCloseTo(me.pBottomThree, 9);
    expect(w.pWin).toBeGreaterThan(0.3);
    expect(w.pWin).toBeLessThan(0.7); // two equal teams
  });

  it("leaves a run without a watch as it was", () => {
    expect(plain.watch).toBeUndefined();
    expect(simulateFinish({ teams: standings, c: 0.28, tau: 0, sims: 1200, seed: 8 })).toEqual(plain);
    expect(watched.teams.reduce((s, t) => s + t.pBottomThree, 0)).toBeCloseTo(3, 9);
  });
});

describe("the small pieces", () => {
  it("indexes strength against the league's average team", () => {
    const s = strengthIndex({ a: [100, 100], b: [50, 50], c: [150, 150] });
    expect(s.get("a")).toBe(1);
    expect(s.get("b")).toBe(0.5);
    expect(strengthIndex(undefined).size).toBe(0);
  });

  it("says what changed on the main roster, most first", () => {
    const lines = rosterChanges(
      [{ id: "a", name: "A", worth: 20 }, { id: "b", name: "B", status: "ir", worth: 0 }, { id: "c", name: "C", worth: 10 }],
      [{ id: "a", name: "A", worth: 23 }, { id: "b", name: "B", status: "active", worth: 30 }, { id: "d", name: "D", worth: 12 }],
    );
    expect(lines).toEqual(["B is off IR (30.0 a game)", "D is on the main roster now (12.0 a game)", "C left the main roster (10.0 a game)"]);
  });

  it("reads front-office.json's tank: the defaults, and a wrong value fails loudly", () => {
    expect(parseTankConfig(undefined)).toEqual({ target: "bottom3", alerts: DEFAULT_TANK_ALERTS });
    const fo = JSON.parse(readFileSync(new URL("../../../leagues/hawks/front-office.json", import.meta.url), "utf8")) as { tank: unknown };
    expect(parseTankConfig(fo.tank).target).toBe("bottom3");
    expect(parseTankConfig({ alerts: { floors: [0.5, 0.9] } }).alerts.floors).toEqual([0.9, 0.5]);
    expect(() => parseTankConfig({ target: "bottom5" })).toThrow(/bottom3/);
    expect(() => parseTankConfig({ alerts: { drop: 5 } })).toThrow(/share/);
  });
});
