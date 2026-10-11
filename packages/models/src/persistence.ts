/**
 * Injury persistence: given this week's final report status (Q / D / O), the probability that the
 * player plays k weeks from now. Feeds the rest-of-season forecast, where before this deep dive every
 * later week assumed "healthy". Fitted on the startable tier by `@fa/backtest` (`persistenceSamples`
 * / `fitPersistence`); the evidence and the decision are in docs/MODEL.md → "Injury persistence".
 * The games already missed were tested as a second dimension and did not help (same doc), so the
 * curve is status × weeks ahead only. A player on injured reserve is off the report: his return
 * curve (`IrReturn`, games already missed × designated for return × weeks ahead) comes from the
 * weekly roster status instead (docs/MODEL.md → "IR return timing"); without a fitted `ir` block the
 * older rule applies: 0 through `IR_MINIMUM_WEEKS`, then `afterIr`.
 */
import type { GameStatus } from "@fa/ingest";

export type AheadStatus = "Q" | "D" | "O";
export const AHEAD_STATUSES: readonly AheadStatus[] = ["Q", "D", "O"];
/** Weeks ahead the curves are fitted for; further out the last value is used. */
export const PERSISTENCE_HORIZON = 8;
/** Games a player on injured reserve must sit out (NFL rule); the forecast gives him 0 for those weeks. */
export const IR_MINIMUM_WEEKS = 4;

export interface InjuryPersistence {
  /** status -> [P(play 1 week ahead), P(play 2 ahead), ...]. */
  rates: Record<AheadStatus, number[]>;
  /** Sample counts behind each rate. */
  counts: Record<AheadStatus, number[]>;
  /** Pseudo-observations the fit shrinks toward the prior with. */
  shrink: number;
  /** P(play) in the weeks after the IR minimum, when a player is on injured reserve now and no `ir` block is fitted (the v1.1 assumption, see docs/MODEL.md). */
  afterIr: number;
  /** Return curves for a player on injured reserve now, fitted on the weekly roster status (v1.2). */
  ir?: IrReturn;
}

/** Games already missed in a row when the player is on reserve now: the bucket the return curve is fitted by. */
export type IrMissedBucket = "0-1" | "2-3" | "4-5" | "6+";
export const IR_MISSED_BUCKETS: readonly IrMissedBucket[] = ["0-1", "2-3", "4-5", "6+"];
export function irMissedBucket(missed: number): IrMissedBucket {
  if (missed <= 1) return "0-1";
  if (missed <= 3) return "2-3";
  if (missed <= 5) return "4-5";
  return "6+";
}

export interface IrReturn {
  /** Not designated for return: missed bucket -> [P(play 1 ahead), P(play 2 ahead), ...]. */
  byMissed: Record<IrMissedBucket, number[]>;
  counts: Record<IrMissedBucket, number[]>;
  /** Designated for return (Yahoo IR-R / PUP-R / NFI-R): [P(play 1 ahead), ...], whatever the games missed. */
  designated: number[];
  designatedCounts: number[];
  /** Everyone on reserve pooled by weeks ahead (the variant without the two dimensions). */
  pooled: number[];
  pooledCounts: number[];
  shrink: number;
}

export interface IrSample {
  /** Games missed in a row before this week. */
  missed: number;
  designated: boolean;
  /** Weeks ahead, 1-based. */
  ahead: number;
  played: boolean;
}

/**
 * Prior before any data, written with the hypotheses (docs/MODEL.md → "IR return timing"): nothing
 * through the 4-game minimum for a fresh stint, a slow climb after it, a long stint mostly lost for
 * the season, a designated-for-return player back within a few weeks.
 */
export function defaultIrReturn(): IrReturn {
  const byMissed: IrReturn["byMissed"] = {
    "0-1": [0.01, 0.02, 0.03, 0.15, 0.3, 0.4, 0.45, 0.5],
    "2-3": [0.02, 0.1, 0.25, 0.35, 0.45, 0.5, 0.5, 0.5],
    "4-5": [0.1, 0.2, 0.3, 0.35, 0.4, 0.4, 0.4, 0.4],
    "6+": [0.1, 0.15, 0.2, 0.2, 0.2, 0.2, 0.2, 0.2],
  };
  const zeros = () => Array.from({ length: PERSISTENCE_HORIZON }, () => 0);
  return {
    byMissed,
    counts: { "0-1": zeros(), "2-3": zeros(), "4-5": zeros(), "6+": zeros() },
    designated: [0.3, 0.6, 0.75, 0.8, 0.8, 0.8, 0.8, 0.8],
    designatedCounts: zeros(),
    pooled: [0.03, 0.08, 0.15, 0.25, 0.32, 0.36, 0.38, 0.4],
    pooledCounts: zeros(),
    shrink: 10,
  };
}

/** Empirical return curves, each shrunk toward the prior with `shrink` pseudo-observations. */
export function fitIrReturn(samples: Iterable<IrSample>, opts: { shrink?: number } = {}): IrReturn {
  const prior = defaultIrReturn();
  const shrink = opts.shrink ?? prior.shrink;
  const n = new Map<string, number>();
  const k = new Map<string, number>();
  const add = (key: string, played: boolean) => {
    n.set(key, (n.get(key) ?? 0) + 1);
    if (played) k.set(key, (k.get(key) ?? 0) + 1);
  };
  for (const s of samples) {
    if (s.ahead < 1 || s.ahead > PERSISTENCE_HORIZON) continue;
    add(`pooled|${s.ahead}`, s.played);
    if (s.designated) add(`designated|${s.ahead}`, s.played);
    else add(`${irMissedBucket(s.missed)}|${s.ahead}`, s.played);
  }
  const curve = (key: string, p: number[]) => p.map((prior, i) => ((k.get(`${key}|${i + 1}`) ?? 0) + shrink * prior) / ((n.get(`${key}|${i + 1}`) ?? 0) + shrink));
  const counts = (key: string) => Array.from({ length: PERSISTENCE_HORIZON }, (_, i) => n.get(`${key}|${i + 1}`) ?? 0);
  const out: IrReturn = { byMissed: {} as IrReturn["byMissed"], counts: {} as IrReturn["counts"], designated: curve("designated", prior.designated), designatedCounts: counts("designated"), pooled: curve("pooled", prior.pooled), pooledCounts: counts("pooled"), shrink };
  for (const b of IR_MISSED_BUCKETS) {
    out.byMissed[b] = curve(b, prior.byMissed[b]);
    out.counts[b] = counts(b);
  }
  return out;
}

export type IrVariant = "pooled" | "missed" | "missed+designated" | "pooled+designated";

/**
 * P(play `ahead` weeks from now) for a player on reserve now, under one of the study's variants. The
 * live one is `missed+designated` (docs/MODEL.md → "IR return timing": the designated-for-return
 * curve when Yahoo shows the tag, else the curve for the games already missed in a row).
 */
export function irPlayProbabilityAhead(ir: IrReturn, who: { missed?: number; designated: boolean }, ahead: number, variant: IrVariant = "missed+designated"): number {
  const i = Math.min(Math.max(1, Math.round(ahead)), PERSISTENCE_HORIZON) - 1;
  if (who.designated && variant !== "pooled" && variant !== "missed") return ir.designated[i]!;
  if (variant === "pooled" || variant === "pooled+designated") return ir.pooled[i]!;
  return ir.byMissed[irMissedBucket(who.missed ?? 0)][i]!;
}

/**
 * Prior before any data, written before the fit (docs/MODEL.md): a Questionable player is nearly
 * healthy next week; Doubtful / Out players come back over a few weeks. The fit shrinks toward it
 * with `shrink` pseudo-observations only.
 */
export function defaultPersistence(): InjuryPersistence {
  const curve = (first: number, cap: number, speed: number) => Array.from({ length: PERSISTENCE_HORIZON }, (_, i) => cap - (cap - first) * Math.exp(-speed * i));
  const rates: InjuryPersistence["rates"] = { Q: curve(0.85, 0.92, 0.6), D: curve(0.5, 0.88, 0.5), O: curve(0.4, 0.85, 0.4) };
  return { rates, counts: { Q: rates.Q.map(() => 0), D: rates.D.map(() => 0), O: rates.O.map(() => 0) }, shrink: 10, afterIr: 0.5 };
}

export interface PersistenceSample {
  status: AheadStatus;
  /** Weeks ahead, 1-based. */
  ahead: number;
  played: boolean;
}

/** Empirical P(play | status, weeks ahead), shrunk toward the prior with `shrink` pseudo-observations. */
export function fitPersistence(samples: Iterable<PersistenceSample>, opts: { shrink?: number } = {}): InjuryPersistence {
  const prior = defaultPersistence();
  const shrink = opts.shrink ?? prior.shrink;
  const n = new Map<string, number>();
  const k = new Map<string, number>();
  for (const s of samples) {
    if (s.ahead < 1 || s.ahead > PERSISTENCE_HORIZON) continue;
    const key = `${s.status}|${s.ahead}`;
    n.set(key, (n.get(key) ?? 0) + 1);
    if (s.played) k.set(key, (k.get(key) ?? 0) + 1);
  }
  const out: InjuryPersistence = { rates: {} as InjuryPersistence["rates"], counts: {} as InjuryPersistence["counts"], shrink, afterIr: prior.afterIr };
  for (const s of AHEAD_STATUSES) {
    out.rates[s] = prior.rates[s].map((p, i) => ((k.get(`${s}|${i + 1}`) ?? 0) + shrink * p) / ((n.get(`${s}|${i + 1}`) ?? 0) + shrink));
    out.counts[s] = prior.rates[s].map((_, i) => n.get(`${s}|${i + 1}`) ?? 0);
  }
  return out;
}

/**
 * P(play `ahead` weeks from now) for a player whose final report this week says `status`. No tag ->
 * undefined: the caller's healthy rate applies. `onIr`: the fitted return curve for the games he has
 * already `missed` and whether he is `designated` for return; without a fitted `ir` block, 0 through
 * the IR minimum and `afterIr` beyond it.
 */
export function playProbabilityAhead(p: InjuryPersistence, status: GameStatus, ahead: number, opts: { onIr?: boolean; missed?: number; designated?: boolean } = {}): number | undefined {
  const k = Math.max(1, Math.round(ahead));
  if (opts.onIr) {
    if (p.ir) return irPlayProbabilityAhead(p.ir, { missed: opts.missed, designated: opts.designated ?? false }, k);
    return k <= IR_MINIMUM_WEEKS ? 0 : p.afterIr;
  }
  if (status === "") return undefined;
  const curve = p.rates[status];
  return curve[Math.min(k, curve.length) - 1];
}

/**
 * Games missed in a row up to and including `throughWeek`, counting only weeks the team played.
 * `playedByWeek` says for each week whether the player played; a week with no entry counts as not played.
 */
export function consecutiveMissed(throughWeek: number, teamPlayed: (week: number) => boolean, playedByWeek: ReadonlyMap<number, boolean>): number {
  let missed = 0;
  for (let w = throughWeek; w >= 1; w--) {
    if (!teamPlayed(w)) continue;
    if (playedByWeek.get(w)) break;
    missed++;
  }
  return missed;
}
