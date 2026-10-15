/**
 * The later-week rank (docs/MODEL.md → "The later-week rank — deep dive (round 2 item 10)"): the three candidate rules,
 * and the hook in `makeForecaster`, which may move only the mean of the weeks after this one.
 */
import { describe, expect, it } from "vitest";
import type { FantasyPosition } from "@fa/players";
import { type RankPage, laterRanks, makeForecaster, restOfSeason } from "../src/index";
import { regressionInput } from "./regression-input";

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
