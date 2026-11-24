/**
 * Exact fantasy scoring for any points-league ruleset.
 * Pure functions: same ruleset + same stat line = same points, with a line-by-line breakdown.
 */
import type { StatLine } from "@fa/core";
import type { PointsScoring, Ruleset } from "@fa/rules";

export interface ScoreLine {
  ruleId: string;
  stat: string;
  value: number;
  points: number;
}

export interface ScoreResult {
  total: number;
  lines: ScoreLine[];
  /** Set when no rule of the ruleset lists the position at all, so the 0 is a miss, not a score (audit BUG-136). */
  positionUnknown?: true;
}

/** Round to the league's decimals, removing binary floating-point noise first (0.1 + 0.2 style). */
export function roundPoints(x: number, decimals: number): number {
  const f = 10 ** decimals;
  const cleaned = Math.round(x * 1e9) / 1e9;
  return Math.round(cleaned * f) / f;
}

function bracketPoints(bands: PointsScoring["brackets"][number]["bands"], value: number): number {
  for (const b of bands) {
    if (b.max === null || value <= b.max) return b.points;
  }
  // Unreachable for a valid ruleset (the last band is open-ended).
  throw new Error("Bracket has no open-ended band.");
}

/** A stat a rule scores must be a number: a NaN would score as NaN, or fall through a bracket to its last band (audit BUG-218). */
function finite(ruleId: string, stat: string, value: number): number {
  if (!Number.isFinite(value)) throw new Error(`${ruleId}: ${stat} is not a finite number (${value})`);
  return value;
}

export function scorePoints(scoring: PointsScoring, position: string, stats: StatLine): ScoreResult {
  const lines: ScoreLine[] = [];
  for (const r of scoring.rules) {
    if (!r.appliesTo.includes(position)) continue;
    const value = stats[r.stat];
    if (value === undefined || value === 0) continue;
    finite(r.id, r.stat, value);
    lines.push({ ruleId: r.id, stat: r.stat, value, points: value * r.points });
  }
  for (const b of scoring.brackets) {
    if (!b.appliesTo.includes(position)) continue;
    const value = stats[b.stat];
    // A missing bracket stat means no game (bye or not yet played): no bracket points.
    if (value === undefined) continue;
    lines.push({ ruleId: b.id, stat: b.stat, value, points: bracketPoints(b.bands, finite(b.id, b.stat, value)) });
  }
  for (const b of scoring.bonuses) {
    if (!b.appliesTo.includes(position)) continue;
    const value = stats[b.stat];
    if (value !== undefined && finite(b.id, b.stat, value) >= b.atLeast) {
      lines.push({ ruleId: b.id, stat: b.stat, value, points: b.points });
    }
  }
  const raw = lines.reduce((sum, l) => sum + l.points, 0);
  return { total: roundPoints(raw, scoring.decimals), lines, ...(knownPositions(scoring).has(position) ? {} : { positionUnknown: true as const }) };
}

/** Every position some rule, bracket or bonus of the scoring lists. */
function knownPositions(scoring: PointsScoring): Set<string> {
  return new Set([...scoring.rules, ...scoring.brackets, ...scoring.bonuses].flatMap((r) => r.appliesTo));
}

/**
 * The position every rule applies to alike, when the scoring does not depend on position at all (each rule, bracket
 * and bonus lists the same positions, as an NBA points league does); undefined when positions score differently.
 */
function positionFree(scoring: PointsScoring): string | undefined {
  const all = [...scoring.rules, ...scoring.brackets, ...scoring.bonuses];
  const key = (r: { appliesTo: readonly string[] }) => [...r.appliesTo].sort().join(",");
  if (!all.length || !all[0]!.appliesTo.length || all.some((r) => key(r) !== key(all[0]!))) return undefined;
  return all[0]!.appliesTo[0];
}

/** Score a stat line under a full ruleset. Category leagues have no per-player point total. */
export function scoreStatLine(ruleset: Ruleset, position: string, stats: StatLine): ScoreResult {
  if (ruleset.scoring.kind !== "points") {
    throw new Error(`${ruleset.leagueId} is a category league; use category totals, not points.`);
  }
  // An NBA points league scores every player alike, so a position outside the ruleset's list (a source's "GF", a
  // blank) scores as any listed one instead of 0 (audit BUG-136: 682 dynasty training games read as 0). Where positions
  // do score differently the result says `positionUnknown`.
  if (ruleset.sport === "nba" && !knownPositions(ruleset.scoring).has(position)) {
    const any = positionFree(ruleset.scoring);
    if (any !== undefined) return scorePoints(ruleset.scoring, any, stats);
  }
  return scorePoints(ruleset.scoring, position, stats);
}
