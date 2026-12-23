/**
 * What Kyle changes from the site's Settings page (BUILD-QUEUE item 4): the automation level per move type and the owner
 * preferences. Kyle, Oct 27 2026:
 * - the site sets levels up to Approve (`SITE_LEVELS`) and may lower an `auto` one; raising a type to `auto` stays a
 *   chat decision (leagues.json, Set up database);
 * - an edit made here survives Set up database (`settings.siteEdits`, read by `applyAutomation` / `applyPreferences`)
 *   unless registry_from_file is ticked, the same rule as the registry's team names.
 * Trades are never on the ladder (every send is Kyle's) and neither are the Hawks' cap moves.
 */
import { ACTION_TYPES, type ActionType, type AutomationLevel } from "@fa/core";
import { boundWaits } from "./locks";
import { and, eq, isNull, or } from "drizzle-orm";
import type { Db } from "./client";
import { type DeskDecisionRecord, type DpeRecord, type HoldChoiceRecord, type LeagueSettings, type OfferCloseRecord, type PreferenceKey, type TradeNote, type TradeReactionRecord, leagues, pauses } from "./schema";

/** The levels the site may set. */
export const SITE_LEVELS = ["off", "observe", "recommend", "approve"] as const satisfies readonly AutomationLevel[];
/** The move types the site's ladder covers for the NFL league. */
export const LADDER_TYPES = ["set_lineup", "move_to_ir", "add", "drop", "add_drop", "waiver_claim"] as const satisfies readonly ActionType[];
/** The baseball team's moves the site can turn off or back to Approve (Dec 11 2026: the offseason autopilot's). */
export const MLB_LADDER_TYPES = ["fa_bid", "tender", "restructure"] as const satisfies readonly ActionType[];

/**
 * The move types a league's ladder covers, by its sport: the Hawks only lineups (every other move is a cap move Kyle
 * makes), a baseball league its offseason moves, the NFL league all six; any other sport none. The Settings page shows
 * these and `updateLadder` saves only these (audit B-07: the save knew the NFL list only).
 */
export function ladderTypesFor(sport: string): readonly ActionType[] {
  return sport === "nba" ? ["set_lineup"] : sport === "nfl" ? LADDER_TYPES : sport === "mlb" ? MLB_LADDER_TYPES : [];
}
/** Positions a pickup suggestion can be hidden for. */
export const PICKUP_POSITIONS = ["QB", "RB", "WR", "TE", "K", "DEF"] as const;

export class SettingsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SettingsError";
  }
}

/**
 * Read a league's settings and write them back inside one transaction that holds the league's row (SELECT ... FOR
 * UPDATE). Every edit used to read the whole JSON column and write it back, so two at the same moment (two quick 👎
 * taps, a Settings save during a reaction, a seed beside a site edit) lost one of them, and a lost `siteEdits` stamp let
 * the next seed overwrite Kyle's edit (audit BUG-050). `edit` gets the stored settings and returns what to write
 * (`next`; undefined writes nothing) and the caller's result; a throw inside it writes nothing.
 */
export async function editLeagueSettings<T>(
  db: Db,
  leagueId: string,
  edit: (current: LeagueSettings, league: { sport: string }) => { next?: LeagueSettings; result: T },
  missing: (leagueId: string) => Error = (id) => new SettingsError(`league ${id} is not in the database`),
): Promise<T> {
  return db.transaction(async (tx) => {
    await boundWaits(tx);
    const [row] = await tx.select({ settings: leagues.settings, sport: leagues.sport }).from(leagues).where(eq(leagues.id, leagueId)).for("update");
    if (!row) throw missing(leagueId);
    const { next, result } = edit(row.settings ?? {}, { sport: row.sport });
    if (next) await tx.update(leagues).set({ settings: next }).where(eq(leagues.id, leagueId));
    return result;
  });
}

function stamp(next: LeagueSettings, part: "automation" | "preferences", keys: readonly string[], actor: string, now: Date): void {
  const edits = { ...next.siteEdits };
  const had = new Set<string>(edits[part] ?? []);
  for (const k of keys) had.add(k);
  (edits as Record<string, unknown>)[part] = [...had].sort();
  edits.at = now.toISOString();
  edits.by = actor;
  next.siteEdits = edits;
}

/**
 * Set move types' levels from the site. Every type named must be on the league's ladder (`ladderTypesFor` its sport)
 * and every level one the site may set, or nothing is written. A type set here also leaves the after-first-save block:
 * Kyle's newest choice wins over a level still waiting on the first confirmed save.
 */
export async function updateLadder(db: Db, leagueId: string, levels: Partial<Record<string, string>>, actor: string, now: Date = new Date()): Promise<LeagueSettings> {
  const entries = Object.entries(levels);
  return editLeagueSettings(db, leagueId, (current, league) => {
    // The league's sport names its ladder, read with the row's lock (no unlocked read first: BUG-050). A throw here
    // writes nothing.
    const ladder: readonly string[] = ladderTypesFor(league.sport);
    for (const [type, level] of entries) {
      if (!ladder.includes(type)) throw new SettingsError(`${type.replace(/_/g, " ")} is not on the ladder: trades and cap moves are always yours`);
      if (level === "auto") throw new SettingsError("automatic is set in a chat, not on the site");
      if (!(SITE_LEVELS as readonly string[]).includes(level ?? "")) throw new SettingsError(`"${level}" is not a level the site can set`);
    }
    if (!entries.length) return { result: current };
    const next: LeagueSettings = { ...current, automation: { ...current.automation } };
    const after = { ...current.automationAfterFirstSave };
    for (const [type, level] of entries) {
      next.automation![type as ActionType] = level as AutomationLevel;
      delete after[type as ActionType];
    }
    if (Object.keys(after).length) next.automationAfterFirstSave = after;
    else delete next.automationAfterFirstSave;
    stamp(next, "automation", entries.map(([t]) => t), actor, now);
    return { next, result: next };
  });
}

/** A preferences change from the site: each key given replaces the stored value whole; a margin of null means the default. */
export interface PreferencesEdit {
  protectedPlayers?: Array<{ id: string; name: string; note?: string }>;
  hiddenPickupPositions?: string[];
  declinedTrades?: TradeNote[];
  pendingTrades?: TradeNote[];
  valuableMargin?: number | null;
  stashMargin?: number | null;
}

const MAX_TEXT = 200;
function text(x: unknown, where: string, max = MAX_TEXT): string {
  if (typeof x !== "string") throw new SettingsError(`${where} must be text`);
  const t = x.trim();
  // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting them is the point
  if (!t || t.length > max || /[\u0000-\u001f\u007f]/.test(t)) throw new SettingsError(`${where}: 1-${max} characters`);
  return t;
}

/** A trade note as the planner reads it (`declinedTrades` / `pendingTrades`): a team, players by name, a date, a note. */
export function cleanTradeNote(n: TradeNote, where: string): TradeNote {
  const out: TradeNote = {};
  if (n.team !== undefined) {
    if (!Number.isInteger(n.team) || n.team < 1 || n.team > 40) throw new SettingsError(`${where}: the team is a number 1-40`);
    out.team = n.team;
  }
  for (const side of ["give", "get"] as const) {
    const names = (n[side] ?? []).map((p, i) => text(p, `${where} ${side} player ${i + 1}`, 60));
    if (names.length) out[side] = names;
  }
  if (n.date !== undefined) {
    if (typeof n.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(n.date)) throw new SettingsError(`${where}: the date is YYYY-MM-DD`);
    out.date = n.date;
  }
  if (n.note !== undefined && n.note !== "") out.note = text(n.note, `${where} note`);
  if (!out.give && !out.get && out.team === undefined) throw new SettingsError(`${where}: name a team or the players`);
  return out;
}

function margin(x: number | null, where: string): number | undefined {
  if (x === null) return undefined;
  if (typeof x !== "number" || !Number.isFinite(x) || x < 0 || x > 100) throw new SettingsError(`${where} is a number of points from 0 to 100`);
  return x;
}

/** Write the preferences Kyle changed on the site; every value is checked first, or nothing is written. */
export async function updatePreferences(db: Db, leagueId: string, edit: PreferencesEdit, actor: string, now: Date = new Date()): Promise<LeagueSettings> {
  return editLeagueSettings(db, leagueId, (current) => preferencesEdited(current, edit, actor, now));
}

function preferencesEdited(current: LeagueSettings, edit: PreferencesEdit, actor: string, now: Date): { next?: LeagueSettings; result: LeagueSettings } {
  const next: LeagueSettings = { ...current };
  const keys: PreferenceKey[] = [];
  if (edit.protectedPlayers) {
    const seen = new Set<string>();
    const list: Array<{ id: string; name: string; note?: string }> = [];
    for (const [i, p] of edit.protectedPlayers.entries()) {
      const id = text(p.id, `protected player ${i + 1}'s id`, 40);
      if (seen.has(id)) continue;
      seen.add(id);
      list.push({ id, name: text(p.name, `protected player ${i + 1}'s name`, 60), ...(p.note ? { note: text(p.note, `protected player ${i + 1}'s note`) } : {}) });
    }
    next.protectedPlayers = list;
    next.protectedPlayerIds = list.map((p) => p.id);
    keys.push("protectedPlayers");
  }
  if (edit.hiddenPickupPositions) {
    const bad = edit.hiddenPickupPositions.filter((p) => !(PICKUP_POSITIONS as readonly string[]).includes(p));
    if (bad.length) throw new SettingsError(`not a position: ${bad.join(", ")}`);
    next.hiddenPickupPositions = PICKUP_POSITIONS.filter((p) => edit.hiddenPickupPositions!.includes(p));
    keys.push("hiddenPickupPositions");
  }
  for (const k of ["declinedTrades", "pendingTrades"] as const) {
    if (!edit[k]) continue;
    next[k] = edit[k]!.map((n, i) => cleanTradeNote(n, `${k === "declinedTrades" ? "declined" : "pending"} trade ${i + 1}`));
    keys.push(k);
  }
  for (const k of ["valuableMargin", "stashMargin"] as const) {
    if (edit[k] === undefined) continue;
    const v = margin(edit[k]!, k === "valuableMargin" ? "the valuable margin" : "the stash margin");
    if (v === undefined) delete next[k];
    else next[k] = v;
    keys.push(k);
  }
  if (!keys.length) return { result: current };
  stamp(next, "preferences", keys, actor, now);
  return { next, result: next };
}

/**
 * A preferences change worked out from the settings as stored, inside the lock (audit BUG-146): the Settings form's
 * lists (the trade notes with a row removed or added) are built from what is stored at the write, not from a read made
 * before it, so a 👎 at the same moment is kept. `build` returns only what changes; `changed` is false when nothing did.
 */
export async function editPreferences(db: Db, leagueId: string, build: (current: LeagueSettings) => PreferencesEdit, actor: string, now: Date = new Date()): Promise<{ changed: boolean; settings: LeagueSettings }> {
  return editLeagueSettings(db, leagueId, (current) => {
    const r = preferencesEdited(current, build(current), actor, now);
    return { next: r.next, result: { changed: r.next !== undefined, settings: r.result } };
  });
}

/**
 * Append one declined or pending trade note (a 👍 / 👎 on the site), read and written inside the lock (audit BUG-146:
 * the site read the list first and sent it back whole, so two quick taps stored one note and both answered "Declined").
 * `already` is asked about the stored list; a match writes nothing. Returns whether the note was added.
 */
export async function appendTradeNote(db: Db, leagueId: string, kind: "declinedTrades" | "pendingTrades", note: TradeNote, already: (notes: readonly TradeNote[]) => boolean, actor: string, now: Date = new Date()): Promise<{ created: boolean }> {
  const where = kind === "declinedTrades" ? "declined trade" : "pending trade";
  const clean = cleanTradeNote(note, where);
  return editLeagueSettings<{ created: boolean }>(db, leagueId, (current) => {
    const list = current[kind] ?? [];
    if (already(list)) return { result: { created: false } };
    const next: LeagueSettings = { ...current, [kind]: [...list, clean] };
    stamp(next, "preferences", [kind], actor, now);
    return { next, result: { created: true } };
  });
}

const TRADE_REACTION_REASONS = ["up", "gives-too-much", "wrong-player", "wrong-team", "not-now"] as const;
const TRADE_REACTIONS_KEPT = 300;

/**
 * Kyle's reaction to a Brainstorm idea (Oct 31 2026): appended to `settings.tradeReactions` (the same reaction to the
 * same idea on the same day is one), the newest 300 kept. Returns whether it was new.
 */
export async function recordTradeReaction(db: Db, leagueId: string, r: TradeReactionRecord, actor: string, now: Date = new Date()): Promise<{ created: boolean }> {
  if (!(TRADE_REACTION_REASONS as readonly string[]).includes(r.reason)) throw new SettingsError(`not a reaction: ${r.reason}`);
  if (!["sell", "buy", "absorb"].includes(r.kind)) throw new SettingsError(`not an idea kind: ${r.kind}`);
  if (r.reason === "wrong-player" && !r.player) throw new SettingsError("a wrong-player reaction names the player");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date)) throw new SettingsError(`not a date: ${r.date}`);
  const clean: TradeReactionRecord = {
    key: text(r.key, "the idea", 200),
    kind: r.kind,
    teamId: text(r.teamId, "the team id", 40),
    teamName: text(r.teamName, "the team", 60),
    focus: text(r.focus, "the player", 60),
    reason: r.reason,
    ...(r.player ? { player: text(r.player, "the player", 60) } : {}),
    date: r.date,
    by: actor,
    at: now.toISOString(),
  };
  return editLeagueSettings<{ created: boolean }>(db, leagueId, (current) => {
    const list = current.tradeReactions ?? [];
    if (list.some((x) => x.key === clean.key && x.reason === clean.reason && x.player === clean.player && x.date === clean.date)) return { result: { created: false } };
    return { next: { ...current, tradeReactions: [...list, clean].slice(-TRADE_REACTIONS_KEPT) }, result: { created: true } };
  });
}

const OFFER_CLOSES_KEPT = 200;

/**
 * Kyle's Done, Dead or Reopen on a row of the open offers list (build E, Dec 3 2026), or the hourly Slack read's when a
 * feed trade settles the row (actor `auto:feed-trade`, with a `note`): Done and Dead are appended to
 * `settings.offerCloses` (the newest 200 kept); Reopen removes the row's closes. Returns whether anything changed.
 */
export async function recordOfferClose(db: Db, leagueId: string, c: Omit<OfferCloseRecord, "how" | "at" | "by"> & { how: OfferCloseRecord["how"] | "open" }, actor: string, now: Date = new Date()): Promise<{ changed: boolean }> {
  if (!["done", "dead", "open"].includes(c.how)) throw new SettingsError(`not a close: ${c.how}`);
  const key = text(c.key, "the conversation", 120);
  const offerId = text(c.offerId, "the offer", 120);
  const teamId = text(c.teamId, "the team id", 40);
  const teamName = text(c.teamName, "the team", 60);
  const note = c.note === undefined ? undefined : text(c.note, "the note", 400);
  return editLeagueSettings<{ changed: boolean }>(db, leagueId, (current) => {
    const list = current.offerCloses ?? [];
    // A row is its conversation and its team: keys written before audit B-48 carried the team only sometimes ("G1" or
    // "G1|<team>"), so a close stored under either form is this row's, and Reopen removes both.
    const conversation = (k: string) => k.split("|")[0];
    const sameRow = (x: OfferCloseRecord) => x.teamId === teamId && conversation(x.key) === conversation(key);
    if (c.how === "open") {
      const kept = list.filter((x) => !sameRow(x));
      return kept.length === list.length ? { result: { changed: false } } : { next: { ...current, offerCloses: kept }, result: { changed: true } };
    }
    const newest = list.filter(sameRow).at(-1);
    if (newest && newest.offerId === offerId && newest.how === c.how) return { result: { changed: false } };
    const record: OfferCloseRecord = { key, offerId, teamId, teamName, how: c.how, at: now.toISOString(), by: actor, ...(note ? { note } : {}) };
    return { next: { ...current, offerCloses: [...list, record].slice(-OFFER_CLOSES_KEPT) }, result: { changed: true } };
  });
}

const HOLD_CHOICES_KEPT = 60;

/**
 * Kyle's Keep / Renounce on a cap hold (build F, Dec 5 2026: "Switch per player"), or "default" to go back to the
 * board's call: one record per player (the newest kept), in `settings.holdChoices`. Returns whether anything changed.
 */
export async function recordHoldChoice(db: Db, leagueId: string, c: { name: string; choice: HoldChoiceRecord["choice"] | "default" }, actor: string, now: Date = new Date()): Promise<{ changed: boolean }> {
  if (!["keep", "renounce", "sign-and-trade", "default"].includes(c.choice)) throw new SettingsError(`not a hold choice: ${c.choice}`);
  const name = text(c.name, "the player", 60);
  return editLeagueSettings<{ changed: boolean }>(db, leagueId, (current) => {
    const list = current.holdChoices ?? [];
    const others = list.filter((x) => x.name !== name);
    const was = list.find((x) => x.name === name);
    if (c.choice === "default") return was ? { next: { ...current, holdChoices: others }, result: { changed: true } } : { result: { changed: false } };
    if (was?.choice === c.choice) return { result: { changed: false } };
    const record: HoldChoiceRecord = { name, choice: c.choice, at: now.toISOString(), by: actor };
    return { next: { ...current, holdChoices: [...others, record].slice(-HOLD_CHOICES_KEPT) }, result: { changed: true } };
  });
}

/** Kyle's hold switches by player name (the Cap tab, the nightly summer grades). */
export function holdChoicesOf(settings: Pick<LeagueSettings, "holdChoices"> | null | undefined): Record<string, HoldChoiceRecord["choice"]> {
  return Object.fromEntries((settings?.holdChoices ?? []).map((x) => [x.name, x.choice]));
}

const DESK_DECISIONS_KEPT = 200;

/**
 * Kyle's Confirm or Not a ruling on a Possible ruling (the league admin desk, Dec 8 2026), or "clear" to put it back:
 * one record per post (the newest kept), in `settings.deskDecisions`. Nothing in the rules changes here: a confirmed
 * ruling reaches `leagues/hawks/admin-desk.json` and the ruleset only in a PR.
 */
export async function recordDeskDecision(db: Db, leagueId: string, c: { postId: string; status: DeskDecisionRecord["status"] | "clear" }, actor: string, now: Date = new Date()): Promise<{ changed: boolean }> {
  if (!["confirmed", "rejected", "clear"].includes(c.status)) throw new SettingsError(`not a ruling decision: ${c.status}`);
  const postId = text(c.postId, "the post", 80);
  return editLeagueSettings<{ changed: boolean }>(db, leagueId, (current) => {
    const list = current.deskDecisions ?? [];
    const others = list.filter((x) => x.postId !== postId);
    const was = list.find((x) => x.postId === postId);
    if (c.status === "clear") return was ? { next: { ...current, deskDecisions: others }, result: { changed: true } } : { result: { changed: false } };
    if (was?.status === c.status) return { result: { changed: false } };
    const record: DeskDecisionRecord = { postId, status: c.status, at: now.toISOString(), by: actor };
    return { next: { ...current, deskDecisions: [...others, record].slice(-DESK_DECISIONS_KEPT) }, result: { changed: true } };
  });
}

const DPES_KEPT = 20;

/**
 * A Disabled Player Exception (CBA Pg. 10; Kyle, Dec 5 2026: "Flag + use once approved"): "flagged" by the daily run
 * (kept once: a flag never undoes Kyle's Approved or Used), "approved" or "used" by Kyle on the Cap tab, "clear" to
 * drop it. One record per player and season. Returns whether anything changed.
 */
export async function recordDpe(
  db: Db,
  leagueId: string,
  c: { player: string; season: string; status: DpeRecord["status"] | "clear"; amount?: number; why?: string; until?: string },
  actor: string,
  now: Date = new Date(),
): Promise<{ changed: boolean }> {
  if (!["flagged", "approved", "used", "clear"].includes(c.status)) throw new SettingsError(`not a DPE status: ${c.status}`);
  const player = text(c.player, "the player", 60);
  const season = text(c.season, "the season", 10);
  if (!/^\d{4}-\d{2}$/.test(season)) throw new SettingsError(`not a season: ${season}`);
  if (c.amount !== undefined && !(Number.isFinite(c.amount) && c.amount > 0)) throw new SettingsError("a DPE's amount is a positive number of dollars");
  if (c.until !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(c.until)) throw new SettingsError(`not a day: ${c.until}`);
  return editLeagueSettings<{ changed: boolean }>(db, leagueId, (current) => {
    const list = current.dpes ?? [];
    const same = (x: DpeRecord) => x.player === player && x.season === season;
    const was = list.find(same);
    const others = list.filter((x) => !same(x));
    if (c.status === "clear") return was ? { next: { ...current, dpes: others }, result: { changed: true } } : { result: { changed: false } };
    if (c.status === "flagged" && was) return { result: { changed: false } };
    if (was?.status === c.status) return { result: { changed: false } };
    const amount = c.amount ?? was?.amount;
    const why = c.why ?? was?.why;
    const until = c.until ?? was?.until;
    const record: DpeRecord = { player, season, status: c.status, ...(amount !== undefined ? { amount: Math.round(amount) } : {}), ...(why ? { why: text(why, "the reason", 80) } : {}), ...(until ? { until } : {}), at: now.toISOString(), by: actor };
    return { next: { ...current, dpes: [...others, record].slice(-DPES_KEPT) }, result: { changed: true } };
  });
}

/**
 * The DPE the trade checks may use (Pg. 10): approved by the commissioner, not used, with its amount, for `season`, up
 * to its trade deadline (the record's `until`, else `deadline`; the DPE expires at it). The newest when there are several.
 */
export function dpeInForce(settings: Pick<LeagueSettings, "dpes"> | null | undefined, o: { season: string; today: string; deadline?: string }): { player: string; amount: number } | undefined {
  const r = (settings?.dpes ?? []).filter((x) => x.season === o.season && x.status === "approved" && x.amount !== undefined && !((x.until ?? o.deadline) && o.today > (x.until ?? o.deadline)!)).at(-1);
  return r ? { player: r.player, amount: r.amount! } : undefined;
}

/** The pauses in force for a league: its own (whole league or one move type) and global ones. */
export async function activePauses(db: Db, leagueId: string) {
  return db
    .select()
    .from(pauses)
    .where(and(isNull(pauses.clearedAt), or(eq(pauses.leagueId, leagueId), isNull(pauses.leagueId))))
    .orderBy(pauses.createdAt);
}

/** True when the move type exists in `@fa/core` (a form value is checked before it reaches a pause). */
export function isActionType(x: string): x is ActionType {
  return (ACTION_TYPES as readonly string[]).includes(x);
}
