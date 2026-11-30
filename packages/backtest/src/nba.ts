/**
 * The NBA daily-projection study (docs/NBA-MODEL.md): from three seasons of ESPN box scores, does a minutes × rate
 * projection beat the live availability baseline (mean of the last 15 games) on points error and, above all, on the
 * realized points of the lineups it picks?
 *
 * One pass over the game days in order; every variant keeps its own folded state per player, so a prediction for day D
 * only ever sees games before D (this season and the previous one, as production does). The grid search runs on the
 * training seasons, the chosen parameters are frozen, and the test season is scored once.
 */
import { seededRandom } from "@fa/core";
import type { NbaPlayerGame, NbaTeam } from "@fa/ingest";
import {
  type NbaContext,
  type NbaFit,
  type NbaFitParams,
  type NbaPlayerState,
  type TeamAllowedState,
  allowedFactor,
  allowedOnDay,
  appearanceRate,
  emptyState,
  emptyTeamAllowed,
  pointsOf,
  projectFromState,
  projectedMinutes,
  returnRun,
  stepState,
  stepTeamAllowed,
  tonightPlayRate,
} from "@fa/models";
import { type DailyPlayer, planDailyLineup } from "@fa/planner";
import type { Ruleset } from "@fa/rules";
import { type FinalHoldout, guardHoldout } from "./holdout";

export const V0_WINDOW = 15;
/** A player is in a team's pool when he appeared on its active list in one of its last POOL_GAMES games. */
export const POOL_GAMES = 10;
export const APPEARANCE_HISTORY = 20;
export const DECISION_BAND = 15;

export interface NbaSample {
  season: number;
  gameDate: string;
  athleteId: string;
  team: NbaTeam;
  opponent?: NbaTeam;
  position: string;
  context: NbaContext;
  /** Played / not in each of the team's last games before this one, newest last. */
  appearances: boolean[];
  /** The team's game number this season, tonight's included (1 = its first game; H0, for by-team-game tables). */
  teamGame: number;
  played: boolean;
  /** Points on the day; 0 when he did not play. */
  points: number;
  minutes: number;
}

export interface NbaDay {
  season: number;
  gameDate: string;
  samples: NbaSample[];
  /** Every box row of the day (for folding states after predicting). */
  rows: NbaPlayerGame[];
}

/**
 * Regular-season rows, grouped by game day in order, with each day's samples (docs/NBA-MODEL.md → Samples).
 *
 * A player's appearance flags are built as production's `nbaAppearances` builds them (packages/planner/src/nba/
 * context.ts): one flag per team game of the season since his first row with the team, a team game with no row being
 * "not played", newest last (audit BUG-008). They used to be pushed only while he was in the pool, so after 10 missed
 * team games the rest of the absence went unrecorded, his return game got no sample and his second game back was labelled
 * the first. Now every team game pushes a flag for everyone tracked on the team, the flags restart with each season
 * (production's schedule is the current season's), and a player with a row for his team today is a sample even when a
 * long absence has taken him out of the pool: the return day itself is scored.
 *
 * H0 (the November 2026 audit's harness fixes):
 * - A season change also empties every team's recent-games pool (BUG-099): last season's lists no longer make the new
 *   season's first ten games carry "did not play" samples for players who retired or signed elsewhere.
 * - A player's first game for a team is a sample (BUG-145): a rookie's debut and a mover's first game for his new team
 *   used to be skipped, because the pool needed a prior row for the team. The sample carries what production would have
 *   (no appearance flags for the team yet; a mover keeps his state from his old team).
 */
export function buildNbaDays(games: readonly NbaPlayerGame[], ruleset: Ruleset, opts: { flags?: number } = {}): NbaDay[] {
  // The appearance flags kept per player (APPEARANCE_HISTORY, or a fit's `appearanceHistory`: audit BUG-122, study F1).
  const keep = opts.flags ?? APPEARANCE_HISTORY;
  const byDay = new Map<string, NbaPlayerGame[]>();
  for (const g of games) {
    if (g.seasonType !== 2 || !g.team) continue;
    const list = byDay.get(g.gameDate);
    if (list) list.push(g);
    else byDay.set(g.gameDate, [g]);
  }
  const dates = [...byDay.keys()].sort();
  // Per team: recent game dates; per player: the team he last appeared for, and his played flags for that team's games.
  const teamRecent = new Map<NbaTeam, string[]>();
  const teamLast = new Map<NbaTeam, string>();
  const teamGames = new Map<NbaTeam, number>();
  const playerTeam = new Map<string, { team: NbaTeam; lastDate: string; flags: boolean[]; position: string }>();
  const out: NbaDay[] = [];
  let currentSeason: number | undefined;
  for (const date of dates) {
    const rows = byDay.get(date)!;
    if (rows[0]!.season !== currentSeason) {
      // A new season: production counts this season's team games only (audit BUG-008), and last season's active lists
      // say nothing about this season's pool (BUG-099).
      currentSeason = rows[0]!.season;
      for (const p of playerTeam.values()) p.flags = [];
      teamRecent.clear();
      teamLast.clear();
      teamGames.clear();
    }
    const byTeam = new Map<NbaTeam, NbaPlayerGame[]>();
    for (const r of rows) {
      const list = byTeam.get(r.team!);
      if (list) list.push(r);
      else byTeam.set(r.team!, [r]);
    }
    const rowOf = new Map<string, NbaPlayerGame>();
    for (const r of rows) rowOf.set(r.athleteId, r);
    const samples: NbaSample[] = [];
    const season = rows[0]!.season;
    for (const [team, teamRows] of byTeam) {
      const recent = teamRecent.get(team) ?? [];
      const recentSet = new Set(recent);
      const first = teamRows[0]!;
      const last = teamLast.get(team);
      const backToBack = last !== undefined && daysBetween(last, date) === 1;
      const ctx: NbaContext = { home: first.home, backToBack };
      const teamGame = (teamGames.get(team) ?? 0) + 1;
      teamGames.set(team, teamGame);
      // Every player tracked on this team gets tonight's flag (audit BUG-008); the samples are the pool (last appearance
      // for this team within its last POOL_GAMES games) and anyone with a row for it tonight (a return from a long absence).
      for (const [athleteId, p] of playerTeam) {
        if (p.team !== team) continue;
        const row = rowOf.get(athleteId);
        if (row && row.team !== team) continue; // appeared for another team today: not this team's sample (re-tracked below)
        const played = !!row && !row.dnp && (row.stats.min ?? 0) > 0;
        if (recentSet.has(p.lastDate) || row) {
          samples.push({
            season,
            gameDate: date,
            athleteId,
            team,
            opponent: first.opponent,
            position: row?.position || p.position,
            context: { ...ctx },
            appearances: p.flags.slice(-keep),
            teamGame,
            played,
            points: played ? pointsOf(ruleset, "G", row!) : 0,
            minutes: played ? row!.stats.min ?? 0 : 0,
          });
        }
        p.flags.push(played);
        if (p.flags.length > keep) p.flags.splice(0, p.flags.length - keep);
      }
      // A first game for this team (a rookie's debut, a mover's first game for his new team): a sample too (BUG-145).
      for (const row of teamRows) {
        const p = playerTeam.get(row.athleteId);
        if (p && p.team === team) continue;
        const played = !row.dnp && (row.stats.min ?? 0) > 0;
        samples.push({
          season,
          gameDate: date,
          athleteId: row.athleteId,
          team,
          opponent: first.opponent,
          position: row.position || p?.position || "",
          context: { ...ctx },
          appearances: [],
          teamGame,
          played,
          points: played ? pointsOf(ruleset, "G", row) : 0,
          minutes: played ? row.stats.min ?? 0 : 0,
        });
      }
      recent.push(date);
      if (recent.length > POOL_GAMES) recent.splice(0, recent.length - POOL_GAMES);
      teamRecent.set(team, recent);
      teamLast.set(team, date);
    }
    // Everyone with a row today is now tracked on that team.
    for (const r of rows) {
      const p = playerTeam.get(r.athleteId);
      if (p && p.team === r.team) {
        p.lastDate = date;
        if (r.position) p.position = r.position;
      } else {
        const played = !r.dnp && (r.stats.min ?? 0) > 0;
        playerTeam.set(r.athleteId, { team: r.team!, lastDate: date, flags: [played], position: r.position });
      }
    }
    out.push({ season, gameDate: date, samples, rows });
  }
  return out;
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** Every team's scheduled games per season (as far as the box file knows them) and every player's rows, for `futurePlayedShare`. */
export interface FutureIndex {
  /** `${season}|${team}` → the team's game dates of that season in order, and each date's position. */
  schedule: Map<string, { dates: string[]; at: Map<string, number> }>;
  /** Per player: his rows in date order (team, played), and the date of the next row for another team after each. */
  rows: Map<string, { dates: string[]; teams: NbaTeam[]; played: boolean[]; nextOther: Array<string | undefined> }>;
}

export function futureIndex(days: readonly NbaDay[]): FutureIndex {
  const schedule: FutureIndex["schedule"] = new Map();
  const byPlayer = new Map<string, Array<{ date: string; team: NbaTeam; played: boolean }>>();
  for (const d of days) {
    for (const team of new Set(d.rows.map((r) => r.team!))) {
      const key = `${d.season}|${team}`;
      const s = schedule.get(key) ?? schedule.set(key, { dates: [], at: new Map() }).get(key)!;
      s.at.set(d.gameDate, s.dates.length);
      s.dates.push(d.gameDate);
    }
    for (const r of d.rows) (byPlayer.get(r.athleteId) ?? byPlayer.set(r.athleteId, []).get(r.athleteId)!).push({ date: d.gameDate, team: r.team!, played: !r.dnp && (r.stats.min ?? 0) > 0 });
  }
  const rows: FutureIndex["rows"] = new Map();
  for (const [id, list] of byPlayer) {
    const nextOther: Array<string | undefined> = new Array(list.length).fill(undefined);
    for (let i = list.length - 2; i >= 0; i--) nextOther[i] = list[i + 1]!.team !== list[i]!.team ? list[i + 1]!.date : nextOther[i + 1];
    rows.set(id, { dates: list.map((x) => x.date), teams: list.map((x) => x.team), played: list.map((x) => x.played), nextOther });
  }
  return { schedule, rows };
}

/**
 * The realized played share over the team's next `horizon` scheduled games of the season, tonight included (round 3 B's
 * and round 5's target). Audit BUG-009: it used to be the next `horizon` pool samples, which skip the games after a
 * player's 10th straight miss and run into the next season, so the target read high around long absences. Now a team
 * game with no row for him counts as not played, the window stops at the season's end, and it stops before his first row
 * for another team (a trade or a signing elsewhere ends his games for this one). Undefined with fewer than `min` games.
 */
export function futurePlayedShare(index: FutureIndex, athleteId: string, team: NbaTeam, season: number, date: string, horizon = 20, min = 10): number | undefined {
  const sched = index.schedule.get(`${season}|${team}`);
  const i0 = sched?.at.get(date);
  if (!sched || i0 === undefined) return undefined;
  const mine = index.rows.get(athleteId);
  const windowEnd = sched.dates[Math.min(i0 + horizon, sched.dates.length) - 1]!;
  // His first row for another team after tonight: the first row after `date`, or the next team change after it.
  let departure: string | undefined;
  const playedOn = new Map<string, boolean>();
  if (mine) {
    let lo = 0;
    let hi = mine.dates.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (mine.dates[mid]! <= date) lo = mid + 1;
      else hi = mid;
    }
    if (lo < mine.dates.length) departure = mine.teams[lo] !== team ? mine.dates[lo] : mine.nextOther[lo];
    for (let i = Math.max(0, lo - 1); i < mine.dates.length && mine.dates[i]! <= windowEnd; i++) if (mine.teams[i] === team) playedOn.set(mine.dates[i]!, mine.played[i]!);
  }
  let n = 0;
  let played = 0;
  for (let k = 0; k < horizon; k++) {
    const d = sched.dates[i0 + k];
    if (d === undefined || (departure !== undefined && d >= departure)) break;
    n += 1;
    if (playedOn.get(d)) played += 1;
  }
  return n >= min ? played / n : undefined;
}

/**
 * The cluster-robust (CR1) standard error of a mean, the G / (G − 1) small-sample factor included: rows sharing a
 * cluster (a game day, a player) are not independent. NaN with fewer than two clusters.
 */
export function clusteredMeanSe(values: readonly number[], clusters: readonly (string | number)[]): { mean: number; se: number; clusters: number } {
  const n = values.length;
  const mean = n ? values.reduce((a, b) => a + b, 0) / n : NaN;
  const sums = new Map<string | number, number>();
  values.forEach((v, i) => sums.set(clusters[i]!, (sums.get(clusters[i]!) ?? 0) + (v - mean)));
  const g = sums.size;
  let ss = 0;
  for (const s of sums.values()) ss += s * s;
  return { mean, se: g > 1 ? Math.sqrt((ss * g) / (g - 1)) / n : NaN, clusters: g };
}

export interface NbaVariant {
  name: string;
  /** "v0" is the live baseline (mean of the last 15 games played); the others project from the fitted state. */
  kind: "v0" | "fit";
  method?: NbaFit["method"];
  params?: NbaFitParams;
  /** Use the A1 appearance rate for P(plays) in the lineup study (needs `params.appearance`). */
  useAppearance?: boolean;
  /** Apply the context factors (needs `params.context`). */
  useContext?: boolean;
  /** P(plays) through `tonightPlayRate` (needs `params.returnedPlay`) instead of plain A1. */
  useReturned?: boolean;
  /** Round 4: pass the team's vacated / present rotation minutes in the context (needs `params.vacated`). */
  useVacated?: boolean;
}

interface ErrorAcc {
  n: number;
  se: number;
  ae: number;
  bandN: number;
  bandSe: number;
  bandAe: number;
  /** Sum of predicted and actual in the band, for bias. */
  bandPred: number;
  bandActual: number;
}

const acc = (): ErrorAcc => ({ n: 0, se: 0, ae: 0, bandN: 0, bandSe: 0, bandAe: 0, bandPred: 0, bandActual: 0 });

/** `inBand`: the row is in the decision band by the pass's one reference prediction (audit BUG-035), not by `pred`. */
function addError(a: ErrorAcc, pred: number, actual: number, inBand: boolean): void {
  const e = pred - actual;
  a.n += 1;
  a.se += e * e;
  a.ae += Math.abs(e);
  if (inBand) {
    a.bandN += 1;
    a.bandSe += e * e;
    a.bandAe += Math.abs(e);
    a.bandPred += pred;
    a.bandActual += actual;
  }
}

export interface ErrorSummary {
  n: number;
  rmse: number;
  mae: number;
  band: { n: number; rmse: number; mae: number; bias: number };
}

function summarize(a: ErrorAcc): ErrorSummary {
  return {
    n: a.n,
    rmse: a.n ? Math.sqrt(a.se / a.n) : NaN,
    mae: a.n ? a.ae / a.n : NaN,
    band: { n: a.bandN, rmse: a.bandN ? Math.sqrt(a.bandSe / a.bandN) : NaN, mae: a.bandN ? a.bandAe / a.bandN : NaN, bias: a.bandN ? (a.bandPred - a.bandActual) / a.bandN : NaN },
  };
}

/**
 * League priors from the training seasons' played games (what the fit shrinks toward). Fitting on the holdout season
 * takes the final token (`guardHoldout`, audit BUG-186).
 */
export function leaguePriors(days: readonly NbaDay[], seasons: readonly number[], ruleset: Ruleset, final?: FinalHoldout): NbaFitParams["league"] {
  guardHoldout(seasons, { final });
  let games = 0;
  let points = 0;
  let minutes = 0;
  let pool = 0;
  let played = 0;
  for (const d of days) {
    if (!seasons.includes(d.season)) continue;
    for (const r of d.rows) {
      const min = r.stats.min ?? 0;
      if (r.dnp || min <= 0) continue;
      games += 1;
      points += pointsOf(ruleset, "G", r);
      minutes += min;
    }
    for (const s of d.samples) {
      pool += 1;
      if (s.played) played += 1;
    }
  }
  return { pointsPerGame: points / games, minutesPerGame: minutes / games, pointsPerMinute: points / minutes, playRate: played / pool };
}

export interface PassOptions {
  /** Seasons whose samples are scored (states still fold every season in `days`). */
  score: readonly number[];
  /** Collect per-day predictions for the lineup study and the rank correlation. */
  detail?: boolean;
  /** Collect ratio facts for the context fit (actual / predicted by home, away, back-to-back, opponent factor) for this variant index. */
  contextFacts?: number;
  /** Round 2: the absence length that defines a return (default 5 team games). */
  rampAbsence?: number;
  opponentHalfLife?: number;
  /**
   * The prediction that puts a sample in the decision band (≥ DECISION_BAND points): "v0" (default), the live
   * availability baseline's mean of the last 15 games, which every pass computes; or a variant's index. Audit BUG-035:
   * each variant used to define the band by its own prediction, so variants were scored on different rows. A band row
   * also needs every variant to have a projection, so all of them score the same rows.
   */
  bandReference?: "v0" | number;
  /**
   * The study's one final run on the holdout (`openFinalHoldout`): without it a pass that scores the holdout season, as
   * a test or a training (grid-searched) season, throws (audit BUG-186).
   */
  final?: FinalHoldout;
}

export interface DayDetail {
  gameDate: string;
  season: number;
  players: Array<{
    athleteId: string;
    position: string;
    /** His team tonight and its game number this season (H0). */
    team?: NbaTeam;
    teamGame?: number;
    played: boolean;
    points: number;
    appearances: boolean[];
    /** Per variant: E[points | plays] (undefined = no projection) and P(plays). */
    expected: (number | undefined)[];
    pPlay: number[];
    v0Weight: number;
  }>;
}

export interface ContextFact {
  /** The sample's season (H0: the per-season stability table). */
  season?: number;
  predicted: number;
  actual: number;
  home: boolean;
  backToBack: boolean;
  opponentAllowed: number;
  /** Round 2: projected and actual minutes, and the return run when the sample follows a long absence. */
  minutesPredicted?: number;
  minutesActual: number;
  returnRun?: number;
}

export interface PassResult {
  errors: ErrorSummary[];
  /** Brier of P(plays) per variant (1 for those without appearance), over every scored sample. */
  brier: number[];
  /** Brier on the "returned" samples only (1-2 games into a return from a 5+ game absence), and their count. */
  returnedBrier: number[];
  returnedN: number;
  calibration?: Array<{ lo: number; hi: number; n: number; predicted: number; actual: number }>;
  details?: DayDetail[];
  contextFacts?: ContextFact[];
  /** H0: the same errors and Brier for each scored season on its own (the stability table). */
  bySeason: Array<{ season: number; errors: ErrorSummary[]; brier: number[]; samples: number }>;
}

/**
 * Run every variant through the days in order. For each scored sample: predict from the states before the day, then
 * fold the day's rows. Samples with no projection (a player's first appearance) are not scored for that variant.
 */
export function runPass(days: readonly NbaDay[], variants: readonly NbaVariant[], opts: PassOptions): PassResult {
  // Every scored season, train or test, passes here: the holdout only with the final token (audit BUG-186).
  guardHoldout(opts.score, { final: opts.final });
  const states = new Map<string, NbaPlayerState[]>();
  const v0 = new Map<string, number[]>();
  const allowed: TeamAllowedState = emptyTeamAllowed(opts.opponentHalfLife ?? 20);
  const errors = variants.map(acc);
  const brierSum = variants.map(() => 0);
  let brierN = 0;
  const returnedSum = variants.map(() => 0);
  let returnedN = 0;
  const calib = Array.from({ length: 10 }, (_, i) => ({ lo: i / 10, hi: (i + 1) / 10, n: 0, predicted: 0, actual: 0 }));
  const details: DayDetail[] = [];
  const facts: ContextFact[] = [];
  const perSeason = new Map<number, { errors: ErrorAcc[]; brier: number[]; n: number }>();
  const anyAppearance = variants.findIndex((v) => v.useAppearance);
  const bandRef = opts.bandReference ?? "v0";
  if (bandRef !== "v0" && !variants[bandRef]) throw new Error(`bandReference ${bandRef}: no such variant`);
  for (const day of days) {
    const scored = opts.score.includes(day.season);
    const seasonAcc = scored ? perSeason.get(day.season) ?? perSeason.set(day.season, { errors: variants.map(acc), brier: variants.map(() => 0), n: 0 }).get(day.season)! : undefined;
    const detail: DayDetail | undefined = scored && opts.detail ? { gameDate: day.gameDate, season: day.season, players: [] } : undefined;
    if (scored) {
      // Round 4: per team tonight, the rotation players (projected minutes ≥ 20 under the live fit = variant 0's params) split
      // into absent (missed the previous team game too) and present.
      const ROTATION = 20;
      const teamVacated = new Map<NbaTeam, { vacated: number; present: number }>();
      const anyVacated = variants.some((v) => v.useVacated);
      if (anyVacated) {
        const refParams = variants.find((v) => v.useVacated)!.params!;
        const refIndex = variants.findIndex((v) => v.useVacated);
        for (const s of day.samples) {
          const st = states.get(s.athleteId);
          const min = st ? projectedMinutes(st[refIndex]!, refParams, s.season) : undefined;
          if (min === undefined || min < ROTATION) continue;
          const t = teamVacated.get(s.team) ?? { vacated: 0, present: 0 };
          const missedLast = s.appearances.length > 0 && s.appearances[s.appearances.length - 1] === false;
          if (missedLast) t.vacated += min;
          else t.present += min;
          teamVacated.set(s.team, t);
        }
      }
      for (const s of day.samples) {
        const ctxAllowed = allowedFactor(allowed, s.opponent);
        const tv = teamVacated.get(s.team);
        const missedLastSelf = s.appearances.length > 0 && s.appearances[s.appearances.length - 1] === false;
        const ctx: NbaContext = { ...s.context, opponentAllowed: ctxAllowed, returnRun: returnRun(s.appearances, opts.rampAbsence ?? 5) };
        // A player counted as absent gets no vacated boost (he is the vacancy).
        const vacatedCtx: NbaContext = tv && !missedLastSelf ? { vacatedMinutes: tv.vacated, presentMinutes: tv.present } : {};
        const st = states.get(s.athleteId);
        const expected: (number | undefined)[] = [];
        const pPlay: number[] = [];
        const run = returnRun(s.appearances, opts.rampAbsence ?? 5, 2);
        const returnedSample = run === 1 || run === 2;
        if (returnedSample) returnedN += 1;
        const hist0 = v0.get(s.athleteId);
        const v0Mean = hist0 && hist0.length ? hist0.reduce((a, b) => a + b, 0) / hist0.length : undefined;
        variants.forEach((v, i) => {
          let e: number | undefined;
          if (v.kind === "v0") {
            e = v0Mean;
          } else if (st) {
            const base: NbaContext = v.useContext ? ctx : { returnRun: ctx.returnRun };
            // The sample's season: a fit with `seasonRoll` projects a player with no row yet this season from last season (BUG-119).
            const p = projectFromState(st[i]!, v.params!, v.method!, v.useVacated ? { ...base, ...vacatedCtx } : base, s.season);
            e = p?.expected;
            if (opts.contextFacts === i && e !== undefined && s.played) {
              facts.push({ season: s.season, predicted: e, actual: s.points, home: !!s.context.home, backToBack: !!s.context.backToBack, opponentAllowed: ctxAllowed, minutesPredicted: p?.minutes, minutesActual: s.minutes, returnRun: ctx.returnRun });
            }
          }
          expected.push(e);
          const pp = v.useAppearance ? (v.useReturned ? tonightPlayRate(s.appearances, v.params!) : appearanceRate(s.appearances, v.params!)) : 1;
          pPlay.push(pp);
          brierSum[i]! += (pp - (s.played ? 1 : 0)) ** 2;
          seasonAcc!.brier[i]! += (pp - (s.played ? 1 : 0)) ** 2;
          if (returnedSample) returnedSum[i]! += (pp - (s.played ? 1 : 0)) ** 2;
        });
        // The band by one reference prediction, on rows every variant projects (audit BUG-035).
        const ref = bandRef === "v0" ? v0Mean : expected[bandRef];
        const inBand = s.played && ref !== undefined && ref >= DECISION_BAND && expected.every((e) => e !== undefined);
        expected.forEach((e, i) => {
          if (e !== undefined && s.played) {
            addError(errors[i]!, e, s.points, inBand);
            addError(seasonAcc!.errors[i]!, e, s.points, inBand);
          }
        });
        brierN += 1;
        seasonAcc!.n += 1;
        if (anyAppearance >= 0) {
          const pp = pPlay[anyAppearance]!;
          const b = calib[Math.min(9, Math.floor(pp * 10))]!;
          b.n += 1;
          b.predicted += pp;
          b.actual += s.played ? 1 : 0;
        }
        if (detail) detail.players.push({ athleteId: s.athleteId, position: s.position, team: s.team, teamGame: s.teamGame, played: s.played, points: s.points, appearances: s.appearances, expected, pPlay, v0Weight: v0Mean ?? 0 });
      }
    }
    // Fold the day.
    const pts = new Map<NbaPlayerGame, number>();
    for (const r of day.rows) pts.set(r, scoredPoints(r));
    for (const r of day.rows) {
      const p = pts.get(r)!;
      let st = states.get(r.athleteId);
      if (!st) {
        st = variants.map(() => emptyState());
        states.set(r.athleteId, st);
      }
      variants.forEach((v, i) => {
        if (v.kind === "fit") st![i] = stepState(st![i]!, r, p, v.params!);
      });
      if (!r.dnp && (r.stats.min ?? 0) > 0) {
        const h = v0.get(r.athleteId) ?? [];
        h.push(p);
        if (h.length > V0_WINDOW) h.splice(0, h.length - V0_WINDOW);
        v0.set(r.athleteId, h);
      }
    }
    stepTeamAllowed(allowed, allowedOnDay(day.rows, (g) => pts.get(g) ?? 0));
    if (detail) details.push(detail);
  }
  return {
    errors: errors.map(summarize),
    brier: brierSum.map((s) => (brierN ? s / brierN : NaN)),
    returnedBrier: returnedSum.map((s) => (returnedN ? s / returnedN : NaN)),
    returnedN,
    calibration: anyAppearance >= 0 ? calib.map((b) => ({ ...b, predicted: b.n ? b.predicted / b.n : NaN, actual: b.n ? b.actual / b.n : NaN })) : undefined,
    details: opts.detail ? details : undefined,
    contextFacts: opts.contextFacts !== undefined ? facts : undefined,
    bySeason: [...perSeason.entries()].sort(([a], [b]) => a - b).map(([season, a]) => ({ season, errors: a.errors.map(summarize), brier: a.brier.map((b) => (a.n ? b / a.n : NaN)), samples: a.n })),
  };
}

/**
 * A row's fantasy points as `prescore` stored them. A row without them throws (audit BUG-230): `?? 0` let a driver that
 * forgot `prescore` fold every game as 0 points and score its study on that.
 */
export function scoredPoints(r: NbaPlayerGame): number {
  const p = (r as NbaPlayerGame & { __points?: number }).__points;
  if (p === undefined) throw new Error(`row ${r.gameId} ${r.athleteId} has no points: call prescore(days, ruleset) before a pass`);
  return p;
}

/** Score every row once so the passes never re-score (`__points` is read by `runPass`). */
export function prescore(days: readonly NbaDay[], ruleset: Ruleset): void {
  for (const d of days) for (const r of d.rows) (r as NbaPlayerGame & { __points?: number }).__points = r.dnp ? 0 : pointsOf(ruleset, "G", r);
}

/** The context factors: mean actual/predicted by situation, and the exponent on the opponent factor (least squares in logs). */
export function fitContext(facts: readonly ContextFact[]): NbaFitParams["context"] {
  const ratio = (f: readonly ContextFact[]) => (f.length ? f.reduce((s, x) => s + x.actual, 0) / f.reduce((s, x) => s + x.predicted, 0) : 1);
  const all = ratio(facts);
  const home = ratio(facts.filter((f) => f.home)) / all;
  const away = ratio(facts.filter((f) => !f.home)) / all;
  const backToBack = ratio(facts.filter((f) => f.backToBack)) / ratio(facts.filter((f) => !f.backToBack));
  // log(actual/pred) = b · log(opp) ; b = Σ xy / Σ x², on games with a positive prediction and actual
  let sxy = 0;
  let sxx = 0;
  for (const f of facts) {
    if (f.predicted <= 0 || f.actual <= 0 || f.opponentAllowed <= 0) continue;
    const x = Math.log(f.opponentAllowed);
    const y = Math.log(f.actual / f.predicted);
    sxy += x * y;
    sxx += x * x;
  }
  return { home: round4(home), away: round4(away), backToBack: round4(backToBack), opponentExponent: sxx > 0 ? round4(sxy / sxx) : 0 };
}

const round4 = (x: number) => Math.round(x * 1e4) / 1e4;

export interface GridPoint {
  method: NbaFit["method"];
  params: Omit<NbaFitParams, "league">;
  band: ErrorSummary["band"];
  rmse: number;
}

/** Every parameter combination for the grid search (docs/NBA-MODEL.md → Candidates). */
export function gridVariants(league: NbaFitParams["league"]): NbaVariant[] {
  const out: NbaVariant[] = [];
  for (const halfLife of [3, 5, 10, 20, 40, 0]) for (const shrinkGames of [0, 1, 3, 8]) for (const seasonCarry of [0.25, 0.5, 1]) {
    out.push({ name: `M1 h${halfLife} k${shrinkGames} c${seasonCarry}`, kind: "fit", method: "points", params: { points: { halfLife, shrinkGames }, minutes: { halfLife: 0, shrinkGames: 0 }, rate: { halfLife: 0, shrinkMinutes: 0 }, seasonCarry, league } });
  }
  for (const hm of [1, 2, 3, 5, 10]) for (const km of [0, 1, 3]) for (const hr of [5, 10, 15, 30, 60, 0]) for (const kr of [0, 100, 300, 800]) for (const seasonCarry of [0.25, 0.5, 1]) {
    out.push({ name: `M2 hm${hm} km${km} hr${hr} kr${kr} c${seasonCarry}`, kind: "fit", method: "minutes-rate", params: { points: { halfLife: 0, shrinkGames: 0 }, minutes: { halfLife: hm, shrinkGames: km }, rate: { halfLife: hr, shrinkMinutes: kr }, seasonCarry, league } });
  }
  return out;
}

export interface LineupStudy {
  rosters: number;
  rosterDays: number;
  /** Mean realized points per roster-day per variant, and the oracle. */
  realized: number[];
  oracle: number;
  /**
   * Paired difference vs variant 0 (V0): mean and standard error, the latter clustered by game day (`days` clusters):
   * each day's rosters are drawn from the same players and outcomes, so they are not independent (audit BUG-010).
   */
  vsFirst: Array<{ mean: number; se: number; days: number }>;
  /** By month of the season, for N3: mean realized per variant. */
  byMonth: Array<{ month: string; rosterDays: number; realized: number[] }>;
  /** Spearman rank correlation between expected and realized points (played players), averaged over days. */
  spearman: number[];
}

/** The lineup study: synthetic 13-man rosters per test day, each variant's lineup scored on realized points. */
export function lineupStudy(ruleset: Ruleset, details: readonly DayDetail[], variants: readonly NbaVariant[], rosters = 300, seed = 20261021): LineupStudy {
  const sums = variants.map(() => 0);
  let oracleSum = 0;
  let rosterDays = 0;
  const diffs: number[][] = variants.map(() => []);
  // The game day of each roster-day: the standard error's cluster (audit BUG-010).
  const diffDay: number[] = [];
  const byMonth = new Map<string, { rosterDays: number; sums: number[] }>();
  const spearSum = variants.map(() => 0);
  // Each variant's own count of days with a correlation (audit BUG-230: one count of days with 10 players who played,
  // shared by every variant, also counted a day a variant had fewer than 10 projections for, pulling its mean to 0).
  const spearDays = variants.map(() => 0);
  details.forEach((day, di) => {
    const rnd = seededRandom(seed + di);
    const pool = day.players.filter((p) => p.expected.some((e) => e !== undefined));
    if (pool.length < 40) return;
    // Rank correlation per variant among the players who played.
    const played = pool.filter((p) => p.played);
    variants.forEach((_, i) => {
      const pairs = played.filter((p) => p.expected[i] !== undefined).map((p) => [p.expected[i]! * p.pPlay[i]!, p.points] as [number, number]);
      if (pairs.length >= 10) {
        spearSum[i]! += spearman(pairs);
        spearDays[i]! += 1;
      }
    });
    const month = day.gameDate.slice(0, 7);
    const m = byMonth.get(month) ?? { rosterDays: 0, sums: variants.map(() => 0) };
    const weights = pool.map((p) => Math.max(0, p.v0Weight) + 5);
    for (let r = 0; r < rosters; r++) {
      const picked = drawRoster(pool, weights, rnd);
      if (!picked) continue;
      const realizedOf = (expectedOf: (p: DayDetail["players"][number]) => number) => {
        const players: DailyPlayer[] = picked.map((p) => ({ id: p.athleteId, name: p.athleteId, positions: positionTokensOf(p.position), currentSlot: "BN", expected: expectedOf(p), note: "" }));
        const plan = planDailyLineup(ruleset, players);
        return plan.starters.reduce((s, st) => s + (picked.find((p) => p.athleteId === st.player.id)?.points ?? 0), 0);
      };
      const oracle = realizedOf((p) => p.points);
      const got = variants.map((_, i) => realizedOf((p) => (p.expected[i] ?? 0) * p.pPlay[i]!));
      oracleSum += oracle;
      rosterDays += 1;
      m.rosterDays += 1;
      diffDay.push(di);
      got.forEach((g, i) => {
        sums[i]! += g;
        m.sums[i]! += g;
        diffs[i]!.push(g - got[0]!);
      });
    }
    byMonth.set(month, m);
  });
  return {
    rosters,
    rosterDays,
    realized: sums.map((s) => s / rosterDays),
    oracle: oracleSum / rosterDays,
    vsFirst: diffs.map((d) => {
      const c = clusteredMeanSe(d, diffDay);
      return { mean: c.mean, se: c.se, days: c.clusters };
    }),
    byMonth: [...byMonth.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, m]) => ({ month, rosterDays: m.rosterDays, realized: m.sums.map((s) => s / m.rosterDays) })),
    spearman: spearSum.map((s, i) => (spearDays[i] ? s / spearDays[i]! : NaN)),
  };
}

export function positionTokensOf(position: string): string[] {
  const t = position.toUpperCase().split(/[\/,\s-]+/).filter(Boolean);
  return t.length ? t : ["F"];
}

const G = new Set(["PG", "SG", "G"]);
const F = new Set(["SF", "PF", "F"]);

/** 13 players drawn without replacement, weighted; redrawn until the roster can fill 2 G, 2 F and a C (20 tries). */
export function drawRoster<T extends { position: string }>(pool: readonly T[], weights: readonly number[], rnd: () => number): T[] | undefined {
  for (let attempt = 0; attempt < 20; attempt++) {
    const taken = new Set<number>();
    const picked: T[] = [];
    let total = weights.reduce((a, b) => a + b, 0);
    const w = [...weights];
    while (picked.length < 13 && picked.length < pool.length) {
      let u = rnd() * total;
      let i = 0;
      for (; i < w.length; i++) {
        if (taken.has(i)) continue;
        u -= w[i]!;
        if (u <= 0) break;
      }
      if (i >= w.length) i = w.findIndex((_, j) => !taken.has(j));
      taken.add(i);
      total -= w[i]!;
      picked.push(pool[i]!);
    }
    const has = (set: Set<string>) => picked.filter((p) => positionTokensOf(p.position).some((t) => set.has(t))).length;
    if (has(G) >= 2 && has(F) >= 2 && has(new Set(["C"])) >= 1) return picked;
  }
  return undefined;
}

function spearman(pairs: readonly [number, number][]): number {
  const rank = (xs: number[]) => {
    const idx = xs.map((x, i) => [x, i] as const).sort((a, b) => a[0] - b[0]);
    const r = new Array<number>(xs.length);
    for (let i = 0; i < idx.length; ) {
      let j = i;
      while (j + 1 < idx.length && idx[j + 1]![0] === idx[i]![0]) j++;
      const avg = (i + j) / 2 + 1;
      for (let k = i; k <= j; k++) r[idx[k]![1]] = avg;
      i = j + 1;
    }
    return r;
  };
  const a = rank(pairs.map((p) => p[0]));
  const b = rank(pairs.map((p) => p[1]));
  const n = a.length;
  const ma = a.reduce((s, x) => s + x, 0) / n;
  const mb = b.reduce((s, x) => s + x, 0) / n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    num += (a[i]! - ma) * (b[i]! - mb);
    da += (a[i]! - ma) ** 2;
    db += (b[i]! - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

/** Round 2: the return-ramp factors by run length (0, 1, 2), mean actual/projected minutes shrunk toward 1 with `pseudo` games. */
export function fitReturnRamp(facts: readonly ContextFact[], pseudo = 20): { factors: number[]; n: number[] } {
  const factors: number[] = [];
  const n: number[] = [];
  for (let run = 0; run <= 2; run++) {
    const rows = facts.filter((f) => f.returnRun === run && f.minutesPredicted !== undefined && f.minutesPredicted > 0);
    const ratio = rows.length ? rows.reduce((s, f) => s + f.minutesActual, 0) / rows.reduce((s, f) => s + f.minutesPredicted!, 0) : 1;
    factors.push(Math.round(((ratio * rows.length + pseudo) / (rows.length + pseudo)) * 1e4) / 1e4);
    n.push(rows.length);
  }
  return { factors, n };
}
