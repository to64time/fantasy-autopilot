/**
 * Y1-F (docs/NBA-DYNASTY.md → Y1-F, pre-registered Nov 19 2026, before the run): recent-era pick values. Y1-P found the
 * live pick values, built on every draft since 2003 with equal weight, 44% low for second-rounders on drafts 2015-2025.
 * Y1-F refits the same values (the round spread values and the slot curve S1) on the recent drafts only: a window of the
 * newest D drafts, or weights halving every h draft years. One scheme is chosen on drafts 2015-2019 and scored once on
 * drafts 2020-2025, on rolling origins as Y1-P. Pure; `tools/backtest-nba-y1-fix.ts` reads the files.
 */
import type { DraftRoundValues, DraftYear } from "@fa/models";
import { DYNASTY_STUDY, type DraftSample } from "./nba-dynasty";
import { type SixthRoster, equivalentValue, lineupGain } from "./nba-picks";
import { jackknife } from "./nba-y1";
import { type PickMeasure, type Y1PLevel, type Y1PRow, sixthFor, y1pLevel } from "./nba-y1-picks";

export const Y1F_STUDY = {
  validationDrafts: [2015, 2019] as [number, number],
  testDrafts: [2020, 2025] as [number, number],
  lastSeason: 2026,
  maxY: 5,
  /** F1: the newest D drafts with the career year known. */
  windows: [5, 8, 12] as readonly number[],
  /** F2: weights halving every h draft years back from the newest known. */
  halfLives: [2, 4, 8] as readonly number[],
  /** Q1: the seconds' window level within ±15% and at most half the baseline's. */
  secondsBar: 0.15,
  /** Q2: the firsts' |level| at most the baseline's or 5%, whichever is larger. */
  firstsFloor: 0.05,
  comparisons: 1,
} as const;

export type PickScheme = { kind: "all" } | { kind: "window"; D: number } | { kind: "halfLife"; h: number };
export const schemeLabel = (s: PickScheme): string => (s.kind === "all" ? "all drafts (live)" : s.kind === "window" ? `newest ${s.D} drafts` : `half-life ${s.h} drafts`);

/** A draft's weight for career year `y` at origin `t`: 0 when that outcome was not known at `t` (draft + y > t). */
export function schemeWeight(scheme: PickScheme, draft: number, y: number, t: number): number {
  const newest = t - y;
  if (draft > newest) return 0;
  if (scheme.kind === "all") return 1;
  if (scheme.kind === "window") return draft > newest - scheme.D ? 1 : 0;
  return 0.5 ** ((newest - draft) / scheme.h);
}

/** Study B's fit (round means; S1 `c + b·exp(−λ(n−1))`, λ on its grid, b and c by least squares) with draft weights. */
export function fitDraftWeighted(samples: readonly DraftSample[], t: number, scheme: PickScheme, maxY: number = Y1F_STUDY.maxY): DraftYear[] {
  const years: DraftYear[] = [];
  for (let y = 1; y <= maxY; y++) {
    const list = samples.flatMap((s) => {
      const o = s.outcomes[y - 1];
      const w = o === undefined ? 0 : schemeWeight(scheme, s.draft, y, t);
      return w > 0 ? [{ s, o: o!, w }] : [];
    });
    const mean = (round: 1 | 2) => {
      const r = list.filter((x) => x.s.round === round);
      const W = r.reduce((a, x) => a + x.w, 0);
      return W > 0 ? r.reduce((a, x) => a + x.w * x.o, 0) / W : 0;
    };
    let best = { sse: Number.POSITIVE_INFINITY, c: 0, b: 0, lambda: DYNASTY_STUDY.lambdaGrid[0] as number };
    for (const lambda of DYNASTY_STUDY.lambdaGrid) {
      let Sw = 0, Sz = 0, Sy = 0, Szz = 0, Szy = 0;
      for (const x of list) {
        const z = Math.exp(-lambda * (x.s.overall - 1));
        Sw += x.w;
        Sz += x.w * z;
        Sy += x.w * x.o;
        Szz += x.w * z * z;
        Szy += x.w * z * x.o;
      }
      const den = Sw * Szz - Sz * Sz;
      if (!(Sw > 0) || Math.abs(den) < 1e-12) continue;
      const b = (Sw * Szy - Sz * Sy) / den;
      const c = (Sy - b * Sz) / Sw;
      const sse = list.reduce((a, x) => a + x.w * (c + b * Math.exp(-lambda * (x.s.overall - 1)) - x.o) ** 2, 0);
      if (sse < best.sse) best = { sse, c, b, lambda };
    }
    years.push({ y, c: best.c, b: best.b, lambda: best.lambda, round1: mean(1), round2: mean(2) });
  }
  return years;
}

/** `roundSpreadValues` with draft weights: the value whose lineup gain equals the weighted mean gain of the round's outcomes. */
export function roundSpreadWeighted(samples: readonly DraftSample[], rosters: readonly SixthRoster[], t: number, scheme: PickScheme, maxY: number = Y1F_STUDY.maxY): DraftRoundValues["years"] {
  const out: DraftRoundValues["years"] = [];
  for (let y = 1; y <= maxY; y++) {
    const sixth = sixthFor(rosters, y);
    const value = (round: 1 | 2) => {
      let W = 0;
      let G = 0;
      for (const s of samples) {
        const o = s.outcomes[y - 1];
        if (s.round !== round || o === undefined) continue;
        const w = schemeWeight(scheme, s.draft, y, t);
        if (!(w > 0)) continue;
        W += w;
        G += w * lineupGain(o, sixth);
      }
      return W > 0 ? equivalentValue(G / W, sixth) : 0;
    };
    out.push({ y, round1: value(1), round2: value(2), sixth });
  }
  return out;
}

/**
 * Y1-P's rows under a scheme: the spread values and the round means at origin d − 1 (years 1-4), S1 at origin d (years
 * 2-5). The values are built from `samples`; the scored picks are `opts.evalSamples` when given (study RD: values built
 * from ESPN's pre-draft order, scored on the real picks), else the same samples.
 */
export function y1fRows(samples: readonly DraftSample[], measure: PickMeasure, rosters: readonly SixthRoster[], scheme: PickScheme, opts: { drafts: [number, number]; lastSeason: number; evalSamples?: readonly DraftSample[] }): Y1PRow[] {
  const ys = measure === "slot" ? [2, 3, 4, 5] : [1, 2, 3, 4];
  const cache = new Map<number, { years: DraftYear[]; spread?: DraftRoundValues["years"] }>();
  const at = (t: number) => {
    if (!cache.has(t)) cache.set(t, { years: fitDraftWeighted(samples, t, scheme), ...(measure === "spread" ? { spread: roundSpreadWeighted(samples, rosters, t, scheme) } : {}) });
    return cache.get(t)!;
  };
  const rows: Y1PRow[] = [];
  for (const s of opts.evalSamples ?? samples) {
    if (s.draft < opts.drafts[0] || s.draft > opts.drafts[1]) continue;
    const fit = at(measure === "slot" ? s.draft : s.draft - 1);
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

/** S1's per-pick accuracy (study B's metric on years 2-5): `Σ_y 0.9^{y−2} RMSE_y` over both rounds. */
export function slotSummary(rows: readonly Y1PRow[], drop?: number): number {
  const ys = [...new Set(rows.map((r) => r.y))].sort((a, b) => a - b);
  const first = Math.min(...ys);
  return ys.reduce((acc, y) => {
    const list = rows.filter((r) => r.y === y && r.draft !== drop);
    if (!list.length) return acc;
    return acc + 0.9 ** (y - first) * Math.sqrt(list.reduce((a, r) => a + (r.pred - r.actual) ** 2, 0) / list.length);
  }, 0);
}

export interface Y1FEvaluation {
  scheme: string;
  spread: { round1: Y1PLevel; round2: Y1PLevel };
  slot: { round1: Y1PLevel; round2: Y1PLevel; summary: number };
}

export function evaluateY1F(samples: readonly DraftSample[], rosters: readonly SixthRoster[], scheme: PickScheme, opts: { drafts: [number, number]; lastSeason: number; evalSamples?: readonly DraftSample[] }): Y1FEvaluation & { slotRows: Y1PRow[] } {
  const spreadRows = y1fRows(samples, "spread", rosters, scheme, opts);
  const slotRows = y1fRows(samples, "slot", rosters, scheme, opts);
  return {
    scheme: schemeLabel(scheme),
    spread: { round1: y1pLevel(spreadRows, "spread", 1, rosters), round2: y1pLevel(spreadRows, "spread", 2, rosters) },
    slot: { round1: y1pLevel(slotRows, "slot", 1, rosters), round2: y1pLevel(slotRows, "slot", 2, rosters), summary: slotSummary(slotRows) },
    slotRows,
  };
}

/** The validation criterion: the spread values' |window level| summed over both rounds (lower is better). */
export function y1fScore(e: Y1FEvaluation): number {
  return Math.abs(e.spread.round1.windowLevel) + Math.abs(e.spread.round2.windowLevel);
}

export interface Y1FDecision {
  q1: boolean;
  q2: boolean;
  q3: boolean;
  ships: boolean;
  slotDiff: { value: number; se: number };
  lines: string[];
}

/** The pre-registered gates for the selected scheme against the live one on the test drafts. */
export function y1fDecision(base: Y1FEvaluation & { slotRows: Y1PRow[] }, cand: Y1FEvaluation & { slotRows: Y1PRow[] }): Y1FDecision {
  const pct = (x: number) => `${x >= 0 ? "+" : ""}${(100 * x).toFixed(1)}%`;
  const b2 = Math.abs(base.spread.round2.windowLevel);
  const c2 = Math.abs(cand.spread.round2.windowLevel);
  const q1 = c2 <= Y1F_STUDY.secondsBar && c2 <= 0.5 * b2;
  const q2 = Math.abs(cand.spread.round1.windowLevel) <= Math.max(Y1F_STUDY.firstsFloor, Math.abs(base.spread.round1.windowLevel));
  const drafts = [...new Set(base.slotRows.map((r) => r.draft))].sort((a, b) => a - b);
  const slotDiff = jackknife(drafts, (drop) => slotSummary(cand.slotRows, drop) - slotSummary(base.slotRows, drop));
  const q3 = slotDiff.value <= slotDiff.se;
  const lines = [
    `seconds (spread): ${pct(base.spread.round2.windowLevel)} -> ${pct(cand.spread.round2.windowLevel)} ± ${(100 * cand.spread.round2.se).toFixed(1)} (Q1 ${q1})`,
    `firsts (spread): ${pct(base.spread.round1.windowLevel)} -> ${pct(cand.spread.round1.windowLevel)} ± ${(100 * cand.spread.round1.se).toFixed(1)} (Q2 ${q2})`,
    `rookies (S1): summary ${base.slot.summary.toFixed(0)} -> ${cand.slot.summary.toFixed(0)} (diff ${slotDiff.value.toFixed(1)} ± ${slotDiff.se.toFixed(1)}, Q3 ${q3}); levels R1 ${pct(base.slot.round1.windowLevel)} -> ${pct(cand.slot.round1.windowLevel)}, R2 ${pct(base.slot.round2.windowLevel)} -> ${pct(cand.slot.round2.windowLevel)}`,
  ];
  return { q1, q2, q3, ships: q1 && q2 && q3, slotDiff, lines };
}
