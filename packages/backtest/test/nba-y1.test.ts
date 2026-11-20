import type { DynastySeason, StartFeatures } from "@fa/models";
import { describe, expect, it } from "vitest";
import { type StartSample, type Y1Row, type Y1Sample, Y1_PATHS, buildY1Samples, compareY1, eraAvailability, evaluateY1, fitY1, jackknife, predictY1, rosterableSlice, seasonParts, wls, y1Decision, y1Rows } from "../src";

/** A season of the given lines (games, points); length 82. */
function season(year: number, lines: Array<[string, number, number]>): DynastySeason {
  return { season: year, length: 82, lines: new Map(lines.map(([id, games, points]) => [id, { athleteId: id, name: id, games, points, scaled: points }])) };
}

/** A synthetic Y1 sample: everything known, outcomes given, a start with a game at every checkpoint. */
function sample(id: string, origin: number, p: number, age: number, outcomes: Array<number | undefined>, avail = 0.8): Y1Sample {
  const start: Record<number, StartFeatures> = Object.fromEntries([5, 10, 20, 41, 60].map((n) => [n, { n, g: Math.max(1, Math.round(n * avail)), rate: p / avail, avail }]));
  return {
    athleteId: id,
    name: id,
    origin,
    features: { p0: p, p1: p, p2: p, rate: p / avail, age },
    outcomes,
    start,
    avail: [avail, avail, avail],
    rate: [p / avail, p / avail, p / avail],
    outAvail: outcomes.map((o) => (o === undefined ? undefined : avail)),
    outRate: outcomes.map((o) => (o === undefined ? undefined : o / avail)),
    era: 0.78,
  };
}

/** A small population whose outcomes are a fixed fraction of the origin level, per season of origin. */
function population(origins: number[], factor: (origin: number) => number, last = 2026): Y1Sample[] {
  const out: Y1Sample[] = [];
  let i = 0;
  for (const o of origins)
    for (let j = 0; j < 40; j++) {
      const p = 400 + 40 * j + (i++ % 7) * 11;
      const age = 21 + (j % 15);
      out.push(sample(`p${j}`, o, p, age, Array.from({ length: 5 }, (_, k) => (o + k + 1 <= last ? p * factor(o) * (1 - 0.02 * (age - 27) * (k + 1) * 0.1) : undefined))));
    }
  return out;
}

describe("Y1's two parts", () => {
  it("splits a season into availability × per-game rate, P = A × R", () => {
    const s = season(2020, [["a", 41, 1500]]);
    const parts = seasonParts(s, "a");
    expect(parts.avail).toBeCloseTo(0.5, 12);
    expect(parts.rate).toBeCloseTo(3000, 12);
    expect(parts.avail * parts.rate).toBeCloseTo(s.lines.get("a")!.scaled, 9);
    expect(seasonParts(s, "missing")).toEqual({ avail: 0, rate: 0 });
    expect(seasonParts(undefined, "a")).toEqual({ avail: 0, rate: 0 });
  });

  it("reads the era's availability as the audit did: the top players' availability weighted by per-game rate", () => {
    // a: 82 games at 3000 (rate 36.6/g, A 1); b: 41 games at 2000 (rate 48.8/g, A 0.5); c is outside the top 2.
    const s = season(2020, [["a", 82, 3000], ["b", 41, 2000], ["c", 10, 100]]);
    const ra = 3000 / 82;
    const rb = 2000 / 41;
    expect(eraAvailability(s, 2)).toBeCloseTo((1 * ra + 0.5 * rb) / (ra + rb), 12);
    expect(eraAvailability(s, 2)).toBeCloseTo(5000 / (82 * ra + 82 * rb), 12);
  });

  it("builds the samples' history and outcome parts from the season lines", () => {
    const seasons = new Map([2018, 2019, 2020, 2021].map((y) => [y, season(y, [["a", 82 - (y - 2018) * 10, 2000]])]));
    const base: StartSample = { ...sample("a", 2020, 0, 27, [undefined]), features: { p0: 2000, p1: 2000, p2: 2000, rate: 0, age: 27 }, outcomes: [2000, undefined, undefined, undefined, undefined] };
    const [y] = buildY1Samples([base], seasons);
    expect(y!.avail.map((a) => a * 82)).toEqual([62, 72, 82]);
    expect(y!.outAvail[0]! * 82).toBeCloseTo(52, 9);
    expect(y!.outRate[1]).toBeUndefined();
  });

  it("weights the rate part by availability (a weight of 0 drops the row)", () => {
    const X = [[1], [1], [1]];
    expect(wls(X, [10, 20, 1000], [1, 1, 0])[0]).toBeCloseTo(15, 6);
    expect(wls(X, [10, 20, 30], [1, 2, 1])[0]).toBeCloseTo(20, 6);
  });
});

describe("Y1's rolling fits", () => {
  it("never sees an outcome after the fit's season", () => {
    const pop = population([2008, 2009, 2010, 2011, 2012, 2013], () => 1);
    const slice = rosterableSlice(pop);
    const a = fitY1(pop, 2012, slice);
    // The same population with every outcome after 2012 blown up gives the same fit at 2012.
    const blown = pop.map((s) => ({ ...s, outcomes: s.outcomes.map((o, i) => (o !== undefined && s.origin + i + 1 > 2012 ? o * 50 : o)) }));
    const b = fitY1(blown, 2012, rosterableSlice(blown));
    for (const [k, coef] of a.base) expect(b.base.get(k)).toEqual(coef);
    for (const [k, r] of a.ratio) expect(b.ratio.get(k)).toBe(r);
  });

  it("L1's ratio is realized ÷ fitted over the newest W outcome seasons of the slice", () => {
    // Outcomes are the level × 1 through origin 2010, then × 0.8: the newest seasons run 20% below an all-years fit.
    const pop = population([2006, 2007, 2008, 2009, 2010, 2011, 2012, 2013], (o) => (o <= 2010 ? 1 : 0.8));
    const slice = rosterableSlice(pop);
    const fit = fitY1(pop, 2013, slice, [1, 5]);
    const r1 = fit.ratio.get("A|1|1")!;
    expect(r1).toBeLessThan(1);
    expect(r1).toBeLessThan(fit.ratio.get("A|1|5")!);
    // The base fit runs high on 2013's k = 1 pairs, and L1 at W = 1 corrects most of it.
    const s = pop.find((x) => x.origin === 2012 && slice.has(x))!;
    const base = predictY1(fit, s, "A", 1, { method: "base" });
    expect(predictY1(fit, s, "A", 1, { method: "L1", W: 1 })).toBeCloseTo(base * r1, 9);
  });

  it("predicts with every candidate on every path and floors the parts at 0", () => {
    const pop = population([2006, 2007, 2008, 2009, 2010, 2011, 2012], () => 1);
    const fit = fitY1(pop, 2012, rosterableSlice(pop), [3]);
    const s = pop.find((x) => x.origin === 2010)!;
    for (const path of Y1_PATHS)
      for (const method of ["base", "L1", "L2", "L3"] as const) {
        const v = predictY1(fit, s, path, path === "A" ? 1 : 2, { method, W: 3 });
        expect(Number.isFinite(v) && v >= 0).toBe(true);
      }
    // No pairs for k = 5 at a fit with only one season of history: NaN, never a guess.
    expect(predictY1(fitY1(pop.filter((x) => x.origin === 2006), 2007, new Set()), s, "A", 5, { method: "base" })).toBeNaN();
  });
});

describe("Y1's scoring and gates", () => {
  const rows = (pred: (o: number, k: number, i: number) => number, origins = [2018, 2019, 2020, 2021]): Y1Row[] =>
    origins.flatMap((o) =>
      Array.from({ length: 20 }, (_, i) => {
        const s = sample(`q${i}`, o, 1000 + 50 * i, 22 + (i % 14), [1000, 1000, 1000, 1000, 1000]);
        return [1, 2, 3, 4, 5].map((k) => ({ s, k, pred: pred(o, k, i), actual: 900 + 10 * i + 5 * k, inSlice: true }));
      }).flat(),
    );

  it("measures the window level with weights 0.9^(k−1), a jackknife SE over origins and per-origin levels", () => {
    const e = evaluateY1(rows((_o, _k, i) => 1.1 * (900 + 10 * i)), "A", "x", 2026);
    expect(e.byK).toHaveLength(5);
    expect(e.windowLevel).toBeGreaterThan(0.05);
    expect(e.windowLevelSe).toBeGreaterThanOrEqual(0);
    expect(e.levelByOrigin.map((x) => x.origin)).toEqual([2018, 2019, 2020, 2021]);
    expect(e.dvByOrigin).toHaveLength(4);
    expect(e.agePairs).toBeDefined();
  });

  it("jackknifes a mean to its usual SE", () => {
    const xs = new Map([[1, 1], [2, 2], [3, 3], [4, 6]]);
    const mean = (drop?: number) => {
      const v = [...xs].filter(([o]) => o !== drop).map(([, x]) => x);
      return v.reduce((a, b) => a + b, 0) / v.length;
    };
    const sd = Math.sqrt([1, 2, 3, 6].reduce((a, v) => a + (v - 3) ** 2, 0) / 3);
    expect(jackknife([1, 2, 3, 4], mean).se).toBeCloseTo(sd / 2, 9);
  });

  it("passes a candidate that fixes the level without losing accuracy or rank, and fails one that does not", () => {
    const truth = (_o: number, k: number, i: number) => 900 + 10 * i + 5 * k;
    const high = rows((o, k, i) => 1.1 * truth(o, k, i) + ((o * 7 + i * 3) % 5));
    const right = rows((o, k, i) => truth(o, k, i) + ((o * 7 + i * 3) % 5));
    const stillHigh = rows((o, k, i) => 1.05 * truth(o, k, i) + ((o * 7 + i * 3) % 5));
    const paths = ["A", 5] as const;
    const good = y1Decision(paths.map((p) => compareY1(high, right, p, "fix", 2026)));
    expect(good).toMatchObject({ p0: true, p1: true, g1: true, g2: true, ships: true });
    const bad = y1Decision(paths.map((p) => compareY1(high, stillHigh, p, "half", 2026)));
    expect(bad.p1).toBe(false);
    expect(bad.ships).toBe(false);
    // Nothing to fix: the baseline already within 3% fails P0.
    expect(y1Decision(paths.map((p) => compareY1(right, right, p, "same", 2026))).p0).toBe(false);
  });

  it("scores only pairs within the range, each with the fit at its own origin", () => {
    const pop = population([2010, 2011, 2012, 2013, 2014, 2015, 2016], () => 1);
    const slice = rosterableSlice(pop);
    const seen: number[] = [];
    const r = y1Rows(pop, (o) => (seen.push(o), fitY1(pop, o, slice, [1])), { firstOrigin: 2012, lastOrigin: 2016, lastOutcome: 2017 }, "A", { method: "base" }, slice);
    expect(r.every((x) => x.s.origin + x.k <= 2017 && x.s.origin >= 2012)).toBe(true);
    expect(new Set(seen)).toEqual(new Set([2012, 2013, 2014, 2015, 2016]));
  });
});
