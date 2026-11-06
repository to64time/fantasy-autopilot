/**
 * A team's own pick by its strength now (the brainstorm study's B2 and B2-2nd, docs/BRAINSTORM-STUDY.md; Kyle, Nov 5
 * 2026: "Scale by ratio", "Build it, PR, merge, deploy", then for seconds "Yes, add it to the PR"): in this season's
 * draft and next season's, a pick is worth its round's value × the ratio for its round, horizon and original team's rank
 * on the league map (this season's lineup value, 1 = best), in buckets of five. Fitted on NBA box scores 2005-2026 with
 * the NBA's 3-2-1 lottery and second-round order (the league's, CBA Pg. 10-11); picks two or more seasons out keep the
 * round's value. No imports, so the site uses it as is (`@fa/planner/nba-pick-ranks`).
 */

/** The fit's `draft.byRank` block (nba-dynasty-v1.3), as the dynasty payload carries it to the site. */
export interface PickRankRatios {
  rule: "own-first-by-rank";
  /** Ranks per bucket (5: 1-5, 6-10, …). */
  bucket: number;
  /** Per horizon `k` (0 = this season's draft) and round (1 when absent: v1.3's rows), the ratio per bucket, best first. */
  horizons: Array<{ k: number; round?: 1 | 2; ratios: number[] }>;
  source?: string;
}

/**
 * The ratio for a pick: 1 unless its draft is `k` seasons from `currentSeason` (the season's end year; a pick in draft
 * `currentSeason` is this season's) with a ratio row for its round, and its original team's rank is known.
 */
export function pickRankRatio(byRank: PickRankRatios | undefined, pick: { year: number; round: 1 | 2 }, currentSeason: number, rank: number | undefined): number {
  if (!byRank || rank === undefined || !Number.isFinite(rank) || rank < 1) return 1;
  const row = byRank.horizons.find((h) => h.k === pick.year - currentSeason && (h.round ?? 1) === pick.round);
  if (!row || !row.ratios.length) return 1;
  const b = Math.min(row.ratios.length, Math.ceil(rank / byRank.bucket)) - 1;
  return row.ratios[b] ?? 1;
}

/** A pick's window values (from the round's table) scaled by its ratio, rounded as the table is. */
export function rankedPickValues(values: readonly number[], byRank: PickRankRatios | undefined, pick: { year: number; round: 1 | 2 }, currentSeason: number, rank: number | undefined): number[] {
  const r = pickRankRatio(byRank, pick, currentSeason, rank);
  return r === 1 ? [...values] : values.map((v) => Math.round(v * r));
}
