/**
 * The NFL study harness after the Nov 2 2026 audit: no sample targets a week past the fantasy season (BUG-036); the
 * week's consensus scrape is the latest taken before its first kickoff, the roster study skips a block with a missing
 * page, and a single-season live fit calibrates on real priors (BUG-078).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type EcrRow, type Game, teamGames } from "@fa/ingest";
import type { PlayerWeekFact } from "@fa/models";
import { requireRuleset } from "@fa/rules";
import { healthySamples } from "../src/availability";
import { type SeasonData, chooseWeeklyScrapes, fantasyLastWeek, targetLastWeek } from "../src/load";
import { persistenceSamples } from "../src/persistence";
import { lastSeasonCurve, missingBlockPages } from "../src/roster-value";
import { backtestSeasons, calibrationPriorSeasons } from "../src/run";

const ruleset = requireRuleset(JSON.parse(readFileSync(new URL("../../../leagues/hypeseason/ruleset.v1.json", import.meta.url), "utf8")));

function game(week: number): Game {
  return { gameId: `2024_${week}_BUF_KC`, season: 2024, week, gameType: "REG", gameday: "2024-09-08", gametime: "13:00", kickoff: new Date(Date.UTC(2024, 8, 8 + 7 * (week - 1), 17)), home: "KC", away: "BUF" };
}

/**
 * KC v BUF every week 1-18. KC's starter "lead" (RB, rank 5) plays weeks 1-17 and rests in week 18, as starters do;
 * he is Questionable in week 14.
 */
function season(lastWeek?: number): SeasonData {
  const weeks = Array.from({ length: 18 }, (_, i) => i + 1);
  const facts: PlayerWeekFact[] = weeks.map((w) => ({ season: 2024, week: w, id: "lead", name: "lead", position: "RB", team: "KC", stats: w < 18 ? { rush_yd: 80 } : ({} as Record<string, number>), played: w < 18 }));
  const byWeek = new Map(facts.map((f) => [f.week, new Map([[f.id, f]])]));
  const page = (w: number) => new Map<string, EcrRow & { id: string }>([["lead", { id: "lead", scrapeDate: `2024-w${w}`, fantasyprosId: "lead", name: "lead", position: "RB", ecr: 5 }]]);
  return {
    season: 2024, facts, byWeek, byPlayer: new Map([["lead", facts]]), expected: [], expectedByPlayer: new Map(),
    injuries: [{ season: 2024, week: 14, gsisId: "lead", team: "KC", position: "RB", name: "lead", status: "Q", practice: "limited" }],
    rosters: new Map(), ecr: new Map(weeks.map((w) => [w, page(w)])), ros: new Map(), espn: new Map(), teamGames: teamGames(weeks.map(game)), weeks,
    ...(lastWeek !== undefined ? { lastWeek } : {}),
  };
}

describe("target weeks end with the fantasy season (audit BUG-036)", () => {
  it("HypeSeason's last fantasy week is its last playoff week, 17", () => {
    expect(fantasyLastWeek(ruleset)).toBe(17);
    expect(fantasyLastWeek({ playoffs: undefined })).toBeUndefined();
    expect(targetLastWeek(season(17))).toBe(17);
    expect(targetLastWeek(season())).toBe(18);
    expect(targetLastWeek({ weeks: [1, 2, 16, 17], lastWeek: 17 })).toBe(17); // a 17-week NFL season: nothing to cap
  });
  it("healthy samples: no target past week 17, so a week-18 rest no longer counts as missing a fantasy week", () => {
    const capped = healthySamples(season(17), 14);
    expect(Math.max(...capped.map((s) => s.week + s.ahead))).toBe(17);
    expect(capped.every((s) => s.played)).toBe(true);
    const uncapped = healthySamples(season(), 14);
    expect(uncapped.some((s) => s.week + s.ahead === 18 && !s.played)).toBe(true);
  });
  it("persistence samples: the week-14 tag looks ahead to weeks 15-17 only", () => {
    const rows = persistenceSamples(season(17));
    expect(rows.map((r) => r.week + r.ahead).sort((a, b) => a - b)).toEqual([15, 16, 17]);
  });
  it("the last-season curve (A0, V2l): every target week a fantasy week", () => {
    const capped = lastSeasonCurve(season(17), 14);
    expect(capped.byPosition.RB!.every((x) => x === 1)).toBe(true);
    expect(lastSeasonCurve(season(), 14).byPosition.RB!.some((x) => x < 1)).toBe(true);
  });
});

describe("the week's consensus scrape (audit BUG-078)", () => {
  // 2024 week 4 ends Mon Sep 30 (MNF Tue 00:15Z); week 5 opens Thu Oct 3 (TNF Fri 00:15Z) and ends Mon Oct 7.
  const weeks = [
    { week: 4, firstKickoff: new Date("2024-09-27T00:15:00Z"), lastKickoff: new Date("2024-10-01T00:15:00Z") },
    { week: 5, firstKickoff: new Date("2024-10-04T00:15:00Z"), lastKickoff: new Date("2024-10-08T00:15:00Z") },
    // Thanksgiving week: the first game Thursday 12:30 ET, so Friday's 00:03 UTC scrape is after it.
    { week: 13, firstKickoff: new Date("2024-11-28T17:30:00Z"), lastKickoff: new Date("2024-12-03T01:15:00Z") },
  ];
  it("prefers Friday's scrape (run Fri 00:03 UTC, before TNF) over a later Monday one that saw Sunday's games", () => {
    const chosen = chooseWeeklyScrapes(["2024-09-27", "2024-10-04", "2024-10-07"], weeks);
    expect(chosen.get(4)).toBe("2024-09-27");
    expect(chosen.get(5)).toBe("2024-10-04");
  });
  it("with no scrape before the first kickoff, the week's earliest", () => {
    expect(chooseWeeklyScrapes(["2024-11-29", "2024-12-02"], weeks).get(13)).toBe("2024-11-29");
  });
});

describe("the live fit's calibration priors (audit BUG-078)", () => {
  it("are the training seasons before the calibration season, or with one training season that season itself", () => {
    const train = [{ season: 2021 }, { season: 2022 }, { season: 2023 }];
    expect(calibrationPriorSeasons(train, 2023).map((s) => s.season)).toEqual([2021, 2022]);
    expect(calibrationPriorSeasons([{ season: 2021 }], 2021).map((s) => s.season)).toEqual([2021]);
  });
});

describe("the seasons `pnpm backtest` loads (audit BUG-230)", () => {
  it("every season from the first training season through the last test season, so no test season trains with a gap", () => {
    // --test 2022,2024 loaded 2021, 2022, 2024: 2024 trained on 2021-2022 without 2023.
    expect(backtestSeasons([2022, 2024])).toEqual([2021, 2022, 2023, 2024]);
    expect(backtestSeasons([2024, 2022])).toEqual([2021, 2022, 2023, 2024]);
    expect(backtestSeasons([2022, 2023, 2024])).toEqual([2021, 2022, 2023, 2024]); // the default, as before
    expect(backtestSeasons([2024], 2019)).toEqual([2019, 2020, 2021, 2022, 2023, 2024]);
    expect(() => backtestSeasons([2022], 2022)).toThrow(/before the first test season/);
    expect(() => backtestSeasons([Number("x")])).toThrow(/season/);
    expect(() => backtestSeasons([])).toThrow(/season/);
  });
});

describe("the roster study's pages (audit BUG-078)", () => {
  it("names every week a block needs and the season lacks: W0−1 through week 14", () => {
    const pages = (missing: number[]) => ({ ecr: new Map(Array.from({ length: 18 }, (_, i) => i + 1).filter((w) => !missing.includes(w)).map((w) => [w, new Map()])) }) as Pick<SeasonData, "ecr">;
    expect(missingBlockPages(pages([]), 6)).toEqual([]);
    expect(missingBlockPages(pages([10]), 6)).toEqual([10]);
    expect(missingBlockPages(pages([5, 15]), 6)).toEqual([5]); // week 15 is past the study's horizon
    expect(missingBlockPages(undefined, 13)).toEqual([12, 13, 14]);
  });
});
