/**
 * Market values for the Hawks' trades (Kyle, Dec 22 2026: "your trade value is so far off"; his "ok i like all these" to
 * the six ideas; docs/NBA-MARKET-VALUES.md → MV): what this league's GMs pay, fit on their own trades, in units of a
 * 2027 1st. Our projection says what a player will score; this says what he is worth in a trade here.
 *
 * A player: each season's points a game over a replacement level, raised to a power (a star is worth more than two
 * role players adding up to his points), over this season's games left and up to nine more seasons at the league's
 * ×0.9, less what his contract costs when the fit says GMs count it. A pick: a 1st is one unit, a 2nd `p2`, each
 * discounted ×0.9 a year from the current draft, never cut off at a window (a 2033 1st bought LaVine). The same
 * function the study fits (`@fa/backtest` `nba-market.ts`) is what the live ideas use.
 */

/** The fitted numbers (`fixtures/models/nba-market-v1.json`). */
export interface NbaMarketFit {
  version: string;
  /** Scale: a 2027 1st is 1. */
  k: number;
  /** Replacement level, points a game. */
  replacement: number;
  /** Power on the points a game over replacement (1 = linear; above 1, a star premium). */
  alpha: number;
  /** A 2nd's worth in 1sts. */
  second: number;
  /** This season's weight against the later ones (1 = the same). */
  now: number;
  /** A 1st's worth per $10M of salary a season (0 = GMs do not price the contract). */
  salary: number;
  /** The fixed parts of the form (the study's, never fit). */
  form: { availability: number; decay: number; laterSeasons: number; tailSeasons: number; firstYear: number };
}

/** A player as the nightly map has him: this season's points a game and rest-of-season points, the dynasty curve's later seasons, his salary by season. */
export interface NbaMarketPlayer {
  perGame: number;
  /** This season's rest-of-season points (availability in). */
  ros: number;
  /** The dynasty layer's 82-game-scale points, next season first. */
  later: readonly number[];
  /** This season's NBA games left for his team (for the salary's share this season). */
  gamesRemaining?: number;
  /** Salary by season, this season first; cap holds and qualifying offers out. */
  salary?: readonly number[];
  /** The share of this season's salary the sender keeps (CBA Pg. 5: up to half). */
  keepShare?: number;
}

export interface NbaMarketPick {
  year: number;
  round: 1 | 2;
}

/** The form's fixed numbers (docs/NBA-MARKET-VALUES.md → MV). */
export const NBA_MARKET_FORM = { availability: 0.75, decay: 0.9, laterSeasons: 4, tailSeasons: 5, firstYear: 2027 } as const;

/** Points a game by season (this season first) and the games each season counts. */
export function marketSeasons(p: Pick<NbaMarketPlayer, "perGame" | "ros" | "later">, form: NbaMarketFit["form"] = NBA_MARKET_FORM): Array<{ perGame: number; games: number }> {
  const full = 82 * form.availability;
  const out: Array<{ perGame: number; games: number }> = [{ perGame: p.perGame, games: p.perGame > 0 ? Math.max(0, p.ros) / p.perGame : 0 }];
  const later = Array.from({ length: form.laterSeasons }, (_, i) => Math.max(0, p.later[i] ?? 0) / full);
  for (const g of later) out.push({ perGame: g, games: full });
  const p4 = later[later.length - 1] ?? 0;
  const p3 = later[later.length - 2] ?? 0;
  const q = p3 > 0 ? Math.min(1, p4 / p3) : 0;
  for (let t = 1; t <= form.tailSeasons; t++) out.push({ perGame: p4 * q ** t, games: full });
  return out;
}

/** The player's worth on the court, before his contract. */
export function marketPlayValue(p: Pick<NbaMarketPlayer, "perGame" | "ros" | "later">, fit: Pick<NbaMarketFit, "k" | "replacement" | "alpha" | "now" | "form">): number {
  const seasons = marketSeasons(p, fit.form);
  let sum = 0;
  seasons.forEach((s, i) => {
    const u = (s.games * Math.max(0, s.perGame - fit.replacement) ** fit.alpha) / 82;
    sum += i === 0 ? fit.now * u : fit.form.decay ** i * u;
  });
  return fit.k * sum;
}

/** What his contract costs the team that holds him (this season's part by games left, less the share the sender keeps). */
export function marketSalaryCost(p: Pick<NbaMarketPlayer, "salary" | "gamesRemaining" | "keepShare">, fit: Pick<NbaMarketFit, "salary" | "form">): number {
  if (!fit.salary || !p.salary) return 0;
  let cost = 0;
  for (let s = 0; s <= fit.form.laterSeasons && s < p.salary.length; s++) {
    const share = s === 0 ? Math.min(1, (p.gamesRemaining ?? 82) / 82) * (1 - (p.keepShare ?? 0)) : 1;
    cost += fit.form.decay ** s * share * (p.salary[s] ?? 0);
  }
  return (fit.salary * cost) / 10_000_000;
}

/** A player's market value in 1sts (his play less his contract). */
export function marketPlayerValue(p: NbaMarketPlayer, fit: NbaMarketFit): number {
  return marketPlayValue(p, fit) - marketSalaryCost(p, fit);
}

/** A pick's market value in 1sts: a 1st one, a 2nd `second`, ×decay a year after the current draft; never cut off. */
export function marketPickValue(pick: NbaMarketPick, fit: Pick<NbaMarketFit, "second" | "form">): number {
  const years = Math.max(0, pick.year - fit.form.firstYear);
  return (pick.round === 1 ? 1 : fit.second) * fit.form.decay ** years;
}

export type NbaMarketAsset = ({ kind: "player" } & NbaMarketPlayer) | ({ kind: "pick" } & NbaMarketPick) | { kind: "missing" };

/**
 * What one side sends, in 1sts: its players and picks. Money the sender keeps on a player is in that player's contract
 * cost (the receiver pays the rest), counted once (the MV amendment of Dec 22, before the run).
 */
export function marketSideValue(sent: readonly NbaMarketAsset[], fit: NbaMarketFit): number {
  let v = 0;
  for (const a of sent) {
    if (a.kind === "player") v += marketPlayerValue(a, fit);
    else if (a.kind === "pick") v += marketPickValue(a, fit);
  }
  return v;
}

/** The floor in the log ratio (a tenth of a 1st), so two sides of near nothing compare as even. */
export const MARKET_EPS = 0.1;

/** ln(what A sends ÷ what B sends), each side floored at `MARKET_EPS` above 0 (negative sums count as 0). */
export function marketLogRatio(aSent: number, bSent: number): number {
  return Math.log(Math.max(0, aSent) + MARKET_EPS) - Math.log(Math.max(0, bSent) + MARKET_EPS);
}
