/**
 * Usage inputs: offensive snap share (nflverse snap counts) and expected fantasy points / role
 * quality (ffopportunity). Both are per player-week and keyed by gsis id where available.
 * Snap counts carry a PFR id, not gsis, so they are joined by player name + team + position.
 */
import { normalizeName, normalizeTeam } from "@fa/players";
import { type Row, num } from "./csv";

export interface SnapRow {
  season: number;
  week: number;
  name: string;
  nameKey: string;
  pfrId: string;
  team: string;
  position: string;
  offenseSnaps: number;
  offensePct: number;
}

export function parseSnapCounts(rows: Iterable<Row>): SnapRow[] {
  const out: SnapRow[] = [];
  for (const r of rows) {
    if (r.game_type !== "REG") continue;
    const season = num(r, "season");
    const week = num(r, "week");
    if (season === undefined || week === undefined || !r.player) continue;
    out.push({
      season,
      week,
      name: r.player,
      nameKey: normalizeName(r.player),
      pfrId: r.pfr_player_id ?? "",
      team: normalizeTeam(r.team) ?? r.team ?? "",
      position: r.position ?? "",
      offenseSnaps: num(r, "offense_snaps") ?? 0,
      offensePct: num(r, "offense_pct") ?? 0,
    });
  }
  return out;
}

export interface ExpectedPointsRow {
  season: number;
  week: number;
  gsisId: string;
  name: string;
  team: string;
  position: string;
  passAttempts: number;
  targets: number;
  carries: number;
  receptions: number;
  /** Expected (opportunity-based) stats from ffopportunity's models. */
  expPassYards: number;
  expRecYards: number;
  expRushYards: number;
  expPassTd: number;
  expRecTd: number;
  expRushTd: number;
  expReceptions: number;
  expPassCompletions: number;
  expPassInt: number;
  /** ffopportunity's own fantasy-point totals (its default scoring), actual and expected. */
  fantasyPoints: number;
  expFantasyPoints: number;
}

export function parseExpectedPoints(rows: Iterable<Row>): ExpectedPointsRow[] {
  const out: ExpectedPointsRow[] = [];
  for (const r of rows) {
    const season = num(r, "season");
    const week = num(r, "week");
    if (season === undefined || week === undefined || !r.player_id) continue;
    out.push({
      season,
      week,
      gsisId: r.player_id,
      name: r.full_name ?? "",
      team: normalizeTeam(r.posteam) ?? r.posteam ?? "",
      position: r.position ?? "",
      passAttempts: num(r, "pass_attempt") ?? 0,
      targets: num(r, "rec_attempt") ?? 0,
      carries: num(r, "rush_attempt") ?? 0,
      receptions: num(r, "receptions") ?? 0,
      expPassYards: num(r, "pass_yards_gained_exp") ?? 0,
      expRecYards: num(r, "rec_yards_gained_exp") ?? 0,
      expRushYards: num(r, "rush_yards_gained_exp") ?? 0,
      expPassTd: num(r, "pass_touchdown_exp") ?? 0,
      expRecTd: num(r, "rec_touchdown_exp") ?? 0,
      expRushTd: num(r, "rush_touchdown_exp") ?? 0,
      expReceptions: num(r, "receptions_exp") ?? 0,
      expPassCompletions: num(r, "pass_completions_exp") ?? 0,
      expPassInt: num(r, "pass_interception_exp") ?? 0,
      fantasyPoints: num(r, "total_fantasy_points") ?? 0,
      expFantasyPoints: num(r, "total_fantasy_points_exp") ?? 0,
    });
  }
  return out;
}
