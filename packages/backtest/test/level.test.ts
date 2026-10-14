import { describe, expect, it } from "vitest";
import { STARTABLE_RANK, fitSeasonLevel, seededRandom } from "@fa/models";
import type { FantasyPosition } from "@fa/players";
import { COMPOSITE, type LevelRow, type LevelSampleLike, levelGate, levelResiduals, selectLeaveOneOut, selectionScore, withSeasonLevel, withSeasonLevelByPosition } from "../src/level";

const POS: FantasyPosition[] = ["QB", "RB", "WR", "TE", "K", "DEF"];

/** A synthetic season: every position's calibrated forecast runs `bias[pos]` low, plus noise. */
function season(seed: number, weeks: number, bias: Partial<Record<FantasyPosition, number>> = {}): Array<LevelRow & { id: string }> {
  const rand = seededRandom(seed);
  const rows: Array<LevelRow & { id: string }> = [];
  for (let w = 1; w <= weeks; w++) {
    for (const p of POS) {
      const depth = STARTABLE_RANK[p] * 2;
      for (let r = 1; r <= depth; r++) {
        const meanIfPlays = Math.max(2.5, 20 - (16 * (r - 1)) / depth);
        const played = rand() > 0.1;
        const actual = played ? Math.max(0, meanIfPlays + (bias[p] ?? 0) + (rand() - 0.5) * 8) : 0;
        rows.push({ id: `${p}${r}`, week: w, position: p, rank: r, rawIfPlays: meanIfPlays, meanIfPlays, pPlay: 0.9, mean: meanIfPlays * 0.9, actual, played });
      }
    }
  }
  return rows;
}

describe("level walk: no leakage", () => {
  const spec = { form: "add" as const, priorWeeks: 2, tier: "start" as const };
  it("perturbing week W's actuals moves neither the week-W level nor the week-W forecasts; later weeks do move", () => {
    const rows = season(1, 8, { QB: 2 });
    const W = 5;
    const perturbed = rows.map((r) => (r.week === W ? { ...r, actual: r.actual + 50 } : r));
    const a = withSeasonLevel(rows, spec);
    const b = withSeasonLevel(perturbed, spec);
    for (const p of POS) for (let w = 1; w <= W; w++) expect(b.trace[p][w]).toBe(a.trace[p][w]);
    const meansA = a.rows.filter((r) => r.week <= W).map((r) => r.mean);
    const meansB = b.rows.filter((r) => r.week <= W).map((r) => r.mean);
    expect(meansB).toEqual(meansA);
    expect(b.trace.QB[W + 1]).toBeGreaterThan(a.trace.QB[W + 1]!);
    expect(b.rows.filter((r) => r.week === W + 1 && r.position === "QB")[0]!.mean).toBeGreaterThan(a.rows.filter((r) => r.week === W + 1 && r.position === "QB")[0]!.mean);
  });
  it("week 1 is always neutral and the input rows are untouched", () => {
    const rows = season(2, 4, { K: 3 });
    const before = JSON.stringify(rows);
    const add = withSeasonLevel(rows, spec);
    const mul = withSeasonLevel(rows, { ...spec, form: "mul" });
    expect(JSON.stringify(rows)).toBe(before);
    for (const p of POS) {
      expect(add.trace[p][1]).toBe(0);
      expect(mul.trace[p][1]).toBe(1);
    }
    expect(add.rows.filter((r) => r.week === 1).map((r) => r.mean)).toEqual(rows.filter((r) => r.week === 1).map((r) => r.mean));
  });
  it("the per-position (EB) walk gives the same answer as the single-spec walk when every position shares the spec", () => {
    const rows = season(3, 6, { QB: 1, WR: -1 });
    const one = withSeasonLevel(rows, spec);
    const per = withSeasonLevelByPosition(rows, Object.fromEntries(POS.map((p) => [p, spec])) as Record<FantasyPosition, typeof spec>);
    expect(per.rows.map((r) => r.mean)).toEqual(one.rows.map((r) => r.mean));
    expect(per.trace).toEqual(one.trace);
  });
});

describe("level walk: shrinkage arithmetic", () => {
  it("the week-W level equals the shrunk mean residual of the played startable samples from weeks < W", () => {
    const rows = season(4, 6, { QB: 2, K: -1 });
    const spec = { form: "add" as const, priorWeeks: 4, tier: "start" as const };
    const { trace } = withSeasonLevel(rows, spec);
    for (const W of [2, 4, 6]) {
      const earlier = rows.filter((r) => r.week < W);
      const expected = fitSeasonLevel(spec, earlier.map((r) => ({ position: r.position, rank: r.rank, projected: r.meanIfPlays, rawIfPlays: r.rawIfPlays, actual: r.actual, played: r.played })));
      for (const p of POS) expect(trace[p][W]).toBeCloseTo(expected[p], 12);
      const qb = earlier.filter((r) => r.position === "QB" && r.played && r.rank <= STARTABLE_RANK.QB && r.rawIfPlays >= 2);
      const sum = qb.reduce((a, r) => a + r.actual - r.meanIfPlays, 0);
      expect(trace.QB[W]).toBeCloseTo(sum / (qb.length + 4 * STARTABLE_RANK.QB), 12);
    }
    // k=0: the raw mean residual; a larger k pulls toward zero.
    const k0 = withSeasonLevel(rows, { ...spec, priorWeeks: 0 }).trace;
    const k16 = withSeasonLevel(rows, { ...spec, priorWeeks: 16 }).trace;
    expect(Math.abs(k16.QB[6]!)).toBeLessThan(Math.abs(trace.QB[6]!));
    expect(Math.abs(trace.QB[6]!)).toBeLessThan(Math.abs(k0.QB[6]!));
    expect(k0.QB[6]).toBeGreaterThan(1);
  });
  it("the residual sample follows the tier rule", () => {
    const rows = season(5, 3);
    const start = levelResiduals(rows, "start");
    const all = levelResiduals(rows, "all");
    expect(start.QB.length).toBeLessThan(all.QB.length);
    expect(start.QB.length).toBe(rows.filter((r) => r.position === "QB" && r.played && r.rank <= STARTABLE_RANK.QB).length);
  });
});

describe("leave-one-season-out selection", () => {
  const toy = (): LevelSampleLike[] => {
    const out: LevelSampleLike[] = [];
    const rand = seededRandom(9);
    for (const season of [2022, 2023, 2024, 2025]) {
      for (let week = 1; week <= 4; week++) {
        for (const p of POS) for (let rank = 1; rank <= 6; rank++) {
          const actual = 10 + rand() * 10;
          // "good" is 1 point closer than the base everywhere except in 2025, where "lucky" is perfect and "good" is not.
          const base = actual + 3;
          const good = season === 2025 ? actual + 2.5 : actual + 2;
          const lucky = season === 2025 ? actual : actual + 4;
          out.push({ season, week, position: p, rank, actual, played: true, pred: { base, good, lucky } });
        }
      }
    }
    return out;
  };
  it("scores by the mean over positions of the relative RMSE gain", () => {
    const rows = toy();
    const sc = selectionScore(rows.filter((r) => r.season === 2022), "base", "good");
    expect(sc.score).toBeCloseTo((3 - 2) / 3, 9);
    for (const p of POS) expect(sc.perPosition[p]).toBeCloseTo(1 / 3, 9);
  });
  it("chooses on the other seasons, so the 2025 fold cannot pick what only wins in 2025", () => {
    const rows = toy();
    const folds = selectLeaveOneOut(rows, [2022, 2023, 2024, 2025], "base", ["good", "lucky"]);
    expect(folds.map((f) => f.chosen)).toEqual(["good", "good", "good", "good"]);
    expect(folds[3]!.trainedOn).toEqual([2022, 2023, 2024]);
    expect(folds[3]!.inSample).toBe(false);
    // In-sample on 2025 alone, "lucky" would win: the flag says so.
    const single = selectLeaveOneOut(rows.filter((r) => r.season === 2025), [2025], "base", ["good", "lucky"]);
    expect(single[0]!.chosen).toBe("lucky");
    expect(single[0]!.inSample).toBe(true);
  });
  it("the gate needs L5 stability and either branch", () => {
    const metrics = (rmse: number, bias: number) => Object.fromEntries(POS.map((p) => [p, { n: 10, rmse, mae: rmse, bias }])) as Record<FantasyPosition, { n: number; rmse: number; mae: number; bias: number }>;
    const candidates = [
      { name: "LA4 add k=4", level: { form: "add" as const, priorWeeks: 4, tier: "start" as const } },
      { name: "LA0 add k=0", level: { form: "add" as const, priorWeeks: 0, tier: "start" as const } },
    ];
    const selection = (chosen: string[]) => chosen.map((c, i) => ({ heldOut: 2022 + i, trainedOn: [], chosen: c, scores: {}, inSample: false }));
    const common = {
      base: "M3", candidates, seasons: [2022, 2023, 2024, 2025], ebPriors: {},
      pooled: { M3: metrics(5, 1), [COMPOSITE]: metrics(4.9, 0.3) },
      byTier: { M3: { start: metrics(5, 1), deep: metrics(4, 1) }, [COMPOSITE]: { start: metrics(4.9, 0.3), deep: metrics(4, 0.3) } },
    };
    const wash = { [COMPOSITE]: { meanDiff: 0.02, ci90: [-0.1, 0.12] as [number, number], weeksBetter: 30, weeks: 62 } };
    const stable = selection(["LA4 add k=4", "LA4 add k=4", "LA4 add k=4", "LA4 add k=4"]);
    expect(levelGate({ ...common, selection: stable, regretVsBase: wash })).toMatchObject({ gated: true, passed: true, branch: "b" });
    const k0 = selection(["LA4 add k=4", "LA0 add k=0", "LA4 add k=4", "LA4 add k=4"]);
    expect(levelGate({ ...common, selection: k0, regretVsBase: wash }).passed).toBe(false);
    const above = { [COMPOSITE]: { meanDiff: 0.2, ci90: [0.05, 0.35] as [number, number], weeksBetter: 40, weeks: 62 } };
    expect(levelGate({ ...common, selection: stable, regretVsBase: above })).toMatchObject({ passed: true, branch: "a" });
    const tooSmall = { ...common, pooled: { M3: metrics(5, 1), [COMPOSITE]: metrics(4.99, 0.3) } };
    expect(levelGate({ ...tooSmall, selection: stable, regretVsBase: wash }).passed).toBe(false);
  });
});
