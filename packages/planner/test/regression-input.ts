/**
 * A fixed week-6 plan input (the same league as planner.test.ts) and the numbers a plan and the
 * rest-of-season values produce from it. `packages/planner/test/fixtures/regression-w06.json` holds
 * the numbers as the planner produced them before the availability work (commit 31ff320); the
 * regression test asserts they are unchanged while the fit carries no hazard block.
 */
import { readFileSync } from "node:fs";
import type { ImportedPlayer } from "@fa/connector-manual";
import type { EcrRow, TeamGameView } from "@fa/ingest";
import { PlayerIndex, type FantasyPosition } from "@fa/players";
import { requireRuleset } from "@fa/rules";
import { type LiveFit, type PlanInput, planWeek, restOfSeason, tradeContext } from "../src/index";

const root = new URL("../../../", import.meta.url).pathname;
export const ruleset = requireRuleset(JSON.parse(readFileSync(`${root}leagues/hypeseason/ruleset.v1.json`, "utf8")));
export const fit = JSON.parse(readFileSync(`${root}fixtures/models/nfl-v1.json`, "utf8")) as LiveFit;

const game = (team: string, opponent: string, kickoff: string, implied = 23): TeamGameView => ({
  team: team as never, opponent: opponent as never, home: true, kickoff: new Date(kickoff), gameId: `2026_06_${opponent}_${team}`, impliedTotal: implied, favoredBy: 0, total: 46, final: false,
});
const teamGames = new Map<string, TeamGameView>();
for (const [t, o, k, imp] of [["BUF", "LA", "2026-10-15T00:15:00Z", 28], ["LA", "BUF", "2026-10-15T00:15:00Z", 24], ["DET", "KC", "2026-10-18T17:00:00Z", 26], ["KC", "DET", "2026-10-18T17:00:00Z", 25], ["NYJ", "MIA", "2026-10-18T17:00:00Z", 20], ["MIA", "NYJ", "2026-10-18T17:00:00Z", 20], ["SEA", "ARI", "2026-10-18T20:25:00Z", 22], ["ARI", "SEA", "2026-10-18T20:25:00Z", 22]] as const) {
  teamGames.set(`2026|6|${t}`, game(t, o, k, imp));
}
// Week 7 games too, so a later week has a schedule (and CIN's bye in week 6 is a bye, not an unknown week).
for (const t of ["BUF", "LA", "DET", "KC", "NYJ", "MIA", "SEA", "ARI", "CIN"]) {
  teamGames.set(`2026|7|${t}`, { ...game(t, "XX", "2026-10-25T17:00:00Z"), gameId: `2026_07_XX_${t}`, impliedTotal: undefined });
}

const mk = (id: string, name: string, position: FantasyPosition, team: string, slot: string, status?: string): ImportedPlayer => ({
  id, name, positions: [position], position, team, slot, status, bye: false, matchedVia: "test",
});
export const mine: ImportedPlayer[] = [
  mk("qb1", "Josh Allen", "QB", "BUF", "QB"),
  mk("rb1", "Jahmyr Gibbs", "RB", "DET", "RB"), mk("rb2", "Breece Hall", "RB", "NYJ", "RB", "Q"),
  mk("wr1", "Amon-Ra St. Brown", "WR", "DET", "WR"), mk("wr2", "Garrett Wilson", "WR", "NYJ", "WR", "O"),
  mk("te1", "Sam LaPorta", "TE", "DET", "TE"), mk("wr3", "Puka Nacua", "WR", "LA", "W/T"), mk("rb3", "Kenneth Walker", "RB", "SEA", "W/R"),
  mk("k1", "Tyler Bass", "K", "BUF", "K"), mk("DEF:CIN", "CIN D/ST", "DEF", "CIN", "DEF"),
  mk("wr4", "Marvin Harrison", "WR", "ARI", "BN"), mk("wr5", "Tee Higgins", "WR", "CIN", "BN"), mk("te2", "Trey McBride", "TE", "ARI", "BN"),
  mk("rb4", "Zach Charbonnet", "RB", "SEA", "BN"), mk("qb2", "Matthew Stafford", "QB", "LA", "BN"), mk("DEF:NYJ", "NYJ D/ST", "DEF", "NYJ", "BN"),
];
export const theirs: ImportedPlayer[] = [
  mk("oqb", "Jared Goff", "QB", "DET", "QB"), mk("orb1", "Isiah Pacheco", "RB", "KC", "RB"), mk("orb2", "De'Von Achane", "RB", "MIA", "RB"),
  mk("owr1", "Tyreek Hill", "WR", "MIA", "WR"), mk("owr2", "Rashee Rice", "WR", "KC", "WR"), mk("ote", "Travis Kelce", "TE", "KC", "TE"),
  mk("owr3", "Jaylen Waddle", "WR", "MIA", "W/T"), mk("orb3", "Kyren Williams", "RB", "LA", "W/R"), mk("ok", "Harrison Butker", "K", "KC", "K"), mk("DEF:DET", "DET D/ST", "DEF", "DET", "DEF"),
  mk("orb4", "Braelon Allen", "RB", "NYJ", "BN", "IR"),
];
const ecr = (fantasyprosId: string, name: string, position: FantasyPosition, team: string, rank: number): EcrRow => ({ scrapeDate: "2026-10-09", fantasyprosId, name, position, team: team as never, ecr: rank });
const ecrRows: EcrRow[] = [
  ecr("1", "Josh Allen", "QB", "BUF", 1), ecr("2", "Jared Goff", "QB", "DET", 8), ecr("3", "Matthew Stafford", "QB", "LA", 14),
  ecr("4", "Jahmyr Gibbs", "RB", "DET", 2), ecr("5", "Breece Hall", "RB", "NYJ", 9), ecr("6", "Kenneth Walker", "RB", "SEA", 15), ecr("7", "Zach Charbonnet", "RB", "SEA", 45),
  ecr("8", "Isiah Pacheco", "RB", "KC", 12), ecr("9", "De'Von Achane", "RB", "MIA", 6), ecr("10", "Kyren Williams", "RB", "LA", 7),
  ecr("11", "Amon-Ra St. Brown", "WR", "DET", 3), ecr("12", "Garrett Wilson", "WR", "NYJ", 10), ecr("13", "Puka Nacua", "WR", "LA", 5), ecr("14", "Marvin Harrison", "WR", "ARI", 20),
  ecr("15", "Tyreek Hill", "WR", "MIA", 4), ecr("16", "Rashee Rice", "WR", "KC", 12), ecr("17", "Jaylen Waddle", "WR", "MIA", 18),
  ecr("18", "Sam LaPorta", "TE", "DET", 3), ecr("19", "Trey McBride", "TE", "ARI", 2), ecr("20", "Travis Kelce", "TE", "KC", 4),
  ecr("21", "Tyler Bass", "K", "BUF", 4), ecr("22", "Harrison Butker", "K", "KC", 2), ecr("23", "Jason Myers", "K", "SEA", 9),
  ecr("30", "New York Jets", "DEF", "NYJ", 5), ecr("31", "Detroit Lions", "DEF", "DET", 3), ecr("32", "Miami Dolphins", "DEF", "MIA", 9), ecr("33", "Cincinnati Bengals", "DEF", "CIN", 12),
];
const priorEcr: EcrRow[] = [
  { scrapeDate: "2026-10-02", fantasyprosId: "40", name: "Tee Higgins", position: "WR", team: "CIN" as never, ecr: 8 },
  { scrapeDate: "2026-10-02", fantasyprosId: "41", name: "Braelon Allen", position: "RB", team: "NYJ" as never, ecr: 30 },
];

export function regressionInput(): PlanInput {
  return {
    leagueId: "hypeseason", ruleset, fit, index: new PlayerIndex([{ id: "k-myers", name: "Jason Myers", position: "K", team: "SEA" }]), period: { season: 2026, week: 6 },
    rosters: new Map([[6, mine], [4, theirs]]), myTeam: 6, opponentTeam: 4, now: new Date("2026-10-14T12:00:00Z"),
    factsThisSeason: [], factsLastSeason: [], ecr: ecrRows, priorEcr, injuries: [], teamGames, draws: 2000,
  };
}

/** The numbers under test, rounded to 9 decimals so the JSON is stable across platforms. */
export function regressionNumbers(input: PlanInput = regressionInput()): Record<string, unknown> {
  const plan = planWeek(input);
  const ros = restOfSeason(input);
  const ctx = tradeContext(input);
  const r = (x: number) => Number(x.toFixed(9));
  return {
    lineup: plan.lineup,
    myTotal: Object.fromEntries(Object.entries(plan.myTotal).map(([k, v]) => [k, r(v)])),
    winProbability: r(plan.winProbability!),
    forecasts: Object.fromEntries(Object.entries(plan.forecasts).map(([id, f]) => [id, { pPlay: r(f.pPlay), meanIfPlays: r(f.meanIfPlays), expected: r(f.expected) }])),
    valuable: plan.valuable?.map((v) => v.id),
    restOfSeason: Object.fromEntries([...ros.players].map(([id, p]) => [id, { weekly: p.weekly.map(r), total: r(p.total) }])),
    tradeWeekly: Object.fromEntries([...ctx.players].map(([t, ps]) => [t, ps.map((p) => ({ id: p.id, weekly: p.weekly.map(r) }))])),
  };
}
