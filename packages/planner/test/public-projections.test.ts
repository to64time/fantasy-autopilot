/**
 * Review D1: Sleeper's and ESPN's weekly projections, scored under the league's rules and keyed by our id, ride along
 * in the source log (logged only; nothing decides on them).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseTeamPage, rosterFromTeamPage } from "@fa/connector-yahoo";
import { parseCsv, parseEspnProjections, parseGames, parseSleeper, parseWeeklyEcr, teamGames } from "@fa/ingest";
import type { PlayerWeekFact } from "@fa/models";
import { fixtureCrosswalkPath, indexFromCrosswalkFile } from "@fa/players";
import { requireRuleset } from "@fa/rules";
import { scoreStatLine } from "@fa/scoring";
import { type LiveFit, espnPoints, planWeek, sleeperPoints } from "../src/index";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const read = (p: string) => readFileSync(`${root}${p}`, "utf8");
const ruleset = requireRuleset(JSON.parse(read("leagues/hypeseason/ruleset.v1.json")));
const fit = JSON.parse(read("fixtures/models/nfl-v1.json")) as LiveFit;
const index = indexFromCrosswalkFile(fixtureCrosswalkPath(2026));
const tg = teamGames(parseGames(parseCsv(read("fixtures/ingest/games-2026-w01-w06.csv"))).filter((g) => g.season === 2026));
const ecr = parseWeeklyEcr(parseCsv(read("fixtures/ingest/fp-weekly-2026-10-10.csv")));
const snap = rosterFromTeamPage({ leagueId: "hypeseason", period: { season: 2026, week: 5 }, rows: parseTeamPage(read("fixtures/hypeseason/yahoo/team-6-w05.html")).rows, ruleset, index });

const withSleeper = snap.players.map((p) => index.get(p.id)).find((r) => r?.sleeperId && r.position !== "DEF")!;
const withEspn = snap.players.map((p) => index.get(p.id)).find((r) => r?.espnId && ["QB", "RB", "WR", "TE"].includes(r.position))!;
const def = snap.players.find((p) => p.position === "DEF");

describe("public projections (review D1)", () => {
  it("scores Sleeper rows under the league's rules, a defense by its team code", () => {
    const rows = parseSleeper([
      { player_id: withSleeper.sleeperId, stats: { rush_yd: 60, rec: 3, rec_yd: 20, pts_half_ppr: 99 } },
      ...(def ? [{ player_id: def.team ?? def.id.replace("DEF:", ""), stats: { sack: 3, pts_allow: 17 } }] : []),
      { player_id: "no-such-player", stats: { rush_yd: 100 } },
    ]);
    const pts = sleeperPoints(rows, index, ruleset);
    expect(pts.get(withSleeper.id)).toBeCloseTo(scoreStatLine(ruleset, withSleeper.position, rows[0]!.stats).total, 2);
    if (def) expect(pts.get(def.id)).toBeCloseTo(scoreStatLine(ruleset, "DEF", rows[1]!.stats).total, 2);
    expect(pts.size).toBe(def ? 2 : 1);
  });

  it("resolves ESPN rows by ESPN id, else by exact name", () => {
    const kona = { players: [{ player: { id: Number(withEspn.espnId), fullName: "A Name ESPN Spells Differently", defaultPositionId: { QB: 1, RB: 2, WR: 3, TE: 4 }[withEspn.position as "QB"], stats: [{ statSourceId: 1, scoringPeriodId: 5, stats: { "24": 50, "53": 4, "42": 40 } }, { statSourceId: 0, scoringPeriodId: 5, stats: { "24": 999 } }] } }] };
    const rows = parseEspnProjections(kona, 5);
    expect(rows[0]!.espnId).toBe(withEspn.espnId);
    const pts = espnPoints(rows, index, ruleset);
    expect(pts.get(withEspn.id)).toBeCloseTo(scoreStatLine(ruleset, withEspn.position, rows[0]!.stats).total, 2);
    const byName = espnPoints([{ name: withEspn.name, position: withEspn.position, stats: rows[0]!.stats }], index, ruleset);
    expect(byName.get(withEspn.id)).toBe(pts.get(withEspn.id));
  });

  it("logs them beside ours and Yahoo's, and leaves the plan's decisions alone", () => {
    const base = {
      leagueId: "hypeseason", ruleset, fit, index, period: { season: 2026, week: 5 }, now: new Date("2026-10-10T18:00:00Z"), rosters: new Map([[6, snap.players]]), myTeam: 6,
      factsThisSeason: [] as PlayerWeekFact[], factsLastSeason: [] as PlayerWeekFact[], ecr, injuries: [], teamGames: tg, draws: 500,
      rosterImport: { fetchedAt: new Date("2026-10-10T17:00:00Z"), periodKey: "2026-w05" },
    };
    const sleeper = new Map([[withSleeper.id, 12.34]]);
    const espn = new Map([[withEspn.id, 9.87]]);
    const plain = planWeek(base);
    const logged = planWeek({ ...base, publicProjections: { sleeper, espn } });
    const entry = (id: string) => logged.sourceLog!.entries.find((e) => e.playerId === id)!;
    expect(entry(withSleeper.id).sleeper).toBe(12.34);
    expect(entry(withEspn.id).espn).toBe(9.87);
    expect(logged.sourceLog!.entries.filter((e) => e.sleeper !== undefined)).toHaveLength(1);
    expect(logged.lineup).toEqual(plain.lineup);
  });
});
