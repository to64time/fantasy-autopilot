/**
 * The 2027 offseason plan in the worker, on an in-memory database: Kyle's real My Team page and contracts board, a
 * league map with his picks and the standings, and two cap tables (the Hawks' real one of Nov 21 2026, a rival's with a
 * free agent). Reads only snapshots; nothing is sent to any league site.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type FodsCapPage, parseCapTablePage, parseMyTeamPage, withCapTableContracts } from "@fa/connector-fods";
import { leagues, snapshots } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { saveSnapshot } from "@fa/ingest";
import { and, eq } from "drizzle-orm";
import { hawksConfig } from "../src/lib/hawks";
import { type TeamValuesLike, refreshContractBoard } from "../src/lib/hawks-contracts";
import { type HawksOffseasonSnapshot, OFFSEASON_KIND, refreshOffseasonPlan } from "../src/lib/hawks-offseason";

const root = new URL("../../../", import.meta.url).pathname;
const page = parseMyTeamPage(readFileSync(root + "fixtures/hawks/fods/my-team-2026-10-20.html", "utf8"));
const hawksTable = parseCapTablePage(readFileSync(root + "fixtures/hawks/fods/cap-table-hawks-2026-11-21.html", "utf8"));
const MINE = "ey8ec4urmo1jpsti";
const { ruleset } = hawksConfig();
const now = new Date("2026-12-01T18:00:00Z");

const MY_VALUES: Record<string, number[]> = {
  "Kyle Kuzma": [1700, 1500, 1300, 1100, 900],
  "Isaiah Jackson": [1500, 1600, 1700, 1750, 1750],
  "Darryn Peterson": [1400, 1800, 2200, 2500, 2700],
  "Nikola Topic": [800, 1100, 1300, 1500, 1600],
  "Noa Essengue": [300, 600, 900, 1200, 1500],
};

function teamValues(teamId: string, teamName: string, players: Array<{ id: string; name: string; seasons: number[] }>): TeamValuesLike {
  return {
    teamId,
    teamName,
    players: players.map((p) => ({ id: p.id, name: p.name })),
    ros: players.map((p) => ({ id: p.id, name: p.name, gamesRemaining: 41, perGame: p.seasons[0]! / 82, pPlay: 1, ros: (p.seasons[0]! * 41) / 82 })),
    dynasty: { currentSeason: 2027, values: players.map((p) => ({ id: p.id, name: p.name, age: 26, later: p.seasons.slice(1), flags: [] })) },
  };
}

/** A rival's cap table: one UFA next summer (a cap hold), one under contract. */
const bostonTable: FodsCapPage = {
  team: "Boston Celtics",
  seasons: ["2026-27", "2027-28"],
  space: {},
  tradeRestrictions: [],
  capacity: {},
  picks: [],
  units: [
    {
      code: "MAIN",
      title: "Main Roster",
      unit: "active",
      contracts: [
        { id: "b1", name: "Rival Star", tags: [], unit: "active", salary: 28_000_000, years: [{ season: "2026-27", salary: 28_000_000 }, { season: "2027-28", salary: 28_000_000, kind: "cap-hold" }] },
        { id: "b2", name: "Rival Signed", tags: [], unit: "active", salary: 9_000_000, years: [{ season: "2026-27", salary: 9_000_000 }, { season: "2027-28", salary: 9_000_000 }] },
      ],
    },
  ],
  check: { contracts: 2, listed: 37_000_000, ok: true, problems: [] },
};

async function setup() {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values([{ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" }]);
  const values: Record<string, TeamValuesLike> = {
    [MINE]: teamValues(MINE, "Atlanta Hawks", Object.entries(MY_VALUES).map(([name, seasons], i) => ({ id: `me${i}`, name, seasons }))),
    bos: teamValues("bos", "Boston Celtics", [{ id: "b1", name: "Rival Star", seasons: [1900, 1850, 1700, 1500, 1300] }, { id: "b2", name: "Rival Signed", seasons: [900, 900, 900, 900, 900] }]),
  };
  await saveSnapshot(h.db, { leagueId: "hawks", source: "fods", kind: "fods-my-team", periodKey: "2026-12-01", fetchedAt: now, payload: { page, ruleset } });
  await saveSnapshot(h.db, {
    leagueId: "hawks",
    source: "fantrax",
    kind: "hawks-league",
    periodKey: "2026-12-01",
    fetchedAt: now,
    payload: {
      myTeamId: MINE,
      values,
      map: [
        { teamId: MINE, name: "Atlanta Hawks", picks: { list: [{ year: 2027, round: 1, from: "ATL", fromTeamId: MINE }, { year: 2027, round: 1, from: "BOS", fromTeamId: "bos" }, { year: 2027, round: 2, from: "ATL", fromTeamId: MINE }, { year: 2028, round: 1, from: "ATL", fromTeamId: MINE }] } },
        { teamId: "bos", name: "Boston Celtics" },
      ],
      standings: [{ teamId: "bos", rank: 2 }, { teamId: MINE, rank: 24 }],
    },
  });
  await saveSnapshot(h.db, { leagueId: "hawks", source: "fods", kind: "fods-cap-tables", periodKey: "2026-11-21", fetchedAt: new Date("2026-11-22T02:48:00Z"), payload: { teams: [{ name: "Atlanta Hawks", teamId: "atl", page: hawksTable }, { name: "Boston Celtics", teamId: "bos", page: bostonTable }], loaded: 2, of: 2, verified: true } });
  await refreshContractBoard(h.db, { now, ruleset, season: 2027 });
  return h;
}

describe("the offseason plan in the worker", () => {
  it("builds it from the newest board, map, My Team and cap tables, and saves it", async () => {
    const { db, close } = await setup();
    const plan = (await refreshOffseasonPlan(db, { now, ruleset }))!;
    expect(plan.season).toBe("2027-28");
    expect(plan.rows.length + plan.gLeague.length).toBe(17);
    // Kyle's Nov 22 choices (front-office.json offseason.decided) stand.
    expect(plan.rows.find((r) => r.name === "Nikola Topic")).toMatchObject({ action: "decline", decided: true, cost: 0 });
    expect(plan.gLeague.find((r) => r.name === "Noa Essengue")).toMatchObject({ action: "exercise", decided: true });
    // The 2027 picks only, slotted worst first by the original team's rank (the league's size: the worst rank, 24).
    expect(plan.picks.map((p) => [p.round, p.from, p.fromRank, p.slot])).toEqual([[1, "ATL", 24, 1], [1, "BOS", 2, 23], [2, "ATL", 24, 25]]);
    // The free-agent class: the rival's UFA, never a Hawk.
    expect(plan.freeAgents.map((f) => [f.name, f.team, f.status])).toEqual([["Rival Star", "Boston Celtics", "UFA"]]);
    expect(plan.teamsRead).toBe(1);
    expect(plan.scenarios.map((s) => s.id)).toEqual(["books", "plan", "most-room"]);
    expect(plan.sources.capTablesAt).toBe("2026-11-22T02:48:00.000Z");
    const rows = await db.select().from(snapshots).where(and(eq(snapshots.leagueId, "hawks"), eq(snapshots.kind, OFFSEASON_KIND)));
    expect(rows).toHaveLength(1);
    expect((rows[0]!.payload as HawksOffseasonSnapshot).summary).toMatch(/^2027 offseason \(the plan\)/);
    await close();
  });

  it("with the cap table standing in for My Team, the books take FODS's own exact total and the notes say the cut (audit BUG-221)", async () => {
    const { db, close } = await setup();
    // Sunday's case: My Team did not check out and the Hawks' cap table stood in (every cell cut to the $0.1M).
    const standIn = withCapTableContracts(parseMyTeamPage(readFileSync(root + "fixtures/hawks/fods/my-team-2026-10-20-cut-short.html", "utf8")), hawksTable);
    const later = new Date("2026-12-02T18:00:00Z");
    await saveSnapshot(db, { leagueId: "hawks", source: "fods", kind: "fods-my-team", periodKey: "2026-12-02", fetchedAt: later, payload: { page: standIn, ruleset, from: "cap-table", problem: "1 row of 13" } });
    await refreshContractBoard(db, { now: later, ruleset, season: 2027 });
    const plan = (await refreshOffseasonPlan(db, { now: later, ruleset }))!;
    expect(plan.scenarios.find((s) => s.id === "books")!.beforePicks).toBe(206_235_374);
    expect(plan.notes.join(" ")).toMatch(/cap table's .*cut down to the \$0\.1M: the books take FODS's own 2027-28 total/);
    await close();
  });

  it("says when the free-agent class comes from fewer teams than the league has (audit BUG-233)", async () => {
    const { db, close } = await setup();
    const plan = (await refreshOffseasonPlan(db, { now, ruleset }))!;
    // 24 teams by the standings; one other team has both a cap table and values (the league map has 2 teams' values).
    expect(plan.notes.join(" ")).toMatch(/The free-agent class is from 1 of the 23 other teams \(cap tables for 1, the league map's values for 1\): a partial class/);
    await close();
  });

  it("slots each pick by the draft board when it has one (the finish odds and the lottery), else by today's standings", async () => {
    const { db, close } = await setup();
    await saveSnapshot(db, { leagueId: "hawks", source: "planner:hawks", kind: "hawks-finish-odds", periodKey: "2026-12-01", fetchedAt: now, payload: { board: { picks: [{ year: 2027, round: 1, from: "ATL", expectedSlot: 4.6, likelySlot: 3, range: [1, 9], salary: 9_900_000, byYear: [1000, 1100, 1200, 1200], dist: [] }] } } });
    const plan = (await refreshOffseasonPlan(db, { now, ruleset }))!;
    const atl = plan.picks.find((p) => p.round === 1 && p.from === "ATL")!;
    expect(atl).toMatchObject({ slot: 5, expectedSlot: 4.6, range: [1, 9] });
    expect(atl.salary[0]).toBe(9_900_000);
    expect(atl.note).toMatch(/expected slot 4.6 on the draft board/);
    expect(plan.picks.find((p) => p.round === 1 && p.from === "BOS")).toMatchObject({ slot: 23 });
    await close();
  });

  it("needs a contracts board", async () => {
    const h = await openMemoryDb();
    await h.db.insert(leagues).values([{ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" }]);
    expect(await refreshOffseasonPlan(h.db, { now, ruleset })).toBeUndefined();
    await h.close();
  });
});
