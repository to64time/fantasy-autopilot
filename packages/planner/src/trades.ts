/**
 * Trade grading on top of the rest-of-season forecast: a player is worth his per-week forecast in
 * every remaining week (0 on a bye), through the last regular-season week by default.
 */
import { gradeTrade, proposeTrades, type MarketPlayerView, type MarketView, type TradeGrade, type TradeIdea, type TradeOffer, type TradePlayer } from "@fa/decisions";
import { normalizeName } from "@fa/players";
import type { Ruleset } from "@fa/rules";
import { type PlanInput, type PlanIntent, restOfSeason } from "./index";
import { type MarketViewResult, freeAgentCandidates, marketView } from "./market";
import type { PlayoffOdds } from "./playoffs";

/** A trade Kyle already declined or has pending (leagues.json → preferences; players as names or canonical ids). */
export interface TradeNote {
  team?: number;
  give?: string[];
  get?: string[];
  date?: string;
  note?: string;
}

/** True when the note names the same team (when it names one) and the same players on each side, each by name or canonical id. */
export function matchesNote(note: TradeNote, trade: { team: number; give: readonly string[]; get: readonly string[] }, nameOf: (id: string) => string | undefined): boolean {
  if (note.team !== undefined && note.team !== trade.team) return false;
  const same = (noted: readonly string[] | undefined, ids: readonly string[]) => {
    const wanted = (noted ?? []).map((x) => normalizeName(x));
    if (wanted.length !== ids.length) return false;
    const left = ids.map((id) => [normalizeName(id), normalizeName(nameOf(id) ?? "")]);
    for (const w of wanted) {
      const i = left.findIndex(([id, name]) => id === w || (name !== "" && name === w));
      if (i < 0) return false;
      left.splice(i, 1);
    }
    return true;
  };
  return same(note.give, trade.give) && same(note.get, trade.get);
}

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

export interface TradeContext {
  /** The weeks valued, first = the current week. */
  weeks: number[];
  /** Weight on each week (playoff weeks × my chance of playing them); 1 everywhere without playoff odds. */
  weights: number[];
  /** Sum of the weights: the divisor behind every per-week number. */
  weeksEquivalent: number;
  players: Map<number, TradePlayer[]>;
  /** Yahoo's ranks on our value curve, when the input carries a market snapshot. */
  market?: MarketViewResult;
  notes: string[];
}

export interface TradeValueOptions {
  throughWeek?: number;
  /** With playoff odds, the values run through the last playoff week with those weeks weighted by my chance of playing them. */
  playoffs?: PlayoffOdds;
}

export function tradeContext(input: PlanInput, opts: TradeValueOptions = {}): TradeContext {
  const freeAgents = input.market ? freeAgentCandidates(input) : [];
  const ros = restOfSeason(input, { throughWeek: opts.throughWeek, playoffs: opts.playoffs, ...(input.market ? { extra: freeAgents } : {}) });
  const players = new Map<number, TradePlayer[]>();
  for (const [team, roster] of input.rosters) {
    players.set(team, roster.map((p) => {
      const v = ros.players.get(p.id);
      const zero = ros.weeks.map(() => 0);
      return { id: p.id, name: p.name, positions: p.positions, status: p.status, weekly: v?.weekly ?? zero, sim: { meanIfPlays: v?.meanIfPlays ?? zero, pPlay: v?.pPlay ?? zero, ...(v?.lead ? { lead: v.lead } : {}) } };
    }));
  }
  if (!input.market) return { weeks: ros.weeks, weights: ros.weights, weeksEquivalent: ros.weeksEquivalent, players, notes: ros.notes };
  const market = marketView(input, input.market, ros, freeAgents);
  return { weeks: ros.weeks, weights: ros.weights, weeksEquivalent: ros.weeksEquivalent, players, market, notes: [...ros.notes, ...market.notes] };
}

/** `proposeTrades` options from the context: the market only when there is one (without it the output is byte-identical to before). */
function marketOpts(ctx: TradeContext): { market?: MarketView } {
  return ctx.market ? { market: { params: ctx.market.params, players: ctx.market.players } } : {};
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

export function gradeOffer(input: PlanInput, offer: OfferInput, opts: TradeValueOptions = {}): GradedOffer {
  const ctx = tradeContext(input, opts);
  const mine = ctx.players.get(input.myTeam) ?? [];
  const theirs = ctx.players.get(offer.team) ?? [];
  const grade = gradeTrade(input.ruleset, mine, theirs, { give: offer.give, get: offer.get } satisfies TradeOffer, { protectedIds: input.preferences?.protectedPlayerIds, weeksEquivalent: ctx.weeksEquivalent });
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

export function tradeIdeas(input: PlanInput, opts: TradeValueOptions & { limit?: number } = {}): { ideas: TradeIdea[]; weeks: number[]; notes: string[]; market?: TradeIdeasSnapshot["market"] } {
  const ctx = tradeContext(input, opts);
  const mine = ctx.players.get(input.myTeam) ?? [];
  const others = new Map([...ctx.players].filter(([t]) => t !== input.myTeam));
  const raw = proposeTrades(input.ruleset, mine, others, { protectedIds: input.preferences?.protectedPlayerIds, weeksEquivalent: ctx.weeksEquivalent, limit: opts.limit === undefined ? undefined : opts.limit + (input.preferences?.declinedTrades?.length ?? 0) + (input.preferences?.pendingTrades?.length ?? 0), ...marketOpts(ctx) });
  const filtered = withoutNoted(input, ctx, raw);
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
  ideas: TradeIdea[];
  /** Every team's players with their rest-of-season weekly values (weighted). */
  teams: Record<string, TradePlayer[]>;
  protectedPlayerIds: string[];
  /** The ruleset the values were computed under, so a page can grade offers without the file. */
  ruleset: Ruleset;
  /** The market the ideas were priced on, when a snapshot was given: every rostered offensive player's market value and ours. */
  market?: { version: string; source: string; fetchedAt: string; week: number; players: Record<string, MarketPlayerView> };
  notes: string[];
}

export function tradeIdeasSnapshot(input: PlanInput, opts: TradeValueOptions & { limit?: number; now?: Date } = {}): TradeIdeasSnapshot {
  const ctx = tradeContext(input, opts);
  const mine = ctx.players.get(input.myTeam) ?? [];
  const others = new Map([...ctx.players].filter(([t]) => t !== input.myTeam));
  const protectedPlayerIds = [...(input.preferences?.protectedPlayerIds ?? [])];
  const noted = (input.preferences?.declinedTrades?.length ?? 0) + (input.preferences?.pendingTrades?.length ?? 0);
  const raw = proposeTrades(input.ruleset, mine, others, { protectedIds: protectedPlayerIds, weeksEquivalent: ctx.weeksEquivalent, limit: opts.limit === undefined ? undefined : opts.limit + noted, ...marketOpts(ctx) });
  const filtered = withoutNoted(input, ctx, raw);
  const ideas = opts.limit === undefined ? filtered.ideas : filtered.ideas.slice(0, opts.limit);
  const snapshot: TradeIdeasSnapshot = {
    leagueId: input.leagueId, periodKey: `${input.period.season}-w${String(input.period.week).padStart(2, "0")}`,
    generatedAt: (opts.now ?? new Date()).toISOString(), myTeam: input.myTeam, weeks: ctx.weeks, weights: ctx.weights, weeksEquivalent: ctx.weeksEquivalent, ideas,
    teams: Object.fromEntries([...ctx.players].map(([t, ps]) => [String(t), ps])), protectedPlayerIds, ruleset: input.ruleset, notes: [...ctx.notes, ...filtered.notes],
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
 * name no team, or match a note in the league settings are held with the reason.
 */
export function gradeIncomingOffers(input: PlanInput, opts: TradeValueOptions = {}): { offers: GradedIncomingOffer[]; intents: PlanIntent[]; notes: string[] } {
  const offers: GradedIncomingOffer[] = [];
  const intents: PlanIntent[] = [];
  const notes: string[] = [];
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
    const trade = { team: offer.otherTeam, give: offer.give, get: offer.get };
    const declined = (input.preferences?.declinedTrades ?? []).find((n) => matchesNote(n, trade, (id) => nameIn(offer, id)));
    if (declined) {
      const who = `give ${offer.give.map((id) => nameIn(offer, id) ?? id).join(", ")}; get ${offer.get.map((id) => nameIn(offer, id) ?? id).join(", ")}`;
      intents.push({ type: "trade_respond", payload: { ...trade, decision: "reject" }, summary: `Reject ${label}: ${who} (declined before${declined.date ? ` on ${declined.date}` : ""}${declined.note ? `: ${declined.note}` : ""})` });
      offers.push({ offer, decision: "reject", matched: { kind: "declined", note: declined }, hold: `${label}: the same offer was declined before${declined.date ? ` on ${declined.date}` : ""}` });
      continue;
    }
    find ??= noteFinder(input, tradeContext(input, opts));
    const graded = gradeOffer(input, { team: offer.otherTeam, give: offer.give, get: offer.get }, opts);
    const pendingNote = find(trade);
    const matched = pendingNote ? { kind: pendingNote.kind, note: pendingNote.note } : undefined;
    const g = graded.grade;
    const who = `give ${graded.giveNames.join(", ") || "nobody"}; get ${graded.getNames.join(", ") || "nobody"}`;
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
