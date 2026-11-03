/**
 * Owner preferences from leagues/leagues.json, written into `leagues.settings` without touching the
 * automation ladder or anything else the settings already hold.
 */
import { ACTION_TYPES, AUTOMATION_LEVELS } from "@fa/core";
import type { Db } from "./client";
import type { InjuryOverride, LeagueSettings, TradeNote } from "./schema";
import { editLeagueSettings } from "./site-settings";

/** The positions an override's name is tried at when the entry gives none (DEF is never injured). */
const OVERRIDE_POSITIONS = ["QB", "RB", "WR", "TE", "K"] as const;

/** An injury timeline as written in leagues.json: the player by name (with position / team when the name is shared) or by canonical id. */
export interface InjuryOverrideEntry {
  player: string;
  position?: string;
  team?: string;
  outThrough: number;
  pReturn: number;
  note?: string;
  date?: string;
}

export interface LeaguePreferences {
  source?: string;
  protectedPlayers?: Array<{ name: string; position: string; team?: string; note?: string }>;
  hiddenPickupPositions?: string[];
  declinedTrades?: TradeNote[];
  pendingTrades?: TradeNote[];
  valuableMargin?: number;
  stashMargin?: number;
  /** Breakout alerts: how many the plan shows (default 6) and whether other managers' players are included (default false). */
  breakouts?: { limit?: number; includeOtherTeams?: boolean };
  /** Hand-kept injury timelines that beat the fitted injury curves for the players listed. */
  injuryOverrides?: InjuryOverrideEntry[];
}

export interface ResolvedPreferences {
  protectedPlayerIds: string[];
  protectedPlayers: Array<{ id: string; name: string; note?: string }>;
  hiddenPickupPositions: string[];
  declinedTrades: TradeNote[];
  pendingTrades: TradeNote[];
  valuableMargin?: number;
  stashMargin?: number;
  breakouts?: { limit?: number; includeOtherTeams?: boolean };
  /** Injury overrides by canonical id (one per player, the first entry wins). */
  injuryOverrides: InjuryOverride[];
  /** Protected names that did not resolve to exactly one player: nothing is guessed, the caller decides. */
  unresolved: Array<{ name: string; position: string; team?: string }>;
  /** Injury-override players that did not resolve (not a canonical id, and no exact-name match at the position or at any one position). */
  unresolvedOverrides: Array<{ player: string; position?: string; team?: string }>;
}

/**
 * Resolve the names to canonical ids with the given lookup (the player index's exact-name match). An injury
 * override's `player` is tried as a canonical id first (`byId`, the index's `get`), then as a name at its
 * position, or at every position when none is given (taken only when exactly one position matches).
 * A malformed override (outThrough not a positive integer, pReturn outside 0-1) is a configuration error and throws.
 */
export function resolvePreferences(
  prefs: LeaguePreferences,
  lookup: (p: { name: string; position: string; team?: string }) => { id: string; name: string } | undefined,
  byId?: (id: string) => { id: string; name: string } | undefined,
): ResolvedPreferences {
  const out: ResolvedPreferences = {
    protectedPlayerIds: [], protectedPlayers: [], hiddenPickupPositions: [...(prefs.hiddenPickupPositions ?? [])],
    declinedTrades: [...(prefs.declinedTrades ?? [])], pendingTrades: [...(prefs.pendingTrades ?? [])], unresolved: [],
    valuableMargin: prefs.valuableMargin, stashMargin: prefs.stashMargin, breakouts: prefs.breakouts,
    injuryOverrides: [], unresolvedOverrides: [],
  };
  for (const p of prefs.protectedPlayers ?? []) {
    const rec = lookup(p);
    if (!rec) {
      out.unresolved.push({ name: p.name, position: p.position, team: p.team });
      continue;
    }
    if (out.protectedPlayerIds.includes(rec.id)) continue;
    out.protectedPlayerIds.push(rec.id);
    out.protectedPlayers.push({ id: rec.id, name: rec.name, note: p.note });
  }
  for (const o of prefs.injuryOverrides ?? []) {
    if (!Number.isInteger(o.outThrough) || o.outThrough < 1) throw new Error(`injury override for ${JSON.stringify(o.player)}: outThrough must be a positive week number, got ${JSON.stringify(o.outThrough)}`);
    if (typeof o.pReturn !== "number" || !(o.pReturn >= 0 && o.pReturn <= 1)) throw new Error(`injury override for ${JSON.stringify(o.player)}: pReturn must be between 0 and 1, got ${JSON.stringify(o.pReturn)}`);
    const rec = resolveOverridePlayer(o, lookup, byId);
    if (!rec) {
      out.unresolvedOverrides.push({ player: o.player, position: o.position, team: o.team });
      continue;
    }
    if (out.injuryOverrides.some((x) => x.playerId === rec.id)) continue;
    out.injuryOverrides.push({ playerId: rec.id, name: rec.name, outThrough: o.outThrough, pReturn: o.pReturn, ...(o.note !== undefined ? { note: o.note } : {}), ...(o.date !== undefined ? { date: o.date } : {}) });
  }
  return out;
}

function resolveOverridePlayer(
  o: InjuryOverrideEntry,
  lookup: (p: { name: string; position: string; team?: string }) => { id: string; name: string } | undefined,
  byId?: (id: string) => { id: string; name: string } | undefined,
): { id: string; name: string } | undefined {
  const asId = byId?.(o.player);
  if (asId) return asId;
  if (o.position) return lookup({ name: o.player, position: o.position, team: o.team });
  const hits: Array<{ id: string; name: string }> = [];
  for (const position of OVERRIDE_POSITIONS) {
    const rec = lookup({ name: o.player, position, team: o.team });
    if (rec && !hits.some((h) => h.id === rec.id)) hits.push(rec);
  }
  return hits.length === 1 ? hits[0] : undefined;
}

/**
 * Merge resolved preferences into the league's settings, keeping every other field as it is. A preference Kyle set on
 * the site (`settings.siteEdits.preferences`) keeps the site's value unless `opts.overwrite` (Set up database with
 * registry_from_file), which writes the file's and forgets the site edits.
 */
export async function applyPreferences(db: Db, leagueId: string, resolved: ResolvedPreferences, opts: { overwrite?: boolean } = {}): Promise<LeagueSettings> {
  // In one transaction holding the league's row: a site edit at the same moment is kept, not overwritten (audit BUG-050).
  return editLeagueSettings(
    db,
    leagueId,
    (settings) => {
      const next = preferencesFromFile(settings, resolved, opts);
      return { next, result: next };
    },
    missingLeague,
  );
}

const missingLeague = (leagueId: string) => new Error(`League ${leagueId} is not in the database`);

function preferencesFromFile(settings: LeagueSettings, resolved: ResolvedPreferences, opts: { overwrite?: boolean }): LeagueSettings {
  const fromFile: LeagueSettings = {
    protectedPlayerIds: resolved.protectedPlayerIds,
    protectedPlayers: resolved.protectedPlayers,
    hiddenPickupPositions: resolved.hiddenPickupPositions,
    declinedTrades: resolved.declinedTrades,
    pendingTrades: resolved.pendingTrades,
    valuableMargin: resolved.valuableMargin,
    stashMargin: resolved.stashMargin,
  };
  const keep = new Set<string>(opts.overwrite ? [] : (settings.siteEdits?.preferences ?? []));
  if (keep.has("protectedPlayers")) keep.add("protectedPlayerIds");
  const next: LeagueSettings = { ...settings, breakouts: resolved.breakouts, injuryOverrides: resolved.injuryOverrides };
  for (const [k, v] of Object.entries(fromFile)) if (!keep.has(k)) (next as Record<string, unknown>)[k] = v;
  if (opts.overwrite && next.siteEdits?.preferences) next.siteEdits = { ...next.siteEdits, preferences: [] };
  return next;
}

/**
 * The ramp-up ladder from `leagues/leagues.json` → `automation` (action type → level), written by `pnpm db:seed`
 * when the file carries the block; action types the file leaves out keep their stored level. This is the one
 * deliberate way the ladder moves (Kyle edits the file, commits, re-seeds); the preferences never touch it.
 * `opts.afterFirstSave` (the file's `automationAfterFirstSave`) replaces the stored after-first-save block whole, and
 * `null` removes it; left out, the stored block stays. A move type Kyle set on the site (`settings.siteEdits.automation`)
 * keeps the site's level and stays out of the after-first-save block, unless `opts.overwrite` (Set up database with
 * registry_from_file), which writes the file's levels and forgets the site edits.
 */
export async function applyAutomation(
  db: Db,
  leagueId: string,
  automation: NonNullable<LeagueSettings["automation"]>,
  opts: { afterFirstSave?: LeagueSettings["automationAfterFirstSave"] | null; overwrite?: boolean } = {},
): Promise<LeagueSettings> {
  checkLevels("automation", automation);
  if (opts.afterFirstSave) checkLevels("automationAfterFirstSave", opts.afterFirstSave);
  // In one transaction holding the league's row: a site edit at the same moment is kept, not overwritten (audit BUG-050).
  return editLeagueSettings(
    db,
    leagueId,
    (settings) => {
      const keep = new Set<string>(opts.overwrite ? [] : (settings.siteEdits?.automation ?? []));
      const fileLevels = Object.fromEntries(Object.entries(automation).filter(([t]) => !keep.has(t)));
      const next: LeagueSettings = { ...settings, automation: { ...settings.automation, ...fileLevels } };
      if (opts.afterFirstSave) {
        const after = Object.fromEntries(Object.entries(opts.afterFirstSave).filter(([t]) => !keep.has(t)));
        if (Object.keys(after).length) next.automationAfterFirstSave = after;
        else delete next.automationAfterFirstSave;
      } else if (opts.afterFirstSave === null) delete next.automationAfterFirstSave;
      if (opts.overwrite && next.siteEdits?.automation) next.siteEdits = { ...next.siteEdits, automation: [] };
      return { next, result: next };
    },
    missingLeague,
  );
}

function checkLevels(block: string, levels: Record<string, unknown>): void {
  for (const [type, level] of Object.entries(levels)) {
    if (!(ACTION_TYPES as readonly string[]).includes(type)) throw new Error(`${block}: unknown action type "${type}" (nothing written)`);
    if (!(AUTOMATION_LEVELS as readonly string[]).includes(level as string)) throw new Error(`${block}: unknown level "${level}" for ${type} (nothing written)`);
  }
}
