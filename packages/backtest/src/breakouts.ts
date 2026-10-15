/**
 * The breakout-alert study (docs/MODEL.md → "D. Breakout and vacated-volume alerts"): walk-forward over
 * weeks 4-16 of each test season, alerts for week W read facts ≤ W−1 (snap counts attached), the injury
 * report and the NFL roster status at W; the outcome is the residual against the shipped model's (M3)
 * forecast, fitted on the seasons before, per game over W..W+2; controls are same-position players
 * ranked within 10 spots at W with no alert at W or the two weeks before. Lift = alerted mean residual
 * minus the matched control mean, with a block bootstrap over season-weeks. Volume is counted before and
 * after the snap floor and the mine-or-unrostered filter on the harness's synthetic rosters.
 */
import { injuriesByPlayer, reserveKind } from "@fa/ingest";
import type { FantasyPosition } from "@fa/players";
import { type BreakoutAlert, type BreakoutRule, type BreakoutsFit, type UsageShare, breakoutAlerts, usageShares } from "@fa/planner";
import { scoreStatLine } from "@fa/scoring";
import { type Loaded, type SeasonData } from "./load";
import { type CurrentModelRow, currentModelRows } from "./run";

const SKILL: FantasyPosition[] = ["RB", "WR", "TE"];
const RULES: BreakoutRule[] = ["target", "carry", "snap", "expectedTd", "vacated"];
const POOL: Record<FantasyPosition, number> = { QB: 24, RB: 60, WR: 72, TE: 24, K: 24, DEF: 24 };
const TEAMS = 12;
const RANK_WINDOW = 10;
const HORIZON = 3;
/** Lead-share subsets reported beside D6 (R2). */
const LEAD_SHARE_STEPS = [0.4, 0.5];

interface Sample {
  season: number;
  week: number;
  id: string;
  position: FantasyPosition;
  rank: number;
  /** Residual (actual − M3 mean) per game offset 0..2, where the player had a forecast that week. */
  residuals: Array<number | undefined>;
  /** Mean residual over the games present. */
  residual: number;
  actual0: number;
  mean0: number;
  rankNext?: number;
  /** Rules that fired at W under the floor configuration (the shipped one), and whether any alert fired in W−1 or W−2. */
  rules: Set<BreakoutRule>;
  recentAlert: boolean;
  /** Rules that fired at W with the snap floor off (for D8). */
  rulesNoFloor: Set<BreakoutRule>;
  /** Rules that fired at W under the two-games-running variant (D7). */
  rulesPersist: Set<BreakoutRule>;
  /** Vacated-volume details when that rule fired (D6). */
  vacated?: { leadPriorAvg: number; ownPriorAvg: number; gainW: number; bound: number; leadShare: number };
}

interface Pair {
  season: number;
  week: number;
  diff: number;
  /** Per-game lift (alerted residual − control mean), where both sides had a game. */
  byGame: Array<number | undefined>;
  diff0?: number;
  hit: boolean;
  controlHit: number;
  rankChange?: number;
  controlRankChange?: number;
  controls: number;
}

export interface RuleResult {
  rule: string;
  /** Alerted player-weeks (all ranked, before any roster filter), and those with at least one control. */
  alerts: number;
  pairs: number;
  alertedResidual: number;
  controlResidual: number;
  lift: number;
  ci90: [number, number];
  /** Lift per game offset (W, W+1, W+2) and the share of the three-game total in the first game. */
  liftByGame: [number, number, number];
  firstGameShare: number;
  hitRate: number;
  controlHitRate: number;
  /** Median rank improvement W → W+1 (positive = better rank) for alerted players and their controls. */
  medianRankGain: number;
  controlMedianRankGain: number;
  perSeason: Record<string, { alerts: number; pairs: number; lift: number }>;
}

export interface BreakoutStudyReport {
  thresholds: BreakoutsFit;
  trainFrom: number;
  seasons: number[];
  weeks: [number, number];
  rankWindow: number;
  samples: number;
  rules: Record<string, RuleResult>;
  /** Alerts per week: all ranked RB/WR/TE before the snap floor; after it; after the mine-or-unrostered filter; shown (limit 6). */
  volume: Record<string, { beforeFloor: number; afterFloor: number; afterRoster: number; shown: number; weeks: number; perSeason: Record<string, { beforeFloor: number; afterFloor: number; afterRoster: number }> }>;
  d6: { pairs: number; metBound: number; meanGain: number; meanBound: number; liftWeekW: number; ci90WeekW: [number, number]; perSeason: Record<string, { pairs: number; metBound: number; liftWeekW: number }> };
  /** D6 restricted to leads with a prior carry share of at least the key (reported, never gated: MODEL.md → D → the Oct 15 follow-up's R2). */
  d6ByLeadShare: Record<string, { alerts: number; withControl: number; metBound: number; liftWeekW: number; ci90WeekW: [number, number] }>;
  d7: { target: { alerts: number; alertsPersist: number; lift: number; liftPersist: number; ci90Persist: [number, number] }; carry: { alerts: number; alertsPersist: number; lift: number; liftPersist: number; ci90Persist: [number, number] } };
  d8: { alertsNoFloor: number; alertsFloor: number; removedShare: number; liftNoFloor: number; liftFloor: number };
  verdicts: Record<string, { pass: boolean; detail: string }>;
}

const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const median = (xs: readonly number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return Math.round(100 * (s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2)) / 100;
};

/** Deterministic PRNG (mulberry32), the harness's. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The harness's synthetic league for one week: top-ranked players at each position dealt into 12 rosters (same seed as `runBacktest`'s regret). */
function syntheticRosters(season: number, week: number, rows: CurrentModelRow[]): Map<number, Array<{ id: string }>> {
  const rand = rng(season * 100 + week);
  const rosters: Array<Array<{ id: string }>> = Array.from({ length: TEAMS }, () => []);
  for (const pos of ["QB", "RB", "WR", "TE", "K", "DEF"] as FantasyPosition[]) {
    const pool = rows.filter((s) => s.position === pos).sort((a, b) => a.rank - b.rank).slice(0, POOL[pos]);
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [pool[i], pool[j]] = [pool[j]!, pool[i]!];
    }
    pool.forEach((p, i) => rosters[i % TEAMS]!.push({ id: p.id }));
  }
  return new Map(rosters.map((r, i) => [i, r]));
}

/** 90% block-bootstrap interval of the mean of `values` grouped by `block` (season-week), 2000 resamples. */
export function blockBootstrap(values: readonly number[], blocks: readonly string[], seed = 12345): [number, number] {
  const byBlock = new Map<string, number[]>();
  values.forEach((v, i) => {
    const k = blocks[i]!;
    if (!byBlock.has(k)) byBlock.set(k, []);
    byBlock.get(k)!.push(v);
  });
  const groups = [...byBlock.values()];
  if (!groups.length) return [0, 0];
  const rand = rng(seed);
  const boots: number[] = [];
  for (let b = 0; b < 2000; b++) {
    let t = 0, n = 0;
    for (let i = 0; i < groups.length; i++) {
      const g = groups[Math.floor(rand() * groups.length)]!;
      for (const v of g) { t += v; n++; }
    }
    boots.push(t / Math.max(1, n));
  }
  boots.sort((a, b) => a - b);
  return [boots[Math.floor(0.05 * boots.length)]!, boots[Math.floor(0.95 * boots.length)]!];
}

function ruleSet(alerts: readonly BreakoutAlert[]): Map<string, Set<BreakoutRule>> {
  const m = new Map<string, Set<BreakoutRule>>();
  for (const a of alerts) {
    if (!m.has(a.id)) m.set(a.id, new Set());
    for (const r of a.rules) m.get(a.id)!.add(r);
  }
  return m;
}

export function evaluateBreakouts(data: Loaded, testSeasons: number[], thresholds: BreakoutsFit, opts: { weeks?: [number, number]; log?: (s: string) => void } = {}): BreakoutStudyReport {
  const [wFrom, wTo] = opts.weeks ?? [4, 16];
  const log = opts.log ?? (() => {});
  const samples: Sample[] = [];
  const volume: BreakoutStudyReport["volume"] = {};
  const volRows: Array<{ season: number; week: number; beforeFloor: number; afterFloor: number; afterRoster: number; shown: number }> = [];
  const noFloor: BreakoutsFit = { ...thresholds, minSnapShare: null };
  const persist: BreakoutsFit = { ...thresholds, persistenceWeeks: 2 };

  for (const S of testSeasons) {
    const s = data.seasons.get(S);
    if (!s) throw new Error(`Season ${S} is not loaded`);
    const t0 = Date.now();
    const m3 = currentModelRows(data, S);
    const byWeek = new Map<number, Map<string, CurrentModelRow>>();
    for (const r of m3) {
      if (!byWeek.has(r.week)) byWeek.set(r.week, new Map());
      byWeek.get(r.week)!.set(r.id, r);
    }
    const shares = usageShares(s.facts, s.expected);
    const pointsOf = pointsIndex(s, data);
    // Alerts per week under each configuration (all ranked skill players: no roster filter, no limit).
    const alertsAt = new Map<number, Map<string, Set<BreakoutRule>>>();
    const alertsNoFloorAt = new Map<number, BreakoutAlert[]>();
    const alertsPersistAt = new Map<number, Map<string, Set<BreakoutRule>>>();
    const vacatedAt = new Map<number, BreakoutAlert[]>();
    const weeks = s.weeks.filter((w) => w >= wFrom - 2 && w <= wTo);
    for (const w of weeks) {
      const injuries = statusMap(s, w);
      const reserve = reserveSet(s, w);
      const common = { week: w, shares, rosters: new Map<number, Array<{ id: string }>>(), mine: 0, injuries, reserve, includeOtherTeams: true };
      const full = breakoutAlerts({ ...common, thresholds });
      alertsAt.set(w, ruleSet(full));
      vacatedAt.set(w, full.filter((a) => a.rule === "vacated"));
      alertsNoFloorAt.set(w, breakoutAlerts({ ...common, thresholds: noFloor }));
      alertsPersistAt.set(w, ruleSet(breakoutAlerts({ ...common, thresholds: persist })));
    }
    let n = 0;
    for (const w of s.weeks) {
      if (w < wFrom || w > wTo) continue;
      const rows = byWeek.get(w);
      if (!rows) continue;
      const rankedSkill = [...rows.values()].filter((r) => SKILL.includes(r.position));
      const rankedIds = new Set(rankedSkill.map((r) => r.id));
      // Volume: before the floor, after it, after the roster filter on the synthetic rosters, and shown (limit 6).
      const rosters = syntheticRosters(S, w, m3.filter((r) => r.week === w));
      const injuries = statusMap(s, w);
      const reserve = reserveSet(s, w);
      const onlyRanked = (as: readonly BreakoutAlert[]) => as.filter((a) => rankedIds.has(a.id));
      const beforeFloor = onlyRanked(alertsNoFloorAt.get(w) ?? []).length;
      const afterFloorAlerts = onlyRanked(breakoutAlerts({ week: w, shares, rosters, mine: 0, injuries, reserve, thresholds, includeOtherTeams: true }));
      const afterRosterAlerts = onlyRanked(breakoutAlerts({ week: w, shares, rosters, mine: 0, injuries, reserve, thresholds }));
      volRows.push({ season: S, week: w, beforeFloor, afterFloor: afterFloorAlerts.length, afterRoster: afterRosterAlerts.length, shown: Math.min(6, afterRosterAlerts.length) });
      const atW = alertsAt.get(w) ?? new Map();
      const recent = new Set<string>([...(alertsAt.get(w - 1)?.keys() ?? []), ...(alertsAt.get(w - 2)?.keys() ?? [])]);
      const vacated = new Map((vacatedAt.get(w) ?? []).map((a) => [a.id, a]));
      for (const r of rankedSkill) {
        const residuals: Array<number | undefined> = [];
        for (let k = 0; k < HORIZON; k++) {
          const row = byWeek.get(w + k)?.get(r.id);
          residuals.push(row ? row.actual - row.mean : undefined);
        }
        const present = residuals.filter((x): x is number => x !== undefined);
        const sample: Sample = {
          season: S, week: w, id: r.id, position: r.position, rank: r.rank, residuals, residual: mean(present), actual0: r.actual, mean0: r.mean,
          rankNext: byWeek.get(w + 1)?.get(r.id)?.rank,
          rules: atW.get(r.id) ?? new Set(), recentAlert: recent.has(r.id),
          rulesNoFloor: ruleSet(alertsNoFloorAt.get(w) ?? []).get(r.id) ?? new Set(),
          rulesPersist: alertsPersistAt.get(w)?.get(r.id) ?? new Set(),
        };
        const v = vacated.get(r.id);
        if (v?.lead) {
          const leadPriorAvg = pointsOf(v.lead.id, w - thresholds.priorWeeks, w - 1);
          const ownPriorAvg = pointsOf(r.id, w - thresholds.priorWeeks, w - 1);
          sample.vacated = { leadPriorAvg, ownPriorAvg, gainW: r.actual - ownPriorAvg, bound: 0.25 * leadPriorAvg, leadShare: v.lead.share };
        }
        samples.push(sample);
        n++;
      }
    }
    log(`season ${S}: ${n} ranked RB/WR/TE player-weeks in weeks ${wFrom}-${wTo} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  }

  // Controls and lifts per rule.
  const byWeekSamples = new Map<string, Sample[]>();
  for (const x of samples) {
    const k = `${x.season}|${x.week}`;
    if (!byWeekSamples.has(k)) byWeekSamples.set(k, []);
    byWeekSamples.get(k)!.push(x);
  }
  const controlsFor = (x: Sample) => (byWeekSamples.get(`${x.season}|${x.week}`) ?? []).filter((c) => c.id !== x.id && c.position === x.position && Math.abs(c.rank - x.rank) <= RANK_WINDOW && c.rules.size === 0 && !c.recentAlert);
  const pairsFor = (flag: (x: Sample) => boolean): Pair[] => {
    const out: Pair[] = [];
    for (const x of samples) {
      if (!flag(x)) continue;
      const cs = controlsFor(x);
      if (!cs.length) continue;
      const byGame: Array<number | undefined> = [];
      for (let k = 0; k < HORIZON; k++) {
        const mine = x.residuals[k];
        const theirs = cs.map((c) => c.residuals[k]).filter((v): v is number => v !== undefined);
        byGame.push(mine !== undefined && theirs.length ? mine - mean(theirs) : undefined);
      }
      const rankChange = x.rankNext !== undefined ? x.rank - x.rankNext : undefined;
      const cRank = cs.filter((c) => c.rankNext !== undefined).map((c) => c.rank - c.rankNext!);
      out.push({
        season: x.season, week: x.week, diff: x.residual - mean(cs.map((c) => c.residual)), byGame, diff0: byGame[0],
        hit: x.actual0 > x.mean0, controlHit: mean(cs.map((c) => (c.actual0 > c.mean0 ? 1 : 0))),
        rankChange, controlRankChange: cRank.length ? median(cRank) : undefined, controls: cs.length,
      });
    }
    return out;
  };
  const summarize = (name: string, flag: (x: Sample) => boolean): RuleResult => {
    const alerted = samples.filter(flag);
    const pairs = pairsFor(flag);
    const liftByGame = [0, 1, 2].map((k) => mean(pairs.map((p) => p.byGame[k]).filter((v): v is number => v !== undefined))) as [number, number, number];
    const total = liftByGame.reduce((a, b) => a + b, 0);
    const perSeason: RuleResult["perSeason"] = {};
    for (const S of testSeasons) {
      const ps = pairs.filter((p) => p.season === S);
      perSeason[S] = { alerts: alerted.filter((x) => x.season === S).length, pairs: ps.length, lift: mean(ps.map((p) => p.diff)) };
    }
    const alertedControls = alerted.map((x) => controlsFor(x)).flat();
    return {
      rule: name, alerts: alerted.length, pairs: pairs.length,
      alertedResidual: mean(alerted.map((x) => x.residual)), controlResidual: mean(alertedControls.map((c) => c.residual)),
      lift: mean(pairs.map((p) => p.diff)), ci90: blockBootstrap(pairs.map((p) => p.diff), pairs.map((p) => `${p.season}|${p.week}`)),
      liftByGame, firstGameShare: total !== 0 ? liftByGame[0] / total : 0,
      hitRate: mean(pairs.map((p) => (p.hit ? 1 : 0))), controlHitRate: mean(pairs.map((p) => p.controlHit)),
      medianRankGain: median(pairs.map((p) => p.rankChange).filter((v): v is number => v !== undefined)),
      controlMedianRankGain: median(pairs.map((p) => p.controlRankChange).filter((v): v is number => v !== undefined)),
      perSeason,
    };
  };
  const rules: BreakoutStudyReport["rules"] = {};
  for (const r of RULES) rules[r] = summarize(r, (x) => x.rules.has(r));
  rules["expectedTd-alone"] = summarize("expectedTd-alone", (x) => x.rules.size === 1 && x.rules.has("expectedTd"));
  rules["any-usage"] = summarize("any-usage", (x) => [...x.rules].some((r) => r !== "vacated"));
  rules["target-or-carry"] = summarize("target-or-carry", (x) => x.rules.has("target") || x.rules.has("carry"));
  rules["any"] = summarize("any", (x) => x.rules.size > 0);
  // D7: two games running (its own alert set; controls stay the shipped configuration's).
  const persistTarget = summarize("target-2wk", (x) => x.rulesPersist.has("target"));
  const persistCarry = summarize("carry-2wk", (x) => x.rulesPersist.has("carry"));
  rules["target-2wk"] = persistTarget;
  rules["carry-2wk"] = persistCarry;
  // D8: the snap rule without the floor.
  const snapNoFloor = summarize("snap-nofloor", (x) => x.rulesNoFloor.has("snap"));
  rules["snap-nofloor"] = snapNoFloor;

  // Volume.
  const volAll = { beforeFloor: mean(volRows.map((v) => v.beforeFloor)), afterFloor: mean(volRows.map((v) => v.afterFloor)), afterRoster: mean(volRows.map((v) => v.afterRoster)), shown: mean(volRows.map((v) => v.shown)), weeks: volRows.length, perSeason: {} as Record<string, { beforeFloor: number; afterFloor: number; afterRoster: number }> };
  for (const S of testSeasons) {
    const vs = volRows.filter((v) => v.season === S);
    volAll.perSeason[S] = { beforeFloor: mean(vs.map((v) => v.beforeFloor)), afterFloor: mean(vs.map((v) => v.afterFloor)), afterRoster: mean(vs.map((v) => v.afterRoster)) };
  }
  volume["RB/WR/TE"] = volAll;
  const afterRosterMin = Math.min(...volRows.map((v) => v.afterRoster));
  const afterRosterMax = Math.max(...volRows.map((v) => v.afterRoster));

  // D6.
  const vac = samples.filter((x) => x.vacated);
  const vacPairs = pairsFor((x) => !!x.vacated).filter((p) => p.diff0 !== undefined);
  const d6: BreakoutStudyReport["d6"] = {
    pairs: vac.length, metBound: mean(vac.map((x) => (x.vacated!.gainW >= x.vacated!.bound ? 1 : 0))), meanGain: mean(vac.map((x) => x.vacated!.gainW)), meanBound: mean(vac.map((x) => x.vacated!.bound)),
    liftWeekW: mean(vacPairs.map((p) => p.diff0!)), ci90WeekW: blockBootstrap(vacPairs.map((p) => p.diff0!), vacPairs.map((p) => `${p.season}|${p.week}`)), perSeason: {},
  };
  for (const S of testSeasons) {
    const vs = vac.filter((x) => x.season === S);
    const ps = vacPairs.filter((p) => p.season === S);
    d6.perSeason[S] = { pairs: vs.length, metBound: mean(vs.map((x) => (x.vacated!.gainW >= x.vacated!.bound ? 1 : 0))), liftWeekW: mean(ps.map((p) => p.diff0!)) };
  }

  // R2: the same alerts and controls, leads with a larger prior share only.
  const d6ByLeadShare: BreakoutStudyReport["d6ByLeadShare"] = {};
  for (const min of LEAD_SHARE_STEPS) {
    const flag = (x: Sample) => !!x.vacated && x.vacated.leadShare >= min;
    const vs = samples.filter(flag);
    const ps = pairsFor(flag).filter((p) => p.diff0 !== undefined);
    d6ByLeadShare[min.toFixed(2)] = {
      alerts: vs.length, withControl: ps.length, metBound: mean(vs.map((x) => (x.vacated!.gainW >= x.vacated!.bound ? 1 : 0))),
      liftWeekW: mean(ps.map((p) => p.diff0!)), ci90WeekW: blockBootstrap(ps.map((p) => p.diff0!), ps.map((p) => `${p.season}|${p.week}`)),
    };
  }

  const d7: BreakoutStudyReport["d7"] = {
    target: { alerts: rules.target!.alerts, alertsPersist: persistTarget.alerts, lift: rules.target!.lift, liftPersist: persistTarget.lift, ci90Persist: persistTarget.ci90 },
    carry: { alerts: rules.carry!.alerts, alertsPersist: persistCarry.alerts, lift: rules.carry!.lift, liftPersist: persistCarry.lift, ci90Persist: persistCarry.ci90 },
  };
  const d8: BreakoutStudyReport["d8"] = {
    alertsNoFloor: snapNoFloor.alerts, alertsFloor: rules.snap!.alerts, removedShare: snapNoFloor.alerts ? 1 - rules.snap!.alerts / snapNoFloor.alerts : 0, liftNoFloor: snapNoFloor.lift, liftFloor: rules.snap!.lift,
  };

  const f = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(2)}`;
  const ci = (c: [number, number]) => `[${f(c[0])}, ${f(c[1])}]`;
  const gate = (r: RuleResult, bound: number) => r.lift >= bound && r.ci90[0] > 0;
  const verdicts: BreakoutStudyReport["verdicts"] = {
    D1: { pass: volAll.afterRoster >= 4 && volAll.afterRoster <= 12, detail: `${volAll.afterRoster.toFixed(1)} alerts a week after the floor and the roster filter (range ${afterRosterMin}-${afterRosterMax}; ${volAll.beforeFloor.toFixed(1)} before the floor, ${volAll.afterFloor.toFixed(1)} after it; shown ${volAll.shown.toFixed(1)}); bound 4-12` },
    D2: { pass: gate(rules.target!, 1.0), detail: `target lift ${f(rules.target!.lift)} ${ci(rules.target!.ci90)} over ${rules.target!.pairs} pairs; bound ≥ +1.0 with the interval above zero` },
    D3: { pass: gate(rules.carry!, 1.5), detail: `carry lift ${f(rules.carry!.lift)} ${ci(rules.carry!.ci90)} over ${rules.carry!.pairs} pairs; bound ≥ +1.5 with the interval above zero` },
    D4: { pass: Math.abs(rules["expectedTd-alone"]!.lift) <= 0.5, detail: `expected-TD-alone lift ${f(rules["expectedTd-alone"]!.lift)} ${ci(rules["expectedTd-alone"]!.ci90)} over ${rules["expectedTd-alone"]!.pairs} pairs (within ±0.5 of controls = the expected failure); the rule's own gate (≥ +1.0, interval above zero) ${gate(rules.expectedTd!, 1.0) ? "passes" : "fails"}: expectedTd lift ${f(rules.expectedTd!.lift)} ${ci(rules.expectedTd!.ci90)} over ${rules.expectedTd!.pairs} pairs` },
    D5: { pass: rules["target-or-carry"]!.medianRankGain >= 5 && rules["target-or-carry"]!.controlMedianRankGain <= 1 && rules["target-or-carry"]!.firstGameShare >= 0.6, detail: `target-or-carry alerts: median rank gain W→W+1 ${rules["target-or-carry"]!.medianRankGain.toFixed(1)} (controls ${rules["target-or-carry"]!.controlMedianRankGain.toFixed(1)}); lift by game ${rules["target-or-carry"]!.liftByGame.map(f).join(" / ")}, first-game share ${(100 * rules["target-or-carry"]!.firstGameShare).toFixed(0)}%; bounds ≥ 5 (controls ≤ 1) and ≥ 60%` },
    D6: { pass: d6.pairs >= 100 && d6.metBound >= 0.5 && d6.liftWeekW >= 2.0 && d6.ci90WeekW[0] > 0, detail: `${d6.pairs} lead-out pairs; ${(100 * d6.metBound).toFixed(0)}% scored ≥ 0.25 × the lead's prior average above their own (mean gain ${f(d6.meanGain)} vs mean bound ${f(d6.meanBound)}); week-W lift vs control ${f(d6.liftWeekW)} ${ci(d6.ci90WeekW)}; bounds ≥ 100 pairs, ≥ 50% meeting the 0.25 × lead bound, ≥ +2.0 with the interval above zero` },
    D7: { pass: ["target", "carry"].every((r) => { const d = d7[r as "target" | "carry"]; return d.alerts > 0 && d.alertsPersist / d.alerts <= 0.5 && d.liftPersist - d.lift >= 0.5; }), detail: `two games running: target ${d7.target.alerts} → ${d7.target.alertsPersist} alerts, lift ${f(d7.target.lift)} → ${f(d7.target.liftPersist)} ${ci(d7.target.ci90Persist)}; carry ${d7.carry.alerts} → ${d7.carry.alertsPersist}, lift ${f(d7.carry.lift)} → ${f(d7.carry.liftPersist)} ${ci(d7.carry.ci90Persist)}; bounds volume cut ≥ 50% and lift up ≥ +0.5` },
    D8: { pass: gate(rules.snap!, 1.0) && d8.removedShare >= 0.3 && d8.liftNoFloor - d8.liftFloor < 0.2, detail: `snap lift ${f(rules.snap!.lift)} ${ci(rules.snap!.ci90)} over ${rules.snap!.pairs} pairs (bound ≥ +1.0, interval above zero); the floor removes ${(100 * d8.removedShare).toFixed(0)}% of snap alerts (${d8.alertsNoFloor} → ${d8.alertsFloor}) and moves the lift ${f(d8.liftNoFloor)} → ${f(d8.liftFloor)} (bounds ≥ 30% removed, lift lower by < 0.2)` },
  };
  return { thresholds, trainFrom: Math.min(...[...data.seasons.keys()]), seasons: testSeasons, weeks: [wFrom, wTo], rankWindow: RANK_WINDOW, samples: samples.length, rules, volume, d6, d6ByLeadShare, d7, d8, verdicts };
}

function statusMap(s: SeasonData, w: number): Map<string, { status: string }> {
  const m = new Map<string, { status: string }>();
  for (const [id, r] of injuriesByPlayer(s.injuries, s.season, w)) m.set(id, { status: r.status });
  return m;
}
function reserveSet(s: SeasonData, w: number): Set<string> {
  const out = new Set<string>();
  for (const [id, r] of s.rosters.get(w) ?? []) if (reserveKind(r)) out.add(id);
  return out;
}
/** Mean points per game played between two weeks (inclusive) under the league's rules, 0 when none. */
function pointsIndex(s: SeasonData, data: Loaded) {
  return (id: string, from: number, to: number) => {
    const games = (s.byPlayer.get(id) ?? []).filter((f) => f.week >= from && f.week <= to && f.played);
    return games.length ? mean(games.map((f) => scoreStatLine(data.ruleset, f.position, f.stats).total)) : 0;
  };
}

export function describeBreakoutStudy(r: BreakoutStudyReport): string {
  const f = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(2)}`;
  const lines = [`Breakout study · thresholds ${r.thresholds.version} · test ${r.seasons.join(", ")} · weeks ${r.weeks[0]}-${r.weeks[1]} · ${r.samples} ranked RB/WR/TE player-weeks`];
  lines.push(`${"rule".padEnd(16)} ${"alerts".padStart(6)} ${"pairs".padStart(6)} ${"lift".padStart(7)} ${"ci90".padStart(16)} ${"byGame".padStart(20)} ${"hit".padStart(5)} ${"ctlHit".padStart(6)} ${"rank+".padStart(6)} ${"ctl".padStart(5)}  per season`);
  for (const k of Object.keys(r.rules)) {
    const x = r.rules[k]!;
    lines.push(`${k.padEnd(16)} ${String(x.alerts).padStart(6)} ${String(x.pairs).padStart(6)} ${f(x.lift).padStart(7)} ${`[${f(x.ci90[0])}, ${f(x.ci90[1])}]`.padStart(16)} ${x.liftByGame.map(f).join("/").padStart(20)} ${(100 * x.hitRate).toFixed(0).padStart(4)}% ${(100 * x.controlHitRate).toFixed(0).padStart(5)}% ${x.medianRankGain.toFixed(1).padStart(6)} ${x.controlMedianRankGain.toFixed(1).padStart(5)}  ${Object.entries(x.perSeason).map(([s, v]) => `${s}: ${v.pairs} ${f(v.lift)}`).join(" · ")}`);
  }
  const v = r.volume["RB/WR/TE"]!;
  lines.push(`Volume per week: ${v.beforeFloor.toFixed(1)} before the snap floor, ${v.afterFloor.toFixed(1)} after it, ${v.afterRoster.toFixed(1)} after the roster filter, ${v.shown.toFixed(1)} shown · ${Object.entries(v.perSeason).map(([s, x]) => `${s}: ${x.beforeFloor.toFixed(1)}/${x.afterFloor.toFixed(1)}/${x.afterRoster.toFixed(1)}`).join(" · ")}`);
  lines.push(`D6 per season: ${Object.entries(r.d6.perSeason).map(([s, x]) => `${s}: ${x.pairs} alerts, ${(100 * x.metBound).toFixed(0)}% met, ${f(x.liftWeekW)}`).join(" · ")}`);
  for (const [k, x] of Object.entries(r.d6ByLeadShare ?? {})) lines.push(`D6 lead share ≥ ${k} (reported, not gated): ${x.alerts} alerts (${x.withControl} with a control), ${(100 * x.metBound).toFixed(0)}% met the bound, week-W lift ${f(x.liftWeekW)} [${f(x.ci90WeekW[0])}, ${f(x.ci90WeekW[1])}]`);
  for (const [k, x] of Object.entries(r.verdicts)) lines.push(`${k} ${x.pass ? "PASS" : "FAIL"}: ${x.detail}`);
  return lines.join("\n");
}
