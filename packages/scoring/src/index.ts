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

export function scorePoints(scoring: PointsScoring, position: string, stats: StatLine): ScoreResult {
  const lines: ScoreLine[] = [];
  for (const r of scoring.rules) {
    if (!r.appliesTo.includes(position)) continue;
    const value = stats[r.stat];
    if (value === undefined || value === 0) continue;
    lines.push({ ruleId: r.id, stat: r.stat, value, points: value * r.points });
  }
  for (const b of scoring.brackets) {
    if (!b.appliesTo.includes(position)) continue;
    const value = stats[b.stat];
    // A missing bracket stat means no game (bye or not yet played): no bracket points.
    if (value === undefined) continue;
    lines.push({ ruleId: b.id, stat: b.stat, value, points: bracketPoints(b.bands, value) });
  }
  for (const b of scoring.bonuses) {
    if (!b.appliesTo.includes(position)) continue;
    const value = stats[b.stat];
    if (value !== undefined && value >= b.atLeast) {
      lines.push({ ruleId: b.id, stat: b.stat, value, points: b.points });
    }
  }
  const raw = lines.reduce((sum, l) => sum + l.points, 0);
  return { total: roundPoints(raw, scoring.decimals), lines };
}

/** Score a stat line under a full ruleset. Category leagues have no per-player point total. */
export function scoreStatLine(ruleset: Ruleset, position: string, stats: StatLine): ScoreResult {
  if (ruleset.scoring.kind !== "points") {
    throw new Error(`${ruleset.leagueId} is a category league; use category totals, not points.`);
  }
  return scorePoints(ruleset.scoring, position, stats);
}
