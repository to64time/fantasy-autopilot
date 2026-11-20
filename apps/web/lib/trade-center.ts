/**
 * The trade center (BUILD-QUEUE item 7; Kyle, Oct 27 2026): the week's trade ideas with filters (team, position, shape,
 * "they gain +1/week"), a thumbs-up that puts the proposal on the ledger and a pending note on the league, a
 * thumbs-down that adds a declined note, Accept / Reject on the offers pending on Yahoo, and the history of every
 * proposal and reply. Nothing is sent from here. While trades are off the ladder (the level in force is unset, observe
 * or off) a row waits as a by-hand move (`alerted`: Done / Skip, Kyle makes it on Yahoo himself); once a trade type is
 * on Approve the same buttons leave it `awaiting_approval`, and the executor sends a trade only after Kyle's own Approve.
 */
import { type ActionType, SITE_ACTOR, executionPolicy } from "@fa/core";
import type { ImportedPlayer } from "@fa/connector-manual";
import type { KnownPlayer } from "@fa/connector-manual/roster-check";
import type { TradeIdea, TradePlayer } from "@fa/decisions";
import { type Db, type LeagueSettings, type TradeNote, actions, appendTradeNote, settingsInForce, snapshots } from "@fa/db";
import { matchesNote } from "@fa/planner/trade-notes";
import { and, asc, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { statusLabel } from "./format";
import { recordOwnMove } from "./own-moves";
import { siteDay } from "./site-time";

export { SITE_ACTOR };
/** The "they gain" filter: ideas that clearly help the other side too (every listed idea already does not hurt them). */
export const THEY_GAIN_PER_WEEK = 1;
export const IDEA_POSITIONS = ["QB", "RB", "WR", "TE", "K", "DEF"] as const;
export const IDEA_SHAPES = ["1-for-1", "2-for-1"] as const;
export const TRADE_TYPES = ["trade_propose", "trade_respond"] as const satisfies readonly ActionType[];

export interface IdeaFilters {
  team?: number;
  position?: (typeof IDEA_POSITIONS)[number];
  shape?: (typeof IDEA_SHAPES)[number];
  theyGain?: boolean;
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** The filters from the page's query string; anything unknown is ignored. */
export function parseIdeaFilters(q: Record<string, string | string[] | undefined>): IdeaFilters {
  const f: IdeaFilters = {};
  const team = Number(one(q.fteam));
  if (Number.isInteger(team) && team > 0) f.team = team;
  const pos = one(q.fpos);
  if ((IDEA_POSITIONS as readonly string[]).includes(pos ?? "")) f.position = pos as IdeaFilters["position"];
  const shape = one(q.fshape);
  if ((IDEA_SHAPES as readonly string[]).includes(shape ?? "")) f.shape = shape as IdeaFilters["shape"];
  if (one(q.fgain) === "1") f.theyGain = true;
  return f;
}

/** Each player's positions across every roster of the snapshot. */
export function positionsById(teams: Record<string, readonly TradePlayer[]>): Map<string, readonly string[]> {
  const out = new Map<string, readonly string[]>();
  for (const ps of Object.values(teams)) for (const p of ps) out.set(p.id, p.positions);
  return out;
}

export function filterIdeas(ideas: readonly TradeIdea[], f: IdeaFilters, positions: ReadonlyMap<string, readonly string[]>): TradeIdea[] {
  return ideas.filter((i) => {
    if (f.team !== undefined && i.team !== f.team) return false;
    if (f.shape && (i.shape ?? "1-for-1") !== f.shape) return false;
    if (f.theyGain && i.grade.theirs.perWeek < THEY_GAIN_PER_WEEK) return false;
    if (f.position && ![...i.offer.give, ...i.offer.get].some((id) => positions.get(id)?.[0] === f.position)) return false;
    return true;
  });
}

/** The declined or pending note an idea or offer matches, by the planner's own rule. */
export function tradeNoteFor(trade: { team: number; give: readonly string[]; get: readonly string[] }, prefs: Pick<LeagueSettings, "declinedTrades" | "pendingTrades">, nameOf: (id: string) => string | undefined): { kind: "declined" | "pending"; note: TradeNote } | undefined {
  const d = (prefs.declinedTrades ?? []).find((n) => matchesNote(n, trade, nameOf));
  if (d) return { kind: "declined", note: d };
  const p = (prefs.pendingTrades ?? []).find((n) => matchesNote(n, trade, nameOf));
  return p ? { kind: "pending", note: p } : undefined;
}

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().join("|") === [...b].sort().join("|");

/** True when a ledger payload is this trade (same team, same players on each side). */
export function sameTrade(payload: unknown, trade: { team: number; give: readonly string[]; get: readonly string[] }): boolean {
  const p = (payload ?? {}) as { team?: number; give?: string[]; get?: string[] };
  return p.team === trade.team && sameSet(p.give ?? [], trade.give) && sameSet(p.get ?? [], trade.get);
}

/** Where a new trade row waits: a by-hand move while its type is off the ladder, else Kyle's Approve (never `auto`: a send is always his). */
export async function tradeWaitStatus(db: Db, leagueId: string, type: (typeof TRADE_TYPES)[number]): Promise<"alerted" | "awaiting_approval"> {
  const { settings } = await settingsInForce(db, leagueId);
  return executionPolicy(settings.automation?.[type]) === "never" ? "alerted" : "awaiting_approval";
}

export interface TradeMoveResult {
  ok: boolean;
  text: string;
  actionId?: string;
}

const listNames = (xs: readonly string[]) => (xs.length ? xs.join(" + ") : "nobody");
/** A note's date is Kyle's (Pacific) day: an idea liked after 4 PM PST is not dated tomorrow (audit BUG-041). */
const dayOf = (d: Date) => siteDay(d);

/** Add a declined or pending note unless one already matches; the site's preference edit, recorded as Kyle's. */
async function addTradeNote(db: Db, leagueId: string, kind: "declinedTrades" | "pendingTrades", note: TradeNote, trade: { team: number; give: readonly string[]; get: readonly string[] }, nameOf: (id: string) => string | undefined, now: Date): Promise<boolean> {
  // Read and appended under the settings lock: two quick taps keep both notes (audit BUG-146).
  return (await appendTradeNote(db, leagueId, kind, note, (notes) => notes.some((n) => matchesNote(n, trade, nameOf)), SITE_ACTOR, now)).created;
}

const waitText = (to: "alerted" | "awaiting_approval", what: string) =>
  to === "alerted" ? `${what} It is on your to-do: make it on Yahoo yourself, then tap Done (trades are not on the ladder yet).` : `${what} It waits for your Approve; nothing is sent before it.`;

/**
 * Thumbs-up: the proposal on the ledger (`trade_propose`, Kyle's own, from the week's idea) and a pending note, so the
 * idea stops coming back. Refused for a protected player of mine. The same idea twice in a week is one row.
 */
export async function likeIdea(db: Db, input: { leagueId: string; periodKey: string; idea: TradeIdea; teamName: string; protectedIds: readonly string[]; nameOf: (id: string) => string | undefined; now?: Date }): Promise<TradeMoveResult> {
  const { idea } = input;
  const now = input.now ?? new Date();
  const guarded = idea.offer.give.filter((id) => input.protectedIds.includes(id));
  if (guarded.length) return { ok: false, text: `Not queued: ${guarded.map((id) => input.nameOf(id) ?? id).join(", ")} is protected.` };
  const trade = { team: idea.team, give: [...idea.offer.give], get: [...idea.offer.get] };
  const summary = `Propose to ${input.teamName}: give ${listNames(idea.giveNames)} for ${listNames(idea.getNames)}`;
  const to = await tradeWaitStatus(db, input.leagueId, "trade_propose");
  // Kyle's thumbs-up on the same move as an existing row: an open one is moved on as his own, one that ended is followed
  // by a new revision, one already sent is never sent twice (audit BUG-003/004: `recordOwnMove`).
  const r = await recordOwnMove(db, {
    leagueId: input.leagueId,
    periodKey: input.periodKey,
    type: "trade_propose",
    payload: trade,
    note: "liked on the site",
    explanation: { summary, trade: { mePerWeek: idea.grade.mine.perWeek, themPerWeek: idea.grade.theirs.perWeek, reason: idea.grade.reason } },
    status: to,
    waitNote: to === "alerted" ? "trades are not on the ladder: made by hand on Yahoo" : "waiting for Kyle's Approve",
  });
  if (!r.ok) return { ok: false, text: r.text, actionId: r.actionId };
  await addTradeNote(db, input.leagueId, "pendingTrades", { team: idea.team, give: [...idea.giveNames], get: [...idea.getNames], date: dayOf(now), note: "liked on the site" }, trade, input.nameOf, now);
  if (r.how === "already") return { ok: true, text: `${summary}: already queued (${statusLabel(r.status)}).`, actionId: r.actionId };
  return { ok: true, text: waitText(to, `${summary}: queued.`), actionId: r.actionId };
}

/** Thumbs-down: a declined note, so the planner never proposes it again (removable on Settings). */
export async function dislikeIdea(db: Db, input: { leagueId: string; idea: TradeIdea; teamName: string; nameOf: (id: string) => string | undefined; now?: Date }): Promise<TradeMoveResult> {
  const { idea } = input;
  const trade = { team: idea.team, give: [...idea.offer.give], get: [...idea.offer.get] };
  const added = await addTradeNote(db, input.leagueId, "declinedTrades", { team: idea.team, give: [...idea.giveNames], get: [...idea.getNames], date: dayOf(input.now ?? new Date()), note: "declined on the site" }, trade, input.nameOf, input.now ?? new Date());
  return { ok: true, text: added ? `Declined: ${listNames(idea.giveNames)} for ${listNames(idea.getNames)} with ${input.teamName} will not be suggested again (Settings lists it).` : "Already declined." };
}

export interface PendingOfferView {
  id: string;
  otherTeam?: number;
  otherTeamName?: string;
  give: string[];
  get: string[];
  names?: Record<string, string>;
}

/** Accept / Reject an offer pending on Yahoo: a `trade_respond` row of Kyle's own, waiting like a thumbs-up. */
export async function answerOffer(db: Db, input: { leagueId: string; periodKey: string; offer: PendingOfferView; decision: "accept" | "reject"; teamName: string; protectedIds: readonly string[] }): Promise<TradeMoveResult> {
  const { offer, decision } = input;
  if (offer.otherTeam === undefined) return { ok: false, text: "Yahoo's page did not say which team made this offer, so it cannot be answered from here; answer it on Yahoo." };
  const name = (id: string) => offer.names?.[id] ?? id;
  if (decision === "accept") {
    const guarded = offer.give.filter((id) => input.protectedIds.includes(id));
    if (guarded.length) return { ok: false, text: `Not accepted: ${guarded.map(name).join(", ")} is protected.` };
  }
  const summary = `${decision === "accept" ? "Accept" : "Reject"} ${input.teamName}'s offer: give ${listNames(offer.give.map(name))} for ${listNames(offer.get.map(name))}`;
  const to = await tradeWaitStatus(db, input.leagueId, "trade_respond");
  // The plan's own reply is the same move (same payload): after Kyle skipped it, his own answer is a new revision instead
  // of "Already on the ledger (cancelled)" with nothing recorded (audit BUG-003/004: `recordOwnMove`).
  const r = await recordOwnMove(db, {
    leagueId: input.leagueId,
    periodKey: input.periodKey,
    type: "trade_respond",
    payload: { team: offer.otherTeam, give: [...offer.give], get: [...offer.get], decision },
    note: `${decision} on the site`,
    explanation: { summary },
    status: to,
    waitNote: to === "alerted" ? "trades are not on the ladder: answered by hand on Yahoo" : "waiting for Kyle's Approve",
  });
  if (!r.ok) return { ok: false, text: r.text, actionId: r.actionId };
  if (r.how === "already") return { ok: true, text: `${summary}: already recorded (${statusLabel(r.status)}).`, actionId: r.actionId };
  return { ok: true, text: waitText(to, `${summary}: recorded.`), actionId: r.actionId };
}

export type TradeRow = { id: string; type: string; status: string; periodKey: string; payload: unknown; explanation: unknown; createdAt: Date; updatedAt: Date };
/** My roster in one import, with the read's unresolved rows (a missing player may be one of them: audit BUG-051). */
type Import = { fetchedAt: Date; roster: ImportedPlayer[]; unresolved?: readonly unknown[] };

/** Every trade row of the league, newest first. */
export async function tradeRows(db: Db, leagueId: string, limit = 40): Promise<TradeRow[]> {
  return db
    .select({ id: actions.id, type: actions.type, status: actions.status, periodKey: actions.periodKey, payload: actions.payload, explanation: actions.explanation, createdAt: actions.createdAt, updatedAt: actions.updatedAt })
    .from(actions)
    .where(and(eq(actions.leagueId, leagueId), inArray(actions.type, [...TRADE_TYPES])))
    .orderBy(desc(actions.createdAt))
    .limit(limit);
}

/** The ledger rows still waiting on Kyle (by hand, Approve) or the executor. */
export const OPEN_STATUSES = new Set(["proposed", "awaiting_approval", "alerted", "submitted"]);

/**
 * How a proposal or an accepted offer ended, from my roster in the imports after it: "went through" once an import
 * shows the players moved; otherwise its ledger status says where it stands (a reject never moves anyone).
 */
export function tradeOutcome<R>(
  row: TradeRow,
  imports: ReadonlyArray<{ fetchedAt: Date; roster: R; unresolved?: readonly unknown[] }>,
  shows: (move: { type: ActionType; payload: unknown }, roster: R, read: { unresolved?: readonly unknown[]; known?: ReadonlyMap<string, KnownPlayer> }) => boolean,
  /** Name and Yahoo id of each player the imports list (`knownPlayers`): an unresolved row that cannot be a traded player no longer holds "went through" back (audit BUG-114). */
  known?: ReadonlyMap<string, KnownPlayer>,
): string {
  const p = (row.payload ?? {}) as { decision?: string };
  if (row.type === "trade_respond" && p.decision === "reject") return row.status === "confirmed" || row.status === "reported_done" ? "rejected" : statusLabel(row.status);
  const after = imports.filter((i) => i.fetchedAt.getTime() > row.createdAt.getTime());
  if (after.some((i) => shows({ type: row.type as ActionType, payload: row.payload }, i.roster, { unresolved: i.unresolved, ...(known ? { known } : {}) }))) return "went through";
  if (row.status === "confirmed" || row.status === "reported_done") return row.type === "trade_propose" ? "sent; not accepted yet" : "accepted; not on the roster yet";
  return statusLabel(row.status);
}

/** The filters back as a query string (for the forms' return address). */
export function filterQuery(f: IdeaFilters): string {
  const q = new URLSearchParams();
  if (f.team !== undefined) q.set("fteam", String(f.team));
  if (f.position) q.set("fpos", f.position);
  if (f.shape) q.set("fshape", f.shape);
  if (f.theyGain) q.set("fgain", "1");
  return q.toString();
}

/** My roster in each import since `since`, oldest first (the history's "went through"). */
export async function myRosterImports(db: Db, leagueId: string, myTeam: number, since: Date): Promise<Import[]> {
  const found = await db
    .select({
      fetchedAt: snapshots.fetchedAt,
      roster: sql<Import["roster"] | null>`${snapshots.payload}->'rosters'->(${String(myTeam)}::text)`,
      unresolved: sql<unknown[] | null>`${snapshots.payload}->'unresolved'->(${String(myTeam)}::text)`,
    })
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, "roster-import"), gt(snapshots.fetchedAt, since)))
    .orderBy(asc(snapshots.fetchedAt));
  return found.map((f) => ({ fetchedAt: f.fetchedAt, roster: f.roster ?? [], ...(f.unresolved?.length ? { unresolved: f.unresolved } : {}) }));
}
