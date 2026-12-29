/**
 * The contracts board in the worker, on an in-memory database: built from Kyle's real My Team page, a league of
 * values (the nightly map's shape) and a Rosters page priced at $15k a point, then the reminders through to the
 * deadline: the to-do rows and one push 14 days out, nothing twice, the 3-day push for what is still open, the rows
 * expiring after the date, a traded player's row cancelled. Nothing is sent to any league site.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type FodsContract, type FodsRostersPage, NBA_FRANCHISES, parseMyTeamPage } from "@fa/connector-fods";
import { actionEvents, actions, applyDecision, leagues, recordIntent, snapshots, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { saveSnapshot } from "@fa/ingest";
import { and, eq } from "drizzle-orm";
import { parseHawksCalendar, parseTradeRules } from "@fa/planner";
import { LEAGUE_CONTRACTS_KIND, type LeagueContractsSnapshot, type ContractsSnapshot, type FrontOffice, type ReminderPush, type TeamValuesLike, ESPN_NEWS_KIND, type EspnNewsSnapshot, archivedFantraxNews, boardValues, nbaNewsPushes, newsInRosterData, readEspnPlayerNews, contractReminders, frontOfficeConfig, knownSeason, nbaSeasonOfDay, refreshContractBoard, seasonPace } from "../src/lib/hawks-contracts";
import { hawksConfig, tradeWindow } from "../src/lib/hawks";

const root = new URL("../../../", import.meta.url).pathname;
const page = parseMyTeamPage(readFileSync(root + "fixtures/hawks/fods/my-team-2026-10-20.html", "utf8"));
const MINE = "ey8ec4urmo1jpsti";
const FO: FrontOffice = { competeSeason: 2030, goingRate: "league", expiringDefault: "sell", reminders: { daysBefore: [14, 3], push: true, todo: true } };
const { ruleset } = hawksConfig();

/** Kyle's players: [now, later 1..4], with the same seasons as their dynasty curve would give. */
const MY_VALUES: Record<string, number[]> = {
  "Kyle Kuzma": [1700, 1500, 1300, 1100, 900],
  "Jordan Poole": [1100, 1150, 1150, 1100, 1050],
  "Precious Achiuwa": [2000, 1900, 1850, 1800, 1700],
  "Isaiah Jackson": [1500, 1600, 1700, 1750, 1750],
  "Darryn Peterson": [1400, 1800, 2200, 2500, 2700],
  "Bogdan Bogdanovic": [600, 500, 400, 300, 200],
  "Grant Williams": [1600, 1600, 1550, 1500, 1450],
  "Cole Anthony": [500, 900, 1000, 1000, 1000],
  "Gary Trent": [700, 700, 650, 600, 550],
  "Matisse Thybulle": [1200, 1100, 1000, 900, 800],
  "Cameron Thomas": [1400, 1450, 1500, 1500, 1500],
  "Nikola Topic": [800, 1100, 1300, 1500, 1600],
  "Zuby Ejiofor": [200, 400, 600, 800, 900],
};

/** A team's values in the league map's shape: `ros` gives this season's pace (41 games left), dynasty the later ones. */
function teamValues(teamId: string, teamName: string, players: Array<{ id: string; name: string; seasons: number[] }>): TeamValuesLike {
  return {
    teamId,
    teamName,
    players: players.map((p) => ({ id: p.id, name: p.name })),
    ros: players.map((p) => ({ id: p.id, name: p.name, gamesRemaining: 41, perGame: p.seasons[0]! / 82, pPlay: 1, ros: (p.seasons[0]! * 41) / 82 })),
    dynasty: { currentSeason: 2027, values: players.map((p) => ({ id: p.id, name: p.name, age: 26, later: p.seasons.slice(1), flags: [] })) },
  };
}

function league() {
  const values: Record<string, TeamValuesLike> = {};
  values[MINE] = teamValues(MINE, "Atlanta Hawks", Object.entries(MY_VALUES).map(([name, seasons], i) => ({ id: `me${i}`, name, seasons })));
  const teams: FodsRostersPage["teams"] = [];
  NBA_FRANCHISES.filter((n) => n !== "Atlanta Hawks").forEach((name, i) => {
    const players = Array.from({ length: 15 }, (_, j) => {
      const base = 2000 - 100 * j - 2 * i;
      return { id: `t${i}p${j}`, name: `${name} Player ${j}`, seasons: [base, base, base, base, base] };
    });
    values[`team${i}`] = teamValues(`team${i}`, name, players);
    const contracts: FodsContract[] = players.map((p, j) => ({ id: `fods-${i}-${j}`, name: p.name, tags: [], unit: "active", salary: 1_000_000 + 15_000 * p.seasons[0]! + (j % 2 ? 300_000 : -300_000), years: [{ season: "2026-27", salary: 1_000_000 + 15_000 * p.seasons[0]! + (j % 2 ? 300_000 : -300_000) }] }));
    teams.push({ name, contracts });
  });
  return { values, rosters: { teams, unassigned: 0, verified: false } as FodsRostersPage };
}

async function setup(at: Date, opts: { withoutKuzma?: boolean } = {}) {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values([{ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" }]);
  await saveFods(h.db, at, opts);
  return h;
}

async function saveFods(db: Awaited<ReturnType<typeof openMemoryDb>>["db"], at: Date, opts: { withoutKuzma?: boolean } = {}) {
  const p = opts.withoutKuzma ? { ...page, units: page.units.map((u) => ({ ...u, contracts: u.contracts.filter((c) => c.name !== "Kyle Kuzma") })) } : page;
  await saveSnapshot(db, { leagueId: "hawks", source: "fods", kind: "fods-my-team", periodKey: "2026-10-20", fetchedAt: at, payload: { page: p, ruleset } });
  await saveSnapshot(db, { leagueId: "hawks", source: "fods", kind: "fods-rosters", periodKey: "2026-10-20", fetchedAt: at, payload: { verified: false, page: league().rosters } });
}

const l = league();
const leagueInput = (at: Date) => ({ values: l.values, myTeamId: MINE, at });

describe("real-NBA contract news from the archived Fantrax reads", () => {
  // A trimmed getTeamRosterInfo answer as `archiveFantraxRoster` keeps it, with Fantrax's news icons on two rows.
  const read = (rows: Array<{ id: string; tips: string[] }>) => ({
    teamId: "ey8ec4urmo1jpsti",
    read: "plan",
    response: { tables: [{ rows: [...rows.map((r) => ({ scorer: { scorerId: r.id, name: r.id, icons: r.tips.map((t) => ({ typeId: "9", tooltip: t })) } })), { posId: "x" }] }] },
  });

  it("pulls every news line out of the reads in the database, and the board shows a player's contract notes", async () => {
    const now = new Date("2026-11-22T17:00:00Z");
    const { db, close } = await setup(now);
    await saveSnapshot(db, { leagueId: "hawks", source: "fantrax", kind: "fantrax-roster", periodKey: "2026-10-23-plan", fetchedAt: new Date("2026-10-23T16:00:00Z"), payload: read([{ id: "me0", tips: ["Oct 20, 11:47 AM: The Bucks exercised Kuzma's team..."] }, { id: "me1", tips: ["Oct 21, 3:13 PM: Poole (back) won't play in Thursday's..."] }]) });
    await saveSnapshot(db, { leagueId: "hawks", source: "fantrax", kind: "fantrax-roster", periodKey: "2026-11-20-plan", fetchedAt: new Date("2026-11-20T16:00:00Z"), payload: read([{ id: "me0", tips: ["Nov 19, 9:00 AM: Kuzma was waived by the Bucks on..."] }]) });
    // A read too old for the window, and an answer of another shape, change nothing.
    await saveSnapshot(db, { leagueId: "hawks", source: "fantrax", kind: "fantrax-roster", periodKey: "2026-04-01-plan", fetchedAt: new Date("2026-04-01T16:00:00Z"), payload: read([{ id: "me0", tips: ["Mar 30, 9:00 AM: Kuzma signed a contract with..."] }]) });
    await saveSnapshot(db, { leagueId: "hawks", source: "fantrax", kind: "fantrax-roster", periodKey: "2026-11-21-plan", fetchedAt: new Date("2026-11-21T16:00:00Z"), payload: { teamId: "x", response: { tables: "none" } } });
    const reads = await archivedFantraxNews(db, new Date("2026-06-01T00:00:00Z"));
    expect(reads.map((r) => r.players.map((p) => p.id)).flat().sort()).toEqual(["me0", "me0", "me1"]);
    const b = (await refreshContractBoard(db, { now, ruleset, season: 2027, league: leagueInput(now), fo: FO, calendar: CAL }))!;
    const kuzma = b.cards.find((c) => c.fantraxId === "me0")!;
    expect(kuzma.nbaNews!.map((n) => [n.date, n.kind, n.text])).toEqual([
      ["2026-11-19", "waived", "Kuzma was waived by the Bucks on..."],
      ["2026-10-20", "option-exercised", "The Bucks exercised Kuzma's team..."],
    ]);
    expect(b.cards.find((c) => c.fantraxId === "me1")!.nbaNews).toBeUndefined();
    await close();
  });
});

describe("the bad-news push (Kyle: \"Bad news only\")", () => {
  const data = (rows: Array<{ id: string; name: string; tip: string }>) => ({ tables: [{ rows: [...rows.map((r) => ({ scorer: { scorerId: r.id, name: r.name, icons: [{ typeId: "9", tooltip: r.tip }, { typeId: "1", tooltip: "Hip - Out" }] } })), {}] }] });

  it("pushes a declined option, a waiver or a move overseas once; never good news or old news; a failed push is tried again", async () => {
    const now = new Date("2026-11-22T17:00:00Z");
    const { db, close } = await setup(now);
    const players = newsInRosterData(
      data([
        { id: "a", name: "Nikola Topic", tip: "Nov 21, 2:00 PM: The Thunder declined Topic's fourth-year..." },
        { id: "b", name: "Noa Essengue", tip: "Nov 21, 9:00 AM: The Bulls exercised Essengue's team..." },
        { id: "c", name: "Gary Trent", tip: "Oct 30, 9:00 AM: Trent was waived by the Bucks on..." },
        { id: "d", name: "Kyle Kuzma", tip: "Nov 22, 8:00 AM: Kuzma (ankle) is questionable for..." },
      ]),
    );
    expect(players.map((p) => [p.id, p.notes.length])).toEqual([["a", 1], ["b", 1], ["c", 1], ["d", 1]]);
    const sent: ReminderPush[] = [];
    let fail = true;
    const notify = async (p: ReminderPush) => {
      if (fail) throw new Error("push down");
      sent.push(p);
    };
    // The push fails: nothing pushed, Trent's old waiver marked.
    expect(await nbaNewsPushes(db, { now, players, notify })).toEqual({ pushed: 0, marked: 1, failed: 1 });
    fail = false;
    expect(await nbaNewsPushes(db, { now, players, notify })).toEqual({ pushed: 1, marked: 0, failed: 0 });
    expect(sent).toEqual([{ title: "Hawks: Nikola Topic, real NBA: option declined", body: "Fantrax, Nov 21, 2:00 PM: The Thunder declined Topic's fourth-year...\nHis league contract and its next decision are on the Cap tab.", path: "/l/hawks/cap" }]);
    // The next read shows the same lines: no second push.
    expect(await nbaNewsPushes(db, { now: new Date("2026-11-22T23:00:00Z"), players, notify })).toEqual({ pushed: 0, marked: 0, failed: 0 });
    expect(sent).toHaveLength(1);
    await close();
  });
});

describe("ESPN's headline news, nightly (Kyle: \"Add ESPN nightly\")", () => {
  const overview = JSON.parse(readFileSync(`${root}fixtures/ingest/nba/espn-athlete-overview-5159925.json`, "utf8"));

  it("reads every player in one call, keeps each one's error, pushes Topic's declined option once, and the board shows it", async () => {
    const now = new Date("2026-11-02T17:00:00Z");
    const { db, close } = await setup(now);
    const calls: string[][] = [];
    const fetchJsons = async (urls: string[]) => {
      calls.push(urls);
      return urls.map((url) => (url.includes("/5159925/") ? { url, json: overview } : { url, error: "HTTP 404 from ESPN" }));
    };
    const sent: ReminderPush[] = [];
    const notify = async (p: ReminderPush) => void sent.push(p);
    const players = [
      { id: "me11", name: "Nikola Topic", espnId: "5159925" },
      { id: "me0", name: "Kyle Kuzma", espnId: "3134907" },
      { id: "me12", name: "Zuby Ejiofor" },
    ];
    expect(await readEspnPlayerNews(db, { now, players, fetchJsons, notify })).toEqual({ read: 1, failed: 2, pushed: 1 });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toHaveLength(2);
    expect(sent).toEqual([{ title: "Hawks: Nikola Topic, real NBA: option declined", body: "ESPN, Nov 1, 6:34 PM: Thunder decline option for oft-injured ex-lottery pick Nikola Topic\nHis league contract and its next decision are on the Cap tab.", path: "/l/hawks/cap" }]);
    const [row] = await db.select().from(snapshots).where(eq(snapshots.kind, ESPN_NEWS_KIND));
    const snap = row!.payload as EspnNewsSnapshot;
    expect(snap.players.map((p) => [p.fantraxId, p.items.length])).toEqual([["me11", 12]]);
    expect(snap.errors.map((e) => [e.fantraxId, e.error])).toEqual([["me12", "no ESPN id"], ["me0", "HTTP 404 from ESPN"]]);
    // The next night: no second push.
    await readEspnPlayerNews(db, { now: new Date("2026-11-03T17:00:00Z"), players, fetchJsons, notify });
    expect(sent).toHaveLength(1);
    const b = (await refreshContractBoard(db, { now, ruleset, season: 2027, league: leagueInput(now), fo: FO, calendar: CAL }))!;
    expect(b.cards.find((c) => c.fantraxId === "me11")!.nbaNews).toMatchObject([{ date: "2026-11-01", kind: "option-declined", source: "espn" }]);
    await close();
  });
});

describe("the board in the worker", () => {
  it("prices the league's standard contracts, draws the 2029-30 starter line from every team, and saves the snapshot", async () => {
    const now = new Date("2026-12-18T17:00:00Z");
    const { db, close } = await setup(now);
    const b = (await refreshContractBoard(db, { now, ruleset, season: 2027, league: leagueInput(now), fo: FO, calendar: CAL }))!;
    expect(b.sources).toMatchObject({ valuesFrom: "hawks-league" });
    expect(b.rate!.n).toBeGreaterThanOrEqual(400);
    // $15k a point across the 29 other teams; Kyle's real salaries against these values pull it a little.
    expect(b.rate!.perPoint).toBeGreaterThan(14_000);
    expect(b.rate!.perPoint).toBeLessThan(16_000);
    expect(b.rateNote).toMatch(/not yet checked on a real page/);
    expect(b.starterLine).toMatchObject({ season: "2029-30", rank: 180 });
    expect(b.cards.find((c) => c.name === "Kyle Kuzma")).toMatchObject({ call: "sell-by-deadline", fantraxId: "me0" });
    expect(b.sell).toContain("me0");
    expect(b.deadlines.map((d) => [d.id, d.daysLeft])).toEqual([["final-year-extensions", 14], ["trade-deadline", 28]]);
    const [row] = await db.select().from(snapshots).where(eq(snapshots.kind, "hawks-contracts"));
    expect((row!.payload as ContractsSnapshot).frontOffice.competeSeason).toBe(2030);
    await close();
  });

  it("with fewer teams read than the league has, the starter line says it is partial (audit BUG-131)", async () => {
    const now = new Date("2026-12-18T17:00:00Z");
    const { db, close } = await setup(now);
    const read = Object.fromEntries(Object.entries(l.values).slice(0, 25));
    const b = (await refreshContractBoard(db, { now, ruleset, season: 2027, league: { values: read, myTeamId: MINE, at: now, teams: 30 }, fo: FO, calendar: CAL }))!;
    // Six starters for each of the 25 teams read, and the line carries how many that was of the league's 30.
    expect(b.starterLine).toMatchObject({ season: "2029-30", rank: 150, partial: { read: 25, of: 30 } });
    // Every team read: no mark.
    const full = (await refreshContractBoard(db, { now, ruleset, season: 2027, league: { ...leagueInput(now), teams: 30 }, fo: FO, calendar: CAL }))!;
    expect(full.starterLine).toMatchObject({ rank: 180 });
    expect(full.starterLine!.partial).toBeUndefined();
    await close();
  });

  it("rebuilt from the stored league map (the salary read's refresh), a line from a partial map is still marked (audit BUG-131, BUG-233)", async () => {
    const now = new Date("2026-12-18T17:00:00Z");
    const { db, close } = await setup(now);
    const read = Object.fromEntries(Object.entries(l.values).slice(0, 25));
    const map = Object.keys(read).map((teamId) => ({ teamId, partial: { read: 25, of: 30 } }));
    await saveSnapshot(db, { leagueId: "hawks", source: "fantrax", kind: "hawks-league", periodKey: "2026-12-18", fetchedAt: now, payload: { myTeamId: MINE, values: read, map } });
    const b = (await refreshContractBoard(db, { now, ruleset, season: 2027, fo: FO, calendar: CAL }))!;
    expect(b.sources.valuesFrom).toBe("hawks-league");
    expect(b.starterLine).toMatchObject({ rank: 150, partial: { read: 25, of: 30 } });
    // A whole map in store: no mark.
    await saveSnapshot(db, { leagueId: "hawks", source: "fantrax", kind: "hawks-league", periodKey: "2026-12-19", fetchedAt: new Date(now.getTime() + 60_000), payload: { myTeamId: MINE, values: l.values, map: Object.keys(l.values).map((teamId) => ({ teamId })) } });
    const full = (await refreshContractBoard(db, { now: new Date(now.getTime() + 60_000), ruleset, season: 2027, fo: FO, calendar: CAL }))!;
    expect(full.starterLine).toMatchObject({ rank: 180 });
    expect(full.starterLine!.partial).toBeUndefined();
    await close();
  });

  it("from the cap tables (each contract's kind known): the rate leaves rookie-scale deals out, kept pages read again", async () => {
    const now = new Date("2026-12-18T17:00:00Z");
    const { db, close } = await setup(now);
    // Every team's last player on a rookie-scale deal (a QO year) at $40M: in the fit, it would pull the rate far off.
    const tables = league().rosters.teams.map((t, i) => {
      const contracts: FodsContract[] = t.contracts.map((c, j) => (j === 14 ? { ...c, salary: 40_000_000, years: [{ season: "2026-27", salary: 40_000_000 }, { season: "2027-28", salary: 40_000_000, kind: "qualifying-offer" }] } : c));
      return { name: t.name, teamId: `fods-team-${i}`, at: now.toISOString(), page: { team: t.name, seasons: ["2026-27", "2027-28"], space: {}, tradeRestrictions: [], capacity: {}, units: [{ code: "MAIN", title: "Main Roster", unit: "active" as const, contracts }], picks: [], check: { contracts: 15, listed: 0, ok: true, problems: [] } } };
    });
    await saveSnapshot(db, { leagueId: "hawks", source: "fods", kind: "fods-cap-tables", periodKey: "2026-12-18", fetchedAt: now, payload: { teams: tables, loaded: 29, of: 29, verified: true } });
    const b = (await refreshContractBoard(db, { now, ruleset, season: 2027, league: leagueInput(now), fo: FO, calendar: CAL }))!;
    expect(b.rate!.perPoint).toBeGreaterThan(14_000);
    expect(b.rate!.perPoint).toBeLessThan(16_000);
    // 14 standard contracts on each of the 29 tables (the rookie deal left out), and Kyle's own standard ones.
    expect(b.rate!.n).toBeGreaterThanOrEqual(29 * 14);
    expect(b.rate!.n).toBeLessThan(29 * 15);
    expect(b.rateNote).toMatch(/standard contracts across 29 teams' cap tables \(FODS, read 2026-12-18; each cell cut down to the \$0\.1M\)/);
    expect(b.sources.capTablesAt).toBe(now.toISOString());
    await close();
  });

  it("from FODS's League Index cards (one season, no contract type): no rate, saying why; the starter line still drawn", async () => {
    const now = new Date("2026-12-18T17:00:00Z");
    const { db, close } = await setup(now);
    await saveSnapshot(db, { leagueId: "hawks", source: "fods", kind: "fods-rosters", periodKey: "2026-12-18", fetchedAt: new Date(now.getTime() + 1000), payload: { verified: true, page: { ...league().rosters, verified: true, layout: "cards", season: "2026-27" } } });
    const b = (await refreshContractBoard(db, { now, ruleset, season: 2027, league: leagueInput(now), fo: FO }))!;
    expect(b.rate).toBeUndefined();
    expect(b.rateNote).toMatch(/this season only, without the contract type/);
    expect(b.starterLine).toMatchObject({ season: "2029-30", rank: 180 });
    await close();
  });

  it("without the league map or the Rosters page: no line and no rate, each saying why; no FODS read: no board", async () => {
    const now = new Date("2026-12-18T17:00:00Z");
    const { db, close } = await setup(now);
    await saveSnapshot(db, { leagueId: "hawks", source: "fods", kind: "fods-rosters", periodKey: "2026-12-18", fetchedAt: new Date(now.getTime() + 1000), payload: { verified: false, error: "FODS asked for a sign-in" } });
    const b = (await refreshContractBoard(db, { now, ruleset, season: 2027, fo: FO }))!;
    expect(b.starterNote).toMatch(/nightly league map/);
    expect(b.rateNote).toMatch(/Rosters page has not been read \(FODS asked for a sign-in\)/);
    expect(b.cards.every((c) => c.call === "unknown" || c.call === "two-way")).toBe(true);
    await close();
    const empty = await openMemoryDb();
    expect(await refreshContractBoard(empty.db, { now, ruleset, season: 2027, fo: FO })).toBeUndefined();
    await empty.close();
  });

  it("this season's pace is rest-of-season points per remaining team game × 82", () => {
    expect(seasonPace({ gamesRemaining: 41, ros: 900, perGame: 30, pPlay: 0.5 })).toBeCloseTo(1800, 9);
    expect(seasonPace({ gamesRemaining: 0, ros: 0, perGame: 20, pPlay: 0.5 })).toBe(820);
    expect(boardValues(l.values[MINE]!).find((v) => v.name === "Kyle Kuzma")!.seasons).toEqual(MY_VALUES["Kyle Kuzma"]);
  });
});

/**
 * The reminder mechanics (14 and 3 days out, expiry, retries) are tested on a fixed calendar: the extension deadline
 * Jan 1 and a trade deadline Jan 15 (the live file has Dec 31 for the extensions since Kyle's Dec 6 2026). The live file had moved the working trade deadline to Fantrax's Dec 31 (audit
 * BUG-081) until the commissioner's announcement of Dec 1 2026 put it back at Jan 15; the test after this block checks
 * the live file.
 */
const CAL = parseHawksCalendar({
  season: "2026-27",
  dates: [
    { id: "final-year-extensions", date: "2027-01-01", title: "Extensions", source: { source: "cba-2026-27", locator: "Pg. 11" } },
    { id: "trade-deadline", date: "2027-01-15", title: "Trade deadline", source: { source: "cba-2026-27", locator: "Pg. 10" } },
  ],
  undated: [],
});

describe("the live calendar's deadlines (trade Jan 15, the commissioner's Dec 1 2026; extensions Dec 31, Kyle's Dec 6 2026)", () => {
  it("is Jan 15 for the sells and Dec 31 for the extensions: each reminded 14 days before it", async () => {
    const dec17 = new Date("2026-12-17T17:00:00Z");
    const { db, close } = await setup(dec17);
    const b = (await refreshContractBoard(db, { now: dec17, ruleset, season: 2027, league: leagueInput(dec17), fo: FO }))!;
    expect(b.deadlines.map((d) => [d.id, d.date, d.daysLeft])).toEqual([["final-year-extensions", "2026-12-31", 14], ["trade-deadline", "2027-01-15", 29]]);
    expect(b.deadlines[0]!.items[0]!.text).toMatch(/ by Dec 31 \(/);
    expect(b.deadlines[1]!.items[0]!.text).toMatch(/ by Jan 15 \(/);
    const pushes: ReminderPush[] = [];
    await contractReminders(db, { now: dec17, notify: async (p) => void pushes.push(p) });
    expect(pushes.map((p) => p.title)).toEqual(["Hawks: the extension deadline is Dec 31 (in 14 days)"]);
    await close();
  });
});

describe("the reminders: push + to-do, 14 and 3 days before", () => {
  it("14 days out: one by-hand row per decision and one push; nothing twice; 3 days out: one push for the open ones; after: expired", async () => {
    const dec18 = new Date("2026-12-18T17:00:00Z"); // 9 AM PT
    const { db, close } = await setup(dec18);
    await refreshContractBoard(db, { now: dec18, ruleset, season: 2027, league: leagueInput(dec18), fo: FO, calendar: CAL });
    const pushes: ReminderPush[] = [];
    const notify = async (p: ReminderPush) => void pushes.push(p);

    const r1 = await contractReminders(db, { now: dec18, notify });
    expect(r1).toMatchObject({ created: 5, pushes: 1 });
    expect(pushes[0]!.title).toBe("Hawks: the extension deadline is Jan 1 (in 14 days)");
    expect(pushes[0]!.body).toContain("Extend Grant Williams by Jan 1");
    expect(pushes[0]!.path).toBe("/l/hawks/cap");
    const rows = await db.select().from(actions).where(eq(actions.type, "contract"));
    expect(rows.every((r) => r.status === "alerted" && r.periodKey === "2027-2027-01-01")).toBe(true);
    expect((rows[0]!.explanation as { todo: string }).todo).toMatch(/post it on WordPress/);

    // Again the same day (three plan runs a day): nothing new.
    expect(await contractReminders(db, { now: new Date("2026-12-18T23:00:00Z"), notify })).toMatchObject({ created: 0, pushes: 0 });

    // Kyle settles one; Dec 29 the 3-day push lists the other four, once.
    const williams = rows.find((r) => (r.explanation as { name: string }).name === "Grant Williams")!;
    await applyDecision(db, { actionIds: [williams.id], decision: "done", actor: "kyle:site" });
    const dec29 = new Date("2026-12-29T17:00:00Z");
    expect(await contractReminders(db, { now: dec29, notify })).toMatchObject({ created: 0, pushes: 1 });
    expect(pushes[1]!.title).toBe("Hawks: the extension deadline is Jan 1 (in 3 days)");
    expect(pushes[1]!.body.split("\n").filter((x) => x.includes("no extension"))).toHaveLength(4);
    expect(pushes[1]!.body).not.toContain("Grant Williams");
    expect(await contractReminders(db, { now: dec29, notify })).toMatchObject({ pushes: 0 });
    const notes = await db.select().from(actionEvents).where(eq(actionEvents.note, "3-day reminder"));
    expect(notes).toHaveLength(4);

    // Jan 2: the four still open expire; the trade deadline (Jan 15, 13 days) starts its own rows and push.
    const jan2 = new Date("2027-01-02T17:00:00Z");
    const r3 = await contractReminders(db, { now: jan2, notify });
    expect(r3).toMatchObject({ expired: 4, pushes: 1 });
    expect(pushes[2]!.title).toBe("Hawks: the trade deadline is Jan 15 (in 13 days)");
    const trade = await db.select().from(actions).where(and(eq(actions.type, "contract"), eq(actions.periodKey, "2027-2027-01-15")));
    expect(trade.length).toBe(r3.created);
    await close();
  });

  it("a passed deadline's rows expire even with no board on record or both switches off (audit BUG-018 of Dec 27)", async () => {
    const dec18 = new Date("2026-12-18T17:00:00Z");
    const { db, close } = await setup(dec18);
    await refreshContractBoard(db, { now: dec18, ruleset, season: 2027, league: leagueInput(dec18), fo: FO, calendar: CAL });
    expect(await contractReminders(db, { now: dec18, notify: async () => {} })).toMatchObject({ created: 5 });
    // The board's snapshot is gone (pruned, or never rebuilt): Jan 2 still closes the Jan 1 rows.
    await db.delete(snapshots).where(eq(snapshots.kind, "hawks-contracts"));
    expect(await contractReminders(db, { now: new Date("2027-01-02T17:00:00Z"), notify: async () => {} })).toMatchObject({ expired: 5, created: 0, pushes: 0 });
    expect((await db.select().from(actions).where(eq(actions.type, "contract"))).every((r) => r.status === "expired")).toBe(true);
    await close();
  });

  it("first seen inside 3 days: one push, not two; a player gone from the list has his row cancelled", async () => {
    const dec30 = new Date("2026-12-30T17:00:00Z");
    const { db, close } = await setup(dec30);
    await refreshContractBoard(db, { now: dec30, ruleset, season: 2027, league: leagueInput(dec30), fo: FO, calendar: CAL });
    const pushes: ReminderPush[] = [];
    const notify = async (p: ReminderPush) => void pushes.push(p);
    expect(await contractReminders(db, { now: dec30, notify })).toMatchObject({ created: 5, pushes: 1 });
    expect(await contractReminders(db, { now: new Date("2026-12-31T17:00:00Z"), notify })).toMatchObject({ pushes: 0 });
    // Kuzma traded: the next salary read has no Kuzma; his row leaves the to-do.
    const dec31 = new Date("2026-12-31T18:00:00Z");
    await saveFods(db, dec31, { withoutKuzma: true });
    await refreshContractBoard(db, { now: dec31, ruleset, season: 2027, league: leagueInput(dec31), fo: FO, calendar: CAL });
    expect(await contractReminders(db, { now: dec31, notify })).toMatchObject({ cancelled: 1, pushes: 0 });
    await close();
  });

  it("a reminder the board cancelled comes back with its card; one Kyle skipped or marked done never does (audit BUG-166)", async () => {
    const dec30 = new Date("2026-12-30T17:00:00Z");
    const { db, close } = await setup(dec30);
    await refreshContractBoard(db, { now: dec30, ruleset, season: 2027, league: leagueInput(dec30), fo: FO, calendar: CAL });
    const pushes: ReminderPush[] = [];
    const notify = async (p: ReminderPush) => void pushes.push(p);
    expect(await contractReminders(db, { now: dec30, notify })).toMatchObject({ created: 5, pushes: 1 });
    const kuzmaRows = async () => (await db.select().from(actions).where(eq(actions.type, "contract"))).filter((a) => (a.explanation as { name?: string }).name === "Kyle Kuzma");
    // One night off the list (here: off the salary read), his row is cancelled by the board.
    const dec31 = new Date("2026-12-31T05:00:00Z");
    await saveFods(db, dec31, { withoutKuzma: true });
    await refreshContractBoard(db, { now: dec31, ruleset, season: 2027, league: leagueInput(dec31), fo: FO, calendar: CAL });
    expect(await contractReminders(db, { now: dec31, notify })).toMatchObject({ cancelled: 1, created: 0 });
    // The next night he is back: a new row on the to-do, pushed as a new one.
    const back = new Date("2026-12-31T17:00:00Z");
    await saveFods(db, back);
    await refreshContractBoard(db, { now: back, ruleset, season: 2027, league: leagueInput(back), fo: FO, calendar: CAL });
    expect(await contractReminders(db, { now: back, notify })).toMatchObject({ created: 1, pushes: 1 });
    expect((await kuzmaRows()).map((a) => a.status).sort()).toEqual(["alerted", "cancelled"]);
    expect(pushes.at(-1)!.body).toContain("Kuzma");
    // Kyle skips it: gone for good, whatever the board says the next nights.
    const open = (await kuzmaRows()).find((a) => a.status === "alerted")!;
    await applyDecision(db, { actionIds: [open.id], decision: "reject", actor: "kyle:site" });
    const jan1 = new Date("2027-01-01T05:00:00Z");
    await saveFods(db, jan1, { withoutKuzma: true });
    await refreshContractBoard(db, { now: jan1, ruleset, season: 2027, league: leagueInput(jan1), fo: FO, calendar: CAL });
    await contractReminders(db, { now: jan1, notify });
    const jan1b = new Date("2027-01-01T06:00:00Z");
    await saveFods(db, jan1b);
    await refreshContractBoard(db, { now: jan1b, ruleset, season: 2027, league: leagueInput(jan1b), fo: FO, calendar: CAL });
    expect(await contractReminders(db, { now: jan1b, notify })).toMatchObject({ created: 0 });
    expect((await kuzmaRows()).map((a) => a.status).sort()).toEqual(["cancelled", "cancelled"]);
    await close();
  });

  it("a push that fails is noted nothing and goes out at the next run, the first and the 3-day one alike (audit BUG-059)", async () => {
    const dec18 = new Date("2026-12-18T17:00:00Z");
    const { db, close } = await setup(dec18);
    await refreshContractBoard(db, { now: dec18, ruleset, season: 2027, league: leagueInput(dec18), fo: FO, calendar: CAL });
    const pushes: ReminderPush[] = [];
    let down = true;
    const notify = async (p: ReminderPush) => {
      if (down) throw new Error("every push channel failed");
      pushes.push(p);
    };
    // The rows go on the to-do; the push fails and is counted, not noted.
    expect(await contractReminders(db, { now: dec18, notify })).toMatchObject({ created: 5, pushes: 0, failed: 1, errors: ["final-year-extensions: every push channel failed"] });
    // The 3 PM run: the same first push, now delivered, once.
    down = false;
    expect(await contractReminders(db, { now: new Date("2026-12-18T23:00:00Z"), notify })).toMatchObject({ created: 0, pushes: 1, failed: 0 });
    expect(pushes[0]!.title).toBe("Hawks: the extension deadline is Jan 1 (in 14 days)");
    expect(pushes[0]!.body).toContain("On your to-do");
    expect(await contractReminders(db, { now: new Date("2026-12-19T17:00:00Z"), notify })).toMatchObject({ pushes: 0 });
    // Dec 29: the 3-day push fails, then goes out at the next run, once.
    down = true;
    const dec29 = new Date("2026-12-29T17:00:00Z");
    expect(await contractReminders(db, { now: dec29, notify })).toMatchObject({ pushes: 0, failed: 1 });
    expect(await db.select().from(actionEvents).where(eq(actionEvents.note, "3-day reminder"))).toHaveLength(0);
    down = false;
    expect(await contractReminders(db, { now: new Date("2026-12-29T23:00:00Z"), notify })).toMatchObject({ pushes: 1 });
    expect(pushes[1]!.body).toContain("Still open on your to-do");
    expect(await contractReminders(db, { now: new Date("2026-12-30T17:00:00Z"), notify })).toMatchObject({ pushes: 0 });
    await close();
  });

  it("a board without dynasty inputs (season 0) keys nothing on season 0; old 0-keyed rows are cancelled or expire (audit BUG-020)", async () => {
    const dec18 = new Date("2026-12-18T17:00:00Z");
    const { db, close } = await setup(dec18);
    // Tonight's map with no dynasty inputs for my team: season 0 and no later values. The board still counts 2027.
    const noDynasty = { ...l.values, [MINE]: { ...l.values[MINE]!, dynasty: { currentSeason: 0, values: [] } } };
    const snap = (await refreshContractBoard(db, { now: dec18, ruleset, season: 2027, league: { values: noDynasty, myTeamId: MINE, at: dec18 }, fo: FO, calendar: CAL }))!;
    expect(snap.currentSeason).toBe(2027);
    // A board saved before the fix said 0; a reminder row was keyed on it.
    await saveSnapshot(db, { leagueId: "hawks", source: "fods", kind: "hawks-contracts", periodKey: snap.date, fetchedAt: new Date("2026-12-18T17:01:00Z"), payload: { ...snap, currentSeason: 0 } });
    const item = snap.deadlines.find((d) => d.id === "final-year-extensions")!.items[0]!;
    const old = await recordIntent(db, { leagueId: "hawks", period: { season: 0, date: "2027-01-01" }, type: "contract", payload: { deadline: "final-year-extensions", player: item.cardId }, actor: "operations:contracts", explanation: { summary: item.text } });
    await transition(db, { actionId: old.action.id, from: "proposed", to: "alerted", actor: "operations:contracts" });
    const stray = await recordIntent(db, { leagueId: "hawks", period: { season: 0, date: "2026-12-20" }, type: "contract", payload: { deadline: "some-old-deadline", player: "x" }, actor: "operations:contracts" });
    await transition(db, { actionId: stray.action.id, from: "proposed", to: "alerted", actor: "operations:contracts" });
    const pushes: ReminderPush[] = [];
    const r = await contractReminders(db, { now: dec18, notify: async (p) => void pushes.push(p) });
    expect(r).toMatchObject({ created: 5, pushes: 1, cancelled: 1 });
    const rows = await db.select().from(actions).where(eq(actions.type, "contract"));
    expect(rows.filter((x) => x.status === "alerted").map((x) => x.periodKey).sort()).toEqual(["0-2026-12-20", ...Array(5).fill("2027-2027-01-01")]);
    expect(rows.find((x) => x.id === old.action.id)!.status).toBe("cancelled");
    // A 0-keyed row of a passed deadline expires like any other.
    expect(await contractReminders(db, { now: new Date("2026-12-21T17:00:00Z"), notify: async () => undefined })).toMatchObject({ expired: 1 });
    expect((await db.select().from(actions).where(eq(actions.id, stray.action.id)))[0]!.status).toBe("expired");
    expect(knownSeason(0)).toBeUndefined();
    expect(knownSeason(2027)).toBe(2027);
    expect(nbaSeasonOfDay("2026-11-02")).toBe(2027);
    expect(nbaSeasonOfDay("2027-03-01")).toBe(2027);
    await close();
  });
});

describe("Kyle's trade rules (Oct 31 2026, front-office.json trades)", () => {
  it("are read with the weights one per season, and ride on the plan's dynasty window beside today's decay", () => {
    const fo = frontOfficeConfig();
    expect(fo.trades).toMatchObject({ weights: [0.5, 0.7, 0.9, 1, 1], untouchable: ["Darryn Peterson", "Zuby Ejiofor"], withhold: { maxShare: 0.5, flag: "ask-commissioner" }, maxPerSide: 3 });
    expect(fo.trades!.delivery.digest).toEqual({ day: "monday", hourPt: 9, perGroup: 3 });
    // Agents' quotes (build C, Dec 3 2026: "Tell a chat"): checked as they load; none on record yet.
    expect(fo.quotes).toEqual([]);
    expect(tradeWindow({ seasons: 5, decay: 0.9 })).toEqual({ seasons: 5, decay: 0.9, weights: [0.5, 0.7, 0.9, 1, 1] });
    expect(() => tradeWindow({ seasons: 4, decay: 0.9 })).toThrow(/5 seasons, the dynasty window 4/);
  });

  it("refuse weights that do not fit the window, or withholding beyond the CBA's half", () => {
    const ok = JSON.parse(readFileSync(root + "leagues/hawks/front-office.json", "utf8")).trades;
    expect(() => parseTradeRules({ ...ok, weights: [1, 1, 1] }, 5)).toThrow(/5 numbers between 0 and 1/);
    expect(() => parseTradeRules({ ...ok, weights: [0.5, 0.7, 0.9, 1, 1.2] }, 5)).toThrow(/between 0 and 1/);
    expect(() => parseTradeRules({ ...ok, withhold: { maxShare: 0.6, flag: "ask-commissioner" } }, 5)).toThrow(/at most 0\.5/);
    expect(parseTradeRules(undefined, 5)).toBeUndefined();
  });
});

describe("every contract in the league, graded (Kyle, Nov 30 2026: \"League contracts page\")", () => {
  const capTables = (now: Date) =>
    league().rosters.teams.map((t, i) => ({
      name: t.name,
      teamId: `fods-team-${i}`,
      at: now.toISOString(),
      page: { team: t.name, seasons: ["2026-27", "2027-28"], space: {}, tradeRestrictions: [], capacity: {}, units: [{ code: "MAIN", title: "Main Roster", unit: "active" as const, contracts: t.contracts }], picks: [], deadMoney: i === 0 ? [{ name: "Old Deal", years: [{ season: "2026-27", salary: 3_000_000 }] }] : [] },
    }));

  it("is saved beside the board from the cap tables, with the board's rate and line", async () => {
    const now = new Date("2026-12-18T17:00:00Z");
    const { db, close } = await setup(now);
    await saveSnapshot(db, { leagueId: "hawks", source: "fods", kind: "fods-cap-tables", periodKey: "2026-12-18", fetchedAt: now, payload: { teams: capTables(now), loaded: 29, of: 29, verified: true } });
    const b = (await refreshContractBoard(db, { now, ruleset, season: 2027, league: leagueInput(now), fo: FO, calendar: CAL }))!;
    const [row] = await db.select().from(snapshots).where(eq(snapshots.kind, LEAGUE_CONTRACTS_KIND));
    const lc = row!.payload as LeagueContractsSnapshot;
    expect(lc.sources).toMatchObject({ teams: 29, of: 29 });
    expect(lc.rate).toEqual(b.rate);
    expect(lc.starterLine).toEqual({ season: "2029-30", value: b.starterLine!.value });
    expect(lc.totals.contracts).toBe(29 * 15);
    // Every contract matched its team's player and was graded.
    expect(lc.rows.every((r) => r.values && r.grade)).toBe(true);
    expect(lc.teams[0]!.deadThisSeason).toBe(3_000_000);
    await close();
  });

  it("is not saved without enough cap tables that check out", async () => {
    const now = new Date("2026-12-18T17:00:00Z");
    const { db, close } = await setup(now);
    const few = capTables(now).map((t, i) => (i < 12 ? t : { ...t, page: undefined, error: "no roster units" }));
    await saveSnapshot(db, { leagueId: "hawks", source: "fods", kind: "fods-cap-tables", periodKey: "2026-12-18", fetchedAt: now, payload: { teams: few, loaded: 29, of: 29, verified: false } });
    await refreshContractBoard(db, { now, ruleset, season: 2027, league: leagueInput(now), fo: FO, calendar: CAL });
    expect(await db.select().from(snapshots).where(eq(snapshots.kind, LEAGUE_CONTRACTS_KIND))).toEqual([]);
    await close();
  });
});
