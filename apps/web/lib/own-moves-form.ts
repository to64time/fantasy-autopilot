/** The lineup editor's and the pickup picker's shaping (BUILD-QUEUE item 8), pure so it is tested without a page. */
import { BENCH, INJURED_RESERVE, type RosterPlayer, type Ruleset, type SlotAssignment, isEligible } from "@fa/rules";
import type { Forecast } from "./nfl";

export interface OwnMovesPlan {
  periodKey: string;
  lineup: SlotAssignment[];
  /** The slots Yahoo had at the roster read the plan ran on (the lineup saved there). */
  previousLineup: SlotAssignment[];
  forecasts: Record<string, Forecast>;
  ruleset?: unknown;
  freeAgents?: Array<{ id: string; name: string; position: string; team?: string; week: number; ros: number }>;
  valuable?: Array<{ id: string; name: string; reason: string }>;
  held?: { actionId: string; at: string; swaps: Array<{ reason: string }>; heldExpected: number; bestExpected: number };
}

/**
 * My roster as `@fa/rules` players: every player of the read, with his position, status and lock. A player is locked
 * when the plan said so or his kickoff (in the plan's forecast) has passed since: the plan can be hours old, and a
 * player whose game started after it ran was still offered a slot (audit BUG-152).
 */
export function rosterFromPlan(plan: Pick<OwnMovesPlan, "previousLineup" | "forecasts">, now: Date = new Date()): RosterPlayer[] {
  return plan.previousLineup.map((a) => {
    const f = plan.forecasts[a.playerId];
    const kickoff = f?.kickoff ? new Date(f.kickoff).getTime() : Number.NaN;
    return { id: a.playerId, positions: f ? [f.position] : [], status: f?.status || undefined, locked: (f?.locked ?? false) || kickoff <= now.getTime() };
  });
}

/** The slots a player may take: every starter slot he is eligible at, the bench, IR when he qualifies. */
export function slotOptions(rs: Ruleset, p: RosterPlayer): string[] {
  const out = rs.roster.starters.filter((s) => isEligible(rs, p, s.slot)).map((s) => s.slot);
  out.push(BENCH);
  if (isEligible(rs, p, INJURED_RESERVE)) out.push(INJURED_RESERVE);
  return out;
}

/** The editor's form (`slot:<player id>` = slot) as a lineup over the roster; a player missing from it keeps his slot. */
export function parseLineupForm(form: { get(name: string): FormDataEntryValue | null }, roster: readonly RosterPlayer[], previous: readonly SlotAssignment[]): SlotAssignment[] {
  return roster.map((p) => {
    const v = form.get(`slot:${p.id}`);
    const slot = typeof v === "string" && v ? v : previous.find((a) => a.playerId === p.id)?.slot ?? BENCH;
    return { slot, playerId: p.id };
  });
}

/** The address parameter a refused lineup's choices come back in (audit U-06). */
export const LINEUP_CHOICES_PARAM = "mine";

/**
 * The editor's choices as one address parameter, `<player id>~<slot>` joined by commas, for the page a refused save
 * goes back to (audit U-06, Dec 17 2026: the editor came back with every choice reset to the plan's best). Only the
 * roster's own players, at most 40, each slot a short word; the next save validates them again like any other.
 */
export function lineupChoicesParam(form: { get(name: string): FormDataEntryValue | null }, roster: readonly RosterPlayer[]): string {
  const parts: string[] = [];
  for (const p of roster.slice(0, 40)) {
    const v = form.get(`slot:${p.id}`);
    if (typeof v === "string" && /^[A-Za-z0-9/]{1,12}$/.test(v) && !/[~,]/.test(p.id)) parts.push(`${p.id}~${v}`);
  }
  return parts.join(",");
}

/** The choices back from the address: player id to slot. Anything malformed is left out. */
export function parseLineupChoices(x: string | string[] | undefined): Map<string, string> {
  const out = new Map<string, string>();
  const s = Array.isArray(x) ? x[0] : x;
  if (!s || s.length > 2000) return out;
  for (const part of s.split(",")) {
    const i = part.lastIndexOf("~");
    if (i <= 0) continue;
    const slot = part.slice(i + 1);
    if (/^[A-Za-z0-9/]{1,12}$/.test(slot)) out.set(part.slice(0, i), slot);
  }
  return out;
}

/** Free agents for the picker, best first: offense by rest of season, K / DEF by this week. */
export function freeAgentList(plan: Pick<OwnMovesPlan, "freeAgents">, position?: string): NonNullable<OwnMovesPlan["freeAgents"]> {
  return (plan.freeAgents ?? []).filter((f) => !position || f.position === position).sort((a, b) => b.ros - a.ros || b.week - a.week);
}
