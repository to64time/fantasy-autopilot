/** Pure shaping for the Hawks team page: the roster from the latest plan, each player's record from the graded days. */
import type { HawksPlanPayload } from "@/lib/hawks";

export interface HawksGradePayload {
  date: string;
  model: string;
  recommended: number;
  atPlanTime: number;
  oracle: number;
  players: Array<{ id: string; name: string; recommendedSlot?: string; planTimeSlot: string; expected: number; actual: number; played: boolean }>;
}

export interface HawksPlayerRecord {
  id: string;
  /** Graded days on which he had a projection above 0 (a game and a chance to play). */
  gamesProjected: number;
  gamesPlayed: number;
  /** Days he was in the recommended six. */
  recommended: number;
  meanExpected: number;
  meanActual: number;
  /** Actual points, oldest first, over the last 10 graded game days with a projection. */
  recent: number[];
}

export interface HawksRosterRow {
  id: string;
  name: string;
  positions: string[];
  currentSlot: string;
  recommendedSlot?: string;
  expected: number;
  note: string;
  record?: HawksPlayerRecord;
}

/** One record per player over the graded days (newest first in, any order out). */
export function playerRecords(grades: readonly HawksGradePayload[]): Map<string, HawksPlayerRecord> {
  const byId = new Map<string, HawksPlayerRecord & { sumE: number; sumA: number; days: Array<{ date: string; actual: number }> }>();
  for (const g of grades) {
    for (const p of g.players) {
      if (p.expected <= 0) continue;
      let r = byId.get(p.id);
      if (!r) {
        r = { id: p.id, gamesProjected: 0, gamesPlayed: 0, recommended: 0, meanExpected: 0, meanActual: 0, recent: [], sumE: 0, sumA: 0, days: [] };
        byId.set(p.id, r);
      }
      r.gamesProjected += 1;
      if (p.played) r.gamesPlayed += 1;
      if (p.recommendedSlot) r.recommended += 1;
      r.sumE += p.expected;
      r.sumA += p.actual;
      r.days.push({ date: g.date, actual: p.actual });
    }
  }
  const out = new Map<string, HawksPlayerRecord>();
  for (const [id, r] of byId) {
    r.days.sort((a, b) => a.date.localeCompare(b.date));
    out.set(id, { id, gamesProjected: r.gamesProjected, gamesPlayed: r.gamesPlayed, recommended: r.recommended, meanExpected: r.sumE / r.gamesProjected, meanActual: r.sumA / r.gamesProjected, recent: r.days.slice(-10).map((d) => d.actual) });
  }
  return out;
}

const SLOT_ORDER = ["G", "F", "C", "FLX", "BN", "IR"];

/** The roster as the page lists it: recommended starters by slot, then the bench by projection, IR last. */
export function rosterRows(plan: HawksPlanPayload, records: Map<string, HawksPlayerRecord>): HawksRosterRow[] {
  const starters = plan.starters as Array<HawksPlanPayload["starters"][number] & { id?: string; positions?: string[]; currentSlot?: string }>;
  const bench = plan.bench as Array<HawksPlanPayload["bench"][number] & { id?: string; positions?: string[] }>;
  const rows: HawksRosterRow[] = [
    ...starters.map((s) => ({ id: s.id ?? s.name, name: s.name, positions: s.positions ?? [], currentSlot: s.currentSlot ?? s.slot, recommendedSlot: s.slot, expected: s.expected, note: s.note, record: records.get(s.id ?? "") })),
    ...bench.map((b) => ({ id: b.id ?? b.name, name: b.name, positions: b.positions ?? [], currentSlot: b.slot, recommendedSlot: undefined, expected: b.expected, note: b.note, record: records.get(b.id ?? "") })),
  ];
  const key = (r: HawksRosterRow) => (r.recommendedSlot ? SLOT_ORDER.indexOf(r.recommendedSlot) : r.currentSlot === "IR" ? 99 : 50);
  return rows.sort((a, b) => key(a) - key(b) || b.expected - a.expected || a.name.localeCompare(b.name));
}
