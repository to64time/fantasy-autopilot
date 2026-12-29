/**
 * Rehearsal of the plan job without the network or Trigger.dev: the inputs come from the fetch
 * cache (fixture files written where `pull` looks, fresh enough to be used), the rosters and
 * standings from a roster-import snapshot in the in-memory database, the preferences from the
 * league row; then the plan is built and recorded the way `plan-and-alert` does it.
 */
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { parseScrape, rosterFromScrape, type ImportedPlayer } from "@fa/connector-manual";
import { leagues, snapshots } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { checkFreshness, saveSnapshot } from "@fa/ingest";
import { fixtureCrosswalkPath, indexFromCrosswalkFile } from "@fa/players";
import { collectRecommendations, describeRecommendations, gradeRecommendations, planWeek, recordPlan, recordRecommendationGrades, summarize } from "@fa/planner";
import { requireRuleset } from "@fa/rules";
import { scoreStatLine } from "@fa/scoring";
import { recordIntent, snapshots as snapshotsTable } from "@fa/db";
import { buildPlanInput, latestRosterImport, latestStandings, latestTradeOffers, latestWaiverPriority, type LeagueConfig } from "../src/lib/context";

const root = new URL("../../../", import.meta.url).pathname;
const now = new Date("2026-10-15T12:00:00Z"); // Thu Oct 15, 05:00 PT: before Week 6's first kickoff
const season = 2026;

// The cache files `pull` reads, named as it names them; copied fresh so nothing is fetched.
const cacheFiles: Record<string, string> = {
  [`nflverseSchedule-${season}.csv`]: "fixtures/ingest/games-2026-w01-w06.csv",
  [`nflversePlayerWeek-${season}.csv`]: "fixtures/worker/stats-player-week-2026.csv",
  [`nflverseTeamWeek-${season}.csv`]: "fixtures/worker/stats-team-week-2026.csv",
  [`nflversePlayerWeek-${season - 1}.csv`]: "fixtures/worker/stats-player-week-2025.csv",
  [`nflverseTeamWeek-${season - 1}.csv`]: "fixtures/worker/stats-team-week-2025.csv",
  [`nflverseInjuries-${season}.csv`]: "fixtures/ingest/injuries-2026-w04.csv",
  [`fantasyprosWeekly-${season}.csv`]: "fixtures/ingest/fp-weekly-2026-10-10.csv",
  // The later-week rank's rest-of-season page (the live fit's `laterRank` is on since Oct 30 2026): the real Oct 30 page's
  // positional rows, so the plan reads it from the cache instead of the network.
  [`fantasyprosRos-${season}.csv`]: "fixtures/ingest/fp-ros-2026-10-30.csv",
  // Breakout-alert inputs (item D): snap counts and expected points, from the ingest fixtures.
  [`nflverseSnapCounts-${season}.csv`]: "fixtures/ingest/snap-counts-2026-w04.csv",
  [`ffopportunity-${season}.csv`]: "fixtures/ingest/ep-weekly-2026-w04.csv",
};

const leagueFile = (JSON.parse(readFileSync(`${root}leagues/leagues.json`, "utf8")) as { leagues: Array<LeagueConfig & { mode: string }> }).leagues[0]!;
const cfg: LeagueConfig = { id: leagueFile.id, myTeam: leagueFile.myTeam, rulesetPath: `${root}${leagueFile.rulesetPath}`, fitPath: `${root}${leagueFile.fitPath}`, waivers: leagueFile.waivers, schedule: leagueFile.schedule };

let rawDir: string;
let handle: Awaited<ReturnType<typeof openMemoryDb>>;
const teams = new Map<number, ImportedPlayer[]>();
// No network in this file (audit Dec 27 2026, BUG-077): a cache miss, say under a clock shifted 30 minutes past the
// files' copy time, used to GET the live files and pass on the cached fallback. Now every GET is refused and counted,
// and a test that tried one fails.
const fetched: string[] = [];

beforeAll(async () => {
  vi.stubGlobal("fetch", async (url: unknown) => {
    fetched.push(String(url));
    throw new Error(`context.test.ts makes no network request (GET ${String(url)})`);
  });
  rawDir = mkdtempSync(join(tmpdir(), "fa-worker-"));
  for (const [name, src] of Object.entries(cacheFiles)) copyFileSync(`${root}${src}`, join(rawDir, name));
  process.env.DATA_RAW_DIR = rawDir;
  process.env.SEASON = String(season);
  handle = await openMemoryDb();
  const { db } = handle;
  const index = indexFromCrosswalkFile(fixtureCrosswalkPath(season));
  const ruleset = requireRuleset(JSON.parse(readFileSync(cfg.rulesetPath, "utf8")));
  const rows = parseScrape(readFileSync(`${root}fixtures/hypeseason/scrape-2026-w05.txt`, "utf8")).rows;
  for (const t of new Set(rows.map((r) => r.team))) teams.set(t, rosterFromScrape({ leagueId: cfg.id, season, team: t, rows, ruleset, index }).players);
  const caleb = index.byExactName("Caleb Williams", "QB")!.id;
  await db.insert(leagues).values({ id: cfg.id, name: "HypeSeason", sport: "nfl", platform: "yahoo", settings: { automation: { set_lineup: "observe" }, protectedPlayerIds: [caleb], hiddenPickupPositions: ["QB"], valuableMargin: 10, stashMargin: 8, injuryOverrides: [{ playerId: caleb, name: "Caleb Williams", outThrough: 2, pReturn: 1 }] } });
  await saveSnapshot(db, {
    leagueId: cfg.id, source: "yahoo-browser", kind: "roster-import", periodKey: "2026-w05", fetchedAt: new Date("2026-10-14T20:00:00Z"),
    payload: { rosters: Object.fromEntries([...teams].map(([t, ps]) => [String(t), ps])), standings: { "6": { record: { wins: 2, losses: 2, ties: 0 }, pointsFor: 414.6, waiverPriority: 9 }, "4": { record: { wins: 3, losses: 1, ties: 0 }, pointsFor: 450.2 } } },
  });
});
afterEach(() => {
  expect(fetched.splice(0), "a cache file was missed, so the test tried the network").toEqual([]);
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await handle.close();
  rmSync(rawDir, { recursive: true, force: true });
});

describe("buildPlanInput", () => {
  it("assembles the week's input from the cache, the latest import and the league row, each input aged by its own data", async () => {
    const input = await buildPlanInput(handle.db, cfg, 6, now);
    expect(input.period).toEqual({ season: 2026, week: 6 });
    expect(input.myTeam).toBe(6);
    expect(input.opponentTeam).toBe(4); // leagues.json schedule, week 6: [4, 6]
    expect(input.rosters.size).toBe(teams.size);
    expect(input.rosters.get(6)!.map((p) => p.name)).toContain("Jacoby Brissett");
    expect(input.rosters.get(1)!.map((p) => p.name)).toContain("Josh Allen");
    expect(input.preferences).toMatchObject({ hiddenPickupPositions: ["QB"], valuableMargin: 10, stashMargin: 8, injuryOverrides: [{ playerId: input.preferences!.protectedPlayerIds![0], name: "Caleb Williams", outThrough: 2, pReturn: 1 }] });
    expect(input.preferences!.protectedPlayerIds).toHaveLength(1);
    expect(input.standings).toEqual({ "6": { wins: 2, losses: 2, ties: 0, pointsFor: 414.6 }, "4": { wins: 3, losses: 1, ties: 0, pointsFor: 450.2 } });
    expect(input.tradeOffers).toBeUndefined();
    expect(input.schedule).toBe(cfg.schedule);
    expect(input.inputAges.map((a) => a.source).sort()).toEqual(["fantasyprosWeekly", "nflverseInjuries", "nflverseSchedule", "yahooRosterImport"]);
    // Each input's age is its data's own (audit BUG-023): FantasyPros by the newest scrape date in its rows (Oct 10);
    // the copied cache files carry no Last-Modified, so the two nflverse files fall back to their download time.
    const fp = input.inputAges.find((a) => a.source === "fantasyprosWeekly")!;
    expect(fp).toMatchObject({ basis: "scrape-date", asOf: new Date("2026-10-10T23:59:59.999Z") });
    expect(input.inputAges.find((a) => a.source === "nflverseInjuries")!.asOf).toBeUndefined();
    // The Oct 10 page ranks week 5's games (Oct 8-12) and the run plans week 6 (audit D-07): held whatever its age.
    expect(fp.otherPeriod).toBe("240 of its 240 rows are for games from Oct 8 to Oct 12, and this week's games run Oct 15 to Oct 19");
    expect(checkFreshness(input.inputAges, new Date("2026-10-12T12:00:00Z"), { period: true }).stale.map((s) => s.source)).toEqual(["fantasyprosWeekly"]);
    // The early-week jobs keep the age rule alone.
    const byAge = input.inputAges;
    expect(checkFreshness(byAge, new Date("2026-10-12T12:00:00Z")).ok).toBe(true);
    // By the plan's Thursday the Oct 10 scrape is 4.5 days old (limit 3): the gate holds, though the copy is minutes old.
    expect(checkFreshness(byAge, now).stale.map((s) => s.source)).toEqual(["fantasyprosWeekly"]);
    // The roster read is an input too (audit BUG-083): read Oct 14 1 PM PDT, it holds a plan from 36 hours on.
    const roster = input.inputAges.find((a) => a.source === "yahooRosterImport")!;
    expect(roster.fetchedAt).toEqual(new Date("2026-10-14T20:00:00Z"));
    expect(checkFreshness([roster], new Date("2026-10-16T07:00:00Z")).ok).toBe(true);
    expect(checkFreshness([roster], new Date("2026-10-16T09:00:00Z")).stale.map((s) => s.source)).toEqual(["yahooRosterImport"]);
    expect([...input.teamGames.keys()].filter((k) => k.startsWith("2026|6|"))).toHaveLength(28); // 14 games, 4 teams on bye
    expect(input.ecr.length).toBeGreaterThan(200);
    const allen = input.factsThisSeason.filter((f) => f.id === input.rosters.get(1)!.find((p) => p.name === "Josh Allen")!.id);
    expect(allen.map((f) => f.week)).toEqual([1, 2, 3, 4]); // BUF: bye in Week 5
    expect(input.factsLastSeason.some((f) => f.id === allen[0]!.id && f.season === 2025)).toBe(true);
    expect(input.factsThisSeason.some((f) => f.id === "DEF:CIN" && f.week === 4)).toBe(true); // the games fixture has few Week 5 finals
    expect(input.streamingThreshold).toBe(1.5);
    // Review D1's live Sleeper and ESPN reads are left out of the jobs (Dec 21 2026: no direct ESPN request from
    // Trigger.dev's cloud; every ESPN read goes through Browserless): the plan carries no public projections.
    expect(input.publicProjections).toBeUndefined();
    // Nothing was fetched (the cache was fresh), but this week's consensus rows and the rest-of-season page were kept.
    expect((await handle.db.select().from(snapshots)).map((s) => s.kind).sort()).toEqual(["ecr-ros", "ecr-weekly", "roster-import"]);
    // Earlier weeks come from the committed seed until the snapshots cover them: Oct 9 is the latest scrape before this one.
    expect(input.priorEcr!.length).toBeGreaterThan(1000);
    expect(input.priorEcr!.map((r) => r.scrapeDate).sort().at(-1)).toBe("2026-10-09");
    expect(input.priorEcr!.some((r) => r.name === "Ja'Marr Chase")).toBe(true);
    // A second build on the same file stores nothing new.
    await buildPlanInput(handle.db, cfg, 6, now);
    expect((await handle.db.select().from(snapshots)).filter((s) => s.kind === "ecr-weekly")).toHaveLength(1);
  });
  it("reads the waiver priority, standings and offers from the latest import only", async () => {
    expect(await latestWaiverPriority(handle.db, cfg.id, 6)).toBe(9);
    expect(await latestWaiverPriority(handle.db, cfg.id, 4)).toBeUndefined();
    expect(await latestTradeOffers(handle.db, cfg.id)).toBeUndefined();
    expect(await latestStandings(handle.db, "nope")).toBeUndefined();
  });
  it("plans and records Week 6 end to end in observe mode, with playoff odds and the valuable list, idempotently", async () => {
    const input = await buildPlanInput(handle.db, cfg, 6, now);
    const plan = planWeek(input);
    expect(plan.periodKey).toBe("2026-w06");
    expect(plan.lineup.length).toBe(16); // every roster row, bench included
    expect(plan.lineup.filter((l) => l.slot !== "BN").length).toBe(10);
    expect(plan.playoffs?.mine.team).toBe(6);
    expect(plan.playoffs!.mine.playoff).toBeGreaterThan(0);
    expect(plan.playoffs!.playoffWeeks).toEqual([15, 16, 17]);
    expect(plan.valuable?.length).toBeGreaterThan(0);
    expect(plan.intents.some((i) => i.type === "set_lineup")).toBe(true);
    const first = await recordPlan(handle.db, plan, { mode: "observe" });
    expect(first.actions.length).toBe(plan.intents.length);
    expect(first.actions.every((a) => a.created)).toBe(true);
    const again = await recordPlan(handle.db, planWeek(input), { mode: "observe" });
    expect(again.actions.every((a) => !a.created)).toBe(true);
  });
  it("grades Week 5's recommendations against the complete Week 5 box scores, the way grade-week does on Tuesday", async () => {
    const { db } = handle;
    const ruleset = requireRuleset(JSON.parse(readFileSync(cfg.rulesetPath, "utf8")));
    // Thursday Oct 8, before Week 5's first kickoff: the plan the system would have recorded, in observe mode.
    const input = await buildPlanInput(db, cfg, 5, new Date("2026-10-08T12:00:00Z"));
    const plan = planWeek(input);
    const pickups = plan.intents.filter((i) => i.type === "add" || i.type === "add_drop" || i.type === "waiver_claim");
    for (const i of pickups) expect(i.expected?.gainThisWeek ?? i.expected?.gainRos).toBeGreaterThan(0);
    const recorded = await recordPlan(db, plan, { mode: "observe" });
    expect(recorded.actions.every((a) => a.created)).toBe(true);
    // One recommend-mode pickup between two players on other teams who both played in Week 5, left open all week
    // (neither is on my roster, so no import can show it as made by hand).
    const mine = new Set((input.rosters.get(cfg.myTeam) ?? []).map((p) => p.id));
    const week5 = input.factsThisSeason.filter((f) => f.week === 5 && f.played && f.position === "WR" && !mine.has(f.id)).map((f) => ({ id: f.id, points: scoreStatLine(ruleset, f.position, f.stats).total })).sort((a, b) => b.points - a.points);
    const [best, second] = [week5[0]!, week5[1]!];
    expect(best.points).toBeGreaterThan(second.points);
    await recordIntent(db, { leagueId: cfg.id, period: { season: 2026, week: 5 }, type: "add_drop", payload: { add: best.id, drop: second.id, position: "WR" }, actor: "planner", explanation: { summary: "WR swap", expected: { gainThisWeek: 1 } } });
    // Tuesday: the box scores are complete for Week 5 (the fixture carries every rostered player's rows).
    const recs = await collectRecommendations(db, { id: cfg.id, myTeam: cfg.myTeam }, 5);
    expect(recs).toHaveLength(pickups.length + 1);
    expect(recs.filter((r) => r.outcome === "observed")).toHaveLength(pickups.length);
    const swap = recs.find((r) => r.add[0] === best.id)!;
    expect(swap.outcome).toBe("pending"); // expireOpen runs after the grade on Tuesday
    const graded = gradeRecommendations(ruleset, recs, input.factsThisSeason, 5);
    const g = graded.find((r) => r.key === swap.key)!;
    expect(g.weeks).toEqual([5]);
    expect(g.weekly[0]!.delta).toBeCloseTo(best.points - second.points);
    expect(g.weekly[0]!.noBoxScore).toEqual([]);
    expect(g.realizedMinusExpected).toBeCloseTo(best.points - second.points - 1);
    for (const r of graded) expect(r.weeks).toEqual([5]);
    const summary = summarize(graded, 5);
    expect(summary.headline).toMatchObject({ recommended: pickups.length + 1, pending: 1, observed: pickups.length, ideasNotSent: 0 });
    const line = describeRecommendations(summary);
    expect(line).toMatch(/^Recommendations through wk5: \d+ recommended \(/);
    const stored = await recordRecommendationGrades(db, { leagueId: cfg.id, periodKey: "2026-w05", throughWeek: 5 }, graded, summary);
    expect(stored.created).toBe(true);
    expect((await recordRecommendationGrades(db, { leagueId: cfg.id, periodKey: "2026-w05", throughWeek: 5 }, graded, summary)).created).toBe(false);
    const snap = (await db.select().from(snapshotsTable)).filter((s) => s.kind === "recommendations");
    expect(snap).toHaveLength(1);
    expect((snap[0]!.payload as { headline: string }).headline).toBe(line);
  });
  it("ages a roster import by its oldest team page when teams were carried over (audit O-07)", async () => {
    await handle.db.insert(leagues).values({ id: "carried", name: "Carried", sport: "nfl", platform: "yahoo" });
    const save = (fetchedAt: string, extra: Record<string, unknown>) => saveSnapshot(handle.db, { leagueId: "carried", source: "yahoo-page", kind: "roster-import", periodKey: "2026-w05", fetchedAt: new Date(fetchedAt), payload: { rosters: { "6": [], "4": [] }, ...extra } });
    // A full read: one time for every page.
    await save("2026-10-14T20:00:00Z", {});
    expect(await latestRosterImport(handle.db, "carried")).toMatchObject({ fetchedAt: new Date("2026-10-14T20:00:00Z"), oldestReadAt: new Date("2026-10-14T20:00:00Z") });
    // A lineup-only re-read 40 hours later: my page is new, team 4's is the old read. The snapshot is minutes old, the
    // stale check still holds the plan (the limit is 36 hours).
    await save("2026-10-16T12:00:00Z", { readAt: { "6": "2026-10-16T12:00:00.000Z", "4": "2026-10-14T20:00:00.000Z" }, oldestReadAt: "2026-10-14T20:00:00.000Z", carriedTeams: [4] });
    const carried = await latestRosterImport(handle.db, "carried");
    expect(carried).toMatchObject({ fetchedAt: new Date("2026-10-16T12:00:00Z"), oldestReadAt: new Date("2026-10-14T20:00:00Z") });
    expect(checkFreshness([{ source: "yahooRosterImport", fetchedAt: carried.fetchedAt }], new Date("2026-10-16T12:05:00Z")).ok).toBe(true);
    expect(checkFreshness([{ source: "yahooRosterImport", fetchedAt: carried.oldestReadAt }], new Date("2026-10-16T12:05:00Z")).stale.map((s) => s.source)).toEqual(["yahooRosterImport"]);
    // A time that is not one, or later than the snapshot, is not believed.
    await save("2026-10-16T13:00:00Z", { oldestReadAt: "soon" });
    expect((await latestRosterImport(handle.db, "carried")).oldestReadAt).toEqual(new Date("2026-10-16T13:00:00Z"));
    await save("2026-10-16T14:00:00Z", { oldestReadAt: "2026-10-17T00:00:00.000Z" });
    expect((await latestRosterImport(handle.db, "carried")).oldestReadAt).toEqual(new Date("2026-10-16T14:00:00Z"));
  });
  it("fails loudly when the league has no roster import", async () => {
    await handle.db.insert(leagues).values({ id: "empty", name: "Empty", sport: "nfl", platform: "yahoo" });
    await expect(buildPlanInput(handle.db, { ...cfg, id: "empty" }, 6, now)).rejects.toThrow(/No roster import for empty/);
  });
});
