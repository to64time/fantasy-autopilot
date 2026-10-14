/**
 * The handcuff share: when a lead running back sits, what fraction of his usual points does his
 * backup pick up beyond the backup's own lead-in average? ATMFL hard-codes 0.30 (its 2025 sample:
 * mean 0.375, median 0.22, 33 pairs). Ours is fitted per training window from pairs built by
 * `@fa/backtest` (`handcuffPairs`): the two best-ranked RBs of an NFL team on the previous week's
 * page, so the pair is fixed before the lead sits. Pooled share = Σ over lead-out weeks of
 * (backup points − backup lead-in mean) / Σ over lead-out weeks of the lead's mean when he played,
 * shrunk toward `prior` with `shrink` pseudo-pairs, with per-season estimates and a 90% bootstrap
 * over pairs. Design and verdict: docs/MODEL.md → A-i, hypothesis A4. QB pairs are reported, never shipped.
 */

export type HandcuffPosition = "RB" | "QB";

export interface HandcuffPair {
  season: number;
  team: string;
  lead: string;
  backup: string;
  /** Weeks the lead played (the team played too). */
  leadInWeeks: number;
  /** Weeks the lead did not appear while the team played. */
  leadOutWeeks: number;
  /** The lead's mean points in his lead-in weeks. */
  leadMean: number;
  /** The backup's mean points in the lead-in weeks. */
  backupInMean: number;
  /** The backup's points in each lead-out week. */
  backupOut: number[];
}

export interface HandcuffPositionShare {
  /** The pooled share, shrunk toward the prior. */
  share: number;
  /** The pooled share before shrinkage (ratio of sums over pairs). */
  raw: number;
  nPairs: number;
  perSeason: Record<number, { share: number; raw: number; n: number }>;
  /** 90% bootstrap interval over pairs of the shrunk share. */
  ci90: [number, number];
  /** The per-pair share distribution (each pair's own ratio), for comparison with ATMFL's mean / median. */
  perPair: { mean: number; median: number; p10: number; p90: number };
}

export interface HandcuffShare {
  RB: HandcuffPositionShare;
  /** Reported beside RB; never applied (docs/MODEL.md A4). */
  QB?: HandcuffPositionShare;
  prior: number;
  shrink: number;
}

export const HANDCUFF_PRIOR = 0.2;
export const HANDCUFF_SHRINK = 10;
/** Pairs need this many lead-in weeks, at least one lead-out week, and a lead mean above `HANDCUFF_MIN_LEAD_MEAN`. */
export const HANDCUFF_MIN_LEAD_IN = 2;
export const HANDCUFF_MIN_LEAD_MEAN = 5;

export function eligiblePair(p: HandcuffPair): boolean {
  return p.leadInWeeks >= HANDCUFF_MIN_LEAD_IN && p.leadOutWeeks >= 1 && p.backupOut.length >= 1 && p.leadMean > HANDCUFF_MIN_LEAD_MEAN;
}

/** One pair's own share: Σ(backup out − backup in mean) / (lead-out weeks × lead mean). */
export function pairShare(p: HandcuffPair): number {
  const gain = p.backupOut.reduce((a, x) => a + (x - p.backupInMean), 0);
  return gain / (p.backupOut.length * p.leadMean);
}

/** Ratio of sums over pairs (each lead-out week counts once); NaN without pairs. */
function rawShare(pairs: readonly HandcuffPair[]): number {
  let num = 0;
  let den = 0;
  for (const p of pairs) {
    num += p.backupOut.reduce((a, x) => a + (x - p.backupInMean), 0);
    den += p.backupOut.length * p.leadMean;
  }
  return den > 0 ? num / den : NaN;
}

function shrunk(raw: number, n: number, prior: number, shrink: number): number {
  if (!Number.isFinite(raw) || n === 0) return prior;
  return (n * raw + shrink * prior) / (n + shrink);
}

/** Deterministic xorshift32 for the bootstrap. */
function rng(seed: number): () => number {
  let x = seed >>> 0 || 0x9e3779b9;
  return () => {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x / 0x1_0000_0000;
  };
}

function quantile(sorted: readonly number[], q: number): number {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

export interface FitHandcuffOptions {
  prior?: number;
  shrink?: number;
  seed?: number;
  resamples?: number;
}

export function fitHandcuffPosition(pairsIn: Iterable<HandcuffPair>, opts: FitHandcuffOptions = {}): HandcuffPositionShare {
  const prior = opts.prior ?? HANDCUFF_PRIOR;
  const shrink = opts.shrink ?? HANDCUFF_SHRINK;
  const pairs = [...pairsIn].filter(eligiblePair);
  const raw = rawShare(pairs);
  const share = shrunk(raw, pairs.length, prior, shrink);
  const perSeason: HandcuffPositionShare["perSeason"] = {};
  for (const season of [...new Set(pairs.map((p) => p.season))].sort()) {
    const mine = pairs.filter((p) => p.season === season);
    const r = rawShare(mine);
    perSeason[season] = { share: shrunk(r, mine.length, prior, shrink), raw: r, n: mine.length };
  }
  const random = rng(opts.seed ?? 20261013);
  const resamples = opts.resamples ?? 1000;
  const boots: number[] = [];
  if (pairs.length) {
    for (let b = 0; b < resamples; b++) {
      const draw = Array.from({ length: pairs.length }, () => pairs[Math.floor(random() * pairs.length)]!);
      boots.push(shrunk(rawShare(draw), draw.length, prior, shrink));
    }
  }
  boots.sort((a, b) => a - b);
  const own = pairs.map(pairShare).sort((a, b) => a - b);
  return {
    share,
    raw,
    nPairs: pairs.length,
    perSeason,
    ci90: boots.length ? [quantile(boots, 0.05), quantile(boots, 0.95)] : [prior, prior],
    perPair: { mean: own.length ? own.reduce((a, x) => a + x, 0) / own.length : NaN, median: quantile(own, 0.5), p10: quantile(own, 0.1), p90: quantile(own, 0.9) },
  };
}

/** The fit the planner would carry: RB (applied if it ships) and, when given, QB (reported only). */
export function fitHandcuff(pairs: { RB: Iterable<HandcuffPair>; QB?: Iterable<HandcuffPair> }, opts: FitHandcuffOptions = {}): HandcuffShare {
  const prior = opts.prior ?? HANDCUFF_PRIOR;
  const shrink = opts.shrink ?? HANDCUFF_SHRINK;
  const out: HandcuffShare = { RB: fitHandcuffPosition(pairs.RB, { ...opts, prior, shrink }), prior, shrink };
  if (pairs.QB) out.QB = fitHandcuffPosition(pairs.QB, { ...opts, prior, shrink });
  return out;
}
