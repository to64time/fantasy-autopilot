import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { seededRandom } from "@fa/core";
import { requireRuleset } from "@fa/rules";
import {
  type FinishPlayer,
  type FinishTeam,
  type LotteryEntry,
  type PendingPeriod,
  drawLottery,
  finishReplayer,
  foldPending,
  habitRatios,
  lotteryAlertLines,
  lotteryIdeaLine,
  normalCdf,
  parseIdeaPick,
  remainingPeriods,
  rostersAfterTrade,
  simulateFinish,
  tradeFinishEffect,
  teamDayExpected,
  teamPeriodMean,
  winVsField,
} from "../src/nba/finish-odds";
import { HAWKS_ALIGNMENT } from "../src/nba/race";

const ruleset = requireRuleset(JSON.parse(readFileSync(new URL("../../../leagues/hawks/ruleset.v1.json", import.meta.url), "utf8")));
const HAWKS = "ey8ec4urmo1jpsti";
const ids = HAWKS_ALIGNMENT.conferences.flatMap((c) => c.divisions.flatMap((d) => d.teams));

/** The CBA's 16 lottery teams: 3 relegated (2 balls), 7 more outside the play-in (3), four 9th/10th seeds (2), two 7-8 losers (1). */
const lottery = (): LotteryEntry[] => [
  ...Array.from({ length: 3 }, (_, i) => ({ teamId: `r${i}`, balls: 2, relegated: true })),
  ...Array.from({ length: 7 }, (_, i) => ({ teamId: `t${i}`, balls: 3, relegated: false })),
  ...Array.from({ length: 4 }, (_, i) => ({ teamId: `p${i}`, balls: 2, relegated: false })),
  ...Array.from({ length: 2 }, (_, i) => ({ teamId: `l${i}`, balls: 1, relegated: false })),
];

describe("the lottery draw (CBA Pg. 10; provision lottery-draw)", () => {
  it("has 37 balls, orders all 16 teams once, and never drops one of the 3 worst below 12th", () => {
    expect(lottery().reduce((s, e) => s + e.balls, 0)).toBe(37);
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 2 ** 31 }), (seed) => {
        const order = drawLottery(lottery(), seededRandom(seed));
        expect(new Set(order).size).toBe(16);
        for (const id of ["r0", "r1", "r2"]) expect(order.indexOf(id) + 1).toBeLessThanOrEqual(12);
      }),
      { numRuns: 300 },
    );
  });

  it("gives the #1 pick by balls: 3 / 37 for a 3-ball team, 1 / 37 for a 7-8 loser", () => {
    const rnd = seededRandom(7);
    const n = 40_000;
    let three = 0;
    let one = 0;
    for (let i = 0; i < n; i++) {
      const first = drawLottery(lottery(), rnd)[0];
      if (first === "t0") three++;
      if (first === "l0") one++;
    }
    expect(three / n).toBeCloseTo(3 / 37, 2);
    expect(one / n).toBeCloseTo(1 / 37, 2);
  });
});

describe("win chances against the field", () => {
  it("is 50% for equal teams and sums to half the field", () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 7);
    expect(normalCdf(1.96)).toBeCloseTo(0.975, 3);
    const p = winVsField([100, 100, 120, 80], [28, 28, 34, 22]);
    expect(p[0]).toBeCloseTo(p[1]!, 9);
    expect(p[2]!).toBeGreaterThan(0.5);
    expect(p.reduce((s, x) => s + x, 0)).toBeCloseTo(2, 9); // every pairing is one win
  });
});

describe("a team's best lineup for a day (model M)", () => {
  const p = (id: string, positions: string[], perGame: number, nbaTeam: string, status = "active"): FinishPlayer => ({ id, positions, perGame, pPlay: 1, nbaTeam, status });
  const roster = [
    p("g1", ["G"], 30, "BOS"),
    p("g2", ["G"], 25, "BOS"),
    p("g3", ["G"], 40, "LAL"), // no game today
    p("f1", ["F"], 20, "BOS"),
    p("f2", ["F"], 18, "BOS"),
    p("c1", ["C"], 22, "BOS"),
    p("flex", ["G", "F"], 15, "BOS"),
    p("ir", ["C"], 50, "BOS", "ir"),
    p("minor", ["G"], 60, "BOS", "minors"),
  ];
  it("fills 2 G, 2 F, C and FLEX with players who play, never IR or the G-League", () => {
    expect(teamDayExpected(ruleset, roster, new Set(["BOS"]))).toBeCloseTo(30 + 25 + 20 + 18 + 22 + 15, 9);
  });
  it("sums the period's days, each with its own games", () => {
    const playing = (d: string) => new Set(d === "2026-12-01" ? ["BOS"] : ["LAL"]);
    expect(teamPeriodMean(ruleset, roster, ["2026-12-01", "2026-12-02"], playing)).toBeCloseTo(130 + 40, 9);
  });
});

describe("the habit ratios and their nightly fold (model M2)", () => {
  it("shrinks each team's ratio to the league's by n / (n + 4)", () => {
    const r = habitRatios({ a: { actual: 120, m: 100, periods: 4 }, b: { actual: 80, m: 100, periods: 4 }, c: { actual: 0, m: 0, periods: 0 } }, 4);
    // League ratio 1.0; a's raw 1.2 → 1 + 0.5 × 0.2.
    expect(r.get("a")).toBeCloseTo(1.1, 9);
    expect(r.get("b")).toBeCloseTo(0.9, 9);
    expect(r.get("c")).toBe(1);
  });

  const pending: PendingPeriod = { period: 24, start: "2026-11-30", end: "2026-12-01", m: { a: 100 }, before: { a: { pointsFor: 1000, games: 43 } } };
  const habit = { throughPeriod: 23, teams: { a: { actual: 500, m: 450, periods: 5 } } };
  const row = (pointsFor: number, games: number) => [{ teamId: "a", name: "A", wins: games, losses: 0, ties: 0, pointsFor }];

  it("folds a period the night after its last day, as points-for gained ÷ results", () => {
    const f = foldPending(habit, pending, row(1110, 44), "2026-12-02");
    expect(f.folded).toBe(true);
    expect(f.habit.throughPeriod).toBe(24);
    expect(f.habit.teams.a).toEqual({ actual: 610, m: 550, periods: 6 });
    expect(habit.teams.a.periods).toBe(5); // the input is not changed
  });
  it("keeps a period not over yet, skips one whose next night was missed, and never folds twice", () => {
    expect(foldPending(habit, pending, row(1050, 43), "2026-12-01").keep).toEqual(pending);
    expect(foldPending(habit, pending, row(1300, 45), "2026-12-03")).toMatchObject({ folded: false });
    expect(foldPending({ ...habit, throughPeriod: 24 }, pending, row(1110, 44), "2026-12-02").folded).toBe(false);
  });
});

it("lists the regular season's periods left from a day, the one under way with its days left", () => {
  const periods = [
    { period: 23, start: "2026-11-28", end: "2026-11-29", dates: ["2026-11-28", "2026-11-29"] },
    { period: 24, start: "2026-11-30", end: "2026-12-01", dates: ["2026-11-30", "2026-12-01"] },
    { period: 62, start: "2027-02-10", end: "2027-02-10", dates: ["2027-02-10"] },
    { period: 63, start: "2027-02-11", end: "2027-02-12", dates: ["2027-02-11", "2027-02-12"] },
  ];
  expect(remainingPeriods(periods, "2026-12-01").map((p) => [p.period, p.dates])).toEqual([
    [24, ["2026-12-01"]],
    [62, ["2027-02-10"]],
  ]);
});

describe("the season played out (simulateFinish)", () => {
  // Every team 20-20; the Hawks far stronger than everyone, Charlotte far weaker.
  const teams: FinishTeam[] = ids.map((t, i) => ({
    teamId: t.id,
    name: t.name,
    wins: 20,
    losses: 20,
    ties: 0,
    pointsFor: 5000 + i,
    mu: Array(20).fill(t.id === HAWKS ? 400 : t.name === "Charlotte Hornets" ? 40 : 150),
  }));
  const run = simulateFinish({ teams, c: 0.28, tau: 0, sims: 2000, seed: 11 });
  const sum = (k: "pTop6" | "pPlayIn" | "pBottomThree" | "pLottery" | "pFirstPick" | "pPlayoffs") => run.teams.reduce((s, t) => s + t[k], 0);

  it("fills every seat exactly: 12 top-6 seeds, 8 play-in seats, 16 playoff teams, 3 bottom-three, 16 lottery teams", () => {
    expect(sum("pTop6")).toBeCloseTo(12, 9);
    expect(sum("pPlayIn")).toBeCloseTo(8, 9);
    expect(sum("pPlayoffs")).toBeCloseTo(16, 9);
    expect(sum("pBottomThree")).toBeCloseTo(3, 9);
    expect(sum("pLottery")).toBeCloseTo(16, 9);
    expect(sum("pFirstPick")).toBeCloseTo(1, 9);
    for (let k = 0; k < 16; k++) expect(run.teams.reduce((s, t) => s + t.pickDist[k]!, 0)).toBeCloseTo(1, 9);
    for (const t of run.teams) expect(t.seeds.reduce((s, x) => s + x, 0)).toBeCloseTo(1, 9);
  });

  it("puts the strongest team on top and the weakest at the bottom, with its 2 balls", () => {
    const hawks = run.teams.find((t) => t.teamId === HAWKS)!;
    const cha = run.teams.find((t) => t.name === "Charlotte Hornets")!;
    expect(hawks.seeds[0]).toBeGreaterThan(0.95);
    expect(hawks.pLottery).toBe(0);
    expect(cha.pBottomThree).toBeGreaterThan(0.95);
    expect(cha.pFirstPick).toBeCloseTo(cha.expectedBalls / 37, 2);
    expect(cha.pickDist.slice(12).reduce((s, x) => s + x, 0)).toBeLessThan(0.05); // no lower than 12th, but for the odd run it is not bottom three
  });

  it("is reproducible from its seed, and says the pairings were random", () => {
    expect(simulateFinish({ teams, c: 0.28, tau: 0, sims: 2000, seed: 11 })).toEqual(run);
    expect(run.schedule).toBe("random-pairings");
    expect(run.periodsLeft).toBe(20);
  });
});

describe("a trade played out (tradeFinishEffect, the Trades page's lottery effect)", () => {
  const star = (id: string, perGame: number): FinishPlayer => ({ id, positions: ["G", "F", "C"], perGame, pPlay: 1, nbaTeam: "BOS", status: "active" });
  const days = ["2026-12-02", "2026-12-03"];
  const rosters: Record<string, FinishPlayer[]> = Object.fromEntries(ids.map((t) => [t.id, Array.from({ length: 6 }, (_, k) => star(`${t.id}-${k}`, 20))]));
  rosters[HAWKS]!.push(star("big", 60));
  const inputs = {
    standings: ids.map((t) => ({ teamId: t.id, name: t.name, wins: 20, losses: 23, ties: 0, pointsFor: 5000 })),
    rosters,
    ratios: Object.fromEntries(ids.map((t) => [t.id, 1])),
    periods: Array.from({ length: 10 }, (_, i) => ({ period: 24 + i, dates: days })),
    playing: Object.fromEntries(days.map((d) => [d, ["BOS"]])),
    mu: Object.fromEntries(ids.map((t) => [t.id, Array(10).fill(240)])),
  };
  const CHA = ids.find((t) => t.name === "Charlotte Hornets")!.id;

  it("moves each player with his projection, landing on the bench", () => {
    const after = rostersAfterTrade(rosters, { a: HAWKS, b: CHA, aGives: ["big"], bGives: [`${CHA}-0`] });
    expect(after[HAWKS]!.some((p) => p.id === "big")).toBe(false);
    expect(after[CHA]!.find((p) => p.id === "big")).toMatchObject({ perGame: 60, status: "reserve" });
    expect(after[HAWKS]!.find((p) => p.id === `${CHA}-0`)).toMatchObject({ status: "reserve" });
    expect(rosters[HAWKS]!.some((p) => p.id === "big")).toBe(true); // the input is not changed
  });

  it("plays both seasons on the same draws: a trade of picks only changes nothing", () => {
    const e = tradeFinishEffect({ inputs, ruleset, c: 0.28, tau: 0, trade: { a: HAWKS, b: CHA, aGives: [], bGives: [] }, sims: 300, seed: 5 });
    expect(e.after).toEqual(e.before);
  });

  it("sends the wins with the player: the giver's fall and the taker's rise, every seat still filled", () => {
    const e = tradeFinishEffect({ inputs, ruleset, c: 0.28, tau: 0, trade: { a: HAWKS, b: CHA, aGives: ["big"], bGives: [] }, sims: 1500, seed: 5 });
    const w = (r: typeof e.before, id: string) => r.teams.find((t) => t.teamId === id)!.expectedWins;
    expect(w(e.before, HAWKS)).toBeGreaterThan(w(e.after, HAWKS) + 1.5);
    expect(w(e.after, CHA)).toBeGreaterThan(w(e.before, CHA) + 1.5);
    expect(e.after.teams.reduce((s, t) => s + t.pBottomThree, 0)).toBeCloseTo(3, 9);
    expect(e.after.teams.reduce((s, t) => s + t.pFirstPick, 0)).toBeCloseTo(1, 9);
  });
});

it("words a trade's lottery effect for an alert: my finish, theirs, and the firsts that move", () => {
  const lines = lotteryAlertLines(
    {
      sims: 6000,
      teams: [
        { teamId: "atl", name: "Atlanta Hawks", me: true, wins: [24.7, 22.6], playoffs: [0.007, 0.001], playIn: [0.128, 0.029], threeBalls: [0.806, 0.779], bottomThree: [0.067, 0.191], firstPick: [0.076, 0.075] },
        { teamId: "ind", name: "Indiana Pacers", me: false, wins: [39.4, 40.9], playoffs: [0.651, 0.747], playIn: [0.916, 0.841], threeBalls: [0, 0], bottomThree: [0, 0], firstPick: [0.026, 0.02] },
      ],
      picks: [
        { label: "2027 1st (ATL)", side: "yours", fromName: "Atlanta Hawks", inLottery: [1, 1], firstPick: [0.076, 0.075], avgSlot: [7.7, 7.6] },
        { label: "2027 1st (OKC)", side: "you get", fromName: "Oklahoma City Thunder", inLottery: [1, 1], firstPick: [0.064, 0.066], avgSlot: [7.9, 7.8] },
      ],
    },
    { theirShort: "Indiana", version: 1, versions: 1 },
  );
  expect(lines).toEqual([
    "Lottery effect: you 24.7 → 22.6 wins · play-in 13% → 3% · bottom 3 7% → 19% · #1 pick 8%.",
    "Indiana: playoffs 65% → 75%, 39.4 → 40.9 wins.",
    "2027 1st (OKC) (you get): in the lottery 100%, #1 6% → 7%, about 7.8 on average.",
  ]);
});

describe("many ideas against one season (finishReplayer, the nightly ideas)", () => {
  const p = (id: string, perGame: number): FinishPlayer => ({ id, positions: ["G", "F", "C"], perGame, pPlay: 1, nbaTeam: "BOS", status: "active" });
  const days = ["2026-12-02"];
  const rosters: Record<string, FinishPlayer[]> = Object.fromEntries(ids.map((t) => [t.id, Array.from({ length: 6 }, (_, k) => p(`${t.id}-${k}`, 20))]));
  rosters[HAWKS]!.push(p("vet", 50));
  const CHA = ids.find((t) => t.name === "Charlotte Hornets")!.id;
  const inputs = {
    standings: ids.map((t) => ({ teamId: t.id, name: t.name, wins: 20, losses: 23, ties: 0, pointsFor: 5000 })),
    rosters,
    ratios: Object.fromEntries(ids.map((t) => [t.id, 1])),
    periods: Array.from({ length: 12 }, (_, i) => ({ period: 24 + i, dates: days })),
    playing: { "2026-12-02": ["BOS"] },
    mu: {},
  };
  const r = finishReplayer({ inputs, ruleset, c: 0.28, tau: 0, sims: 800, seed: 9 });

  it("plays the season once and gives it back for a trade of picks only", () => {
    expect(r.after({ a: HAWKS, b: CHA, aGives: ["pick:2027|2|ATL"], bGives: [] })).toBe(r.before);
  });
  it("plays each trade on the same draws: selling the vet costs wins and the buyer gains them", () => {
    const after = r.after({ a: HAWKS, b: CHA, aGives: ["vet"], bGives: [] });
    const w = (x: typeof after, id: string) => x.teams.find((t) => t.teamId === id)!.expectedWins;
    expect(w(after, HAWKS)).toBeLessThan(w(r.before, HAWKS) - 1);
    expect(w(after, CHA)).toBeGreaterThan(w(r.before, CHA) + 1);
  });
});

it("reads an idea's pick id and words its lottery effect on one line", () => {
  expect(parseIdeaPick("pick:2027|1|OKC")).toEqual({ year: 2027, round: 1, from: "OKC" });
  expect(parseIdeaPick("05uj1")).toBeUndefined();
  const line = lotteryIdeaLine(
    {
      sims: 2000,
      teams: [
        { teamId: "atl", name: "Atlanta Hawks", me: true, wins: [24.7, 22.6], playoffs: [0.007, 0.001], playIn: [0.128, 0.029], threeBalls: [0.8, 0.78], bottomThree: [0.067, 0.191], firstPick: [0.076, 0.075] },
        { teamId: "ind", name: "Indiana Pacers", me: false, wins: [39.4, 40.9], playoffs: [0.651, 0.747], playIn: [0.9, 0.84], threeBalls: [0, 0], bottomThree: [0, 0], firstPick: [0.026, 0.02] },
      ],
      picks: [
        { label: "2027 1st (ATL)", side: "yours", fromName: "Atlanta Hawks", inLottery: [1, 1], firstPick: [0.076, 0.075], avgSlot: [7.7, 7.6] },
        { label: "2027 1st (OKC)", side: "you get", fromName: "Oklahoma City Thunder", inLottery: [1, 1], firstPick: [0.064, 0.066], avgSlot: [7.9, 7.8] },
      ],
    },
    "Indiana",
  );
  expect(line).toBe("you 24.7 → 22.6 wins, play-in 13% → 3%, bottom 3 7% → 19%, #1 pick 8% · Indiana playoffs 65% → 75% · 2027 1st (OKC) (you get) #1 6% → 7%");
});

describe("tied games and the paired comparison (audit B-47)", () => {
  const league = (mu: (i: number, p: number) => number): FinishTeam[] =>
    ids.map((t, i) => ({ teamId: t.id, name: t.name, wins: 10 + (i % 7), losses: 12 - (i % 5), ties: 0, pointsFor: 4000 + i * 37, mu: Array.from({ length: 12 }, (_, p) => mu(i, p)) }));
  const normal = (i: number, p: number) => 180 + ((i * 13 + p * 7) % 60);
  const digest = async (r: unknown) => (await import("node:crypto")).createHash("sha256").update(JSON.stringify(r)).digest("hex");

  it("a season with no tied game gives exactly the numbers it gave before the fix", async () => {
    // Digests recorded from the code before the change (commit 0f55c9a), same inputs.
    const plain = simulateFinish({ teams: league(normal), c: 0.18, tau: 0.08, sims: 400, seed: 20261217 });
    expect(await digest(plain)).toBe("f46f52756e0c20e85e44feced10af2bc69156eed1e7d30e8780a278c6165bd4b");
    const watched = simulateFinish({ teams: league(normal), c: 0.18, tau: 0.08, sims: 400, seed: 20261217, watch: { teamId: ids[0]!.id, opponentId: ids[1]!.id, period: 0 } });
    expect(await digest(watched)).toBe("757e0983114e5daaa8053a0e48dc5c3816e1a7e9ec11ddce4cd0e8430aa3bc35");
  });

  it("stays reproducible per seed with tied games in it", () => {
    const zeros = (i: number, p: number) => (i === 3 || i === 4 ? 0 : normal(i, p));
    const a = simulateFinish({ teams: league(zeros), c: 0.18, tau: 0.08, sims: 300, seed: 9 });
    const b = simulateFinish({ teams: league(zeros), c: 0.18, tau: 0.08, sims: 300, seed: 9 });
    expect(b).toEqual(a);
    expect(simulateFinish({ teams: league(zeros), c: 0.18, tau: 0.08, sims: 300, seed: 10 })).not.toEqual(a);
    // The coin is fair enough: two teams that only ever tie each other split those games.
    const [t3, t4] = [a.teams.find((t) => t.teamId === ids[3]!.id)!, a.teams.find((t) => t.teamId === ids[4]!.id)!];
    expect(Math.abs(t3.expectedWins - t4.expectedWins)).toBeLessThan(1.5);
  });

  it("a tie in one season and not in the other leaves every other team's draws the same", () => {
    // Teams 3 and 4 score 0 every period, so they tie whenever they meet. In the second season team 3 scores a hair
    // above 0: it now beats team 4 outright and still loses to everyone else, so no game between any other two teams,
    // and no game of theirs against 3 or 4, has a different result unless the random stream has slipped.
    const before = simulateFinish({ teams: league((i, p) => (i === 3 || i === 4 ? 0 : normal(i, p))), c: 0.18, tau: 0.08, sims: 600, seed: 31 });
    const after = simulateFinish({ teams: league((i, p) => (i === 4 ? 0 : i === 3 ? 1e-6 : normal(i, p))), c: 0.18, tau: 0.08, sims: 600, seed: 31 });
    const others = (r: typeof before) => r.teams.filter((t) => t.teamId !== ids[3]!.id && t.teamId !== ids[4]!.id).map((t) => ({ id: t.teamId, wins: t.expectedWins, losses: t.expectedLosses }));
    expect(others(after)).toEqual(others(before));
    // And the two seasons do differ where they should: team 3 wins the games it used to split.
    const w = (r: typeof before, i: number) => r.teams.find((t) => t.teamId === ids[i]!.id)!.expectedWins;
    expect(w(after, 3)).toBeGreaterThan(w(before, 3));
    expect(w(after, 4)).toBeLessThan(w(before, 4));
  });
});
