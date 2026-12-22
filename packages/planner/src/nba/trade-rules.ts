/**
 * Kyle's trade rules for the Hawks (Oct 31 2026; docs/TRADE-BRAINSTORM.md): `leagues/hawks/front-office.json` →
 * `trades`, read by the worker and carried to the site in the snapshots (no file reads on Vercel).
 */
import { type PickTermRules, parsePickTermRules } from "./pick-terms";

export interface HawksTradeRules {
  /** Per season of the window, this season first (Kyle: 0.5 / 0.7 / 0.9 / 1.0 / 1.0). */
  weights: number[];
  /** Every Hawks grade uses `weights`, today's ×decay grade shown beside. */
  weightsApply: "everywhere-both-shown";
  timeline: "stay-the-course";
  /** Sold first: every contract ending this season, and these by name. */
  sell: { expiring: boolean; names: string[] };
  untouchable: string[];
  picksOut: "freely-stepien";
  picksBack: Array<"rebuilders-firsts" | "near-firsts" | "far-firsts">;
  salaryIn: Array<"paid-to-take-bad-deals" | "any-for-2029-30-fit">;
  /** Up to this share of a player's year-1 salary kept by us (CBA Pg. 5), each use flagged. */
  withhold: { maxShare: number; flag: "ask-commissioner" };
  fairness: "lean-our-way-no-cap";
  maxPerSide: number;
  partners: Array<"trade-block" | "apron-2" | "contenders-for-our-vets" | "every-team">;
  layout: "ask-expected-walkaway";
  delivery: { page: "nightly"; digest: { day: "monday"; hourPt: number; perGroup: number } };
  reactions: "thumbs-reason";
  /**
   * Salary weighed in the League tab's ideas (Kyle, Nov 22 2026: every season by weight, at the league's going rate):
   * "shadow" ranks them as before and saves the salary-weighed ranking beside; "on" (by Kyle's word) ranks by it.
   */
  salaryCost?: "shadow" | "on";
  /**
   * Protected picks and swaps in the ideas (Kyle, Dec 21 2026; `pick-terms.ts`): which are made, the protections, and
   * whether an expiring vet may bring back a protected 1st. Defaults (`DEFAULT_PICK_TERM_RULES`) when absent.
   */
  pickTerms?: PickTermRules;
}

/** `n` seasons, each `decay` of the one before (Kyle's Oct 27 window, today's grade). */
export const decayWeights = (decay: number, n: number): number[] => Array.from({ length: n }, (_, i) => decay ** i);

/** The `trades` block, checked: weights one per season, each in [0, 1]; undefined when absent. */
export function parseTradeRules(raw: unknown, seasons: number): HawksTradeRules | undefined {
  if (raw === undefined || raw === null) return undefined;
  const r = raw as Partial<HawksTradeRules>;
  if (!Array.isArray(r.weights) || r.weights.length !== seasons || r.weights.some((w) => typeof w !== "number" || !(w >= 0 && w <= 1))) {
    throw new Error(`front-office.json trades.weights: ${seasons} numbers between 0 and 1, one per season of the window`);
  }
  if (!r.withhold || !(r.withhold.maxShare >= 0 && r.withhold.maxShare <= 0.5)) throw new Error("front-office.json trades.withhold.maxShare: at most 0.5 (CBA Pg. 5)");
  if (r.salaryCost !== undefined && r.salaryCost !== "shadow" && r.salaryCost !== "on") throw new Error('front-office.json trades.salaryCost: "shadow" or "on"');
  return { ...(r as HawksTradeRules), pickTerms: parsePickTermRules(r.pickTerms) };
}
