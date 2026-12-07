import { describe, expect, it } from "vitest";
import { collegeSeasons, numberSeasons, pickByGroups, prospectFeatures, ridge, rmseDiffSe, rankCorrelation, qualifies } from "../src/prospect";

describe("the prospect study's helpers (docs/PROSPECT-RATING.md)", () => {
  it("ridge with no penalty is least squares, and a penalty shrinks only the penalized columns", () => {
    const X = [1, 2, 3, 4, 5].map((x) => [1, x]);
    const y = [3, 5, 7, 9, 11];
    const ols = ridge(X, y, 0, [0, 0]);
    expect(ols[0]).toBeCloseTo(1, 6);
    expect(ols[1]).toBeCloseTo(2, 6);
    const shrunk = ridge(X, y, 10, [0, 1]);
    expect(Math.abs(shrunk[1]!)).toBeLessThan(2);
  });

  it("picks the candidate with the least leave-one-group-out error", () => {
    const rows = [1, 2, 3, 4, 5, 6].map((x) => ({ g: x % 3, x, y: 2 * x }));
    const { best } = pickByGroups([0, 1, 2], rows, (r) => r.g, (c, _tr, te) => te.map((r) => c * r.x), (r) => r.y);
    expect(best).toBe(2);
  });

  it("ranks: the rank correlation is 1 for any increasing map, -1 reversed", () => {
    expect(rankCorrelation([1, 2, 3, 4], [10, 20, 30, 400])).toBeCloseTo(1, 9);
    expect(rankCorrelation([1, 2, 3, 4], [4, 3, 2, 1])).toBeCloseTo(-1, 9);
  });

  it("gives a reproducible, positive bootstrap SE", () => {
    const a = [1, -2, 3, -1, 2, 0.5, -0.5, 1.5];
    const b = a.map((x) => x * 1.3);
    const s = rmseDiffSe(a, b, 7, 200);
    expect(s).toBeGreaterThan(0);
    expect(rmseDiffSe(a, b, 7, 200)).toBe(s);
  });

  it("sums a college season from box rows, skips did-not-play, and numbers seasons", () => {
    const row = (game: string, id: string, min: number, pts: number, extra: Record<string, unknown> = {}) => ({ game_id: game, athlete_id: id, athlete_display_name: id, team_id: "T", minutes: min, points: pts, rebounds: 4, assists: 2, steals: 1, blocks: 0, turnovers: 1, field_goals_attempted: 10, three_point_field_goals_attempted: 3, free_throws_attempted: 4, did_not_play: false, team_score: 70, opponent_team_score: 60, ...extra });
    const rows = Array.from({ length: 12 }, (_, g) => row(`g${g}`, "p1", 20, 10)).concat([row("g0", "p2", 0, 0, { did_not_play: true })]);
    const s2009 = collegeSeasons(rows, 2009);
    const s2010 = collegeSeasons(rows, 2010);
    expect(s2009).toHaveLength(1);
    const p = s2009[0]!;
    expect(p).toMatchObject({ games: 12, min: 240, pts: 120, teamMargin: 10 });
    expect(qualifies(p)).toBe(true);
    numberSeasons(new Map([[2009, s2009], [2010, s2010]]));
    expect(s2010[0]!.seasonsSoFar).toBe(2);
    const f = prospectFeatures(p);
    expect(f[0]).toBeCloseTo(20, 9); // 10 points in 20 minutes = 20 per 40
    expect(f[7]).toBeCloseTo(10 / (2 * (10 + 0.44 * 4)), 9);
  });
});
