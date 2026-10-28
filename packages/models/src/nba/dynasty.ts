/**
 * Dynasty value for NBA players (docs/NBA-DYNASTY.md): a player's Fantrax points in each later season, scaled to an
 * 82-game season, from his last three seasons and his age (the aging curve), and a rookie's or a draft pick's from
 * the draft slot (the slot curve). The fit is `fixtures/models/nba-dynasty-v1.json`, written by
 * `pnpm backtest:nba:dynasty --write-fit`; the rules it may hold are the study's candidates, so the backtest and the
 * live grade share these functions.
 */

/** B0 persistence, B1 regression without age, A1 / A2 with age (A2 adds the per-game rate). */
export type AgingRule = "B0" | "B1" | "A1" | "A2";
export type DraftRule = "R0" | "S1";

/** A player's last three completed seasons (points scaled to 82 games; 0 = did not play) and his age in the last. */
export interface DynastyFeatures {
  /** `P_t`, `P_{t−1}`, `P_{t−2}`. */
  p0: number;
  p1: number;
  p2: number;
  /** 82 × points per game played in `t`; 0 when he did not play in `t`. */
  rate: number;
  /** Age on June 30 of season `t`'s end year. */
  age: number;
}

export interface AgingHorizon {
  /** Seasons ahead of the origin season. */
  k: number;
  coef: number[];
}

export interface DraftYear {
  /** Career year (1 = the rookie season). */
  y: number;
  /** S1: `c + b · exp(−λ (n − 1))` for overall pick `n`. */
  c: number;
  b: number;
  lambda: number;
  /** R0: the mean of each round. */
  round1: number;
  round2: number;
}

export interface DynastyFit {
  version: string;
  fittedAt: string;
  /** Kyle's window (Oct 27 2026): the current season and four more, each 0.9 of the one before. */
  window: { seasons: number; decay: number };
  aging: {
    rule: AgingRule;
    ageCenter: number;
    ageMin: number;
    ageMax: number;
    horizons: AgingHorizon[];
    /** A player with no game in the origin season who plays this season (docs/NBA-DYNASTY.md → A-2). */
    lostSeason?: "asIs" | "skip" | "skipAged";
  };
  draft: { rule: DraftRule; years: DraftYear[] };
  /** Season length used to scale a season's points (82). */
  seasonGames: number;
  notes?: string[];
}

export const DYNASTY_AGE = { center: 27, min: 19, max: 39 } as const;

/** The regression's design row for a rule (B1: 4 terms; A1: 4 × (1, x, x²); A2: 5 × (1, x, x²)). */
export function agingDesign(rule: Exclude<AgingRule, "B0">, f: DynastyFeatures, age: { center: number; min: number; max: number } = DYNASTY_AGE): number[] {
  const base = [1, f.p0, f.p1, f.p2];
  if (rule === "B1") return base;
  const x = Math.min(age.max, Math.max(age.min, f.age)) - age.center;
  const terms = rule === "A2" ? [...base, f.rate] : base;
  return terms.flatMap((t) => [t, t * x, t * x * x]);
}

/** Expected points (82-game scale) `k` seasons after the origin season; never below 0. */
export function projectSeasonAhead(fit: DynastyFit, f: DynastyFeatures, k: number): number {
  const { aging } = fit;
  if (aging.rule === "B0") return Math.max(0, f.p0);
  const h = aging.horizons.find((x) => x.k === k) ?? aging.horizons[aging.horizons.length - 1];
  if (!h) return Math.max(0, f.p0);
  const row = agingDesign(aging.rule, f, { center: aging.ageCenter, min: aging.ageMin, max: aging.ageMax });
  return Math.max(0, row.reduce((s, v, i) => s + v * (h.coef[i] ?? 0), 0));
}

/** Expected points of an NBA overall pick `n` (1-60) in its career year `y`; past the fitted years, the last one. */
export function draftSlotValue(fit: DynastyFit, n: number, y: number): number {
  const years = fit.draft.years;
  const d = years.find((x) => x.y === y) ?? years[years.length - 1];
  if (!d) return 0;
  if (fit.draft.rule === "R0") return Math.max(0, n <= 30 ? d.round1 : d.round2);
  return Math.max(0, d.c + d.b * Math.exp(-d.lambda * (n - 1)));
}

/** A pick whose slot is not known yet: the mean of its round's 30 slots (Kyle, Oct 27 2026). */
export function roundPickValue(fit: DynastyFit, round: 1 | 2, y: number): number {
  let s = 0;
  for (let n = round === 1 ? 1 : 31; n <= (round === 1 ? 30 : 60); n++) s += draftSlotValue(fit, n, y);
  return s / 30;
}

/** Age on June 30 of a season's end year (the NBA-Stats files' convention, docs/NBA-DYNASTY.md). */
export function ageInSeason(dateOfBirth: string, seasonEnd: number): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateOfBirth);
  if (!m) return undefined;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return seasonEnd - y - (mo > 6 || (mo === 6 && d > 30) ? 1 : 0);
}

/** The window's weights: `decay^i` for the current season (i = 0) and the ones after. */
export function windowWeights(fit: Pick<DynastyFit, "window">): number[] {
  return Array.from({ length: fit.window.seasons }, (_, i) => fit.window.decay ** i);
}
