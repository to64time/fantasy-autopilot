import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type DynastyFit, type DynastySeason, draftSlotValue, projectSeasonAhead } from "@fa/models";
import { describe, expect, it } from "vitest";
import type { NbaRosterPlayer } from "@fa/ingest";
import { type DynastyAsset, NBA_DYNASTY_PER_GAME, dynastyPickTable, dynastyPlayerInputs, gradeNbaDynastyTrade, nbaDynastyValues, pickWindowValues, seasonLabel } from "../src/nba";

const fit = JSON.parse(readFileSync(join(__dirname, "../../../fixtures/models/nba-dynasty-v1.json"), "utf8")) as DynastyFit;

const line = (id: string, scaled: number, games = 70) => [id, { athleteId: id, name: id, games, points: (scaled * games) / 82, scaled }] as const;
const season = (s: number, lines: Array<readonly [string, { athleteId: string; name: string; games: number; points: number; scaled: number }]>): [number, DynastySeason] => [s, { season: s, length: 82, lines: new Map(lines) }];
const seasons = new Map([
  season(2024, [line("vet", 2400), line("young", 600), line("hurt", 2500)]),
  season(2025, [line("vet", 2300), line("young", 1100), line("hurt", 2500)]),
  season(2026, [line("vet", 2200), line("young", 1500)]),
]);
const ctx = { fit, currentSeason: 2027, seasons, draft: [{ draft: 2026, round: 1 as const, overall: 3, name: "Rookie Three" }, { draft: 2025, round: 1 as const, overall: 12, name: "Stashed Twelve" }] };

describe("NBA dynasty values", () => {
  it("values veterans with the curve from the last completed season, aged on June 30", () => {
    const [vet, young] = nbaDynastyValues(ctx, [
      { id: "1", name: "Vet", athleteId: "vet", dateOfBirth: "1993-01-15" },
      { id: "2", name: "Young", athleteId: "young", dateOfBirth: "2005-02-01" },
    ]);
    expect(vet).toMatchObject({ basis: "curve", age: 34 });
    expect(vet!.later).toHaveLength(4);
    // 2027-28 is two seasons after the origin (2025-26), at his origin age 33
    expect(vet!.later[0]).toBe(Math.round(projectSeasonAhead(fit, { p0: 2200, p1: 2300, p2: 2400, rate: 2200, age: 33 }, 2)));
    expect(young!.later[3]!).toBeGreaterThan(vet!.later[3]!);
    expect(vet!.note).toMatch(/2025-26 2200/);
  });

  it("flags a lost season, an unknown age and an undrafted rookie; values a drafted rookie from his slot", () => {
    const [hurt, noAge, rookie, undrafted, gone, unmatched] = nbaDynastyValues(ctx, [
      { id: "h", name: "Hurt", athleteId: "hurt", dateOfBirth: "1999-03-01", playsNow: true },
      { id: "n", name: "No Age", athleteId: "vet" },
      { id: "r", name: "Rookie Three", athleteId: "r3", dateOfBirth: "2007-01-01" },
      { id: "u", name: "Walk On", athleteId: "u1", dateOfBirth: "2004-01-01", playsNow: true },
      { id: "g", name: "Long Gone", athleteId: "g1", dateOfBirth: "1990-01-01" },
      { id: "x", name: "Nobody" },
    ]);
    expect(hurt!.flags.join(" ")).toMatch(/missed all of 2025-26 and plays now/);
    expect(noAge!.flags.join(" ")).toMatch(/age unknown/);
    expect(rookie).toMatchObject({ basis: "draft" });
    expect(rookie!.note).toMatch(/NBA pick 3 in 2026/);
    // a 2026 rookie is in career year 2 in 2027-28; a 2025 draftee without an NBA season in year 3
    expect(rookie!.later).toEqual([2, 3, 4, 5].map((y) => Math.round(draftSlotValue(fit, 3, y))));
    const [stash] = nbaDynastyValues(ctx, [{ id: "s", name: "Stashed Twelve", athleteId: "s12", dateOfBirth: "2006-01-01" }]);
    expect(stash).toMatchObject({ basis: "draft" });
    expect(stash!.later).toEqual([3, 4, 5, 6].map((y) => Math.round(draftSlotValue(fit, 12, y))));
    expect(undrafted).toMatchObject({ basis: "undrafted" });
    expect(rookie!.later[0]!).toBeGreaterThan(undrafted!.later[0]!);
    expect(gone).toMatchObject({ basis: "none", later: [0, 0, 0, 0] });
    expect(unmatched).toMatchObject({ basis: "none" });
  });

  it("the current season's start moves the later seasons from the smallest shipped checkpoint on, for a player with a game (study C)", () => {
    expect(fit.aging.start?.rule).toBe("C2");
    const smallest = Math.min(...fit.aging.start!.checkpoints.map((c) => c.n));
    // The same line at every checkpoint (BUG-120's own test below gives each checkpoint its own).
    const start = (n: number, g: number, rate: number) => ({ teamGames: new Map([["ATL", n], ["BOS", n]]), byCheckpoint: new Map(fit.aging.start!.checkpoints.map((c) => [c.n, new Map([["vet", { g, points: (rate * g) / 82 }]])] as const)) });
    const vet = { id: "1", name: "Vet", athleteId: "vet", dateOfBirth: "1993-01-15", team: "ATL" };
    const [plain] = nbaDynastyValues(ctx, [vet]);
    const [hot] = nbaDynastyValues({ ...ctx, start: start(smallest, smallest, 2800) }, [vet]);
    const [cold] = nbaDynastyValues({ ...ctx, start: start(smallest, smallest, 1200) }, [vet]);
    expect(hot!.start).toMatchObject({ n: smallest, g: smallest, checkpoint: smallest });
    expect(hot!.later[0]!).toBeGreaterThan(plain!.later[0]!);
    expect(cold!.later[0]!).toBeLessThan(plain!.later[0]!);
    expect(hot!.note).toMatch(new RegExp(`this season ${smallest} of ${smallest} games at 34.1/g \\(start rule C2 at ${smallest} games\\)`));
    // Before the smallest checkpoint, and for a player with no game yet: the curve alone, the latter flagged.
    const [early] = nbaDynastyValues({ ...ctx, start: start(smallest - 1, smallest - 1, 2800) }, [vet]);
    expect(early!.later).toEqual(plain!.later);
    expect(early!.start).toBeUndefined();
    const [idle] = nbaDynastyValues({ ...ctx, start: start(smallest, 0, 0) }, [vet]);
    expect(idle!.later).toEqual(plain!.later);
    expect(idle!.flags.join(" ")).toMatch(/no game yet this season/);
    // A player whose team is unknown takes the median team's games.
    const [noTeam] = nbaDynastyValues({ ...ctx, start: start(smallest, smallest, 2800) }, [{ ...vet, team: undefined }]);
    expect(noTeam!.start?.n).toBe(smallest);
  });

  it("a checkpoint's coefficients get that checkpoint's own line, not every game so far (audit BUG-120)", () => {
    const cps = fit.aging.start!.checkpoints.map((c) => c.n).sort((a, b) => a - b);
    const [lo, hi] = [cps[1]!, cps[2]!]; // 10 and 20 in the shipped fit
    const mid = lo + 3; // 13 team games: the 10-game checkpoint applies
    const vet = { id: "1", name: "Vet", athleteId: "vet", dateOfBirth: "1993-01-15", team: "ATL" };
    const line = (g: number, rate: number) => new Map([["vet", { g, points: (rate * g) / 82 }]]);
    // Hot over his team's first 10 games, cold after: the 13-game line is not what the 10-game fit was fitted on.
    const byCheckpoint = new Map(cps.map((n) => [n, n <= lo ? line(n, 2800) : line(n, 1200)] as const));
    const at = (teamGames: number) => nbaDynastyValues({ ...ctx, start: { teamGames: new Map([["ATL", teamGames]]), byCheckpoint } }, [vet])[0]!;
    expect(at(mid).start).toMatchObject({ n: lo, g: lo, checkpoint: lo });
    expect(at(mid).later).toEqual(at(lo).later);
    // From the next checkpoint on, its own line.
    expect(at(hi).start).toMatchObject({ n: hi, g: hi, checkpoint: hi });
    expect(at(hi).later).not.toEqual(at(lo).later);
  });

  it("the namesake guard: a past season's name match onto a held player is refused, and the value says why", () => {
    const src = { dynasty: { currentSeason: 2027, seasons, draft: ctx.draft, birthDates: new Map<string, string>() }, espnRosters: [] as NbaRosterPlayer[], history: new Map() };
    const pool = [{ id: "fa1", name: "vet" }, { id: "fa2", name: "young" }];
    const [vet, young] = dynastyPlayerInputs(pool, src, {}, { taken: new Set(["vet"]), noTeam: new Set() });
    expect(vet).toMatchObject({ id: "fa1", namesake: "the vet with an NBA record is on a roster" });
    expect(vet!.athleteId).toBeUndefined();
    expect(young).toMatchObject({ athleteId: "young" });
    expect(young!.namesake).toBeUndefined();
    const [v] = nbaDynastyValues(ctx, [vet!]);
    expect(v).toMatchObject({ basis: "none", later: [0, 0, 0, 0], namesake: "the vet with an NBA record is on a roster" });
    expect(v!.note).toBe("namesake, not valued: the vet with an NBA record is on a roster");
    // Without the guard the name finds him (the rostered players' own path).
    expect(dynastyPlayerInputs(pool, src)[0]).toMatchObject({ athleteId: "vet" });
    // A player on no NBA team may not take one ESPN lists on a team.
    const espn = [{ athleteId: "young", name: "young", team: "BOS", position: "G" }] as NbaRosterPlayer[];
    const [y] = dynastyPlayerInputs([{ id: "fa2", name: "young" }], { ...src, espnRosters: espn }, {}, { taken: new Set(), noTeam: new Set(["fa2"]) });
    expect(y!.namesake).toBe("Fantrax shows him on no NBA team; ESPN's young plays for BOS");
  });

  it("a rookie spelled differently on Fantrax and ESPN is found in the draft by his alias (audit BUG-126)", () => {
    const src = { dynasty: { currentSeason: 2027, seasons, draft: ctx.draft, birthDates: new Map<string, string>() }, espnRosters: [] as NbaRosterPlayer[], history: new Map() };
    const fantrax = [{ id: "r", name: "R. Three Jr", athleteId: "r3" }];
    const [plain] = nbaDynastyValues(ctx, dynastyPlayerInputs(fantrax, src).map((p) => ({ ...p, playsNow: true })));
    expect(plain).toMatchObject({ basis: "undrafted" }); // without the alias: pick 60
    const inputs = dynastyPlayerInputs(fantrax, src, { "R. Three Jr": "Rookie Three" });
    expect(inputs[0]).toMatchObject({ alias: "Rookie Three" });
    const [v] = nbaDynastyValues(ctx, inputs);
    expect(v).toMatchObject({ basis: "draft" });
    expect(v!.note).toMatch(/NBA pick 3 in 2026/);
    expect(v!.later).toEqual([2, 3, 4, 5].map((y) => Math.round(draftSlotValue(fit, 3, y))));
  });

  it("a pick counts from its rookie season, at its round's mean", () => {
    expect(pickWindowValues(fit, { year: 2027, round: 1 }, 2027)[0]).toBe(0);
    const v = pickWindowValues(fit, { year: 2027, round: 1 }, 2027);
    expect(v[1]!).toBeGreaterThan(0);
    expect(pickWindowValues(fit, { year: 2031, round: 1 }, 2027)).toEqual([0, 0, 0, 0, 0]);
    expect(pickWindowValues(fit, { year: 2027, round: 2 }, 2027)[1]!).toBeLessThan(v[1]!);
    expect(dynastyPickTable(fit, 2027).find((p) => p.year === 2028 && p.round === 1)!.values).toEqual(pickWindowValues(fit, { year: 2028, round: 1 }, 2027));
    expect(seasonLabel(2027)).toBe("2026-27");
  });
});

describe("NBA dynasty trade grade", () => {
  const a = (id: string, values: number[], kind: DynastyAsset["kind"] = "player"): DynastyAsset => ({ id, name: id, kind, values });
  const lineup = { starters: 1, benchWeight: 0, acceptGain: 40, considerLoss: 40 };
  const opts = { seasons: [2027, 2028, 2029], weights: [1, 0.9, 0.81], gamesLeft: 70, lineup };

  it("trading an old star for a young one: worse this season, better across the window", () => {
    const me = { roster: [a("old", [2000, 1500, 1000])], gives: ["old"] };
    const them = { roster: [a("kid", [1700, 1900, 2100])], gives: ["kid"] };
    const g = gradeNbaDynastyTrade(me, them, opts);
    expect(g.my.bySeason.map((x) => x.delta)).toEqual([-300, 400, 1100]);
    const delta = -300 + 0.9 * 400 + 0.81 * 1100;
    expect(g.my.delta).toBeCloseTo(delta, 6);
    expect(g.my.perGame).toBeCloseTo(delta / (70 + 0.9 * 82 + 0.81 * 82), 6);
    expect(g.verdict).toBe(g.my.perGame >= NBA_DYNASTY_PER_GAME ? "accept" : "consider");
    expect(g.reasons.join(" ")).toMatch(/2026-27 -300.0, 2027-28 \+400.0, 2028-29 \+1100.0/);
    expect(g.their.perGame).toBeCloseTo(-g.my.perGame, 6);
  });

  it("a pick I give leaves my side's later seasons and joins theirs", () => {
    const me = { roster: [a("star", [2000, 2000, 2000]), a("p27", [0, 800, 900], "pick")], gives: ["p27"] };
    const them = { roster: [a("role", [900, 900, 900])], gives: ["role"] };
    const g = gradeNbaDynastyTrade(me, them, { ...opts, lineup: { ...lineup, starters: 2 } });
    expect(g.my.bySeason.map((x) => x.delta)).toEqual([900, 100, 0]);
    expect(g.their.bySeason.map((x) => x.delta)).toEqual([-900, -100, 0]);
    expect(g.reasons.join(" ")).toMatch(/valued by their round, not their slot/);
  });

  it("names unknown ids instead of throwing", () => {
    const g = gradeNbaDynastyTrade({ roster: [a("x", [1, 1, 1])], gives: ["nope"] }, { roster: [], gives: [] }, opts);
    expect(g.reasons.join(" ")).toMatch(/unknown ids: nope/);
  });
});
