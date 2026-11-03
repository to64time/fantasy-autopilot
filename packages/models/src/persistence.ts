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
import type { HealthyHazard } from "./hazard";

export type AheadStatus = "Q" | "D" | "O";
export const AHEAD_STATUSES: readonly AheadStatus[] = ["Q", "D", "O"];
/** Weeks ahead the curves are fitted for; further out the last value is used. */
export const PERSISTENCE_HORIZON = 8;
/** Games a player on injured reserve must sit out (NFL rule); the forecast gives him 0 for those weeks. */
export const IR_MINIMUM_WEEKS = 4;

/** Injury groups for the return curves (docs/MODEL.md → "Injury type"); "other" is everything else and a missing field. */
export type InjuryGroup = "soft-tissue" | "knee" | "ankle-foot" | "concussion" | "upper-body" | "not-injury" | "other";
export const INJURY_GROUPS: readonly InjuryGroup[] = ["soft-tissue", "knee", "ankle-foot", "concussion", "upper-body", "not-injury", "other"];
const GROUP_WORDS: [InjuryGroup, RegExp][] = [
  ["concussion", /concussion/],
  ["not-injury", /illness|not injury|personal|resting|coach|covid/],
  ["soft-tissue", /hamstring|groin|calf|quad|thigh|oblique|pectoral/],
  ["knee", /knee|acl|mcl/],
  ["ankle-foot", /ankle|foot|toe|heel|achilles|shin|plantar/],
  ["upper-body", /shoulder|rib|chest|back|neck|abdom|core|wrist|hand|thumb|finger|forearm|elbow|biceps|triceps|clavicle|collarbone/],
];
export function injuryGroup(text: string | undefined): InjuryGroup {
  const t = (text ?? "").toLowerCase();
  for (const [g, re] of GROUP_WORDS) if (re.test(t)) return g;
  return "other";
}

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
  /** status -> injury group -> curve, each shrunk toward the status curve (v1.3; absent in earlier fits). */
  byInjury?: Record<AheadStatus, Record<InjuryGroup, number[]>>;
  injuryCounts?: Record<AheadStatus, Record<InjuryGroup, number[]>>;
  /** P(play k weeks ahead | startable tier, no tag this week), by position (study A-i; absent until the roster-value gate passes). */
  hazard?: HealthyHazard;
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

/** Where in the season the player is on reserve: early (weeks 1-6), mid (7-12), late (13+). */
export type SeasonBucket = "early" | "mid" | "late";
export const SEASON_BUCKETS: readonly SeasonBucket[] = ["early", "mid", "late"];
export function seasonBucket(week: number): SeasonBucket {
  if (week <= 6) return "early";
  if (week <= 12) return "mid";
  return "late";
}

export interface IrReturn {
  /** Not designated for return: missed bucket -> [P(play 1 ahead), P(play 2 ahead), ...]. */
  byMissed: Record<IrMissedBucket, number[]>;
  counts: Record<IrMissedBucket, number[]>;
  /** Designated for return (Yahoo IR-R only; the curve was fitted on that tag, audit BUG-064): [P(play 1 ahead), ...], whatever the games missed. */
  designated: number[];
  designatedCounts: number[];
  /** Everyone on reserve pooled by weeks ahead (the variant without the two dimensions). */
  pooled: number[];
  pooledCounts: number[];
  /** Everyone on reserve by the week of the season they are on reserve in (the season's-end study; a factor over `pooled`). */
  byWeek?: Record<SeasonBucket, number[]>;
  weekCounts?: Record<SeasonBucket, number[]>;
  shrink: number;
}

export interface IrSample {
  /** Games missed in a row before this week. */
  missed: number;
  designated: boolean;
  /** The week of the season the player is on reserve in, when known (for the season's-end factor). */
  week?: number;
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
    if (s.week !== undefined) add(`week:${seasonBucket(s.week)}|${s.ahead}`, s.played);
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
  if ([...SEASON_BUCKETS].some((b) => counts(`week:${b}`).some((c) => c > 0))) {
    // Each season bucket shrinks toward the fitted pooled curve.
    out.byWeek = {} as Record<SeasonBucket, number[]>;
    out.weekCounts = {} as Record<SeasonBucket, number[]>;
    for (const b of SEASON_BUCKETS) {
      out.byWeek[b] = curve(`week:${b}`, out.pooled);
      out.weekCounts[b] = counts(`week:${b}`);
    }
  }
  return out;
}

export type IrVariant = "pooled" | "missed" | "missed+designated" | "pooled+designated" | "missed+designated+week";

/**
 * P(play `ahead` weeks from now) for a player on reserve now, under one of the study's variants. The
 * live one is `missed+designated` (docs/MODEL.md → "IR return timing": the designated-for-return
 * curve when Yahoo shows the tag, else the curve for the games already missed in a row).
 */
export function irPlayProbabilityAhead(ir: IrReturn, who: { missed?: number; designated: boolean; week?: number }, ahead: number, variant: IrVariant = "missed+designated"): number {
  const i = Math.min(Math.max(1, Math.round(ahead)), PERSISTENCE_HORIZON) - 1;
  const base = who.designated && variant !== "pooled" && variant !== "missed"
    ? ir.designated[i]!
    : variant === "pooled" || variant === "pooled+designated" ? ir.pooled[i]! : ir.byMissed[irMissedBucket(who.missed ?? 0)][i]!;
  if (variant === "missed+designated+week" && ir.byWeek && who.week !== undefined && ir.pooled[i]! > 0) {
    return Math.min(1, base * (ir.byWeek[seasonBucket(who.week)][i]! / ir.pooled[i]!));
  }
  return base;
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
  /** The report's primary injury, when known; grouped by `injuryGroup` for the by-injury curves. */
  injury?: string;
}

/**
 * Empirical P(play | status, weeks ahead), shrunk toward the prior with `shrink` pseudo-observations.
 * With `byInjury`, also one curve per injury group and status, shrunk toward that status's fitted
 * curve (a thin group stays at the pooled curve).
 */
export function fitPersistence(samples: Iterable<PersistenceSample>, opts: { shrink?: number; byInjury?: boolean } = {}): InjuryPersistence {
  const prior = defaultPersistence();
  const shrink = opts.shrink ?? prior.shrink;
  const n = new Map<string, number>();
  const k = new Map<string, number>();
  const add = (key: string, played: boolean) => {
    n.set(key, (n.get(key) ?? 0) + 1);
    if (played) k.set(key, (k.get(key) ?? 0) + 1);
  };
  for (const s of samples) {
    if (s.ahead < 1 || s.ahead > PERSISTENCE_HORIZON) continue;
    add(`${s.status}|${s.ahead}`, s.played);
    if (opts.byInjury) add(`${s.status}|${injuryGroup(s.injury)}|${s.ahead}`, s.played);
  }
  const out: InjuryPersistence = { rates: {} as InjuryPersistence["rates"], counts: {} as InjuryPersistence["counts"], shrink, afterIr: prior.afterIr };
  for (const s of AHEAD_STATUSES) {
    out.rates[s] = prior.rates[s].map((p, i) => ((k.get(`${s}|${i + 1}`) ?? 0) + shrink * p) / ((n.get(`${s}|${i + 1}`) ?? 0) + shrink));
    out.counts[s] = prior.rates[s].map((_, i) => n.get(`${s}|${i + 1}`) ?? 0);
  }
  if (opts.byInjury) {
    out.byInjury = {} as NonNullable<InjuryPersistence["byInjury"]>;
    out.injuryCounts = {} as NonNullable<InjuryPersistence["injuryCounts"]>;
    for (const s of AHEAD_STATUSES) {
      out.byInjury[s] = {} as Record<InjuryGroup, number[]>;
      out.injuryCounts[s] = {} as Record<InjuryGroup, number[]>;
      for (const g of INJURY_GROUPS) {
        out.byInjury[s][g] = out.rates[s].map((p, i) => ((k.get(`${s}|${g}|${i + 1}`) ?? 0) + shrink * p) / ((n.get(`${s}|${g}|${i + 1}`) ?? 0) + shrink));
        out.injuryCounts[s][g] = out.rates[s].map((_, i) => n.get(`${s}|${g}|${i + 1}`) ?? 0);
      }
    }
  }
  return out;
}

/**
 * P(play `ahead` weeks from now) for a player whose final report this week says `status`. No tag ->
 * undefined: the caller's healthy rate applies. `injury`: the report's primary injury, routed to the
 * group curve when the fit has one. `onIr`: the fitted return curve for the games he has already
 * `missed` and whether he is `designated` for return; without a fitted `ir` block, 0 through the IR
 * minimum and `afterIr` beyond it.
 */
export function playProbabilityAhead(p: InjuryPersistence, status: GameStatus, ahead: number, opts: { onIr?: boolean; missed?: number; designated?: boolean; injury?: string } = {}): number | undefined {
  const k = Math.max(1, Math.round(ahead));
  if (opts.onIr) {
    if (p.ir) return irPlayProbabilityAhead(p.ir, { missed: opts.missed, designated: opts.designated ?? false }, k);
    return k <= IR_MINIMUM_WEEKS ? 0 : p.afterIr;
  }
  if (status === "") return undefined;
  const curve = p.byInjury?.[status]?.[injuryGroup(opts.injury)] ?? p.rates[status];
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
