/**
 * A team's own first by its strength now (the brainstorm study's B2, docs/BRAINSTORM-STUDY.md; Kyle, Nov 5 2026: "Scale
 * by ratio", then "Build it, PR, merge, deploy"): in this season's draft and next season's, a first is worth its round's
 * value × the ratio for its original team's rank on the league map (this season's lineup value, 1 = best), in buckets
 * of five. Fitted on NBA box scores 2005-2026 with the NBA's 3-2-1 lottery (the league's, CBA Pg. 10-11); seconds and
 * picks two or more seasons out keep the round's value. No imports, so the site uses it as is
 * (`@fa/planner/nba-pick-ranks`).
 */

/** The fit's `draft.byRank` block (nba-dynasty-v1.3), as the dynasty payload carries it to the site. */
export interface PickRankRatios {
  rule: "own-first-by-rank";
  /** Ranks per bucket (5: 1-5, 6-10, …). */
  bucket: number;
  /** Per horizon `k` (0 = this season's draft), the ratio per bucket, best bucket first. */
  horizons: Array<{ k: number; ratios: number[] }>;
  source?: string;
}

/**
 * The ratio for a pick: 1 unless it is a first, its draft is `k` seasons from `currentSeason` (the season's end year;
 * a pick in draft `currentSeason` is this season's) with a ratio row, and its original team's rank is known.
 */
export function pickRankRatio(byRank: PickRankRatios | undefined, pick: { year: number; round: 1 | 2 }, currentSeason: number, rank: number | undefined): number {
  if (!byRank || pick.round !== 1 || rank === undefined || !Number.isFinite(rank) || rank < 1) return 1;
  const row = byRank.horizons.find((h) => h.k === pick.year - currentSeason);
  if (!row || !row.ratios.length) return 1;
  const b = Math.min(row.ratios.length, Math.ceil(rank / byRank.bucket)) - 1;
  return row.ratios[b] ?? 1;
}

/** A pick's window values (from the round's table) scaled by its ratio, rounded as the table is. */
export function rankedPickValues(values: readonly number[], byRank: PickRankRatios | undefined, pick: { year: number; round: 1 | 2 }, currentSeason: number, rank: number | undefined): number[] {
  const r = pickRankRatio(byRank, pick, currentSeason, rank);
  return r === 1 ? [...values] : values.map((v) => Math.round(v * r));
}
