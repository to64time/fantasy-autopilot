/**
 * The lineup run's NBA files (audit R-08): a file that does not download falls back to its copy in the database, and only
 * the box scores (and no injury data at all) still stop the run. The downloads are stand-ins here: nothing is fetched.
 */
import { leagues } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { describe, expect, it, vi } from "vitest";

const net = vi.hoisted(() => ({ down: new Set<string>(), missing: new Set<string>() }));

vi.mock("@fa/ingest", async (importOriginal) => {
  const real = await importOriginal<typeof import("@fa/ingest")>();
  const { readFileSync: read } = await import("node:fs");
  const file = (name: string) => new URL(`../../../fixtures/ingest/nba/${name}`, import.meta.url).pathname;
  const which = (url: string): string => {
    if (url.includes("espn_nba_schedules")) return "schedule";
    if (url.includes("espn_nba_rosters")) return "rosters";
    if (url.includes("espn_nba_player_boxscores")) return "box";
    if (url.includes("espn_nba_injuries")) return "injuries";
    if (url.includes("espn_nba_depthcharts")) return "depth";
    throw new Error(`unexpected download ${url}`);
  };
  const csv: Record<string, string> = { schedule: "schedule-2027-oct20-nov02.csv", rosters: "rosters-2027-sample.csv", box: "player-box-2027-2026-10-20.csv" };
  const parquet: Record<string, string> = { injuries: "injuries-2027-2026-10-20.parquet", depth: "depthcharts-2027-2026-10-20.parquet" };
  // A file not published (`net.missing` holds "<kind>-<season>"): the file host's 404, as fetchText throws it.
  const notThere = (url: string) => {
    const key = `${which(url)}-${/_(\d{4})\.(?:csv|parquet)$/.exec(url)?.[1]}`;
    if (net.missing.has(key)) throw new real.HttpStatusError(`GET ${url} -> 404 Not Found`, 404);
  };
  return {
    ...real,
    fetchText: vi.fn(async (url: string) => {
      const k = which(url);
      if (net.down.has(k)) throw new Error(`${k}: HTTP 503 from the file host`);
      notThere(url);
      return { url, text: read(file(csv[k]!), "utf8"), sha256: "x", fetchedAt: new Date(), fromCache: false };
    }),
    fetchBytes: vi.fn(async (url: string) => {
      const k = which(url);
      if (net.down.has(k)) throw new Error(`${k}: HTTP 503 from the file host`);
      notThere(url);
      return { url, bytes: new Uint8Array(read(file(parquet[k]!))), sha256: "x", fetchedAt: new Date(), fromCache: false };
    }),
  };
});

const { archiveNbaSnapshots, fallbackLine, loadHawksSources, noInjuryData, saveSourceCopies, sourceProblems } = await import("../src/lib/hawks");

process.env.DATA_RAW_DIR ??= "/tmp/fa-raw-test-hawks-sources";
const SEASON = 2027;
const date = "2026-10-21";
const morning = new Date("2026-10-21T16:00:00Z");
const afternoon = new Date("2026-10-21T22:00:00Z");

async function db() {
  const m = await openMemoryDb();
  await m.db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" });
  return m;
}

describe("the Hawks' NBA files, with the database's copies standing in (audit R-08)", () => {
  it("without a database a failed download still ends the run, as before", async () => {
    net.down = new Set(["depth"]);
    await expect(loadHawksSources(SEASON)).rejects.toThrow(/depth: HTTP 503/);
  });

  it("saves the schedule and rosters copies once a day, and they stand in for a failed download with their age said", async () => {
    const { db: d, close } = await db();
    try {
      net.down = new Set();
      const good = await loadHawksSources(SEASON, { fallback: { db: d } });
      expect(good.fallbacks).toBeUndefined();
      expect(await saveSourceCopies(d, good, morning)).toEqual({ schedule: true, rosters: true });
      expect(await saveSourceCopies(d, good, afternoon)).toEqual({});
      await archiveNbaSnapshots(d, good, morning);

      // The afternoon: every file but the box scores is down.
      net.down = new Set(["schedule", "rosters", "injuries", "depth"]);
      const s = await loadHawksSources(SEASON, { fallback: { db: d } });
      expect(s.fallbacks?.map((f) => [f.source, f.copyAt])).toEqual([
        ["schedule", morning.toISOString()],
        ["rosters", morning.toISOString()],
        ["injuries", morning.toISOString()],
        ["depth", morning.toISOString()],
      ]);
      // The copies are the morning's data: the tip-offs dates again, the same players, the same injury and depth days.
      expect(s.schedule.length).toBe(good.schedule.length);
      expect(s.schedule[0]!.tipoff).toBeInstanceOf(Date);
      expect(s.schedule[0]!.tipoff.getTime()).toBe(good.schedule[0]!.tipoff.getTime());
      expect(s.espnRosters).toEqual(good.espnRosters);
      expect(s.injuries.asOf).toBe(good.injuries.asOf);
      expect([...s.injuries.byAthlete.keys()].sort()).toEqual([...good.injuries.byAthlete.keys()].sort());
      expect(s.depth.asOf).toBe(good.depth.asOf);
      expect(s.depth.byAthlete.size).toBe(good.depth.byAthlete.size);
      // The plan's line has the error and the age; the to-do's is the same each run (one notice, one push).
      expect(fallbackLine(s.fallbacks![0]!, afternoon)).toBe("the NBA schedule did not download (schedule: HTTP 503 from the file host): the copy saved Oct 21, 9:00 AM PT stood in (the database's newest, 6 h old)");
      const problems = sourceProblems(s, date, afternoon);
      expect(problems.slice(0, 4)).toEqual([
        "the NBA schedule did not download: the copy saved Oct 21, 9:00 AM PT stood in (the database's newest)",
        "ESPN's NBA rosters did not download: the copy saved Oct 21, 9:00 AM PT stood in (the database's newest)",
        `the daily injury file did not download: the copy saved Oct 21, 9:00 AM PT stood in (the file of ${good.injuries.asOf})`,
        `the depth charts did not download: the copy saved Oct 21, 9:00 AM PT stood in (the file of ${good.depth.asOf})`,
      ]);
      expect(sourceProblems(s, date, new Date(afternoon.getTime() + 3_600_000)).slice(0, 4)).toEqual(problems.slice(0, 4));
      // A copy is never saved again as today's copy: its age would read as fresh.
      expect(await saveSourceCopies(d, s, new Date("2026-10-22T16:00:00Z"))).toEqual({});
      expect(noInjuryData(s)).toBeUndefined();
    } finally {
      await close();
    }
  });

  it("with nothing on record: no depth charts goes on, no injury data stops unless the live list stands in, no schedule stops", async () => {
    const { db: d, close } = await db();
    try {
      net.down = new Set(["injuries", "depth"]);
      const s = await loadHawksSources(SEASON, { fallback: { db: d } });
      expect(s.fallbacks?.map((f) => [f.source, f.copyAt])).toEqual([
        ["injuries", undefined],
        ["depth", undefined],
      ]);
      expect(s.injuries.byAthlete.size).toBe(0);
      expect(s.depth).toEqual({ asOf: undefined, byAthlete: new Map() });
      expect(fallbackLine(s.fallbacks![1]!)).toBe("the depth charts did not download: the depth-rank prior for players without minutes is off");
      expect(noInjuryData(s)).toMatch(/^No injury data for the Hawks plan: the daily injury file did not download \(injuries: HTTP 503 from the file host\), no copy of it is on record, and ESPN's live list was not read$/);
      expect(noInjuryData({ ...s, liveInjuries: { fetchedAt: afternoon, byAthlete: new Map() } })).toBeUndefined();

      net.down = new Set(["schedule"]);
      await expect(loadHawksSources(SEASON, { fallback: { db: d } })).rejects.toThrow(/schedule: HTTP 503/);
      // The box scores have no stand-in.
      net.down = new Set(["box"]);
      await expect(loadHawksSources(SEASON, { fallback: { db: d } })).rejects.toThrow(/box: HTTP 503/);
    } finally {
      await close();
    }
  });
});

describe("a new season's files not published yet (audit BUG-047 of Dec 27: the jobs plan 2027-28 from July 1 2027)", () => {
  const july2 = new Date("2027-07-02T16:00:00Z");
  const all2028 = ["schedule-2028", "rosters-2028", "box-2028", "injuries-2028", "depth-2028"];

  it("loads season 2028 on July 2 2027: no schedule, box scores, injuries or depth yet, last season's rosters and box scores", async () => {
    net.down = new Set();
    net.missing = new Set(all2028);
    const s = await loadHawksSources(2028, { now: july2 });
    expect(s.schedule).toEqual([]);
    expect(s.espnRosters.length).toBeGreaterThan(0);
    // Last season's box scores still load (the 2027 file stands for "season - 1").
    expect(s.history.size).toBeGreaterThan(0);
    expect(s.injuries.byAthlete.size).toBe(0);
    expect(s.depth.byAthlete.size).toBe(0);
    expect(s.fallbacks?.map((f) => [f.source, f.notYet?.season])).toEqual([
      ["schedule", 2028],
      ["rosters", 2028],
      ["box", 2028],
      ["injuries", 2028],
      ["depth", 2028],
    ]);
    expect(fallbackLine(s.fallbacks![1]!)).toBe("ESPN's NBA rosters of the 2027-28 season are not published yet (it has not started): the 2026-27 rosters file stands in");
    expect(fallbackLine(s.fallbacks![2]!, july2)).toBe("the box scores of the 2027-28 season are not published yet (it has not started): empty until its first games");
    // The normal summer state: nothing on the to-do, and the run is not stopped for want of injury data.
    expect(sourceProblems(s, "2027-07-02", july2).filter((p) => !p.startsWith("ESPN's live list") && !p.startsWith("the daily injury file is empty"))).toEqual([]);
    expect(sourceProblems(s, "2027-07-02", july2).some((p) => p.includes("did not download") || p.includes("no regular-season game"))).toBe(false);
    expect(noInjuryData(s)).toBeUndefined();
  });

  it("a 404 once the season should have started, or once its schedule shows games played, still ends the run; so does a 503", async () => {
    net.down = new Set();
    net.missing = new Set(all2028);
    await expect(loadHawksSources(2028, { now: new Date("2027-11-15T16:00:00Z") })).rejects.toThrow(/schedule_2028\.csv -> 404/);
    // The 2028 schedule is out with games already played (the fixture's tip-offs are past): a missing box file is an error.
    net.missing = new Set(["box-2028"]);
    await expect(loadHawksSources(2028, { now: july2 })).rejects.toThrow(/player_box_2028\.csv -> 404/);
    net.missing = new Set();
    net.down = new Set(["box"]);
    await expect(loadHawksSources(2028, { now: july2 })).rejects.toThrow(/box: HTTP 503/);
    net.down = new Set();
  });
});
