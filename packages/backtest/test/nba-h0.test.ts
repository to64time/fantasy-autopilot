/**
 * H0, the NBA harness after the November 2026 audit: the season boundary (BUG-099), first games (BUG-145), the team game
 * number, the holdout guard, two-way clustered errors, the band comparison, the league-like lineup study, the per-season
 * table and the multiplicity ledger.
 */
import { readFileSync } from "node:fs";
import type { NbaPlayerGame, NbaTeam } from "@fa/ingest";
import type { NbaFit } from "@fa/models";
import { requireRuleset } from "@fa/rules";
import { describe, expect, it } from "vitest";
import {
  type DayDetail,
  type MultiplicityLedger,
  type NbaVariant,
  HoldoutError,
  NBA_HOLDOUT,
  bandComparison,
  bandRows,
  buildNbaDays,
  clusteredMeanSe,
  fantraxLikePosition,
  guardHoldout,
  leagueLineupStudy,
  leaguePriors,
  looksOn,
  matchupStudy,
  normalQuantile,
  openFinalHoldout,
  playShareStudy,
  prescore,
  returnStudy,
  rosReturnSamples,
  runPass,
  snakeDraft,
  twoWayClusteredSe,
  zBar,
} from "../src";

const ruleset = requireRuleset(JSON.parse(readFileSync(new URL("../../../leagues/hawks/ruleset.v1.json", import.meta.url), "utf8")));

function row(season: number, gameDate: string, athleteId: string, team: NbaTeam, opponent: NbaTeam, min: number, pts: number): NbaPlayerGame {
  return { gameId: `${gameDate}-${team}`, season, seasonType: 2, gameDate, athleteId, name: athleteId, team, opponent, home: team < opponent, position: "G", starter: min > 20, dnp: min === 0, reason: min === 0 ? "COACH'S DECISION" : undefined, stats: { min, pts, reb: 0, oreb: 0, dreb: 0, ast: 0, stl: 0, blk: 0, tov: 0, fgm: 0, fga: 0, fg_miss: 0, fg3m: 0, fg3a: 0, ftm: 0, fta: 0, ft_miss: 0, pf: 0, plus_minus: 0 } };
}
const day = (year: number, i: number) => new Date(Date.UTC(year, 9, 20 + i)).toISOString().slice(0, 10);

describe("the season boundary and first games (H0: BUG-099, BUG-145)", () => {
  // 2026: ATL v BOS on 12 days; "gone" plays for ATL every game and then retires; "mover" plays for ATL in 2026 and for
  // BOS in 2027; "a" plays for ATL in both. 2027: 4 days, "rookie" debuts for BOS on the second.
  const D26 = Array.from({ length: 12 }, (_, i) => day(2025, i));
  const D27 = Array.from({ length: 4 }, (_, i) => day(2026, i));
  const games: NbaPlayerGame[] = [];
  for (const d of D26) games.push(row(2026, d, "a", "ATL", "BOS", 30, 20), row(2026, d, "gone", "ATL", "BOS", 25, 12), row(2026, d, "mover", "ATL", "BOS", 22, 10), row(2026, d, "b", "BOS", "ATL", 30, 18));
  D27.forEach((d, i) => {
    games.push(row(2027, d, "a", "ATL", "BOS", 30, 20), row(2027, d, "mover", "BOS", "ATL", 20, 9), row(2027, d, "b", "BOS", "ATL", 30, 18));
    if (i >= 1) games.push(row(2027, d, "rookie", "BOS", "ATL", 12, 6));
  });
  const days = buildNbaDays(games, ruleset);
  const samples27 = days.filter((d) => d.season === 2027).flatMap((d) => d.samples);
  const of = (id: string) => samples27.filter((s) => s.athleteId === id);

  it("drops a player who left in the summer: no 'did not play' samples in the new season", () => {
    expect(of("gone")).toEqual([]);
    // Before H0 he was an ATL sample for each of 2027's first games, "did not play".
  });
  it("scores a mover's first game for his new team, with no flags for it yet, and never as a sample for his old team", () => {
    const m = of("mover");
    expect(m.map((s) => [s.gameDate, s.team, s.appearances.length, s.played])).toEqual([
      [D27[0], "BOS", 0, true],
      [D27[1], "BOS", 1, true],
      [D27[2], "BOS", 2, true],
      [D27[3], "BOS", 3, true],
    ]);
  });
  it("scores a rookie's debut", () => {
    expect(of("rookie").map((s) => [s.gameDate, s.appearances.length])).toEqual([[D27[1], 0], [D27[2], 1], [D27[3], 2]]);
  });
  it("numbers each team's games, restarting with the season", () => {
    expect(days.filter((d) => d.season === 2026).flatMap((d) => d.samples.filter((s) => s.athleteId === "a").map((s) => s.teamGame))).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    expect(of("a").map((s) => s.teamGame)).toEqual([1, 2, 3, 4]);
    expect(of("rookie").map((s) => s.teamGame)).toEqual([2, 3, 4]);
  });
  it("splits a pass's errors and Brier by scored season, the parts adding up to the whole", () => {
    prescore(days, ruleset);
    const league = leaguePriors(days, [2026], ruleset);
    const variants: NbaVariant[] = [
      { name: "v0", kind: "v0" },
      { name: "m2", kind: "fit", method: "minutes-rate", params: { points: { halfLife: 0, shrinkGames: 0 }, minutes: { halfLife: 3, shrinkGames: 0 }, rate: { halfLife: 15, shrinkMinutes: 100 }, seasonCarry: 0.25, league } },
    ];
    // Season 2027 here is synthetic, but it is the holdout's number: scoring it takes the final token (audit BUG-186).
    expect(() => runPass(days, variants, { score: [2026, 2027] })).toThrow(HoldoutError);
    const final = openFinalHoldout(emptyLedger(), { study: "synthetic split", comparisons: 0 }, { today: NBA_HOLDOUT.opensOn, save: () => {} });
    const pass = runPass(days, variants, { score: [2026, 2027], final });
    expect(pass.bySeason.map((s) => s.season)).toEqual([2026, 2027]);
    expect(pass.bySeason.reduce((n, s) => n + s.errors[1]!.n, 0)).toBe(pass.errors[1]!.n);
    expect(pass.bySeason.reduce((n, s) => n + s.samples * s.brier[0]!, 0) / pass.bySeason.reduce((n, s) => n + s.samples, 0)).toBeCloseTo(pass.brier[0]!, 12);
  });
});

function emptyLedger(): MultiplicityLedger {
  return { about: "", seasons: { "2026": { role: "test", looks: [] }, "2027": { role: "holdout", looks: [] } }, dynasty: { role: "test", origins: [2018, 2025], about: "", looks: [] } };
}

describe("the holdout (H0), enforced in every scored or tuned pass (Kyle, Nov 24 2026; audit BUG-186)", () => {
  const games: NbaPlayerGame[] = [];
  for (const [season, year] of [[2026, 2025], [2027, 2026]] as const) {
    for (let i = 0; i < 12; i++) games.push(row(season, day(year, i), "a", "ATL", "BOS", 30, 20), row(season, day(year, i), "b", "BOS", "ATL", i % 3 ? 25 : 0, i % 3 ? 12 : 0));
  }
  const days = buildNbaDays(games, ruleset);
  prescore(days, ruleset);
  const fit = JSON.parse(readFileSync(new URL("../../../fixtures/models/nba-v1.json", import.meta.url), "utf8")) as NbaFit;
  const variants: NbaVariant[] = [{ name: "v0", kind: "v0" }];
  it("refuses to score or tune on the held-out season without the final token, in every shared entry point", () => {
    expect(() => guardHoldout([2026])).not.toThrow();
    expect(() => guardHoldout([2026, NBA_HOLDOUT.season])).toThrow(HoldoutError);
    expect(() => runPass(days, variants, { score: [2026] })).not.toThrow();
    expect(() => runPass(days, variants, { score: [2024, 2027] })).toThrow(HoldoutError); // --train …,2027 or --test 2027
    expect(() => leaguePriors(days, [2026, 2027], ruleset)).toThrow(HoldoutError);
    expect(() => playShareStudy(days, fit, [2027])).toThrow(HoldoutError);
    expect(() => returnStudy(days, fit, [2027])).toThrow(HoldoutError);
    expect(() => matchupStudy(days, fit, ruleset, [2027], undefined, { pairsPerDay: 1, draws: 10 })).toThrow(HoldoutError);
    expect(() => rosReturnSamples(days, [2027])).toThrow(HoldoutError);
    // A token not made by openFinalHoldout is no token.
    expect(() => guardHoldout([2027], { final: { season: 2027, study: "forged", section: "season" } })).toThrow(HoldoutError);
    expect(() => runPass(days, variants, { score: [2027], final: { season: 2027, study: "forged", section: "season" } })).toThrow(HoldoutError);
  });
  it("the final run: only after the season, entered in the ledger before it scores, and once per study", () => {
    const ledger = emptyLedger();
    const saved: string[] = [];
    const save = (l: MultiplicityLedger) => saved.push(JSON.stringify(l));
    expect(() => openFinalHoldout(ledger, { study: "D1 (holdout)", comparisons: 3 }, { today: "2027-01-15", save })).toThrow(/opens on 2027-04-20/);
    expect(saved).toEqual([]);
    const final = openFinalHoldout(ledger, { study: "D1 (holdout)", comparisons: 3, note: "once" }, { today: "2027-04-21", save });
    expect(saved).toHaveLength(1);
    expect(ledger.seasons["2027"]!.looks).toEqual([{ date: "2027-04-21", study: "D1 (holdout)", comparisons: 3, note: "once", final: true }]);
    expect(looksOn(ledger, 2027)).toBe(3);
    expect(() => guardHoldout([2026, 2027], { final })).not.toThrow();
    expect(runPass(days, variants, { score: [2027], final }).bySeason.map((s) => s.season)).toEqual([2027]);
    expect(() => leaguePriors(days, [2027], ruleset, final)).not.toThrow();
    expect(() => rosReturnSamples(days, [2027], 5, 20, final)).not.toThrow();
    // A second final run of the study is refused, also from the ledger as saved (a later process), and nothing is saved.
    expect(() => openFinalHoldout(ledger, { study: "D1 (holdout)", comparisons: 3 }, { today: "2027-05-01", save })).toThrow(/already/);
    expect(() => openFinalHoldout(JSON.parse(saved[0]!) as MultiplicityLedger, { study: "D1 (holdout)", comparisons: 3 }, { today: "2027-06-01", save })).toThrow(/already/);
    expect(saved).toHaveLength(1);
    // Another study's final run is its own; a dynasty study's goes in the dynasty section.
    openFinalHoldout(ledger, { study: "D4 (holdout)", comparisons: 3 }, { today: "2027-05-01", save });
    const dynasty = openFinalHoldout(ledger, { study: "Y1-L (holdout)", comparisons: 1 }, { today: "2027-05-01", save, section: "dynasty" });
    expect(ledger.dynasty!.looks).toEqual([{ date: "2027-05-01", study: "Y1-L (holdout)", comparisons: 1, final: true }]);
    expect(() => guardHoldout([2027], { final: dynasty })).not.toThrow();
    expect(() => openFinalHoldout(ledger, { study: "Y1-L (holdout)", comparisons: 1 }, { today: "2027-05-02", save, section: "dynasty" })).toThrow(/already/);
    expect(saved).toHaveLength(3);
  });
});

describe("two-way clustered errors (H0)", () => {
  it("is the one-way error when the second dimension puts every row on its own", () => {
    const v = [1, 4, 2, 8, 5, 7, 3, 3];
    const a = ["d1", "d1", "d2", "d2", "d3", "d3", "d4", "d4"];
    const b = v.map((_, i) => `p${i}`);
    expect(twoWayClusteredSe(v, a, b).se).toBeCloseTo(clusteredMeanSe(v, a).se, 12);
  });
  it("widens the error when rows share a player across days", () => {
    // Player p1 runs high on every day, p2 low: day clusters cancel, player clusters do not.
    const v = [3, -1, 3, -1, 3, -1, 3, -1].map((x, i) => x + (i % 3) * 0.1);
    const a = ["d1", "d1", "d2", "d2", "d3", "d3", "d4", "d4"];
    const b = ["p1", "p2", "p1", "p2", "p1", "p2", "p1", "p2"];
    const two = twoWayClusteredSe(v, a, b);
    expect(two.clustersA).toBe(4);
    expect(two.clustersB).toBe(2);
    expect(two.se).toBeGreaterThan(clusteredMeanSe(v, a).se);
  });
});

describe("the band comparison (H0)", () => {
  const details: DayDetail[] = [1, 2, 3].map((k) => ({
    gameDate: day(2025, k),
    season: 2026,
    players: [
      { athleteId: "s", position: "G", teamGame: k, played: true, points: 20, appearances: [], expected: [22, 20], pPlay: [1, 1], v0Weight: 21 },
      { athleteId: "t", position: "F", teamGame: k, played: true, points: 18, appearances: [], expected: [20, 19], pPlay: [1, 1], v0Weight: 16 },
      { athleteId: "low", position: "C", teamGame: k, played: true, points: 6, appearances: [], expected: [8, 6], pPlay: [1, 1], v0Weight: 7 },
      { athleteId: "out", position: "C", teamGame: k, played: false, points: 0, appearances: [], expected: [20, 20], pPlay: [1, 1], v0Weight: 20 },
    ],
  }));
  it("takes the band's rows (played, V0 ≥ 15, every variant projecting) and compares them by day and player", () => {
    const rows = bandRows(details);
    expect(rows.map((r) => r.athleteId)).toEqual(["s", "t", "s", "t", "s", "t"]);
    expect(bandRows(details, (p) => (p.teamGame ?? 0) <= 2)).toHaveLength(4);
    const c = bandComparison(rows);
    expect(c.n).toBe(6);
    expect(c.days).toBe(3);
    expect(c.players).toBe(2);
    expect(c.variants[0]!.bias.mean).toBeCloseTo(2, 12);
    expect(c.variants[1]!.bias.mean).toBeCloseTo(0.5, 12);
    expect(c.variants[1]!.rmse).toBeCloseTo(Math.sqrt(0.5), 12);
    // Squared error vs variant 0: (0 − 4 + 1 − 4) / 2 = −3.5 a row.
    expect(c.mseVsReference[1]!.mean).toBeCloseTo(-3.5, 12);
    expect(c.mseVsReference[0]!.mean).toBe(0);
  });
});

describe("the league-like lineup study (H0)", () => {
  const positions = ["PG", "SG", "SF", "PF", "C"];
  it("gives a player one Fantrax-like eligibility, fixed by his id, in the league's proportions", () => {
    expect(fantraxLikePosition("4066261", "G")).toBe(fantraxLikePosition("4066261", "G"));
    const draws = Array.from({ length: 4000 }, (_, i) => fantraxLikePosition(`a${i}`, "G"));
    const share = (pos: string) => draws.filter((d) => d === pos).length / draws.length;
    expect(share("G")).toBeCloseTo(109 / 167, 1);
    expect(share("G,F")).toBeCloseTo(45 / 167, 1);
    expect(draws.every((d) => ["G", "G,F", "F"].includes(d))).toBe(true);
    expect(["C", "F,C", "F"]).toContain(fantraxLikePosition("x", "C"));
    expect(["G", "G,F", "F"]).toContain(fantraxLikePosition("x", "PG"));
  });
  it("snake-drafts every roster to its size with its needs met, the best player first", () => {
    const pool = Array.from({ length: 80 }, (_, i) => ({ athleteId: `p${String(i).padStart(2, "0")}`, position: positions[i % 5]!, value: 100 - i }));
    const rosters = snakeDraft(pool, 4, 15, { G: 4, F: 4, C: 2 });
    expect(rosters.map((r) => r.length)).toEqual([15, 15, 15, 15]);
    expect(rosters[0]![0]!.athleteId).toBe("p00");
    expect(rosters[3]![0]!.athleteId).toBe("p03");
    expect(rosters[3]![1]!.athleteId).toBe("p04"); // the snake turns
    for (const r of rosters) {
      const n = (g: string) => r.filter((p) => p.groups.has(g as "G")).length;
      expect(n("G")).toBeGreaterThanOrEqual(4);
      expect(n("F")).toBeGreaterThanOrEqual(4);
      expect(n("C")).toBeGreaterThanOrEqual(2);
    }
    // All 60 taken are distinct.
    expect(new Set(rosters.flat().map((p) => p.athleteId)).size).toBe(60);
  });
  it("starts only players with a game tonight, scores an empty slot 0, and never favours a noisy projection", () => {
    // 200 players in the month; each day only a third of them have a game.
    const details: DayDetail[] = Array.from({ length: 6 }, (_, d) => ({
      gameDate: day(2025, d + 12),
      season: 2026,
      players: Array.from({ length: 200 }, (_, i) => i)
        .filter((i) => (i + d) % 3 === 0)
        .map((i) => {
          const points = ((i * 7 + d * 3) % 23) + 2;
          return { athleteId: `p${i}`, position: positions[i % 5]!, played: true, points, appearances: [], expected: [points + ((i % 3) - 1) * 6, points], pPlay: [1, 1], v0Weight: 30 - (i % 25) };
        }),
    }));
    const variants: NbaVariant[] = [{ name: "noisy", kind: "v0" }, { name: "exact", kind: "v0" }];
    const study = leagueLineupStudy(ruleset, details, variants, { teams: 10, leagues: 2 });
    expect(study.size).toBe(15);
    expect(study.rosterDays).toBe(6 * 10 * 2);
    expect(study.withGame).toBeGreaterThan(3);
    expect(study.withGame).toBeLessThan(8);
    expect(study.unfillable).toBeGreaterThanOrEqual(0);
    expect(study.vsFirst[1]!.mean).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(study.vsFirst[1]!.se)).toBe(true);
    expect(study.vsFirst[1]!.clustersA).toBe(6);
    expect(study.vsFirst[1]!.clustersB).toBe(20);
    expect(study.realized[1]).toBeLessThanOrEqual(study.oracle + 1e-9);
    expect(study.bySeason).toHaveLength(1);
    // Paired comparisons on the same roster-days: exact minus noisy is vsFirst[1].
    const paired = leagueLineupStudy(ruleset, details, variants, { teams: 10, leagues: 2, pairs: [[1, 0], [0, 1]] });
    expect(paired.pairs[0]!.mean).toBeCloseTo(paired.vsFirst[1]!.mean, 12);
    expect(paired.pairs[1]!.mean).toBeCloseTo(-paired.vsFirst[1]!.mean, 12);
    // ESPN's single positions leave more slots empty than Fantrax-like dual eligibility.
    expect(leagueLineupStudy(ruleset, details, variants, { teams: 10, leagues: 2, eligibility: "espn" }).unfillable).toBeGreaterThanOrEqual(study.unfillable);
    // A day filter scores fewer roster-days on the same rosters.
    expect(leagueLineupStudy(ruleset, details, variants, { teams: 10, leagues: 2, dayFilter: (d) => d.gameDate <= details[1]!.gameDate }).rosterDays).toBe(2 * 10 * 2);
  });
});

describe("the multiplicity ledger (H0)", () => {
  const ledger = JSON.parse(readFileSync(new URL("../../../docs/backtest/ledger.json", import.meta.url), "utf8")) as MultiplicityLedger;
  it("counts the 2026 test season's 30 comparisons and keeps 2027 as the holdout", () => {
    // 30 before H0, then D1's 3; the count only grows.
    const looks = ledger.seasons["2026"]!.looks;
    expect(looksOn(ledger, 2026)).toBe(looks.reduce((n, l) => n + l.comparisons, 0));
    expect(looksOn(ledger, 2026)).toBeGreaterThanOrEqual(33);
    expect(looks.some((l) => l.study.startsWith("D1") && l.comparisons === 3)).toBe(true);
    expect(ledger.seasons[String(NBA_HOLDOUT.season)]!.role).toBe("holdout");
    expect(looksOn(ledger, NBA_HOLDOUT.season)).toBe(0);
  });
  it("raises the bar with the count: Bonferroni at one-sided 5%, at least z 3 past ten", () => {
    expect(normalQuantile(0.975)).toBeCloseTo(1.959964, 5);
    expect(normalQuantile(0.05)).toBeCloseTo(-1.644854, 5);
    expect(zBar(ledger, 2025, 1).z).toBeCloseTo(1.644854, 5);
    // 33 comparisons: Bonferroni asks 2.96, the floor 3.
    expect(normalQuantile(1 - 0.05 / 33)).toBeCloseTo(2.9646, 4);
    const thirty: MultiplicityLedger = { about: "", seasons: { "2026": { role: "test", looks: [{ date: "x", study: "rounds 1-6", comparisons: 30 }] } } };
    expect(zBar(thirty, 2026, 3)).toEqual({ looks: 33, z: 3 });
    expect(zBar(thirty, 2026, 70).z).toBeCloseTo(normalQuantile(1 - 0.05 / 100), 9);
    expect(zBar({ about: "", seasons: { "2030": { role: "test", looks: [{ date: "x", study: "y", comparisons: 11 }] } } }, 2030, 0).z).toBe(3);
  });
});
