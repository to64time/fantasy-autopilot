/**
 * Dynasty value for NBA players (docs/NBA-DYNASTY.md): a player's Fantrax points in each later season, scaled to an
 * 82-game season, from his last three seasons and his age (the aging curve), and a rookie's or a draft pick's from
 * the draft slot (the slot curve). The fit is `fixtures/models/nba-dynasty-v1.json`, written by
 * `pnpm backtest:nba:dynasty --write-fit`; the rules it may hold are the study's candidates, so the backtest and the
 * live grade share these functions.
 */

import type { NbaPlayerGame } from "@fa/ingest";
import type { Ruleset } from "@fa/rules";
import { scoreStatLine } from "@fa/scoring";

/** B0 persistence, B1 regression without age, A1 / A2 with age (A2 adds the per-game rate). */
export type AgingRule = "B0" | "B1" | "A1" | "A2";
/** Study C (docs/NBA-DYNASTY.md): the current season's first games. C1 blends this season's rate into last season's; C2 adds it as features. */
export type StartRule = "C1" | "C2";

/** A player's start to the current season after his team's first `n` regular-season games. */
export interface StartFeatures {
  /** Team games played so far (the checkpoint is chosen by it). */
  n: number;
  /** His games among them (minutes > 0). */
  g: number;
  /** 82 × points per game played so far; 0 when `g` = 0. */
  rate: number;
  /** `g / n`. */
  avail: number;
}

export interface StartCheckpoint {
  /** Team games the fit was made at (5, 10, 20, 41, 60). */
  n: number;
  horizons: AgingHorizon[];
}
export type DraftRule = "R0" | "S1";

/** A player's last three completed seasons (points scaled to 82 games; 0 = did not play) and his age in the last. */
export interface DynastyFeatures {
  /** `P_t`, `P_{t−1}`, `P_{t−2}`. */
  p0: number;
  p1: number;
  p2: number;
  /** 82 × points per game played in `t`; 0 when he did not play in `t`. */
  rate: number;
  /** Age on June 30 of season `t`'s end year. */
  age: number;
}

export interface AgingHorizon {
  /** Seasons ahead of the origin season. */
  k: number;
  coef: number[];
}

export interface DraftYear {
  /** Career year (1 = the rookie season). */
  y: number;
  /** S1: `c + b · exp(−λ (n − 1))` for overall pick `n`. */
  c: number;
  b: number;
  lambda: number;
  /** R0: the mean of each round. */
  round1: number;
  round2: number;
}

export interface DraftRoundValues {
  rule: "spread";
  years: Array<{ y: number; round1: number; round2: number; sixth: number }>;
  /** Where the typical roster came from (the league map it was read from). */
  rosters: string;
}

export interface DynastyFit {
  version: string;
  fittedAt: string;
  /** Kyle's window (Oct 27 2026): the current season and four more, each 0.9 of the one before. */
  window: { seasons: number; decay: number };
  aging: {
    rule: AgingRule;
    ageCenter: number;
    ageMin: number;
    ageMax: number;
    horizons: AgingHorizon[];
    /** A player with no game in the origin season who plays this season (docs/NBA-DYNASTY.md → A-2). */
    lostSeason?: "asIs" | "skip" | "skipAged";
    /**
     * Study C (Oct 28 2026): the current season's start moves the later seasons (k ≥ 2) once a team has played the
     * smallest shipped checkpoint's games; only the shipped checkpoints are here. Absent: the start changes nothing.
     */
    start?: { rule: StartRule; K?: number; checkpoints: StartCheckpoint[] };
  };
  draft: {
    rule: DraftRule;
    years: DraftYear[];
    /**
     * A pick whose slot is not known, by the spread of its round's outcomes (docs/BRAINSTORM-STUDY.md → B1, passed Nov 5
     * 2026; Kyle: "one number per round"): per career year, the value whose lineup gain on a typical league roster
     * (its 6th-best value `sixth`) equals the mean lineup gain of the round's real outcomes. Absent: the round's mean
     * slot value, as before.
     */
    round?: DraftRoundValues;
    /**
     * A team's own pick by its rank now (docs/BRAINSTORM-STUDY.md → B2, nba-dynasty-v1.3 firsts, v1.4 seconds, Kyle Nov
     * 5 2026): this season's and next season's picks × the ratio for the round and the original team's rank; read by `@fa/planner`
     * `pickRankRatio` (the same shape as its `PickRankRatios`). Absent: every pick at its round's value.
     */
    byRank?: { rule: "own-first-by-rank"; bucket: number; horizons: Array<{ k: number; round?: 1 | 2; ratios: number[] }>; source?: string };
  };
  /** Season length used to scale a season's points (82). */
  seasonGames: number;
  notes?: string[];
}

export const DYNASTY_AGE = { center: 27, min: 19, max: 39 } as const;

/** The regression's design row for a rule (B1: 4 terms; A1: 4 × (1, x, x²); A2: 5 × (1, x, x²)). */
export function agingDesign(rule: Exclude<AgingRule, "B0">, f: DynastyFeatures, age: { center: number; min: number; max: number } = DYNASTY_AGE): number[] {
  const base = [1, f.p0, f.p1, f.p2];
  if (rule === "B1") return base;
  const x = Math.min(age.max, Math.max(age.min, f.age)) - age.center;
  const terms = rule === "A2" ? [...base, f.rate] : base;
  return terms.flatMap((t) => [t, t * x, t * x * x]);
}

/** Expected points (82-game scale) `k` seasons after the origin season; never below 0. */
export function projectSeasonAhead(fit: DynastyFit, f: DynastyFeatures, k: number): number {
  const { aging } = fit;
  if (aging.rule === "B0") return Math.max(0, f.p0);
  const h = aging.horizons.find((x) => x.k === k) ?? aging.horizons[aging.horizons.length - 1];
  if (!h) return Math.max(0, f.p0);
  const row = agingDesign(aging.rule, f, { center: aging.ageCenter, min: aging.ageMin, max: aging.ageMax });
  return Math.max(0, row.reduce((s, v, i) => s + v * (h.coef[i] ?? 0), 0));
}

/** The design row of a start rule: C1 is A2's row with the blended rate; C2 is A2's row plus `R_N` and `A_N` × (1, x, x²). */
export function startDesign(rule: StartRule, f: DynastyFeatures, s: StartFeatures, age: { center: number; min: number; max: number } = DYNASTY_AGE, K = 20): number[] {
  if (rule === "C1") return agingDesign("A2", { ...f, rate: (s.g * s.rate + K * f.rate) / (s.g + K) }, age);
  const x = Math.min(age.max, Math.max(age.min, f.age)) - age.center;
  return [...agingDesign("A2", f, age), ...[s.rate, s.avail].flatMap((t) => [t, t * x, t * x * x])];
}

/** The largest shipped checkpoint at or under `n` team games; none below the smallest. */
export function startCheckpoint(fit: DynastyFit, n: number): StartCheckpoint | undefined {
  const cps = fit.aging.start?.checkpoints ?? [];
  return [...cps].filter((c) => c.n <= n).sort((a, b) => b.n - a.n)[0];
}

/**
 * `projectSeasonAhead` with the current season's start when the fit ships a checkpoint for it (k ≥ 2 only; a player with
 * no game yet keeps the curve's value). `used` says whether the start moved the number.
 */
export function projectSeasonAheadStart(fit: DynastyFit, f: DynastyFeatures, s: StartFeatures | undefined, k: number): { value: number; used: boolean; checkpoint?: number } {
  const base = { value: projectSeasonAhead(fit, f, k), used: false };
  const st = fit.aging.start;
  if (!st || !s || s.g < 1 || k < 2) return base;
  const cp = startCheckpoint(fit, s.n);
  const h = cp?.horizons.find((x) => x.k === k);
  if (!cp || !h) return base;
  const row = startDesign(st.rule, f, s, { center: fit.aging.ageCenter, min: fit.aging.ageMin, max: fit.aging.ageMax }, st.K ?? 20);
  return { value: Math.max(0, row.reduce((acc, v, i) => acc + v * (h.coef[i] ?? 0), 0)), used: true, checkpoint: cp.n };
}

/**
 * The season's start after each team's first `n` regular-season games: per team the first `n` game ids by date, then per
 * player his games (minutes > 0) and Fantrax points among them, for whichever team he played those games for. The study
 * and the live values share it. `teamGames` is each team's games played so far (all of them when the season has fewer
 * than `n`).
 */
export function seasonStartLines(games: readonly NbaPlayerGame[], ruleset: Ruleset, n: number): { players: Map<string, { g: number; points: number }>; teamGames: Map<string, number> } {
  const byTeam = new Map<string, Map<string, string>>(); // team -> gameId -> date
  for (const g of games) {
    if (g.seasonType !== 2 || !g.team) continue;
    const m = byTeam.get(g.team) ?? new Map<string, string>();
    if (!m.has(g.gameId)) m.set(g.gameId, g.gameDate);
    byTeam.set(g.team, m);
  }
  const first = new Map<string, Set<string>>();
  const teamGames = new Map<string, number>();
  for (const [team, m] of byTeam) {
    const ids = [...m].sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : a[0] < b[0] ? -1 : 1)).map((x) => x[0]);
    first.set(team, new Set(ids.slice(0, n)));
    teamGames.set(team, Math.min(n, ids.length));
  }
  const players = new Map<string, { g: number; points: number }>();
  for (const g of games) {
    if (g.seasonType !== 2 || !g.team || !first.get(g.team)?.has(g.gameId) || !((g.stats.min ?? 0) > 0)) continue;
    const r = players.get(g.athleteId) ?? { g: 0, points: 0 };
    r.g++;
    r.points += scoreStatLine(ruleset, g.position, g.stats).total;
    players.set(g.athleteId, r);
  }
  return { players, teamGames };
}

/** The current season's start for the live values (audit BUG-120): team games so far and each checkpoint's own lines. */
export interface SeasonStart {
  /** Each team's games played so far, capped at the largest checkpoint. */
  teamGames: ReadonlyMap<string, number>;
  /** Per checkpoint `n`: each player's games (minutes > 0) and points among his team's first `n` games. */
  byCheckpoint: ReadonlyMap<number, ReadonlyMap<string, { g: number; points: number }>>;
}

/**
 * `seasonStartLines` at every checkpoint: the study fitted each checkpoint's coefficients on features measured over
 * exactly its first `n` team games, so the live values must read the same (audit BUG-120: one set of lines over every
 * game so far fed the 10-game fit 13-game rates at 13 team games).
 */
export function seasonStartAtCheckpoints(games: readonly NbaPlayerGame[], ruleset: Ruleset, checkpoints: readonly number[]): SeasonStart {
  const max = Math.max(0, ...checkpoints);
  const byCheckpoint = new Map(checkpoints.map((n) => [n, seasonStartLines(games, ruleset, n).players] as const));
  return { teamGames: seasonStartLines(games, ruleset, max).teamGames, byCheckpoint };
}

/**
 * A player's start features as the fit's checkpoint for `teamGames` was fitted on them: his line over that checkpoint's
 * games, `n` = the checkpoint. Below the smallest checkpoint (or without its lines) he has none (`g` = 0), which
 * `projectSeasonAheadStart` reads as the curve alone.
 */
export function startFeaturesAt(fit: DynastyFit, start: SeasonStart, athleteId: string, teamGames: number): StartFeatures {
  const cp = startCheckpoint(fit, teamGames);
  const lines = cp ? start.byCheckpoint.get(cp.n) : undefined;
  if (!cp || !lines) return { n: teamGames, g: 0, rate: 0, avail: 0 };
  return startFeatures(lines, athleteId, cp.n);
}

/**
 * A player's start features from the lines (`g` = 0 when he has not played). `avail` is a share, so never above 1: a
 * player traded this season has games among two teams' first `n`, and `g` can pass `n` (audit BUG-121).
 */
export function startFeatures(lines: ReadonlyMap<string, { g: number; points: number }>, athleteId: string, n: number): StartFeatures {
  const l = lines.get(athleteId);
  const g = l?.g ?? 0;
  return { n, g, rate: g > 0 ? (82 * l!.points) / g : 0, avail: n > 0 ? Math.min(1, g / n) : 0 };
}

/**
 * Expected points of an NBA overall pick `n` (1-60) in its career year `y`; past the fitted years, the last one. Before
 * his rookie season (`y` < 1) nothing, as `pickWindowValues` already counts it (audit BUG-215: it fell back to the
 * last career year; every caller passes 1 or more).
 */
export function draftSlotValue(fit: DynastyFit, n: number, y: number): number {
  if (y < 1) return 0;
  const years = fit.draft.years;
  const d = years.find((x) => x.y === y) ?? years[years.length - 1];
  if (!d) return 0;
  if (fit.draft.rule === "R0") return Math.max(0, n <= 30 ? d.round1 : d.round2);
  return Math.max(0, d.c + d.b * Math.exp(-d.lambda * (n - 1)));
}

/**
 * A pick whose slot is not known yet: the mean of its round's 30 slots (Kyle, Oct 27 2026), or, when the fit carries
 * them, the round's spread values (`draft.round`, B1; the last career year's for a later one).
 */
export function roundPickValue(fit: DynastyFit, round: 1 | 2, y: number): number {
  if (y < 1) return 0;
  const spread = fit.draft.round?.years;
  if (spread?.length) {
    const row = spread.find((x) => x.y === y) ?? spread[spread.length - 1]!;
    return Math.max(0, round === 1 ? row.round1 : row.round2);
  }
  let s = 0;
  for (let n = round === 1 ? 1 : 31; n <= (round === 1 ? 30 : 60); n++) s += draftSlotValue(fit, n, y);
  return s / 30;
}

/** Age on June 30 of a season's end year (the NBA-Stats files' convention, docs/NBA-DYNASTY.md). */
export function ageInSeason(dateOfBirth: string, seasonEnd: number): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateOfBirth);
  if (!m) return undefined;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return seasonEnd - y - (mo > 6 || (mo === 6 && d > 30) ? 1 : 0);
}

/** The window's weights: `decay^i` for the current season (i = 0) and the ones after. */
export function windowWeights(fit: Pick<DynastyFit, "window">): number[] {
  return Array.from({ length: fit.window.seasons }, (_, i) => fit.window.decay ** i);
}

// ---- Season lines (the study and the live values share them) ----

export interface DynastySeasonLine {
  athleteId: string;
  name: string;
  games: number;
  points: number;
  /** Points scaled to an 82-game season. */
  scaled: number;
}

export interface DynastySeason {
  season: number;
  /** Median game count of the NBA teams. */
  length: number;
  lines: Map<string, DynastySeasonLine>;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2) : 0;
};

/**
 * One season's regular-season lines: Fantrax points and games played (minutes > 0), scaled to an 82-game season by
 * the median NBA team's game count. The caller passes the 30 NBA teams' rows only (All-Star teams left out).
 */
export function buildDynastySeason(season: number, games: readonly NbaPlayerGame[], ruleset: Ruleset, seasonGames = 82): DynastySeason {
  const teamGames = new Map<string, Set<string>>();
  const raw = new Map<string, { name: string; games: number; points: number }>();
  for (const g of games) {
    if (g.seasonType !== 2 || !g.team) continue;
    const set = teamGames.get(g.team) ?? new Set<string>();
    set.add(g.gameId);
    teamGames.set(g.team, set);
    if (!((g.stats.min ?? 0) > 0)) continue;
    const r = raw.get(g.athleteId) ?? { name: g.name, games: 0, points: 0 };
    r.games++;
    r.points += scoreStatLine(ruleset, g.position, g.stats).total;
    raw.set(g.athleteId, r);
  }
  const length = median([...teamGames.values()].map((s) => s.size).filter((n) => n >= 20));
  const lines = new Map<string, DynastySeasonLine>();
  for (const [id, r] of raw) lines.set(id, { athleteId: id, name: r.name, games: r.games, points: r.points, scaled: length ? (r.points * seasonGames) / length : 0 });
  return { season, length, lines };
}

/** A player's features at origin `t` from the season lines (0 where he did not play or the season is not loaded). */
export function dynastyFeatures(id: string, seasons: ReadonlyMap<number, DynastySeason>, t: number, age: number): DynastyFeatures {
  const l0 = seasons.get(t)?.lines.get(id);
  return {
    p0: l0?.scaled ?? 0,
    p1: seasons.get(t - 1)?.lines.get(id)?.scaled ?? 0,
    p2: seasons.get(t - 2)?.lines.get(id)?.scaled ?? 0,
    rate: l0 && l0.games > 0 ? (82 * l0.points) / l0.games : 0,
    age,
  };
}
