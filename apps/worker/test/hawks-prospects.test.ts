import { describe, expect, it } from "vitest";
import { type CollegeSeason, prospectFeatures } from "@fa/models";
import { prospectModel, watchList } from "../src/lib/hawks-prospects";

const player = (id: string, season: number, games: number, pts: number, reb = 6): CollegeSeason => ({ athleteId: id, name: `P${id}`, season, teamId: "1", teamName: "State", games, min: games * 30, pts: games * pts, reb: games * reb, ast: games * 2, stl: games, blk: games, tov: games * 2, fga: games * 12, fg3a: games * 3, fta: games * 4, teamMargin: 5, seasonsSoFar: 1 });

describe("the college watch list (docs/PROSPECT-RATING.md, Kyle: shown at 15 games)", () => {
  const model = prospectModel();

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
