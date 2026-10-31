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
import { and, eq, isNull, or } from "drizzle-orm";
import type { Db } from "./client";
import { type LeagueSettings, type PreferenceKey, type TradeNote, type TradeReactionRecord, leagues, pauses } from "./schema";

/** The levels the site may set. */
export const SITE_LEVELS = ["off", "observe", "recommend", "approve"] as const satisfies readonly AutomationLevel[];
/** The move types the site's ladder covers. */
export const LADDER_TYPES = ["set_lineup", "move_to_ir", "add", "drop", "add_drop", "waiver_claim"] as const satisfies readonly ActionType[];
/** Positions a pickup suggestion can be hidden for. */
export const PICKUP_POSITIONS = ["QB", "RB", "WR", "TE", "K", "DEF"] as const;

export class SettingsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SettingsError";
  }
}

async function settingsOf(db: Db, leagueId: string): Promise<LeagueSettings> {
  const [row] = await db.select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, leagueId));
  if (!row) throw new SettingsError(`league ${leagueId} is not in the database`);
  return row.settings ?? {};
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
 * Set move types' levels from the site. Every type named must be on the ladder and every level one the site may set,
 * or nothing is written. A type set here also leaves the after-first-save block: Kyle's newest choice wins over a
 * level still waiting on the first confirmed save.
 */
export async function updateLadder(db: Db, leagueId: string, levels: Partial<Record<string, string>>, actor: string, now: Date = new Date()): Promise<LeagueSettings> {
  const entries = Object.entries(levels);
  for (const [type, level] of entries) {
    if (!(LADDER_TYPES as readonly string[]).includes(type)) throw new SettingsError(`${type.replace(/_/g, " ")} is not on the ladder: trades and cap moves are always yours`);
    if (level === "auto") throw new SettingsError("automatic is set in a chat, not on the site");
    if (!(SITE_LEVELS as readonly string[]).includes(level ?? "")) throw new SettingsError(`"${level}" is not a level the site can set`);
  }
  const current = await settingsOf(db, leagueId);
  if (!entries.length) return current;
  const next: LeagueSettings = { ...current, automation: { ...current.automation } };
  const after = { ...current.automationAfterFirstSave };
  for (const [type, level] of entries) {
    next.automation![type as ActionType] = level as AutomationLevel;
    delete after[type as ActionType];
  }
  if (Object.keys(after).length) next.automationAfterFirstSave = after;
  else delete next.automationAfterFirstSave;
  stamp(next, "automation", entries.map(([t]) => t), actor, now);
  await db.update(leagues).set({ settings: next }).where(eq(leagues.id, leagueId));
  return next;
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
  const current = await settingsOf(db, leagueId);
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
  if (!keys.length) return current;
  stamp(next, "preferences", keys, actor, now);
  await db.update(leagues).set({ settings: next }).where(eq(leagues.id, leagueId));
  return next;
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
  const current = await settingsOf(db, leagueId);
  const list = current.tradeReactions ?? [];
  if (list.some((x) => x.key === clean.key && x.reason === clean.reason && x.player === clean.player && x.date === clean.date)) return { created: false };
  const next: LeagueSettings = { ...current, tradeReactions: [...list, clean].slice(-TRADE_REACTIONS_KEPT) };
  await db.update(leagues).set({ settings: next }).where(eq(leagues.id, leagueId));
  return { created: true };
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
