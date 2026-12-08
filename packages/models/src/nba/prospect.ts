/**
 * College seasons for the prospect rating (docs/PROSPECT-RATING.md): sportsdataverse's men's college box scores (CC BY)
 * summed per player-season, the features the study fitted, and the shipped watch model's score. Shared by the study
 * (`@fa/backtest` `prospect.ts`) and the nightly watch list (apps/worker).
 */


/** One college box-score row, as the sportsdataverse parquet gives it (numbers may come as strings). */
export type CollegeBoxRow = Record<string, unknown>;

/**
 * Every column `collegeSeasons` reads (a test holds it to that): the nightly watch list reads only these from each
 * season's file (`parquetColumnRows`), since the whole file as rows does not fit the 1 GB job (Dec 6-7 2026).
 */
export const COLLEGE_BOX_COLUMNS = [
  "game_id",
  "athlete_id",
  "athlete_display_name",
  "team_id",
  "team_location",
  "team_display_name",
  "team_score",
  "opponent_team_score",
  "did_not_play",
  "minutes",
  "points",
  "rebounds",
  "assists",
  "steals",
  "blocks",
  "turnovers",
  "field_goals_attempted",
  "three_point_field_goals_attempted",
  "free_throws_attempted",
] as const;

export interface CollegeSeason {
  athleteId: string;
  name: string;
  season: number;
  teamId: string;
  /** The team's name as the box scores give it (location), when read. */
  teamName?: string;
  games: number;
  min: number;
  pts: number;
  reb: number;
  ast: number;
  stl: number;
  blk: number;
  tov: number;
  fga: number;
  fg3a: number;
  fta: number;
  /** The team's point margin a game (its unique games that season). */
  teamMargin: number;
  /** Seasons in the files through this one (the first = 1), capped at 4. Set by `numberSeasons`. */
  seasonsSoFar: number;
}

const num = (v: unknown): number => {
  const x = typeof v === "bigint" ? Number(v) : typeof v === "number" ? v : Number(v);
  return Number.isFinite(x) ? x : 0;
};
const truthy = (v: unknown) => v === true || v === "true" || v === "TRUE";

/** A season's lines from its box rows: a player-game counts when not "did not play" and minutes > 0. */
export function collegeSeasons(rows: Iterable<CollegeBoxRow>, season: number): CollegeSeason[] {
  const margin = new Map<string, Map<string, number>>();
  const by = new Map<string, CollegeSeason & { teams: Map<string, number> }>();
  const teamNames = new Map<string, string>();
  for (const r of rows) {
    const team = String(r.team_id ?? "");
    const game = String(r.game_id ?? "");
    if (team && game && r.team_score !== undefined && r.team_score !== null) {
      const m = margin.get(team) ?? new Map<string, number>();
      m.set(game, num(r.team_score) - num(r.opponent_team_score));
      margin.set(team, m);
    }
    if (team && !teamNames.has(team) && (r.team_location || r.team_display_name)) teamNames.set(team, String(r.team_location ?? r.team_display_name));
    if (truthy(r.did_not_play) || !(num(r.minutes) > 0)) continue;
    const id = String(r.athlete_id ?? "");
    if (!id) continue;
    const s = by.get(id) ?? { athleteId: id, name: String(r.athlete_display_name ?? id), season, teamId: team, games: 0, min: 0, pts: 0, reb: 0, ast: 0, stl: 0, blk: 0, tov: 0, fga: 0, fg3a: 0, fta: 0, teamMargin: 0, seasonsSoFar: 1, teams: new Map<string, number>() };
    s.games++;
    s.min += num(r.minutes);
    s.pts += num(r.points);
    s.reb += num(r.rebounds);
    s.ast += num(r.assists);
    s.stl += num(r.steals);
    s.blk += num(r.blocks);
    s.tov += num(r.turnovers);
    s.fga += num(r.field_goals_attempted);
    s.fg3a += num(r.three_point_field_goals_attempted);
    s.fta += num(r.free_throws_attempted);
    s.teams.set(team, (s.teams.get(team) ?? 0) + 1);
    by.set(id, s);
  }
  const out: CollegeSeason[] = [];
  for (const s of by.values()) {
    // His team: the one he played most games for.
    const team = [...s.teams].sort((a, b) => b[1] - a[1])[0]?.[0] ?? s.teamId;
    const m = [...(margin.get(team)?.values() ?? [])];
    const { teams: _, ...rest } = s;
    out.push({ ...rest, teamId: team, ...(teamNames.has(team) ? { teamName: teamNames.get(team)! } : {}), teamMargin: m.length ? m.reduce((x, y) => x + y, 0) / m.length : 0 });
  }
  return out;
}

/** Sets `seasonsSoFar` across seasons (first season in the files = 1, capped at 4). */
export function numberSeasons(bySeason: ReadonlyMap<number, CollegeSeason[]>): void {
  const seen = new Map<string, number>();
  for (const season of [...bySeason.keys()].sort((a, b) => a - b)) {
    for (const s of bySeason.get(season)!) {
      const k = (seen.get(s.athleteId) ?? 0) + 1;
      seen.set(s.athleteId, k);
      s.seasonsSoFar = Math.min(4, k);
    }
  }
}

export const qualifiesWith = (s: CollegeSeason, minGames: number, minMpg: number): boolean => s.games >= minGames && s.games > 0 && s.min / s.games >= minMpg;

export const PROSPECT_FEATURES = ["pts40", "reb40", "ast40", "stl40", "blk40", "tov40", "fg3a40", "ts", "ftr", "mpg", "games", "seasonsSoFar", "teamMargin"] as const;

export function prospectFeatures(s: CollegeSeason): number[] {
  const per40 = (x: number) => (s.min > 0 ? (40 * x) / s.min : 0);
  const tsa = 2 * (s.fga + 0.44 * s.fta);
  return [per40(s.pts), per40(s.reb), per40(s.ast), per40(s.stl), per40(s.blk), per40(s.tov), per40(s.fg3a), tsa > 0 ? s.pts / tsa : 0, s.fga > 0 ? s.fta / s.fga : 0, s.min / s.games, s.games, s.seasonsSoFar, s.teamMargin];
}

/** The watch model as shipped (`fixtures/models/prospect-rating-v1.json`, written by `pnpm backtest:prospect --write-fit`). */
export interface ProspectModel {
  version: string;
  fittedAt: string;
  features: string[];
  mean: number[];
  sd: number[];
  /** Intercept first, then one coefficient per standardized feature. */
  coef: number[];
  alpha: number;
  seasons: [number, number];
  minGames: number;
  minMpg: number;
  notes?: string[];
}

/** Expected league points over the next four NBA seasons (study B's outcome). */
export function prospectScore(m: ProspectModel, s: CollegeSeason): number {
  const x = prospectFeatures(s);
  return x.reduce((acc, v, j) => acc + (m.coef[j + 1] ?? 0) * ((v - m.mean[j]!) / (m.sd[j] || 1)), m.coef[0] ?? 0);
}
