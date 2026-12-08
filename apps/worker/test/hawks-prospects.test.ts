import { describe, expect, it } from "vitest";
import { COLLEGE_BOX_COLUMNS, type CollegeSeason, collegeSeasons, prospectFeatures } from "@fa/models";
import { prospectModel, watchList } from "../src/lib/hawks-prospects";

const player = (id: string, season: number, games: number, pts: number, reb = 6): CollegeSeason => ({ athleteId: id, name: `P${id}`, season, teamId: "1", teamName: "State", games, min: games * 30, pts: games * pts, reb: games * reb, ast: games * 2, stl: games, blk: games, tov: games * 2, fga: games * 12, fg3a: games * 3, fta: games * 4, teamMargin: 5, seasonsSoFar: 1 });

describe("the college watch list (docs/PROSPECT-RATING.md, Kyle: shown at 15 games)", () => {
  const model = prospectModel();

  it("sums seasons from only the columns the nightly read keeps (COLLEGE_BOX_COLUMNS; the whole file OOM-killed the sweep, Dec 6-7 2026)", () => {
    const read = new Set<string>();
    const watched = (r: Record<string, unknown>) => new Proxy(r, { get: (t, k) => (typeof k === "string" && read.add(k), Reflect.get(t, k)) });
    const row = (game: string, id: string, min: number, extra: Record<string, unknown> = {}) => ({ game_id: game, athlete_id: id, athlete_display_name: `P${id}`, team_id: 7, team_location: "State", team_display_name: "State Bears", team_score: 70, opponent_team_score: 61, did_not_play: false, minutes: min, points: 12, rebounds: 5, assists: 2, steals: 1, blocks: 1, turnovers: 2, field_goals_attempted: 9, three_point_field_goals_attempted: 3, free_throws_attempted: 4, season_type: 2, home_away: "home", ...extra });
    const rows = [row("g1", "1", 30), row("g2", "1", 28), row("g1", "2", 0, { did_not_play: true }), row("g2", "3", 12, { team_score: null })].map(watched);
    const seasons = collegeSeasons(rows, 2027);
    expect(seasons.find((s) => s.athleteId === "1")).toMatchObject({ games: 2, min: 58, pts: 24, teamName: "State", teamMargin: 9 });
    expect([...read].filter((k) => !(COLLEGE_BOX_COLUMNS as readonly string[]).includes(k))).toEqual([]);
  });

  it("reads the shipped model: 13 features, an intercept and one coefficient each", () => {
    expect(model.version).toBe("prospect-rating-v1");
    expect(model.coef).toHaveLength(model.features.length + 1);
    expect(model.mean).toHaveLength(prospectFeatures(player("x", 2027, 10, 10)).length);
  });

  it("lists nobody until a player has 15 games, and says so", () => {
    const w = watchList(new Map([[2027, [player("a", 2027, 9, 20)]]]), 2027, model);
    expect(w.rows).toHaveLength(0);
    expect(w.note).toMatch(/the most: 9/);
  });

  it("ranks players with 15+ games by score and counts their seasons from the files before", () => {
    const seasons = new Map<number, CollegeSeason[]>([
      [2026, [player("b", 2026, 30, 15)]],
      [2027, [player("a", 2027, 15, 25, 10), player("b", 2027, 16, 12), player("c", 2027, 14, 30)]],
    ]);
    const w = watchList(seasons, 2027, model);
    expect(w.rows.map((r) => r.name).sort()).toEqual(["Pa", "Pb"]);
    expect(w.rows[0]!.score).toBeGreaterThanOrEqual(w.rows[1]!.score);
    expect(w.rows.find((r) => r.name === "Pb")!.seasonsSoFar).toBe(2);
    expect(w.rows[0]).toMatchObject({ rank: 1, team: "State" });
  });
});
