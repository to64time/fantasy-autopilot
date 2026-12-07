import { describe, expect, it } from "vitest";
import { GR_STUDY, type GleagueSeason, type NbaSeasonLine, ageAt, auc, grBootstrapSe, buildGrSamples, evaluateGr, fitLogistic, pickLambda, predict, topKHits } from "../src";

const row = (season: number, id: string, over: Partial<GleagueSeason> = {}): GleagueSeason => ({
  season, athleteId: id, name: `Player ${id}`, dateOfBirth: "2000-06-01", games: 30, min: 900, pts: 450, reb: 180, ast: 90, stl: 30, blk: 15, tov: 60, fga: 360, fta: 120, ...over,
});
const nbaOf = (entries: [number, string, NbaSeasonLine][]) => {
  const m = new Map<number, Map<string, NbaSeasonLine>>();
  for (const [s, id, l] of entries) m.set(s, (m.get(s) ?? new Map()).set(id, l));
  return m;
};

describe("G League rating study (docs/GLEAGUE-RATING.md)", () => {
  it("ages on Dec 31 of the season's first year", () => {
    expect(ageAt("2000-12-31", 2020)!).toBeCloseTo(19, 2);
    expect(ageAt("bad", 2020)).toBeUndefined();
  });

  it("builds the sample with the registered rules and counts each row left out", () => {
    const rows = [
      row(2019, "1"),
      row(2019, "2", { games: 9 }),
      row(2018, "3"),
      row(2020, "4", { dateOfBirth: undefined }),
      row(2020, "5"),
      row(2021, "6", { name: "Tony Mitchell" }),
      row(2021, "7", { name: "Lonnie Walker IV" }),
    ];
    const nba = nbaOf([
      [2020, "1", { games: 45, min: 45 * 16, points: 900 }],
      [2019, "5", { games: 50, min: 50 * 20, points: 1000 }],
      [2019, "7", { games: 10, min: 100, points: 50 }],
      [2022, "7", { games: 41, min: 41 * 14.9, points: 500 }],
    ]);
    const picks = [
      { draft: 2012, overall: 37, name: "Tony Mitchell" },
      { draft: 2013, overall: 40, name: "Tony Mitchell" },
      { draft: 2018, overall: 18, name: "Lonnie Walker" },
    ];
    const { samples, counts } = buildGrSamples(rows, nba, picks);
    expect(counts).toEqual({ rows: 7, underMinGames: 1, outsideSeasons: 1, noBirthDate: 1, draftNameConflict: 1, alreadyRotation: 1, samples: 2 });
    const one = samples.find((s) => s.athleteId === "1")!;
    expect(one.hit).toBe(1);
    expect(one.points3).toBe(900);
    expect(one.drafted).toBe(0);
    expect(one.per36.pts).toBeCloseTo(18, 6);
    expect(one.ts).toBeCloseTo(450 / (2 * (360 + 0.44 * 120)), 6);
    const seven = samples.find((s) => s.athleteId === "7")!;
    expect(seven.hit).toBe(0); // 14.9 minutes a game is not a rotation season
    expect(seven.drafted).toBe(1);
    expect(seven.logSlot).toBeCloseTo(Math.log(18), 9);
    expect(seven.nbaGamesBefore).toBe(10);
  });

  it("fits a logistic regression that recovers a clear signal, and ranks by AUC", () => {
    const X: number[][] = [];
    const y: number[] = [];
    for (let i = 0; i < 200; i++) {
      const x = (i % 20) / 10 - 1;
      X.push([x]);
      y.push((i * 7919) % 100 < 50 + 40 * x ? 1 : 0);
    }
    const w = fitLogistic(X, y, 0.01);
    expect(w[1]!).toBeGreaterThan(1);
    expect(predict(w, [1])).toBeGreaterThan(predict(w, [-1]));
    expect(fitLogistic(X, y, 1000)[1]!).toBeLessThan(w[1]!);
    expect(auc([0.1, 0.4, 0.35, 0.8], [0, 0, 1, 1])).toBeCloseTo(0.75, 9);
    expect(auc([0.5, 0.5], [0, 1])).toBeCloseTo(0.5, 9);
  });

  it("runs end to end on a made-up league: deterministic, gates computed", () => {
    const rows: GleagueSeason[] = [];
    const nba: [number, string, NbaSeasonLine][] = [];
    let n = 0;
    for (const season of [...GR_STUDY.build, ...GR_STUDY.test]) {
      for (let i = 0; i < 60; i++) {
        const id = String(++n);
        const skill = ((n * 37) % 100) / 100;
        rows.push(row(season, id, { pts: 300 + 400 * skill, dateOfBirth: `${1996 + (n % 6)}-03-01` }));
        if ((n * 7919) % 100 < 100 * skill * skill) nba.push([season + 2, id, { games: 50, min: 1000, points: 800 }]);
      }
    }
    const { samples } = buildGrSamples(rows, nbaOf(nba), []);
    const a = evaluateGr(samples);
    const b = evaluateGr(samples);
    expect(a).toEqual(b);
    expect(a.test.n).toBe(120);
    expect(a.test.R.auc).toBeGreaterThan(a.test.B.auc);
    expect(GR_STUDY.lambdas).toContain(a.lambda);
    expect(pickLambda(samples.filter((s) => s.season <= 2021)).cv).toHaveLength(7);
    expect(a.test.topK).toHaveLength(2);
    expect(grBootstrapSe(samples.slice(0, 10), samples.slice(0, 10).map(() => 0.3), samples.slice(0, 10).map(() => 0.3), 50)).toBe(0);
    expect(topKHits(samples.slice(0, 3), [0.9, 0.1, 0.5], 2)).toBe(samples[0]!.hit + samples[2]!.hit);
  });
});
