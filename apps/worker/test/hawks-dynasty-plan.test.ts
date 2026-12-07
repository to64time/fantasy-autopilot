/**
 * The living dynasty plan in the worker (docs/DYNASTY-PLAN.md), on the offseason plan's in-memory setup: Kyle's real My
 * Team page and contracts board, a league map with his picks. Reads only snapshots; nothing is sent to any league site.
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
import { DYNASTY_PLAN_KIND } from "@fa/planner/nba-dynasty-plan";
import { refreshDynastyPlan } from "../src/lib/hawks-dynasty-plan";
import { refreshOffseasonPlan } from "../src/lib/hawks-offseason";

const root = new URL("../../../", import.meta.url).pathname;
const page = parseMyTeamPage(readFileSync(root + "fixtures/hawks/fods/my-team-2026-10-20.html", "utf8"));
const hawksTable = parseCapTablePage(readFileSync(root + "fixtures/hawks/fods/cap-table-hawks-2026-11-21.html", "utf8"));
const MINE = "ey8ec4urmo1jpsti";
const { ruleset, dynastyFit } = hawksConfig();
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

describe("the dynasty plan in the worker", () => {
  it("builds it from the newest snapshots, saves it, and logs what a move changed", async () => {
    const { db, close } = await setup();
    await refreshOffseasonPlan(db, { now, ruleset });
    const plan = (await refreshDynastyPlan(db, { now, ruleset, dynastyFit }))!;
    expect(plan.competeSeason).toBe("2029-30");
    expect(plan.seasons.map((s) => s.phase)).toEqual(["tank", "build", "consolidate", "compete", "compete"]);
    expect(plan.picks.map((p) => [p.year, p.firsts])).toEqual([[2027, ["ATL", "BOS"]], [2028, ["ATL"]]]);
    // Peterson is untouchable (front-office.json) and leads the core.
    expect(plan.core[0]).toMatchObject({ name: "Darryn Peterson", untouchable: true });
    expect(plan.seasons[1]!.payroll).toBeGreaterThan(0);
    expect(plan.log).toEqual([]);
    // A trade brings a 2028 first: the next build logs it.
    const later = new Date("2026-12-02T18:00:00Z");
    const [row] = await db.select().from(snapshots).where(and(eq(snapshots.leagueId, "hawks"), eq(snapshots.kind, "hawks-league")));
    const league = row!.payload as { map: Array<{ teamId: string; picks?: { list: unknown[] } }> };
    league.map[0]!.picks!.list.push({ year: 2028, round: 1, from: "BOS", fromTeamId: "bos" });
    await saveSnapshot(db, { leagueId: "hawks", source: "fantrax", kind: "hawks-league", periodKey: "2026-12-02", fetchedAt: later, payload: league });
    const next = (await refreshDynastyPlan(db, { now: later, ruleset, dynastyFit }))!;
    expect(next.log[0]!.lines).toContain("Picks in: 2028 BOS 1st.");
    const rows = await db.select().from(snapshots).where(and(eq(snapshots.leagueId, "hawks"), eq(snapshots.kind, DYNASTY_PLAN_KIND)));
    expect(rows).toHaveLength(2);
    await close();
  });

  it("needs a contracts board and a league map", async () => {
    const h = await openMemoryDb();
    await h.db.insert(leagues).values([{ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" }]);
    expect(await refreshDynastyPlan(h.db, { now, ruleset, dynastyFit })).toBeUndefined();
    await h.close();
  });
});
