/**
 * The Settings page's automation and pause forms → what changed. Pure, so tested without a page; `@fa/db`
 * `updateLadder` checks every level again (up to Approve from the site, Kyle Oct 27 2026; `auto` only from a chat).
 */
import { LADDER_TYPES } from "@fa/db";
import type { FormSource } from "./settings-form";

/**
 * The move types a league's ladder shows: the Hawks have only lineups (every other move is a cap move Kyle makes); an
 * MLB league none yet (nothing acts in it until its jobs are built, docs/LEAGUE-INTAKE.md); the NFL league all.
 */
export function ladderTypes(sport: string): readonly string[] {
  return sport === "nba" ? ["set_lineup"] : sport === "nfl" ? LADDER_TYPES : sport === "mlb" ? MLB_LADDER_TYPES : [];
}

/** The baseball team's moves the site can turn off or back to Approve (Dec 11 2026: the offseason autopilot's). */
export const MLB_LADDER_TYPES = ["fa_bid", "tender", "restructure"] as const;

/** The move types a league can pause one by one: the ladder's, plus the NFL trade moves (a reply, a proposal). */
export function pauseTypes(sport: string): readonly string[] {
  return sport === "nba" ? ["set_lineup"] : sport === "nfl" ? [...LADDER_TYPES, "trade_respond", "trade_propose"] : sport === "mlb" ? [...MLB_LADDER_TYPES, "trade_propose"] : [];
}

/** The levels a type's select offers: the site's, plus its level in force when the site could not set it (auto). */
export function levelOptions(inForce: string | undefined): string[] {
  const base = ["off", "observe", "recommend"];
  return inForce && !base.includes(inForce) ? [...base, inForce] : base;
}

/** `level-<type>` selects → the types whose level differs from the level in force (unset reads "off"). */
export function parseLadderForm(form: FormSource, inForce: Partial<Record<string, string>>, types: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const t of types) {
    const v = form.get(`level-${t}`);
    if (v === null) continue;
    const level = String(v);
    if (level !== (inForce[t] ?? "off")) out[t] = level;
  }
  return out;
}
