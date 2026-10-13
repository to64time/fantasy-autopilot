/**
 * Tuesday grading: what did last week's plan say, and what happened?
 *  - starter error: actual minus projected, per starter and in total
 *  - bench points left: hindsight-best legal lineup minus the planned lineup's actual points
 *  - win probability calibration: Brier contribution when the matchup result is known
 * The grade is stored as a snapshot and feeds the model scorecard.
 */
import { optimizeLineup, type ValuedPlayer } from "@fa/decisions";
import type { PlayerWeekFact } from "@fa/models";
import { scoreStatLine } from "@fa/scoring";
import { BENCH, INJURED_RESERVE, type Ruleset } from "@fa/rules";
import type { Plan } from "./index";
import { type SourceGrade, describeSources, gradeSources, summarizeSourceGrades } from "./sources";

export interface StarterGrade {
  slot: string;
  playerId: string;
  name: string;
  projected: number;
  actual: number;
  played: boolean;
}

export interface Grade {
  leagueId: string;
  periodKey: string;
  modelVersion: string;
  starters: StarterGrade[];
  projectedTotal: number;
  actualTotal: number;
  /** Mean absolute error over starters. */
  starterMae: number;
  /** Mean (actual − projected) over starters: positive = under-projected. */
  starterBias: number;
  hindsightBest: number;
  benchPointsLeft: number;
  winProbability?: number;
  won?: boolean;
  brier?: number;
  /** Players the plan projected but who have no box-score row (bye, inactive, or data not yet posted). */
  missing: string[];
  /** Item E: Yahoo's and FantasyPros' projections scored beside ours on this week's source logs. */
  sources?: SourceGrade;
}

export interface GradeOptions {
  /** Every plan run of the week (the graded plan included); without them the graded plan alone is scored. */
  weekPlans?: readonly Plan[];
  /** The season's earlier grades: the counted ones feed the FantasyPros map and the running tally. */
  priorGrades?: readonly Grade[];
  /** Rosters the league has (default 12). */
  expectedTeams?: number;
}

export function gradePlan(rs: Ruleset, plan: Plan, facts: readonly PlayerWeekFact[], result?: { myScore: number; opponentScore: number }, opts: GradeOptions = {}): Grade {
  const week = plan.period.week;
  const actualOf = new Map<string, { points: number; played: boolean }>();
  for (const f of facts) {
    if (f.week !== week || f.season !== plan.period.season) continue;
    actualOf.set(f.id, { points: f.played ? scoreStatLine(rs, f.position, f.stats).total : 0, played: f.played });
  }
  const starters: StarterGrade[] = [];
  const missing: string[] = [];
  for (const a of plan.lineup) {
    if (a.slot === BENCH || a.slot === INJURED_RESERVE) continue;
    const f = plan.forecasts[a.playerId];
    const act = actualOf.get(a.playerId);
    if (!act && f && !f.onBye) missing.push(f.name);
    starters.push({ slot: a.slot, playerId: a.playerId, name: f?.name ?? a.playerId, projected: f?.expected ?? 0, actual: act?.points ?? 0, played: act?.played ?? false });
  }
  const projectedTotal = starters.reduce((t, s) => t + s.projected, 0);
  const actualTotal = starters.reduce((t, s) => t + s.actual, 0);
  const n = Math.max(1, starters.length);
  const starterMae = starters.reduce((t, s) => t + Math.abs(s.actual - s.projected), 0) / n;
  const starterBias = starters.reduce((t, s) => t + (s.actual - s.projected), 0) / n;
  const roster: ValuedPlayer[] = plan.lineup.map((a) => {
    const f = plan.forecasts[a.playerId];
    return { id: a.playerId, positions: [f?.position ?? "BN"], status: f?.status || undefined, value: actualOf.get(a.playerId)?.points ?? 0 };
  });
  const hindsight = optimizeLineup(rs, roster);
  const hindsightBest = Number.isFinite(hindsight.total) ? hindsight.total : actualTotal;
  const out: Grade = {
    leagueId: plan.leagueId, periodKey: plan.periodKey, modelVersion: plan.modelVersion, starters, projectedTotal, actualTotal,
    starterMae, starterBias, hindsightBest, benchPointsLeft: Math.max(0, hindsightBest - actualTotal), winProbability: plan.winProbability, missing,
  };
  if (result && plan.winProbability !== undefined) {
    out.won = result.myScore > result.opponentScore;
    out.brier = (plan.winProbability - (out.won ? 1 : 0)) ** 2;
  }
  const weekPlans = (opts.weekPlans ?? [plan]).filter((p) => p.periodKey === plan.periodKey && p.sourceLog);
  if (weekPlans.length) {
    const prior = (opts.priorGrades ?? []).map((g) => g.sources).filter((s): s is SourceGrade => !!s && s.periodKey < plan.periodKey);
    const sources = gradeSources({ ruleset: rs, plans: weekPlans, facts, priorGrades: prior, expectedTeams: opts.expectedTeams });
    sources.summary = summarizeSourceGrades([...prior, sources]);
    out.sources = sources;
  }
  return out;
}

export function describeGrade(g: Grade): string {
  const lines = [`Grade ${g.periodKey} · ${g.modelVersion}`, `Projected ${g.projectedTotal.toFixed(1)} → actual ${g.actualTotal.toFixed(1)} (MAE ${g.starterMae.toFixed(1)}/starter, bias ${g.starterBias >= 0 ? "+" : ""}${g.starterBias.toFixed(1)})`];
  lines.push(`Hindsight-best ${g.hindsightBest.toFixed(1)}: ${g.benchPointsLeft.toFixed(1)} points left on the bench`);
  if (g.won !== undefined) lines.push(`Win probability ${(100 * (g.winProbability ?? 0)).toFixed(0)}% → ${g.won ? "won" : "lost"} (Brier ${g.brier!.toFixed(3)})`);
  for (const s of g.starters) lines.push(`  ${s.slot.padEnd(4)} ${s.name.padEnd(22)} ${s.projected.toFixed(1).padStart(5)} → ${s.actual.toFixed(1).padStart(5)}${s.played ? "" : "  (DNP)"}`);
  if (g.missing.length) lines.push(`No box score yet for: ${g.missing.join(", ")}`);
  if (g.sources) lines.push(describeSources(g.sources));
  return lines.join("\n");
}
