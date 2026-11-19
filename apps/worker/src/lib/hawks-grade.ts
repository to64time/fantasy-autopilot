/**
 * Grading a Hawks day after the fact (the NBA counterpart of the weekly scorecard): from the `hawks-plan` snapshot
 * recorded at plan time and the box scores of that day, the actual points of
 *   - the recommended lineup (the six starters the plan proposed),
 *   - the lineup Fantrax showed at plan time (what Kyle would have had without the alert),
 *   - the hindsight-best legal lineup (the ceiling),
 * plus each player's projected vs actual points for the projection's own scorecard (MAE, bias). A player with no box
 * row scored 0 (he did not play, or his id is unresolved: that counts against us, as it did on the day).
 */
import type { NbaPlayerGame } from "@fa/ingest";
import { pointsOf } from "@fa/models";
import { type DailyPlayer, planDailyLineup } from "@fa/planner";
import type { Ruleset } from "@fa/rules";

export interface HawksPlanEntry {
  id: string;
  athleteId?: string;
  name: string;
  positions: string[];
  expected: number;
  note: string;
}

export interface HawksPlanForGrade {
  date: string;
  model: string;
  expected: number;
  currentExpected: number;
  starters: Array<HawksPlanEntry & { slot: string; currentSlot: string }>;
  bench: Array<HawksPlanEntry & { slot: string }>;
}

export interface HawksDayGrade {
  date: string;
  model: string;
  /**
   * Actual points of the day's last recommended six, of the lineup Fantrax showed at the day's first plan (before any
   * save), of the lineup actually saved on Fantrax (audit BUG-156: the last recommendation was graded as if it had been
   * set, crediting a 3 PM lineup never saved), and of the hindsight-best legal lineup.
   */
  recommended: number;
  atPlanTime: number;
  /** The lineup confirmed on Fantrax that day (the newest confirmed save), else the lineup as it stood. */
  saved?: number;
  savedFrom?: "confirmed" | "unchanged";
  oracle: number;
  /** Projected totals at plan time, for the record. */
  projectedRecommended: number;
  projectedAtPlanTime: number;
  /** Over the recommended starters: mean |projected − actual| and mean (projected − actual). */
  starterMae: number;
  starterBias: number;
  /** Players with a game whose actual was 0 and who were on the recommended six (did not play). */
  recommendedDnp: string[];
  players: Array<{ id: string; name: string; recommendedSlot?: string; planTimeSlot: string; expected: number; actual: number; played: boolean }>;
}

const STARTER_SLOTS = new Set(["G", "F", "C", "FLX"]);

export function gradeHawksDay(
  ruleset: Ruleset,
  plan: HawksPlanForGrade,
  boxOfDay: ReadonlyMap<string, NbaPlayerGame>,
  opts: { first?: HawksPlanForGrade; saved?: ReadonlyArray<{ slot: string; playerId: string }> } = {},
): HawksDayGrade {
  // The lineup before anything was saved that day: the first plan's read (the last plan's read may already show a save).
  const first = opts.first ?? plan;
  const firstSlot = new Map([...first.starters.map((s) => [s.id, s.currentSlot] as const), ...first.bench.map((b) => [b.id, b.slot] as const)]);
  const everyone: Array<HawksPlanEntry & { recommendedSlot?: string; planTimeSlot: string }> = [
    ...plan.starters.map((s) => ({ ...s, recommendedSlot: s.slot, planTimeSlot: firstSlot.get(s.id) ?? s.currentSlot })),
    ...plan.bench.map((b) => ({ ...b, recommendedSlot: undefined, planTimeSlot: firstSlot.get(b.id) ?? b.slot })),
  ];
  const actualOf = (e: HawksPlanEntry): { actual: number; played: boolean } => {
    const row = e.athleteId ? boxOfDay.get(e.athleteId) : undefined;
    if (!row || row.dnp || (row.stats.min ?? 0) <= 0) return { actual: 0, played: false };
    return { actual: pointsOf(ruleset, e.positions[0] ?? "G", row), played: true };
  };
  const players = everyone.map((e) => ({ id: e.id, name: e.name, recommendedSlot: e.recommendedSlot, planTimeSlot: e.planTimeSlot, expected: e.expected, ...actualOf(e) }));
  const recommendedRows = players.filter((p) => p.recommendedSlot);
  const recommended = recommendedRows.reduce((s, p) => s + p.actual, 0);
  const atPlanTime = players.filter((p) => STARTER_SLOTS.has(p.planTimeSlot)).reduce((s, p) => s + p.actual, 0);
  const savedStarters = opts.saved ? new Set(opts.saved.filter((x) => STARTER_SLOTS.has(x.slot)).map((x) => x.playerId)) : undefined;
  const saved = savedStarters ? players.filter((p) => savedStarters.has(p.id)).reduce((s, p) => s + p.actual, 0) : atPlanTime;
  const oraclePlayers: DailyPlayer[] = everyone.map((e, i) => ({ id: e.id, name: e.name, positions: e.positions, currentSlot: e.planTimeSlot === "IR" ? "IR" : "BN", expected: players[i]!.actual, note: "" }));
  const oracle = planDailyLineup(ruleset, oraclePlayers).expected;
  const n = recommendedRows.length || 1;
  return {
    date: plan.date,
    model: plan.model,
    recommended,
    atPlanTime,
    saved,
    savedFrom: savedStarters ? "confirmed" : "unchanged",
    oracle,
    projectedRecommended: plan.expected,
    projectedAtPlanTime: plan.currentExpected,
    starterMae: recommendedRows.reduce((s, p) => s + Math.abs(p.expected - p.actual), 0) / n,
    starterBias: recommendedRows.reduce((s, p) => s + (p.expected - p.actual), 0) / n,
    recommendedDnp: recommendedRows.filter((p) => !p.played && p.expected > 0).map((p) => p.name),
    players,
  };
}

/** The box rows of one Eastern day keyed by athlete id. */
export function boxOfDay(box: Iterable<NbaPlayerGame>, date: string): Map<string, NbaPlayerGame> {
  const out = new Map<string, NbaPlayerGame>();
  for (const g of box) if (g.gameDate === date) out.set(g.athleteId, g);
  return out;
}
