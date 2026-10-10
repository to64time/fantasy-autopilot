/**
 * Trade grading on top of the rest-of-season forecast: a player is worth his per-week forecast in
 * every remaining week (0 on a bye), through the last regular-season week by default.
 */
import type { ActionType } from "@fa/core";
import { gradeTrade, proposeTrades, type TradeGrade, type TradeIdea, type TradeOffer, type TradePlayer } from "@fa/decisions";
import type { Ruleset } from "@fa/rules";
import { type PlanInput, restOfSeason } from "./index";

export interface TradeContext {
  /** The weeks valued, first = the current week. */
  weeks: number[];
  players: Map<number, TradePlayer[]>;
  notes: string[];
}

export function tradeContext(input: PlanInput, opts: { throughWeek?: number } = {}): TradeContext {
  const ros = restOfSeason(input, opts);
  const players = new Map<number, TradePlayer[]>();
  for (const [team, roster] of input.rosters) {
    players.set(team, roster.map((p) => ({ id: p.id, name: p.name, positions: p.positions, status: p.status, weekly: ros.players.get(p.id)?.weekly ?? ros.weeks.map(() => 0) })));
  }
  return { weeks: ros.weeks, players, notes: ros.notes };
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

export function gradeOffer(input: PlanInput, offer: OfferInput, opts: { throughWeek?: number } = {}): GradedOffer {
  const ctx = tradeContext(input, opts);
  const mine = ctx.players.get(input.myTeam) ?? [];
  const theirs = ctx.players.get(offer.team) ?? [];
  const grade = gradeTrade(input.ruleset, mine, theirs, { give: offer.give, get: offer.get } satisfies TradeOffer, { protectedIds: input.preferences?.protectedPlayerIds });
  if (!theirs.length) grade.issues.push(`team ${offer.team} has no imported roster`);
  return { offer, giveNames: names(offer.give, mine), getNames: names(offer.get, theirs), grade, weeks: ctx.weeks, notes: ctx.notes };
}

export function tradeIdeas(input: PlanInput, opts: { throughWeek?: number; limit?: number } = {}): { ideas: TradeIdea[]; weeks: number[]; notes: string[] } {
  const ctx = tradeContext(input, opts);
  const mine = ctx.players.get(input.myTeam) ?? [];
  const others = new Map([...ctx.players].filter(([t]) => t !== input.myTeam));
  const ideas = proposeTrades(input.ruleset, mine, others, { protectedIds: input.preferences?.protectedPlayerIds, limit: opts.limit });
  return { ideas, weeks: ctx.weeks, notes: ctx.notes };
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
  ideas: TradeIdea[];
  /** Every team's players with their rest-of-season weekly values. */
  teams: Record<string, TradePlayer[]>;
  protectedPlayerIds: string[];
  /** The ruleset the values were computed under, so a page can grade offers without the file. */
  ruleset: Ruleset;
  notes: string[];
}

export function tradeIdeasSnapshot(input: PlanInput, opts: { throughWeek?: number; limit?: number; now?: Date } = {}): TradeIdeasSnapshot {
  const ctx = tradeContext(input, opts);
  const mine = ctx.players.get(input.myTeam) ?? [];
  const others = new Map([...ctx.players].filter(([t]) => t !== input.myTeam));
  const protectedPlayerIds = [...(input.preferences?.protectedPlayerIds ?? [])];
  const ideas = proposeTrades(input.ruleset, mine, others, { protectedIds: protectedPlayerIds, limit: opts.limit });
  return {
    leagueId: input.leagueId, periodKey: `${input.period.season}-w${String(input.period.week).padStart(2, "0")}`,
    generatedAt: (opts.now ?? new Date()).toISOString(), myTeam: input.myTeam, weeks: ctx.weeks, ideas,
    teams: Object.fromEntries([...ctx.players].map(([t, ps]) => [String(t), ps])), protectedPlayerIds, ruleset: input.ruleset, notes: ctx.notes,
  };
}

export function describeIdeas(s: Pick<TradeIdeasSnapshot, "ideas" | "weeks">, limit = 3): string {
  const f = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(1)}`;
  if (!s.ideas.length) return `Trade ideas (weeks ${s.weeks[0]}-${s.weeks[s.weeks.length - 1]}): none clear the bar.`;
  return [`Trade ideas (weeks ${s.weeks[0]}-${s.weeks[s.weeks.length - 1]}):`, ...s.ideas.slice(0, limit).map((i) => `  team ${i.team}: ${i.giveNames.join(", ")} for ${i.getNames.join(", ")} (me ${f(i.grade.mine.perWeek)}/wk, them ${f(i.grade.theirs.perWeek)}/wk)`)].join("\n");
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
}

/**
 * Grade the offers pending on Yahoo and turn the clear ones into `trade_respond` intents: a clearly
 * losing offer is answered "reject" (Kyle's rule: auto-reject those), a clearly winning one "accept"
 * (always behind his approval), the rest are listed for him to decide. Offers that did not resolve,
 * name no team, or match a note in the league settings are held with the reason.
 */
export function gradeIncomingOffers(input: PlanInput, opts: { throughWeek?: number } = {}): { offers: GradedIncomingOffer[]; intents: Array<{ type: ActionType; payload: unknown; summary: string }>; notes: string[] } {
  const offers: GradedIncomingOffer[] = [];
  const intents: Array<{ type: ActionType; payload: unknown; summary: string }> = [];
  const notes: string[] = [];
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
    const graded = gradeOffer(input, { team: offer.otherTeam, give: offer.give, get: offer.get }, opts);
    const g = graded.grade;
    const who = `give ${graded.giveNames.join(", ") || "nobody"}; get ${graded.getNames.join(", ") || "nobody"}`;
    if (g.verdict === "reject") {
      intents.push({ type: "trade_respond", payload: { team: offer.otherTeam, give: offer.give, get: offer.get, decision: "reject" }, summary: `Reject ${label}: ${who} (${g.reason})` });
      offers.push({ offer, graded, decision: "reject" });
    } else if (g.verdict === "accept") {
      intents.push({ type: "trade_respond", payload: { team: offer.otherTeam, give: offer.give, get: offer.get, decision: "accept" }, summary: `Accept ${label}: ${who} (${g.reason})` });
      offers.push({ offer, graded, decision: "accept" });
    } else offers.push({ offer, graded, hold: `${label}: ${g.reason}` });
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
      lines.push(`  ${team}: HOLD — ${o.hold}`);
      continue;
    }
    const g = o.graded;
    const verdict = o.decision ? o.decision.toUpperCase() : "YOUR CALL";
    lines.push(`  ${team}: give ${g.giveNames.join(", ") || "nobody"}; get ${g.getNames.join(", ") || "nobody"} → ${verdict} (me ${f(g.grade.mine.perWeek)}/wk, them ${f(g.grade.theirs.perWeek)}/wk)`);
    for (const i of g.grade.issues) lines.push(`    note: ${i}`);
  }
  return lines.join("\n");
}
