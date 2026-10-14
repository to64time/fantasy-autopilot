/**
 * The healthy-player hazard: P(play k weeks ahead | in the startable tier by this week's consensus
 * page, no tag on the final report). Before this study the rest-of-season forecast gave an untagged
 * player the flat healthy rate (0.993) in every later week; ATMFL measured on 2025 that a healthy
 * starter is unavailable 6-11% of the time one week out and 20-35% fourteen weeks out. Fitted by
 * position on several seasons by `@fa/backtest` (`healthySamples` / `fitHealthyHazard`), each
 * position shrunk toward the pooled curve with `shrink` pseudo-observations, forced non-increasing
 * in k. Design, hypotheses and results: docs/MODEL.md → "A. Healthy-player availability ahead" (A-i).
 * Not wired into the planner until the roster-value gate (A-ii) passes.
 */
import type { FantasyPosition } from "@fa/players";

/** Weeks ahead the curves are fitted for; further out the last value is used. */
export const HAZARD_HORIZON = 14;
/** Positions the hazard is fitted for; DEF always plays when the team does. */
export const HAZARD_POSITIONS: readonly FantasyPosition[] = ["QB", "RB", "WR", "TE", "K"];
/** The skill positions that share the pooled curve (K has its own). */
const POOLED_POSITIONS: readonly FantasyPosition[] = ["QB", "RB", "WR", "TE"];

export interface HealthyHazard {
  horizon: number;
  /** P(play k weeks ahead | startable tier, no tag on the final report), index k-1. */
  byPosition: Record<FantasyPosition, number[]>;
  /** QB/RB/WR/TE pooled; the curve each position shrinks toward. */
  pooled: number[];
  counts: Record<FantasyPosition, number[]>;
  /** Pseudo-observations each position curve shrinks toward the pooled curve with (and the pooled toward the prior). */
  shrink: number;
  fitSeasons: number[];
}

export interface HealthyHazardSample {
  position: FantasyPosition;
  /** Weeks ahead, 1-based. */
  ahead: number;
  played: boolean;
}

/**
 * The prior, written with the hypotheses (docs/MODEL.md → A-i): P(unavailable) 0.06 one week out
 * rising linearly to 0.22 fourteen weeks out for QB/RB/WR/TE, K 0.03 flat, DEF 1.
 */
export function defaultHealthyHazard(horizon = HAZARD_HORIZON): HealthyHazard {
  const skill = Array.from({ length: horizon }, (_, i) => 1 - (0.06 + (0.22 - 0.06) * (horizon > 1 ? i / (horizon - 1) : 0)));
  const flat = (p: number) => Array.from({ length: horizon }, () => p);
  const zeros = () => Array.from({ length: horizon }, () => 0);
  return {
    horizon,
    byPosition: { QB: [...skill], RB: [...skill], WR: [...skill], TE: [...skill], K: flat(0.97), DEF: flat(1) },
    pooled: [...skill],
    counts: { QB: zeros(), RB: zeros(), WR: zeros(), TE: zeros(), K: zeros(), DEF: zeros() },
    shrink: 10,
    fitSeasons: [],
  };
}

/**
 * Weighted pool-adjacent-violators: the closest non-increasing sequence to `y` under weights `w`
 * (least squares). A healthy player's chance of being available cannot rise with distance.
 */
export function monotoneNonIncreasing(y: readonly number[], w?: readonly number[]): number[] {
  const blocks: { sum: number; weight: number; len: number }[] = [];
  for (let i = 0; i < y.length; i++) {
    const weight = w?.[i] ?? 1;
    blocks.push({ sum: y[i]! * weight, weight, len: 1 });
    // Merge while the previous block's mean is below this one's (a rise).
    while (blocks.length > 1) {
      const b = blocks[blocks.length - 1]!;
      const a = blocks[blocks.length - 2]!;
      const meanA = a.weight > 0 ? a.sum / a.weight : 0;
      const meanB = b.weight > 0 ? b.sum / b.weight : 0;
      if (meanA >= meanB) break;
      blocks.splice(blocks.length - 2, 2, { sum: a.sum + b.sum, weight: a.weight + b.weight, len: a.len + b.len });
    }
  }
  const out: number[] = [];
  for (const b of blocks) {
    const m = b.weight > 0 ? b.sum / b.weight : 0;
    for (let i = 0; i < b.len; i++) out.push(m);
  }
  return out;
}

export interface FitHazardOptions {
  shrink?: number;
  horizon?: number;
  fitSeasons?: number[];
  /**
   * The curves to shrink toward instead of the written prior: the pooled curve shrinks toward
   * `prior.pooled`, each position toward `prior.byPosition[pos]` (used by the study's rank-band
   * variant, whose bands shrink toward the full fit). Without it each position shrinks toward the
   * pooled curve fitted here, and the pooled curve toward the written prior.
   */
  prior?: HealthyHazard;
}

/**
 * Empirical P(play | position, weeks ahead) from samples of untagged startable-tier players. The
 * QB/RB/WR/TE pooled curve shrinks toward the prior with `shrink` pseudo-observations; each
 * position shrinks toward the pooled curve the same way (K toward its own prior: a kicker's
 * availability has nothing to do with a running back's); every curve is then made non-increasing
 * in k (weights = observations + pseudo-observations). DEF stays at 1.
 */
export function fitHealthyHazard(samples: Iterable<HealthyHazardSample>, opts: FitHazardOptions = {}): HealthyHazard {
  const written = defaultHealthyHazard(opts.horizon ?? HAZARD_HORIZON);
  const horizon = written.horizon;
  const shrink = opts.shrink ?? written.shrink;
  const n = new Map<string, number>();
  const k = new Map<string, number>();
  const add = (key: string, played: boolean) => {
    n.set(key, (n.get(key) ?? 0) + 1);
    if (played) k.set(key, (k.get(key) ?? 0) + 1);
  };
  for (const s of samples) {
    if (s.ahead < 1 || s.ahead > horizon || !HAZARD_POSITIONS.includes(s.position)) continue;
    add(`${s.position}|${s.ahead}`, s.played);
    if (POOLED_POSITIONS.includes(s.position)) add(`pooled|${s.ahead}`, s.played);
  }
  const countsOf = (key: string) => Array.from({ length: horizon }, (_, i) => n.get(`${key}|${i + 1}`) ?? 0);
  const curve = (key: string, toward: readonly number[]) => {
    const raw = toward.map((p, i) => ((k.get(`${key}|${i + 1}`) ?? 0) + shrink * p) / ((n.get(`${key}|${i + 1}`) ?? 0) + shrink));
    const weights = toward.map((_, i) => (n.get(`${key}|${i + 1}`) ?? 0) + shrink);
    return monotoneNonIncreasing(raw, weights);
  };
  const pooled = curve("pooled", opts.prior ? opts.prior.pooled : written.pooled);
  const byPosition = {} as HealthyHazard["byPosition"];
  const counts = {} as HealthyHazard["counts"];
  for (const pos of HAZARD_POSITIONS) {
    const toward = opts.prior ? opts.prior.byPosition[pos] : pos === "K" ? written.byPosition.K : pooled;
    byPosition[pos] = curve(pos, toward);
    counts[pos] = countsOf(pos);
  }
  byPosition.DEF = [...written.byPosition.DEF];
  counts.DEF = countsOf("DEF");
  return { horizon, byPosition, pooled, counts, shrink, fitSeasons: opts.fitSeasons ?? [] };
}

/** P(play `ahead` weeks from now) for an untagged startable-tier player; `ahead` is clamped to [1, horizon]; DEF is 1. */
export function hazardPlayAhead(h: HealthyHazard, position: FantasyPosition, ahead: number): number {
  if (position === "DEF") return 1;
  const curve = h.byPosition[position] ?? h.pooled;
  const i = Math.min(Math.max(1, Math.round(ahead)), Math.min(h.horizon, curve.length)) - 1;
  return curve[i]!;
}
