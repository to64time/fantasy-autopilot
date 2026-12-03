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
export function teamValue<T = RosPlayerValue>(roster: readonly T[], weights: NbaTradeWeights, key: (p: T) => number = (p) => (p as RosPlayerValue).ros): number {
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

// ---- The dynasty window (docs/NBA-DYNASTY.md → "The grade with the window") ----

/** A player or a pick with a value in each season of the window (index 0 = the current season's rest of season). */
export interface DynastyAsset {
  id: string;
  name: string;
  kind: "player" | "pick";
  values: number[];
  /**
   * His values as MY side counts them when they differ (build C, Dec 3 2026: past his deal only if he re-signs;
   * `planResign`); every other count (their side, the currency test) reads `values`.
   */
  mine?: number[];
  note?: string;
  flags?: string[];
}

export interface NbaDynastySide {
  /** Everything counted for the side: its players, plus the picks it gives in this trade. */
  roster: readonly DynastyAsset[];
  gives: readonly string[];
}

export interface NbaDynastyTeamChange {
  bySeason: Array<{ season: number; before: number; after: number; delta: number }>;
  /** `Σ_s w_s · delta_s`. */
  delta: number;
  /** `delta / Σ_s w_s G_s`: the change per team game across the window. */
  perGame: number;
}

/**
 * How the other team's side is counted when it is not by my own weights (Kyle, Nov 5 2026, "Trades page matches
 * brainstorm"): the trade without its currency by their timeline's weights, plus what the currency (picks, rising young
 * players) adds by the league's, in their window's points a game: the brainstorm's rule (`nba/brainstorm.ts`).
 */
export interface TheirWindow {
  /** Their timeline's weights per season (`timelineWeights`: contender ×0.5, middle ×0.8, rebuilder ×0.9 with this season at 0.5). */
  weights: readonly number[];
  /** The timeline's name, for the reasons. */
  timeline?: string;
  /** Trade currency and the weights its effect counts by (the league's ×decay); without it, all by `weights`. */
  currency?: { isCurrency: (a: DynastyAsset) => boolean; weights: readonly number[] };
}

export interface NbaDynastyGrade {
  seasons: number[];
  weights: number[];
  /** Set when their side was counted by their own window, not `weights`. */
  theirWindow?: { weights: number[]; timeline?: string; currencyWeights?: number[] };
  /** Games left this season (the window's first `G`); later seasons count 82. */
  gamesLeft: number;
  my: NbaDynastyTeamChange;
  their: NbaDynastyTeamChange;
  verdict: "accept" | "consider" | "reject";
  reasons: string[];
  give: DynastyAsset[];
  get: DynastyAsset[];
  /** Accept at +this per game, reject at −this: today's ±40 over ~75 games left, carried over (heuristic). */
  perGameThreshold: number;
}

export const NBA_DYNASTY_PER_GAME = 0.5;

const label = (s: number) => `${s - 1}-${String(s % 100).padStart(2, "0")}`;

export function gradeNbaDynastyTrade(me: NbaDynastySide, them: NbaDynastySide, opts: { seasons: number[]; weights: number[]; gamesLeft: number; lineup?: NbaTradeWeights; perGame?: number; theirs?: TheirWindow }): NbaDynastyGrade {
  const lineup = opts.lineup ?? NBA_TRADE_WEIGHTS;
  const threshold = opts.perGame ?? NBA_DYNASTY_PER_GAME;
  const pick = (side: NbaDynastySide) => side.gives.map((id) => side.roster.find((a) => a.id === id) ?? { id, name: id, kind: "player" as const, values: opts.seasons.map(() => 0), note: "unknown id" });
  const give = pick(me);
  const get = pick(them);
  const games = opts.seasons.map((_, i) => (i === 0 ? opts.gamesLeft : 82));
  const denom = opts.weights.reduce((s, w, i) => s + w * games[i]!, 0);
  // My side counts each asset as I would (`mine`: past a player's deal only if he re-signs, build C); theirs by `values`.
  const change = (side: NbaDynastySide, incoming: DynastyAsset[], own = false): NbaDynastyTeamChange => {
    const v = (a: DynastyAsset, i: number) => ((own ? a.mine : undefined) ?? a.values)[i] ?? 0;
    const after = [...side.roster.filter((a) => !side.gives.includes(a.id)), ...incoming];
    const bySeason = opts.seasons.map((season, i) => {
      const before = teamValue(side.roster, lineup, (a) => v(a, i));
      const afterV = teamValue(after, lineup, (a) => v(a, i));
      return { season, before, after: afterV, delta: afterV - before };
    });
    const delta = bySeason.reduce((s, x, i) => s + opts.weights[i]! * x.delta, 0);
    return { bySeason, delta, perGame: denom ? delta / denom : 0 };
  };
  const my = change(me, get, true);
  // Their side by their own window (the brainstorm's rule) when asked: the trade without its currency by their timeline
  // (the picks they would give taken off their roster, as the brainstorm counts them), plus what the currency adds by
  // the league's weights, over their timeline's games. `bySeason` stays the whole trade's change.
  const theirOwn = (tw: TheirWindow): NbaDynastyTeamChange => {
    const whole = change(them, give);
    const cur = (a: DynastyAsset) => !!tw.currency?.isCurrency(a);
    const restSide: NbaDynastySide = { roster: them.roster.filter((a) => !(a.kind === "pick" && them.gives.includes(a.id))), gives: them.gives.filter((id) => !cur(get.find((a) => a.id === id) ?? { id, name: id, kind: "player", values: [] })) };
    const restAfter = [...restSide.roster.filter((a) => !restSide.gives.includes(a.id)), ...give.filter((a) => !cur(a))];
    const rest = opts.seasons.map((_, i) => teamValue(restAfter, lineup, (a) => a.values[i] ?? 0) - teamValue(restSide.roster, lineup, (a) => a.values[i] ?? 0));
    const currency = whole.bySeason.map((x, i) => x.delta - rest[i]!);
    const den = tw.weights.reduce((s, w, i) => s + w * games[i]!, 0);
    const cw = tw.currency?.weights ?? tw.weights;
    const delta = rest.reduce((s, d, i) => s + tw.weights[i]! * d, 0) + currency.reduce((s, d, i) => s + cw[i]! * d, 0);
    return { bySeason: whole.bySeason, delta, perGame: den ? delta / den : 0 };
  };
  const their = opts.theirs ? theirOwn(opts.theirs) : change(them, give);
  const r1 = (x: number) => (x >= 0 ? "+" : "") + (Math.round(x * 10) / 10).toFixed(1);
  const reasons: string[] = [];
  let verdict: NbaDynastyGrade["verdict"];
  const span = `over ${label(opts.seasons[0]!)} to ${label(opts.seasons[opts.seasons.length - 1]!)} (seasons weighted ${opts.weights.map((w) => w.toFixed(2)).join(" / ")})`;
  if (my.perGame >= threshold) {
    verdict = "accept";
    reasons.push(`my lineup gains ${r1(my.perGame)} points a game ${span}`);
  } else if (my.perGame <= -threshold) {
    verdict = "reject";
    reasons.push(`my lineup loses ${r1(-my.perGame)} points a game ${span}`);
  } else {
    verdict = "consider";
    reasons.push(`close ${span}: ${r1(my.perGame)} points a game for me`);
  }
  const seasonsText = my.bySeason.map((x) => `${label(x.season)} ${r1(x.delta)}`).join(", ");
  reasons.push(`by season (lineup-weighted points): ${seasonsText}`);
  if (their.perGame <= -threshold) reasons.push(`they lose ${r1(-their.perGame)} a game: unlikely to accept as is`);
  else if (their.perGame > 0) reasons.push(`they also gain ${r1(their.perGame)} a game`);
  if (opts.theirs) {
    const w = (xs: readonly number[]) => xs.map((x) => x.toFixed(2)).join(" / ");
    reasons.push(`their side by their own window${opts.theirs.timeline ? ` (${opts.theirs.timeline})` : ""}, seasons weighted ${w(opts.theirs.weights)}${opts.theirs.currency ? `; their picks and rising young players at the league's ${w(opts.theirs.currency.weights)}` : ""}: the brainstorm's rule`);
  }
  for (const a of [...give, ...get]) for (const f of a.flags ?? []) reasons.push(`${a.name}: ${f}`);
  if ([...give, ...get].some((a) => a.kind === "pick")) reasons.push("picks are valued by their round, not their slot (the order is not known yet): the spread of the round's real outcomes in a lineup (nba-dynasty-v1.2), or the round's average slot on an older fit");
  const unknown = [...give, ...get].filter((a) => a.note === "unknown id");
  if (unknown.length) reasons.push(`unknown ids: ${unknown.map((a) => a.id).join(", ")}`);
  const theirWindow = opts.theirs ? { weights: [...opts.theirs.weights], ...(opts.theirs.timeline ? { timeline: opts.theirs.timeline } : {}), ...(opts.theirs.currency ? { currencyWeights: [...opts.theirs.currency.weights] } : {}) } : undefined;
  return { seasons: opts.seasons, weights: opts.weights, ...(theirWindow ? { theirWindow } : {}), gamesLeft: opts.gamesLeft, my, their, verdict, reasons, give, get, perGameThreshold: threshold };
}
