import { readFileSync } from "node:fs";
import type { NbaGame, NbaPlayerGame } from "@fa/ingest";
import { requireRuleset } from "@fa/rules";
import { describe, expect, it } from "vitest";
import { type MatchupPlayer, matchupOdds, nbaPointsSd } from "../src/nba";

const ruleset = requireRuleset(JSON.parse(readFileSync(new URL("../../../leagues/hawks/ruleset.v1.json", import.meta.url), "utf8")));
const sched = (gameDate: string, home: "ATL" | "BOS", away: "ATL" | "BOS"): NbaGame => ({ id: `${gameDate}-${home}`, season: 2027, seasonType: 2, gameDate, tipoff: new Date(`${gameDate}T23:30:00Z`), home, away, completed: false });
const row = (gameDate: string, pts: number): NbaPlayerGame => ({ gameId: gameDate, season: 2027, seasonType: 2, gameDate, athleteId: "x", name: "x", team: "ATL", opponent: "BOS", home: true, position: "G", starter: true, dnp: false, stats: { min: 30, pts, reb: 0, oreb: 0, dreb: 0, ast: 0, stl: 0, blk: 0, tov: 0, fgm: 0, fga: 0, fg_miss: 0, fg3m: 0, fg3a: 0, ftm: 0, fta: 0, ft_miss: 0, pf: 0, plus_minus: 0 } });

function team(prefix: string, t: "ATL" | "BOS", perGame: number, n = 8): MatchupPlayer[] {
  const pos = [["G"], ["G"], ["F"], ["F"], ["C"], ["G", "F"], ["F", "C"], ["G"]];
  return Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, name: `${prefix}${i}`, positions: pos[i % pos.length]!, team: t, perGame, pPlay: 1 }));
}

describe("matchup odds", () => {
  it("nbaPointsSd: the spread of points over games played, needing 3 games", () => {
    expect(nbaPointsSd([row("2026-10-22", 10), row("2026-10-24", 20)], ruleset, "G")).toBeUndefined();
    const s = nbaPointsSd([row("2026-10-22", 10), row("2026-10-24", 20), row("2026-10-26", 30)], ruleset, "G", 0)!;
    expect(s.mean).toBeCloseTo(20, 6);
    expect(s.sd).toBeCloseTo(Math.sqrt(200 / 3), 6);
    expect(s.games).toBe(3);
  });
  it("favours the side with more games and more points; equal sides are a coin flip; reproducible by seed", () => {
    const schedule = [sched("2026-11-01", "ATL", "BOS"), sched("2026-11-02", "ATL", "BOS")];
    const even = matchupOdds({ ruleset, schedule, dates: ["2026-11-01", "2026-11-02"], me: team("m", "ATL", 20), them: team("t", "BOS", 20), draws: 4000 });
    expect(even.pWin).toBeGreaterThan(0.45);
    expect(even.pWin).toBeLessThan(0.55);
    expect(even.me.expected).toBeCloseTo(2 * 6 * 20, 6);
    expect(even.me.days[0]!.starters).toHaveLength(6);
    const better = matchupOdds({ ruleset, schedule, dates: ["2026-11-01", "2026-11-02"], me: team("m", "ATL", 26), them: team("t", "BOS", 20), draws: 4000 });
    expect(better.pWin).toBeGreaterThan(0.85);
    const oneDay = matchupOdds({ ruleset, schedule: [sched("2026-11-01", "ATL", "BOS")], dates: ["2026-11-01", "2026-11-02"], me: team("m", "ATL", 20), them: team("t", "BOS", 20), draws: 1000 });
    expect(oneDay.me.days[1]!.starters).toHaveLength(0);
    const again = matchupOdds({ ruleset, schedule, dates: ["2026-11-01", "2026-11-02"], me: team("m", "ATL", 26), them: team("t", "BOS", 20), draws: 4000 });
    expect(again.pWin).toBe(better.pWin);
    expect(better.me.p10).toBeLessThan(better.me.expected);
    expect(better.me.p90).toBeGreaterThan(better.me.expected);
  });
});
