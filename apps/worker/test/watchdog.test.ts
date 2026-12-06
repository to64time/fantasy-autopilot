import { describe, expect, it } from "vitest";
import { deliveryFor, exceptions, leagues, openExceptions, resolveException, snapshots } from "@fa/db";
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

  it("rings in the quiet hours when it cannot wait for 7 AM: a missed early run, the planner on a Sunday (audit, Nov 24)", async () => {
    const { db } = await setup({ map: true });
    const sunday = "2026-11-22";
    // A London Sunday: the T-90 for the 6:30 AM PT kickoff was booked for 5:00 AM and did not finish.
    const london: BookedRun = { league: "hypeseason", task: "plan-and-alert", at: pt("05:00", sunday).toISOString(), reason: "T-90 MIN@PIT" };
    await recordHeartbeat(db, { task: "daily-planner", now: pt("04:10", sunday), tz, booked: [london], errors: [] });
    const [missed] = await watchdogGaps(db, pt("05:35", sunday), tz);
    expect(missed).toMatchObject({ title: "NFL plan: a run did not finish", dueBy: pt("05:00", sunday) });
    expect(deliveryFor({ group: "warning", dueBy: missed!.dueBy }, "ring", pt("05:35", sunday)).delivery).toBe("ring");
    // The planner missing on a Sunday rings at once; on a Thursday it waits for 7 AM.
    const { db: db2 } = await setup({ map: true });
    const [sun] = await watchdogGaps(db2, pt("05:45", sunday), tz);
    expect(sun).toMatchObject({ title: "The 4 AM planner did not run" });
    expect(deliveryFor({ group: "warning", dueBy: sun!.dueBy }, "ring", pt("05:45", sunday)).delivery).toBe("ring");
    const [thu] = await watchdogGaps(db2, pt("05:45"), tz);
    expect(thu!.dueBy).toBeUndefined();
    expect(deliveryFor({ group: "warning", dueBy: thu!.dueBy }, "ring", pt("05:45")).delivery).toBe("held");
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

  it("does not take another run's heartbeat for a missed one: the reason must match (audit BUG-164)", async () => {
    const { db } = await setup({ map: true });
    // A Sunday's two T-90s 20 minutes apart; the 11:35 run fails, the 11:55 one finishes.
    const first: BookedRun = { league: "hypeseason", task: "plan-and-alert", at: pt("11:35").toISOString(), reason: "T-90 BAL@CIN" };
    const second: BookedRun = { league: "hypeseason", task: "plan-and-alert", at: pt("11:55").toISOString(), reason: "T-90 KC@DEN, NYJ@MIA" };
    await recordHeartbeat(db, { task: "daily-planner", now: pt("04:20"), tz, booked: [first, second], errors: [] });
    await recordHeartbeat(db, { task: "plan-and-alert", leagueId: "hypeseason", reason: second.reason, outcome: "done", now: pt("11:56"), tz });
    const gaps = await watchdogGaps(db, pt("12:40"), tz);
    expect(gaps).toEqual([expect.objectContaining({ leagueId: "hypeseason", title: "NFL plan: a run did not finish" })]);
    expect(gaps[0]!.message).toContain('"T-90 BAL@CIN" booked for 11:35 AM PT');
    // A failed 3:00 PM Hawks plan is not covered by the pre-tip run that finished before 4:00.
    const hawks15: BookedRun = { league: "hawks", task: "hawks-daily", at: pt("15:00").toISOString(), reason: "15:00 plan" };
    await recordHeartbeat(db, { task: "daily-planner", now: pt("04:21"), tz, booked: [hawks15], errors: [] });
    await recordHeartbeat(db, { task: "hawks-daily", leagueId: "hawks", reason: "16:00 pre-tip plan", outcome: "done", now: pt("15:31"), tz });
    expect((await watchdogGaps(db, pt("15:45"), tz)).map((g) => g.title)).toContain("Hawks plan: a run did not finish");
    // The run's own heartbeat clears each.
    await recordHeartbeat(db, { task: "plan-and-alert", leagueId: "hypeseason", reason: first.reason, outcome: "done", now: pt("11:37"), tz });
    await recordHeartbeat(db, { task: "hawks-daily", leagueId: "hawks", reason: "15:00 plan", outcome: "done", now: pt("15:03"), tz });
    expect(await watchdogGaps(db, pt("15:45"), tz)).toEqual([]);
  });

  it("watches the pre-tip run the Hawks plan booked itself (audit, Dec 1 2026)", async () => {
    const { db } = await setup({ map: true });
    await recordHeartbeat(db, { task: "daily-planner", now: pt("04:20"), tz, booked: [], errors: [] });
    const preTip: BookedRun = { league: "hawks", task: "hawks-daily", at: pt("15:30").toISOString(), reason: "pre-tip 16:00" };
    await recordHeartbeat(db, { task: "hawks-daily-booking", leagueId: "hawks", now: pt("09:01"), tz, booked: [preTip] });
    expect(await watchdogGaps(db, pt("15:50"), tz)).toEqual([]);
    expect(await watchdogGaps(db, pt("16:05"), tz)).toEqual([expect.objectContaining({ leagueId: "hawks", title: "Hawks plan: a run did not finish", message: expect.stringContaining('"pre-tip 16:00" booked for 3:30 PM PT') })]);
    await recordHeartbeat(db, { task: "hawks-daily", leagueId: "hawks", reason: "pre-tip 16:00", outcome: "done", now: pt("15:31"), tz });
    expect(await watchdogGaps(db, pt("16:05"), tz)).toEqual([]);
  });

  it("tells a Tuesday without the scorecard run, in the NFL season only (audit, Dec 1 2026)", async () => {
    const tue = (hhmm: string) => pt(hhmm, "2026-11-24");
    const { db } = await setup({ map: true });
    await recordHeartbeat(db, { task: "daily-planner", now: tue("04:20"), tz, booked: [], errors: [] });
    // No NFL plan in eight days: out of season, nothing to tell.
    expect(await watchdogGaps(db, tue("09:00"), tz)).toEqual([]);
    await recordHeartbeat(db, { task: "plan-and-alert", leagueId: "hypeseason", reason: "T-90", outcome: "planned", now: pt("10:00", "2026-11-22"), tz });
    expect(await watchdogGaps(db, tue("08:15"), tz)).toEqual([]); // not due yet
    expect(await watchdogGaps(db, tue("09:00"), tz)).toEqual([expect.objectContaining({ leagueId: null, title: "Tuesday's scorecard did not run" })]);
    await recordHeartbeat(db, { task: "grade-week", now: tue("06:40"), tz });
    expect(await watchdogGaps(db, tue("09:00"), tz)).toEqual([]);
    // Another weekday never asks for it.
    expect((await watchdogGaps(db, pt("09:00", "2026-11-25"), tz)).some((g) => /scorecard/.test(g.title))).toBe(false);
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

  it("tells an NFL league in season whose roster imports stopped, once per stale stretch (model review, Dec 6 2026)", async () => {
    const { db } = await setup({ map: true });
    const plan = (day: string) => recordHeartbeat(db, { task: "plan-and-alert", leagueId: "hypeseason", reason: "T-90", now: pt("10:00", day), tz });
    const imported = (id: string, at: Date) => db.insert(snapshots).values({ id, leagueId: "hypeseason", source: "pc-executor", kind: "roster-import", fetchedAt: at, sha256: id, payload: {} });
    await plan("2026-11-18");
    // No import ever: not watched.
    expect((await watchdogGaps(db, pt("12:00"), tz)).filter((g) => g.title.startsWith("No Yahoo"))).toEqual([]);
    await imported("i1", pt("11:00", "2026-11-18"));
    expect((await watchdogGaps(db, pt("10:59"), tz)).filter((g) => g.title.startsWith("No Yahoo"))).toEqual([]);
    const [gap] = (await watchdogGaps(db, pt("12:00"), tz)).filter((g) => g.title.startsWith("No Yahoo"));
    expect(gap).toMatchObject({ leagueId: "hypeseason", title: "No Yahoo roster import in 24 hours" });
    expect(gap!.message).toContain("no roster import since 11:00 AM PT on 2026-11-18");
    // One stale stretch is one exception and one push, however many passes see it.
    const told: Gap[] = [];
    await runWatchdog(db, { now: pt("12:00"), tz, notify: async (g) => told.push(g) });
    await runWatchdog(db, { now: pt("15:00"), tz, notify: async (g) => told.push(g) });
    expect(told.filter((g) => g.title.startsWith("No Yahoo"))).toHaveLength(1);
    // A fresh import clears it.
    await imported("i2", pt("11:30"));
    expect((await watchdogGaps(db, pt("12:00"), tz)).filter((g) => g.title.startsWith("No Yahoo"))).toEqual([]);
    // Out of season (no NFL plan in 8 days): quiet however old the import.
    expect((await watchdogGaps(db, pt("12:00", "2026-12-01"), tz)).filter((g) => g.title.startsWith("No Yahoo"))).toEqual([]);
  });

  it("a gap Kyle cleared is not raised or pushed again on the next passes (audit BUG-165)", async () => {
    const { db } = await setup();
    const told: Gap[] = [];
    const notify = async (g: Gap) => told.push(g);
    const clear = async () => {
      for (const e of await db.select().from(exceptions)) if (e.status === "open") await resolveException(db, e.id, "resolved by Kyle on the site");
    };
    expect(await runWatchdog(db, { now: pt("05:45"), tz, notify })).toEqual({ gaps: 1, raised: 1 });
    await clear();
    expect(await runWatchdog(db, { now: pt("06:00"), tz, notify })).toEqual({ gaps: 1, raised: 0 });
    await clear();
    expect(await runWatchdog(db, { now: pt("06:15"), tz, notify })).toEqual({ gaps: 1, raised: 0 });
    expect(told).toHaveLength(1);
    expect(await db.select().from(exceptions)).toHaveLength(1);
    // Another day's gap is new.
    expect(await runWatchdog(db, { now: pt("05:45", "2026-11-20"), tz, notify })).toMatchObject({ raised: 1 });
    expect(told).toHaveLength(2);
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
