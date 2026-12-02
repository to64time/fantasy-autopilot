/**
 * Trade grading on top of the rest-of-season forecast, through the last regular-season week by default
 * (the playoff weeks weighted by my chance of playing them when odds are given). Decision layer v1.3 (the simulation), v1.4 (the healthy-player hazard in its P(play))
 * (docs/MODEL.md → A-ii follow-up): a roster is worth its best lineup over 200 availability draws per
 * week with common random numbers, seeded by league, season, week and fit version, so the same offer
 * grades identically here, in the Tuesday snapshot and on the site; `valuation: "expected"` is the
 * v1.2 sum of expectations, kept for comparisons.
 */
import { gradeTrade, proposeTrades, rosterValue, uniformCache, type MarketPlayerView, type MarketView, type RosterSimPlayer, type SideWeights, type TradeGrade, type TradeIdea, type TradeOffer, type TradePlayer, type Valuation, type ValuationOptions } from "@fa/decisions";
import type { Ruleset } from "@fa/rules";
import { type PlanInput, type PlanIntent, type RestOfSeasonPlayer, restOfSeason } from "./index";
import { type MarketViewResult, freeAgentCandidates, marketView } from "./market";
import { type PlayoffOdds, teamPlayoffWeights } from "./playoffs";

export { type TradeNote, matchesNote } from "./trade-notes";
import { type TradeNote, matchesNote } from "./trade-notes";
import { localParts } from "./waivers";

function noteFinder(input: PlanInput, ctx: TradeContext): (trade: { team: number; give: readonly string[]; get: readonly string[] }) => { kind: "declined" | "pending"; note: TradeNote } | undefined {
  const names = new Map<string, string>();
  for (const ps of ctx.players.values()) for (const p of ps) names.set(p.id, p.name);
  const nameOf = (id: string) => names.get(id);
  const declined = input.preferences?.declinedTrades ?? [];
  const pending = input.preferences?.pendingTrades ?? [];
  return (trade) => {
    const d = declined.find((n) => matchesNote(n, trade, nameOf));
    if (d) return { kind: "declined", note: d };
    const p = pending.find((n) => matchesNote(n, trade, nameOf));
    return p ? { kind: "pending", note: p } : undefined;
  };
}

/** How a trade context values a roster (decision layer v1.3/v1.4, docs/MODEL.md → A-ii follow-up and the depth study): the simulation and its seed. */
export interface TradeValuation {
  kind: Valuation;
  /** Availability draws per week (`SIMULATED_DRAWS` live; 0 = the expectation path exactly). */
  draws: number;
  /** Common-random-number key: `${leagueId}|${season}|${week}|${fit.version}`; the same seed grades the same offer identically anywhere. */
  seedKey: string;
  /** The week `weekly[0]` is, the seed's week part. */
  firstWeek: number;
}

/** Draws per week of the shipped valuation (the roster-value follow-up study's setting). */
export const SIMULATED_DRAWS = 200;

export interface TradeContext {
  /** The weeks valued, first = the current week. */
  weeks: number[];
  /** Weight on each week (playoff weeks × my chance of playing them); 1 everywhere without playoff odds. */
  weights: number[];
  /** Sum of the weights: the divisor behind every per-week number. */
  weeksEquivalent: number;
  /**
   * Each team's own week weights from its playoff odds (audit BUG-032: the other side of a trade is valued in the weeks
   * it will play, not mine); present only with playoff odds, and then every player carries `base`.
   */
  teamWeights?: Map<number, SideWeights>;
  players: Map<number, TradePlayer[]>;
  /** Yahoo's ranks on our value curve, when the input carries a market snapshot. */
  market?: MarketViewResult;
  /** The valuation every grade in this context runs under. */
  valuation: TradeValuation;
  /** Uniform draws shared by every grade of the context (one player's draws are identical on every roster). */
  cache: Map<string, Float64Array>;
  notes: string[];
}

export interface TradeValueOptions {
  throughWeek?: number;
  /** With playoff odds, the values run through the last playoff week with those weeks weighted by my chance of playing them. */
  playoffs?: PlayoffOdds;
  /** Default "simulated" (v1.3, hazard inside since v1.4); "expected" is the v1.2 sum-of-expectations path, kept for comparisons. */
  valuation?: Valuation;
  /** Draws per week under the simulation (default `SIMULATED_DRAWS`). */
  draws?: number;
}

/** The seed and settings of the shipped valuation for a plan input: the fit version is part of the key, so a refit redraws. */
export function tradeValuation(input: Pick<PlanInput, "leagueId" | "period" | "fit">, firstWeek: number, opts: Pick<TradeValueOptions, "valuation" | "draws"> = {}): TradeValuation {
  const kind = opts.valuation ?? "simulated";
  return { kind, draws: kind === "simulated" ? (opts.draws ?? SIMULATED_DRAWS) : 0, seedKey: `${input.leagueId}|${input.period.season}|${input.period.week ?? firstWeek}|${input.fit.version}`, firstWeek };
}

/** `gradeTrade` / `proposeTrades` options from a valuation (the snapshot's or a context's) and the week weights. */
export function valuationOptions(v: TradeValuation | undefined, weights: readonly number[] | undefined, cache?: Map<string, Float64Array>): ValuationOptions {
  if (!v) return {};
  return { valuation: v.kind, draws: v.draws, seedKey: v.seedKey, firstWeek: v.firstWeek, weights, cache };
}

export function tradeContext(input: PlanInput, opts: TradeValueOptions = {}): TradeContext {
  const freeAgents = input.market ? freeAgentCandidates(input) : [];
  const ros = restOfSeason(input, { throughWeek: opts.throughWeek, playoffs: opts.playoffs, ...(input.market ? { extra: freeAgents } : {}) });
  const teamWeights = opts.playoffs ? weightsByTeam(opts.playoffs, ros.weeks, input.rosters.keys()) : undefined;
  const players = new Map<number, TradePlayer[]>();
  for (const [team, roster] of input.rosters) {
    players.set(team, roster.map((p) => {
      const v = ros.players.get(p.id);
      const zero = ros.weeks.map(() => 0);
      // With team weights, the unweighted expectation rides along (meanIfPlays × P(play) is the forecast's `expected`
      // exactly), so the other side's grade re-weights it with its own odds (audit BUG-032).
      const base = teamWeights ? { base: v ? v.meanIfPlays.map((m, i) => m * v.pPlay[i]!) : zero } : {};
      return { id: p.id, name: p.name, positions: p.positions, status: p.status, weekly: v?.weekly ?? zero, ...base, sim: v ? simInputs(v) : { meanIfPlays: zero, pPlay: zero } };
    }));
  }
  const valuation = tradeValuation(input, ros.weeks[0] ?? input.period.week ?? 0, opts);
  const cache = uniformCache();
  const notes = [...ros.notes];
  if (valuation.kind === "simulated") notes.push(`Trade values: the best lineup over ${valuation.draws} availability draws per week (common random numbers, seed ${valuation.seedKey}); the per-week numbers divide by ${ros.weeksEquivalent.toFixed(1)} week-equivalents.`);
  if (teamWeights) notes.push("Trade values: the other side of every trade is weighted by its own chance of playing each playoff week and divided by its own week-equivalents.");
  const tw = teamWeights ? { teamWeights } : {};
  if (!input.market) return { weeks: ros.weeks, weights: ros.weights, weeksEquivalent: ros.weeksEquivalent, ...tw, players, valuation, cache, notes };
  const market = marketView(input, input.market, ros, freeAgents);
  return { weeks: ros.weeks, weights: ros.weights, weeksEquivalent: ros.weeksEquivalent, ...tw, players, market, valuation, cache, notes: [...notes, ...market.notes] };
}

/**
 * Every team's week weights over `weeks` from its own playoff odds, as `restOfSeason` weights mine (`playoffWeights`):
 * 1 in each regular-season week, its chance of a game in each playoff week. A team the odds do not cover is left out
 * (its side is then valued on my weights, as before).
 */
export function weightsByTeam(odds: PlayoffOdds, weeks: readonly number[], teams: Iterable<number>): Map<number, SideWeights> {
  const out = new Map<number, SideWeights>();
  for (const team of teams) {
    const byWeek = teamPlayoffWeights(odds, team);
    if (!byWeek) continue;
    const weights = weeks.map((w) => byWeek[w] ?? 1);
    out.set(team, { weights, weeksEquivalent: weights.reduce((a, b) => a + b, 0) });
  }
  return out;
}

/** `proposeTrades` options from the context: the market only when there is one (without it the output is byte-identical to before), and each team's own weights when there are playoff odds. */
function marketOpts(ctx: TradeContext): { market?: MarketView; teamWeights?: ReadonlyMap<number, SideWeights> } {
  return { ...(ctx.market ? { market: { params: ctx.market.params, players: ctx.market.players } } : {}), ...(ctx.teamWeights ? { teamWeights: ctx.teamWeights } : {}) };
}

/** The grading options every call in a context shares: the protected ids, the divisor and the valuation. */
function gradeOpts(input: PlanInput, ctx: TradeContext): { protectedIds: readonly string[] | undefined; weeksEquivalent: number } & ValuationOptions {
  return { protectedIds: input.preferences?.protectedPlayerIds, weeksEquivalent: ctx.weeksEquivalent, ...valuationOptions(ctx.valuation, ctx.weights, ctx.cache) };
}

/** A rest-of-season player's inputs to the simulation, as the trade context carries them. */
export function simInputs(v: Pick<RestOfSeasonPlayer, "meanIfPlays" | "pPlay" | "simPPlay" | "lead">): NonNullable<TradePlayer["sim"]> {
  return { meanIfPlays: v.meanIfPlays, pPlay: v.simPPlay ?? v.pPlay, ...(v.lead ? { lead: v.lead } : {}) };
}

/**
 * Marginal value of each player to my roster under the simulation: a rostered player's is what the
 * roster loses without him, a candidate's what it gains with him (the playoff stashes read these,
 * v1.3). `perWeek` is weighted like the roster value; byes and the week weights are inside the draws.
 */
export function simulatedMarginals(rs: Ruleset, weeks: readonly number[], weights: readonly number[], mine: ReadonlyArray<{ id: string; positions: readonly string[]; status?: string; sim: NonNullable<TradePlayer["sim"]> }>, candidates: ReadonlyArray<{ id: string; positions: readonly string[]; status?: string; sim: NonNullable<TradePlayer["sim"]> }>, v: TradeValuation, cache = uniformCache()): Map<string, { total: number; perWeek: number[] }> {
  const toSim = (p: { id: string; positions: readonly string[]; status?: string; sim: NonNullable<TradePlayer["sim"]> }): RosterSimPlayer => ({ id: p.id, positions: p.positions, status: p.status, meanIfPlays: p.sim.meanIfPlays, pPlay: p.sim.pPlay, lead: p.sim.lead });
  const value = (roster: readonly RosterSimPlayer[]) => rosterValue(rs, roster, { weeks, weights, draws: v.draws, seedKey: v.seedKey, cache });
  const roster = mine.map(toSim);
  const base = value(roster);
  const out = new Map<string, { total: number; perWeek: number[] }>();
  const diff = (a: number[], b: number[]) => a.map((x, i) => x - (b[i] ?? 0));
  for (const p of roster) {
    const without = value(roster.filter((q) => q.id !== p.id));
    out.set(p.id, { total: base.total - without.total, perWeek: diff(base.perWeek, without.perWeek) });
  }
  for (const c of candidates) {
    if (out.has(c.id)) continue;
    const withHim = value([...roster, toSim(c)]);
    out.set(c.id, { total: withHim.total - base.total, perWeek: diff(withHim.perWeek, base.perWeek) });
  }
  return out;
}

export interface OfferInput {
  /** The other team's number. */
  team: number;
  give: readonly string[];
  get: readonly string[];
}

export interface GradedOffer {
  offer: OfferInput;
  giveNames: string[];
  getNames: string[];
  grade: TradeGrade;
  weeks: number[];
  notes: string[];
}

function names(ids: readonly string[], roster: readonly TradePlayer[] | undefined): string[] {
  return ids.map((id) => roster?.find((p) => p.id === id)?.name ?? id);
}

export function gradeOffer(input: PlanInput, offer: OfferInput, opts: TradeValueOptions = {}, ctx: TradeContext = tradeContext(input, opts)): GradedOffer {
  const mine = ctx.players.get(input.myTeam) ?? [];
  const theirs = ctx.players.get(offer.team) ?? [];
  const theirWeights = ctx.teamWeights?.get(offer.team);
  const grade = gradeTrade(input.ruleset, mine, theirs, { give: offer.give, get: offer.get } satisfies TradeOffer, { ...gradeOpts(input, ctx), ...(theirWeights ? { theirs: theirWeights } : {}) });
  if (!theirs.length) grade.issues.push(`team ${offer.team} has no imported roster`);
  return { offer, giveNames: names(offer.give, mine), getNames: names(offer.get, theirs), grade, weeks: ctx.weeks, notes: ctx.notes };
}

/** Ideas minus the ones Kyle already declined or has pending; says how many were dropped. */
function withoutNoted(input: PlanInput, ctx: TradeContext, ideas: TradeIdea[]): { ideas: TradeIdea[]; notes: string[] } {
  const find = noteFinder(input, ctx);
  const kept: TradeIdea[] = [];
  let dropped = 0;
  for (const i of ideas) {
    if (find({ team: i.team, give: i.offer.give, get: i.offer.get })) dropped++;
    else kept.push(i);
  }
  return { ideas: kept, notes: dropped ? [`${dropped} trade idea(s) left out: already declined or pending (owner notes).`] : [] };
}

/**
 * The league's trade deadline when it has passed: the Pacific day of `now` is after the ruleset's `trades.deadline`
 * (its last day still counts). Nothing is proposed after it (audit, Dec 1 2026: "Trade ideas" went out three days
 * after HypeSeason's Nov 28 deadline); the values and offer grades still stand.
 */
export function tradeDeadlinePassed(ruleset: PlanInput["ruleset"], now: Date): string | undefined {
  const deadline = ruleset.trades?.deadline;
  return deadline && localParts(now, "America/Los_Angeles").date > deadline ? deadline : undefined;
}
const deadlineNote = (deadline: string) => `No trade ideas: the league's trade deadline was ${deadline} (the ruleset's trades.deadline).`;

export function tradeIdeas(input: PlanInput, opts: TradeValueOptions & { limit?: number } = {}): { ideas: TradeIdea[]; weeks: number[]; notes: string[]; market?: TradeIdeasSnapshot["market"] } {
  const ctx = tradeContext(input, opts);
  const mine = ctx.players.get(input.myTeam) ?? [];
  const others = new Map([...ctx.players].filter(([t]) => t !== input.myTeam));
  const closed = tradeDeadlinePassed(input.ruleset, input.now);
  const raw = closed ? [] : proposeTrades(input.ruleset, mine, others, { ...gradeOpts(input, ctx), limit: opts.limit === undefined ? undefined : opts.limit + (input.preferences?.declinedTrades?.length ?? 0) + (input.preferences?.pendingTrades?.length ?? 0), ...marketOpts(ctx) });
  const filtered = closed ? { ideas: [], notes: [deadlineNote(closed)] } : withoutNoted(input, ctx, raw);
  const out: ReturnType<typeof tradeIdeas> = { ideas: opts.limit === undefined ? filtered.ideas : filtered.ideas.slice(0, opts.limit), weeks: ctx.weeks, notes: [...ctx.notes, ...filtered.notes] };
  if (ctx.market) out.market = marketBlock(ctx.market);
  return out;
}

function marketBlock(m: MarketViewResult): NonNullable<TradeIdeasSnapshot["market"]> {
  return { version: m.params.version, source: m.source.source, fetchedAt: m.source.fetchedAt, week: m.source.week, players: Object.fromEntries(m.players) };
}

export function describeOffer(g: GradedOffer): string {
  const f = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(1)}`;
  const lines = [
    `Trade with team ${g.offer.team}: give ${g.giveNames.join(", ") || "nobody"}; get ${g.getNames.join(", ") || "nobody"}`,
    `Verdict: ${g.grade.verdict.toUpperCase()} — ${g.grade.reason}`,
    `Me: ${f(g.grade.mine.delta)} over weeks ${g.weeks[0]}-${g.weeks[g.weeks.length - 1]} (${f(g.grade.mine.perWeek)}/week), roster ${g.grade.mine.rosterAfter}`,
    `Them: ${f(g.grade.theirs.delta)} (${f(g.grade.theirs.perWeek)}/week), roster ${g.grade.theirs.rosterAfter}`,
  ];
  for (const i of g.grade.issues) lines.push(`Note: ${i}`);
  return lines.join("\n");
}

/** What the Tuesday job stores as a `trade-ideas` snapshot: enough for the site to grade any offer without live data. */
export interface TradeIdeasSnapshot {
  leagueId: string;
  periodKey: string;
  generatedAt: string;
  myTeam: number;
  weeks: number[];
  /** Weight on each week; playoff weeks carry my chance of playing them. */
  weights?: number[];
  weeksEquivalent?: number;
  /**
   * Each team's own weights and week-equivalents (with playoff odds; audit BUG-032): the site grades the other side of an
   * offer with `theirs: teamWeights[team]` to match the ideas. Absent without playoff odds.
   */
  teamWeights?: Record<string, SideWeights>;
  ideas: TradeIdea[];
  /** Every team's players with their rest-of-season weekly values (weighted). */
  teams: Record<string, TradePlayer[]>;
  protectedPlayerIds: string[];
  /** The ruleset the values were computed under, so a page can grade offers without the file. */
  ruleset: Ruleset;
  /** The market the ideas were priced on, when a snapshot was given: every rostered offensive player's market value and ours. */
  market?: { version: string; source: string; fetchedAt: string; week: number; players: Record<string, MarketPlayerView> };
  /**
   * The valuation the values and ideas were graded under (v1.3/v1.4): with `teams[].sim`, `weights` and this seed the
   * site grades any offer identically with no live data. Absent in snapshots before v1.3 (graded on the expectation).
   */
  valuation?: TradeValuation;
  notes: string[];
}

export function tradeIdeasSnapshot(input: PlanInput, opts: TradeValueOptions & { limit?: number; now?: Date } = {}): TradeIdeasSnapshot {
  const ctx = tradeContext(input, opts);
  const mine = ctx.players.get(input.myTeam) ?? [];
  const others = new Map([...ctx.players].filter(([t]) => t !== input.myTeam));
  const protectedPlayerIds = [...(input.preferences?.protectedPlayerIds ?? [])];
  const noted = (input.preferences?.declinedTrades?.length ?? 0) + (input.preferences?.pendingTrades?.length ?? 0);
  // After the deadline the snapshot still carries every team's values (the Trades page grades from them) and no ideas.
  const closed = tradeDeadlinePassed(input.ruleset, opts.now ?? input.now);
  const raw = closed ? [] : proposeTrades(input.ruleset, mine, others, { ...gradeOpts(input, ctx), protectedIds: protectedPlayerIds, limit: opts.limit === undefined ? undefined : opts.limit + noted, ...marketOpts(ctx) });
  const filtered = closed ? { ideas: [], notes: [deadlineNote(closed)] } : withoutNoted(input, ctx, raw);
  const ideas = opts.limit === undefined ? filtered.ideas : filtered.ideas.slice(0, opts.limit);
  const snapshot: TradeIdeasSnapshot = {
    leagueId: input.leagueId, periodKey: `${input.period.season}-w${String(input.period.week).padStart(2, "0")}`,
    generatedAt: (opts.now ?? new Date()).toISOString(), myTeam: input.myTeam, weeks: ctx.weeks, weights: ctx.weights, weeksEquivalent: ctx.weeksEquivalent,
    ...(ctx.teamWeights ? { teamWeights: Object.fromEntries([...ctx.teamWeights].map(([t, w]) => [String(t), w])) } : {}), ideas,
    teams: Object.fromEntries([...ctx.players].map(([t, ps]) => [String(t), ps])), protectedPlayerIds, ruleset: input.ruleset, valuation: ctx.valuation, notes: [...ctx.notes, ...filtered.notes],
  };
  if (ctx.market) snapshot.market = marketBlock(ctx.market);
  return snapshot;
}

export function describeIdeas(s: Pick<TradeIdeasSnapshot, "ideas" | "weeks">, limit = 3): string {
  const f = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(1)}`;
  if (!s.ideas.length) return `Trade ideas (weeks ${s.weeks[0]}-${s.weeks[s.weeks.length - 1]}): none clear the bar.`;
  const market = (i: TradeIdea) => (i.acceptance ? `, market ${i.acceptance.marketGive.toFixed(0)} for ${i.acceptance.marketGet.toFixed(0)}, P(accept) ${Math.round(100 * i.acceptance.pAccept)}%${i.tags?.length ? ` [${i.tags.join(", ")}]` : ""}` : "");
  // Both shapes in one list: a two-for-one reads "A + B for C (2-for-1)".
  const shape = (i: TradeIdea) => (i.shape === "2-for-1" ? " (2-for-1)" : "");
  return [`Trade ideas (weeks ${s.weeks[0]}-${s.weeks[s.weeks.length - 1]}):`, ...s.ideas.slice(0, limit).map((i) => `  team ${i.team}: ${i.giveNames.join(" + ")} for ${i.getNames.join(" + ")}${shape(i)} (me ${f(i.grade.mine.perWeek)}/wk, them ${f(i.grade.theirs.perWeek)}/wk${market(i)})`)].join("\n");
}

/** An offer pending on the platform, as the roster import stores it (`tradeOffers` in the snapshot). */
export interface PendingOffer {
  id: string;
  otherTeam?: number;
  otherTeamName?: string;
  give: string[];
  get: string[];
  unresolved?: string[];
  names?: Record<string, string>;
}

export interface GradedIncomingOffer {
  offer: PendingOffer;
  graded?: GradedOffer;
  /** What the system would answer: reject (clearly losing) or accept (clearly winning, still Kyle's approval); none for "consider". */
  decision?: "accept" | "reject";
  /** Why no decision was formed, when none was. */
  hold?: string;
  /** The owner note the offer matched, when one did ("declined": rejected again without grading). */
  matched?: { kind: "declined" | "pending"; note: TradeNote };
}

/**
 * Grade the offers pending on Yahoo and turn the clear ones into `trade_respond` intents: a clearly
 * losing offer is answered "reject" (Kyle's rule: auto-reject those), a clearly winning one "accept"
 * (always behind his approval), the rest are listed for him to decide. Offers that did not resolve,
 * name no team, or match a note in the league settings are held with the reason; one naming a player the import does
 * not carry or asking for a protected player is listed as his call with the reason (audit BUG-070), as is one that is
 * not clearly losing and leaves my roster over the limit (a drop is needed first; audit BUG-169).
 */
export function gradeIncomingOffers(input: PlanInput, opts: TradeValueOptions = {}): { offers: GradedIncomingOffer[]; intents: PlanIntent[]; notes: string[] } {
  const offers: GradedIncomingOffer[] = [];
  const intents: PlanIntent[] = [];
  const notes: string[] = [];
  // One trade context (rest-of-season values, draws) for every offer of the plan, built when the first graded offer needs it.
  let ctx: TradeContext | undefined;
  let find: ReturnType<typeof noteFinder> | undefined;
  const nameIn = (offer: PendingOffer, id: string) => offer.names?.[id];
  for (const offer of input.tradeOffers ?? []) {
    const label = `offer from team ${offer.otherTeam ?? "?"}${offer.otherTeamName ? ` (${offer.otherTeamName})` : ""}`;
    if (offer.unresolved?.length) {
      offers.push({ offer, hold: `${label}: players did not resolve (${offer.unresolved.join(", ")}); grade it by hand` });
      continue;
    }
    if (offer.otherTeam === undefined) {
      offers.push({ offer, hold: `${label}: the page did not say which team sent it; grade it by hand` });
      continue;
    }
    if (!offer.give.length && !offer.get.length) {
      offers.push({ offer, hold: `${label}: no players read from the offer` });
      continue;
    }
    // Sorted, so the answer's ledger key does not change when Yahoo lists the same offer's players in another order
    // (audit BUG-133; every reader compares the sides as sets).
    const trade = { team: offer.otherTeam, give: [...offer.give].sort(), get: [...offer.get].sort() };
    const declined = (input.preferences?.declinedTrades ?? []).find((n) => matchesNote(n, trade, (id) => nameIn(offer, id)));
    if (declined) {
      const who = `give ${offer.give.map((id) => nameIn(offer, id) ?? id).join(", ")}; get ${offer.get.map((id) => nameIn(offer, id) ?? id).join(", ")}`;
      intents.push({ type: "trade_respond", payload: { ...trade, decision: "reject" }, summary: `Reject ${label}: ${who} (declined before${declined.date ? ` on ${declined.date}` : ""}${declined.note ? `: ${declined.note}` : ""})` });
      offers.push({ offer, decision: "reject", matched: { kind: "declined", note: declined }, hold: `${label}: the same offer was declined before${declined.date ? ` on ${declined.date}` : ""}` });
      continue;
    }
    ctx ??= tradeContext(input, opts);
    find ??= noteFinder(input, ctx);
    const graded = gradeOffer(input, { team: offer.otherTeam, give: offer.give, get: offer.get }, opts, ctx);
    const pendingNote = find(trade);
    const matched = pendingNote ? { kind: pendingNote.kind, note: pendingNote.note } : undefined;
    const g = graded.grade;
    const who = `give ${graded.giveNames.join(", ") || "nobody"}; get ${graded.getNames.join(", ") || "nobody"}`;
    // An offer the data cannot grade (a player missing from the import, a protected one asked for, no roster for the
    // team) is Kyle's call, never a reject with a made-up gain (audit BUG-070): `gradeTrade` turns any issue into "reject".
    const issues = dataIssues(input, ctx, offer.otherTeam, offer, (id) => nameIn(offer, id));
    if (issues.length) {
      // A player the import does not carry is named as the offer page named him, not by his id.
      graded.giveNames = offer.give.map((id, i) => (graded.giveNames[i] === id ? nameIn(offer, id) ?? id : graded.giveNames[i]!));
      graded.getNames = offer.get.map((id, i) => (graded.getNames[i] === id ? nameIn(offer, id) ?? id : graded.getNames[i]!));
      offers.push({ offer, graded, hold: `${label}: ${issues.join("; ")}; your call (the grade cannot settle it on this data)`, matched });
      continue;
    }
    // An offer that leaves my roster over the limit is Kyle's call (audit BUG-169, his pick of Nov 24 2026): the gain
    // values the over-limit roster and the connector makes no drop, so no "accept" is proposed. A clearly losing one is
    // still rejected: the over-limit roster is the most my side can be worth, so a drop only lowers it.
    if (g.mine.overCapacity > 0 && g.verdict !== "reject") {
      offers.push({ offer, graded, hold: `${label}: I would be ${g.mine.overCapacity} over the roster limit; a drop is needed first; your call (${g.reason})`, matched });
      continue;
    }
    // What the planner expects the answer to be worth: accepting gains my side's delta; rejecting avoids losing it.
    const expected = { gainRos: g.verdict === "reject" ? -g.mine.delta : g.mine.delta, perWeek: g.verdict === "reject" ? -g.mine.perWeek : g.mine.perWeek };
    if (g.verdict === "reject") {
      intents.push({ type: "trade_respond", payload: { ...trade, decision: "reject" }, summary: `Reject ${label}: ${who} (${g.reason})`, expected });
      offers.push({ offer, graded, decision: "reject", matched });
    } else if (g.verdict === "accept") {
      intents.push({ type: "trade_respond", payload: { ...trade, decision: "accept" }, summary: `Accept ${label}: ${who} (${g.reason})`, expected });
      offers.push({ offer, graded, decision: "accept", matched });
    } else offers.push({ offer, graded, hold: `${label}: ${g.reason}`, matched });
  }
  if (offers.length) notes.push(`${offers.length} trade offer(s) pending on Yahoo were graded on the rest-of-season values; accepting one always needs your approval.`);
  return { offers, intents, notes };
}

/** What keeps an offer from being graded on the data: players missing from the import, a protected player, no roster for the team. */
function dataIssues(input: PlanInput, ctx: TradeContext, team: number, offer: { give: readonly string[]; get: readonly string[] }, nameOf: (id: string) => string | undefined): string[] {
  const mine = ctx.players.get(input.myTeam) ?? [];
  const theirs = ctx.players.get(team) ?? [];
  const label = (id: string, roster: readonly TradePlayer[]) => roster.find((p) => p.id === id)?.name ?? nameOf(id) ?? id;
  const protectedIds = input.preferences?.protectedPlayerIds ?? [];
  const out: string[] = [];
  if (!theirs.length) out.push(`team ${team} has no imported roster`);
  for (const id of offer.give) {
    if (!mine.some((p) => p.id === id)) out.push(`${label(id, mine)} is not on my roster at the last import`);
    if (protectedIds.includes(id)) out.push(`it asks for ${label(id, mine)}, who is protected`);
  }
  if (theirs.length) for (const id of offer.get) if (!theirs.some((p) => p.id === id)) out.push(`${label(id, theirs)} is not on their roster at the last import`);
  return out;
}

export function describeIncoming(offers: readonly GradedIncomingOffer[]): string {
  const f = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(1)}`;
  const lines = [`Trade offers pending (${offers.length}):`];
  for (const o of offers) {
    const team = `team ${o.offer.otherTeam ?? "?"}`;
    if (!o.graded) {
      lines.push(`  ${team}: ${o.decision ? o.decision.toUpperCase() : "HOLD"} — ${o.hold}`);
      continue;
    }
    const g = o.graded;
    const verdict = o.decision ? o.decision.toUpperCase() : "YOUR CALL";
    lines.push(`  ${team}: give ${g.giveNames.join(", ") || "nobody"}; get ${g.getNames.join(", ") || "nobody"} → ${verdict} (me ${f(g.grade.mine.perWeek)}/wk, them ${f(g.grade.theirs.perWeek)}/wk)`);
    for (const i of g.grade.issues) lines.push(`    note: ${i}`);
  }
  return lines.join("\n");
}
