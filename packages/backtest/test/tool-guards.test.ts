/**
 * The study tools' write guards after the Nov 2 2026 audit (tools/lib; tools have no test folder of their own): a fit
 * fixture is replaced only by a higher version built on the live one (BUG-033, BUG-075), and a pasted one-team roster is
 * saved only merged into a full import (BUG-034).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type NflFitLike, buildOnLive, compareVersions, mergeNflFit, parseVersion, versionRefusal } from "../../../tools/lib/fit-guard";
import { type RosterImportRow, isFullImport, latestFullImport, mergePastedTeam, rosterImportRefusal } from "../../../tools/lib/roster-merge";
import { fixtureCrosswalkPath, indexFromCrosswalkFile, normalizePosition, normalizeTeam } from "@fa/players";
import { type SeedLeague, checkSeedLeagues, seedSeason } from "../../../tools/lib/seed-check";
import { addLook, pacificToday } from "../../../tools/lib/ledger";
import { hoursArg, latestDraftYear, modelDateArg, numberArg } from "../../../tools/lib/cli-args";
import { RuleMergeError, mergeAdoptedRules } from "../../../tools/lib/merge-rules";
import { DEFAULT_NEWS_CONFIG } from "@fa/planner/mlb-news";
import { HoldoutError, type MultiplicityLedger } from "../src";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../../../fixtures/models/${name}`, import.meta.url), "utf8"));

describe("fit versions (audit BUG-033, BUG-075)", () => {
  it("parses and compares labels of one model", () => {
    expect(parseVersion("nba-daily-v1.4")).toEqual({ model: "nba-daily-", parts: [1, 4] });
    expect(compareVersions("nba-daily-v1.5", "nba-daily-v1.4")).toBeGreaterThan(0);
    expect(compareVersions("nba-daily-v1", "nba-daily-v1.0")).toBe(0);
    expect(compareVersions("nba-daily-v1.10", "nba-daily-v1.9")).toBeGreaterThan(0);
    expect(compareVersions("nba-dynasty-v2", "nba-daily-v1.4")).toBeUndefined();
  });
  it("refuses an older, equal or foreign label over the live fit; allows a higher one or no live fit", () => {
    const live = fixture("nba-v1.json").version as string;
    expect(live).toBe("nba-daily-v1.5");
    expect(versionRefusal("nba-daily-v1", live)).toMatch(/higher version/);
    expect(versionRefusal("nba-daily-v1.4", live)).toMatch(/higher version/);
    expect(versionRefusal("nba-daily-v1.5", live)).toMatch(/higher version/);
    expect(versionRefusal("nba-dynasty-v1.6", live)).toMatch(/same model/);
    expect(versionRefusal("nba-daily-v1.6", live)).toBeUndefined();
    expect(versionRefusal("nba-daily-v1", undefined)).toBeUndefined();
    expect(versionRefusal("nfl-forecast-v1.2", fixture("nfl-v1.json").version)).toMatch(/higher version/);
  });
  it("buildOnLive keeps the blocks a refit does not set, one level down for the nested keys", () => {
    const live = fixture("nba-v1.json") as { version: string; params: Record<string, unknown> };
    const refit = { version: "nba-daily-v1.5", params: { seasonCarry: 0.5, returnRamp: undefined } as Record<string, unknown> };
    const out = buildOnLive(live, refit, ["params"]);
    expect(out.version).toBe("nba-daily-v1.5");
    expect(out.params.seasonCarry).toBe(0.5);
    expect(out.params.rosRotation).toEqual(live.params.rosRotation); // round 6's block stays
    expect(out.params.returnedPlay).toEqual(live.params.returnedPlay);
    expect(JSON.parse(JSON.stringify(out)).params.returnRamp).toBeUndefined(); // the refit decided it
    const dynasty = fixture("nba-dynasty-v1.json") as { aging: { start?: unknown; rule: string } };
    const d = buildOnLive(dynasty, { aging: { rule: "A2" } } as typeof dynasty, ["aging"]);
    expect(d.aging.start).toEqual(dynasty.aging.start); // study C's start stays on a dynasty refit
    // B1's per-round pick values (nba-dynasty-v1.2, Nov 5 2026) stay when backtest:nba:dynasty refits the slot curve.
    const live12 = fixture("nba-dynasty-v1.json") as { draft: { rule: string; years: unknown[]; round?: unknown; byRank?: unknown }; aging: object };
    expect(live12.draft.round).toBeDefined();
    const refitDraft = buildOnLive(live12, { draft: { rule: "S1", years: [] } } as unknown as typeof live12, ["aging", "draft"]);
    expect(refitDraft.draft.round).toEqual(live12.draft.round);
    expect(refitDraft.draft.byRank).toEqual(live12.draft.byRank); // B2's owner-rank ratios (v1.3) stay too
    expect(refitDraft.draft.years).toEqual([]);
    expect(buildOnLive(undefined, refit)).toBe(refit);
  });
  it("mergeNflFit keeps the later-week rank, the hazard, the handcuff and their date unless --hazard refits them", () => {
    const live = fixture("nfl-v1.json") as NflFitLike;
    expect(live.laterRank).toEqual({ rule: "ros-order" });
    const refit: NflFitLike = { version: "nfl-forecast-v1.3", fittedAt: "2026-11-03", curves: { new: true }, persistence: { rates: { new: true } } };
    const merged = mergeNflFit(live, refit, { refitHazard: false, today: "2026-11-03" });
    expect(merged.version).toBe("nfl-forecast-v1.3");
    expect(merged.curves).toEqual({ new: true });
    expect(merged.laterRank).toEqual({ rule: "ros-order" });
    expect(merged.persistence.rates).toEqual({ new: true });
    expect(merged.persistence.hazard).toEqual(live.persistence.hazard);
    expect(merged.handcuff).toEqual(live.handcuff);
    expect(merged.hazardFittedAt).toBe(live.hazardFittedAt);
    const withHazard = mergeNflFit(live, { ...refit, persistence: { rates: {}, hazard: { fresh: 1 } }, handcuff: { RB: 1 } }, { refitHazard: true, today: "2026-11-03" });
    expect(withHazard.persistence.hazard).toEqual({ fresh: 1 });
    expect(withHazard.handcuff).toEqual({ RB: 1 });
    expect(withHazard.hazardFittedAt).toBe("2026-11-03");
    expect(withHazard.laterRank).toEqual({ rule: "ros-order" });
    // No live fixture: the refit as it is.
    expect(mergeNflFit(undefined, refit, { refitHazard: false, today: "2026-11-03" })).toBe(refit);
  });
});

describe("a pasted roster (audit BUG-034)", () => {
  type P = { id: string };
  const full = (id: string, periodKey: string, teams = 12): RosterImportRow<P> => ({
    id,
    periodKey,
    payload: { rosters: Object.fromEntries(Array.from({ length: teams }, (_, i) => [String(i + 1), [{ id: `${id}-t${i + 1}` }]])), standings: { "6": { waiverPriority: 3 } }, tradeOffers: [{ key: "offer-1" }] },
  });
  const partial: RosterImportRow<P> = { id: "paste-old", periodKey: "2026-w08", payload: { rosters: { "6": [{ id: "x" }] } } };
  it("a full import holds every team of the league", () => {
    expect(isFullImport(full("a", "2026-w07").payload, 12)).toBe(true);
    expect(isFullImport(partial.payload, 12)).toBe(false);
    expect(isFullImport(full("b", "2026-w07", 11).payload, 12)).toBe(false);
    expect(isFullImport(full("c", "2026-w07", 2).payload, undefined)).toBe(true);
    expect(latestFullImport([partial, full("a", "2026-w07"), full("b", "2026-w06")], 12)?.id).toBe("a");
  });
  it("merges the pasted team into the latest full import, the standings and offers carried over", () => {
    const merged = mergePastedTeam(latestFullImport([partial, full("a", "2026-w07")], 12), "6", [{ id: "mine" }], { season: 2026, teams: 12 });
    if ("refusal" in merged) throw new Error(merged.refusal);
    expect(merged.payload.rosters["6"]).toEqual([{ id: "mine" }]);
    expect(merged.payload.rosters["1"]).toEqual([{ id: "a-t1" }]);
    expect(Object.keys(merged.payload.rosters)).toHaveLength(12);
    expect(merged.payload.standings).toEqual({ "6": { waiverPriority: 3 } });
    expect(merged.payload.tradeOffers).toEqual([{ key: "offer-1" }]);
    expect(merged.payload.mergedFrom).toBe("a");
    expect(merged.payload).not.toHaveProperty("unresolved");
  });
  it("drops the full import's unresolved rows for the pasted team only: the paste resolved every row (audit BUG-051)", () => {
    const base = full("a", "2026-w07");
    base.payload.unresolved = { "6": [{ name: "Old Guy" }], "3": [{ name: "Someone" }] };
    const merged = mergePastedTeam(base, "6", [{ id: "mine" }], { season: 2026, teams: 12 });
    if ("refusal" in merged) throw new Error(merged.refusal);
    expect(merged.payload.unresolved).toEqual({ "3": [{ name: "Someone" }] });
    base.payload.unresolved = { "6": [{ name: "Old Guy" }] };
    const only = mergePastedTeam(base, "6", [{ id: "mine" }], { season: 2026, teams: 12 });
    if ("refusal" in only) throw new Error(only.refusal);
    expect(only.payload).not.toHaveProperty("unresolved");
  });
  it("names the carried teams with the week and time they were read, not the paste's (audit H-27)", () => {
    const base = { ...full("a", "2026-w07"), fetchedAt: new Date("2026-10-20T16:00:00Z") };
    const merged = mergePastedTeam(base, "6", [{ id: "mine" }], { season: 2026, teams: 12 });
    if ("refusal" in merged) throw new Error(merged.refusal);
    expect(merged.payload.carriedTeams).toHaveLength(11);
    expect(merged.payload.carriedTeams).not.toContain("6");
    expect(merged.payload.carriedPeriodKey).toBe("2026-w07");
    expect(merged.payload.oldestReadAt).toBe("2026-10-20T16:00:00.000Z");
    // A base that was itself a one-team read keeps its own oldest time.
    base.payload.oldestReadAt = "2026-10-19T10:00:00.000Z";
    const again = mergePastedTeam(base, "6", [{ id: "mine" }], { season: 2026, teams: 12 });
    if ("refusal" in again) throw new Error(again.refusal);
    expect(again.payload.oldestReadAt).toBe("2026-10-19T10:00:00.000Z");
  });
  it("refuses without a full import, or with one from another season", () => {
    expect(mergePastedTeam(undefined, "6", [{ id: "mine" }], { season: 2026, teams: 12 })).toHaveProperty("refusal");
    expect(mergePastedTeam(partial, "6", [{ id: "mine" }], { season: 2026, teams: 12 })).toHaveProperty("refusal");
    expect(mergePastedTeam(full("a", "2025-w17"), "6", [{ id: "mine" }], { season: 2026, teams: 12 })).toHaveProperty("refusal");
  });
});

describe("roster:import refuses an import that would stand in for the league wrongly (audit BUG-184)", () => {
  it("a scrape with no team, fewer teams than the league's, a week outside 1-18, or teams on different weeks", () => {
    expect(rosterImportRefusal({ teams: 0, weeks: [], leagueTeams: 12 })).toMatch(/no team was parsed/);
    expect(rosterImportRefusal({ teams: 0, weeks: [], leagueTeams: undefined })).toMatch(/no team was parsed/);
    expect(rosterImportRefusal({ teams: 11, weeks: Array(11).fill(7), leagueTeams: 12 })).toMatch(/11 of the league's 12 teams/);
    expect(rosterImportRefusal({ teams: 1, weeks: [7], leagueTeams: undefined })).toMatch(/one team/);
    expect(rosterImportRefusal({ teams: 12, weeks: [...Array(11).fill(7), 8], leagueTeams: 12 })).toMatch(/weeks differ \(7, 8\)/);
    expect(rosterImportRefusal({ teams: 12, weeks: Array(12).fill(19), leagueTeams: 12 })).toMatch(/week 19 is not a regular-season week/);
    expect(rosterImportRefusal({ teams: 12, weeks: Array(12).fill(0), leagueTeams: 12 })).toMatch(/week 0/);
    expect(rosterImportRefusal({ teams: 12, weeks: Array(12).fill(7), leagueTeams: 12 })).toBeUndefined();
    expect(rosterImportRefusal({ teams: 2, weeks: [7, 7], leagueTeams: undefined })).toBeUndefined();
  });
  it("a paste holds one team by design (merged into a full import later), but its --week must be a week number", () => {
    expect(rosterImportRefusal({ teams: 1, weeks: [6], leagueTeams: 12, pasted: true })).toBeUndefined();
    expect(rosterImportRefusal({ teams: 1, weeks: [Number("abc")], leagueTeams: 12, pasted: true })).toMatch(/week NaN is not a regular-season week/);
    expect(rosterImportRefusal({ teams: 1, weeks: [6.5], leagueTeams: 12, pasted: true })).toMatch(/not a regular-season week/);
    expect(rosterImportRefusal({ teams: 0, weeks: [6], leagueTeams: 12, pasted: true })).toMatch(/no team/);
  });
});

describe("db:seed's season (audit BUG-226)", () => {
  it("an empty SEASON is unset (2026, the committed crosswalk's), never season 0; anything but a season year throws", () => {
    expect(seedSeason(undefined)).toBe(2026);
    expect(seedSeason("")).toBe(2026);
    expect(seedSeason(" ")).toBe(2026);
    expect(seedSeason("2027")).toBe(2027);
    for (const bad of ["0", "abc", "2026.5", "26"]) expect(() => seedSeason(bad)).toThrow(/SEASON/);
  });
});

describe("db:seed checks every league before its first write (audit BUG-228)", () => {
  const players = new Map([["Josh Allen|QB", { id: "allen", name: "Josh Allen" }], ["Puka Nacua|WR", { id: "nacua", name: "Puka Nacua" }]]);
  const lookup = (p: { name: string; position: string }) => players.get(`${p.name}|${p.position}`);
  const byId = (id: string) => [...players.values()].find((p) => p.id === id);
  const r = "leagues/x/ruleset.v1.json";
  it("resolves every NFL league's preferences, skipping NBA leagues and leagues without any", () => {
    const { preferences, problems } = checkSeedLeagues(
      [
        { id: "a", rulesetPath: r, preferences: { protectedPlayers: [{ name: "Josh Allen", position: "QB" }] }, automation: { set_lineup: "recommend" } },
        { id: "b", rulesetPath: r },
        { id: "hawks", sport: "nba", rulesetPath: r, preferences: { protectedPlayers: [{ name: "Nobody", position: "PG" }] } },
      ],
      lookup,
      byId,
    );
    expect(problems).toEqual([]);
    expect([...preferences.keys()]).toEqual(["a"]);
    expect(preferences.get("a")!.protectedPlayerIds).toEqual(["allen"]);
  });
  it("a problem in a later league is found before anything is written, with every league's problems", () => {
    const { problems } = checkSeedLeagues(
      [
        { id: "first", rulesetPath: r, preferences: { protectedPlayers: [{ name: "Josh Allen", position: "QB" }] } },
        { id: "second", rulesetPath: r, preferences: { protectedPlayers: [{ name: "Not A Player", position: "RB" }], injuryOverrides: [{ player: "Ghost", position: "WR", outThrough: 9, pReturn: 0.5 }] } },
        { id: "third", rulesetPath: r, preferences: { injuryOverrides: [{ player: "nacua", outThrough: 0, pReturn: 0.5 }] } },
        { id: "fourth", rulesetPath: r, waivers: { alert: { day: "Someday", time: "18:00" } } },
        { id: "fifth", rulesetPath: r, automation: { set_lineup: "always" as never }, automationAfterFirstSave: { teleport: "auto" } as never },
      ],
      lookup,
      byId,
    );
    expect(problems).toHaveLength(6);
    expect(problems[0]).toMatch(/^second: protected players not found.*Not A Player/);
    expect(problems[1]).toMatch(/^second: injury-override players not found.*Ghost/);
    expect(problems[2]).toMatch(/^third: .*outThrough must be a positive week number/);
    expect(problems[3]).toMatch(/^fourth: .*the day must be one of/);
    expect(problems[4]).toMatch(/^fifth: automation: unknown level "always" for set_lineup/);
    expect(problems[5]).toMatch(/^fifth: automationAfterFirstSave: unknown action type "teleport"/);
  });
  it("leagues.json as committed checks out against the committed crosswalk", () => {
    const cfg = JSON.parse(readFileSync(new URL("../../../leagues/leagues.json", import.meta.url), "utf8")) as { leagues: SeedLeague[] };
    const index = indexFromCrosswalkFile(fixtureCrosswalkPath(seedSeason(undefined)));
    const { preferences, problems } = checkSeedLeagues(
      cfg.leagues,
      (p) => {
        const pos = normalizePosition(p.position);
        return pos ? index.byExactName(p.name, pos, normalizeTeam(p.team)) : undefined;
      },
      (id) => index.get(id),
    );
    expect(problems).toEqual([]);
    expect(preferences.has("hypeseason")).toBe(true);
  });
});

describe("the study tools' ledger lines (audit BUG-186)", () => {
  it("a run's line goes on its test season; never on the holdout, whose one final run openFinalHoldout enters", () => {
    const ledger: MultiplicityLedger = { about: "", seasons: { "2026": { role: "test", looks: [] }, "2027": { role: "holdout", looks: [] } } };
    addLook(ledger, 2026, { date: "2026-11-24", study: "D1", comparisons: 3 });
    addLook(ledger, 2025, { date: "2026-11-24", study: "H0", comparisons: 0 });
    expect(ledger.seasons["2026"]!.looks).toEqual([{ date: "2026-11-24", study: "D1", comparisons: 3 }]);
    expect(ledger.seasons["2025"]).toEqual({ role: "test", looks: [{ date: "2026-11-24", study: "H0", comparisons: 0 }] });
    expect(() => addLook(ledger, 2027, { date: "2027-05-01", study: "D1", comparisons: 3 })).toThrow(HoldoutError);
    expect(() => addLook(ledger, 2026, { date: "2027-05-01", study: "D1", comparisons: 3, final: true })).toThrow(HoldoutError);
    expect(ledger.seasons["2027"]!.looks).toEqual([]);
  });
  it("dates a line by the Pacific day", () => {
    expect(pacificToday(new Date("2026-11-25T05:00:00Z"))).toBe("2026-11-24"); // 9 PM PST
  });
});

describe("the tools' argument checks (audit BUG-230)", () => {
  it("trigger:runs --hours is a whole number of hours, never NaNh", () => {
    expect(hoursArg("24")).toBe(24);
    expect(hoursArg("1")).toBe(1);
    for (const bad of ["abc", "", "0", "1.5", "-3", "721", undefined]) expect(() => hoursArg(bad)).toThrow(/--hours/);
  });
  it("nba:drafts reads this year's draft from June on (it is run right after the late-June draft)", () => {
    expect(latestDraftYear(new Date("2027-06-27T20:00:00Z"))).toBe(2027); // the day after a June 26 draft: was 2026
    expect(latestDraftYear(new Date("2027-07-15T20:00:00Z"))).toBe(2027);
    expect(latestDraftYear(new Date("2027-05-31T20:00:00Z"))).toBe(2026);
    expect(latestDraftYear(new Date("2027-06-01T06:00:00Z"))).toBe(2026); // still May 31 in Pacific time
    expect(latestDraftYear(new Date("2026-11-24T20:00:00Z"))).toBe(2026);
  });
});

describe("a study's final rules from its adopted rules (audit B-59)", () => {
  const D = DEFAULT_NEWS_CONFIG.roles;
  it("no adopted rule, or one, gives the defaults or that rule, as before", () => {
    expect(mergeAdoptedRules(D, [])).toEqual(D);
    const hitter = { ...D, windowDays: D.windowDays + 7, hitter: { ...D.hitter, everyday: 0.85 } };
    expect(mergeAdoptedRules(D, [hitter])).toEqual(hitter);
    // The grid's own entry for the rule that was adopted (the hitter rule at the defaults' values) changes nothing.
    expect(mergeAdoptedRules(D, [{ ...D, hitter: { ...D.hitter } }])).toEqual(D);
  });
  it("keeps both rules' values when two adopted rules share a block", () => {
    const absent = { ...D, hitter: { ...D.hitter, absentGames: D.hitter.absentGames + 1 } };
    const role = { ...D, minClubGames: D.minClubGames + 2, hitter: { ...D.hitter, everyday: 0.85, leaveEveryday: 0.65 } };
    const skipped = { ...D, pitcher: { ...D.pitcher, skippedDays: D.pitcher.skippedDays + 2 } };
    const out = mergeAdoptedRules(D, [role, absent, skipped]);
    expect(out).toEqual({ ...D, minClubGames: D.minClubGames + 2, hitter: { ...D.hitter, everyday: 0.85, leaveEveryday: 0.65, absentGames: D.hitter.absentGames + 1 }, pitcher: { ...D.pitcher, skippedDays: D.pitcher.skippedDays + 2 } });
    expect(mergeAdoptedRules(D, [skipped, absent, role])).toEqual(out);
    expect(D).toEqual(DEFAULT_NEWS_CONFIG.roles);
  });
  it("stops when two adopted rules tune one value differently, naming the field", () => {
    const a = { ...D, pitcher: { ...D.pitcher, reliefInARow: 2, closerSaves: 5 } };
    const b = { ...D, pitcher: { ...D.pitcher, reliefInARow: 2, closerSaves: 6 } };
    expect(() => mergeAdoptedRules(D, [a, b])).toThrow(RuleMergeError);
    expect(() => mergeAdoptedRules(D, [a, b])).toThrow(/pitcher\.closerSaves \(5 and 6\)/);
    expect(() => mergeAdoptedRules(D, [{ ...D, windowDays: 99 }, { ...D, windowDays: 98 }])).toThrow(/windowDays/);
  });
});

describe("pnpm backtest:prospect's guards (audit H-21)", () => {
  it("--record is refused once the ledger has the study's look", async () => {
    const { prospectRecordRefusal } = await import("../../../tools/lib/prospect-guard");
    expect(prospectRecordRefusal([])).toBeUndefined();
    expect(prospectRecordRefusal([{ study: "Dynasty value v1", date: "2026-11-20" }])).toBeUndefined();
    expect(prospectRecordRefusal([{ study: "Dynasty value v1" }, { study: "Prospect rating: A (slot + college vs the slot) and B", date: "2026-12-06" }])).toMatch(/already scored \(2026-12-06.*--record is refused/);
    // The ledger on record already holds the one scored run.
    const { readFileSync } = await import("node:fs");
    const ledger = JSON.parse(readFileSync(new URL("../../../docs/backtest/ledger.json", import.meta.url), "utf8")) as { dynasty: { looks: Array<{ study: string }> } };
    expect(prospectRecordRefusal(ledger.dynasty.looks)).toBeDefined();
  });
  it("--write-fit never replaces the shipped fit without --force and a higher version, nor writes any fit without study B's recorded pass", async () => {
    const { prospectFitRefusal } = await import("../../../tools/lib/prospect-guard");
    const live = { out: "fixtures/models/prospect-rating-v1.json", exists: true, liveVersion: "prospect-rating-v1", studyBPassed: true };
    expect(prospectFitRefusal({ ...live, force: false, version: "prospect-rating-v1" })).toMatch(/refusing to overwrite it without --force/);
    expect(prospectFitRefusal({ ...live, force: true, version: "prospect-rating-v1" })).toMatch(/only replaced by a higher version \(pass --fit-version/);
    expect(prospectFitRefusal({ ...live, force: true, version: "prospect-rating-v1.1" })).toBeUndefined();
    expect(prospectFitRefusal({ ...live, force: true, version: "prospect-rating-v1.1", studyBPassed: false })).toMatch(/does not show study B passing/);
    expect(prospectFitRefusal({ ...live, force: true, version: "prospect-rating-v1.1", studyBPassed: undefined })).toMatch(/does not show study B passing/);
    // A new file elsewhere (a trial fit) needs only the pass.
    expect(prospectFitRefusal({ out: "data/raw/trial.json", exists: false, force: false, version: "prospect-rating-v1", liveVersion: undefined, studyBPassed: true })).toBeUndefined();
  });
});

describe("numbers and dates on the tools' command lines (audit H-27)", () => {
  it("a number that is not finite, not whole when it must be, or outside the limits throws", () => {
    expect(numberArg("market", "0.62", { min: 0.01, max: 10 })).toBe(0.62);
    expect(numberArg("days", "14", { integer: true, min: 0 })).toBe(14);
    for (const bad of ["abc", "", undefined, "Infinity", "NaN"]) expect(() => numberArg("market", bad, { min: 0.01 })).toThrow(/--market/);
    expect(() => numberArg("market", "0", { min: 0.01 })).toThrow(/at least 0.01/);
    expect(() => numberArg("days", "1.5", { integer: true })).toThrow(/whole number/);
    expect(() => numberArg("days", "-1", { integer: true, min: 0 })).toThrow(/at least 0/);
  });
  it("a model date is --date, else the newest input's Pacific day, else today's Pacific day; never the UTC day", () => {
    expect(modelDateArg("2026-12-11")).toBe("2026-12-11");
    for (const bad of ["12/11/2026", "2026-13-01", "2026-02-30", "today", ""]) expect(() => modelDateArg(bad)).toThrow(/--date/);
    // 9 PM PST on Dec 16 is already Dec 17 in UTC.
    const evening = new Date("2026-12-17T05:00:00Z");
    expect(modelDateArg(undefined, [], evening)).toBe("2026-12-16");
    // The same inputs give the same date on any later day.
    const inputs = [new Date("2026-12-10T20:00:00Z"), new Date("2026-12-11T07:30:00Z")];
    expect(modelDateArg(undefined, inputs, evening)).toBe("2026-12-10");
    expect(modelDateArg(undefined, inputs, new Date("2027-01-05T00:00:00Z"))).toBe("2026-12-10");
  });
});
