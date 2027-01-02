/**
 * The Hawks' cloud path without the network or Trigger.dev: the plan from the fixtures (Fantrax roster of Oct 21,
 * sportsdataverse files of Oct 20-21), the ledger round trip (intent → awaiting_approval → Approve → submitted) in an
 * in-memory database, and the executor running the approved lineup through a recorded Fantrax transport.
 */
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { BrowserFantraxTransport, FantraxBrowserUnavailableError, FantraxClient, type FantraxRemoteBrowser, LoginRequiredError, matchupPeriodFor, parseMatchupPeriods, parseRosterInfo, RecordedTransport } from "@fa/connector-fantrax";
import { actions, applyDecision, exceptions, history, leagues, openExceptions, raiseException, recordIntent, resolveException, snapshots, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { gamesOn, latestNbaDepth, latestNbaInjuries, type NbaInjuryRow, type NbaPlayerGame, normalizeNbaTeam, parseCsv, parseNbaDepthCharts, parseNbaInjuries, parseNbaPlayerBox, parseNbaRosters, parseNbaSchedule, parseParquet } from "@fa/ingest";
import type { DynastyFit, NbaFit } from "@fa/models";
import { requireRuleset } from "@fa/rules";
import { eq, sql } from "drizzle-orm";
import { type DailyPlayer, type NbaIdCrosswalk, matchupOdds, nbaAppearances } from "@fa/planner";
import { appearanceRate } from "@fa/models";
import { type HawksSources, MissingBrowserlessTokenError, MissingFantraxCookieError, archiveFantraxRoster, archiveNbaSnapshots, boxThroughFor, describeHawksPlan, describeLockCheck, espnInjuriesWhole, espnInjury, fantraxSignInStop, liveInjuriesPartial, liveInjuriesUnchecked, openFantrax, hawksLockCheck, hawksMatchup, hawksTeamValues, matchupPlayers, fantraxPeriodCheck, planHawksDay, sourceProblems, supersedeOpenLineups, unmatchedNotices } from "../src/lib/hawks";
import { AUTO_ACTOR, autoSubmit } from "../src/lib/auto";
import { hawksPlanSnapshot } from "../src/trigger/hawks-daily";
import { LINEUP_STEP_NOTICE, executeHawksSubmitted, lineupStepNotice, outcomePushes } from "../src/trigger/hawks-execute";

const root = new URL("../../../", import.meta.url).pathname;
const fx = (p: string) => readFileSync(root + p, "utf8");
const ruleset = requireRuleset(JSON.parse(fx("leagues/hawks/ruleset.v1.json")));
const rosterData = JSON.parse(fx("fixtures/hawks/fantrax/team-roster-2026-10-21.json")).responses[0].data;
const standingsData = JSON.parse(fx("fixtures/hawks/fantrax/standings-2026-10-21.json")).responses[0].data;
const fit = JSON.parse(fx("fixtures/models/nba-v1.json")) as NbaFit;
const crosswalk = JSON.parse(fx("leagues/hawks/espn-ids.json")) as NbaIdCrosswalk;

async function sources(): Promise<HawksSources> {
  const box = parseNbaPlayerBox(parseCsv(fx("fixtures/ingest/nba/player-box-2027-2026-10-20.csv")));
  const history = new Map<string, NbaPlayerGame[]>();
  for (const g of box) history.set(g.athleteId, [...(history.get(g.athleteId) ?? []), g]);
  return {
    schedule: parseNbaSchedule(parseCsv(fx("fixtures/ingest/nba/schedule-2027-oct20-nov02.csv"))),
    espnRosters: parseNbaRosters(parseCsv(fx("fixtures/ingest/nba/rosters-2027-sample.csv"))),
    history,
    injuries: latestNbaInjuries(parseNbaInjuries(await parseParquet(new Uint8Array(readFileSync(root + "fixtures/ingest/nba/injuries-2027-2026-10-20.parquet"))))),
    depth: latestNbaDepth(parseNbaDepthCharts(await parseParquet(new Uint8Array(readFileSync(root + "fixtures/ingest/nba/depthcharts-2027-2026-10-20.parquet"))))),
    fetchedAt: new Date("2026-10-21T14:00:00Z"),
  };
}

describe("the Hawks' day", () => {
  let src: HawksSources;
  beforeAll(async () => {
    src = await sources();
  });

  it("plans Oct 21 from the Fantrax roster: benches the players without a game, respects the slots", () => {
    const roster = parseRosterInfo(rosterData);
    const day = planHawksDay({ ruleset, roster, sources: src, date: "2026-10-21" });
    expect(day.fantraxPeriod).toBe(2);
    expect(day.games.length).toBe(11);
    expect(day.players).toHaveLength(13);
    expect(day.plan.violations.filter((v) => v.severity === "error")).toEqual([]);
    const topic = day.players.find((p) => p.name === "Nikola Topic")!;
    expect(topic.expected).toBe(0);
    expect(topic.note).toMatch(/no game today/);
    expect(day.plan.lineup.find((a) => a.playerId === topic.id)?.slot).toBe("BN");
    expect(day.plan.starters.map((s) => s.slot).sort()).toEqual(["C", "F", "F", "FLX", "G", "G"]);
    expect(day.text).toMatch(/Hawks 2026-10-21: 11 NBA games/);
    // The roster sample covers 11 NBA teams, so some Hawks have no ESPN data in this test; the live file covers all.
    expect(day.unmatched.length).toBeLessThan(13);
  });

  it("a player in an IR slot with no injury report on either site and a game is said, never moved (audit D-12)", () => {
    const now = new Date("2026-10-21T17:00:00Z");
    const base = planHawksDay({ ruleset, roster: parseRosterInfo(rosterData), sources: src, date: "2026-10-21", now });
    expect(base.healthyOnIr).toBeUndefined();
    const healthy = base.players.find((p) => p.athleteId && p.tipoff && p.pPlay === 1 && !parseRosterInfo(rosterData).players.find((r) => r.scorerId === p.id)!.tag)!;
    expect(healthy).toBeDefined();
    const onIr = JSON.parse(JSON.stringify(rosterData));
    for (const r of onIr.tables[0].rows) if (r.scorer?.scorerId === healthy.id) r.statusId = "3";
    const day = planHawksDay({ ruleset, roster: parseRosterInfo(onIr), sources: src, date: "2026-10-21", now });
    expect(day.healthyOnIr?.map((h) => h.name)).toEqual([healthy.name]);
    expect(day.plan.lineup.find((a) => a.playerId === healthy.id)?.slot).toBe("IR");
    expect(day.text).toContain(`HEALTHY ON IR: ${healthy.name} has no injury report on ESPN or Fantrax`);
    // On ESPN's report he is no news.
    const injured = { asOf: "2026-10-21", athleteId: healthy.athleteId!, name: healthy.name, position: "G", status: "Out", fantasyStatus: "OUT" as const, injury: "Knee" };
    const live = { fetchedAt: now, byAthlete: new Map([...src.injuries.byAthlete, [healthy.athleteId!, injured]]) };
    expect(planHawksDay({ ruleset, roster: parseRosterInfo(onIr), sources: { ...src, liveInjuries: live }, date: "2026-10-21", now }).healthyOnIr).toBeUndefined();
    // A stale or partial ESPN list says nothing (he may only have fallen off it).
    expect(planHawksDay({ ruleset, roster: parseRosterInfo(onIr), sources: src, date: "2026-10-21", now: new Date("2026-10-24T17:00:00Z") }).healthyOnIr).toBeUndefined();
    expect(espnInjuriesWhole({ injuries: src.injuries, liveInjuries: { fetchedAt: now, byAthlete: new Map() } }, now)).toBe(false);
    expect(espnInjuriesWhole(src, now)).toBe(true);
  });

  it("one too many on the bench (a 2-for-1 trade) is a roster limit: the best six are still planned, said once (audit O-03)", () => {
    expect(planHawksDay({ ruleset, roster: parseRosterInfo(rosterData), sources: src, date: "2026-10-21" }).rosterLimit).toBeUndefined();
    // Three of the G-League unit put on the reserve: sixteen on the main roster for six starters and nine bench spots.
    const crowded = JSON.parse(JSON.stringify(rosterData));
    for (const r of crowded.tables[0].rows.filter((x: { statusId?: string }) => x.statusId === "9").slice(0, 3)) r.statusId = "2";
    const day = planHawksDay({ ruleset, roster: parseRosterInfo(crowded), sources: src, date: "2026-10-21" });
    expect(day.players).toHaveLength(16);
    expect(day.plan.violations.filter((v) => v.severity === "error").map((v) => v.message)).toEqual(["Slot BN has 10 players; it holds 9."]);
    expect(day.rosterLimit).toEqual(["Slot BN has 10 players; it holds 9."]);
    expect(day.plan.starters.map((s) => s.slot).sort()).toEqual(["C", "F", "F", "FLX", "G", "G"]);
    expect(day.text).toMatch(/ROSTER LIMIT: Slot BN has 10 players; it holds 9\. Only a roster move fixes it/);
    expect(day.text).not.toMatch(/RULE ERRORS/);
  });

  it("late injury news: a Fantrax tag benches a starter ESPN's file had healthy; ESPN's newer live entry beats an older tag", () => {
    const base = planHawksDay({ ruleset, roster: parseRosterInfo(rosterData), sources: src, date: "2026-10-21" });
    const star = base.plan.starters.find((x) => x.player.expected > 0 && x.player.athleteId)!.player;
    // Fantrax shows him Out; ESPN's daily file does not list him.
    const tagged = parseRosterInfo(rosterData);
    tagged.players.find((p) => p.scorerId === star.id)!.tag = { status: "OUT", label: "Knee - Out - Expected return Oct 30" };
    const day = planHawksDay({ ruleset, roster: tagged, sources: src, date: "2026-10-21", fantraxTagSince: new Map([[star.id, new Date("2026-10-21T20:00:00Z")]]) });
    const p = day.players.find((x) => x.id === star.id)!;
    expect(p.expected).toBe(0);
    expect(p.note).toMatch(/\[Fantrax: Knee - Out - Expected return Oct 30\]/);
    expect(day.plan.starters.some((s) => s.player.id === star.id)).toBe(false);
    expect(day.text).toMatch(/Injuries as of .+ \(ESPN daily; the live list was not read\) and Fantrax's tags/);
    // ESPN's live list has him GTD, updated after the tag first showed: ESPN wins, half value.
    const live = { fetchedAt: new Date("2026-10-21T22:00:00Z"), byAthlete: new Map([[star.athleteId!, { asOf: "2026-10-21", athleteId: star.athleteId!, name: star.name, position: "", status: "Day-To-Day", fantasyStatus: "GTD" as const, updatedAt: new Date("2026-10-21T21:30:00Z") }]]) };
    const day2 = planHawksDay({ ruleset, roster: tagged, sources: { ...src, liveInjuries: live }, date: "2026-10-21", fantraxTagSince: new Map([[star.id, new Date("2026-10-21T20:00:00Z")]]) });
    const p2 = day2.players.find((x) => x.id === star.id)!;
    expect(p2.expected).toBeCloseTo(star.expected / 2, 1);
    expect(p2.note).toMatch(/\[ESPN newer than Fantrax's Knee - Out/);
    expect(day2.text).toMatch(/Injuries: ESPN live at 3:00 PM PT and Fantrax's tags, newest wins/);
  });

  it("a live list far smaller than the daily file is partial: a player missing from it keeps his daily-file report (audit BUG-211)", () => {
    const fetchedAt = new Date("2026-10-21T22:00:00Z");
    const daily = [...src.injuries.byAthlete.values()];
    expect(daily).toHaveLength(93);
    const out = daily.find((r) => r.fantasyStatus === "OUT")!;
    const others = daily.filter((r) => r.athleteId !== out.athleteId);
    const entry = (r: NbaInjuryRow) => [r.athleteId, { ...r, asOf: "2026-10-21" }] as const;
    // One player on ESPN's live list against 93 on the daily file: not a believable list.
    const partial: HawksSources = { ...src, liveInjuries: { fetchedAt, byAthlete: new Map([entry(others[0]!)]) } };
    expect(liveInjuriesPartial(partial)).toEqual({ players: 1, daily: 93 });
    expect(espnInjury(partial, out.athleteId)).toBe(src.injuries.byAthlete.get(out.athleteId));
    expect(espnInjury(partial, others[0]!.athleteId)).toMatchObject({ asOf: "2026-10-21" });
    // Half the daily file's count or more: believable, and a player missing from it is off ESPN's report now.
    const believable: HawksSources = { ...src, liveInjuries: { fetchedAt, byAthlete: new Map(others.slice(0, Math.ceil(daily.length / 2)).map(entry)) } };
    expect(liveInjuriesPartial(believable)).toBeUndefined();
    expect(espnInjury(believable, out.athleteId)).toBeUndefined();
    // No daily file to compare with: whatever the live list holds stands.
    expect(liveInjuriesPartial({ ...partial, injuries: { asOf: undefined, byAthlete: new Map() } })).toBeUndefined();
    const day = planHawksDay({ ruleset, roster: parseRosterInfo(rosterData), sources: partial, date: "2026-10-21" });
    expect(day.sourcesAsOf.liveInjuriesPartial).toEqual({ players: 1, daily: 93 });
    expect(day.text).toMatch(/ESPN's live list held 1 player against 93 on the daily file of 2026-10-20: the daily file stands for anyone missing from it\./);
    expect(planHawksDay({ ruleset, roster: parseRosterInfo(rosterData), sources: believable, date: "2026-10-21" }).text).not.toMatch(/live list held/);
  });

  it("on the day the roster was read, Fantrax showing no game wins over ESPN's schedule (audit BUG-212: a postponed game)", () => {
    const date = "2026-10-21";
    const now = new Date("2026-10-21T16:00:00Z"); // 9 AM PT, before any tip-off
    const base = planHawksDay({ ruleset, roster: parseRosterInfo(rosterData), sources: { ...src, ruleset }, date, fit, crosswalk, now });
    const star = base.plan.starters.find((s) => s.player.expected > 0 && s.player.tipoff)!.player;
    expect(star.note).not.toMatch(/Fantrax shows no game/);
    // His game is postponed: Fantrax drops it from his row before ESPN's daily schedule file catches up.
    const postponed = parseRosterInfo(rosterData);
    postponed.players.find((p) => p.scorerId === star.id)!.opponent = "";
    const day = planHawksDay({ ruleset, roster: postponed, sources: { ...src, ruleset }, date, fit, crosswalk, now });
    const p = day.players.find((x) => x.id === star.id)!;
    expect(p.expected).toBe(0);
    expect(p.tipoff).toBeUndefined();
    expect(p.note).toMatch(/no game today \[Fantrax shows no game: -; ESPN's schedule has one, Fantrax wins\]/);
    expect(day.plan.starters.some((s) => s.player.id === star.id)).toBe(false);
    // Another day's plan from this read (a dry run): Fantrax's cell is not that day's, so ESPN's schedule stands.
    const other = planHawksDay({ ruleset, roster: postponed, sources: { ...src, ruleset }, date, fit, crosswalk, now: new Date("2026-10-20T16:00:00Z") });
    expect(other.players.find((x) => x.id === star.id)!.expected).toBe(star.expected);
    // Everyone else is planned as before.
    expect(day.players.filter((x) => x.id !== star.id).map((x) => [x.name, x.expected])).toEqual(base.players.filter((x) => x.id !== star.id).map((x) => [x.name, x.expected]));
  });

  it("a player's game is his Fantrax team's: a trade ESPN's roster file has not caught up with still counts (audit D-02)", () => {
    const date = "2026-10-21";
    const now = new Date("2026-10-21T16:00:00Z"); // 9 AM PT, before any tip-off
    const roster = parseRosterInfo(rosterData);
    const base = planHawksDay({ ruleset, roster, sources: { ...src, ruleset }, date, fit, crosswalk, now });
    // Peterson: ESPN's file and Fantrax both say UTA (at MEM, 5 PM PT).
    const peterson = base.players.find((p) => p.name === "Darryn Peterson")!;
    expect(peterson.note).toMatch(/^UTA: /);
    expect(peterson.note).not.toMatch(/ESPN's roster file on/);
    const utaTip = gamesOn(src.schedule, date).teams.get("UTA")!;
    expect(peterson.tipoff).toEqual(utaTip);
    // Traded to Golden State overnight: Fantrax shows GS at once, ESPN's file still has him on Utah.
    const traded = parseRosterInfo(rosterData);
    traded.players.find((p) => p.name === "Darryn Peterson")!.nbaTeam = "GS";
    const day = planHawksDay({ ruleset, roster: traded, sources: { ...src, ruleset }, date, fit, crosswalk, now });
    const moved = day.players.find((p) => p.name === "Darryn Peterson")!;
    expect(moved.tipoff).toEqual(gamesOn(src.schedule, date).teams.get("GSW"));
    expect(moved.tipoff).not.toEqual(utaTip);
    expect(moved.expected).toBeGreaterThan(0);
    expect(moved.note).toMatch(/^GSW: .*\[Fantrax has him on GSW, ESPN's roster file on UTA: GSW's game counts\]/);
    // A team with no game in ESPN's schedule today (a postponed game is dropped from it) is still no game: ESPN's veto.
    traded.players.find((p) => p.name === "Darryn Peterson")!.nbaTeam = "DEN";
    expect(gamesOn(src.schedule, date).teams.has("DEN")).toBe(false);
    const off = planHawksDay({ ruleset, roster: traded, sources: { ...src, ruleset }, date, fit, crosswalk, now }).players.find((p) => p.name === "Darryn Peterson")!;
    expect(off.expected).toBe(0);
    expect(off.tipoff).toBeUndefined();
  });

  it("a traded player's P(plays) counts his new team's games, not the old team's that ESPN's roster file still lists (audit BUG-037)", () => {
    // Peterson, UTA on both sites, plays Utah's games Oct 21-28; traded to Golden State Oct 29, Utah plays Oct 31 without him.
    const roster = parseRosterInfo(rosterData);
    const hawk = roster.players.find((p) => p.name === "Darryn Peterson")!;
    const athleteId = planHawksDay({ ruleset, roster, sources: { ...src, ruleset }, date: "2026-10-21", fit, crosswalk }).players.find((p) => p.id === hawk.scorerId)!.athleteId!;
    expect(src.espnRosters.find((r) => r.athleteId === athleteId)!.team).toBe("UTA");
    const template = [...src.history.values()][0]![0]!;
    const game = (who: string, team: NbaPlayerGame["team"], gameDate: string, min: number): NbaPlayerGame => ({ ...template, athleteId: who, name: who, team, gameDate, gameId: `${who}-${gameDate}`, dnp: false, stats: { ...template.stats, min, pts: min ? 23 : 0 } });
    const history = new Map(src.history);
    history.set(athleteId, ["2026-10-21", "2026-10-23", "2026-10-25", "2026-10-26", "2026-10-28"].map((d) => game(athleteId, "UTA", d, 32)));
    history.set("teammate", ["2026-10-31"].map((d) => game("teammate", "UTA", d, 30))); // the box file has Utah's Oct 31 game
    const date = "2026-11-02";
    const schedule = src.schedule.map((g) => (g.gameDate < date ? { ...g, completed: true } : g));
    const stale: HawksSources = { ...src, ruleset, history, schedule };
    const fresh: HawksSources = { ...stale, espnRosters: src.espnRosters.map((r) => (r.athleteId === athleteId ? { ...r, team: "GSW" as typeof r.team } : r)) };
    const traded = parseRosterInfo(rosterData);
    traded.players.find((p) => p.scorerId === hawk.scorerId)!.nbaTeam = "GS";
    const now = new Date("2026-11-02T17:00:00Z"); // 9 AM PT
    const pick = (s: HawksSources) => planHawksDay({ ruleset, roster: traded, sources: s, date, fit, crosswalk, now }).players.find((p) => p.id === hawk.scorerId)!;
    const right = pick(fresh);
    const lagging = pick(stale);
    // With no Golden State game of his yet, his own last games stand; Utah's Oct 31 game without him is no miss.
    expect(right.pPlay).toBeGreaterThan(0.85);
    expect(lagging.pPlay).toBe(right.pPlay);
    expect(lagging.expected).toBe(right.expected);
    expect(lagging.note).toMatch(/\[Fantrax has him on GSW, ESPN's roster file on UTA: GSW's game counts\]/);
    // The rest-of-season values count the same team.
    const ros = (s: HawksSources) => hawksTeamValues({ roster: traded, sources: s, fit, date, crosswalk }).ros.find((r) => r.id === hawk.scorerId)!;
    expect(ros(stale)).toEqual(ros(fresh));
  });

  it("Fantrax's game cells and lock marks are not believed when they cannot be Fantrax's: ESPN's schedule stands, and the plan says so (audit D-10)", () => {
    const date = "2026-10-21";
    const now = new Date("2026-10-21T16:00:00Z"); // 9 AM PT, before the day's first tip-off (4 PM PT)
    const base = planHawksDay({ ruleset, roster: parseRosterInfo(rosterData), sources: { ...src, ruleset }, date, fit, crosswalk, now });
    expect(base.fantraxProblems).toBeUndefined();
    // Every game cell blank on a read of the planned day while ESPN has games: the cells are not believed.
    const blank = parseRosterInfo(rosterData);
    for (const p of blank.players) p.opponent = "";
    const noCells = planHawksDay({ ruleset, roster: blank, sources: { ...src, ruleset }, date, fit, crosswalk, now });
    expect(noCells.fantraxProblems).toEqual([expect.stringMatching(/^Fantrax showed no game for any of the \d+ Hawks whose teams play today/)]);
    expect(noCells.players.map((p) => [p.name, p.expected])).toEqual(base.players.map((p) => [p.name, p.expected]));
    expect(noCells.text).toMatch(/FANTRAX READ: Fantrax showed no game/);
    // One blank cell is a postponed game (BUG-212), not a changed page: believed.
    const one = parseRosterInfo(rosterData);
    one.players.find((p) => p.name === "Kyle Kuzma")!.opponent = "";
    expect(planHawksDay({ ruleset, roster: one, sources: { ...src, ruleset }, date, fit, crosswalk, now }).fantraxProblems).toBeUndefined();
    // The header lost its Opponent column: ESPN's schedule, whatever the cells.
    const gone = structuredClone(rosterData);
    gone.tables[0].header.cells = gone.tables[0].header.cells.filter((c: { key?: string }) => c.key !== "opponent");
    const noColumn = planHawksDay({ ruleset, roster: parseRosterInfo(gone), sources: { ...src, ruleset }, date, fit, crosswalk, now });
    expect(noColumn.fantraxProblems).toEqual([expect.stringMatching(/no Opponent column/)]);
    expect(noColumn.players.map((p) => p.expected)).toEqual(base.players.map((p) => p.expected));
    // Every row without the swap control at 9 AM PT: not locks. Each player locks at his tip-off, so the plan still moves.
    const locked = parseRosterInfo(rosterData);
    for (const p of locked.players) p.locked = true;
    const early = planHawksDay({ ruleset, roster: locked, sources: { ...src, ruleset }, date, fit, crosswalk, now });
    expect(early.fantraxProblems).toEqual([expect.stringMatching(/^Fantrax showed 13 of 13 Hawks rows locked at 9:00 AM PT, before the day's first tip-off at 4:00 PM PT/)]);
    expect(early.players.every((p) => !p.locked)).toBe(true);
    expect(early.plan.moves).toEqual(base.plan.moves);
    // The lineup row says so, and the save does not believe the marks either (audit BUG-038).
    expect(early.lockMarksIgnored).toBe(true);
    expect(base.lockMarksIgnored).toBeUndefined();
    // After the first tip-off a locked row may be a lock: believed (the schedule's lock and Fantrax's both count).
    const late = planHawksDay({ ruleset, roster: locked, sources: { ...src, ruleset }, date, fit, crosswalk, now: new Date("2026-10-21T23:30:00Z") });
    expect(late.fantraxProblems).toBeUndefined();
    expect(late.players.every((p) => p.locked)).toBe(true);
    expect(late.plan.moves).toEqual([]);
  });

  it("Fantrax's displayed period is compared with the planned day and kept on the plan, refusing nothing (audit H-01)", () => {
    const roster = parseRosterInfo(rosterData);
    const day = planHawksDay({ ruleset, roster, sources: { ...src, ruleset }, date: "2026-10-21", now: new Date("2026-10-21T16:00:00Z") });
    // Kyle's capture of period 2 (Oct 21): stamps of Oct 20 00:00 and Oct 21 00:00 Eastern.
    expect(day.periodCheck).toEqual({ planned: "2026-10-21", startAt: "2026-10-20T04:00:00.000Z", endAt: "2026-10-21T04:00:00.000Z", startDay: "2026-10-20", endDay: "2026-10-21", periodDay: "2026-10-21", contains: true });
    expect(hawksPlanSnapshot(day).periodCheck).toEqual(day.periodCheck);
    // A late manual run planning tomorrow from today's period: on record as outside, and still planned.
    const tomorrow = planHawksDay({ ruleset, roster, sources: { ...src, ruleset }, date: "2026-10-22", now: new Date("2026-10-22T06:00:00Z") });
    expect(tomorrow.periodCheck).toMatchObject({ planned: "2026-10-22", contains: false });
    expect(tomorrow.players.length).toBe(day.players.length);
    expect(fantraxPeriodCheck({}, "2026-10-21")).toBeUndefined();
    // The other direction (audit Dec 27 2026, BUG-057): a plan for today while Fantrax already shows tomorrow's period.
    const oct21 = { periodStartMs: Date.parse("2026-10-20T04:00:00Z"), periodEndMs: Date.parse("2026-10-21T04:00:00Z") };
    expect(fantraxPeriodCheck(oct21, "2026-10-20")).toMatchObject({ periodDay: "2026-10-21", contains: false });
    expect(fantraxPeriodCheck(oct21, "2026-10-21")?.contains).toBe(true);
    expect(fantraxPeriodCheck(oct21, "2026-10-22")?.contains).toBe(false);
    // Across the Nov 1 daylight-saving change: the period for Nov 2 reads Nov 1 00:00 EDT to Nov 2 00:00 EST.
    const nov2 = { periodStartMs: Date.parse("2026-11-01T04:00:00Z"), periodEndMs: Date.parse("2026-11-02T05:00:00Z") };
    expect(fantraxPeriodCheck(nov2, "2026-11-02")).toMatchObject({ periodDay: "2026-11-02", contains: true });
    expect(fantraxPeriodCheck(nov2, "2026-11-01")?.contains).toBe(false);
  });

  it("a player no ESPN name matches is said once by name and the alias file (audit D-02)", () => {
    const roster = parseRosterInfo(rosterData);
    const day = planHawksDay({ ruleset, roster, sources: { ...src, ruleset }, date: "2026-10-21", fit, now: new Date("2026-10-21T16:00:00Z") });
    // Narcisse Ngoy is in the G-League unit (left out); a main-roster namesake-less player is the case: rename one.
    const renamed = parseRosterInfo(rosterData);
    const kuzma = renamed.players.find((p) => p.name === "Kyle Kuzma")!;
    kuzma.name = "Kyle Kuzma Jr.";
    const unmatched = planHawksDay({ ruleset, roster: renamed, sources: { ...src, ruleset }, date: "2026-10-21", fit, now: new Date("2026-10-21T16:00:00Z") });
    const p = unmatched.players.find((x) => x.id === kuzma.scorerId)!;
    expect(p.expected).toBe(0);
    expect(p.note).toMatch(/^no ESPN match \(none\): no data, valued 0; MIL plays today/);
    const notices = unmatchedNotices(renamed, unmatched.unmatched);
    const k = notices.find((n) => n.name === "Kyle Kuzma Jr.")!;
    expect(k).toMatchObject({ team: "MIL", dedupeOn: "Kyle Kuzma Jr. (MIL) matches no ESPN player" });
    expect(k.message.startsWith(k.dedupeOn)).toBe(true);
    expect(k.body).toMatch(/leagues\/hawks\/name-aliases\.json/);
    // The G-League unit and players Fantrax shows on no NBA team are never pushed.
    expect(notices.some((n) => n.name === "Narcisse Ngoy" || n.name === "Cole Anthony")).toBe(false);
    expect(unmatchedNotices(roster, day.unmatched).every((n) => roster.players.find((x) => x.name === n.name)!.status !== "minors")).toBe(true);
  });

  it("values another team exactly as the plan values the Hawks (the trade grader's two sides agree)", () => {
    const roster = parseRosterInfo(rosterData);
    const day = planHawksDay({ ruleset, roster, sources: { ...src, ruleset }, date: "2026-10-21", fit, crosswalk });
    const theirs = hawksTeamValues({ roster, sources: { ...src, ruleset }, fit, date: "2026-10-21", crosswalk });
    expect(theirs.ros).toEqual(day.ros);
    expect(theirs).toMatchObject({ teamId: "ey8ec4urmo1jpsti", teamName: "Atlanta Hawks", model: day.model });
    expect(theirs.players.filter((p) => p.status === "minors").length).toBe(roster.players.filter((p) => p.status === "minors").length);
    expect(theirs.unmatched.sort()).toEqual(day.unmatched.sort());
    expect(day.teams).toHaveLength(30);
  });

  it("carries dynasty values for every roster player (the G-League unit too), the same for a trade partner", () => {
    const roster = parseRosterInfo(rosterData);
    const dynastyFit = JSON.parse(fx("fixtures/models/nba-dynasty-v1.json")) as DynastyFit;
    const base = planHawksDay({ ruleset, roster, sources: { ...src, ruleset }, date: "2026-10-21", fit, crosswalk });
    const [a, b] = base.players.filter((p) => p.athleteId).map((p) => p.athleteId!);
    const line = (id: string, scaled: number) => [id, { athleteId: id, name: id, games: 70, points: (scaled * 70) / 82, scaled }] as const;
    const season = (s: number, lines: ReturnType<typeof line>[]) => [s, { season: s, length: 82, lines: new Map(lines) }] as const;
    const withDynasty: HawksSources = { ...src, ruleset, dynasty: { currentSeason: 2027, seasons: new Map([season(2024, [line(a!, 2000)]), season(2025, [line(a!, 2100), line(b!, 900)]), season(2026, [line(a!, 2200), line(b!, 1200)])]), draft: [], birthDates: new Map() } };
    const day = planHawksDay({ ruleset, roster, sources: withDynasty, date: "2026-10-21", fit, crosswalk, dynastyFit });
    expect(day.dynasty).toMatchObject({ model: "nba-dynasty-v1.6", currentSeason: 2027 });
    expect(day.dynasty!.values).toHaveLength(roster.players.length);
    const valued = day.dynasty!.values.find((v) => v.id === base.players.find((p) => p.athleteId === a)!.id)!;
    expect(valued.basis).toBe("curve");
    expect(valued.later).toHaveLength(4);
    expect(valued.later.every((x) => x > 0)).toBe(true);
    expect(day.dynasty!.picks.find((p) => p.year === 2027 && p.round === 1)!.values[0]).toBe(0);
    expect(hawksPlanSnapshot(day).dynasty).toEqual(day.dynasty);
    const theirs = hawksTeamValues({ roster, sources: withDynasty, fit, date: "2026-10-21", crosswalk, dynastyFit });
    expect(theirs.dynasty).toEqual(day.dynasty);
    // Inputs that failed to load: a note, the plan still goes out.
    const failed = planHawksDay({ ruleset, roster, sources: { ...src, ruleset, dynastyError: "dynasty inputs not loaded: 404" }, date: "2026-10-21", fit, crosswalk, dynastyFit });
    expect(failed.dynasty).toMatchObject({ values: [], note: "dynasty inputs not loaded: 404" });
    expect(failed.plan.starters.length).toBe(base.plan.starters.length);
    // The season is still the one the sources were loaded for, not 0 (audit BUG-020); 0 only when nothing says it.
    expect(failed.dynasty!.currentSeason).toBe(0);
    const failedWithSeason = planHawksDay({ ruleset, roster, sources: { ...src, ruleset, season: 2027, dynastyError: "dynasty inputs not loaded: 404" }, date: "2026-10-21", fit, crosswalk, dynastyFit });
    expect(failedWithSeason.dynasty).toMatchObject({ currentSeason: 2027, values: [] });
    // No fit: no dynasty block at all.
    expect(planHawksDay({ ruleset, roster, sources: withDynasty, date: "2026-10-21", fit, crosswalk }).dynasty).toBeUndefined();
  });

  it("plans with the fitted projection: the text names the model, tagged players keep the injury factor, the slots hold", () => {
    const roster = parseRosterInfo(rosterData);
    const day = planHawksDay({ ruleset, roster, sources: src, date: "2026-10-21", fit, crosswalk });
    expect(day.model).toMatch(/^projection nba-daily-v1/);
    // The crosswalk resolves every main-roster Hawk the rosters sample lacks by name except the two not in ESPN's file.
    expect(day.unmatched.sort()).toEqual(["Cameron Thomas", "Cole Anthony"]);
    const snap = hawksPlanSnapshot(day);
    expect(snap).toMatchObject({ date: "2026-10-21", model: day.model, games: 11 });
    expect((snap.starters as unknown[]).length).toBe(6);
    expect((snap.bench as unknown[]).length).toBe(7);
    // Each player's parts are stored, not only his note (audit BUG-158): P(plays), per game, minutes, tip-off.
    const rows = [...(snap.starters as Array<Record<string, unknown>>), ...(snap.bench as Array<Record<string, unknown>>)];
    for (const r of rows) expect(r).toMatchObject({ pPlay: expect.any(Number), perGame: expect.any(Number) });
    const playing = rows.filter((r) => r.tipoff);
    expect(playing.length).toBeGreaterThan(0);
    for (const r of playing) expect(r.tipoff).toBe(day.players.find((p) => p.id === r.id)!.tipoff!.toISOString());
    // Minutes ride along whenever the projection has them (the minutes × rate form), as the player row carries them.
    for (const r of rows) expect(r.minutes).toBe(day.players.find((p) => p.id === r.id)!.minutes);
    // The fixed "(GTD at half)" is gone (audit B-02): each tagged player's line says the P(plays) the plan used.
    expect(day.text).toMatch(/projection nba-daily-v1[.\d]*\.$/m);
    expect(day.text).not.toMatch(/GTD at half/);
    expect(day.plan.violations.filter((v) => v.severity === "error")).toEqual([]);
    expect(day.plan.starters.map((s) => s.slot).sort()).toEqual(["C", "F", "F", "FLX", "G", "G"]);
    const topic = day.players.find((p) => p.name === "Nikola Topic")!;
    expect(topic.expected).toBe(0);
    const withGame = day.players.filter((p) => p.tipoff && p.expected > 0);
    expect(withGame.length).toBeGreaterThan(0);
    for (const p of withGame) expect(p.note).toMatch(/proj \(/);
  });

  it("a box file lagging the schedule changes no one's P(plays) (audit BUG-025)", () => {
    const roster = parseRosterInfo(rosterData);
    const first = planHawksDay({ ruleset, roster, sources: { ...src, ruleset }, date: "2026-10-21", fit, crosswalk });
    // A Hawk whose NBA team plays twice after Oct 20: give him a box row (played) at its first game, d1; the box file
    // then reaches d1. Its next game, d2, is "completed" on the schedule before the box file has it.
    const teamOf = (athleteId: string) => src.espnRosters.find((r) => r.athleteId === athleteId)?.team;
    const gamesOf = (team: string) => [...new Set(src.schedule.filter((g) => g.seasonType === 2 && g.gameDate > "2026-10-20" && (g.home === team || g.away === team)).map((g) => g.gameDate))].sort();
    const hawk = first.players.find((p) => p.athleteId && teamOf(p.athleteId) && gamesOf(teamOf(p.athleteId)!).length >= 3)!;
    expect(hawk).toBeDefined();
    const team = teamOf(hawk.athleteId!)!;
    const [d1, d2, d3] = gamesOf(team) as [string, string, string];
    const template = [...src.history.values()].flat().find((g) => !g.dnp && (g.stats.min ?? 0) > 20)!;
    const history = new Map(src.history);
    history.set(hawk.athleteId!, [...(history.get(hawk.athleteId!) ?? []), { ...template, gameId: `${d1}-${team}`, gameDate: d1, athleteId: hawk.athleteId!, name: hawk.name, team: team as NbaPlayerGame["team"] }]);
    const lagging = { ...src, ruleset, history, schedule: src.schedule.map((g) => (g.gameDate < d3 ? { ...g, completed: true } : g)) };
    const caughtUp = { ...src, ruleset, history, schedule: src.schedule.map((g) => (g.gameDate < d3 ? { ...g, completed: g.gameDate <= d1 } : g)) };
    const a = planHawksDay({ ruleset, roster, sources: lagging, date: d3, fit, crosswalk });
    const b = planHawksDay({ ruleset, roster, sources: caughtUp, date: d3, fit, crosswalk });
    expect(a.sourcesAsOf.boxThrough).toBe(d1);
    expect(a.sourcesAsOf.staleGameDays).toContain(d2);
    // A schedule file as stale as the box scores (d2 not marked completed) still lists the day: by the calendar it has
    // been played (audit BUG-157).
    expect(b.sourcesAsOf.staleGameDays).toContain(d2);
    // d2 is not a miss: every expectation, rest-of-season P(plays) and matchup P(plays) is what it is once d2 is unknown.
    expect(a.players.map((p) => [p.name, p.expected])).toEqual(b.players.map((p) => [p.name, p.expected]));
    expect(a.ros.map((r) => [r.name, r.pPlay])).toEqual(b.ros.map((r) => [r.name, r.pPlay]));
    expect(matchupPlayers(roster, lagging, fit, d3, { crosswalk }).map((p) => p.pPlay)).toEqual(matchupPlayers(roster, caughtUp, fit, d3, { crosswalk }).map((p) => p.pPlay));
    // `pnpm hawks:today` builds its appearances with the same `boxThroughFor` (audit BUG-127: it passed none, so its dry
    // run read d2 as a miss): with it the lagging file gives the flags of the caught-up one, without it one more miss.
    const hist = history.get(hawk.athleteId!)!;
    expect(boxThroughFor(lagging, d3)).toBe(d1);
    const withBox = nbaAppearances(hist, team as NbaPlayerGame["team"], lagging.schedule, d3, boxThroughFor(lagging, d3));
    expect(withBox).toEqual(nbaAppearances(hist, team as NbaPlayerGame["team"], caughtUp.schedule, d3, boxThroughFor(caughtUp, d3)));
    expect(nbaAppearances(hist, team as NbaPlayerGame["team"], lagging.schedule, d3)).toEqual([...withBox, false]);
  });

  it("the matchup odds read each player's P(plays) and projection as the lineup does: the return rule and the day's context (audit BUG-129)", () => {
    const roster = parseRosterInfo(rosterData);
    const date = "2026-10-21";
    const first = planHawksDay({ ruleset, roster, sources: { ...src, ruleset }, date, fit, crosswalk });
    // An untagged Hawk with a game on Oct 21 whose team did not play on Oct 20: his team's only games before are the
    // seven added here. He played the first, missed five (an absence) and played the last: one game back.
    const teamOf = (athleteId: string) => src.espnRosters.find((r) => r.athleteId === athleteId)?.team;
    const playedBefore = new Set(src.schedule.filter((g) => g.gameDate < date).flatMap((g) => [g.home, g.away]));
    const hawk = first.players.find((p) => p.athleteId && p.tipoff && p.pPlay === 1 && teamOf(p.athleteId) && !playedBefore.has(teamOf(p.athleteId)!) && roster.players.find((r) => r.scorerId === p.id)!.status !== "ir")!;
    expect(hawk).toBeDefined();
    const team = teamOf(hawk.athleteId!)!;
    const other = src.schedule.find((g) => g.home !== team && g.away !== team)!.home;
    const days = ["2026-10-05", "2026-10-07", "2026-10-09", "2026-10-11", "2026-10-13", "2026-10-15", "2026-10-17"];
    const template = src.schedule.find((g) => g.seasonType === 2)!;
    const schedule = [...days.map((d, i) => ({ ...template, id: `early-${i}`, gameDate: d, tipoff: new Date(`${d}T23:00:00Z`), home: team, away: other, completed: true })), ...src.schedule];
    const line = [...src.history.values()].flat().find((g) => !g.dnp && (g.stats.min ?? 0) > 20)!;
    const row = (d: string): NbaPlayerGame => ({ ...line, gameId: `${d}-${team}`, gameDate: d, athleteId: hawk.athleteId!, name: hawk.name, team: team as NbaPlayerGame["team"], seasonType: 2 });
    const history = new Map(src.history);
    history.set(hawk.athleteId!, [row(days[0]!), row(days[6]!)]);
    const back = { ...src, ruleset, schedule, history };
    const flags = nbaAppearances(history.get(hawk.athleteId!)!, team as NbaPlayerGame["team"], schedule, date, boxThroughFor(back, date));
    expect(flags).toEqual([true, false, false, false, false, false, true]);
    const day = planHawksDay({ ruleset, roster, sources: back, date, fit, crosswalk });
    const inLineup = day.players.find((p) => p.id === hawk.id)!;
    const inOdds = matchupPlayers(roster, back, fit, date, { crosswalk }).find((p) => p.id === hawk.id)!;
    // The lineup lifts him to the returned rate (0.55 one game back); the odds used the plain appearance rate (about 0.41).
    expect(inLineup.pPlay).toBe(fit.params.returnedPlay!.rates[1]);
    expect(appearanceRate(flags, fit.params)).toBeLessThan(inLineup.pPlay!);
    expect(inOdds.pPlay).toBe(inLineup.pPlay);
    expect(inOdds.perGame).toBe(inLineup.perGame);
    // And every untagged player with a game today reads the same in both.
    const odds = new Map(matchupPlayers(roster, back, fit, date, { crosswalk }).map((p) => [p.id, p]));
    for (const p of day.players.filter((x) => x.tipoff && roster.players.find((r) => r.scorerId === x.id)!.status !== "ir")) {
      expect([p.name, odds.get(p.id)!.pPlay]).toEqual([p.name, p.pPlay]);
      expect([p.name, odds.get(p.id)!.perGame]).toEqual([p.name, p.perGame]);
    }
  });

  it("the matchup odds take the lineup's inputs: a fresh Fantrax OUT over an older ESPN GTD, and Fantrax's empty game cell (audit BUG-007)", () => {
    const date = "2026-10-21";
    const now = new Date("2026-10-21T16:00:00Z"); // 9 AM PT, the roster read now
    const s = { ...src, ruleset };
    const base = planHawksDay({ ruleset, roster: parseRosterInfo(rosterData), sources: s, date, fit, crosswalk, now });
    const [star, postponed] = base.plan.starters.map((x) => x.player).filter((p) => p.expected > 0 && p.athleteId && p.tipoff) as [DailyPlayer, DailyPlayer];
    expect(postponed).toBeDefined();
    // ESPN's live list has the star GTD since 3 AM PT; Fantrax has shown him OUT since 8 AM PT: Fantrax's is newer.
    const roster = parseRosterInfo(rosterData);
    roster.players.find((p) => p.scorerId === star.id)!.tag = { status: "OUT", label: "Knee - Out" };
    roster.players.find((p) => p.scorerId === postponed.id)!.opponent = "";
    const gtd = { asOf: date, athleteId: star.athleteId!, name: star.name, position: "", status: "Day-To-Day", fantasyStatus: "GTD" as const, updatedAt: new Date("2026-10-21T10:00:00Z") };
    const sources = { ...s, liveInjuries: { fetchedAt: now, byAthlete: new Map([...src.injuries.byAthlete, [star.athleteId!, gtd]]) } };
    const tagSince = new Map([[star.id, new Date("2026-10-21T15:00:00Z")]]);
    const day = planHawksDay({ ruleset, roster, sources, date, fit, crosswalk, now, fantraxTagSince: tagSince });
    expect(day.players.find((p) => p.id === star.id)!.expected).toBe(0);
    expect(day.players.find((p) => p.id === postponed.id)!.expected).toBe(0);
    const odds = new Map(matchupPlayers(roster, sources, fit, date, { crosswalk, now, tagSince }).map((p) => [p.id, p]));
    // The odds used to give him ESPN's GTD rate (no tag history: ESPN's timed entry won) and count the postponed game.
    expect(odds.get(star.id)!.pPlay).toBe(0);
    expect(odds.get(postponed.id)!.noGameOn).toEqual([date]);
    const me = matchupOdds({ ruleset, schedule: sources.schedule, dates: [date], me: [...odds.values()], them: [], draws: 100, seed: 1 }).me;
    expect(me.days[0]!.starters.map((x) => x.id)).not.toContain(postponed.id);
    expect(me.days[0]!.starters.map((x) => x.id)).not.toContain(star.id);
    // Everyone with a game in the lineup reads the same P(plays) in the odds.
    for (const p of day.players.filter((x) => x.tipoff && roster.players.find((r) => r.scorerId === x.id)!.status !== "ir")) expect([p.name, odds.get(p.id)!.pPlay]).toEqual([p.name, p.pPlay]);
    // An archived read (another run's) or another day's plan: Fantrax's cell is not that day's, so ESPN's schedule stands.
    expect(matchupPlayers(roster, sources, fit, date, { crosswalk, now, archived: true }).find((p) => p.id === postponed.id)!.noGameOn).toBeUndefined();
    expect(matchupPlayers(roster, sources, fit, date, { crosswalk, now: new Date("2026-10-20T16:00:00Z") }).find((p) => p.id === postponed.id)!.noGameOn).toBeUndefined();
    // hawksMatchup passes the run's inputs for Kyle's side.
    const theirsData = JSON.parse(JSON.stringify(rosterData));
    theirsData.displayedSelections.displayedFantasyTeamId = "opp-team";
    const withInputs = hawksMatchup(roster, parseRosterInfo(theirsData), sources, fit, date, { crosswalk, now, tagSince });
    const without = hawksMatchup(roster, parseRosterInfo(theirsData), sources, fit, date, { crosswalk });
    expect(withInputs.expected).toBeLessThan(without.expected);
  });

  it("a game whose time is not set yet locks nobody and books no tip-off, though he plays today (audit BUG-117)", () => {
    const roster = parseRosterInfo(rosterData);
    const date = "2026-10-21";
    const known = planHawksDay({ ruleset, roster, sources: { ...src, ruleset }, date, fit, crosswalk, now: new Date("2026-10-21T16:00:00Z") });
    const hawk = known.players.find((p) => p.tipoff && p.expected > 0 && !p.locked)!;
    // His team as the plan takes it: Fantrax's (audit D-02), ESPN's roster file only when Fantrax names none.
    const team = normalizeNbaTeam(roster.players.find((r) => r.scorerId === hawk.id)!.nbaTeam) ?? src.espnRosters.find((r) => r.athleteId === hawk.athleteId)!.team!;
    // ESPN has the teams but no time: midnight Eastern as a placeholder, `time_valid` false.
    const tbd = { ...src, ruleset, schedule: src.schedule.map((g) => (g.gameDate === date && (g.home === team || g.away === team) ? { ...g, tipoff: new Date("2026-10-21T04:00:00Z"), timeValid: false } : g)) };
    const noon = planHawksDay({ ruleset, roster, sources: tbd, date, fit, crosswalk, now: new Date("2026-10-21T16:00:00Z") });
    const p = noon.players.find((x) => x.id === hawk.id)!;
    expect(p.expected).toBe(hawk.expected); // he still plays today
    expect(p.locked).toBe(false); // not "started" at noon ET
    expect(p.tipoff).toBeUndefined();
    expect(p.note).toMatch(/tip-off time not set yet/);
    expect(noon.lockCheck!.started.some((s) => s.id === hawk.id)).toBe(false);
    // With the placeholder read as a tip-off (the time flag absent) he would be locked all day.
    const asTip = planHawksDay({ ruleset, roster, sources: { ...tbd, schedule: tbd.schedule.map((g) => ({ ...g, timeValid: undefined })) }, date, fit, crosswalk, now: new Date("2026-10-21T16:00:00Z") });
    expect(asTip.players.find((x) => x.id === hawk.id)!.locked).toBe(true);
  });

  it("locks a player whose game has tipped off by the planning instant, whatever Fantrax's row says", () => {
    const roster = parseRosterInfo(rosterData);
    const early = planHawksDay({ ruleset, roster, sources: src, date: "2026-10-21", fit, crosswalk, now: new Date("2026-10-21T16:00:00Z") });
    const withGame = early.players.filter((p) => p.tipoff);
    expect(withGame.length).toBeGreaterThan(0);
    const latest = withGame.map((p) => p.tipoff!.getTime()).sort((a, b) => b - a)[0]!;
    const late = planHawksDay({ ruleset, roster, sources: src, date: "2026-10-21", fit, crosswalk, now: new Date(latest + 60_000) });
    for (const p of late.players.filter((p) => p.tipoff)) {
      expect(p.locked).toBe(true);
      expect(p.note).toMatch(/game started: locked by the schedule|locked/);
    }
    // Locked players keep their slots: no move may touch them.
    const movedIds = new Set(late.plan.moves.map((m) => m.playerId));
    for (const p of late.players.filter((p) => p.tipoff)) expect(movedIds.has(p.id)).toBe(false);
    // The lock check: before any tip-off nothing is learned; after them, the Oct 21 rows (all with the swap control) disagree with the schedule.
    expect(early.lockCheck.verdict).toBe("no started games");
    expect(early.text).not.toMatch(/Lock check/);
    expect(late.lockCheck.verdict).toBe("rows disagree");
    expect(late.lockCheck.started.length).toBe(withGame.length);
    expect(late.lockCheck.started.every((p) => !p.fantraxLocked)).toBe(true);
    expect(late.text).toMatch(/Lock check: .* still showed the swap control for .*the schedule wins/);
    expect(hawksPlanSnapshot(late).lockCheck).toEqual(late.lockCheck);
  });

  it("the lock check reads Fantrax's rows against the schedule: agree, disagree either way, or nothing to learn", () => {
    const now = new Date("2026-10-21T23:30:00Z");
    const before = new Date("2026-10-22T02:00:00Z");
    const after = new Date("2026-10-21T23:00:00Z");
    const agree = hawksLockCheck([{ id: "a", name: "A", tipoff: after, fantraxLocked: true }, { id: "b", name: "B", tipoff: before, fantraxLocked: false }, { id: "c", name: "C", fantraxLocked: false }], now);
    expect(agree.verdict).toBe("rows agree");
    expect(agree.started.map((p) => p.name)).toEqual(["A"]);
    expect(describeLockCheck(agree)).toMatch(/1 player\(s\) had tipped off by 4:30\sPM PT; Fantrax's rows showed every one of them locked/);
    const early = hawksLockCheck([{ id: "a", name: "A", tipoff: after, fantraxLocked: true }, { id: "b", name: "B", tipoff: before, fantraxLocked: true }], now);
    expect(early.verdict).toBe("rows disagree");
    expect(early.lockedBeforeTipoff.map((p) => p.name)).toEqual(["B"]);
    expect(describeLockCheck(early)).toMatch(/rows without it before tip-off: B/);
    const nothing = hawksLockCheck([{ id: "b", name: "B", tipoff: before, fantraxLocked: false }], now);
    expect(nothing.verdict).toBe("no started games");
    expect(describeLockCheck(nothing)).toBeUndefined();
  });

  it("archives a trimmed Fantrax roster response per read, keyed by the day", async () => {
    const handle = await openMemoryDb();
    const db = handle.db;
    try {
      await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: {} });
      await archiveFantraxRoster(db, { data: rosterData, date: "2026-10-21", now: new Date("2026-10-21T16:00:00Z"), teamId: "ey8ec4urmo1jpsti", read: "plan" });
      await archiveFantraxRoster(db, { data: rosterData, date: "2026-10-21", now: new Date("2026-10-21T20:00:00Z"), teamId: "ey8ec4urmo1jpsti", read: "execute-before", actionId: "act-1" });
      const rows = await db.select().from(snapshots).where(eq(snapshots.kind, "fantrax-roster"));
      expect(rows.map((r) => r.periodKey)).toEqual(["2026-10-21", "2026-10-21"]);
      const payloads = rows.map((r) => r.payload as { read: string; teamId: string; actionId?: string; response: Record<string, unknown> }).sort((a, b) => a.read.localeCompare(b.read));
      expect(payloads.map((p) => p.read)).toEqual(["execute-before", "plan"]);
      expect(payloads[0]!.actionId).toBe("act-1");
      expect(payloads[1]!.response.tables).toBeDefined();
      expect(payloads[1]!.response.fantasyTeams).toBeUndefined();
    } finally {
      await handle.close();
    }
  });

  it("matchup odds from two rosters: a coin flip against a copy of itself, with both days' starters listed", () => {
    const mine = parseRosterInfo(rosterData);
    const theirsData = JSON.parse(JSON.stringify(rosterData));
    theirsData.displayedSelections.displayedFantasyTeamId = "opp-team";
    const theirs = parseRosterInfo(theirsData);
    const m = hawksMatchup(mine, theirs, { ...src, ruleset }, fit, "2026-10-21", { crosswalk });
    expect(m.opponentTeamId).toBe("opp-team");
    expect(m.opponentName).toBe("opp-team"); // not in the league's team list
    expect(mine.teams).toHaveLength(30);
    expect(mine.teams.find((t) => t.id === mine.opponentTeamIds[0])?.name).toBeTruthy();
    expect(mine.record).toBe("0-0-0");
    expect(mine.rank).toBe("24th");
    expect(m.dates).toEqual(["2026-10-21", "2026-10-22"]);
    expect(m.window).toBe("assumed");
    expect(m.period).toBeUndefined();
    expect(m.pWin).toBeGreaterThan(0.4);
    expect(m.pWin).toBeLessThan(0.6);
    expect(m.expected).toBeCloseTo(m.theirExpected, 6);
    expect(m.theirStarters[0]!.names.length).toBeGreaterThan(0);
  });

  it("matchup odds follow Fantrax's own period: both days on day 1, the rest on day 2, one day on a one-day period", () => {
    const mine = parseRosterInfo(rosterData);
    const theirsData = JSON.parse(JSON.stringify(rosterData));
    theirsData.displayedSelections.displayedFantasyTeamId = "opp-team";
    const theirs = parseRosterInfo(theirsData);
    const periods = parseMatchupPeriods(standingsData, 2026);
    // Period 1 (Oct 20 - Oct 21): on Oct 21 only the second day is left.
    const day2 = hawksMatchup(mine, theirs, { ...src, ruleset }, fit, "2026-10-21", { crosswalk, period: matchupPeriodFor(periods, "2026-10-21") });
    expect(day2).toMatchObject({ window: "fantrax", period: 1, periodLabel: "1 (Oct 20 - Oct 21)", dates: ["2026-10-21"], daysPlayed: 1 });
    expect(day2.theirStarters.map((d) => d.date)).toEqual(["2026-10-21"]);
    // Period 2 (Oct 22 - Oct 23): on its first day both days count.
    const day1 = hawksMatchup(mine, theirs, { ...src, ruleset }, fit, "2026-10-22", { crosswalk, period: matchupPeriodFor(periods, "2026-10-22") });
    expect(day1).toMatchObject({ window: "fantrax", period: 2, dates: ["2026-10-22", "2026-10-23"], daysPlayed: 0 });
    // Period 5 is the one-day Wednesday Oct 28.
    const one = hawksMatchup(mine, theirs, { ...src, ruleset }, fit, "2026-10-28", { crosswalk, period: matchupPeriodFor(periods, "2026-10-28") });
    expect(one).toMatchObject({ window: "fantrax", period: 5, dates: ["2026-10-28"], daysPlayed: 0 });
    // A period that does not cover the day is ignored, never silently used.
    const wrong = hawksMatchup(mine, theirs, { ...src, ruleset }, fit, "2026-10-28", { crosswalk, period: matchupPeriodFor(periods, "2026-10-22") });
    expect(wrong).toMatchObject({ window: "assumed", dates: ["2026-10-28", "2026-10-29"] });
    const text = describeHawksPlan({ ...planHawksDay({ ruleset, roster: mine, sources: src, date: "2026-10-21" }), matchup: day2 });
    expect(text).toContain("period 1 2026-10-21 (1 day already played, not counted)");
    // The period's second opponent is said too (audit BUG-154).
    const second = { ...day2, opponentTeamId: "other", opponentName: "Second Opponent" };
    const both = describeHawksPlan({ ...planHawksDay({ ruleset, roster: mine, sources: src, date: "2026-10-21" }), matchup: day2, moreMatchups: [second] });
    expect(both.match(/^Matchup vs /gm)).toHaveLength(2);
    expect(both).toContain("Matchup vs Second Opponent");
    // A matchup computed from a fallback roster says where it came from, with the odds.
    const fallback = hawksMatchup(mine, theirs, { ...src, ruleset }, fit, "2026-10-21", { crosswalk, rosterNote: "their roster from the Fantrax read of Sat, Dec 5, 9:00 AM PST (x)" });
    expect(fallback.rosterNote).toContain("Fantrax read of");
    expect(describeHawksPlan({ ...planHawksDay({ ruleset, roster: mine, sources: src, date: "2026-10-21" }), matchup: fallback })).toMatch(/p10-p90 \d+-\d+\); their roster from the Fantrax read of Sat, Dec 5, 9:00 AM PST \(x\)\./);
  });

  it("records the intent, takes the Approve, and the executor confirms it from Fantrax's re-read", async () => {
    const roster = parseRosterInfo(rosterData);
    const day = planHawksDay({ ruleset, roster, sources: src, date: "2026-10-21" });
    expect(day.plan.moves.length).toBeGreaterThan(0);
    const handle = await openMemoryDb();
    const db = handle.db;
    try {
      await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: { automation: { set_lineup: "recommend" } } });
      const recorded = await recordIntent(db, {
        leagueId: "hawks",
        period: { season: 2027, date: "2026-10-21" },
        type: "set_lineup",
        payload: { lineup: day.plan.lineup, fantraxPeriod: day.fantraxPeriod, teamId: day.teamId },
        actor: "planner:hawks",
        explanation: { moves: day.plan.moves },
        approvalExpiresAt: new Date("2026-10-21T23:00:00Z"),
      });
      expect(recorded.created).toBe(true);
      expect(recorded.action.periodKey).toBe("2027-2026-10-21");
      // The same lineup again on the same day is the same row (the 3 PM run after the 9 AM one).
      const again = await recordIntent(db, { leagueId: "hawks", period: { season: 2027, date: "2026-10-21" }, type: "set_lineup", payload: { lineup: day.plan.lineup, fantraxPeriod: day.fantraxPeriod, teamId: day.teamId }, actor: "planner:hawks" });
      expect(again.created).toBe(false);
      expect(again.action.id).toBe(recorded.action.id);

      await transition(db, { actionId: recorded.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
      const decided = await applyDecision(db, { actionIds: [recorded.action.id], decision: "approve", actor: "kyle" });
      expect(decided.applied).toBe(1);

      // Fantrax, recorded: the preview lists exactly the planned moves; the execute applies the fieldMap.
      let current = JSON.parse(JSON.stringify(rosterData));
      const wantedIds = new Set(day.plan.moves.map((m) => m.playerId));
      const transport = new RecordedTransport({
        getTeamRosterInfo: () => current,
        confirmOrExecuteTeamRosterChanges: (data: Record<string, unknown>) => {
          if (data.confirm === true) return { fantasyResponse: { msgType: "CONFIRM", lineupChanges: [...wantedIds].map((scorerId) => ({ scorerId, text: "moved" })) } };
          const fm = data.fieldMap as Record<string, { posId: string; stId: string }>;
          current = JSON.parse(JSON.stringify(rosterData));
          for (const row of current.tables[0].rows) {
            const f = row.scorer && fm[row.scorer.scorerId];
            if (f) Object.assign(row, { posId: f.posId, statusId: f.stId });
          }
          return { fantasyResponse: { msgType: "CONFIRM", lineupChanges: [] } };
        },
      });
      const client = new FantraxClient(transport, "42tulb4qmo1jpsta", { allowWrites: true });
      const report = await executeHawksSubmitted(db, { client: () => client, now: new Date("2026-10-21T18:00:00Z") });
      expect(report.considered).toBe(1);
      expect(report.results[0]).toMatchObject({ actionId: recorded.action.id, outcome: "confirmed" });
      const [row] = await db.select().from(actions).where(eq(actions.id, recorded.action.id));
      expect(row!.status).toBe("confirmed");
      expect(row!.platformRef).toMatch(/fantrax period 2/);
      expect(client.calls.filter((c) => c.write)).toHaveLength(2);
      // Both roster reads of the execution are on record, tied to the row.
      const archived = (await db.select().from(snapshots).where(eq(snapshots.kind, "fantrax-roster"))).map((r) => r.payload as { read: string; actionId?: string });
      expect(archived.map((a) => a.read).sort()).toEqual(["execute-after", "execute-before"]);
      expect(archived.every((a) => a.actionId === recorded.action.id)).toBe(true);

      // Nothing left to run; a second pass is a no-op.
      const again2 = await executeHawksSubmitted(db, { client: () => client, now: new Date("2026-10-21T18:10:00Z") });
      expect(again2.considered).toBe(0);
    } finally {
      await handle.close();
    }
  });

  it("at level auto the run submits the lineup itself, and the executor's push lists the changes with the gain and the plan", async () => {
    const roster = parseRosterInfo(rosterData);
    const day = planHawksDay({ ruleset, roster, sources: src, date: "2026-10-21" });
    expect(day.plan.moves.length).toBeGreaterThan(0);
    const handle = await openMemoryDb();
    const db = handle.db;
    try {
      await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: { automation: { set_lineup: "auto" } } });
      const recorded = await recordIntent(db, {
        leagueId: "hawks",
        period: { season: 2027, date: "2026-10-21" },
        type: "set_lineup",
        payload: { lineup: day.plan.lineup, fantraxPeriod: day.fantraxPeriod, teamId: day.teamId },
        actor: "planner:hawks",
        explanation: { moves: day.plan.moves, expected: 90.4, currentExpected: 84.2, text: "Hawks 2026-10-21: the plan's own text" },
        approvalExpiresAt: new Date("2026-10-21T23:00:00Z"),
      });
      const started: string[] = [];
      expect(await autoSubmit(db, recorded.action.id, { start: async (id) => void started.push(id), reason: "09:00 plan" })).toEqual({ submitted: true, started: true });
      expect(started).toEqual([recorded.action.id]);
      // A second submit of the same row does nothing (it is no longer proposed); a start that fails still leaves it submitted.
      expect(await autoSubmit(db, recorded.action.id, { start: async () => undefined })).toEqual({ submitted: false, started: false });
      const other = await recordIntent(db, { leagueId: "hawks", period: { season: 2027, date: "2026-10-22" }, type: "set_lineup", payload: { n: 2 }, actor: "planner:hawks" });
      expect(await autoSubmit(db, other.action.id, { start: async () => { throw new Error("trigger down"); } })).toEqual({ submitted: true, started: false });

      let current = JSON.parse(JSON.stringify(rosterData));
      const wantedIds = new Set(day.plan.moves.map((m) => m.playerId));
      const transport = new RecordedTransport({
        getTeamRosterInfo: () => current,
        confirmOrExecuteTeamRosterChanges: (data: Record<string, unknown>) => {
          if (data.confirm === true) return { fantasyResponse: { msgType: "CONFIRM", lineupChanges: [...wantedIds].map((scorerId) => ({ scorerId, text: "moved" })) } };
          const fm = data.fieldMap as Record<string, { posId: string; stId: string }>;
          current = JSON.parse(JSON.stringify(rosterData));
          for (const row of current.tables[0].rows) {
            const f = row.scorer && fm[row.scorer.scorerId];
            if (f) Object.assign(row, { posId: f.posId, statusId: f.stId });
          }
          return { fantasyResponse: { msgType: "CONFIRM", lineupChanges: [] } };
        },
      });
      const client = new FantraxClient(transport, "42tulb4qmo1jpsta", { allowWrites: true });
      const report = await executeHawksSubmitted(db, { client: () => client, now: new Date("2026-10-21T18:00:00Z") });
      const mine = report.results.find((r) => r.actionId === recorded.action.id);
      expect(mine).toMatchObject({ outcome: "confirmed", auto: true, date: "2026-10-21", planText: "Hawks 2026-10-21: the plan's own text" });
      expect(mine!.gain).toBeCloseTo(6.2, 5);
      const [push] = outcomePushes({ considered: 1, results: [mine!] });
      expect(push!.title).toBe("Hawks 2026-10-21: lineup changed (+6.2)");
      expect(push!.body).toMatch(/^Fantrax confirmed it on a re-read: .+→.+\.\n\nHawks 2026-10-21: the plan's own text$/s);
    } finally {
      await handle.close();
    }
  });

  it("a save Fantrax refuses, its roster unchanged on the re-read, fails without holding the Hawks (audit X-07)", async () => {
    const day = planHawksDay({ ruleset, roster: parseRosterInfo(rosterData), sources: src, date: "2026-10-21" });
    const handle = await openMemoryDb();
    const db = handle.db;
    try {
      await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: { automation: { set_lineup: "recommend" } } });
      const recorded = await recordIntent(db, { leagueId: "hawks", period: { season: 2027, date: "2026-10-21" }, type: "set_lineup", payload: { lineup: day.plan.lineup, fantraxPeriod: day.fantraxPeriod, teamId: day.teamId }, actor: "planner:hawks", approvalExpiresAt: new Date("2026-10-21T23:00:00Z") });
      await transition(db, { actionId: recorded.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
      await applyDecision(db, { actionIds: [recorded.action.id], decision: "approve", actor: "kyle" });
      const wantedIds = new Set(day.plan.moves.map((m) => m.playerId));
      const transport = new RecordedTransport({
        getTeamRosterInfo: () => rosterData,
        confirmOrExecuteTeamRosterChanges: (data: Record<string, unknown>) =>
          data.confirm === true ? { fantasyResponse: { msgType: "CONFIRM", lineupChanges: [...wantedIds].map((scorerId) => ({ scorerId, text: "moved" })) } } : { fantasyResponse: { msgType: "ERROR", errorMsg: "Something went wrong" } },
      });
      const report = await executeHawksSubmitted(db, { client: () => new FantraxClient(transport, "42tulb4qmo1jpsta", { allowWrites: true }), now: new Date("2026-10-21T18:00:00Z") });
      expect(report.results[0]).toMatchObject({ outcome: "failed", posted: true, unchanged: true });
      expect(report.raised).toEqual([]);
      expect(await openExceptions(db, "hawks")).toEqual([]);
      const [push] = outcomePushes(report);
      expect(push).toMatchObject({ title: "Hawks: lineup not saved", body: expect.stringMatching(/^Fantrax did not take it, and its roster shows the lineup as it was \(Fantrax rejected the lineup: Something went wrong.*\)\. Nothing is held: the next run reads Fantrax and saves again\.$/s) });
    } finally {
      await handle.close();
    }
  });

  it("an unconfirmed save's push says its own reason, never a re-read that did not run (audit U-05)", () => {
    const [p] = outcomePushes({ considered: 1, results: [{ actionId: "a", outcome: "failed", posted: true, note: "execute failed: no answer; the re-read failed twice: ECONNREFUSED" }] });
    expect(p).toMatchObject({ title: "Hawks: lineup not confirmed", body: "It was sent to Fantrax and could not be confirmed: execute failed: no answer; the re-read failed twice: ECONNREFUSED. Check the roster page; nothing else runs until the exception on the site is resolved." });
    expect(p!.body).not.toMatch(/did not show it/);
  });

  it("fails a submitted row once a moved player's game has started, without posting", async () => {
    const handle = await openMemoryDb();
    const db = handle.db;
    try {
      await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: { automation: { set_lineup: "recommend" } } });
      const rec = await recordIntent(db, {
        leagueId: "hawks",
        period: { season: 2027, date: "2026-10-21" },
        type: "set_lineup",
        payload: { lineup: [{ slot: "G", playerId: "051p8" }], fantraxPeriod: 2, teamId: "ey8ec4urmo1jpsti", moves: [{ playerId: "051p8", name: "Jordan Poole", tipoff: "2026-10-21T23:00:00Z" }] },
        actor: "planner:hawks",
        explanation: {},
        approvalExpiresAt: new Date("2026-10-22T03:00:00Z"),
      });
      await transition(db, { actionId: rec.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
      await applyDecision(db, { actionIds: [rec.action.id], decision: "approve", actor: "kyle" });
      const transport = new RecordedTransport({});
      const report = await executeHawksSubmitted(db, { client: () => new FantraxClient(transport, "x", { allowWrites: true }), now: new Date("2026-10-21T23:30:00Z") });
      expect(report.results[0]).toMatchObject({ outcome: "failed" });
      expect(report.results[0]!.note).toMatch(/game already started for Jordan Poole/);
      expect(transport.posts).toEqual([]);
    } finally {
      await handle.close();
    }
  });

  it("a row whose first game started while later moves are still ahead runs a fresh plan, once, and sends nothing (audit BUG-064)", async () => {
    const handle = await openMemoryDb();
    const db = handle.db;
    try {
      await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: { automation: { set_lineup: "auto" } } });
      // A 3:30 PM plan moves a 4:00 PM player and a 7:00 PM player; its row expires at the first tip-off, as hawks-daily sets it.
      const row = async (n: number, moves: Array<{ playerId: string; name: string; tipoff: string }>) => {
        const rec = await recordIntent(db, { leagueId: "hawks", period: { season: 2027, date: "2026-10-21" }, type: "set_lineup", payload: { lineup: moves.map((m) => ({ slot: "G", playerId: m.playerId })), fantraxPeriod: 2, teamId: "ey8ec4urmo1jpsti", moves, n }, actor: "planner:hawks", explanation: {}, approvalExpiresAt: new Date(Math.min(...moves.map((m) => Date.parse(m.tipoff)))) });
        await transition(db, { actionId: rec.action.id, from: "proposed", to: "submitted", actor: AUTO_ACTOR });
        return rec.action.id;
      };
      const poole = { playerId: "051p8", name: "Jordan Poole", tipoff: "2026-10-21T23:00:00Z" };
      const trent = { playerId: "04pzj", name: "Gary Trent", tipoff: "2026-10-22T02:00:00Z" };
      const both = await row(1, [poole, trent]);
      const transport = new RecordedTransport({});
      const replans: string[] = [];
      const report = await executeHawksSubmitted(db, { client: () => new FantraxClient(transport, "x", { allowWrites: true }), now: new Date("2026-10-21T23:30:00Z"), replan: async (id) => (replans.push(id), true) });
      expect(replans).toEqual([both]);
      expect(report.results[0]).toMatchObject({ actionId: both, outcome: "failed" });
      // Not "approval expired": the expiry was the first tip-off, the move-by-move check below it.
      expect(report.results[0]!.note).toBe("game already started for Jordan Poole: the lineup is locked by the schedule; nothing was sent; a new plan runs now for the games still ahead (Gary Trent)");
      expect(transport.posts).toEqual([]);
      // No re-plan to be had: the note says the later moves are lost, never a next plan.
      const again = await row(2, [poole, trent]);
      const noReplan = await executeHawksSubmitted(db, { client: () => new FantraxClient(transport, "x", { allowWrites: true }), now: new Date("2026-10-21T23:30:00Z") });
      expect(noReplan.results.find((r) => r.actionId === again)!.note).toMatch(/nothing was sent; the moves for later games \(Gary Trent\) were not saved either: set them on Fantrax yourself if they matter$/);
      // Every moved game started: nothing to re-plan.
      const done = await row(3, [poole]);
      const allStarted = await executeHawksSubmitted(db, { client: () => new FantraxClient(transport, "x", { allowWrites: true }), now: new Date("2026-10-21T23:30:00Z"), replan: async (id) => (replans.push(id), true) });
      expect(allStarted.results.find((r) => r.actionId === done)!.note).toBe("game already started for Jordan Poole: the lineup is locked by the schedule; nothing was sent");
      expect(replans).toEqual([both]);
    } finally {
      await handle.close();
    }
  });

  it("an auto push for a lineup Fantrax already had says so, with no gain (audit BUG-076)", () => {
    const [p] = outcomePushes({ considered: 1, results: [{ actionId: "a", outcome: "confirmed", posted: false, note: "already in place on Fantrax (nothing posted)", auto: true, date: "2026-12-29", gain: 4.2, planText: "Hawks 2026-12-29: the plan" }] });
    expect(p).toMatchObject({ title: "Hawks 2026-12-29: lineup already set", body: "Fantrax already had it: already in place on Fantrax (nothing posted).\n\nHawks 2026-12-29: the plan" });
    expect(outcomePushes({ considered: 1, results: [{ actionId: "a", outcome: "confirmed", posted: true, note: "confirmed from the re-read: A BN→G", auto: true, date: "2026-12-29", gain: 4.2 }] })[0]!.title).toBe("Hawks 2026-12-29: lineup changed (+4.2)");
  });

  it("a plan that did not believe Fantrax's lock marks is saved without believing them, Fantrax's preview deciding (audit BUG-038)", async () => {
    const day = planHawksDay({ ruleset, roster: parseRosterInfo(rosterData), sources: src, date: "2026-10-21" });
    expect(day.plan.moves.length).toBeGreaterThan(0);
    const handle = await openMemoryDb();
    const db = handle.db;
    try {
      await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: { automation: { set_lineup: "auto" } } });
      // Every row without its swap control, on the read the executor makes too.
      let current = JSON.parse(JSON.stringify(rosterData));
      const unmarked = () => {
        const read = JSON.parse(JSON.stringify(current));
        for (const r of read.tables[0].rows) delete r.actions;
        return read;
      };
      const wantedIds = new Set(day.plan.moves.map((m) => m.playerId));
      const transport = new RecordedTransport({
        getTeamRosterInfo: unmarked,
        confirmOrExecuteTeamRosterChanges: (data: Record<string, unknown>) => {
          if (data.confirm === true) return { fantasyResponse: { msgType: "CONFIRM", lineupChanges: [...wantedIds].map((scorerId) => ({ scorerId, text: "moved" })) } };
          const fm = data.fieldMap as Record<string, { posId: string; stId: string }>;
          current = JSON.parse(JSON.stringify(rosterData));
          for (const r of current.tables[0].rows) {
            const f = r.scorer && fm[r.scorer.scorerId];
            if (f) Object.assign(r, { posId: f.posId, statusId: f.stId });
          }
          return { fantasyResponse: { msgType: "CONFIRM", lineupChanges: [] } };
        },
      });
      const lineupRow = async (lockMarks?: "ignored") => {
        const rec = await recordIntent(db, { leagueId: "hawks", period: { season: 2027, date: "2026-10-21" }, type: "set_lineup", payload: { lineup: day.plan.lineup, fantraxPeriod: day.fantraxPeriod, teamId: day.teamId, ...(lockMarks ? { lockMarks } : {}) }, actor: "planner:hawks", explanation: {}, approvalExpiresAt: new Date("2026-10-21T23:00:00Z") });
        await transition(db, { actionId: rec.action.id, from: "proposed", to: "submitted", actor: AUTO_ACTOR });
        return rec.action.id;
      };
      const believed = await lineupRow();
      const first = await executeHawksSubmitted(db, { client: () => new FantraxClient(transport, "42tulb4qmo1jpsta", { allowWrites: true }), now: new Date("2026-10-21T16:00:00Z") });
      expect(first.results.find((r) => r.actionId === believed)).toMatchObject({ outcome: "failed", posted: false });
      const ignored = await lineupRow("ignored");
      const second = await executeHawksSubmitted(db, { client: () => new FantraxClient(transport, "42tulb4qmo1jpsta", { allowWrites: true }), now: new Date("2026-10-21T16:00:00Z") });
      expect(second.results.find((r) => r.actionId === ignored)).toMatchObject({ outcome: "confirmed", posted: true });
    } finally {
      await handle.close();
    }
  });

  it("once the league is on FODS in the registry, an approved lineup is failed unsent and Kyle is told once (audit X-13)", async () => {
    const handle = await openMemoryDb();
    const db = handle.db;
    try {
      await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fods", settings: { automation: { set_lineup: "auto" } } });
      const approved = async (date: string) => {
        const rec = await recordIntent(db, { leagueId: "hawks", period: { season: 2027, date }, type: "set_lineup", payload: { lineup: [{ slot: "G", playerId: "051p8" }], fantraxPeriod: 2, teamId: "ey8ec4urmo1jpsti" }, actor: "planner:hawks", explanation: {}, approvalExpiresAt: new Date(`${date}T23:00:00Z`) });
        await transition(db, { actionId: rec.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
        await applyDecision(db, { actionIds: [rec.action.id], decision: "approve", actor: "kyle" });
        return rec.action.id;
      };
      const id = await approved("2026-10-21");
      let opened = 0;
      const client = () => (opened++, new FantraxClient(new RecordedTransport({}), "x", { allowWrites: true }));
      const report = await executeHawksSubmitted(db, { client, now: new Date("2026-10-21T18:00:00Z") });
      expect(opened).toBe(0);
      expect(report.results).toEqual([{ actionId: id, outcome: "failed", note: "not run: the league is on FODS, the writer saves on Fantrax only" }]);
      const [row] = await db.select().from(actions).where(eq(actions.id, id));
      expect(row!.status).toBe("failed");
      expect(report.raised).toHaveLength(1);
      expect(report.raised[0]).toMatchObject({ kind: "lineup-platform", created: true, push: { title: "Hawks: lineups are on FODS, the writer is not" } });
      expect(report.raised[0]!.push!.body).toMatch(/Set the lineup on FODS by hand/);
      expect(await openExceptions(db, "hawks")).toEqual([]); // never blocking: the G League and pickups go on
      expect(outcomePushes(report)[0]!.body).toBe("Nothing was changed on Fantrax: not run: the league is on FODS, the writer saves on Fantrax only.");
      // The next day's approved lineup ends the same way; the exception is told once.
      await approved("2026-10-22");
      const next = await executeHawksSubmitted(db, { client, now: new Date("2026-10-22T18:00:00Z") });
      expect(next.results.map((r) => r.outcome)).toEqual(["failed"]);
      expect(next.raised[0]).toMatchObject({ kind: "lineup-platform", created: false });
      expect(opened).toBe(0);
    } finally {
      await handle.close();
    }
  });

  it("a lineup whose approval ran out is failed unsent, with the time in Pacific on the row (audit B-39)", async () => {
    const handle = await openMemoryDb();
    const db = handle.db;
    try {
      await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: { automation: { set_lineup: "recommend" } } });
      const rec = await recordIntent(db, { leagueId: "hawks", period: { season: 2027, date: "2026-10-21" }, type: "set_lineup", payload: { lineup: [{ slot: "G", playerId: "051p8" }], fantraxPeriod: 2, teamId: "ey8ec4urmo1jpsti" }, actor: "planner:hawks", explanation: {}, approvalExpiresAt: new Date("2026-10-21T23:00:00Z") });
      await transition(db, { actionId: rec.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
      await applyDecision(db, { actionIds: [rec.action.id], decision: "approve", actor: "kyle" });
      const transport = new RecordedTransport({});
      const report = await executeHawksSubmitted(db, { client: () => new FantraxClient(transport, "x", { allowWrites: true }), now: new Date("2026-10-21T23:30:00Z") });
      expect(report.results[0]).toMatchObject({ outcome: "failed", note: "approval expired before execution" });
      expect(transport.posts).toEqual([]);
      const events = await history(db, rec.action.id);
      expect(events.at(-1)!.note).toBe("approval expired at Oct 21, 4:00 PM PDT before execution");
    } finally {
      await handle.close();
    }
  });

  it("a save confirmed on Fantrax is confirmed in the ledger even when archiving its reads fails; the failure is only logged (audit BUG-188)", async () => {
    const roster = parseRosterInfo(rosterData);
    const day = planHawksDay({ ruleset, roster, sources: src, date: "2026-10-21" });
    const handle = await openMemoryDb();
    const db = handle.db;
    try {
      await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: { automation: { set_lineup: "recommend" } } });
      const recorded = await recordIntent(db, { leagueId: "hawks", period: { season: 2027, date: "2026-10-21" }, type: "set_lineup", payload: { lineup: day.plan.lineup, fantraxPeriod: day.fantraxPeriod, teamId: day.teamId }, actor: "planner:hawks", approvalExpiresAt: new Date("2026-10-21T23:00:00Z") });
      await transition(db, { actionId: recorded.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
      await applyDecision(db, { actionIds: [recorded.action.id], decision: "approve", actor: "kyle" });
      let current = JSON.parse(JSON.stringify(rosterData));
      const wantedIds = new Set(day.plan.moves.map((m) => m.playerId));
      const transport = new RecordedTransport({
        getTeamRosterInfo: () => current,
        confirmOrExecuteTeamRosterChanges: (data: Record<string, unknown>) => {
          if (data.confirm === true) return { fantasyResponse: { msgType: "CONFIRM", lineupChanges: [...wantedIds].map((scorerId) => ({ scorerId, text: "moved" })) } };
          const fm = data.fieldMap as Record<string, { posId: string; stId: string }>;
          current = JSON.parse(JSON.stringify(rosterData));
          for (const row of current.tables[0].rows) {
            const f = row.scorer && fm[row.scorer.scorerId];
            if (f) Object.assign(row, { posId: f.posId, statusId: f.stId });
          }
          return { fantasyResponse: { msgType: "CONFIRM", lineupChanges: [] } };
        },
      });
      // The archive's table is gone: every snapshot insert fails after Fantrax took the save.
      await db.execute(sql`ALTER TABLE "snapshots" RENAME TO "snapshots_gone"`);
      const warned: string[] = [];
      const report = await executeHawksSubmitted(db, { client: () => new FantraxClient(transport, "42tulb4qmo1jpsta", { allowWrites: true }), now: new Date("2026-10-21T18:00:00Z"), warn: (m) => void warned.push(m) });
      expect(report.results[0]).toMatchObject({ actionId: recorded.action.id, outcome: "confirmed", note: expect.stringMatching(/^confirmed from the re-read: /) });
      const [row] = await db.select().from(actions).where(eq(actions.id, recorded.action.id));
      expect(row!.status).toBe("confirmed");
      expect(warned).toEqual(["hawks execute: the Fantrax reads were not archived; the save stands"]);
    } finally {
      await handle.close();
    }
  });

  it("a changed afternoon lineup supersedes the morning's open row; a confirmed or other-day row is untouched", async () => {
    const handle = await openMemoryDb();
    const db = handle.db;
    try {
      await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: {} });
      const mk = async (date: string, lineup: Array<{ slot: string; playerId: string }>) =>
        (await recordIntent(db, { leagueId: "hawks", period: { season: 2027, date }, type: "set_lineup", payload: { lineup }, actor: "planner:hawks", explanation: {} })).action;
      const morning = await mk("2026-10-21", [{ slot: "G", playerId: "a" }]);
      await transition(db, { actionId: morning.id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
      const other = await mk("2026-10-22", [{ slot: "G", playerId: "a" }]);
      const confirmed = await mk("2026-10-21", [{ slot: "G", playerId: "c" }]);
      await transition(db, { actionId: confirmed.id, from: "proposed", to: "alerted", actor: "notifier" });
      await transition(db, { actionId: confirmed.id, from: "alerted", to: "confirmed", actor: "executor", platformRef: "re-read" });
      const afternoon = await mk("2026-10-21", [{ slot: "G", playerId: "b" }]);
      const cancelled = await supersedeOpenLineups(db, afternoon.periodKey, afternoon.id, "superseded");
      expect(cancelled).toEqual([morning.id]);
      const status = async (id: string) => (await db.select().from(actions).where(eq(actions.id, id)))[0]!.status;
      expect(await status(morning.id)).toBe("cancelled");
      expect(await status(afternoon.id)).toBe("proposed");
      expect(await status(other.id)).toBe("proposed");
      expect(await status(confirmed.id)).toBe("confirmed");
    } finally {
      await handle.close();
    }
  });

  it("archives the day's ESPN injury list and depth charts once", async () => {
    const handle = await openMemoryDb();
    const db = handle.db;
    try {
      await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: {} });
      const first = await archiveNbaSnapshots(db, src, new Date("2026-10-21T16:00:00Z"));
      expect(first).toEqual({ injuries: "2026-10-20", depth: "2026-10-20" });
      const again = await archiveNbaSnapshots(db, src, new Date("2026-10-21T22:00:00Z"));
      expect(again).toEqual({});
      const rows = await db.select().from(snapshots).where(eq(snapshots.leagueId, "hawks"));
      expect(rows.map((r) => r.kind).sort()).toEqual(["nba-depth", "nba-injuries"]);
      const inj = rows.find((r) => r.kind === "nba-injuries")!.payload as { rows: unknown[] };
      expect(inj.rows.length).toBe(src.injuries.byAthlete.size);
    } finally {
      await handle.close();
    }
  });

  it("expires a submitted row whose day is over instead of running it", async () => {
    const handle = await openMemoryDb();
    const db = handle.db;
    try {
      await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: { automation: { set_lineup: "recommend" } } });
      const rec = await recordIntent(db, { leagueId: "hawks", period: { season: 2027, date: "2026-10-20" }, type: "set_lineup", payload: { lineup: [{ slot: "G", playerId: "03e6u" }], fantraxPeriod: 1 }, actor: "planner:hawks" });
      await transition(db, { actionId: rec.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
      await applyDecision(db, { actionIds: [rec.action.id], decision: "approve", actor: "kyle" });
      const transport = new RecordedTransport({});
      const report = await executeHawksSubmitted(db, { client: () => new FantraxClient(transport, "x", { allowWrites: true }), now: new Date("2026-10-21T18:00:00Z") });
      expect(report.results[0]).toMatchObject({ outcome: "skipped" });
      expect(report.results[0]!.note).toMatch(/expired/);
      expect(transport.posts).toEqual([]);
      const [row] = await db.select().from(actions).where(eq(actions.id, rec.action.id));
      expect(row!.status).toBe("expired");
    } finally {
      await handle.close();
    }
  });

  it("no FANTRAX_COOKIE stops the jobs like a login bounce: one login-required exception, the approved row left alone", async () => {
    const before = process.env.FANTRAX_COOKIE;
    delete process.env.FANTRAX_COOKIE;
    try {
      expect(() => openFantrax()).toThrow(MissingFantraxCookieError);
    } finally {
      if (before !== undefined) process.env.FANTRAX_COOKIE = before;
    }
    const noCookie = fantraxSignInStop(new MissingFantraxCookieError(), "planner")!;
    expect(noCookie).toMatchObject({ kind: "login-required", skipped: "no-cookie" });
    expect(noCookie.message).toMatch(/FANTRAX_COOKIE is not set on Trigger.dev/);
    expect(noCookie.body).toMatch(/Exceptions page/);
    expect(fantraxSignInStop(new LoginRequiredError("redirected to /login"), "planner")).toMatchObject({ skipped: "login-required", title: "Fantrax: sign in needed" });
    expect(fantraxSignInStop(new Error("socket hang up"), "planner")).toBeUndefined();
    // A CAPTCHA, bot check or 403 is not a stale cookie (audit U-05): it says not to refresh it yet.
    for (const detail of ["a CAPTCHA or bot check instead of Fantrax", "a CAPTCHA or bot check instead of Fantrax (HTTP 403)", "status 403"]) {
      const bot = fantraxSignInStop(new LoginRequiredError(detail, true), "executor")!;
      expect(bot).toMatchObject({ kind: "bot-check", skipped: "bot-check", title: "Fantrax: bot check, not a sign-in" });
      expect(bot.body).toMatch(/the cookie may be fine: do not refresh it yet/);
      expect(bot.body).not.toMatch(/stale/);
    }
    expect(fantraxSignInStop(new LoginRequiredError("status 401"), "planner")).toMatchObject({ kind: "login-required" });

    const handle = await openMemoryDb();
    const db = handle.db;
    try {
      await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: { automation: { set_lineup: "recommend" } } });
      const rec = await recordIntent(db, { leagueId: "hawks", period: { season: 2027, date: "2026-10-21" }, type: "set_lineup", payload: { lineup: [{ slot: "G", playerId: "03e6u" }], fantraxPeriod: 2 }, actor: "planner:hawks" });
      await transition(db, { actionId: rec.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
      await applyDecision(db, { actionIds: [rec.action.id], decision: "approve", actor: "kyle" });
      const report = await executeHawksSubmitted(db, { client: () => { throw new MissingFantraxCookieError(); }, now: new Date("2026-10-21T18:00:00Z") });
      expect(report.results).toEqual([{ actionId: rec.action.id, outcome: "skipped", note: "no Fantrax cookie" }]);
      const open = await openExceptions(db, "hawks");
      expect(open.map((e) => [e.kind, e.actionId])).toEqual([["login-required", rec.action.id]]);
      expect(open[0]!.message).toMatch(/Hawks executor cannot read Fantrax/);
      const [row] = await db.select().from(actions).where(eq(actions.id, rec.action.id));
      expect(row!.status).toBe("submitted");
    } finally {
      await handle.close();
    }
  });
  it("a FANTRAX_COOKIE that holds no name=value pair is the missing-cookie stop, not an error that ends the executor pass (audit B-04)", () => {
    const saved = { cookie: process.env.FANTRAX_COOKIE, token: process.env.BROWSERLESS_TOKEN };
    process.env.BROWSERLESS_TOKEN = "token";
    try {
      for (const bad of ["not a cookie", " ; ; ", "Cookie: =abc"]) {
        process.env.FANTRAX_COOKIE = bad;
        let thrown: unknown;
        try {
          openFantrax();
        } catch (e) {
          thrown = e;
        }
        expect(thrown).toBeInstanceOf(MissingFantraxCookieError);
        expect((thrown as MissingFantraxCookieError).why).toBe("unparseable");
        const stop = fantraxSignInStop(thrown, "executor")!;
        expect(stop).toMatchObject({ kind: "login-required", skipped: "no-cookie", title: "Fantrax: the cookie does not read as one" });
        expect(stop.message).toMatch(/does not read as a cookie/);
        expect(stop.message).not.toMatch(/not a cookie|abc/);
      }
      process.env.FANTRAX_COOKIE = "JSESSIONID=abc";
      expect(() => openFantrax({ connect: async () => { throw new Error("no network in tests"); } })).not.toThrow();
    } finally {
      if (saved.cookie === undefined) delete process.env.FANTRAX_COOKIE;
      else process.env.FANTRAX_COOKIE = saved.cookie;
      if (saved.token === undefined) delete process.env.BROWSERLESS_TOKEN;
      else process.env.BROWSERLESS_TOKEN = saved.token;
    }
  });

  it("a lineup step that throws is said once a day, as a notice that holds nothing (audit B-04)", async () => {
    const now = new Date("2026-12-23T18:00:00Z");
    const first = lineupStepNotice("connection terminated unexpectedly", now);
    expect(first).toMatchObject({ kind: "executor-error", dedupeOn: LINEUP_STEP_NOTICE, title: "Hawks: the lineup step failed" });
    expect(first.message).toBe(`${LINEUP_STEP_NOTICE}: connection terminated unexpectedly`);
    expect(first.body).toMatch(/stays approved and the next pass tries again, reading Fantrax first/);
    expect(first.body).toMatch(/G-League moves, pickups, Gwinnett's moves and the approved sends still ran/);
    const handle = await openMemoryDb();
    const db = handle.db;
    try {
      await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: {} });
      // As noticeOnce raises it, at the pass's own clock.
      const raise = (error: string, at: Date) => {
        const n = lineupStepNotice(error, at);
        return raiseException(db, { leagueId: "hawks", kind: n.kind, message: n.message, blocks: false, dedupeOn: n.dedupeOn, dedupeSince: n.dedupeSince, at });
      };
      const later = (hours: number) => new Date(now.getTime() + hours * 3_600_000);
      const a = await raise("connection terminated unexpectedly", now);
      expect(a.created).toBe(true);
      // Another error a quarter hour later: the same notice, no second push.
      expect((await raise('relation "actions" does not exist', later(0.25))).created).toBe(false);
      // Kyle clears it; the next failure the same day stays quiet, the next day's is said again.
      expect(await resolveException(db, a.id, "seen")).toBe(true);
      expect((await raise("timeout", later(1))).created).toBe(false);
      expect((await raise("timeout", later(26))).created).toBe(true);
      // It never holds the Hawks lineups.
      expect(await openExceptions(db, "hawks")).toEqual([]);
      expect((await db.select().from(exceptions)).every((e) => e.blocks === false)).toBe(true);
    } finally {
      await handle.close();
    }
  });

  it("the cloud reaches Fantrax only through Browserless: no token stops the jobs like a missing cookie, and the session opens nothing until a call", async () => {
    const saved = { cookie: process.env.FANTRAX_COOKIE, token: process.env.BROWSERLESS_TOKEN };
    process.env.FANTRAX_COOKIE = "JSESSIONID=abc";
    delete process.env.BROWSERLESS_TOKEN;
    try {
      expect(() => openFantrax()).toThrow(MissingBrowserlessTokenError);
      const stop = fantraxSignInStop(new MissingBrowserlessTokenError(), "executor")!;
      expect(stop).toMatchObject({ kind: "setup-required", skipped: "no-browser", title: "Fantrax: Browserless token needed" });
      expect(stop.message).toMatch(/BROWSERLESS_TOKEN is not set/);
      let connects = 0;
      const connect = async (): Promise<FantraxRemoteBrowser> => {
        connects++;
        throw new Error("no network in tests");
      };
      const session = openFantrax({ connect });
      expect(connects).toBe(0);
      await expect(session.client.call("getStandings")).rejects.toBeInstanceOf(FantraxBrowserUnavailableError);
      expect(connects).toBe(1);
      expect(session.connections()).toBe(0);
      await session.close();
    } finally {
      for (const [k, v] of [["FANTRAX_COOKIE", saved.cookie], ["BROWSERLESS_TOKEN", saved.token]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it("the executor opens no browser without an approved row, and a Browserless outage leaves the approved row for the next run", async () => {
    const handle = await openMemoryDb();
    const db = handle.db;
    try {
      await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: { automation: { set_lineup: "recommend" } } });
      let opened = 0;
      const unavailable = () => {
        opened++;
        return new FantraxClient(new BrowserFantraxTransport({ connect: async () => { throw new Error("ECONNREFUSED"); }, cookie: "a=1" }), "x", { allowWrites: true });
      };
      expect(await executeHawksSubmitted(db, { client: unavailable, now: new Date("2026-10-21T18:00:00Z") })).toEqual({ considered: 0, results: [], raised: [], blocking: [] });
      expect(opened).toBe(0);

      const rec = await recordIntent(db, { leagueId: "hawks", period: { season: 2027, date: "2026-10-21" }, type: "set_lineup", payload: { lineup: [{ slot: "G", playerId: "03e6u" }], fantraxPeriod: 2 }, actor: "planner:hawks" });
      await transition(db, { actionId: rec.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
      await applyDecision(db, { actionIds: [rec.action.id], decision: "approve", actor: "kyle" });
      const report = await executeHawksSubmitted(db, { client: unavailable, now: new Date("2026-10-21T18:00:00Z") });
      expect(opened).toBe(1);
      expect(report.results).toHaveLength(1);
      expect(report.results[0]).toMatchObject({ actionId: rec.action.id, outcome: "skipped" });
      expect(report.results[0]!.note).toMatch(/^Browserless unavailable, nothing sent; the move stays approved/);
      // Nothing blocks the league (the row stays approved), but Kyle is told once per outage (audit R-01).
      expect(await openExceptions(db, "hawks")).toEqual([]);
      expect(report.raised).toMatchObject([{ kind: "browser-unavailable", created: true, push: { title: "Hawks: a lineup save is waiting on Browserless" } }]);
      const [row] = await db.select().from(actions).where(eq(actions.id, rec.action.id));
      expect(row!.status).toBe("submitted");
      // The next pass meets the same outage (another error text): the same notice, no second push.
      const again = await executeHawksSubmitted(db, { client: () => new FantraxClient(new BrowserFantraxTransport({ connect: async () => { throw new Error("429 out of units"); }, cookie: "a=1" }), "x", { allowWrites: true }), now: new Date("2026-10-21T18:15:00Z") });
      expect(again.raised).toMatchObject([{ kind: "browser-unavailable", created: false }]);
      expect(again.raised[0]!.id).toBe(report.raised[0]!.id);
    } finally {
      await handle.close();
    }
  });
});

describe("the NBA sources' sanity checks (audit BUG-094)", () => {
  const now = new Date("2026-11-19T17:00:00Z");
  const game = (gameDate: string, completed: boolean) => ({ gameId: gameDate, gameDate, seasonType: 2, completed }) as unknown as HawksSources["schedule"][number];
  const row = (min: number) => ({ gameDate: "2026-11-18", stats: { min } }) as unknown as NonNullable<ReturnType<HawksSources["history"]["get"]>>[number];
  const good = { schedule: [game("2026-11-18", true), game("2026-11-19", false)], history: new Map([["a", [row(30)]]]), injuries: { asOf: "2026-11-19", byAthlete: new Map() } };
  it("say nothing when all is well", () => {
    expect(sourceProblems(good, "2026-11-19", now)).toEqual([]);
  });
  it("say an empty schedule, box scores without minutes, and an empty or old injury file", () => {
    expect(sourceProblems({ ...good, schedule: [] }, "2026-11-19", now)).toEqual([expect.stringMatching(/schedule file has no regular-season game/)]);
    expect(sourceProblems({ ...good, history: new Map([["a", [row(0)]]]) }, "2026-11-19", now)).toEqual([expect.stringMatching(/box scores hold no minutes/)]);
    expect(sourceProblems({ ...good, injuries: { asOf: undefined, byAthlete: new Map() } }, "2026-11-19", now)).toEqual([expect.stringMatching(/injury file is empty/)]);
    expect(sourceProblems({ ...good, injuries: { asOf: "2026-11-15", byAthlete: new Map() } }, "2026-11-19", now)).toEqual([expect.stringMatching(/injury file is from 2026-11-15/)]);
  });
  it("the live list stands in for an empty daily injury file, said unchecked (audit BUG-070); no minutes before opening night is no problem", () => {
    const r = (id: string) => [id, { athleteId: id }] as unknown as [string, NbaInjuryRow];
    const live = { fetchedAt: now, byAthlete: new Map([r("a")]) };
    const empty = { asOf: undefined, byAthlete: new Map() };
    // Nothing to check it against: a partial answer would pass, and a player missing from it would read as healthy.
    expect(sourceProblems({ ...good, injuries: empty, liveInjuries: live }, "2026-11-19", now)).toEqual(["the daily injury file is empty, so ESPN's live list (1 player) could not be checked for a partial answer: a player missing from it reads as healthy"]);
    expect(liveInjuriesUnchecked({ injuries: empty, liveInjuries: live })).toEqual({ players: 1 });
    expect(espnInjuriesWhole({ injuries: empty, liveInjuries: live }, now)).toBe(false);
    // A new season's file not published yet is expected to be empty.
    const notYet = [{ source: "injuries" as const, error: "HTTP 404", notYet: { season: 2028 } }];
    expect(sourceProblems({ ...good, injuries: empty, liveInjuries: live, fallbacks: notYet }, "2026-11-19", now)).toEqual([]);
    expect(liveInjuriesUnchecked({ injuries: { asOf: "2026-11-19", byAthlete: new Map([r("a"), r("b")]) }, liveInjuries: live })).toBeUndefined();
    expect(sourceProblems({ ...good, schedule: [game("2026-11-20", false)], history: new Map() }, "2026-11-19", now)).toEqual([]);
  });
  it("say old depth charts past their limit (BUG-094's remainder); none given or fresh is no problem", () => {
    const depth = (asOf: string | undefined) => ({ asOf, byAthlete: new Map() });
    expect(sourceProblems({ ...good, depth: depth("2026-11-18") }, "2026-11-19", now)).toEqual([]);
    // The same grace as the injury file: the limit and a day (a 2026-11-16 file is 77 h old at 9 AM PT on the 19th).
    expect(sourceProblems({ ...good, depth: depth("2026-11-16") }, "2026-11-19", now)).toEqual([]);
    expect(sourceProblems({ ...good, depth: depth("2026-11-15") }, "2026-11-19", now)).toEqual([expect.stringMatching(/the depth charts are from 2026-11-15 \(limit 72 h\)/)]);
    // An empty depth file once games are played (BUG-070), unless its download failed (said as such) or none was given.
    expect(sourceProblems({ ...good, depth: depth(undefined) }, "2026-11-19", now)).toEqual([expect.stringMatching(/the depth charts file is empty/)]);
    expect(sourceProblems({ ...good, depth: depth(undefined), schedule: [game("2026-11-20", false)] }, "2026-11-19", now)).toEqual([]);
    expect(sourceProblems(good, "2026-11-19", now)).toEqual([]);
  });
  it("a partial live list does not stand in for an old daily file (audit BUG-211)", () => {
    const r = (id: string) => [id, { athleteId: id }] as unknown as [string, NbaInjuryRow];
    const old = { asOf: "2026-11-15", byAthlete: new Map([r("a"), r("b"), r("c"), r("d")]) };
    const live = (ids: string[]) => ({ fetchedAt: now, byAthlete: new Map(ids.map(r)) });
    expect(sourceProblems({ ...good, injuries: old, liveInjuries: live(["a"]) }, "2026-11-19", now)).toEqual([expect.stringMatching(/injury file is from 2026-11-15 .*ESPN's live list was partial \(1 player against 4\)/)]);
    expect(sourceProblems({ ...good, injuries: old, liveInjuries: live(["a", "b"]) }, "2026-11-19", now)).toEqual([]);
  });
});
