/**
 * Free-agent bid points in the Moneyball Dynasty AAA league (Gwinnett). FODS's calculator (`/baseball/bid-calculator`,
 * read Dec 11 2026: "Minimum bid: 1.0 bid point"; the player page's script): points = years × AAV × the length's
 * multiplier / $1M, multipliers 1 year 2.0, 2 1.8, 3 1.6, 4 1.4, 5 1.2. The CBA (Free Agency): "Teams must increase
 * the point by 1 point for a new bid to be valid." Shared by the FODS connector (the bid it sends) and the planner (the
 * bid it proposes), so both price a bid the same way.
 */
export const BID_MULTIPLIERS: Readonly<Record<number, number>> = { 1: 2.0, 2: 1.8, 3: 1.6, 4: 1.4, 5: 1.2 };
/** The CBA's step: a new bid beats the high bid by a full point. */
export const BID_STEP_POINTS = 1;

/**
 * The points a new bid needs to pass a high bid: a full point over it. A figure from the player page's header is
 * rounded ("46" for a 46.30 bid; `exact: false`), so the high could be anything below the next whole number and that
 * is taken as the high. One rule for the planner's ask and the sender's check (audit X-16: the planner asked 47.00 over
 * a "46" header, the sender demanded 48.00 and failed the approved row each day). `exact` left out means exact (the Bid
 * History's rows and the pending page carry the hundredths).
 */
export function pointsToBeat(high: { points: number; exact?: boolean }): number {
  const base = high.exact === false ? Math.floor(high.points) + 1 : high.points;
  return Math.round((base + BID_STEP_POINTS) * 100) / 100;
}

/** A bid's points, to the hundredth as FODS shows them. */
export function bidPoints(years: number, aav: number): number {
  const m = BID_MULTIPLIERS[years];
  if (!m) throw new Error(`${years} years is not a FODS bid length (1-5)`);
  return Math.round(((years * aav * m) / 1e6) * 100) / 100;
}

/** The smallest AAV, rounded up to $10,000, whose bid reaches `points` at this length. */
export function aavForPoints(years: number, points: number): number {
  const m = BID_MULTIPLIERS[years];
  if (!m) throw new Error(`${years} years is not a FODS bid length (1-5)`);
  let aav = Math.ceil((points * 1e6) / (years * m) / 10_000) * 10_000;
  while (bidPoints(years, aav) < points) aav += 10_000;
  return aav;
}
