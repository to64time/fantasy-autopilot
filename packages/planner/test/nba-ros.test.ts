import { readFileSync } from "node:fs";
import type { NbaGame, NbaPlayerGame } from "@fa/ingest";
import type { NbaFit } from "@fa/models";
import { requireRuleset } from "@fa/rules";
import { describe, expect, it } from "vitest";
import { GTD_CUE_FACTOR, availabilityFactor, dailyExpectation, gtdCommentCue, nbaRestOfSeason, remainingGames } from "../src/nba";

const ruleset = requireRuleset(JSON.parse(readFileSync(new URL("../../../leagues/hawks/ruleset.v1.json", import.meta.url), "utf8")));
const fit = JSON.parse(readFileSync(new URL("../../../fixtures/models/nba-v1.json", import.meta.url), "utf8")) as NbaFit;
const sched = (gameDate: string, home: "ATL" | "BOS" | "MIA", away: "ATL" | "BOS" | "MIA"): NbaGame => ({ id: `${gameDate}-${home}`, season: 2027, seasonType: 2, gameDate, tipoff: new Date(`${gameDate}T23:30:00Z`), home, away, completed: false });
const row = (gameDate: string, min: number, pts: number): NbaPlayerGame => ({ gameId: gameDate, season: 2027, seasonType: 2, gameDate, athleteId: "x", name: "x", team: "ATL", opponent: "BOS", home: true, position: "G", starter: true, dnp: false, stats: { min, pts, reb: 0, oreb: 0, dreb: 0, ast: 0, stl: 0, blk: 0, tov: 0, fgm: 0, fga: 0, fg_miss: 0, fg3m: 0, fg3a: 0, ftm: 0, fta: 0, ft_miss: 0, pf: 0, plus_minus: 0 } });

const schedule = ["2026-11-01", "2026-11-03", "2026-11-05", "2026-11-08", "2026-11-10", "2026-11-12", "2026-11-14"].map((d, i) => sched(d, i % 2 ? "BOS" : "ATL", i % 2 ? "ATL" : "BOS")).concat([sched("2026-10-30", "ATL", "MIA"), { ...sched("2026-11-20", "ATL", "MIA"), seasonType: 1 }]);
const history = ["2026-10-22", "2026-10-24", "2026-10-26"].map((d) => row(d, 30, 24));

describe("NBA rest of season", () => {
  it("remainingGames: regular-season games from the date on, per team", () => {
    const g = remainingGames(schedule, "2026-11-01");
    expect(g.get("ATL")).toHaveLength(7);
    expect(g.get("BOS")).toHaveLength(7);
    expect(g.get("MIA")).toBeUndefined();
  });
  it("sums the projection over the remaining games with the injury assumptions", () => {
    const base = { position: "G", history, team: "ATL" as const };
    const [healthy] = nbaRestOfSeason({ ruleset, fit, schedule, date: "2026-11-01", players: [{ id: "h", name: "H", ...base }] });
    expect(healthy!.gamesRemaining).toBe(7);
    expect(healthy!.pPlay).toBe(1);
    expect(healthy!.ros).toBeCloseTo(Math.round(7 * healthy!.perGame * 10) / 10, 6);
    expect(healthy!.horizonGames).toBe(3); // Nov 1, 3, 5 within 7 days
    const [out] = nbaRestOfSeason({ ruleset, fit, schedule, date: "2026-11-01", players: [{ id: "o", name: "O", ...base, injury: { asOf: "2026-11-01", athleteId: "x", name: "O", position: "G", status: "Out", fantasyStatus: "OUT" } }] });
    expect(out!.ros).toBeCloseTo(Math.round(2 * healthy!.perGame * 10) / 10, 6);
    expect(out!.horizon).toBe(0);
    expect(out!.note).toMatch(/misses 5, assumed/);
    const [gtd] = nbaRestOfSeason({ ruleset, fit, schedule, date: "2026-11-01", players: [{ id: "g", name: "G", ...base, injury: { asOf: "2026-11-01", athleteId: "x", name: "G", position: "G", status: "Day-To-Day", fantasyStatus: "GTD" } }] });
    expect(gtd!.ros).toBeCloseTo(Math.round(6.5 * healthy!.perGame * 10) / 10, 6);
    const [ofs] = nbaRestOfSeason({ ruleset, fit, schedule, date: "2026-11-01", players: [{ id: "s", name: "S", ...base, injury: { asOf: "2026-11-01", athleteId: "x", name: "S", position: "G", status: "Out", fantasyStatus: "OFS" } }] });
    expect(ofs!.ros).toBe(0);
    const [bench] = nbaRestOfSeason({ ruleset, fit, schedule, date: "2026-11-01", players: [{ id: "b", name: "B", ...base, appearances: [false, false, true] }] });
    const share = (1 + fit.params.league.playRate) / 4; // 3 flags, 1 pseudo-game: the same for the 3- and the 20-game rule
    expect(bench!.pPlay).toBeCloseTo(fit.params.rosPlay ? share : share, 6);
    const longBench = nbaRestOfSeason({ ruleset, fit: { ...fit, params: { ...fit.params, rosPlay: { games: [3, 20], shrinkGames: 1, weights: [0.5, 0.5] } } }, schedule, date: "2026-11-01", players: [{ id: "b", name: "B", ...base, appearances: [...Array(17).fill(true), false, false, true] }] })[0]!;
    expect(longBench.pPlay).toBeCloseTo(0.5 * ((1 + 0.64) / 4) + 0.5 * ((18 + 0.64) / 21), 2);
    const [rookie] = nbaRestOfSeason({ ruleset, fit, schedule, date: "2026-11-01", players: [{ id: "r", name: "R", position: "G", history: [], team: "ATL", priorMinutes: 16 }] });
    expect(rookie!.perGame).toBeCloseTo(16 * fit.params.league.pointsPerMinute, 6);
    expect(rookie!.note).toMatch(/depth prior/);
    const [noTeam] = nbaRestOfSeason({ ruleset, fit, schedule, date: "2026-11-01", players: [{ id: "n", name: "N", position: "G", history }] });
    expect(noTeam!.ros).toBe(0);
    expect(noTeam!.gamesRemaining).toBe(0);
  });

  it("reads a tag's next game from the daily table, so today and the rest of season agree (audit BUG-062)", () => {
    const base = { position: "G", history, team: "ATL" as const };
    const tag = (fantasyStatus: "GTD" | "unknown", appearances?: boolean[]) => nbaRestOfSeason({ ruleset, fit, schedule, date: "2026-11-01", players: [{ id: "t", name: "T", ...base, ...(appearances ? { appearances } : {}), injury: { asOf: "2026-11-01", athleteId: "x", name: "T", position: "G", status: "Questionable", fantasyStatus } }] })[0]!;
    const [healthy] = nbaRestOfSeason({ ruleset, fit, schedule, date: "2026-11-01", players: [{ id: "h", name: "H", ...base }] });
    // An unmapped ESPN status ("Questionable" reads "unknown"): 0.75 next game, as dailyExpectation has it; it was healthy.
    const unknown = tag("unknown");
    expect(availabilityFactor("unknown")).toBe(0.75);
    expect(unknown.ros).toBeCloseTo(Math.round(6.75 * healthy!.perGame * 10) / 10, 6);
    expect(unknown.note).toMatch(/unknown \(next game 0\.75, assumed\)/);
    const daily = dailyExpectation({ ruleset, position: "G", history, tipoff: new Date("2026-11-01T23:30:00Z"), fit, injury: { asOf: "2026-11-01", athleteId: "x", name: "T", position: "G", status: "Questionable", fantasyStatus: "unknown" } });
    expect(daily.availability).toBe(availabilityFactor("unknown"));
    // GTD: 0.5 next game whatever his untagged rate (it was 0.5 × that rate), the untagged rate after.
    const bench = [false, false, true];
    const gtd = tag("GTD", bench);
    const untagged = nbaRestOfSeason({ ruleset, fit, schedule, date: "2026-11-01", players: [{ id: "b", name: "B", ...base, appearances: bench }] })[0]!;
    const rate = untagged.pPlay;
    expect(rate).toBeLessThan(1);
    expect(gtd.pPlay).toBeCloseTo((0.5 + 6 * rate) / 7, 6);
  });
});

describe("GTD comment cue (docs/NBA-MODEL.md, Round 6)", () => {
  it("reads the cue word, doubtful first, case-blind", () => {
    expect(gtdCommentCue("Young (ankle) is listed as probable for Friday's game.")).toBe("probable");
    expect(gtdCommentCue("Johnson is QUESTIONABLE for Saturday's matchup.")).toBe("questionable");
    expect(gtdCommentCue("Doubtful, though he was questionable earlier in the day.")).toBe("doubtful");
    expect(gtdCommentCue("Capela will be re-evaluated in two weeks.")).toBeUndefined();
  });

  it("applies the cue only to GTD, and keeps 0.5 without one", () => {
    expect(availabilityFactor("GTD", "listed as probable")).toBe(GTD_CUE_FACTOR.probable);
    expect(availabilityFactor("GTD", "questionable vs. BOS")).toBe(GTD_CUE_FACTOR.questionable);
    expect(availabilityFactor("GTD", "doubtful")).toBe(GTD_CUE_FACTOR.doubtful);
    expect(availabilityFactor("GTD", "game-time decision")).toBe(0.5);
    expect(availabilityFactor("GTD")).toBe(0.5);
    expect(availabilityFactor("OUT", "probable to return next week")).toBe(0);
    expect(availabilityFactor("unknown", "probable")).toBe(0.75);
  });

  it("carries the comment into today's expectation and the rest of season's next game", () => {
    const injury = { asOf: "2026-11-01", athleteId: "x", name: "T", position: "G", status: "Day-To-Day", fantasyStatus: "GTD" as const, comment: "T (knee) is doubtful for Sunday's game." };
    const daily = dailyExpectation({ ruleset, position: "G", history, tipoff: new Date("2026-11-01T23:30:00Z"), fit, injury });
    expect(daily.availability).toBe(GTD_CUE_FACTOR.doubtful);
    const [ros] = nbaRestOfSeason({ ruleset, fit, schedule, date: "2026-11-01", players: [{ id: "t", name: "T", position: "G", history, team: "ATL", injury }] });
    expect(ros!.note).toMatch(/GTD \(next game 0\.03, assumed\)/);
  });
});
