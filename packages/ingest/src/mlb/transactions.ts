/**
 * MLB's roster moves from the Stats API (`/api/v1/transactions`, one request for a day or a few): who went on or came
 * off the injured list, who was optioned down or called up, designated or released. Gwinnett's IL and call-up
 * proposals read it (docs/BASEBALL-LINEUPS.md). Same terms and road as the schedule (schedule.ts).
 *
 * Parsed against a real day (fixtures/baseball/mlb/transactions-2026-07-18.json, read Dec 11 2026). Where each player is
 * now (`parseMlbPeople`): the Stats API's people with their roster entries (fixtures/baseball/mlb/people-2026-12-16.json).
 */
import { MLB_TEAMS } from "./schedule";

/** Every move MLB made from `start` to `end` (YYYY-MM-DD, both included). */
export function mlbTransactionsUrl(start: string, end: string = start): string {
  return `https://statsapi.mlb.com/api/v1/transactions?sportId=1&startDate=${start}&endDate=${end}`;
}

export type MlbRosterEventKind = "il-placed" | "il-transferred" | "il-activated" | "optioned" | "called-up" | "dfa" | "released";

export interface MlbRosterEvent {
  id: number;
  mlbam: number;
  name: string;
  /** YYYY-MM-DD (the effective date when given). */
  date: string;
  kind: MlbRosterEventKind;
  /** The injured list's length (10, 15, 60; 7 for a concussion), for il-placed and il-transferred. */
  days?: number;
  /** The MLB club that made the move. */
  teamId?: number;
  description: string;
}

const o = (x: unknown) => (x && typeof x === "object" ? (x as Record<string, unknown>) : undefined);

function kindOf(code: string, text: string): { kind: MlbRosterEventKind; days?: number } | undefined {
  const il = /(\d+)-day injured list/gi;
  const lists = [...text.matchAll(il)].map((m) => Number(m[1]));
  if (code === "SC") {
    if (/\btransferred\b/i.test(text) && lists.length >= 2) return { kind: "il-transferred", days: lists[lists.length - 1]! };
    if (/\bplaced\b/i.test(text) && lists.length) return { kind: "il-placed", days: lists[0]! };
    if (/\b(activated|reinstated)\b/i.test(text) && lists.length) return { kind: "il-activated" };
    return undefined;
  }
  if (code === "OPT") return { kind: "optioned" };
  if (code === "CU" || code === "SE") return { kind: "called-up" };
  if (code === "DES") return { kind: "dfa" };
  if (code === "REL") return { kind: "released" };
  return undefined;
}

/** The Stats API's transactions answer → the moves that change who plays (one per player and kind, oldest first). */
export function parseMlbRosterEvents(json: unknown): MlbRosterEvent[] {
  const root = o(json);
  if (!root || !Array.isArray(root.transactions)) throw new Error("not an MLB transactions answer (no transactions)");
  const out: MlbRosterEvent[] = [];
  const seen = new Set<string>();
  for (const raw of root.transactions as unknown[]) {
    const t = o(raw);
    const person = o(t?.person);
    const mlbam = typeof person?.id === "number" ? person.id : undefined;
    const description = typeof t?.description === "string" ? t.description : "";
    const k = kindOf(String(t?.typeCode ?? ""), description);
    if (!t || !mlbam || !k) continue;
    const date = String(t.effectiveDate ?? t.date ?? "").slice(0, 10);
    const key = `${mlbam}|${k.kind}|${date}`;
    if (seen.has(key)) continue;
    seen.add(key);
    // The club that made the move: the major-league side (a send-down's toTeam is the farm club).
    const club = k.kind === "optioned" ? o(t.fromTeam) : o(t.toTeam) ?? o(t.fromTeam);
    out.push({
      id: typeof t.id === "number" ? t.id : 0,
      mlbam,
      name: String(person?.fullName ?? mlbam),
      date,
      kind: k.kind,
      ...(k.days ? { days: k.days } : {}),
      ...(typeof club?.id === "number" ? { teamId: club.id } : {}),
      description,
    });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
}

/** Each player's latest IL state from the events: on it (with the list's length) or off it. */
export function ilStates(events: readonly MlbRosterEvent[]): Map<number, { on: boolean; days?: number; date: string; description: string }> {
  const out = new Map<number, { on: boolean; days?: number; date: string; description: string }>();
  for (const e of events) {
    if (e.kind === "il-placed" || e.kind === "il-transferred") out.set(e.mlbam, { on: true, ...(e.days ? { days: e.days } : {}), date: e.date, description: e.description });
    else if (e.kind === "il-activated") out.set(e.mlbam, { on: false, date: e.date, description: e.description });
  }
  return out;
}

/**
 * Each player's IL state as it stands (audit R-12): where MLB's roster has him now, with the moves read only for what
 * the roster read cannot say. On an MLB club's IL (D7/D10/D15/D60) = on, its length from the code; on its active roster
 * = off; in the minors or with no club = no state (an IL move is about MLB's lists only). A move dated `today` wins over
 * the roster read, which may lag it; an older move gives way to it. Without a roster read, the moves alone (`ilStates`).
 */
export function ilStandings(
  levels: ReadonlyMap<number, Pick<MlbWhere, "level" | "code">> | undefined,
  events: readonly MlbRosterEvent[],
  today: string,
): Map<number, { on: boolean; days?: number; date: string; description: string }> {
  const moved = ilStates(events);
  if (!levels?.size) return moved;
  const out = new Map<number, { on: boolean; days?: number; date: string; description: string }>();
  for (const [mlbam, where] of levels) {
    const move = moved.get(mlbam);
    if (move && move.date === today) {
      out.set(mlbam, move);
      continue;
    }
    if (where.level === "il") {
      const days = Number(where.code?.match(/^D(\d+)$/)?.[1]) || move?.days;
      out.set(mlbam, { on: true, ...(days ? { days } : {}), date: move?.on ? move.date : today, description: move?.on ? move.description : `MLB's roster has him on the ${days ? `${days}-day ` : ""}injured list (${where.code ?? "IL"})` });
    } else if (where.level === "mlb") out.set(mlbam, { on: false, date: move && !move.on ? move.date : today, description: move && !move.on ? move.description : "MLB's roster has him on his club's active roster" });
  }
  // A move for a player the roster read left out (not asked, or not answered): the move as it is.
  for (const [mlbam, move] of moved) if (!levels.has(mlbam)) out.set(mlbam, move);
  return out;
}

/* ------------------------------------------------------------ where a player is ------------------------------------------------------------ */

/** Where MLB has a player now: on an MLB club's active roster, on its IL, in the minors (a farm club, optioned, or
 * winter ball), or with no club at all (a free agent, released, retired). */
export type MlbLevel = "mlb" | "il" | "minors" | "none";

export interface MlbWhere {
  level: MlbLevel;
  /** The club of the entry that decided it (the MLB club when he has an active entry there). */
  teamId?: number;
  /** The Stats API's status code there (A, D10, D15, D60, MIN, RM, ...). */
  code?: string;
  /** On an MLB club's 40-man. */
  forty: boolean;
}

/** The Stats API's people with their roster entries (one request for up to ~150 players; trimmed to the fields read). */
export function mlbPeopleUrl(ids: readonly number[]): string {
  const list = [...new Set(ids)].filter((i) => Number.isInteger(i) && i > 0).sort((a, b) => a - b);
  return `https://statsapi.mlb.com/api/v1/people?personIds=${list.join(",")}&hydrate=rosterEntries&fields=people,id,fullName,active,rosterEntries,isActive,isActiveFortyMan,team,id,status,code`;
}

/**
 * Each player's level now, from his current (isActive) roster entries: an MLB club's entry decides it (A = the active
 * roster; D7/D10/D15/D60 = its IL; anything else, MIN or RM, = the minors); else any current entry (a farm club, a
 * winter-league club) = the minors; none, or `active` false = no club. In the offseason "A" at an MLB club means its
 * 40-man (there is no active roster): a real-life free agent has no current entry (Brandon Woodruff, Dec 16 2026).
 */
export function parseMlbPeople(json: unknown): Map<number, MlbWhere> {
  const mlb = new Set(MLB_TEAMS.map((t) => t.id));
  const out = new Map<number, MlbWhere>();
  const people = (o(json)?.people as unknown[] | undefined) ?? [];
  for (const raw of people) {
    const p = o(raw);
    const id = Number(p?.id);
    if (!p || !Number.isInteger(id)) continue;
    const entries = ((p.rosterEntries as unknown[] | undefined) ?? []).map(o).filter((e): e is Record<string, unknown> => !!e && e.isActive === true);
    const forty = entries.some((e) => e.isActiveFortyMan === true);
    if (p.active === false || !entries.length) {
      out.set(id, { level: "none", forty: false });
      continue;
    }
    const at = entries.find((e) => mlb.has(Number(o(e.team)?.id)));
    const e = at ?? entries[0]!;
    const code = String(o(e.status)?.code ?? "");
    const teamId = Number(o(e.team)?.id);
    const level: MlbLevel = at ? (code === "A" ? "mlb" : /^D\d+$/.test(code) ? "il" : "minors") : "minors";
    out.set(id, { level, ...(Number.isInteger(teamId) ? { teamId } : {}), ...(code ? { code } : {}), forty });
  }
  return out;
}
