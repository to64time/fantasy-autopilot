/**
 * Exact fantasy scoring for any points-league ruleset.
 * Pure functions: same ruleset + same stat line = same points, with a line-by-line breakdown.
 */
import type { StatLine } from "@fa/core";
import { ANY_POSITION, type Category, type CategoryScoring, type PointsScoring, type Ruleset, type StatSum } from "@fa/rules";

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

/** Does a rule listing `appliesTo` score a player at `position`? "*" scores everyone. */
const applies = (appliesTo: readonly string[], position: string): boolean => appliesTo.includes(position) || appliesTo.includes(ANY_POSITION);

export function scorePoints(scoring: PointsScoring, position: string, stats: StatLine): ScoreResult {
  const lines: ScoreLine[] = [];
  for (const r of scoring.rules) {
    if (!applies(r.appliesTo, position)) continue;
    const value = stats[r.stat];
    if (value === undefined || value === 0) continue;
    finite(r.id, r.stat, value);
    lines.push({ ruleId: r.id, stat: r.stat, value, points: value * r.points });
  }
  for (const b of scoring.brackets) {
    if (!applies(b.appliesTo, position)) continue;
    const value = stats[b.stat];
    // A missing bracket stat means no game (bye or not yet played): no bracket points.
    if (value === undefined) continue;
    lines.push({ ruleId: b.id, stat: b.stat, value, points: bracketPoints(b.bands, finite(b.id, b.stat, value)) });
  }
  for (const b of scoring.bonuses) {
    if (!applies(b.appliesTo, position)) continue;
    const value = stats[b.stat];
    if (value !== undefined && finite(b.id, b.stat, value) >= b.atLeast) {
      lines.push({ ruleId: b.id, stat: b.stat, value, points: b.points });
    }
  }
  const raw = lines.reduce((sum, l) => sum + l.points, 0);
  const known = knownPositions(scoring);
  return { total: roundPoints(raw, scoring.decimals), lines, ...(known.has(position) || known.has(ANY_POSITION) ? {} : { positionUnknown: true as const }) };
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

// ─── category leagues ────────────────────────────────────────────────────────────────────────────────────────────────

const sumOf = (stats: StatLine, s: StatSum): number => (typeof s === "string" ? [s] : s).reduce((t, k) => t + (stats[k] ?? 0), 0);

/** Several players' (or games') stat lines added up: a team's totals for a period. */
export function addStatLines(lines: readonly StatLine[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const l of lines) for (const [k, v] of Object.entries(l)) if (Number.isFinite(v)) out[k] = (out[k] ?? 0) + v;
  return out;
}

export interface CategoryValue {
  id: string;
  /** The category's value from the totals; null for a ratio with nothing in its denominator. */
  value: number | null;
  /** False when the team is below the category's qualifier (an innings minimum). */
  qualified: boolean;
}

/** One category's value from a team's totals: a ratio (scaled), a signed sum, or the stat itself. */
export function categoryValue(c: Category, totals: StatLine): CategoryValue {
  const qualified = c.qualifier ? sumOf(totals, c.qualifier.stat) >= c.qualifier.atLeast : true;
  if (c.ratioOf) {
    const den = sumOf(totals, c.ratioOf.den);
    return { id: c.id, value: den > 0 ? ((c.ratioOf.scale ?? 1) * sumOf(totals, c.ratioOf.num)) / den : null, qualified };
  }
  if (c.sumOf) return { id: c.id, value: c.sumOf.reduce((t, p) => t + p.sign * (totals[p.stat] ?? 0), 0), qualified };
  return { id: c.id, value: totals[c.stat] ?? 0, qualified };
}

export type CategoryOutcome = "win" | "loss" | "tie" | "void";

/**
 * A head-to-head matchup by category, from each side's totals: per category the winner, and the count. A side below a
 * qualifier loses that category (`lose`; both below: a tie) or the category is left out (`void`). A ratio nobody has a
 * denominator for is a tie.
 * Not wired (audit H-16): no job calls this; kept, with its test, for a head-to-head category league (docs/LEAGUE-INTAKE.md); all three leagues score points.
 */
export function compareCategories(scoring: CategoryScoring, mine: StatLine, theirs: StatLine): { results: Array<{ id: string; mine: number | null; theirs: number | null; outcome: CategoryOutcome }>; wins: number; losses: number; ties: number } {
  const results = scoring.categories.map((c) => {
    const a = categoryValue(c, mine);
    const b = categoryValue(c, theirs);
    let outcome: CategoryOutcome;
    if (c.qualifier && (!a.qualified || !b.qualified)) {
      if (c.qualifier.effect === "void") outcome = "void";
      else outcome = a.qualified === b.qualified ? "tie" : a.qualified ? "win" : "loss";
    } else if (a.value === null || b.value === null || a.value === b.value) {
      outcome = a.value === null && b.value !== null ? "loss" : b.value === null && a.value !== null ? "win" : "tie";
    } else {
      outcome = (a.value > b.value) === c.higherIsBetter ? "win" : "loss";
    }
    return { id: c.id, mine: a.value, theirs: b.value, outcome };
  });
  return { results, wins: results.filter((r) => r.outcome === "win").length, losses: results.filter((r) => r.outcome === "loss").length, ties: results.filter((r) => r.outcome === "tie").length };
}

/**
 * Rotisserie points: in each category the teams are ranked, best n points down to 1, ties sharing the average. A team
 * below a qualifier ranks last in that category. Returns each team's points by category and in total.
 * Not wired (audit H-16): no job calls this; kept, with its test, for a rotisserie league (docs/LEAGUE-INTAKE.md).
 */
export function rotoPoints(scoring: CategoryScoring, teams: Readonly<Record<string, StatLine>>): Record<string, { total: number; byCategory: Record<string, number> }> {
  const ids = Object.keys(teams);
  const out = Object.fromEntries(ids.map((t) => [t, { total: 0, byCategory: {} as Record<string, number> }]));
  for (const c of scoring.categories) {
    const vals = ids.map((t) => {
      const v = categoryValue(c, teams[t]!);
      // Unqualified or empty ratios sort last.
      const key = !v.qualified || v.value === null ? -Infinity : c.higherIsBetter ? v.value : -v.value;
      return { t, key };
    });
    vals.sort((a, b) => a.key - b.key);
    for (let i = 0; i < vals.length; ) {
      let j = i;
      while (j + 1 < vals.length && vals[j + 1]!.key === vals[i]!.key) j++;
      const pts = (i + 1 + (j + 1)) / 2;
      for (let k = i; k <= j; k++) {
        out[vals[k]!.t]!.byCategory[c.id] = pts;
        out[vals[k]!.t]!.total += pts;
      }
      i = j + 1;
    }
  }
  return out;
}
