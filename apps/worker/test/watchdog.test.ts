import { describe, expect, it } from "vitest";
import { exceptions, leagues, openExceptions, snapshots } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { type BookedRun, type Gap, JOB_MISSED, outcomeOf, recordHeartbeat, runWatchdog, watchdogGaps } from "../src/lib/watchdog";

// Thu Nov 19 2026, PST (UTC−8).
const tz = "America/Los_Angeles";
const pt = (hhmm: string, day = "2026-11-19") => new Date(`${day}T${hhmm}:00-08:00`);

async function setup(opts: { map?: boolean } = {}) {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values([
    { id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo" },
    { id: "hawks", name: "Atlanta Hawks", sport: "nba", platform: "fantrax" },
  ]);
  // Last night's league map, so a test about plan runs sees no map gap.
  if (opts.map) await h.db.insert(snapshots).values({ id: "map", leagueId: "hawks", source: "fantrax", kind: "hawks-league", fetchedAt: pt("23:50", "2026-11-18"), sha256: "x", payload: {} });
  return h;
}

const hawks9: BookedRun = { league: "hawks", task: "hawks-daily", at: pt("09:00").toISOString(), reason: "09:00 plan" };
const t90: BookedRun = { league: "hypeseason", task: "plan-and-alert", at: pt("15:45").toISOString(), reason: "T-90 BAL@CIN" };
const lockCheck: BookedRun = { league: "hypeseason", task: "lineup-lock-check", at: pt("16:45").toISOString(), reason: "lock check" };

describe("the watchdog (audit BUG-080)", () => {
  it("tells a 4 AM planner that has not finished by 5:30 AM PT, once", async () => {
    const { db } = await setup();
    expect(await watchdogGaps(db, pt("05:15"), tz)).toEqual([]);
    const told: Gap[] = [];
    const notify = async (g: Gap) => told.push(g);
    expect(await runWatchdog(db, { now: pt("05:45"), tz, notify })).toEqual({ gaps: 1, raised: 1 });
    expect(await runWatchdog(db, { now: pt("06:00"), tz, notify })).toEqual({ gaps: 1, raised: 0 });
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ leagueId: null, title: "The 4 AM planner did not run" });
    expect(told[0]!.message).toContain("2026-11-19");
    // The next day's miss is a new gap.
    await runWatchdog(db, { now: pt("05:45", "2026-11-20"), tz, notify });
    expect(told).toHaveLength(2);
  });

  it("is quiet once the planner's heartbeat is in, and tells each booked plan run that did not finish", async () => {
    const { db } = await setup({ map: true });
    await recordHeartbeat(db, { task: "daily-planner", now: pt("04:20"), tz, booked: [hawks9, t90, lockCheck], errors: [] });
    expect(await watchdogGaps(db, pt("09:20"), tz)).toEqual([]); // inside the 30-minute grace
    const late = await watchdogGaps(db, pt("09:35"), tz);
    expect(late).toHaveLength(1);
    expect(late[0]).toMatchObject({ leagueId: "hawks", title: "Hawks plan: a run did not finish" });
    expect(late[0]!.message).toContain('"09:00 plan" booked for 9:00 AM PT on 2026-11-19');
    // The run's heartbeat clears it; a lock check is never watched (it is not a plan run).
    await recordHeartbeat(db, { task: "hawks-daily", leagueId: "hawks", reason: "09:00 plan", outcome: "done", now: pt("09:02"), tz });
    expect(await watchdogGaps(db, pt("17:30"), tz)).toEqual([
      expect.objectContaining({ leagueId: "hypeseason", title: "NFL plan: a run did not finish" }),
    ]);
  });

  it("does not take a later run's heartbeat for a missed earlier one, and stops checking after six hours", async () => {
    const { db } = await setup({ map: true });
    await recordHeartbeat(db, { task: "daily-planner", now: pt("04:20"), tz, booked: [hawks9], errors: [] });
    await recordHeartbeat(db, { task: "hawks-daily", leagueId: "hawks", reason: "15:00 plan", outcome: "done", now: pt("15:01"), tz });
    expect(await watchdogGaps(db, pt("14:30"), tz)).toHaveLength(1);
    expect(await watchdogGaps(db, pt("15:30"), tz)).toEqual([]);
  });

  it("tells the errors the newest planner run caught, not those a retry fixed", async () => {
    const { db } = await setup();
    await recordHeartbeat(db, { task: "daily-planner", now: pt("04:10"), tz, booked: [], errors: [{ message: "the NFL schedule was not read" }] });
    const first = await watchdogGaps(db, pt("04:30"), tz);
    expect(first).toEqual([expect.objectContaining({ title: "The 4 AM planner hit an error" })]);
    await recordHeartbeat(db, { task: "daily-planner", now: pt("04:11"), tz, booked: [], errors: [] });
    expect(await watchdogGaps(db, pt("04:30"), tz)).toEqual([]);
  });

  it("tells a Hawks season night without the league map", async () => {
    const { db } = await setup();
    await recordHeartbeat(db, { task: "daily-planner", now: pt("04:20"), tz, booked: [], errors: [] });
    await recordHeartbeat(db, { task: "hawks-daily", leagueId: "hawks", outcome: "done", now: pt("09:01"), tz });
    expect(await watchdogGaps(db, pt("10:00"), tz)).toEqual([expect.objectContaining({ leagueId: "hawks", title: "The nightly league map did not run" })]);
    await db.insert(snapshots).values({ id: "map", leagueId: "hawks", source: "fantrax", kind: "hawks-league", fetchedAt: pt("23:50", "2026-11-18"), sha256: "x", payload: {} });
    expect(await watchdogGaps(db, pt("10:00"), tz)).toEqual([]);
  });

  it("never holds a league, and closes its exceptions after three days", async () => {
    const { db } = await setup();
    await recordHeartbeat(db, { task: "daily-planner", now: pt("04:20"), tz, booked: [hawks9], errors: [] });
    await runWatchdog(db, { now: pt("09:45"), tz, notify: async () => undefined });
    const open = await db.select().from(exceptions);
    expect(open).toEqual([expect.objectContaining({ kind: JOB_MISSED, leagueId: "hawks", status: "open" })]);
    expect(await openExceptions(db, "hawks")).toEqual([]);
    await runWatchdog(db, { now: pt("10:00", "2026-11-23"), tz, notify: async () => undefined });
    expect((await db.select().from(exceptions)).map((e) => e.status)).toContain("resolved");
  });

  it("reads a run's outcome in a word", () => {
    expect(outcomeOf({ skipped: "paused" })).toBe("skipped: paused");
    expect(outcomeOf({ snapshotId: "x" })).toBe("done");
    expect(outcomeOf(undefined)).toBe("done");
  });
});
