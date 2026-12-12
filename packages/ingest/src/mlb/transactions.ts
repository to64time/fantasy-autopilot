/**
 * MLB's roster moves from the Stats API (`/api/v1/transactions`, one request for a day or a few): who went on or came
 * off the injured list, who was optioned down or called up, designated or released. Gwinnett's IL and call-up
 * proposals read it (docs/BASEBALL-LINEUPS.md). Same terms and road as the schedule (schedule.ts).
 *
 * Parsed against a real day (fixtures/baseball/mlb/transactions-2026-07-18.json, read Dec 11 2026).
 */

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
