/**
 * Injury persistence: given this week's final report status (Q / D / O), the probability that the
 * player plays k weeks from now. Feeds the rest-of-season forecast, where before this deep dive every
 * later week assumed "healthy". Fitted on the startable tier by `@fa/backtest` (`persistenceSamples`
 * / `fitPersistence`); the evidence and the decision are in docs/MODEL.md → "Injury persistence".
 * The games already missed were tested as a second dimension and did not help (same doc), so the
 * curve is status × weeks ahead only. A player on injured reserve is handled by `IR_MINIMUM_WEEKS`.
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
  /** P(play) in the weeks after the IR minimum, when a player is on injured reserve now (an assumption, see docs/MODEL.md). */
  afterIr: number;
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
 * undefined: the caller's healthy rate applies. `onIr`: 0 through the IR minimum, `afterIr` beyond it.
 */
export function playProbabilityAhead(p: InjuryPersistence, status: GameStatus, ahead: number, opts: { onIr?: boolean } = {}): number | undefined {
  const k = Math.max(1, Math.round(ahead));
  if (opts.onIr) return k <= IR_MINIMUM_WEEKS ? 0 : p.afterIr;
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
