import { describe, expect, it } from "vitest";
import type { Plan, PlayerForecast, TradeIdeasSnapshot } from "../src";
import { describeParams, describeSchedule, dueSlot, evaluateScan, nextSlot, scanPush, scanSlots, slotTimes } from "../src/scans";

const TZ = "America/Los_Angeles";
const pt = (s: string) => new Date(`${s}-07:00`); // PDT (before Nov 1 2026)

describe("scan schedules", () => {
  it("lists a day's clock times, or every N hours inside the window", () => {
    expect(slotTimes({ days: ["Sun"], times: ["13:00", "09:30"] })).toEqual(["09:30", "13:00"]);
    expect(slotTimes({ days: ["Sun"], everyHours: 3, from: "08:00", to: "22:00" })).toEqual(["08:00", "11:00", "14:00", "17:00", "20:00"]);
  });

  it("finds the slots between two instants on the chosen days, in Pacific time", () => {
    // Thu Oct 29 2026 → Sun Nov 1 (the clock goes back at 2 AM on Nov 1).
    const slots = scanSlots({ days: ["Thu", "Sun"], times: ["09:00", "15:00"] }, pt("2026-10-29T10:00:00"), new Date("2026-11-01T23:00:00Z"), TZ);
    expect(slots.map((d) => d.toISOString())).toEqual([
      "2026-10-29T22:00:00.000Z", // Thu 15:00 PDT
      "2026-11-01T17:00:00.000Z", // Sun 09:00 PST
      "2026-11-01T23:00:00.000Z", // Sun 15:00 PST: the end is inclusive
    ]);
  });

  it("is due for the newest slot since its last run (or since it was made), once", () => {
    const scan = { schedule: { days: ["Thu" as const], times: ["09:00", "15:00"] }, lastRunAt: null, createdAt: pt("2026-10-29T08:00:00") };
    expect(dueSlot(scan, pt("2026-10-29T08:30:00"), TZ)).toBeUndefined();
    expect(dueSlot(scan, pt("2026-10-29T09:10:00"), TZ)?.toISOString()).toBe("2026-10-29T16:00:00.000Z");
    // Run at 09:10: nothing more until 15:00; a dispatcher down all afternoon runs once for the newest slot.
    expect(dueSlot({ ...scan, lastRunAt: pt("2026-10-29T09:10:00") }, pt("2026-10-29T14:59:00"), TZ)).toBeUndefined();
    expect(dueSlot({ ...scan, lastRunAt: pt("2026-10-29T09:10:00") }, pt("2026-10-29T23:00:00"), TZ)?.toISOString()).toBe("2026-10-29T22:00:00.000Z");
    // Made after today's slots: next Thursday.
    expect(dueSlot({ ...scan, createdAt: pt("2026-10-29T16:00:00") }, pt("2026-10-29T23:00:00"), TZ)).toBeUndefined();
    expect(nextSlot(scan.schedule, pt("2026-10-29T16:00:00"), TZ)?.toISOString()).toBe("2026-11-05T17:00:00.000Z");
  });

  it("describes schedules and thresholds in words", () => {
    expect(describeSchedule({ days: ["Sun", "Thu"], times: ["09:30"] })).toBe("Sun, Thu at 09:30");
    expect(describeSchedule({ days: ["Mon", "Tue", "Wed", "Thu", "Fri"], everyHours: 3, from: "08:00", to: "22:00" })).toBe("Mon-Fri every 3 h, 08:00-22:00");
    expect(describeParams("matchup-check", { below: 0.4, preview: true })).toBe("win chance under 40%; a preview each run");
    expect(describeParams("waiver-gem", { margin: 2 })).toBe("a free agent 2 or more points a week better");
  });
});

function forecast(id: string, name: string, position: PlayerForecast["position"], expected: number, extra: Partial<PlayerForecast> = {}): PlayerForecast {
  return { id, name, position, team: "BUF", status: "", onBye: false, kickoff: new Date("2026-11-01T18:00:00Z"), locked: false, pPlay: 1, pPlaySim: 1, meanIfPlays: expected, sdIfPlays: 5, expected, baseMean: expected, parts: { market: 0 }, ...extra };
}

function plan(over: Partial<Plan> = {}): Plan {
  const forecasts: Record<string, PlayerForecast> = {
    qb: forecast("qb", "Josh Allen", "QB", 22),
    wr1: forecast("wr1", "Out Receiver", "WR", 0, { status: "O", pPlay: 0 }),
    wr2: forecast("wr2", "Bye Receiver", "WR", 0, { onBye: true, pPlay: 0 }),
    wr3: forecast("wr3", "Bench Receiver", "WR", 9),
    wr4: forecast("wr4", "Played Already", "WR", 0, { status: "D", locked: true }),
    rb: forecast("rb", "Doubtful Back", "RB", 4, { status: "D", pPlay: 0.25 }),
  };
  return {
    leagueId: "hypeseason", period: { season: 2026, week: 8 }, periodKey: "2026-w08", modelVersion: "t", seed: 1, generatedAt: "2026-10-29T16:00:00Z",
    forecasts,
    previousLineup: [{ slot: "QB", playerId: "qb" }, { slot: "WR", playerId: "wr1" }, { slot: "WR", playerId: "wr2" }, { slot: "W/R", playerId: "wr4" }, { slot: "RB", playerId: "rb" }, { slot: "BN", playerId: "wr3" }],
    lineup: [{ slot: "QB", playerId: "qb" }, { slot: "WR", playerId: "wr3" }, { slot: "WR", playerId: "wr2" }, { slot: "W/R", playerId: "wr4" }, { slot: "RB", playerId: "rb" }, { slot: "BN", playerId: "wr1" }],
    changes: [], myTotal: { mean: 101.2, sd: 20, p10: 78, p50: 100, p90: 126 }, opponentTotal: { mean: 109.8, sd: 20, p10: 85, p50: 110, p90: 134 }, winProbability: 0.37,
    streaming: [{ position: "DEF", current: { id: "d1", name: "Jets D/ST", expected: 5 }, best: { id: "d2", name: "Bears D/ST", expected: 9.5 }, gain: 4.5, threshold: 1.5, recommend: true, reason: "" }],
    scratches: [], intents: [], notes: [],
    freeAgents: [{ id: "fa-rb", name: "Hot Back", position: "RB", team: "KC", week: 11, ros: 80 }, { id: "fa-wr", name: "Meh Receiver", position: "WR", team: "NO", week: 6, ros: 40 }],
    rosterValues: [{ id: "rb", name: "Doubtful Back", position: "RB", value: 50, starter: true, protected: false }, { id: "rb2", name: "Kept Back", position: "RB", value: 10, starter: false, protected: true }, { id: "wr3", name: "Bench Receiver", position: "WR", value: 45, starter: false, protected: false }],
    rosWeeksEquivalent: 10,
    tradeOffers: [{ offer: { id: "o1", otherTeam: 3, give: ["rb"], get: ["x"], names: { rb: "Doubtful Back", x: "Their Guy" } }, decision: "accept", graded: { offer: { give: ["rb"], get: ["x"] } as never, giveNames: ["Doubtful Back"], getNames: ["Their Guy"], weeks: [8, 9], notes: [], grade: { weeks: 2, mine: { perWeek: 2.4 } as never, theirs: { perWeek: -0.5 } as never, issues: [], verdict: "accept", reason: "" } } }],
    ...over,
  } as Plan;
}

const inputs = (p?: Plan, extra: Record<string, unknown> = {}) => ({ leagueId: "hypeseason", plan: p, now: new Date("2026-10-29T16:00:00Z"), tz: TZ, teamNames: { "3": "Gridiron Gang", "5": "Team Five" }, ...extra });

describe("what each scan finds", () => {
  it("starter in trouble: Out, on bye, Doubtful before kickoff (not a locked player), with the plan's swap", () => {
    const f = evaluateScan("starter-trouble", {}, inputs(plan()));
    expect(f.map((x) => x.key)).toEqual(["2026-w08|wr1|Out", "2026-w08|wr2|on bye", "2026-w08|rb|Doubtful"]);
    expect(f[0]!.title).toBe("Out Receiver is Out");
    expect(f[0]!.body).toBe("Out Receiver (WR, BUF), starting at WR, is Out; kickoff Sun 10:00 AM PT. The plan would start Bench Receiver (WR) instead (+9.0 pts projected).");
    // Still in the plan's lineup: nobody better.
    expect(f[1]!.body).toMatch(/is on bye\. The plan has nobody better to start\.$/);
    expect(f[0]!.path).toBe("/l/hypeseason/lineup");
    expect(evaluateScan("starter-trouble", {}, inputs(undefined))).toEqual([]);
  });

  it("waiver gem: the best free agent beats my weakest unprotected player there by the margin a week; K / DEF this week", () => {
    const f = evaluateScan("waiver-gem", { margin: 2 }, inputs(plan()));
    expect(f.map((x) => x.key)).toEqual(["2026-w08|fa-rb", "2026-w08|d2"]);
    expect(f[0]!.body).toBe("Hot Back (RB, KC) is worth 8.0 a week over the rest of the season, 3.0 more than Doubtful Back, your weakest RB (a starter). Add / drop is on the Lineup page.");
    expect(f[1]!.title).toBe("Waiver gem: Bears D/ST (DEF, this week)");
    // A higher bar keeps only the defense; without the plan's values, only streaming.
    expect(evaluateScan("waiver-gem", { margin: 4 }, inputs(plan())).map((x) => x.key)).toEqual(["2026-w08|d2"]);
    expect(evaluateScan("waiver-gem", { margin: 2 }, inputs(plan({ rosterValues: undefined }))).map((x) => x.key)).toEqual(["2026-w08|d2"]);
    // A position hidden from pickup suggestions is never a gem.
    expect(evaluateScan("waiver-gem", { margin: 2 }, inputs(plan({ hiddenPickupPositions: ["RB"] }))).map((x) => x.key)).toEqual(["2026-w08|d2"]);
    // A stream that would drop a protected K / DEF is never a gem (audit BUG-134).
    const guarded = plan();
    expect(evaluateScan("waiver-gem", { margin: 2 }, inputs({ ...guarded, rosterValues: [...guarded.rosterValues!, { id: "d1", name: "Jets D/ST", position: "DEF", value: 30, starter: true, protected: true }] } as Plan)).map((x) => x.key)).toEqual(["2026-w08|fa-rb"]);
  });

  it("trade watch: every offer waiting, and the best ideas worth the gain", () => {
    const snap = { periodKey: "2026-w08", ideas: [
      { team: 5, shape: "1-for-1", offer: {}, giveNames: ["A"], getNames: ["B"], grade: { mine: { perWeek: 3.1 }, theirs: { perWeek: 0.2 } } },
      { team: 5, shape: "1-for-1", offer: {}, giveNames: ["C"], getNames: ["D"], grade: { mine: { perWeek: 1.0 }, theirs: { perWeek: 0.4 } } },
    ] } as unknown as TradeIdeasSnapshot;
    const f = evaluateScan("trade-watch", { minGain: 2 }, inputs(plan(), { tradeIdeas: snap }));
    expect(f.map((x) => x.key)).toEqual(["offer|o1", "idea|2026-w08|5|A|B"]);
    expect(f[0]!.title).toBe("Trade offer from Gridiron Gang");
    expect(f[0]!.body).toBe("You give Doubtful Back, you get Their Guy: +2.4 a week for you; the plan says accept. Answer it on the Trades page.");
    expect(f[1]!.body).toBe("Give A, get B: +3.1 a week for you, +0.2 for them. 👍 or 👎 it on the Trades page.");
    // Trade ideas are read without a plan too.
    expect(evaluateScan("trade-watch", { minGain: 2 }, inputs(undefined, { tradeIdeas: snap })).map((x) => x.key)).toEqual(["idea|2026-w08|5|A|B"]);
  });

  it("matchup check: under the line once a week; a preview each day it runs", () => {
    const f = evaluateScan("matchup-check", { below: 0.4, preview: true }, inputs(plan()));
    expect(f.map((x) => x.key)).toEqual(["2026-w08|below", "2026-w08|preview|2026-10-29"]);
    expect(f[0]!.body).toBe("Week 8: 37% to win (101.2 vs 109.8 expected; your range 78-126), under your 40% line.");
    expect(evaluateScan("matchup-check", { below: 0.3 }, inputs(plan()))).toEqual([]);
    // With the run's slot: one preview per slot (two times a day, two previews).
    expect(evaluateScan("matchup-check", { preview: true }, inputs(plan(), { slot: new Date("2026-10-29T22:00:00Z") }))[0]!.key).toBe("2026-w08|preview|2026-10-29T22:00:00.000Z");
    expect(evaluateScan("matchup-check", { preview: true }, inputs(plan({ winProbability: undefined })))).toEqual([]);
  });

  it("matchup check: once a starter's game has started the pre-game win chance never alerts, and the preview says so (audit BUG-065)", () => {
    const live = plan({ matchupInProgress: { mine: 2, theirs: 1 } });
    const f = evaluateScan("matchup-check", { below: 0.4, preview: true }, inputs(live));
    expect(f.map((x) => x.key)).toEqual(["2026-w08|preview|2026-10-29"]);
    expect(f[0]!.title).toBe("Matchup preview: 37% to win (pre-game)");
    expect(f[0]!.body).toBe("Week 8: 37% to win (101.2 vs 109.8 expected; your range 78-126); pre-game projection: 3 starters' games have started and the points scored so far are not counted.");
    expect(f[0]!.details).toMatchObject({ preGame: true, startersStarted: 3 });
    expect(evaluateScan("matchup-check", { below: 0.4 }, inputs(live))).toEqual([]);
  });

  it("one push per run: the league, the kind, up to four lines", () => {
    const f = evaluateScan("starter-trouble", {}, inputs(plan()));
    const p = scanPush("HypeSeason", "starter-trouble", f);
    expect(p.title).toBe("HypeSeason: starter in trouble (3)");
    expect(p.body.split("\n")).toHaveLength(3);
    expect(p.path).toBe("/l/hypeseason/lineup");
  });
});
