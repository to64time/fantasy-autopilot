/**
 * Grading the breakout alerts (item D, scored by item C's live scorecard): for every alert in a stored
 * `breakouts` snapshot, what the player did over the three games from the alert week against the
 * forecast stored at alert time, and against my worst droppable bench player over the same games.
 */
import type { PlayerWeekFact } from "@fa/models";
import { scoreStatLine } from "@fa/scoring";
import type { BreakoutAlert, BreakoutsSnapshot } from "./breakouts";

export interface BreakoutAlertGrade {
  alert: BreakoutAlert;
  /** Weeks W..W+2 the player has a box-score row for (bye and future weeks are absent). */
  games: number[];
  /** Points in each of those games (0 when he did not play). */
  points: number[];
  /** Mean points per game over `games`. */
  actual: number;
  /** The forecast stored at alert time (expected points in week W). */
  expected?: number;
  /** actual − expected, per game. */
  residual?: number;
  /** Week W's points beat the forecast. */
  hit?: boolean;
  /** Mean points per game over the same weeks minus my worst droppable bench player's over those weeks. */
  counterfactual?: { bench: { id: string; name: string }; benchActual: number; gain: number };
}

export interface BreakoutsGrade {
  leagueId: string;
  periodKey: string;
  version: string;
  week: number;
  alerts: BreakoutAlertGrade[];
  /** Alerts with at least one graded game. */
  graded: number;
  meanResidual?: number;
  hitRate?: number;
  meanCounterfactual?: number;
}

export interface BenchPlayer {
  id: string;
  name: string;
  position: string;
  /** False for a protected or otherwise undroppable player (he is never the counterfactual). */
  droppable?: boolean;
}

/**
 * Score a `breakouts` snapshot against the box scores. `bench` is my bench at the alert week (from the
 * plan's lineup): the counterfactual compares each alert with the droppable bench player who scored
 * least over the alert's games (K and DEF excluded), the one a pickup would have replaced.
 */
export function gradeBreakouts(snapshot: BreakoutsSnapshot, facts: readonly PlayerWeekFact[], bench: readonly BenchPlayer[] = []): BreakoutsGrade {
  const rs = snapshot.ruleset;
  const weeks = [snapshot.week, snapshot.week + 1, snapshot.week + 2];
  const byKey = new Map<string, PlayerWeekFact>();
  for (const f of facts) if (f.season === snapshot.season && weeks.includes(f.week)) byKey.set(`${f.week}|${f.id}`, f);
  const pointsOf = (id: string, ws: readonly number[]) => {
    const games: number[] = [];
    const points: number[] = [];
    for (const w of ws) {
      const f = byKey.get(`${w}|${id}`);
      if (!f) continue;
      games.push(w);
      points.push(f.played ? scoreStatLine(rs, f.position, f.stats).total : 0);
    }
    return { games, points };
  };
  const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const candidates = bench.filter((b) => b.droppable !== false && b.position !== "K" && b.position !== "DEF");
  const alerts: BreakoutAlertGrade[] = snapshot.alerts.map((alert) => {
    const { games, points } = pointsOf(alert.id, weeks);
    const actual = mean(points);
    const g: BreakoutAlertGrade = { alert, games, points, actual, expected: alert.expected };
    if (alert.expected !== undefined && games.length) {
      g.residual = actual - alert.expected;
      if (games[0] === snapshot.week) g.hit = points[0]! > alert.expected;
    }
    if (games.length) {
      let worst: { bench: BenchPlayer; actual: number } | undefined;
      for (const b of candidates) {
        if (b.id === alert.id) continue;
        const bp = pointsOf(b.id, games);
        const a = bp.games.length ? mean(bp.points) : 0;
        if (!worst || a < worst.actual) worst = { bench: b, actual: a };
      }
      if (worst) g.counterfactual = { bench: { id: worst.bench.id, name: worst.bench.name }, benchActual: worst.actual, gain: actual - worst.actual };
    }
    return g;
  });
  const graded = alerts.filter((a) => a.games.length);
  const withExp = graded.filter((a) => a.residual !== undefined);
  const withHit = graded.filter((a) => a.hit !== undefined);
  const withCf = graded.filter((a) => a.counterfactual);
  return {
    leagueId: snapshot.leagueId, periodKey: snapshot.periodKey, version: snapshot.version, week: snapshot.week, alerts, graded: graded.length,
    meanResidual: withExp.length ? mean(withExp.map((a) => a.residual!)) : undefined,
    hitRate: withHit.length ? withHit.filter((a) => a.hit).length / withHit.length : undefined,
    meanCounterfactual: withCf.length ? mean(withCf.map((a) => a.counterfactual!.gain)) : undefined,
  };
}

export function describeBreakoutsGrade(g: BreakoutsGrade): string {
  const f = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(1)}`;
  if (!g.alerts.length) return `Role changes ${g.periodKey}: nothing was flagged.`;
  const lines = [`Role changes ${g.periodKey} · ${g.version}: ${g.graded}/${g.alerts.length} graded${g.meanResidual !== undefined ? `, ${f(g.meanResidual)}/game vs forecast` : ""}${g.hitRate !== undefined ? `, beat the forecast in week ${g.week} ${(100 * g.hitRate).toFixed(0)}%` : ""}${g.meanCounterfactual !== undefined ? `, ${f(g.meanCounterfactual)}/game vs my worst bench player` : ""}`];
  for (const a of g.alerts) {
    lines.push(`  ${a.alert.name} (${a.alert.rule}): ${a.games.length ? `${a.points.map((p) => p.toFixed(1)).join(" / ")} over wk ${a.games.join(",")}` : "no game yet"}${a.residual !== undefined ? ` · ${f(a.residual)} vs ${a.expected!.toFixed(1)} proj` : ""}${a.counterfactual ? ` · ${f(a.counterfactual.gain)} vs ${a.counterfactual.bench.name}` : ""}`);
  }
  return lines.join("\n");
}
