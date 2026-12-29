/**
 * MV (docs/NBA-MARKET-VALUES.md → MV, pre-registered Dec 22 2026, amended before the run): market values fit on the
 * league's own trades. Today's values (B0) against the market value M (`@fa/planner` `market-value.ts`) on the 18
 * trades in the FODS feed, each held out in turn, and on the 8 answers GMs gave in Kyle's DMs.
 *
 * The fit is exact and cheap: for a given replacement level and power, a side's worth is
 * `k × (c × A₀ + A_L) − λ × S + F + P2 × N` (its players' this-season and later worth, their contracts, its 1sts and
 * 2nds discounted), so the grid only re-adds five numbers a side.
 */
import { type DynastyFit } from "@fa/models";
import {
  MARKET_EPS,
  NBA_MARKET_FORM,
  type NbaMarketFit,
  type NbaMarketPlayer,
  marketPickValue,
  marketPlayValue,
  marketSalaryCost,
  marketSeasons,
  pickWindowValues,
} from "@fa/planner";

/** One asset as the recorded file has it. */
export type MarketFileAsset =
  | ({ name: string; age?: number; note?: string } & NbaMarketPlayer)
  | { pick: string; year: number; round: 1 | 2; from: string }
  | { name: string; missing: string };

export interface MarketFileSide {
  team: string;
  sent: MarketFileAsset[];
}

export interface MarketFileTrade {
  id: string;
  at: string;
  snapshot: string;
  line?: string;
  sides: [MarketFileSide, MarketFileSide];
}

export interface MarketFileOffer extends MarketFileTrade {
  /** An offer the GM made, or one he turned down. */
  kind: "offer" | "pass";
  /** The side of the GM who answered. */
  decider: 0 | 1;
  /** Who answered, where and when, and what they said: summarized, never word for word (a private DM; audit BUG-025). */
  quote: string;
  assumed?: string;
}

export interface MarketFile {
  builtAt: string;
  currentSeason: number;
  trades: MarketFileTrade[];
  offers: MarketFileOffer[];
}

/** The pre-registered numbers (nothing here changes after the run). */
export const MV_STUDY = {
  alpha: [1, 1.25, 1.5, 1.75, 2, 2.5, 3],
  replacement: [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20],
  second: [0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5],
  now: [0.5, 1, 1.5, 2, 3],
  salary: [0, 0.01, 0.02, 0.05, 0.1, 0.2],
  lnK: [-16, 2] as const,
  tol: 1e-4,
  eps: MARKET_EPS,
  /** B0's window: the league's ×0.9 over this season and four more. */
  b0Decay: 0.9,
  b0Seasons: 5,
  /** Half a counted season, for the price of a 1st in points a game. */
  halfSeasonGames: (82 * NBA_MARKET_FORM.availability) / 2,
} as const;

const isPick = (a: MarketFileAsset): a is Extract<MarketFileAsset, { pick: string }> => "pick" in a;
const isMissing = (a: MarketFileAsset): a is Extract<MarketFileAsset, { missing: string }> => "missing" in a;
type FilePlayer = Extract<MarketFileAsset, { perGame: number }>;
const isPlayer = (a: MarketFileAsset): a is FilePlayer => !isPick(a) && !isMissing(a);

// ---------------------------------------------------------------------------------------------------------------
// B0: today's values.

/** B0's value of one asset in raw window points (a player's rest of season plus four later seasons at ×0.9; a pick on the dynasty fit's window). */
export function b0AssetPoints(a: MarketFileAsset, dynasty: DynastyFit, currentSeason: number): number {
  const w = (i: number) => MV_STUDY.b0Decay ** i;
  if (isMissing(a)) return 0;
  if (isPick(a)) return pickWindowValues(dynasty, { year: a.year, round: a.round }, currentSeason).slice(0, MV_STUDY.b0Seasons).reduce((s, v, i) => s + v * w(i), 0);
  let s = Math.max(0, a.ros);
  for (let i = 0; i < MV_STUDY.b0Seasons - 1; i++) s += Math.max(0, a.later[i] ?? 0) * w(i + 1);
  return s;
}

/** B0's unit: a 2027 1st (the current draft's) on the same window. */
export function b0Unit(dynasty: DynastyFit, currentSeason: number): number {
  return b0AssetPoints({ pick: "unit", year: NBA_MARKET_FORM.firstYear, round: 1, from: "" }, dynasty, currentSeason);
}

/** B0's worth of what one side sends, in 2027 1sts. */
export function b0SideValue(side: MarketFileSide, dynasty: DynastyFit, currentSeason: number): number {
  const unit = b0Unit(dynasty, currentSeason);
  return side.sent.reduce((s, a) => s + b0AssetPoints(a, dynasty, currentSeason), 0) / unit;
}

/**
 * B1 (MV-c's second candidate, pre-registered Dec 22 2026 before any of its trades): today's values with picks never
 * cut off at the window. A pick is the current draft's pick of its round on B0's window, ×0.9 a year after it; players
 * as in B0. In 2027 1sts.
 */
export function b1SideValue(side: MarketFileSide, dynasty: DynastyFit, currentSeason: number): number {
  const unit = b0Unit(dynasty, currentSeason);
  const now = (round: 1 | 2) => b0AssetPoints({ pick: "now", year: NBA_MARKET_FORM.firstYear, round, from: "" }, dynasty, currentSeason);
  return (
    side.sent.reduce((s, a) => s + (isPick(a) ? now(a.round) * MV_STUDY.b0Decay ** Math.max(0, a.year - NBA_MARKET_FORM.firstYear) : b0AssetPoints(a, dynasty, currentSeason)), 0) / unit
  );
}

// ---------------------------------------------------------------------------------------------------------------
// M: the side's five numbers for a replacement level and power.

export interface SideParts {
  /** k-free worth this season (Σ u₀). */
  now: number;
  /** k-free worth of the later seasons (Σ 0.9^s u_s). */
  later: number;
  /** Contract cost per unit of λ. */
  salary: number;
  /** 1sts, discounted. */
  firsts: number;
  /** 2nds, discounted (times P2). */
  seconds: number;
}

/** A side's parts at replacement level `R` and power `alpha` (the same arithmetic as `marketPlayValue` / `marketSalaryCost`). */
export function sideParts(side: MarketFileSide, replacement: number, alpha: number): SideParts {
  const out: SideParts = { now: 0, later: 0, salary: 0, firsts: 0, seconds: 0 };
  const form = NBA_MARKET_FORM;
  for (const a of side.sent) {
    if (isPick(a)) {
      if (a.round === 1) out.firsts += marketPickValue(a, { second: 0, form });
      else out.seconds += marketPickValue(a, { second: 1, form });
      continue;
    }
    if (!isPlayer(a)) continue;
    marketSeasons(a, form).forEach((s, i) => {
      const u = (s.games * Math.max(0, s.perGame - replacement) ** alpha) / 82;
      if (i === 0) out.now += u;
      else out.later += form.decay ** i * u;
    });
    out.salary += marketSalaryCost(a, { salary: 1, form });
  }
  return out;
}

export interface MvParams {
  k: number;
  replacement: number;
  alpha: number;
  second: number;
  now: number;
  salary: number;
}

export const sideWorth = (p: SideParts, x: Pick<MvParams, "k" | "second" | "now" | "salary">) => x.k * (x.now * p.now + p.later) - x.salary * p.salary + p.firsts + x.second * p.seconds;
const lnFloor = (v: number) => Math.log(Math.max(0, v) + MV_STUDY.eps);

/** The fit file for a set of parameters. */
export function mvFit(x: MvParams, version: string): NbaMarketFit {
  return { version, k: x.k, replacement: x.replacement, alpha: x.alpha, second: x.second, now: x.now, salary: x.salary, form: { ...NBA_MARKET_FORM } };
}

/** Golden section on [a, b] until the bracket is under `tol`; the bracket's middle. */
export function goldenSection(f: (x: number) => number, a: number, b: number, tol: number): number {
  const g = (Math.sqrt(5) - 1) / 2;
  let c = b - g * (b - a);
  let d = a + g * (b - a);
  let fc = f(c);
  let fd = f(d);
  while (b - a > tol) {
    if (fc <= fd) {
      b = d;
      d = c;
      fd = fc;
      c = b - g * (b - a);
      fc = f(c);
    } else {
      a = c;
      c = d;
      fc = fd;
      d = a + g * (b - a);
      fd = f(d);
    }
  }
  return (a + b) / 2;
}

/** Which of the variants' extra parameters the grid runs over. */
export interface MvVariant {
  name: string;
  now: readonly number[];
  salary: readonly number[];
}

export const MV_VARIANTS = {
  M1: { name: "M1", now: [1], salary: [0] },
  Mnow: { name: "M-now", now: MV_STUDY.now, salary: [0] },
  Msal: { name: "M-sal", now: [1], salary: MV_STUDY.salary },
  Mboth: { name: "M-now+sal", now: MV_STUDY.now, salary: MV_STUDY.salary },
} as const satisfies Record<string, MvVariant>;

/** Every trade's sides' parts for each (R, α) on the grid, worked out once. */
export interface PartsTable {
  /** [alphaIndex][replacementIndex][tradeIndex] = [side A, side B]. */
  parts: SideParts[][][][];
}

export function partsTable(trades: readonly MarketFileTrade[]): PartsTable {
  return { parts: MV_STUDY.alpha.map((alpha) => MV_STUDY.replacement.map((r) => trades.map((t) => [sideParts(t.sides[0], r, alpha), sideParts(t.sides[1], r, alpha)]))) };
}

export interface MvFitResult extends MvParams {
  /** Σ squared log ratios on the trades fit. */
  loss: number;
}

/** The least-squares fit on the trades `use` (indices), over the variant's grid; ties to the first in the grid's order. */
export function fitMv(table: PartsTable, use: readonly number[], variant: MvVariant): MvFitResult {
  let best: MvFitResult | undefined;
  MV_STUDY.alpha.forEach((alpha, ai) =>
    MV_STUDY.replacement.forEach((replacement, ri) => {
      const rows = use.map((t) => table.parts[ai]![ri]![t]!);
      for (const second of MV_STUDY.second)
        for (const now of variant.now)
          for (const salary of variant.salary) {
            const loss = (lnK: number) => {
              const k = Math.exp(lnK);
              let s = 0;
              for (const [a, b] of rows) {
                const e = lnFloor(sideWorth(a!, { k, second, now, salary })) - lnFloor(sideWorth(b!, { k, second, now, salary }));
                s += e * e;
              }
              return s;
            };
            const lnK = goldenSection(loss, MV_STUDY.lnK[0], MV_STUDY.lnK[1], MV_STUDY.tol);
            const l = loss(lnK);
            if (!best || l < best.loss) best = { k: Math.exp(lnK), replacement, alpha, second, now, salary, loss: l };
          }
    }),
  );
  return best!;
}

/** The signed log ratio of trade `t` (side A over side B) under the parameters. */
export function mvError(table: PartsTable, t: number, x: MvParams): number {
  const ai = MV_STUDY.alpha.indexOf(x.alpha as (typeof MV_STUDY.alpha)[number]);
  const ri = MV_STUDY.replacement.indexOf(x.replacement as (typeof MV_STUDY.replacement)[number]);
  const [a, b] = table.parts[ai]![ri]![t]!;
  return lnFloor(sideWorth(a!, x)) - lnFloor(sideWorth(b!, x));
}

/** Leave each trade out: fit on the rest, the held-out trade's signed error. */
export function leaveOneOut(table: PartsTable, n: number, variant: MvVariant): number[] {
  const all = Array.from({ length: n }, (_, i) => i);
  return all.map((t) => mvError(table, t, fitMv(table, all.filter((i) => i !== t), variant)));
}

const mean = (xs: readonly number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
/** Mean and its SE (sample sd ÷ √n). */
export function meanSe(xs: readonly number[]): { mean: number; se: number } {
  const m = mean(xs);
  const sd = Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1));
  return { mean: m, se: sd / Math.sqrt(xs.length) };
}
/** `a` beats `b` (both signed errors on the same trades) by more than one SE of the paired difference in |error|. */
export function beats(a: readonly number[], b: readonly number[]): { mean: number; se: number; beats: boolean } {
  const d = b.map((x, i) => Math.abs(x) - Math.abs(a[i]!));
  const { mean: m, se } = meanSe(d);
  return { mean: m, se, beats: m > se };
}

/** The price of a 1st in points a game: a player scoring `p` with half this season left and nine later seasons at `p`. */
export function firstPrice(fit: NbaMarketFit): number {
  const value = (p: number) => marketPlayValue({ perGame: p, ros: p * MV_STUDY.halfSeasonGames, later: Array(fit.form.laterSeasons).fill(p * 82 * fit.form.availability) }, fit);
  let lo = fit.replacement;
  let hi = 100;
  if (value(hi) < 1) return Infinity;
  for (let i = 0; i < 100; i++) {
    const mid = (lo + hi) / 2;
    if (value(mid) < 1) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export interface MvOfferRead {
  id: string;
  kind: "offer" | "pass";
  /** What the GM who answered gets and gives, by each model. */
  b0: { gets: number; gives: number; agrees: boolean };
  m: { gets: number; gives: number; agrees: boolean };
}

/** An offer agrees when what the GM gets is worth at least what he gives; a pass when what he would give is worth more. */
export const agrees = (kind: "offer" | "pass", gets: number, gives: number) => (kind === "offer" ? gets >= gives : gives > gets);

export interface MvReport {
  study: "MV";
  trades: number;
  offers: number;
  b0: { meanAbs: number; errors: number[] };
  models: Record<string, { all: MvFitResult; loo: number[]; meanAbs: number }>;
  selection: { now: ReturnType<typeof beats>; salary: ReturnType<typeof beats>; both?: ReturnType<typeof beats>; chosen: string };
  g1: { meanD: number; se: number; pass: boolean };
  g2: { agreeM: number; agreeB0: number; pass: boolean; offers: MvOfferRead[] };
  pass: boolean;
  /** Root mean square of the chosen model's held-out errors about 0, and the range it gives (ask and walk-away at ±σ/2, rounded to 0.05). */
  sigma: number;
  range: { ask: number; walkAway: number };
  /** Points a game a player needs to be worth one 1st (half this season left, nine later seasons at the same rate). */
  firstPrice: number;
  perTrade: Array<{ id: string; line?: string; b0: number; m: number; mLoo: number }>;
  fit: NbaMarketFit;
}

/** The whole study, as pre-registered. */
export function runMv(file: MarketFile, dynasty: DynastyFit, version = "nba-market-v1"): MvReport {
  const { trades, offers, currentSeason } = file;
  const n = trades.length;
  const table = partsTable(trades);
  const all = Array.from({ length: n }, (_, i) => i);
  const b0Err = trades.map((t) => lnFloor(b0SideValue(t.sides[0], dynasty, currentSeason)) - lnFloor(b0SideValue(t.sides[1], dynasty, currentSeason)));

  const models: MvReport["models"] = {};
  const run = (v: MvVariant) => {
    const loo = leaveOneOut(table, n, v);
    models[v.name] = { all: fitMv(table, all, v), loo, meanAbs: mean(loo.map(Math.abs)) };
    return models[v.name]!;
  };
  const m1 = run(MV_VARIANTS.M1);
  const mNow = run(MV_VARIANTS.Mnow);
  const mSal = run(MV_VARIANTS.Msal);
  const now = beats(mNow.loo, m1.loo);
  const salary = beats(mSal.loo, m1.loo);
  let chosen: string = MV_VARIANTS.M1.name;
  let both: ReturnType<typeof beats> | undefined;
  if (now.beats && salary.beats) {
    const better = mNow.meanAbs <= mSal.meanAbs ? mNow : mSal;
    const betterName = better === mNow ? MV_VARIANTS.Mnow.name : MV_VARIANTS.Msal.name;
    const mBoth = run(MV_VARIANTS.Mboth);
    both = beats(mBoth.loo, better.loo);
    chosen = both.beats ? MV_VARIANTS.Mboth.name : betterName;
  } else if (now.beats) chosen = MV_VARIANTS.Mnow.name;
  else if (salary.beats) chosen = MV_VARIANTS.Msal.name;
  const m = models[chosen]!;

  const d = b0Err.map((e, i) => Math.abs(e) - Math.abs(m.loo[i]!));
  const g1s = meanSe(d);
  const g1 = { meanD: g1s.mean, se: g1s.se, pass: g1s.mean > g1s.se };

  const fit = mvFit(m.all, version);
  const offerReads: MvOfferRead[] = offers.map((o) => {
    const gets = o.sides[1 - o.decider]!;
    const gives = o.sides[o.decider]!;
    const b0 = { gets: b0SideValue(gets, dynasty, currentSeason), gives: b0SideValue(gives, dynasty, currentSeason) };
    const mm = { gets: sideWorth(sideParts(gets, fit.replacement, fit.alpha), fit), gives: sideWorth(sideParts(gives, fit.replacement, fit.alpha), fit) };
    return { id: o.id, kind: o.kind, b0: { ...b0, agrees: agrees(o.kind, b0.gets, b0.gives) }, m: { ...mm, agrees: agrees(o.kind, mm.gets, mm.gives) } };
  });
  const agreeM = offerReads.filter((o) => o.m.agrees).length;
  const agreeB0 = offerReads.filter((o) => o.b0.agrees).length;
  const g2 = { agreeM, agreeB0, pass: agreeM >= agreeB0, offers: offerReads };

  const sigma = Math.sqrt(mean(m.loo.map((e) => e * e)));
  const r05 = (x: number) => Math.round(x / 0.05) * 0.05;
  return {
    study: "MV",
    trades: n,
    offers: offers.length,
    b0: { meanAbs: mean(b0Err.map(Math.abs)), errors: b0Err },
    models,
    selection: { now, salary, ...(both ? { both } : {}), chosen },
    g1,
    g2,
    pass: g1.pass && g2.pass,
    sigma,
    range: { ask: r05(Math.exp(sigma / 2)), walkAway: r05(Math.exp(-sigma / 2)) },
    firstPrice: firstPrice(fit),
    perTrade: trades.map((t, i) => ({ id: t.id, line: t.line, b0: Math.exp(b0Err[i]!), m: Math.exp(mvError(table, i, m.all)), mLoo: Math.exp(m.loo[i]!) })),
    fit,
  };
}
