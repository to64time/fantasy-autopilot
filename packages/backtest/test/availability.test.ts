import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type EcrRow, type Game, teamGames } from "@fa/ingest";
import type { PlayerWeekFact } from "@fa/models";
import { requireRuleset } from "@fa/rules";
import { scoreStatLine } from "@fa/scoring";
import { handcuffPairs } from "../src/handcuff";
import { healthySamples, rankBand } from "../src/availability";
import type { SeasonData } from "../src/load";

const ruleset = requireRuleset(JSON.parse(readFileSync(new URL("../../../leagues/hypeseason/ruleset.v1.json", import.meta.url), "utf8")));

function game(week: number, home: string, away: string): Game {
  return { gameId: `2024_${week}_${away}_${home}`, season: 2024, week, gameType: "REG", gameday: "2024-09-08", gametime: "13:00", kickoff: new Date("2024-09-08T17:00:00Z"), home: home as Game["home"], away: away as Game["away"] };
}
function fact(week: number, id: string, position: PlayerWeekFact["position"], team: string, rushYd: number, played = true): PlayerWeekFact {
  return { season: 2024, week, id, name: id, position, team: team as PlayerWeekFact["team"], stats: played ? { rush_yd: rushYd } : {}, played };
}
function ecr(id: string, position: EcrRow["position"], rank: number): EcrRow & { id: string } {
  return { id, scrapeDate: "2024-09-06", fantasyprosId: id, name: id, position, ecr: rank };
}

/**
 * Two teams, four weeks; BUF is on a bye in week 3. KC's lead back "lead" (rank 5) sits in week 3
 * and the backup "back" (rank 30) scores 100 rushing yards that week, 20 otherwise. BUF's "wr1" is
 * Questionable in week 1 (so not a healthy sample that week) and never appears in week 4.
 */
function season(): SeasonData {
  const games = [game(1, "KC", "BUF"), game(2, "BUF", "KC"), game(3, "KC", "LA"), game(4, "KC", "BUF"), game(4, "LA", "DEN")];
  const facts: PlayerWeekFact[] = [
    fact(1, "lead", "RB", "KC", 80), fact(2, "lead", "RB", "KC", 120), fact(4, "lead", "RB", "KC", 100),
    fact(1, "back", "RB", "KC", 20), fact(2, "back", "RB", "KC", 20), fact(3, "back", "RB", "KC", 100), fact(4, "back", "RB", "KC", 20),
    fact(1, "wr1", "WR", "BUF", 10), fact(2, "wr1", "WR", "BUF", 10),
  ];
  const byWeek = new Map<number, Map<string, PlayerWeekFact>>();
  const byPlayer = new Map<string, PlayerWeekFact[]>();
  for (const f of facts) {
    if (!byWeek.has(f.week)) byWeek.set(f.week, new Map());
    byWeek.get(f.week)!.set(f.id, f);
    if (!byPlayer.has(f.id)) byPlayer.set(f.id, []);
    byPlayer.get(f.id)!.push(f);
  }
  const page = () => new Map([["lead", ecr("lead", "RB", 5)], ["back", ecr("back", "RB", 30)], ["wr1", ecr("wr1", "WR", 20)]]);
  return {
    season: 2024, facts, byWeek, byPlayer, expected: [], expectedByPlayer: new Map(),
    injuries: [{ season: 2024, week: 1, gsisId: "wr1", team: "BUF", position: "WR", name: "wr1", status: "Q", practice: "limited" }],
    rosters: new Map(), ecr: new Map([[1, page()], [2, page()], [3, page()], [4, page()]]), ros: new Map(), espn: new Map(), teamGames: teamGames(games), weeks: [1, 2, 3, 4],
  };
}

describe("healthy-player samples (study A-i)", () => {
  it("takes untagged ranked players with a game, one row per later week the team plays, outcome = appeared", () => {
    const rows = healthySamples(season(), 14);
    const lead = rows.filter((r) => r.id === "lead").map((r) => `${r.week}+${r.ahead}:${r.played ? 1 : 0}`);
    // Week 1 → 2 (played), 3 (sat), 4 (played); week 2 → 3 (sat), 4; week 3 → 4 (he is untagged on the page and KC plays, so still a sample even though he sat).
    expect(lead).toEqual(["1+1:1", "1+2:0", "1+3:1", "2+1:0", "2+2:1", "3+1:1"]);
    expect(rows.find((r) => r.id === "lead")!.tier).toBe("start");
    expect(rows.find((r) => r.id === "back")!.tier).toBe("start");
    expect(rows.find((r) => r.id === "lead")!.band).toBe("top12");
    expect(rows.find((r) => r.id === "back")!.band).toBe("rest");
    // wr1: Questionable in week 1 (no sample that week); from week 2, BUF's bye in week 3 is skipped and he is not in the week-4 box score.
    const wr = rows.filter((r) => r.id === "wr1").map((r) => `${r.week}+${r.ahead}:${r.played ? 1 : 0}`);
    expect(wr).toEqual(["2+2:0"]);
    expect(rankBand(12)).toBe("top12");
    expect(rankBand(13)).toBe("rest");
  });
});

describe("handcuff pairs (study A-i, A4)", () => {
  it("pairs a team's two best-ranked RBs from the previous week's page and records lead-in and lead-out weeks", () => {
    const pairs = handcuffPairs(season(), ruleset, "RB");
    expect(pairs).toHaveLength(1);
    const p = pairs[0]!;
    // Week 2 is lead-in (the week-1 page names the pair, the lead was active in week 1); week 3 is lead-out; week 4 does not count: the lead sat in week 3, so the pair is not "active in W-1".
    expect(p).toMatchObject({ season: 2024, team: "KC", lead: "lead", backup: "back", leadInWeeks: 1, leadOutWeeks: 1 });
    const pts = (yd: number) => scoreStatLine(ruleset, "RB", { rush_yd: yd }).total;
    expect(p.leadMean).toBeCloseTo(pts(120), 10);
    expect(p.backupInMean).toBeCloseTo(pts(20), 10);
    expect(p.backupOut).toEqual([pts(100)]);
    expect(handcuffPairs(season(), ruleset, "QB")).toEqual([]);
  });
});
