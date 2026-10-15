/**
 * Re-scoring of the roster-value study's swap samples without recomputing any valuation
 * (docs/MODEL.md → A → "Follow-up, pre-registered: level-invariant payoff and the verdict band").
 *
 * Part 1, M3q: a candidate's verdicts at thresholds matched to the baseline's accept and reject
 * rates in each season (so a higher or lower level cannot buy payoff by crossing the fixed band more
 * often); M3s: the candidate's deltas rescaled by the baseline's mean roster value ÷ its own, scored at
 * the live thresholds. Part 2: the realized gain of swap sides by predicted-delta bucket (the verdict
 * band question, descriptive).
 */
import type { BlockResult, PayoffMetric, SwapSample, ValuationName } from "./roster-value";

/** The live verdict thresholds (gradeTrade's defaults), per week. */
export const LIVE_BAND = { accept: 1.5, reject: -2 } as const;

/** The `p`-quantile (0..1) of `xs` by linear interpolation; the value at which a share `1 − p` lies at or above. */
export function quantile(xs: readonly number[], p: number): number {
  if (!xs.length) return NaN;
  const sorted = [...xs].sort((a, b) => a - b);
  const pos = Math.min(Math.max(p, 0), 1) * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

export interface Band { accept: number; reject: number }

/**
 * Thresholds for `pred` such that the share of values ≥ accept and ≤ reject equal `rates` (the
 * baseline's shares). With ties the share can only be matched approximately; the thresholds are
 * taken strictly between neighbouring values so the counted share is the closest achievable.
 */
export function matchedBand(pred: readonly number[], rates: { accept: number; reject: number }): Band {
  const sorted = [...pred].sort((a, b) => a - b);
  const n = sorted.length;
  const kAcc = Math.round(rates.accept * n); // how many sides should be accepted
  const kRej = Math.round(rates.reject * n);
  const between = (below: number | undefined, above: number | undefined) => (below === undefined ? (above ?? 0) - 1 : above === undefined ? below + 1 : (below + above) / 2);
  // Accept the top kAcc: threshold between the (n−kAcc−1)th and (n−kAcc)th sorted values.
  const accept = kAcc <= 0 ? Number.POSITIVE_INFINITY : kAcc >= n ? Number.NEGATIVE_INFINITY : between(sorted[n - kAcc - 1], sorted[n - kAcc]);
  const reject = kRej <= 0 ? Number.NEGATIVE_INFINITY : kRej >= n ? Number.POSITIVE_INFINITY : between(sorted[kRej - 1], sorted[kRej]);
  return { accept, reject };
}

export type Verdict = "accept" | "reject" | "consider";
export function verdictAt(x: number, band: Band): Verdict {
  return x >= band.accept ? "accept" : x <= band.reject ? "reject" : "consider";
}
const score = (v: Verdict) => (v === "accept" ? 1 : v === "reject" ? -1 : 0);

/** M3's discordance scoring with explicit verdicts per side. */
export function payoff(sides: readonly SwapSample[], candidate: (s: SwapSample) => Verdict, baseline: (s: SwapSample) => Verdict): PayoffMetric {
  let acceptSide = 0;
  let rejectSide = 0;
  let discordant = 0;
  for (const s of sides) {
    const d = score(candidate(s)) - score(baseline(s));
    if (d === 0) continue;
    discordant++;
    if (d > 0) acceptSide += s.realized;
    else rejectSide -= s.realized;
  }
  return { payoff: acceptSide + rejectSide, acceptSide, rejectSide, discordant, n: sides.length };
}

export interface RescoreSeason {
  season: string;
  rates: { accept: number; reject: number };
  /** Per candidate: the matched thresholds, M3q, the level factor and M3s, and the scale-matched swap MAE (G1s). */
  candidates: Record<string, { band: Band; M3q: PayoffMetric; scale: number; M3s: PayoffMetric; G1s: ScaledMae; liveRates: { accept: number; reject: number } }>;
}

/**
 * The later-week rank study's G1s (docs/MODEL.md → "The later-week rank"): the swap-gain MAE over every side after one
 * factor that makes the candidate's mean |predicted delta| equal the baseline's (predictions only, as M3s), beside the
 * baseline's own MAE.
 */
export interface ScaledMae { factor: number; mae: number; baselineMae: number; n: number }
export function scaledMae(sides: readonly SwapSample[], candidate: ValuationName, baseline: ValuationName): ScaledMae {
  const absMean = (v: ValuationName) => mean(sides.map((s) => Math.abs(s.pred[v]!)));
  const factor = absMean(baseline) / absMean(candidate);
  return {
    factor,
    mae: mean(sides.map((s) => Math.abs(factor * s.pred[candidate]! - s.realized))),
    baselineMae: mean(sides.map((s) => Math.abs(s.pred[baseline]! - s.realized))),
    n: sides.length,
  };
}

export interface BucketRow { bucket: string; n: number; meanPred: number; meanRealized: number; sePositive: number; se: number }
export interface Calibration { slope: number; intercept: number; n: number }

export interface RescoreReport {
  against: ValuationName;
  candidates: ValuationName[];
  seasons: RescoreSeason[];
  pooled: Record<string, { M3q: PayoffMetric; M3s: PayoffMetric; G2q: { pass: boolean; bySeason: Record<string, number> }; G1s: { mae: number; baselineMae: number; pass: boolean; bySeason: Record<string, { mae: number; baselineMae: number; factor: number }> } }>;
  bands: Record<string, Record<string, BucketRow[]>>;
  calibration: Record<string, Record<string, Calibration>>;
}

const BUCKETS: Array<[string, number, number]> = [
  ["< -3", Number.NEGATIVE_INFINITY, -3], ["-3 to -2", -3, -2], ["-2 to -1.5", -2, -1.5], ["-1.5 to -1", -1.5, -1], ["-1 to -0.5", -1, -0.5],
  ["-0.5 to 0.5", -0.5, 0.5], ["0.5 to 1", 0.5, 1], ["1 to 1.5", 1, 1.5], ["1.5 to 2", 1.5, 2], ["2 to 3", 2, 3], [">= 3", 3, Number.POSITIVE_INFINITY],
];
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);

export function bucketRows(sides: readonly SwapSample[], v: ValuationName): BucketRow[] {
  return BUCKETS.map(([bucket, lo, hi]) => {
    const rows = sides.filter((s) => {
      const x = s.pred[v]!;
      return x >= lo && x < hi;
    });
    const r = rows.map((s) => s.realized);
    const m = mean(r);
    const sd = rows.length > 1 ? Math.sqrt(r.reduce((a, x) => a + (x - m) ** 2, 0) / (rows.length - 1)) : NaN;
    return { bucket, n: rows.length, meanPred: mean(rows.map((s) => s.pred[v]!)), meanRealized: m, sePositive: mean(r.map((x) => (x > 0 ? 1 : 0))), se: rows.length ? sd / Math.sqrt(rows.length) : NaN };
  });
}

export function calibration(sides: readonly SwapSample[], v: ValuationName): Calibration {
  const x = sides.map((s) => s.pred[v]!);
  const y = sides.map((s) => s.realized);
  const mx = mean(x);
  const my = mean(y);
  let num = 0;
  let den = 0;
  for (let i = 0; i < x.length; i++) {
    num += (x[i]! - mx) * (y[i]! - my);
    den += (x[i]! - mx) ** 2;
  }
  const slope = den ? num / den : NaN;
  return { slope, intercept: my - slope * mx, n: x.length };
}

export function rescore(blocks: BlockResult[], against: ValuationName, candidates: ValuationName[]): RescoreReport {
  const seasons = [...new Set(blocks.map((b) => b.season))].sort().map(String);
  const have = candidates.filter((c) => c !== against && blocks.every((b) => b.swaps.every((s) => s.pred[c] !== undefined)));
  const out: RescoreReport = { against, candidates: have, seasons: [], pooled: {}, bands: {}, calibration: {} };
  const live = (v: ValuationName) => (s: SwapSample) => verdictAt(s.pred[v]!, LIVE_BAND);
  for (const S of seasons) {
    const mine = blocks.filter((b) => String(b.season) === S);
    const sides = mine.flatMap((b) => b.swaps);
    const base = sides.map((s) => s.pred[against]!);
    const rates = { accept: mean(base.map((x) => (x >= LIVE_BAND.accept ? 1 : 0))), reject: mean(base.map((x) => (x <= LIVE_BAND.reject ? 1 : 0))) };
    const row: RescoreSeason = { season: S, rates, candidates: {} };
    const rosters = mine.flatMap((b) => b.rosters);
    for (const c of have) {
      const band = matchedBand(sides.map((s) => s.pred[c]!), rates);
      const scale = mean(rosters.map((r) => r.pred[against]!)) / mean(rosters.map((r) => r.pred[c]!));
      row.candidates[c] = {
        band,
        M3q: payoff(sides, (s) => verdictAt(s.pred[c]!, band), live(against)),
        scale,
        M3s: payoff(sides, (s) => verdictAt(s.pred[c]! * scale, LIVE_BAND), live(against)),
        G1s: scaledMae(sides, c, against),
        liveRates: { accept: mean(sides.map((s) => (s.pred[c]! >= LIVE_BAND.accept ? 1 : 0))), reject: mean(sides.map((s) => (s.pred[c]! <= LIVE_BAND.reject ? 1 : 0))) },
      };
    }
    out.seasons.push(row);
    out.bands[S] = Object.fromEntries([against, ...have].map((v) => [v, bucketRows(sides, v)]));
    out.calibration[S] = Object.fromEntries([against, ...have].map((v) => [v, calibration(sides, v)]));
  }
  const all = blocks.flatMap((b) => b.swaps);
  out.bands.pooled = Object.fromEntries([against, ...have].map((v) => [v, bucketRows(all, v)]));
  out.calibration.pooled = Object.fromEntries([against, ...have].map((v) => [v, calibration(all, v)]));
  for (const c of have) {
    const sum = (k: "M3q" | "M3s"): PayoffMetric => out.seasons.reduce((a, s) => {
      const p = s.candidates[c]![k];
      return { payoff: a.payoff + p.payoff, acceptSide: a.acceptSide + p.acceptSide, rejectSide: a.rejectSide + p.rejectSide, discordant: a.discordant + p.discordant, n: a.n + p.n };
    }, { payoff: 0, acceptSide: 0, rejectSide: 0, discordant: 0, n: 0 });
    const bySeason = Object.fromEntries(out.seasons.map((s) => [s.season, s.candidates[c]!.M3q.payoff]));
    const negatives = Object.values(bySeason).filter((p) => p < 0).length;
    const M3q = sum("M3q");
    // G1s pooled: every side with its own season's factor; at most the baseline + 0.01 pooled and + 0.02 in every season.
    const g1 = out.seasons.map((s) => ({ season: s.season, ...s.candidates[c]!.G1s }));
    const n = g1.reduce((a, x) => a + x.n, 0);
    const pooledMae = g1.reduce((a, x) => a + x.mae * x.n, 0) / n;
    const pooledBase = g1.reduce((a, x) => a + x.baselineMae * x.n, 0) / n;
    const g1Pass = pooledMae <= pooledBase + 0.01 && g1.every((x) => x.mae <= x.baselineMae + 0.02);
    out.pooled[c] = { M3q, M3s: sum("M3s"), G2q: { pass: M3q.payoff >= 0 && negatives <= 1, bySeason }, G1s: { mae: pooledMae, baselineMae: pooledBase, pass: g1Pass, bySeason: Object.fromEntries(g1.map((x) => [x.season, { mae: x.mae, baselineMae: x.baselineMae, factor: x.factor }])) } };
  }
  return out;
}

const f = (x: number, d = 2, w = 8) => (Number.isFinite(x) ? x.toFixed(d) : x > 0 ? "+inf" : x < 0 ? "-inf" : "-").padStart(w);

export function describeRescore(r: RescoreReport): string {
  const lines: string[] = [];
  lines.push(`Level-invariant payoff against ${r.against} (matched accept / reject rates per season) and the rescaled form`);
  for (const s of r.seasons) {
    lines.push(`== ${s.season}: ${r.against} accepts ${(100 * s.rates.accept).toFixed(1)}% and rejects ${(100 * s.rates.reject).toFixed(1)}% of sides at +${LIVE_BAND.accept} / ${LIVE_BAND.reject}`);
    for (const [c, x] of Object.entries(s.candidates)) {
      lines.push(`  ${c.padEnd(5)} matched band +${f(x.band.accept, 2, 5)} / ${f(x.band.reject, 2, 6)}  M3q ${f(x.M3q.payoff, 1)} (accept side ${f(x.M3q.acceptSide, 1)}, reject side ${f(x.M3q.rejectSide, 1)}; ${x.M3q.discordant} discordant)  | scale ${x.scale.toFixed(3)}  M3s ${f(x.M3s.payoff, 1)} (${x.M3s.discordant} discordant)`);
    }
  }
  lines.push("== pooled");
  for (const [c, x] of Object.entries(r.pooled)) {
    lines.push(`  ${c.padEnd(5)} M3q ${f(x.M3q.payoff, 1)} by season ${Object.values(x.G2q.bySeason).map((p) => f(p, 1, 7)).join(" ")}  → G2q ${x.G2q.pass ? "ok" : "FAIL"}   | M3s ${f(x.M3s.payoff, 1)}   | G1s ${f(x.G1s.mae, 3, 6)} vs ${r.against} ${f(x.G1s.baselineMae, 3, 6)} (${Object.entries(x.G1s.bySeason).map(([s, g]) => `${s} ${g.mae.toFixed(3)}/${g.baselineMae.toFixed(3)} ×${g.factor.toFixed(3)}`).join(", ")}) → ${x.G1s.pass ? "ok" : "FAIL"}`);
  }
  lines.push("");
  lines.push("Realized gain per week by predicted-delta bucket (n, mean predicted, mean realized ± se, share positive)");
  for (const [S, byV] of Object.entries(r.bands)) {
    for (const [v, rows] of Object.entries(byV)) {
      const cal = r.calibration[S]![v]!;
      lines.push(`== ${S} ${v}  (calibration: realized = ${cal.intercept.toFixed(2)} + ${cal.slope.toFixed(2)} × predicted, n=${cal.n})`);
      for (const b of rows) lines.push(`  ${b.bucket.padEnd(12)} n ${String(b.n).padStart(5)}  pred ${f(b.meanPred)}  realized ${f(b.meanRealized)} ± ${f(b.se, 2, 5)}  positive ${(100 * b.sePositive).toFixed(0).padStart(3)}%`);
    }
  }
  return lines.join("\n");
}
