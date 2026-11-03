/**
 * Trade grading: what a trade does to each side's best legal lineup over the remaining weeks.
 * Pure arithmetic on per-week values; the caller supplies the values (the planner carries this
 * week's forecast forward, zero on byes). Verdicts follow Kyle's rule: clearly losing offers are
 * rejected outright, clearly winning ones are recommended, everything else is "consider"; Kyle
 * approves every send either way, and a protected player is never offered.
 */
import { type RosterPlayer, type Ruleset, rosterCapacity } from "@fa/rules";
import { optimizeLineup } from "./lineup";
import { type RosterSimPlayer, type RosterValueOptions, rosterValue } from "./rosterValue";
import { assessMarket, type MarketTag, type MarketView, pAccept } from "./market";

export interface TradePlayer extends RosterPlayer {
  name: string;
  /** Expected points in each remaining week (index 0 = the current week), 0 on a bye. */
  weekly: readonly number[];
  /**
   * The same before the week weights (`weekly` = base × the weights it was valued under, mine): present when the other
   * side is valued with weights of its own (`TradeOptions.theirs`), which re-weight it on the expectation path (audit
   * BUG-032). Absent = `weekly` is read as is, on both sides.
   */
  base?: readonly number[];
  /**
   * Inputs for the availability-simulated valuation (docs/MODEL.md → A-ii): the unweighted mean when he
   * plays and P(play) per week (0 on a bye), and for a backup running back his lead. Absent in older snapshots.
   */
  sim?: { meanIfPlays: readonly number[]; pPlay: readonly number[]; lead?: RosterSimPlayer["lead"] };
}

/** How a roster is valued: the best lineup of expectations (shipped) or the availability simulation (study variant). */
export type Valuation = "expected" | "simulated";

export interface ValuationOptions {
  /** Default "expected". "simulated" applies when every player on the roster carries `sim`; otherwise the expectation is used. */
  valuation?: Valuation;
  /** Availability draws per week for the simulation (0 = the expectation path, exactly). */
  draws?: number;
  /** Common-random-number key (season | fit version live); a player's draws are identical on every roster under one key. */
  seedKey?: string;
  /** Share of the lead's mean a backup inherits in draws where the lead is out (0 = no handcuff block). */
  handcuffShare?: number;
  /** The week number of `weekly[0]`, the seed's week part (default 0: the index). */
  firstWeek?: number;
  /** Weight on each week (the planner's playoff weights); `weekly` already carries them, the simulation applies them itself. */
  weights?: readonly number[];
  /** Shared uniform cache for many valuations under one key (`uniformCache()`). */
  cache?: RosterValueOptions["cache"];
  /**
   * Expectation path only: value each week as `base × rebase[w]` instead of `weekly` (the other side's own week weights,
   * audit BUG-032); a player without `base` keeps `weekly`.
   */
  rebase?: readonly number[];
}

/** One side's own week weights: its chance of playing each week (playoff odds) and their sum, its per-week divisor. */
export interface SideWeights {
  weights: readonly number[];
  weeksEquivalent: number;
}

export interface TradeOffer {
  /** Canonical ids leaving my roster. */
  give: readonly string[];
  /** Canonical ids joining it. */
  get: readonly string[];
}

export interface SideGrade {
  before: number;
  after: number;
  delta: number;
  /** delta / weeks: the number the verdict thresholds are set on. */
  perWeek: number;
  rosterAfter: number;
  /** Players over the roster limit after the trade (drops needed before it can go through). */
  overCapacity: number;
  /** Weeks in which a starter slot could not be filled after the trade but could before. */
  unfillableWeeks: number[];
}

export type TradeVerdict = "accept" | "consider" | "reject";

export interface TradeGrade {
  weeks: number;
  mine: SideGrade;
  theirs: SideGrade;
  issues: string[];
  verdict: TradeVerdict;
  reason: string;
}

export interface TradeOptions {
  protectedIds?: readonly string[];
  /** Gain per week at or above which the trade is recommended (default 1.5, the streaming threshold). */
  acceptPerWeek?: number;
  /** Loss per week at or below which the offer is rejected without asking (default -2). */
  rejectPerWeek?: number;
  /** Loss per week for the other side beyond which a proposal is flagged as unlikely to pass (default -2). */
  unfairPerWeek?: number;
  /** Divisor for the per-week numbers when the weekly values are weighted (sum of the weights); default = the number of weeks. */
  weeksEquivalent?: number;
  /**
   * The other side's own week weights (its playoff odds, audit BUG-032): its side is valued in the weeks it will play,
   * not mine, and divided by its own week-equivalents. Absent = both sides on mine (`weights` / `weeksEquivalent`), as before.
   */
  theirs?: SideWeights;
}

/**
 * Season value of a roster: the best legal lineup's total in each week, summed. With
 * `valuation: "simulated"` (and `draws` > 0, and every player carrying `sim`) the availability
 * simulation of `rosterValue` instead; the expectation path otherwise, so `draws: 0` equals it exactly.
 */
export function seasonValue(rs: Ruleset, roster: readonly TradePlayer[], weeks: number, opts: ValuationOptions = {}): { total: number; unfillable: number[] } {
  if (opts.valuation === "simulated" && (opts.draws ?? 0) > 0 && roster.length && roster.every((p) => p.sim)) {
    const first = opts.firstWeek ?? 0;
    const labels = Array.from({ length: weeks }, (_, i) => first + i);
    const players: RosterSimPlayer[] = roster.map((p) => ({ id: p.id, positions: p.positions, status: p.status, meanIfPlays: p.sim!.meanIfPlays, pPlay: p.sim!.pPlay, lead: p.sim!.lead }));
    const v = rosterValue(rs, players, { weeks: labels, weights: opts.weights, draws: opts.draws!, seedKey: opts.seedKey ?? "", handcuffShare: opts.handcuffShare, cache: opts.cache });
    return { total: v.total, unfillable: v.unfillable };
  }
  let total = 0;
  const unfillable: number[] = [];
  // Weeks with the same values (no bye, same status) share one optimization.
  const seen = new Map<string, { total: number; empty: boolean }>();
  const rebase = opts.rebase;
  const at = rebase ? (p: TradePlayer, w: number) => (p.base ? (p.base[w] ?? 0) * (rebase[w] ?? 0) : p.weekly[w] ?? 0) : (p: TradePlayer, w: number) => p.weekly[w] ?? 0;
  for (let w = 0; w < weeks; w++) {
    const valued = roster.map((p) => ({ id: p.id, positions: p.positions, status: p.status, value: at(p, w) }));
    const key = valued.map((p) => p.value).join(",");
    let r = seen.get(key);
    if (!r) {
      const o = optimizeLineup(rs, valued);
      r = { total: Number.isFinite(o.total) ? o.total : 0, empty: o.violations.some((v) => v.code === "empty-starter-slot") };
      seen.set(key, r);
    }
    total += r.total;
    if (r.empty) unfillable.push(w);
  }
  return { total, unfillable };
}

function apply(roster: readonly TradePlayer[], out: readonly string[], inn: readonly TradePlayer[]): TradePlayer[] {
  return [...roster.filter((p) => !out.includes(p.id)), ...inn];
}

type Baseline = ReturnType<typeof seasonValue>;

function side(rs: Ruleset, before: readonly TradePlayer[], out: readonly string[], inn: readonly TradePlayer[], weeks: number, baseline: Baseline | undefined, weeksEquivalent: number | undefined, valuation: ValuationOptions): SideGrade {
  const after = apply(before, out, inn);
  const b = baseline ?? seasonValue(rs, before, weeks, valuation);
  const a = seasonValue(rs, after, weeks, valuation);
  const delta = a.total - b.total;
  const divisor = weeksEquivalent ?? weeks;
  return {
    before: b.total, after: a.total, delta, perWeek: divisor ? delta / divisor : 0,
    rosterAfter: after.length, overCapacity: Math.max(0, after.length - rosterCapacity(rs)),
    unfillableWeeks: a.unfillable.filter((w) => !b.unfillable.includes(w)),
  };
}

/** The valuation part of the options, handed to every `seasonValue` call of a grade. */
export function valuationOf(opts: ValuationOptions): ValuationOptions {
  return { valuation: opts.valuation, draws: opts.draws, seedKey: opts.seedKey, handcuffShare: opts.handcuffShare, firstWeek: opts.firstWeek, weights: opts.weights, cache: opts.cache };
}

/**
 * The other side's valuation: with its own weights (audit BUG-032), the simulation weights its weeks by them and the
 * expectation re-weights each player's `base`; without them, mine exactly.
 */
export function theirValuation(valuation: ValuationOptions, theirs: SideWeights | undefined): ValuationOptions {
  return theirs ? { ...valuation, weights: theirs.weights, rebase: theirs.weights } : valuation;
}

export function gradeTrade(rs: Ruleset, mine: readonly TradePlayer[], theirs: readonly TradePlayer[], offer: TradeOffer, opts: TradeOptions & ValuationOptions & { baselines?: { mine: Baseline; theirs: Baseline } } = {}): TradeGrade {
  const weeks = horizon(mine, theirs);
  const valuation = valuationOf(opts);
  const acceptAt = opts.acceptPerWeek ?? 1.5;
  const rejectAt = opts.rejectPerWeek ?? -2;
  const unfairAt = opts.unfairPerWeek ?? -2;
  const issues: string[] = [];
  const myById = new Map(mine.map((p) => [p.id, p]));
  const theirById = new Map(theirs.map((p) => [p.id, p]));
  for (const id of offer.give) {
    if (!myById.has(id)) issues.push(`${id} is not on my roster`);
    if (opts.protectedIds?.includes(id)) issues.push(`${myById.get(id)?.name ?? id} is protected and is never offered`);
  }
  for (const id of offer.get) if (!theirById.has(id)) issues.push(`${id} is not on the other roster`);
  if (!offer.give.length && !offer.get.length) issues.push("the offer moves nobody");
  const getPlayers = offer.get.map((id) => theirById.get(id)).filter((p): p is TradePlayer => !!p);
  const givePlayers = offer.give.map((id) => myById.get(id)).filter((p): p is TradePlayer => !!p);
  const my = side(rs, mine, offer.give, getPlayers, weeks, opts.baselines?.mine, opts.weeksEquivalent, valuation);
  // The other side in its own weeks (audit BUG-032): its playoff odds weight its weeks and divide its per-week number.
  const their = side(rs, theirs, offer.get, givePlayers, weeks, opts.baselines?.theirs, opts.theirs ? opts.theirs.weeksEquivalent : opts.weeksEquivalent, theirValuation(valuation, opts.theirs));
  if (my.unfillableWeeks.length) issues.push(`a starter slot would be empty in ${my.unfillableWeeks.length} week(s) after the trade`);

  let verdict: TradeVerdict;
  let reason: string;
  const fmt = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(1)}`;
  if (issues.length) {
    verdict = "reject";
    reason = issues.join("; ");
  } else if (my.perWeek <= rejectAt) {
    verdict = "reject";
    reason = `clearly losing: ${fmt(my.perWeek)} pts/week to my best lineup over ${weeks} weeks (${fmt(my.delta)} total)`;
  } else if (my.perWeek >= acceptAt) {
    verdict = "accept";
    reason = `${fmt(my.perWeek)} pts/week to my best lineup over ${weeks} weeks (${fmt(my.delta)} total); other side ${fmt(their.perWeek)}/week`;
  } else {
    verdict = "consider";
    reason = `${fmt(my.perWeek)} pts/week over ${weeks} weeks: inside the ±${Math.min(Math.abs(rejectAt), acceptAt)} band, your call; other side ${fmt(their.perWeek)}/week`;
  }
  if (their.perWeek <= unfairAt) issues.push(`the other side loses ${fmt(their.perWeek)} pts/week; unlikely to be accepted and a league-vote risk`);
  if (my.overCapacity) issues.push(`I would be ${my.overCapacity} over the roster limit; a drop is needed first`);
  if (their.overCapacity) issues.push(`they would be ${their.overCapacity} over the roster limit`);
  return { weeks, mine: my, theirs: their, issues, verdict, reason };
}

export interface TradeAcceptance {
  /** The pre-registered prior's P(the other side accepts); orders ideas, never removes one. */
  pAccept: number;
  /** Market value the other side gains (what I give minus what I get). */
  theirMarketDelta: number;
  marketGive: number;
  marketGet: number;
  /** My gain per week × P(accept): the ordering when a market is given. */
  ev: number;
}

/** One of mine for one of theirs, or two of mine (depth) for one of theirs (ATMFL's "2-for-1 upgrade"). */
export type TradeShape = "1-for-1" | "2-for-1";

export interface TradeIdea {
  team: number;
  shape: TradeShape;
  offer: TradeOffer;
  giveNames: string[];
  getNames: string[];
  grade: TradeGrade;
  /** Only when a market view was given (`proposeTrades` opts.market). */
  acceptance?: TradeAcceptance;
  tags?: MarketTag[];
}

/** How many expectation-screened ideas the simulated valuation re-grades (ATMFL's two-stage idea). */
export const SIMULATED_SCREEN = 50;

export interface ProposeOptions {
  limit?: number;
  minTheirPerWeek?: number;
  market?: MarketView;
  /** Which shapes to enumerate (default both). `["1-for-1"]` is the pre-Oct-14 output exactly. */
  shapes?: readonly TradeShape[];
  /** Two-for-one: how many of the other team's players, best rest-of-season total first, are tried as the "get" (default 12). */
  topGets?: number;
  /** Two-for-one: how many pair-for-one candidates are graded per other team (default 150; 0 turns the shape off). */
  maxPairsPerTeam?: number;
  /** Each other team's own week weights (`TradeOptions.theirs` per team, audit BUG-032); a team not listed is valued on mine. */
  teamWeights?: ReadonlyMap<number, SideWeights>;
}

/**
 * Proposals that help my lineup by at least `acceptPerWeek` and do not hurt the other side (so they
 * might say yes and the league might pass it), best first, in two shapes mixed into one ranking:
 * one of mine for one of theirs, and two of mine for one of theirs (Kyle's decision, Oct 14 2026).
 * Protected players are never offered, nor a kicker or defense in a pair. The two-for-one search is
 * bounded: per other team, their top `topGets` players by rest-of-season total are the "get", my pairs
 * are drawn from the offerable players outside my own top two at their position or worth less than
 * the incoming player (depth for a star), the pairs carrying the most value my lineup does not use are
 * tried first (a player's surplus = his points minus what my best lineup loses without him), and
 * at most `maxPairsPerTeam` candidates are graded per team, spread evenly over the gets. A two-for-one
 * leaves the other side one over the roster limit (they drop someone; `gradeTrade` reports it and it
 * is not a blocker here) and my roster one short; a starter slot that could not be filled stays a blocker,
 * and a pair that does no better for either side than one of its halves alone (the other player is a
 * throw-in) is dropped when the one-for-one shape is enumerated too.
 * Under the simulated valuation the candidates are screened on the expectation (a loose bar: half the
 * threshold, so a depth gain the expectation cannot see still gets through) and the top
 * `SIMULATED_SCREEN` are re-graded by the simulation, which decides. With `market` (Yahoo's ranks on
 * our value curve), an idea where the other side loses more than the veto band of market value is
 * dropped (the league votes), one inside the parity band is tagged, buy-low / sell-high are tagged, and
 * the ideas are ordered by my gain × P(accept); without it by my gain + their gain, both shapes in one list.
 */
export function proposeTrades(rs: Ruleset, mine: readonly TradePlayer[], others: ReadonlyMap<number, readonly TradePlayer[]>, opts: TradeOptions & ValuationOptions & ProposeOptions = {}): TradeIdea[] {
  const market = opts.market;
  /** Market assessment and P(accept) on a graded idea; false when the market says the league would veto it. */
  const priced = (idea: TradeIdea): boolean => {
    if (!market) return true;
    // For a two-for-one the market delta is give1 + give2 − get and the parity / veto bands apply to that sum.
    // P(accept) keeps its form for both shapes; note that ATMFL's four two-for-ones went 0/4 and this prior
    // carries no term for the roster spot the other side has to clear (docs/MODEL.md B7: the first refit candidate).
    const m = assessMarket(market, idea.offer.give, idea.offer.get);
    if (m.tags.includes("veto-risk")) return false;
    const p = pAccept(market.params, m.theirMarketDelta, idea.grade.theirs.perWeek);
    idea.acceptance = { pAccept: p, theirMarketDelta: m.theirMarketDelta, marketGive: m.marketGive, marketGet: m.marketGet, ev: idea.grade.mine.perWeek * p };
    idea.tags = m.tags;
    return true;
  };
  const order = (list: TradeIdea[]) => market
    ? list.sort((a, b) => b.acceptance!.ev - a.acceptance!.ev || b.grade.mine.perWeek + b.grade.theirs.perWeek - (a.grade.mine.perWeek + a.grade.theirs.perWeek))
    : list.sort((a, b) => b.grade.mine.perWeek + b.grade.theirs.perWeek - (a.grade.mine.perWeek + a.grade.theirs.perWeek));
  const minTheirs = opts.minTheirPerWeek ?? 0;
  const acceptAt = opts.acceptPerWeek ?? 1.5;
  const simulated = opts.valuation === "simulated" && (opts.draws ?? 0) > 0;
  const expected: TradeOptions = { ...opts, valuation: "expected" } as TradeOptions;
  const screenAt = simulated ? acceptAt / 2 : acceptAt;
  const screenTheirs = simulated ? minTheirs - acceptAt / 2 : minTheirs;
  const shapes = opts.shapes ?? ["1-for-1", "2-for-1"];
  const maxPairs = opts.maxPairsPerTeam ?? 150;
  const topGets = opts.topGets ?? 12;
  /** A two-for-one leaves them one over the limit: that issue (pushed exactly once when `theirs.overCapacity` > 0) is theirs to solve, not a blocker. */
  const blocked = (grade: TradeGrade, shape: TradeShape) => grade.issues.length > (shape === "2-for-1" && grade.theirs.overCapacity ? 1 : 0);
  const ideas: TradeIdea[] = [];
  const offerable = mine.filter((p) => !opts.protectedIds?.includes(p.id));
  const myBase = seasonValue(rs, mine, horizon(mine, []));
  // Two-for-one pair pool: offerable, no K/DEF, and either outside my top two at the position or worth less than the get.
  const skill = (p: TradePlayer) => p.positions[0] !== "K" && p.positions[0] !== "DEF";
  const myPosRank = new Map<string, number>();
  for (const pos of new Set(mine.map((p) => p.positions[0]))) {
    mine.filter((p) => p.positions[0] === pos).sort((a, b) => sum(b.weekly) - sum(a.weekly)).forEach((p, i) => myPosRank.set(p.id, i + 1));
  }
  const depth = offerable.filter(skill);
  // Surplus of a player: his points minus what my best lineup loses without him (0 for a bench player): the value I carry but do not use.
  const surplus = new Map<string, number>();
  if (shapes.includes("2-for-1") && maxPairs > 0 && depth.length >= 2) {
    const weeks = horizon(mine, []);
    for (const g of depth) surplus.set(g.id, sum(g.weekly) - (myBase.total - seasonValue(rs, mine.filter((p) => p.id !== g.id), weeks).total));
  }
  for (const [team, theirs] of others) {
    const weeks = horizon(mine, theirs);
    // Their side in their own weeks (audit BUG-032); without team weights the expectation path exactly as before.
    const theirWeights = opts.teamWeights?.get(team);
    const theirBase = seasonValue(rs, theirs, weeks, theirValuation({ valuation: "expected" }, theirWeights));
    const baselines = { mine: myBase, theirs: theirBase };
    const teamOpts = { ...expected, ...(theirWeights ? { theirs: theirWeights } : {}), baselines };
    const divisor = opts.weeksEquivalent ?? weeks;
    /** The one-for-one ideas of this team by "give|get": a pair whose throw-in adds nothing to either side is dropped. */
    const halves = new Map<string, TradeGrade>();
    if (shapes.includes("1-for-1")) {
      for (const g of offerable) {
        for (const t of theirs) {
          // Adding a player raises a lineup by at most his own points: no need to search a swap that cannot clear the bar.
          if (sum(t.weekly) / divisor < screenAt) continue;
          if (g.positions[0] === t.positions[0] && Math.abs(sum(g.weekly) - sum(t.weekly)) < 1e-9) continue;
          const grade = gradeTrade(rs, mine, theirs, { give: [g.id], get: [t.id] }, teamOpts);
          if (grade.mine.perWeek < screenAt || grade.theirs.perWeek < screenTheirs || grade.issues.length) continue;
          const idea: TradeIdea = { team, shape: "1-for-1", offer: { give: [g.id], get: [t.id] }, giveNames: [g.name], getNames: [t.name], grade };
          if (!priced(idea)) continue;
          halves.set(`${g.id}|${t.id}`, grade);
          ideas.push(idea);
        }
      }
    }
    if (shapes.includes("2-for-1") && maxPairs > 0 && depth.length >= 2) {
      const gets = theirs.filter(skill).filter((t) => sum(t.weekly) / divisor >= screenAt).sort((a, b) => sum(b.weekly) - sum(a.weekly)).slice(0, topGets);
      const perGet = Math.max(1, Math.floor(maxPairs / Math.max(1, gets.length)));
      let graded = 0;
      for (const t of gets) {
        if (graded >= maxPairs) break;
        const tTotal = sum(t.weekly);
        const pool = depth.filter((g) => (myPosRank.get(g.id) ?? 1) > 2 || sum(g.weekly) < tTotal);
        const pairs: Array<[TradePlayer, TradePlayer]> = [];
        for (let i = 0; i < pool.length; i++) for (let j = i + 1; j < pool.length; j++) pairs.push([pool[i]!, pool[j]!]);
        // Pairs carrying the most value I do not use first (depth for a star), then the ones closest in total to the get.
        const key = (a: [TradePlayer, TradePlayer]) => surplus.get(a[0].id)! + surplus.get(a[1].id)!;
        pairs.sort((a, b) => key(b) - key(a) || Math.abs(sum(a[0].weekly) + sum(a[1].weekly) - tTotal) - Math.abs(sum(b[0].weekly) + sum(b[1].weekly) - tTotal));
        for (const [g1, g2] of pairs.slice(0, Math.min(perGet, maxPairs - graded))) {
          graded++;
          const offer = { give: [g1.id, g2.id], get: [t.id] };
          const grade = gradeTrade(rs, mine, theirs, offer, teamOpts);
          if (grade.mine.perWeek < screenAt || grade.theirs.perWeek < screenTheirs || blocked(grade, "2-for-1")) continue;
          // Dominated by one of its halves (same get, one give, no worse for either side): the other player is a throw-in, not a trade.
          if ([g1, g2].some((g) => { const h = halves.get(`${g.id}|${t.id}`); return !!h && h.mine.perWeek >= grade.mine.perWeek - 1e-9 && h.theirs.perWeek >= grade.theirs.perWeek - 1e-9; })) continue;
          const idea: TradeIdea = { team, shape: "2-for-1", offer, giveNames: [g1.name, g2.name], getNames: [t.name], grade };
          if (!priced(idea)) continue;
          ideas.push(idea);
        }
      }
    }
  }
  order(ideas);
  if (!simulated) return ideas.slice(0, opts.limit ?? 10);
  const valuation = valuationOf(opts);
  const myBaseSim = seasonValue(rs, mine, horizon(mine, []), valuation);
  const theirBaseSim = new Map<number, Baseline>();
  const regraded: TradeIdea[] = [];
  for (const idea of ideas.slice(0, SIMULATED_SCREEN)) {
    const theirs = others.get(idea.team)!;
    const theirWeights = opts.teamWeights?.get(idea.team);
    if (!theirBaseSim.has(idea.team)) theirBaseSim.set(idea.team, seasonValue(rs, theirs, horizon(mine, theirs), theirValuation(valuation, theirWeights)));
    const grade = gradeTrade(rs, mine, theirs, idea.offer, { ...opts, ...(theirWeights ? { theirs: theirWeights } : {}), baselines: { mine: myBaseSim, theirs: theirBaseSim.get(idea.team)! } });
    if (grade.mine.perWeek < acceptAt || grade.theirs.perWeek < minTheirs || blocked(grade, idea.shape)) continue;
    const re: TradeIdea = { ...idea, grade };
    if (!priced(re)) continue;
    regraded.push(re);
  }
  order(regraded);
  return regraded.slice(0, opts.limit ?? 10);
}

function horizon(a: readonly TradePlayer[], b: readonly TradePlayer[]): number {
  return Math.max(0, ...a.map((p) => p.weekly.length), ...b.map((p) => p.weekly.length));
}

function sum(xs: readonly number[]): number {
  return xs.reduce((a, b) => a + b, 0);
}
