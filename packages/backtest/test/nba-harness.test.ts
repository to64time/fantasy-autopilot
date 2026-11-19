/**
 * The NBA study harness after the Nov 2 2026 audit: appearance flags as production builds them (BUG-008), the
 * rest-of-season target over the team's schedule (BUG-009), one band for every variant (BUG-035), the lineup study's
 * standard error clustered by game day (BUG-010) and the draft study's unmatched picks (BUG-037).
 */
import { readFileSync } from "node:fs";
import type { NbaGame, NbaPlayerGame, NbaTeam } from "@fa/ingest";
import { type DynastySeason, returnRun } from "@fa/models";
import { nbaAppearances } from "@fa/planner";
import { requireRuleset } from "@fa/rules";
import { describe, expect, it } from "vitest";
import { type DayDetail, type DraftPickRow, type NbaVariant, buildDraftSamples, buildNbaDays, clusteredMeanSe, futureIndex, futurePlayedShare, leaguePriors, lineupStudy, prescore, rosReturnSamples, runPass } from "../src";

const ruleset = requireRuleset(JSON.parse(readFileSync(new URL("../../../leagues/hawks/ruleset.v1.json", import.meta.url), "utf8")));

function row(season: number, gameDate: string, athleteId: string, team: NbaTeam, min: number, pts: number): NbaPlayerGame {
  const opponent: NbaTeam = team === "ATL" ? "BOS" : "ATL";
  return { gameId: `${gameDate}-${team}`, season, seasonType: 2, gameDate, athleteId, name: athleteId, team, opponent, home: team === "ATL", position: "G", starter: min > 20, dnp: min === 0, reason: min === 0 ? "COACH'S DECISION" : undefined, stats: { min, pts, reb: 0, oreb: 0, dreb: 0, ast: 0, stl: 0, blk: 0, tov: 0, fgm: 0, fga: 0, fg_miss: 0, fg3m: 0, fg3a: 0, ftm: 0, fta: 0, ft_miss: 0, pf: 0, plus_minus: 0 } };
}
const day = (year: number, i: number) => new Date(Date.UTC(year, 9, 20 + i)).toISOString().slice(0, 10);
const sched = (season: number, gameDate: string): NbaGame => ({ id: gameDate, season, seasonType: 2, gameDate, tipoff: new Date(`${gameDate}T23:30:00Z`), home: "ATL", away: "BOS", completed: true });

// Season 2026: 30 game days, ATL v BOS every day. "r" plays games 0-4, has no row in games 5-19 (a 15-game absence),
// and plays 20-29; "t" plays for ATL in games 0-9, then for BOS; "a" and "x" always play. Season 2027: 5 game days.
const D26 = Array.from({ length: 30 }, (_, i) => day(2025, i));
const D27 = Array.from({ length: 5 }, (_, i) => day(2026, i));
const games: NbaPlayerGame[] = [];
D26.forEach((d, i) => {
  games.push(row(2026, d, "a", "ATL", 30, 20), row(2026, d, "x", "BOS", 30, 20));
  if (i < 5 || i >= 20) games.push(row(2026, d, "r", "ATL", 28, 14));
  games.push(row(2026, d, "t", i < 10 ? "ATL" : "BOS", 25, 10));
});
D27.forEach((d) => games.push(row(2027, d, "a", "ATL", 30, 20), row(2027, d, "x", "BOS", 30, 20), row(2027, d, "r", "ATL", 28, 14)));
const days = buildNbaDays(games, ruleset);
const samplesOf = (id: string) => days.flatMap((d) => d.samples.filter((s) => s.athleteId === id));

describe("appearance flags (audit BUG-008)", () => {
  it("scores the return day itself and labels it the first game back", () => {
    const r = samplesOf("r");
    const back = r.find((s) => s.gameDate === D26[20])!;
    expect(back).toBeDefined();
    expect(back.played).toBe(true);
    expect(back.appearances).toEqual([...Array<boolean>(5).fill(true), ...Array<boolean>(15).fill(false)]);
    expect(returnRun(back.appearances, 5)).toBe(0);
    const second = r.find((s) => s.gameDate === D26[21])!;
    expect(returnRun(second.appearances, 5)).toBe(1);
    // Out of the pool after 10 missed team games and no row: games 15-19 are not samples, but they are flags. His debut
    // (game 0) is a sample since H0 (audit BUG-145).
    expect(r.filter((s) => s.season === 2026).map((s) => D26.indexOf(s.gameDate))).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, ...Array.from({ length: 10 }, (_, i) => 20 + i)]);
  });
  it("equals production's nbaAppearances for every sample, the flags restarting with each season", () => {
    const history = games.filter((g) => g.athleteId === "r");
    const schedules = new Map([[2026, D26.map((d) => sched(2026, d))], [2027, D27.map((d) => sched(2027, d))]]);
    const r = samplesOf("r");
    expect(r.some((s) => s.season === 2027)).toBe(true);
    for (const s of r) expect(s.appearances).toEqual(nbaAppearances(history, "ATL", schedules.get(s.season)!, s.gameDate));
    expect(r.find((s) => s.gameDate === D27[0])!.appearances).toEqual([]);
  });
});

describe("the rest-of-season target (audit BUG-009)", () => {
  const index = futureIndex(days);
  it("counts the team's next 20 games, a game with no row as not played: 0.25 at the start of a 15-game absence", () => {
    // Games 5-24: no row in 5-19, played 20-24. The next 20 pool samples (5-14 then 20-29) read 0.50.
    expect(futurePlayedShare(index, "r", "ATL", 2026, D26[5]!, 20)).toBeCloseTo(0.25, 12);
    expect(futurePlayedShare(index, "a", "ATL", 2026, D26[0]!, 20)).toBe(1);
  });
  it("stops at the season's end and before his first row for another team", () => {
    // Five games left in 2026: under the 10-game minimum; never carried into 2027.
    expect(futurePlayedShare(index, "a", "ATL", 2026, D26[25]!, 20)).toBeUndefined();
    expect(futurePlayedShare(index, "a", "ATL", 2026, D26[25]!, 20, 1)).toBe(1);
    // "t" leaves for BOS at game 10: his ATL window from game 5 is games 5-9 only.
    expect(futurePlayedShare(index, "t", "ATL", 2026, D26[5]!, 20)).toBeUndefined();
    expect(futurePlayedShare(index, "t", "ATL", 2026, D26[5]!, 20, 1)).toBe(1);
    expect(futurePlayedShare(index, "t", "BOS", 2026, D26[11]!, 20, 1)).toBe(1);
  });
  it("round 5's samples carry it, and the return day is no longer missing", () => {
    const samples = rosReturnSamples(days, [2026], 5).filter((s) => s.athlete === "r");
    // The first sample of the absence (game 5, flags [T×5]) has the true share.
    expect(samples.find((s) => s.flags.length === 5)!.target).toBeCloseTo(0.25, 12);
    // The return day (game 20: flags T×5 then F×15) is a sample now, with the ten games left all played.
    const returnDay = samples.filter((s) => s.flags.length === 20 && s.flags.slice(5).every((f) => !f));
    expect(returnDay).toHaveLength(1);
    expect(returnDay[0]!.target).toBe(1);
    // Games 21-29 have fewer than ten team games left in the season: no target, never one from the next season.
    expect(samples.filter((s) => s.since !== undefined)).toHaveLength(0);
  });
});

describe("one decision band for every variant (audit BUG-035)", () => {
  // "s" scores 30 a game and "m" 16; ten others score 2. V0 (the mean of his games) puts "m" in the band; M1 shrunk hard
  // toward the league's points per game does not, so each variant's own band would hold different rows.
  const g: NbaPlayerGame[] = [];
  for (let i = 0; i < 20; i++) {
    const d = day(2025, i);
    g.push(row(2026, d, "s", "ATL", 34, 30), row(2026, d, "m", "ATL", 30, 16));
    for (let k = 0; k < 10; k++) g.push(row(2026, d, `o${k}`, k % 2 ? "ATL" : "BOS", 20, 2));
  }
  const ds = buildNbaDays(g, ruleset);
  prescore(ds, ruleset);
  const league = leaguePriors(ds, [2026], ruleset);
  const variants: NbaVariant[] = [
    { name: "v0", kind: "v0" },
    { name: "m1 shrunk", kind: "fit", method: "points", params: { points: { halfLife: 0, shrinkGames: 40 }, minutes: { halfLife: 0, shrinkGames: 0 }, rate: { halfLife: 0, shrinkMinutes: 0 }, seasonCarry: 1, league } },
  ];
  it("scores every variant on the same band rows, picked by the reference prediction", () => {
    const pass = runPass(ds, variants, { score: [2026], detail: true });
    const band = (i: number) => pass.errors[i]!.band.n;
    expect(band(0)).toBeGreaterThan(0);
    expect(band(1)).toBe(band(0));
    // The case is exercised: some band rows (V0 ≥ 15) have the shrunk variant under 15.
    const rows = pass.details!.flatMap((d) => d.players).filter((p) => p.played && p.expected.every((e) => e !== undefined) && p.expected[0]! >= 15);
    expect(rows.length).toBe(band(0));
    expect(rows.some((p) => p.expected[1]! < 15)).toBe(true);
    // A variant as the reference: still one set of rows, now the variant's.
    const byM1 = runPass(ds, variants, { score: [2026], bandReference: 1 });
    expect(byM1.errors[0]!.band.n).toBe(byM1.errors[1]!.band.n);
    expect(byM1.errors[1]!.band.n).toBeLessThan(band(1));
    expect(() => runPass(ds, variants, { score: [2026], bandReference: 5 })).toThrow(/no such variant/);
  });
});

describe("the lineup study's standard error (audit BUG-010)", () => {
  it("clusteredMeanSe: the CR1 standard error of a mean, rows sharing a cluster counted together", () => {
    const c = clusteredMeanSe([1, 1, 3, 3], ["a", "a", "b", "b"]);
    expect(c.mean).toBe(2);
    expect(c.clusters).toBe(2);
    // Cluster sums −2 and +2: sqrt(8 × 2 / 1) / 4 = 1, against 0.577 if the four rows were independent.
    expect(c.se).toBeCloseTo(1, 12);
    expect(clusteredMeanSe([1, 2], ["a", "a"]).se).toBeNaN();
  });
  it("lineupStudy clusters the paired difference by game day", () => {
    const positions = ["PG", "SG", "SF", "PF", "C"];
    const details: DayDetail[] = Array.from({ length: 3 }, (_, d) => ({
      gameDate: day(2025, d),
      season: 2026,
      players: Array.from({ length: 45 }, (_, i) => {
        const points = ((i * 7 + d * 3) % 23) + 2;
        return { athleteId: `p${i}`, position: positions[i % 5]!, played: true, points, appearances: [true], expected: [points + ((i % 3) - 1) * 4, points], pPlay: [1, 1], v0Weight: points };
      }),
    }));
    const variants: NbaVariant[] = [{ name: "noisy", kind: "v0" }, { name: "exact", kind: "v0" }];
    const study = lineupStudy(ruleset, details, variants, 8);
    expect(study.rosterDays).toBeGreaterThan(8);
    expect(study.vsFirst[1]!.days).toBe(3);
    expect(Number.isFinite(study.vsFirst[1]!.se)).toBe(true);
    expect(study.vsFirst[1]!.mean).toBeGreaterThanOrEqual(0); // the exact projection never picks a worse lineup
  });
});

describe("the draft study's unmatched picks (audit BUG-037)", () => {
  const line = (athleteId: string, name: string, scaled: number) => ({ athleteId, name, games: 50, points: scaled, scaled });
  const seasonOf = (season: number, lines: ReturnType<typeof line>[]): DynastySeason => ({ season, length: 82, lines: new Map(lines.map((l) => [l.athleteId, l])) });
  const seasons = new Map<number, DynastySeason>([
    [2011, seasonOf(2011, [line("1", "Alpha One", 900), line("2", "Twin Name", 300), line("3", "Twin Name", 200)])],
    [2012, seasonOf(2012, [line("1", "Alpha One", 1000), line("2", "Twin Name", 300), line("3", "Twin Name", 250)])],
    [2015, seasonOf(2015, [line("1", "Alpha One", 1100), line("4", "Late Bloomer", 700)])],
  ]);
  const picks: DraftPickRow[] = [
    { draft: 2010, round: 1, overall: 1, name: "Alpha One" },
    { draft: 2010, round: 1, overall: 2, name: "Never Played" },
    { draft: 2010, round: 1, overall: 3, name: "Twin Name" },
    { draft: 2010, round: 2, overall: 40, name: "Late Bloomer" },
  ];
  it("keeps a matched pick and a pick confirmed never to have played; drops the ambiguous and the late debut", () => {
    const r = buildDraftSamples(picks, seasons, { lastSeason: 2015, maxY: 5 });
    expect(r.matched).toBe(1);
    expect(r.unmatched).toBe(3);
    expect(r.neverPlayed).toBe(1);
    expect(r.dropped).toBe(2);
    expect(r.droppedPicks.map((p) => p.name)).toEqual(["Twin Name", "Late Bloomer"]);
    expect(r.samples.map((s) => s.name)).toEqual(["Alpha One", "Never Played"]);
    expect(r.samples[1]!.outcomes).toEqual([0, 0, undefined, undefined, 0]); // 2013-2014 not loaded
    expect(r.samples[0]!.outcomes).toEqual([900, 1000, undefined, undefined, 1100]);
  });
});
