/**
 * Grading an NBA trade for the Hawks on rest-of-season values (`nbaRestOfSeason`). A team's value is lineup-weighted:
 * the players a nightly lineup leans on count in full, the rest at `benchWeight` (they play when a starter sits or
 * rests; the two-day matchups make depth worth something, not everything). The verdict compares my gain with the other
 * side's: a trade nobody else would accept is not a plan. **Heuristic, not fitted**: the weights are data here so a
 * study can replace them; dynasty considerations (age, contracts, picks, the cap) are Kyle's and the CBA's, not this.
 */
import type { RosPlayerValue } from "./ros";

// The site imports this file alone (`@fa/planner/nba-trade`): types only from the rest of the package.
export type { RosPlayerValue } from "./ros";

export interface NbaTradeWeights {
  /** Players counted in full, best ROS first (6 starters on Fantrax). */
  starters: number;
  benchWeight: number;
  /** My gain (points of ROS) for "accept"; below −`consider` is "reject"; between is "consider". */
  acceptGain: number;
  considerLoss: number;
}

export const NBA_TRADE_WEIGHTS: NbaTradeWeights = { starters: 6, benchWeight: 0.3, acceptGain: 40, considerLoss: 40 };

export interface NbaTradeSide {
  /** Everyone on the roster (main roster; IR included with its own ROS). */
  roster: readonly RosPlayerValue[];
  /** Ids leaving this side. */
  gives: readonly string[];
}

export interface NbaTradeGrade {
  my: { before: number; after: number; delta: number; horizonDelta: number };
  their: { before: number; after: number; delta: number; horizonDelta: number };
  /** ROS of what I give and get, unweighted. */
  giveRos: number;
  getRos: number;
  verdict: "accept" | "consider" | "reject";
  reasons: string[];
  weights: NbaTradeWeights;
}

/** Lineup-weighted value of a roster: the top `starters` by ROS in full, the rest at `benchWeight`. */
export function teamValue(roster: readonly RosPlayerValue[], weights: NbaTradeWeights, key: (p: RosPlayerValue) => number = (p) => p.ros): number {
  const sorted = [...roster].map(key).sort((a, b) => b - a);
  return sorted.reduce((s, v, i) => s + (i < weights.starters ? v : weights.benchWeight * v), 0);
}

export function gradeNbaTrade(me: NbaTradeSide, them: NbaTradeSide, weights: NbaTradeWeights = NBA_TRADE_WEIGHTS): NbaTradeGrade {
  const pick = (side: NbaTradeSide) => side.gives.map((id) => side.roster.find((p) => p.id === id) ?? missing(id));
  const give = pick(me);
  const get = pick(them);
  const after = (side: NbaTradeSide, incoming: RosPlayerValue[]) => [...side.roster.filter((p) => !side.gives.includes(p.id)), ...incoming];
  const myAfter = after(me, get);
  const theirAfter = after(them, give);
  const horizon = (p: RosPlayerValue) => p.horizon;
  const my = { before: teamValue(me.roster, weights), after: teamValue(myAfter, weights), delta: 0, horizonDelta: teamValue(myAfter, weights, horizon) - teamValue(me.roster, weights, horizon) };
  my.delta = my.after - my.before;
  const their = { before: teamValue(them.roster, weights), after: teamValue(theirAfter, weights), delta: 0, horizonDelta: teamValue(theirAfter, weights, horizon) - teamValue(them.roster, weights, horizon) };
  their.delta = their.after - their.before;
  const reasons: string[] = [];
  const r1 = (x: number) => Math.round(x * 10) / 10;
  let verdict: NbaTradeGrade["verdict"];
  if (my.delta >= weights.acceptGain) {
    verdict = "accept";
    reasons.push(`my lineup-weighted rest of season rises by ${r1(my.delta)} points`);
  } else if (my.delta <= -weights.considerLoss) {
    verdict = "reject";
    reasons.push(`my lineup-weighted rest of season falls by ${r1(-my.delta)} points`);
  } else {
    verdict = "consider";
    reasons.push(`close on rest-of-season value (${r1(my.delta)} for me)`);
  }
  if (their.delta < -weights.considerLoss) reasons.push(`they lose ${r1(-their.delta)}: unlikely to accept as is`);
  else if (their.delta > 0) reasons.push(`they also gain ${r1(their.delta)}`);
  if (Math.sign(my.horizonDelta) !== Math.sign(my.delta) && Math.abs(my.horizonDelta) >= 5) reasons.push(`next 7 days go the other way (${r1(my.horizonDelta)}): injuries or schedule`);
  const unknown = [...give, ...get].filter((p) => p.note === "unknown player id");
  if (unknown.length) reasons.push(`unknown ids: ${unknown.map((p) => p.id).join(", ")}`);
  return { my, their, giveRos: give.reduce((s, p) => s + p.ros, 0), getRos: get.reduce((s, p) => s + p.ros, 0), verdict, reasons, weights };
}

function missing(id: string): RosPlayerValue {
  return { id, name: id, gamesRemaining: 0, perGame: 0, pPlay: 0, ros: 0, horizonGames: 0, horizon: 0, note: "unknown player id" };
}
