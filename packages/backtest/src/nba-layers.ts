/**
 * Round 3 (docs/NBA-MODEL.md): validating the decision layers on the box-score history.
 *   Study A — the matchup band and P(win): synthetic two-day matchups computed as production would on day D, scored on
 *             the realized two-day totals of the same lineups. Spread variants S1-S5.
 *   Study B — P(plays) for the rest of the season: each pool sample's realized played share over the team's next 20
 *             scheduled games of the season (a game with no row = not played; `futurePlayedShare`) against five rules.
 */
import { seededRandom } from "@fa/core";
import type { NbaTeam } from "@fa/ingest";
import { type NbaFit, type NbaFitParams, type NbaPlayerState, appearanceRate, emptyState, projectFromState, returnRun, stepState } from "@fa/models";
import { type MatchupPlayer, matchupOdds } from "@fa/planner";
import type { Ruleset } from "@fa/rules";
import { type FinalHoldout, guardHoldout } from "./holdout";
import { type NbaDay, drawRoster, futureIndex, futurePlayedShare, positionTokensOf, scoredPoints } from "./nba";

interface SdState {
  w: number;
  s1: number;
  s2: number;
  n: number;
}

export interface SpreadVariant {
  name: string;
  sdScale?: number;
  flatRatio?: number;
  shock?: number;
}

export const SPREAD_VARIANTS: SpreadVariant[] = [
  { name: "S1 live (own sd)" },
  { name: "S2 own sd × 1.25", sdScale: 1.25 },
  { name: "S3 own sd × 1.5", sdScale: 1.5 },
  { name: "S4 flat 0.45 × projection", flatRatio: 0.45 },
  { name: "S5 own sd + 10% team shock", shock: 0.1 },
];

export interface MatchupStudyResult {
  name: string;
  matchups: number;
  brier: number;
  coverage: number;
  maeTotal: number;
  calibration: Array<{ lo: number; hi: number; n: number; predicted: number; actual: number }>;
}

export interface MatchupStudyOptions {
  pairsPerDay?: number;
  draws?: number;
  seed?: number;
  /** Study every k-th game day. */
  every?: number;
  /** The study's one final run on the holdout (`openFinalHoldout`; audit BUG-186). */
  final?: FinalHoldout;
}

export function matchupStudy(days: readonly NbaDay[], fit: NbaFit, ruleset: Ruleset, test: readonly number[], variants: readonly SpreadVariant[] = SPREAD_VARIANTS, opts: MatchupStudyOptions = {}): MatchupStudyResult[] {
  guardHoldout(test, { final: opts.final }); // the holdout only in its final run (audit BUG-186)
  const params: NbaFitParams = fit.params;
  const pairs = opts.pairsPerDay ?? 50;
  const draws = opts.draws ?? 1000;
  const every = opts.every ?? 2;
  const states = new Map<string, NbaPlayerState>();
  const sds = new Map<string, SdState>();
  const dSd = Math.pow(0.5, 1 / 15);
  // Team game dates from the rows (the schedule, as far as the box file knows it).
  const teamGames = new Map<NbaTeam, string[]>();
  for (const d of days) for (const t of new Set(d.rows.map((r) => r.team!))) (teamGames.get(t) ?? teamGames.set(t, []).get(t)!).push(d.gameDate);
  const byDate = new Map(days.map((d) => [d.gameDate, d]));
  const acc = variants.map(() => ({ n: 0, brier: 0, covered: 0, ae: 0, calib: Array.from({ length: 10 }, (_, i) => ({ lo: i / 10, hi: (i + 1) / 10, n: 0, predicted: 0, actual: 0 })) }));
  let studied = 0;
  const addDay = (date: string) => {
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
  };
  days.forEach((day, di) => {
    const scored = test.includes(day.season) && di % every === 0;
    if (scored) {
      const nextDate = addDay(day.gameDate);
      const next = byDate.get(nextDate);
      const pointsOn = (date: string) => {
        const d = byDate.get(date);
        const m = new Map<string, number>();
        if (d) for (const s of d.samples) m.set(s.athleteId, s.points);
        return m;
      };
      const ptsToday = pointsOn(day.gameDate);
      const ptsNext = pointsOn(nextDate);
      const pool: Array<MatchupPlayer & { position: string; ownSd?: number }> = [];
      for (const s of day.samples) {
        const st = states.get(s.athleteId);
        if (!st) continue;
        const p = projectFromState(st, params, fit.method, {}, s.season);
        if (!p) continue;
        const sd = sds.get(s.athleteId);
        const ownSd = sd && sd.n >= 3 ? Math.sqrt(Math.max(0, sd.s2 / sd.w - (sd.s1 / sd.w) ** 2)) * (p.expected / Math.max(sd.s1 / sd.w, 1)) : undefined;
        pool.push({ id: s.athleteId, name: s.athleteId, positions: positionTokensOf(s.position), position: s.position, team: s.team, perGame: p.expected, pPlay: appearanceRate(s.appearances, params), ownSd });
      }
      if (pool.length >= 80) {
        const rnd = seededRandom((opts.seed ?? 7) + di);
        const weights = pool.map((p) => p.perGame + 5);
        for (let k = 0; k < pairs; k++) {
          const me = drawRoster(pool, weights, rnd);
          const them = drawRoster(pool.filter((p) => !me?.some((x) => x.id === p.id)), weights.filter((_, i) => !me?.some((x) => x.id === pool[i]!.id)), rnd);
          if (!me || !them) continue;
          studied += 1;
          variants.forEach((v, vi) => {
            const withSd = (ps: typeof me) => ps.map((p) => ({ ...p, sd: v.flatRatio !== undefined ? v.flatRatio * p.perGame : p.ownSd }));
            const odds = matchupOdds({ ruleset, teamGames, dates: [day.gameDate, nextDate], me: withSd(me), them: withSd(them), draws, seed: 1000 + di * 100 + k, sdScale: v.sdScale, shock: v.shock });
            const realized = (side: typeof odds.me) => side.days.reduce((s, d) => s + d.starters.reduce((t, x) => t + ((d.date === day.gameDate ? ptsToday : ptsNext).get(x.id) ?? 0), 0), 0);
            const myReal = realized(odds.me);
            const theirReal = realized(odds.them);
            const won = myReal > theirReal ? 1 : myReal === theirReal ? 0.5 : 0;
            const a = acc[vi]!;
            a.n += 1;
            a.brier += (odds.pWin - won) ** 2;
            if (myReal >= odds.me.p10 && myReal <= odds.me.p90) a.covered += 1;
            a.ae += Math.abs(odds.me.expected - myReal);
            const b = a.calib[Math.min(9, Math.floor(odds.pWin * 10))]!;
            b.n += 1;
            b.predicted += odds.pWin;
            b.actual += won;
          });
        }
      }
      void next;
    }
    // Fold the day.
    for (const r of day.rows) {
      const pts = scoredPoints(r); // throws without prescore (audit BUG-230)
      states.set(r.athleteId, stepState(states.get(r.athleteId) ?? emptyState(), r, pts, params));
      if (!r.dnp && (r.stats.min ?? 0) > 0) {
        const sd = sds.get(r.athleteId) ?? { w: 0, s1: 0, s2: 0, n: 0 };
        sd.w = sd.w * dSd + 1;
        sd.s1 = sd.s1 * dSd + pts;
        sd.s2 = sd.s2 * dSd + pts * pts;
        sd.n += 1;
        sds.set(r.athleteId, sd);
      }
    }
  });
  return variants.map((v, i) => {
    const a = acc[i]!;
    return { name: v.name, matchups: a.n, brier: a.n ? a.brier / a.n : NaN, coverage: a.n ? a.covered / a.n : NaN, maeTotal: a.n ? a.ae / a.n : NaN, calibration: a.calib.map((b) => ({ ...b, predicted: b.n ? b.predicted / b.n : NaN, actual: b.n ? b.actual / b.n : NaN })) };
  });
}

export interface PlayShareResult {
  name: string;
  n: number;
  mse: number;
  /** Players whose live A1 rate is above 0.8. */
  reliableN: number;
  reliableMse: number;
  bias: number;
}

/** Study B: realized played share over the next `horizon` team games vs the candidate rules. */
export function playShareStudy(days: readonly NbaDay[], fit: NbaFit, test: readonly number[], horizon = 20, final?: FinalHoldout): PlayShareResult[] {
  guardHoldout(test, { final }); // the holdout only in its final run (audit BUG-186)
  const league = fit.params.league;
  const rule = (games: number, shrink: number) => (flags: readonly boolean[]) => appearanceRate(flags, { ...fit.params, appearance: { games, shrinkGames: shrink } });
  const p1 = rule(3, 1);
  const p3 = rule(20, 1);
  const candidates: Array<{ name: string; f: (flags: readonly boolean[]) => number }> = [
    { name: "P1 live A1 (3 games)", f: p1 },
    { name: "P2 10-game share", f: rule(10, 1) },
    { name: "P3 20-game share", f: p3 },
    { name: "P4 league rate", f: () => league.playRate },
    { name: "P5 half P1 + half P3", f: (fl) => 0.5 * p1(fl) + 0.5 * p3(fl) },
  ];
  // The target: the played share over the team's next `horizon` scheduled games of the season (audit BUG-009).
  const index = futureIndex(days);
  const acc = candidates.map(() => ({ n: 0, se: 0, bias: 0, rn: 0, rse: 0 }));
  for (const d of days) {
    if (!test.includes(d.season)) continue;
    for (const s of d.samples) {
      const target = futurePlayedShare(index, s.athleteId, s.team, d.season, d.gameDate, horizon); // includes tonight
      if (target === undefined) continue;
      const reliable = p1(s.appearances) > 0.8;
      candidates.forEach((c, i) => {
        const pred = c.f(s.appearances);
        const a = acc[i]!;
        a.n += 1;
        a.se += (pred - target) ** 2;
        a.bias += pred - target;
        if (reliable) {
          a.rn += 1;
          a.rse += (pred - target) ** 2;
        }
      });
    }
  }
  return candidates.map((c, i) => ({ name: c.name, n: acc[i]!.n, mse: acc[i]!.se / acc[i]!.n, bias: acc[i]!.bias / acc[i]!.n, reliableN: acc[i]!.rn, reliableMse: acc[i]!.rn ? acc[i]!.rse / acc[i]!.rn : NaN }));
}

export interface ReturnStudyRow {
  bucket: string;
  n: number;
  realized: number;
  a1: number;
}

/** Study C: realized play rate on the first (second, third) game back after an absence of `absence`+ team games, by absence length. */
export function returnStudy(days: readonly NbaDay[], fit: NbaFit, test: readonly number[], absence = 5, final?: FinalHoldout): ReturnStudyRow[] {
  guardHoldout(test, { final }); // the holdout only in its final run (audit BUG-186)
  const acc = new Map<string, { n: number; played: number; a1: number }>();
  const add = (bucket: string, played: boolean, a1: number) => {
    const a = acc.get(bucket) ?? { n: 0, played: 0, a1: 0 };
    a.n += 1;
    a.played += played ? 1 : 0;
    a.a1 += a1;
    acc.set(bucket, a);
  };
  for (const d of days) {
    if (!test.includes(d.season)) continue;
    for (const s of d.samples) {
      const run = returnRun(s.appearances, absence, 2);
      if (run === undefined) continue;
      const a1 = appearanceRate(s.appearances, fit.params);
      if (run === 0) {
        let gap = 0;
        for (let i = s.appearances.length - 1; i >= 0 && !s.appearances[i]; i--) gap += 1;
        add(gap >= 20 ? "first game back, absent 20+" : gap >= 10 ? "first game back, absent 10-19" : "first game back, absent 5-9", s.played, a1);
        add("first game back, all", s.played, a1);
      } else add(run === 1 ? "second game back" : "third game back", s.played, a1);
    }
  }
  const order = ["first game back, all", "first game back, absent 5-9", "first game back, absent 10-19", "first game back, absent 20+", "second game back", "third game back"];
  return order.filter((b) => acc.has(b)).map((b) => ({ bucket: b, n: acc.get(b)!.n, realized: acc.get(b)!.played / acc.get(b)!.n, a1: acc.get(b)!.a1 / acc.get(b)!.n }));
}
