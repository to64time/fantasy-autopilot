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
  for (let w = 0; w < weeks; w++) {
    const valued = roster.map((p) => ({ id: p.id, positions: p.positions, status: p.status, value: p.weekly[w] ?? 0 }));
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
  const their = side(rs, theirs, offer.get, givePlayers, weeks, opts.baselines?.theirs, opts.weeksEquivalent, valuation);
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

export interface TradeIdea {
  team: number;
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

/**
 * One-for-one proposals that help my lineup by at least `acceptPerWeek` and do not hurt the other
 * side (so they might say yes and the league might pass it), best first. Protected players are
 * never offered. Under the simulated valuation the swaps are screened on the expectation (a loose
 * bar: half the threshold, so a depth gain the expectation cannot see still gets through) and the
 * top `SIMULATED_SCREEN` are re-graded by the simulation, which decides. With `market` (Yahoo's ranks
 * on our value curve), an idea where the other side loses more than the veto band of market value is
 * dropped (the league votes), one inside the parity band is tagged, buy-low / sell-high are tagged, and
 * the ideas are ordered by my gain × P(accept); without it the output is exactly what it was before.
 */
export function proposeTrades(rs: Ruleset, mine: readonly TradePlayer[], others: ReadonlyMap<number, readonly TradePlayer[]>, opts: TradeOptions & ValuationOptions & { limit?: number; minTheirPerWeek?: number; market?: MarketView } = {}): TradeIdea[] {
  const market = opts.market;
  /** Market assessment and P(accept) on a graded idea; false when the market says the league would veto it. */
  const priced = (idea: TradeIdea): boolean => {
    if (!market) return true;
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
  const ideas: TradeIdea[] = [];
  const offerable = mine.filter((p) => !opts.protectedIds?.includes(p.id));
  const myBase = seasonValue(rs, mine, horizon(mine, []));
  for (const [team, theirs] of others) {
    const weeks = horizon(mine, theirs);
    const theirBase = seasonValue(rs, theirs, weeks);
    for (const g of offerable) {
      for (const t of theirs) {
        // Adding a player raises a lineup by at most his own points: no need to search a swap that cannot clear the bar.
        if (sum(t.weekly) / (opts.weeksEquivalent ?? weeks) < screenAt) continue;
        if (g.positions[0] === t.positions[0] && Math.abs(sum(g.weekly) - sum(t.weekly)) < 1e-9) continue;
        const grade = gradeTrade(rs, mine, theirs, { give: [g.id], get: [t.id] }, { ...expected, baselines: { mine: myBase, theirs: theirBase } });
        if (grade.mine.perWeek < screenAt || grade.theirs.perWeek < screenTheirs || grade.issues.length) continue;
        const idea: TradeIdea = { team, offer: { give: [g.id], get: [t.id] }, giveNames: [g.name], getNames: [t.name], grade };
        if (!priced(idea)) continue;
        ideas.push(idea);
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
    if (!theirBaseSim.has(idea.team)) theirBaseSim.set(idea.team, seasonValue(rs, theirs, horizon(mine, theirs), valuation));
    const grade = gradeTrade(rs, mine, theirs, idea.offer, { ...opts, baselines: { mine: myBaseSim, theirs: theirBaseSim.get(idea.team)! } });
    if (grade.mine.perWeek < acceptAt || grade.theirs.perWeek < minTheirs || grade.issues.length) continue;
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
