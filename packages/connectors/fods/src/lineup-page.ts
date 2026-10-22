/**
 * Read part: the Lineup page (`/nba/lineup`, or `/nba/lineup?team=<uuid>&date=YYYY-MM-DD`).
 *
 * FODS renders the page's roster as a JSON literal inside the save script (`const roster = [...]`), next to
 * the team uuid, the date and the slot caps (`SLOT_CAPS`). The parser reads those literals; it never
 * evaluates the script. Verified against Kyle's real page of Oct 20 2026
 * (fixtures/hawks/fods/lineup-2026-10-20.html, packages/connectors/fods/test/real-page.test.ts).
 */
import type { SlotAssignment } from "@fa/rules";

/** FODS slot codes as the save body uses them. */
export const FODS_SLOTS = ["G", "F", "C", "FLX", "BENCH", "IR", "MINORS"] as const;
export type FodsSlot = (typeof FODS_SLOTS)[number];
export const STARTER_SLOTS: readonly FodsSlot[] = ["G", "F", "C", "FLX"];

export interface FodsRosterPlayer {
  /** FODS player uuid (not an NBA id). */
  id: string;
  name: string;
  /** Position string as FODS shows it: "G", "F", "C", "G,F", "F,C"... (Fantrax eligibility, CBA Pg. 4). */
  position: string;
  slot: FodsSlot;
  locked: boolean;
  onIl: boolean;
}

export interface LineupPage {
  teamId: string;
  /** YYYY-MM-DD, the day the page shows. */
  date: string;
  roster: FodsRosterPlayer[];
  /** The page's own caps; -1 = unlimited. */
  slotCaps: Record<string, number>;
  /** Team name and date label from the header, when present ("Atlanta Hawks", "Tue, Oct 20 2026"). */
  teamName?: string;
}

export class LineupPageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LineupPageError";
  }
}

function literal(html: string, name: string): string | undefined {
  const m = html.match(new RegExp(`const\\s+${name}\\s*=\\s*"([^"]*)"`));
  return m?.[1];
}

/** The `const roster = [...]` literal, found by bracket matching so a name with "];" in it cannot cut it short. */
function rosterLiteral(html: string): string {
  const start = html.search(/const\s+roster\s*=\s*\[/);
  if (start < 0) throw new LineupPageError("no roster literal on the page (not a Lineup page, or FODS changed its script)");
  const open = html.indexOf("[", start);
  let depth = 0;
  let inString = false;
  for (let i = open; i < html.length; i++) {
    const ch = html[i]!;
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) return html.slice(open, i + 1);
    }
  }
  throw new LineupPageError("roster literal is not closed");
}

function slotCaps(html: string): Record<string, number> {
  const m = html.match(/const\s+SLOT_CAPS\s*=\s*\{([^}]*)\}/);
  const out: Record<string, number> = {};
  if (!m) return out;
  for (const pair of m[1]!.matchAll(/([A-Z]+)\s*:\s*(-?\d+)/g)) out[pair[1]!] = Number(pair[2]);
  return out;
}

export function parseLineupPage(html: string): LineupPage {
  const teamId = literal(html, "teamID");
  const date = literal(html, "dateStr");
  if (!teamId || !date) throw new LineupPageError("teamID or dateStr missing from the Lineup page script");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new LineupPageError(`dateStr "${date}" is not YYYY-MM-DD`);
  let raw: unknown;
  try {
    raw = JSON.parse(rosterLiteral(html));
  } catch (e) {
    throw new LineupPageError(`roster literal is not JSON: ${(e as Error).message}`);
  }
  if (!Array.isArray(raw)) throw new LineupPageError("roster literal is not an array");
  const roster: FodsRosterPlayer[] = raw.map((r: unknown, i) => {
    const o = r as Record<string, unknown>;
    const id = typeof o.id === "string" ? o.id : "";
    const name = typeof o.name === "string" ? o.name : "";
    const position = typeof o.position === "string" ? o.position : "";
    const slot = typeof o.slot === "string" && o.slot ? o.slot : "BENCH";
    if (!id || !name) throw new LineupPageError(`roster row ${i} has no id or name`);
    if (!(FODS_SLOTS as readonly string[]).includes(slot)) throw new LineupPageError(`roster row ${name} has unknown slot "${slot}"`);
    return { id, name, position, slot: slot as FodsSlot, locked: o.locked === true, onIl: o.on_il === true };
  });
  // The header: <h1>Set <em>Lineup</em></h1> <p ...> Atlanta Hawks &middot; Tue, Oct 20 2026 </p>
  const teamName = html.match(/Set\s*<em>Lineup<\/em>\s*<\/h1>\s*<p[^>]*>\s*([^<&]+?)\s*(?:&middot;|·)/)?.[1]?.trim();
  return { teamId, date, roster, slotCaps: slotCaps(html), teamName };
}

/** "G,F" -> ["G", "F"]; also splits "PG/SG", "F-C" the way the page's tokenize() does. */
export function positionTokens(position: string): string[] {
  return position
    .toUpperCase()
    .split(/[,/\-\s]+/)
    .filter(Boolean);
}

/** The page's eligibleForActive(): can a player with this position string fill the slot? */
export function eligibleForSlot(position: string, slot: FodsSlot): boolean {
  if (slot === "FLX" || slot === "BENCH" || slot === "IR" || slot === "MINORS") return true;
  const ts = positionTokens(position);
  if (slot === "G") return ts.some((t) => t === "PG" || t === "SG" || t === "G");
  if (slot === "F") return ts.some((t) => t === "SF" || t === "PF" || t === "F");
  if (slot === "C") return ts.includes("C");
  return false;
}

/** FODS slot -> ruleset slot (the rules package reserves "BN" and "IR"). MINORS has no ruleset slot. */
export function toRulesSlot(slot: FodsSlot): string | undefined {
  if (slot === "BENCH") return "BN";
  if (slot === "MINORS") return undefined;
  return slot;
}

/** Ruleset slot -> FODS slot. */
export function toFodsSlot(slot: string): FodsSlot {
  if (slot === "BN") return "BENCH";
  if ((FODS_SLOTS as readonly string[]).includes(slot)) return slot as FodsSlot;
  throw new LineupPageError(`"${slot}" is not a FODS slot`);
}

/** The page's lineup as ruleset slot assignments, G-League players left out (they are not in the daily lineup). */
export function lineupFromPage(page: LineupPage): SlotAssignment[] {
  const out: SlotAssignment[] = [];
  for (const p of page.roster) {
    const slot = toRulesSlot(p.slot);
    if (slot) out.push({ slot, playerId: p.id });
  }
  return out;
}

/** The save body exactly as the page's own script builds it: every rostered player, minors included. */
export function buildLineupBody(page: LineupPage, wanted: readonly SlotAssignment[]): { team_id: string; date: string; slots: Record<string, FodsSlot> } {
  const slots: Record<string, FodsSlot> = {};
  for (const p of page.roster) slots[p.id] = p.slot;
  for (const a of wanted) {
    if (!(a.playerId in slots)) throw new LineupPageError(`player ${a.playerId} is not on the page's roster`);
    slots[a.playerId] = toFodsSlot(a.slot);
  }
  return { team_id: page.teamId, date: page.date, slots };
}
