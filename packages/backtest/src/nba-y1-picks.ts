/**
 * Y1-P (docs/NBA-DYNASTY.md → Y1-P, pre-registered Nov 19 2026, before the run): the picks' level. Y1 found the veterans'
 * later seasons 8-11% above what happened, for the live refit process. Do the live pick values run high by as much? If
 * not, the trade grade tilts toward veterans over picks. A measurement, not a candidate: on rolling origins (each value
 * from the fit on the outcomes known then), the round spread values (every live league pick, nba-dynasty-v1.2), the
 * slot curve S1 (a rookie without a completed season) and the round means (R0, the mean level), against what drafts
 * 2015-2025 produced. Pure; `tools/backtest-nba-y1-picks.ts` reads the files.
 */
import type { DraftYear } from "@fa/models";
import { type DraftSample, fitDraft } from "./nba-dynasty";
import { type SixthRoster, equivalentValue, lineupGain, roundSpreadValues, rosterSeason } from "./nba-picks";
import { jackknife } from "./nba-y1";

export const Y1P_STUDY = {
  /** Test drafts (as study B): outcomes through 2026. */
  testDrafts: [2015, 2025] as [number, number],
  lastSeason: 2026,
  maxY: 5,
  decay: 0.9,
  /** Y1's baseline window levels on the test origins (docs/NBA-DYNASTY.md → Y1): the veterans' reference. */
  veterans: { A: 0.089, C5: 0.078, C10: 0.08, C20: 0.091, C41: 0.1, C60: 0.106 },
  /** The reading: a gap of more than 3 points (and 2 SEs) below the lowest veteran path is a real tilt. */
  gapBar: 0.03,
} as const;

/** The samples as known at the end of season `t`: each outcome after `t` hidden. */
export function knownAt(samples: readonly DraftSample[], t: number): DraftSample[] {
  return samples.map((s) => ({ ...s, outcomes: s.outcomes.map((o, i) => (s.draft + i + 1 <= t ? o : undefined)) }));
}

/** S1 / R0 by career year from the outcomes known at `t` (study B's fit, refit as the live one is). */
export function rollingDraftYears(samples: readonly DraftSample[], t: number, maxY: number = Y1P_STUDY.maxY): DraftYear[] {
  return fitDraft(samples, maxY, (s, y) => s.draft + y <= t);
}

export type PickMeasure = "spread" | "slot" | "roundMean";

export interface Y1PRow {
  draft: number;
  round: 1 | 2;
  y: number;
  /** The value the measure gave this pick's career year at its origin. */
  pred: number;
  actual: number;
}

const median = (xs: readonly number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const h = Math.floor(s.length / 2);
  return s.length % 2 ? s[h]! : (s[h - 1]! + s[h]!) / 2;
};

/** The typical roster's 6th-best value in career year `y` (the rosters' median), as `roundSpreadValues` uses it. */
export function sixthFor(rosters: readonly SixthRoster[], y: number): number {
  const S = Math.min(...rosters.map((r) => r.sixth.length));
  return median(rosters.map((r) => r.sixth[rosterSeason(y, S)]!));
}

/**
 * Each test pick's career years under a measure, valued at its origin: a pick before its draft (origin d − 1, career
 * years 1-4, the window's k = 2..5) for the spread values and the round means; a rookie just drafted (origin d, career
 * years 2-5, k = 2..5) for the slot curve. Only outcomes through the last season are scored.
 */
export function y1pRows(samples: readonly DraftSample[], measure: PickMeasure, rosters: readonly SixthRoster[], opts: { drafts: [number, number]; lastSeason: number } = { drafts: Y1P_STUDY.testDrafts, lastSeason: Y1P_STUDY.lastSeason }): Y1PRow[] {
  const ys = measure === "slot" ? [2, 3, 4, 5] : [1, 2, 3, 4];
  const cache = new Map<number, { years: DraftYear[]; spread?: ReturnType<typeof roundSpreadValues> }>();
  const at = (t: number) => {
    if (!cache.has(t)) cache.set(t, { years: rollingDraftYears(samples, t), ...(measure === "spread" ? { spread: roundSpreadValues(knownAt(samples, t), rosters) } : {}) });
    return cache.get(t)!;
  };
  const rows: Y1PRow[] = [];
  for (const s of samples) {
    if (s.draft < opts.drafts[0] || s.draft > opts.drafts[1]) continue;
    const t = measure === "slot" ? s.draft : s.draft - 1;
    const fit = at(t);
    for (const y of ys) {
      const actual = s.outcomes[y - 1];
      if (actual === undefined || s.draft + y > opts.lastSeason) continue;
      const d = fit.years.find((x) => x.y === y)!;
      const pred =
        measure === "spread"
          ? (s.round === 1 ? fit.spread![y - 1]!.round1 : fit.spread![y - 1]!.round2)
          : measure === "roundMean"
            ? s.round === 1
              ? d.round1
              : d.round2
            : Math.max(0, d.c + d.b * Math.exp(-d.lambda * (s.overall - 1)));
      rows.push({ draft: s.draft, round: s.round, y, pred, actual });
    }
  }
  return rows;
}

export interface Y1PLevel {
  measure: PickMeasure;
  round: 1 | 2;
  byY: Array<{ y: number; picks: number; pred: number; realized: number; level: number }>;
  /** Weighted by 0.9 per later season (k = 2..5), as the window; jackknife SE over test drafts. */
  windowLevel: number;
  se: number;
  byDraft: Array<{ draft: number; level: number }>;
}

/**
 * A measure's level for one round: per career year, the mean predicted value against the realized one. For the spread
 * values the realized value is what they are defined as: the value whose lineup gain on the typical roster equals the mean
 * lineup gain of the round's real outcomes (here the test drafts'); for the slot curve and the round means, the mean outcome.
 */
export function y1pLevel(rows: readonly Y1PRow[], measure: PickMeasure, round: 1 | 2, rosters: readonly SixthRoster[]): Y1PLevel {
  const mine = rows.filter((r) => r.round === round);
  const drafts = [...new Set(mine.map((r) => r.draft))].sort((a, b) => a - b);
  const ys = [...new Set(mine.map((r) => r.y))].sort((a, b) => a - b);
  const firstY = Math.min(...ys);
  const cells = (keep: (r: Y1PRow) => boolean) =>
    ys.map((y) => {
      const list = mine.filter((r) => r.y === y && keep(r));
      const n = Math.max(1, list.length);
      const pred = list.reduce((a, r) => a + r.pred, 0) / n;
      let realized = list.reduce((a, r) => a + r.actual, 0) / n;
      if (measure === "spread") {
        const sixth = sixthFor(rosters, y);
        realized = equivalentValue(list.reduce((a, r) => a + lineupGain(r.actual, sixth), 0) / n, sixth);
      }
      return { y, picks: list.length, pred, realized, level: realized > 0 ? pred / realized - 1 : Number.NaN };
    });
  const window = (cs: ReturnType<typeof cells>) => {
    const w = (y: number) => Y1P_STUDY.decay ** (y - firstY);
    const p = cs.reduce((a, c) => a + (c.picks ? w(c.y) * c.pred : 0), 0);
    const r = cs.reduce((a, c) => a + (c.picks ? w(c.y) * c.realized : 0), 0);
    return r > 0 ? p / r - 1 : Number.NaN;
  };
  const jk = jackknife(drafts, (drop) => window(cells((r) => r.draft !== drop)));
  return {
    measure,
    round,
    byY: cells(() => true),
    windowLevel: jk.value,
    se: jk.se,
    byDraft: drafts.map((d) => ({ draft: d, level: window(cells((r) => r.draft === d)) })),
  };
}

export type Y1PReading = "tilt" | "no-tilt" | "reverse" | "unclear";

/**
 * The pre-registered reading for the league picks (round 1, spread values): the gap is the lowest veteran path's level
 * minus the picks' level. More than 3 points and 2 SEs: the grade tilts toward veterans over picks. Within 3 points of the
 * veterans' range: no tilt. Above the highest veteran path by more than 3 points: the reverse. Otherwise unclear.
 */
export function y1pReading(picks: { windowLevel: number; se: number }, veterans: readonly number[] = Object.values(Y1P_STUDY.veterans)): { reading: Y1PReading; gap: number } {
  const lo = Math.min(...veterans);
  const hi = Math.max(...veterans);
  const gap = lo - picks.windowLevel;
  if (gap > Y1P_STUDY.gapBar && gap > 2 * picks.se) return { reading: "tilt", gap };
  if (picks.windowLevel > hi + Y1P_STUDY.gapBar) return { reading: "reverse", gap };
  if (picks.windowLevel >= lo - Y1P_STUDY.gapBar) return { reading: "no-tilt", gap };
  return { reading: "unclear", gap };
}
