/**
 * Forecast v1: blend of (a) the consensus-rank projection and (b) the usage projection scored under
 * league rules, with a market adjustment for QBs, then calibrated. Every piece is a pure function of
 * inputs that existed before kickoff, so the backtest and the live system run the same code.
 */
import type { StatLine } from "@fa/core";
import type { FantasyPosition } from "@fa/players";
import { type Ruleset } from "@fa/rules";
import { scoreStatLine } from "@fa/scoring";
import { type Calibration, applyCalibration } from "./calibrate";
import { type SeasonLevelSpec, applyLevel } from "./level";
import { type RankCurve, rankPoints } from "./rankcurve";

export const MODEL_VERSION = "nfl-forecast-v1";

export interface ForecastInputs {
  position: FantasyPosition;
  /** FantasyPros weekly ECR, when ranked. */
  rank?: number;
  /** Usage projection (per-game stat line) and how much of it is the player's own history (0..1). */
  usage?: { stats: StatLine; weight: number };
  /** Market: this team's implied total and the league-average implied total. */
  impliedTotal?: number;
  leagueImpliedTotal?: number;
  /** A second projection source's points if he plays (ESPN / Sleeper stat line under league rules), averaged with the rank. */
  source?: number;
  /** Probability the player plays. */
  pPlay: number;
  /** This season's level at the position so far (`fitSeasonLevel`), applied after calibration when `fit.level` is set. */
  level?: number;
}

export interface ForecastParams {
  /** Weight on the rank projection in the blend (rest goes to usage). */
  rankWeight: Record<FantasyPosition, number>;
  /** Elasticity of points to implied-total ratio, per position. 0 = ignore market. */
  marketElasticity: Record<FantasyPosition, number>;
  /** Share of the consensus part given to `source` when both it and the rank exist (0 = rank only; absent in v1 fits). */
  sourceWeight?: Record<FantasyPosition, number>;
}

export const DEFAULT_PARAMS: ForecastParams = {
  rankWeight: { QB: 0.5, RB: 0.5, WR: 0.5, TE: 0.5, K: 0.7, DEF: 0.7 },
  marketElasticity: { QB: 0.6, RB: 0.3, WR: 0.3, TE: 0.3, K: 0.5, DEF: 0 },
};

export interface Forecast {
  /** Expected points given he plays, before calibration. */
  rawIfPlays: number;
  /** Calibrated expected points given he plays. */
  meanIfPlays: number;
  sdIfPlays: number;
  pPlay: number;
  /** Unconditional mean = meanIfPlays × pPlay. */
  mean: number;
  parts: { rank?: number; usage?: number; source?: number; market: number; level?: number };
}

export interface Fitted {
  curves: Record<FantasyPosition, RankCurve>;
  calibration: Record<FantasyPosition, Calibration>;
  params: ForecastParams;
  /** True when `curves` were fit on players who played (so the forecast multiplies by P(play)). */
  rankConditional?: boolean;
  /** In-season level term (v1.3): how `ForecastInputs.level` is applied after calibration; absent = never. */
  level?: SeasonLevelSpec;
}

export function forecastPlayer(rs: Ruleset, fit: Fitted, inp: ForecastInputs): Forecast {
  const pos = inp.position;
  const parts: Forecast["parts"] = { market: 1 };
  if (inp.impliedTotal !== undefined && inp.leagueImpliedTotal) {
    const ratio = inp.impliedTotal / inp.leagueImpliedTotal;
    parts.market = Math.pow(Math.max(0.5, Math.min(1.6, ratio)), fit.params.marketElasticity[pos]);
  }
  // An unconditional rank curve already carries DNP risk; divide by a typical play rate to get "if plays".
  if (inp.rank !== undefined) parts.rank = fit.rankConditional ? rankPoints(fit.curves[pos], inp.rank) : rankPoints(fit.curves[pos], inp.rank) / 0.93;
  if (inp.usage) parts.usage = scoreStatLine(rs, pos, projectedStats(inp.usage.stats, pos)).total;
  if (inp.source !== undefined) parts.source = inp.source;
  // The consensus part: the rank projection, averaged with a second projection source when one is given.
  const wSource = fit.params.sourceWeight?.[pos] ?? 0;
  let consensus: number | undefined;
  if (parts.rank !== undefined && parts.source !== undefined && wSource > 0) consensus = (1 - wSource) * parts.rank + wSource * parts.source;
  else consensus = parts.rank ?? (wSource > 0 ? parts.source : undefined);
  let raw: number;
  if (consensus !== undefined && parts.usage !== undefined) {
    // Usage counts for less when it is mostly prior (few games of the player's own history).
    const wRank = fit.params.rankWeight[pos];
    const wUsage = (1 - wRank) * inp.usage!.weight;
    raw = (wRank * consensus + wUsage * parts.usage) / (wRank + wUsage);
  } else {
    raw = consensus ?? parts.usage ?? 0;
  }
  raw *= parts.market;
  const cal = applyCalibration(fit.calibration[pos], raw);
  let mean = cal.mean;
  if (fit.level && inp.level !== undefined) {
    mean = applyLevel(fit.level, inp.level, mean);
    parts.level = inp.level;
  }
  return { rawIfPlays: raw, meanIfPlays: mean, sdIfPlays: cal.sd, pPlay: inp.pPlay, mean: mean * inp.pPlay, parts };
}

/**
 * The projected (fractional) stat line the usage part is scored on. Today it is returned unchanged for every position:
 * linear rules apply as is, and a defense's points-allowed bracket is scored at the bracket its projected mean falls in,
 * not at the expected bracket score over the spread of points allowed. The brackets are steps, so the two differ (a
 * small DEF bias). Scoring the expectation (say under Normal(mean, 9)) would change every DEF forecast, so it waits for
 * a backtest that beats v1.2 (MODEL.md). Audit BUG-074 corrected this comment, which used to say the expectation was
 * taken; `pos` stays for that refinement.
 */
export function projectedStats(stats: StatLine, _pos: FantasyPosition): StatLine {
  return stats;
}
