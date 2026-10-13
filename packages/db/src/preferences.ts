/**
 * Owner preferences from leagues/leagues.json, written into `leagues.settings` without touching the
 * automation ladder or anything else the settings already hold.
 */
import { eq } from "drizzle-orm";
import type { Db } from "./client";
import { type LeagueSettings, type TradeNote, leagues } from "./schema";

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
  /** Protected names that did not resolve to exactly one player: nothing is guessed, the caller decides. */
  unresolved: Array<{ name: string; position: string; team?: string }>;
}

/** Resolve the names to canonical ids with the given lookup (the player index's exact-name match). */
export function resolvePreferences(
  prefs: LeaguePreferences,
  lookup: (p: { name: string; position: string; team?: string }) => { id: string; name: string } | undefined,
): ResolvedPreferences {
  const out: ResolvedPreferences = {
    protectedPlayerIds: [], protectedPlayers: [], hiddenPickupPositions: [...(prefs.hiddenPickupPositions ?? [])],
    declinedTrades: [...(prefs.declinedTrades ?? [])], pendingTrades: [...(prefs.pendingTrades ?? [])], unresolved: [],
    valuableMargin: prefs.valuableMargin, stashMargin: prefs.stashMargin, breakouts: prefs.breakouts,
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
  return out;
}

/** Merge resolved preferences into the league's settings, keeping every other field as it is. */
export async function applyPreferences(db: Db, leagueId: string, resolved: ResolvedPreferences): Promise<LeagueSettings> {
  const [row] = await db.select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, leagueId));
  if (!row) throw new Error(`League ${leagueId} is not in the database`);
  const next: LeagueSettings = {
    ...row.settings,
    protectedPlayerIds: resolved.protectedPlayerIds,
    protectedPlayers: resolved.protectedPlayers,
    hiddenPickupPositions: resolved.hiddenPickupPositions,
    declinedTrades: resolved.declinedTrades,
    pendingTrades: resolved.pendingTrades,
    valuableMargin: resolved.valuableMargin,
    stashMargin: resolved.stashMargin,
    breakouts: resolved.breakouts,
  };
  await db.update(leagues).set({ settings: next }).where(eq(leagues.id, leagueId));
  return next;
}
