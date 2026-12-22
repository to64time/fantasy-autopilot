/**
 * FO-1 (docs/NBA-FINISH-ODDS.md → Study FO-1, pre-registered Nov 30 2026, before the run): which forecast of a team's
 * period score the finish odds should use. Each period's score and results come from the nightly `hawks-league`
 * snapshots (the change in points-for and wins between the night before its first day and the night after its last);
 * every forecast reads only the snapshot the night before. Candidates: B0 all equal, B1 the season's rate, M the rosters
 * (`teamPeriodMean`), M2 the rosters × each manager's shrunk ratio. Pure; `tools/backtest-nba-fo1.ts` reads the files.
 */
import { seededRandom } from "@fa/core";
import type { Ruleset } from "@fa/rules";
import { type FinishPlayer, teamPeriodMean, winVsField } from "@fa/planner/nba-finish-odds";

export const FO1_STUDY = {
  warmUp: [5, 6, 7] as readonly number[],
  scored: [8, 9, 10, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23] as readonly number[],
  shrinkPeriods: 4,
  bootstrap: 2000,
  seed: 20261201,
  z80: 1.2815515655446004,
  seasonStart: "2026-10-20",
} as const;

/**
 * A run's settings. FO-1 as pre-registered (its score target double-counts the doubleheaders); FO-1b the corrected
 * target (points-for gained ÷ results; B1 as the team's share of points-for × the league's corrected rate); FO-1c the
 * confirmation on fresh periods 24-31 (docs/NBA-FINISH-ODDS.md), less 26 and 27: no nightly read on one side of each
 * (the league map crashed the nights of Dec 6 and Dec 7 2026), left out before any of 24-31 was scored (amendment of
 * Dec 15 2026).
 */
export interface Fo1Options {
  study: "FO-1" | "FO-1b" | "FO-1c";
  target: "points-for" | "per-result";
  warmUp: readonly number[];
  scored: readonly number[];
}
export const FO1: Fo1Options = { study: "FO-1", target: "points-for", warmUp: FO1_STUDY.warmUp, scored: FO1_STUDY.scored };
export const FO1B: Fo1Options = { study: "FO-1b", target: "per-result", warmUp: FO1_STUDY.warmUp, scored: FO1_STUDY.scored };
export const FO1C: Fo1Options = { study: "FO-1c", target: "per-result", warmUp: [...FO1_STUDY.warmUp, ...FO1_STUDY.scored], scored: [24, 25, 28, 29, 30, 31] };
export const FO1_OPTIONS: Record<string, Fo1Options> = { fo1: FO1, fo1b: FO1B, fo1c: FO1C };

export type Fo1Candidate = "B0" | "B1" | "M" | "M2";
export const FO1_CANDIDATES: readonly Fo1Candidate[] = ["B0", "B1", "M", "M2"];

export interface Fo1Standing {
  teamId: string;
  name: string;
  wins: number;
  losses: number;
  ties: number;
  pointsFor: number;
}

export interface Fo1Snapshot {
  /** UTC instant of the nightly read (11:39 PM PT, after the day's games). */
  at: string;
  standings: readonly Fo1Standing[];
  /** teamId -> the roster with that night's projection. */
  values: ReadonlyMap<string, readonly FinishPlayer[]>;
}

export interface Fo1Period {
  period: number;
  dates: readonly string[];
}

export interface Fo1TeamPeriod {
  period: number;
  teamId: string;
  actual: number;
  results: number;
  wins: number;
  /** The period's days. */
  days: number;
  /** The team's points-for ÷ the league's average, the night before (FO-1b's B1). */
  pfShare: number;
  /** The league's average points-for ÷ 2 ÷ days played, the night before: FO-1b's level when no period came earlier. */
  fallbackPerDay: number;
  /** The forecasts' μ. */
  mu: Record<Fo1Candidate, number>;
}

const dayAfter = (d: string): string => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const daysFrom = (a: string, b: string): number => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** The nightly read taken in the early UTC hours of `utcDate` (the PT evening before), if any. */
export function nightlyOn(snapshots: readonly Fo1Snapshot[], utcDate: string): Fo1Snapshot | undefined {
  return snapshots.find((s) => s.at.slice(0, 10) === utcDate && Number(s.at.slice(11, 13)) >= 5 && Number(s.at.slice(11, 13)) <= 9);
}

/** Every team-period with a read the night before its first day and the night after its last, with each μ. */
export function fo1TeamPeriods(input: {
  ruleset: Ruleset;
  snapshots: readonly Fo1Snapshot[];
  periods: readonly Fo1Period[];
  playingOn: (date: string) => ReadonlySet<string>;
  options?: Fo1Options;
}): Fo1TeamPeriod[] {
  const o = input.options ?? FO1;
  const out: Fo1TeamPeriod[] = [];
  const wanted = new Set([...o.warmUp, ...o.scored]);
  for (const p of input.periods) {
    if (!wanted.has(p.period)) continue;
    const before = nightlyOn(input.snapshots, p.dates[0]!);
    const after = nightlyOn(input.snapshots, dayAfter(p.dates[p.dates.length - 1]!));
    if (!before || !after) continue;
    const played = daysFrom(FO1_STUDY.seasonStart, p.dates[0]!); // days before the period's first
    const meanPf = before.standings.reduce((x, t) => x + t.pointsFor, 0) / Math.max(1, before.standings.length);
    for (const b of before.standings) {
      const a = after.standings.find((x) => x.teamId === b.teamId);
      if (!a) continue;
      const players = before.values.get(b.teamId) ?? [];
      const m = teamPeriodMean(input.ruleset, players, p.dates, input.playingOn);
      const results = a.wins + a.losses + a.ties - (b.wins + b.losses + b.ties);
      const gained = a.pointsFor - b.pointsFor;
      out.push({
        period: p.period,
        teamId: b.teamId,
        actual: o.target === "per-result" ? gained / Math.max(1, results) : gained,
        results,
        wins: a.wins - b.wins + (a.ties - b.ties) / 2,
        days: p.dates.length,
        pfShare: meanPf > 0 ? b.pointsFor / meanPf : 1,
        fallbackPerDay: played > 0 ? meanPf / 2 / played : 0,
        mu: { B0: 0, B1: played > 0 ? (b.pointsFor / played) * p.dates.length : 0, M: m, M2: m },
      });
    }
  }
  return out;
}

export interface Fo1Scored {
  candidate: Fo1Candidate;
  brier: number;
  results: number;
  rmse: number;
  /** RMSE after one league-wide level (Σ actual ÷ Σ μ over the earlier periods): information, not gated. */
  rmseLevelled: number;
  coverage80: number;
  /** Per scored period: Σ (p − won)² and the results, for the bootstrap. */
  byPeriod: Array<{ period: number; sq: number; results: number }>;
  /** Per team-period the forecast used, for τ. */
  rows: Array<{ teamId: string; period: number; mu: number; c: number; actual: number }>;
}

/**
 * Scores every candidate on the scored periods, each with only the earlier periods (warm-up included) for its c, B0's
 * level and M2's ratios.
 */
export function fo1Score(rows: readonly Fo1TeamPeriod[], options: Fo1Options = FO1): Record<Fo1Candidate, Fo1Scored> {
  const periods = [...new Set(rows.map((r) => r.period))].sort((a, b) => a - b);
  const byPeriod = new Map(periods.map((p) => [p, rows.filter((r) => r.period === p)]));
  const scored = new Set(options.scored);
  const corrected = options.target === "per-result";
  const result = {} as Record<Fo1Candidate, Fo1Scored>;

  for (const cand of FO1_CANDIDATES) {
    const earlier: Array<{ actual: number; mu: number; teamId: string }> = [];
    const earlierRaw: Array<{ actual: number; m: number; teamId: string }> = [];
    const earlierLeague: Array<{ actual: number; days: number }> = [];
    const out: Fo1Scored = { candidate: cand, brier: 0, results: 0, rmse: 0, rmseLevelled: 0, coverage80: 0, byPeriod: [], rows: [] };
    let se = 0;
    let seL = 0;
    let n = 0;
    let inside = 0;
    for (const p of periods) {
      const here = byPeriod.get(p)!;
      // μ for this period from what was known before it.
      const leagueRatio = earlierRaw.length ? earlierRaw.reduce((s, x) => s + x.actual, 0) / Math.max(1e-9, earlierRaw.reduce((s, x) => s + x.m, 0)) : 1;
      const perDay = earlierLeague.length ? earlierLeague.reduce((s, x) => s + x.actual, 0) / earlierLeague.reduce((s, x) => s + x.days, 0) : 0;
      const periodDays = here[0]?.days ?? 1;
      const mus = here.map((r) => {
        const level = (perDay || r.fallbackPerDay) * periodDays;
        if (cand === "B0") return corrected ? level || 1 : perDay * periodDays || 1;
        if (cand === "B1") return corrected ? r.pfShare * level : r.mu.B1;
        if (cand === "M") return r.mu.M;
        const mine = earlierRaw.filter((x) => x.teamId === r.teamId);
        const k = mine.length;
        if (!k) return r.mu.M;
        const raw = mine.reduce((s, x) => s + x.actual, 0) / Math.max(1e-9, mine.reduce((s, x) => s + x.m, 0)) / leagueRatio;
        return r.mu.M * (1 + (k / (k + FO1_STUDY.shrinkPeriods)) * (raw - 1));
      });
      const c = earlier.length ? Math.sqrt(earlier.reduce((s, x) => s + (x.mu > 0 ? (x.actual / x.mu - 1) ** 2 : 1), 0) / earlier.length) : 0.25;
      const level = earlier.length ? earlier.reduce((s, x) => s + x.actual, 0) / Math.max(1e-9, earlier.reduce((s, x) => s + x.mu, 0)) : 1;
      if (scored.has(p)) {
        const probs = cand === "B0" ? here.map(() => 0.5) : winVsField(mus, mus.map((m) => c * m));
        let sq = 0;
        let res = 0;
        here.forEach((r, i) => {
          const pr = probs[i]!;
          sq += r.wins * (1 - pr) ** 2 + (r.results - r.wins) * pr ** 2;
          res += r.results;
          se += (r.actual - mus[i]!) ** 2;
          seL += (r.actual - mus[i]! * level) ** 2;
          n += 1;
          const half = FO1_STUDY.z80 * c * mus[i]!;
          if (Math.abs(r.actual - mus[i]!) <= half) inside += 1;
          out.rows.push({ teamId: r.teamId, period: p, mu: mus[i]!, c, actual: r.actual });
        });
        out.byPeriod.push({ period: p, sq, results: res });
      }
      here.forEach((r, i) => {
        earlier.push({ actual: r.actual, mu: mus[i]!, teamId: r.teamId });
        earlierRaw.push({ actual: r.actual, m: r.mu.M, teamId: r.teamId });
        earlierLeague.push({ actual: r.actual, days: periodDays });
      });
    }
    const sq = out.byPeriod.reduce((s, x) => s + x.sq, 0);
    out.results = out.byPeriod.reduce((s, x) => s + x.results, 0);
    out.brier = out.results ? sq / out.results : NaN;
    out.rmse = n ? Math.sqrt(se / n) : NaN;
    out.rmseLevelled = n ? Math.sqrt(seL / n) : NaN;
    out.coverage80 = n ? inside / n : NaN;
    result[cand] = out;
  }
  return result;
}

/** The paired Brier difference (candidate − B1) with a 90% interval from bootstrap draws of periods. */
export function fo1Bootstrap(a: Fo1Scored, b: Fo1Scored, draws: number = FO1_STUDY.bootstrap, seed: number = FO1_STUDY.seed): { diff: number; lo: number; hi: number } {
  const rnd = seededRandom(seed);
  const periods = a.byPeriod.map((x) => x.period);
  const ia = new Map(a.byPeriod.map((x) => [x.period, x]));
  const ib = new Map(b.byPeriod.map((x) => [x.period, x]));
  const diffOf = (ps: readonly number[]) => {
    let sa = 0;
    let sb = 0;
    let n = 0;
    for (const p of ps) {
      sa += ia.get(p)!.sq;
      sb += ib.get(p)!.sq;
      n += ia.get(p)!.results;
    }
    return n ? (sa - sb) / n : 0;
  };
  const diff = diffOf(periods);
  const ds: number[] = [];
  for (let k = 0; k < draws; k++) ds.push(diffOf(periods.map(() => periods[Math.floor(rnd() * periods.length)]!)));
  ds.sort((x, y) => x - y);
  return { diff, lo: ds[Math.floor(0.05 * draws)]!, hi: ds[Math.floor(0.95 * draws)]! };
}

/** τ: the spread across teams of each team's mean (actual ÷ μ), less the part the per-period spread explains. */
export function fo1Tau(s: Fo1Scored): number {
  const byTeam = new Map<string, number[]>();
  for (const r of s.rows) if (r.mu > 0) byTeam.set(r.teamId, [...(byTeam.get(r.teamId) ?? []), r.actual / r.mu]);
  const means = [...byTeam.values()].map((xs) => xs.reduce((a, b) => a + b, 0) / xs.length);
  if (means.length < 2) return 0;
  const m = means.reduce((a, b) => a + b, 0) / means.length;
  const v = means.reduce((a, b) => a + (b - m) ** 2, 0) / (means.length - 1);
  const k = s.rows.length / means.length;
  const c2 = s.rows.reduce((a, r) => a + r.c ** 2, 0) / s.rows.length;
  return Math.sqrt(Math.max(0, v - c2 / k));
}

export interface Fo1Decision {
  shipped: Fo1Candidate | "none";
  reason: string;
}

/** The pre-registered gate. */
export function fo1Decision(s: Record<Fo1Candidate, Fo1Scored>): Fo1Decision {
  const best = (["M", "M2"] as const).reduce((a, b) => (s[b].brier < s[a].brier ? b : a));
  const passes = s[best].brier < s.B1.brier && s[best].brier < s.B0.brier && s[best].rmse < s.B1.rmse;
  if (passes) return { shipped: best, reason: `${best} has the lowest Brier of M and M2 and beats B1 and B0 on Brier and B1 on score RMSE` };
  if (s.B1.brier < s.B0.brier) return { shipped: "B1", reason: `${best} does not pass (Brier ${s[best].brier.toFixed(4)} vs B1 ${s.B1.brier.toFixed(4)}, RMSE ${s[best].rmse.toFixed(1)} vs ${s.B1.rmse.toFixed(1)}); B1 beats B0` };
  return { shipped: "none", reason: "neither the rosters nor the season's rate beats B0" };
}

/**
 * FO-1c's own rule, as pre-registered (docs/NBA-FINISH-ODDS.md → FO-1b, before its run): the FO-1b winner (M2) stays if
 * its Brier over the fresh periods is below B1's; otherwise the odds go back to B1. No RMSE or B0 condition.
 */
export function fo1cDecision(s: Record<Fo1Candidate, Fo1Scored>): Fo1Decision {
  if (s.M2.brier < s.B1.brier) return { shipped: "M2", reason: `M2 stays: Brier ${s.M2.brier.toFixed(4)} below B1's ${s.B1.brier.toFixed(4)} on the fresh periods` };
  return { shipped: "B1", reason: `M2 does not hold: Brier ${s.M2.brier.toFixed(4)} vs B1's ${s.B1.brier.toFixed(4)} on the fresh periods; the odds go back to B1` };
}
