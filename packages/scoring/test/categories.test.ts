import { describe, expect, it } from "vitest";
import { type CategoryScoring, type PointsScoring } from "@fa/rules";
import { addStatLines, categoryValue, compareCategories, rotoPoints, scorePoints } from "../src/index";

const src = { source: "test" };
const cats: CategoryScoring = {
  kind: "categories",
  format: "h2h-each-category",
  categories: [
    { id: "hr", stat: "b_hr", higherIsBetter: true, source: src },
    { id: "nsb", stat: "nsb", higherIsBetter: true, sumOf: [{ stat: "b_sb", sign: 1 }, { stat: "b_cs", sign: -1 }], source: src },
    { id: "obp", stat: "obp", higherIsBetter: true, ratioOf: { num: ["b_h", "b_bb", "b_hbp"], den: ["b_ab", "b_bb", "b_hbp", "b_sf"] }, source: src },
    { id: "slg", stat: "slg", higherIsBetter: true, ratioOf: { num: "b_tb", den: "b_ab" }, source: src },
    { id: "era", stat: "era", higherIsBetter: false, ratioOf: { num: "p_er", den: "p_outs", scale: 27 }, qualifier: { stat: "p_outs", atLeast: 60, effect: "lose" }, source: src },
    { id: "whip", stat: "whip", higherIsBetter: false, ratioOf: { num: ["p_h", "p_bb"], den: "p_outs", scale: 3 }, qualifier: { stat: "p_outs", atLeast: 60, effect: "void" }, source: src },
  ],
};

/** Total bases as @fa/ingest withDerivedMlbStats adds them (tested there). */
const withDerivedMlbStats = (x: Record<string, number>) => ({ ...x, b_tb: (x.b_1b ?? 0) + 2 * (x.b_2b ?? 0) + 3 * (x.b_3b ?? 0) + 4 * (x.b_hr ?? 0) });

describe("category leagues", () => {
  const hitterA = withDerivedMlbStats({ b_ab: 20, b_h: 6, b_1b: 3, b_2b: 1, b_3b: 0, b_hr: 2, b_bb: 3, b_hbp: 1, b_sf: 1, b_sb: 2, b_cs: 1 });
  const hitterB = withDerivedMlbStats({ b_ab: 25, b_h: 5, b_1b: 4, b_2b: 0, b_3b: 0, b_hr: 1, b_bb: 1, b_hbp: 0, b_sf: 0, b_sb: 3, b_cs: 0 });

  it("values ratios with their scale, signed sums, derived total bases", () => {
    const pitcher = { p_outs: 63, p_er: 7, p_h: 18, p_bb: 5 };
    expect(categoryValue(cats.categories[4]!, pitcher).value).toBeCloseTo(3.0);
    expect(categoryValue(cats.categories[5]!, pitcher).value).toBeCloseTo(23 / 21);
    expect(categoryValue(cats.categories[1]!, hitterA).value).toBe(1);
    expect(categoryValue(cats.categories[2]!, hitterA).value).toBeCloseTo(10 / 25);
    expect(hitterA.b_tb).toBe(3 + 2 + 8);
    expect(categoryValue(cats.categories[3]!, hitterA).value).toBeCloseTo(13 / 20);
  });

  it("a head-to-head matchup: an innings minimum loses ERA and voids WHIP", () => {
    const mine = addStatLines([hitterA, { p_outs: 30, p_er: 1, p_h: 4, p_bb: 1 }]);
    const theirs = addStatLines([hitterB, { p_outs: 70, p_er: 12, p_h: 25, p_bb: 9 }]);
    const r = compareCategories(cats, mine, theirs);
    expect(Object.fromEntries(r.results.map((x) => [x.id, x.outcome]))).toEqual({ hr: "win", nsb: "loss", obp: "win", slg: "win", era: "loss", whip: "void" });
    expect([r.wins, r.losses, r.ties]).toEqual([3, 2, 0]);
  });

  it("rotisserie points share ties and rank the unqualified last", () => {
    const pts = rotoPoints({ ...cats, format: "rotisserie", categories: [cats.categories[0]!, cats.categories[4]!] }, {
      a: { b_hr: 10, p_outs: 100, p_er: 10 },
      b: { b_hr: 10, p_outs: 100, p_er: 20 },
      c: { b_hr: 5, p_outs: 10, p_er: 0 },
    });
    expect(pts.a!.byCategory).toEqual({ hr: 2.5, era: 3 });
    expect(pts.b!.byCategory).toEqual({ hr: 2.5, era: 2 });
    expect(pts.c!.byCategory).toEqual({ hr: 1, era: 1 });
  });
});

describe("points rules for any player", () => {
  it("\"*\" scores whatever the line holds: a two-way player gets both", () => {
    const scoring: PointsScoring = {
      kind: "points",
      decimals: 1,
      rules: [
        { id: "hr", stat: "b_hr", points: 4, appliesTo: ["*"], source: src },
        { id: "k", stat: "p_so", points: 1, appliesTo: ["*"], source: src },
        { id: "out", stat: "p_outs", points: 1, appliesTo: ["SP", "RP"], source: src },
      ],
      brackets: [],
      bonuses: [],
    };
    const r = scorePoints(scoring, "UT", { b_hr: 1, p_so: 8, p_outs: 18 });
    expect(r.total).toBe(12);
    expect(r.positionUnknown).toBeUndefined();
  });
});
