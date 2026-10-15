/**
 * The later-week rank (docs/MODEL.md → "The later-week rank — deep dive (round 2 item 10)"): the three candidate rules,
 * and the hook in `makeForecaster`, which may move only the mean of the weeks after this one.
 */
import { describe, expect, it } from "vitest";
import type { FantasyPosition } from "@fa/players";
import { type RankPage, laterRanks, makeForecaster, planWeek, restOfSeason } from "../src/index";
import { regressionInput, regressionNumbers } from "./regression-input";

const page = (rows: Array<[string, FantasyPosition, number]>): RankPage => new Map(rows.map(([id, position, ecr]) => [id, { position, ecr }]));

describe("laterRanks", () => {
  it("median4: the median of the last ranks on up to 6 pages where he is ranked, at most 4 of them", () => {
    const thisWeek = page([["a", "WR", 49], ["b", "WR", 12]]);
    const earlier = [
      page([["a", "WR", 10], ["b", "WR", 14], ["c", "WR", 30]]),
      page([["a", "WR", 12]]),
      page([["a", "WR", 9], ["c", "WR", 34]]),
      page([["a", "WR", 80]]),
      page([]),
      page([["d", "RB", 5]]),
    ];
    const m = laterRanks("median4", { thisWeek, earlier });
    expect(m.get("a")).toBe(11); // 49, 10, 12, 9 -> median of four (the 80 is a fifth rank, not read)
    expect(m.get("b")).toBe(13); // 12, 14
    expect(m.get("c")).toBe(32); // off this week's page (a bye): 30, 34
    expect(m.has("d")).toBe(false); // the seventh page is past the window
  });
  it("median4 keeps the ranks at his own position (the most recent page's): a WR-page rank of a back is skipped", () => {
    const m = laterRanks("median4", { thisWeek: page([["z", "RB", 40]]), earlier: [page([["z", "RB", 44]]), page([["z", "WR", 160]])] });
    expect(m.get("z")).toBe(42);
  });

  it("ros: the rest-of-season positional rank as it is; ros-order: that order on the weekly scale", () => {
    const thisWeek = page([["a", "RB", 1], ["b", "RB", 2], ["c", "RB", 3], ["q", "QB", 1]]);
    // The ROS page also lists an injured back (x) and a bye-week back (y) the weekly page leaves out.
    const ros = page([["x", "RB", 1], ["a", "RB", 2], ["y", "RB", 3], ["c", "RB", 4], ["b", "RB", 5], ["q", "QB", 2]]);
    expect(Object.fromEntries(laterRanks("ros", { thisWeek, earlier: [], ros }))).toEqual({ x: 1, a: 2, y: 3, c: 4, b: 5, q: 2 });
    const o = laterRanks("ros-order", { thisWeek, earlier: [], ros });
    // Only players on both pages count as "better": a and c and b keep 1, 2, 3 in ROS order; x and y slot in by ROS order.
    expect(Object.fromEntries(o)).toEqual({ x: 1, a: 1, y: 2, c: 2, b: 3, q: 1 });
    expect(() => laterRanks("ros", { thisWeek, earlier: [] })).toThrow(/rest-of-season page/);
  });
});

describe("the later-week rank hook", () => {
  const input = regressionInput();
  const player = [...input.rosters.values()].flat().find((p) => p.position === "WR" && !p.status)!;
  const week = input.period.week!;

  it("absent: every forecast is the live rule's", () => {
    const a = makeForecaster(input).forecastFor(player, week + 2);
    const b = makeForecaster({ ...input, laterRank: new Map() }).forecastFor(player, week + 2);
    expect(b).toEqual(a);
    expect(a.laterRank).toBeUndefined();
  });

  it("moves the later weeks' mean only: this week, P(play) and the tier keep the live rank", () => {
    const base = makeForecaster(input);
    const hooked = makeForecaster({ ...input, laterRank: new Map([[player.id, 1]]) });
    expect(hooked.forecastFor(player, week)).toEqual(base.forecastFor(player, week));
    const later = hooked.forecastFor(player, week + 2);
    const live = base.forecastFor(player, week + 2);
    expect(later.laterRank).toBe(1);
    expect(later.rank).toBe(live.rank);
    expect(later.pPlay).toBe(live.pPlay);
    expect(later.pPlaySim).toBe(live.pPlaySim);
    expect(later.meanIfPlays).toBeGreaterThan(live.meanIfPlays);
    const ros = restOfSeason({ ...input, laterRank: new Map([[player.id, 1]]) }).players.get(player.id)!;
    const ros0 = restOfSeason(input).players.get(player.id)!;
    expect(ros.weekly[0]).toBe(ros0.weekly[0]);
    expect(ros.pPlay).toEqual(ros0.pPlay);
    expect(ros.total).toBeGreaterThan(ros0.total);
  });
});

describe("the live rule (fit.laterRank) on the plan's inputs", () => {
  const base = regressionInput();
  const on = { ...base.fit, laterRank: { rule: "ros-order" as const } };
  const wr2 = [...base.rosters.values()].flat().find((p) => p.id === "wr2")!; // Garrett Wilson: Out this week, WR10
  const kicker = [...base.rosters.values()].flat().find((p) => p.id === "k1")!;
  const rosRow = (name: string, position: FantasyPosition, team: string, ecr: number, scrapeDate = "2026-10-09") => ({ scrapeDate, fantasyprosId: "", name, position, team: team as never, ecr });
  // The ROS page orders Garrett Wilson first among the WRs (he is Out this week, WR10 on the weekly page).
  const ros = (scrapeDate?: string) => [
    rosRow("Garrett Wilson", "WR", "NYJ", 1, scrapeDate), rosRow("Amon-Ra St. Brown", "WR", "DET", 2, scrapeDate), rosRow("Puka Nacua", "WR", "LA", 3, scrapeDate),
    rosRow("Tyreek Hill", "WR", "MIA", 4, scrapeDate), rosRow("Tyler Bass", "K", "BUF", 1, scrapeDate),
  ];
  const week = base.period.week!;

  it("is off without the fit's field: no later-week rank, no note", () => {
    const fc = makeForecaster({ ...base, rosEcr: ros() });
    expect(fc.laterRankActive).toBe(false);
    expect(fc.notes.some((n) => n.startsWith("Later weeks"))).toBe(false);
  });

  it("with a current page: the later weeks of QB-TE take the ROS order on the weekly scale, this week and K/DEF untouched", () => {
    const fc = makeForecaster({ ...base, fit: on, rosEcr: ros() });
    const off = makeForecaster(base);
    expect(fc.laterRankActive).toBe(true);
    expect(fc.notes.some((n) => n.startsWith("Later weeks use FantasyPros' rest-of-season order"))).toBe(true);
    expect(fc.forecastFor(wr2, week + 1).laterRank).toBe(1);
    expect(fc.forecastFor(wr2, week + 1).meanIfPlays).toBeGreaterThan(off.forecastFor(wr2, week + 1).meanIfPlays);
    expect(fc.forecastFor(wr2, week)).toEqual(off.forecastFor(wr2, week));
    expect(fc.forecastFor(kicker, week + 1).laterRank).toBeUndefined();
  });

  it("with a lagged page (scraped before the last completed week's games) or none: the later weeks keep this week's rank, with a note", () => {
    const after = new Date("2026-10-19T12:00:00Z"); // week 6's games are over; a page scraped Oct 16 predates them
    const lagged = makeForecaster({ ...base, now: after, fit: on, rosEcr: ros("2026-10-16") });
    expect(lagged.laterRankActive).toBe(false);
    expect(lagged.notes.some((n) => /predates week 6's games/.test(n))).toBe(true);
    expect(makeForecaster({ ...base, now: after, fit: on, rosEcr: ros("2026-10-20") }).laterRankActive).toBe(true);
    const none = makeForecaster({ ...base, fit: on });
    expect(none.laterRankActive).toBe(false);
    expect(none.notes.some((n) => /no FantasyPros rest-of-season page/.test(n))).toBe(true);
  });

  it("keeps this week's lineup, totals, win probability and forecasts on the golden with the rule on", () => {
    const off = regressionNumbers();
    const live = regressionNumbers({ ...base, fit: on, rosEcr: ros() });
    for (const k of ["lineup", "myTotal", "winProbability", "forecasts"] as const) expect(live[k]).toEqual(off[k]);
    expect(live.restOfSeason).not.toEqual(off.restOfSeason);
  });

  it("protects a player valuable under this week's rank even when the later-week rank would not (Kyle: either rule)", () => {
    // Stafford, a bench QB, sunk for the later weeks; a 60-point margin puts him over the bar on this week's rank only.
    const strict = { ...base, preferences: { valuableMargin: 60 } };
    const plan = planWeek({ ...strict, laterRank: new Map([["qb2", 200]]) });
    expect(plan.valuable?.find((v) => v.id === "qb2")?.reason).toMatch(/on this week's rank; protected under either rule/);
    const live = planWeek(strict).valuable?.find((v) => v.id === "qb2");
    expect(live).toBeDefined();
    expect(live!.reason).not.toMatch(/either rule/);
  });
});
