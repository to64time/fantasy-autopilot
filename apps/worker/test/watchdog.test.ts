import { describe, expect, it } from "vitest";
import { clearPause, deliveryFor, exceptions, executorLeases, leagues, openExceptions, pause, recordExecutorVersion, recordIntent, resolveException, snapshots, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { type BookedRun, type Gap, JOB_MISSED, outcomeOf, pcLoopBehindGap, pcLoopQuietGap, recordHeartbeat, runWatchdog, stuckLineupGap, stuckLineupGaps, watchdogGaps } from "../src/lib/watchdog";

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
    // The run's heartbeat clears it. The lock check is watched too since Dec 22 2026 (audit R-19).
    await recordHeartbeat(db, { task: "hawks-daily", leagueId: "hawks", reason: "09:00 plan", outcome: "done", now: pt("09:02"), tz });
    expect(await watchdogGaps(db, pt("17:30"), tz)).toEqual([
      expect.objectContaining({ leagueId: "hypeseason", title: "NFL plan: a run did not finish" }),
      expect.objectContaining({ leagueId: "hypeseason", title: "Lock check: a run did not finish" }),
    ]);
  });

  it("a lock check that did not finish is told at the next quarter hour, before the kickoff (audit R-19)", async () => {
    const { db } = await setup({ map: true });
    // Kickoff 5:15 PM PT: the checks are booked for 4:45 (30 minutes) and 5:05 (the final one).
    const final: BookedRun = { league: "hypeseason", task: "lineup-lock-check", at: pt("17:05").toISOString(), reason: "Final lock check BAL@CIN" };
    const first: BookedRun = { league: "hypeseason", task: "lineup-lock-check", at: pt("16:45").toISOString(), reason: "Lock check BAL@CIN" };
    await recordHeartbeat(db, { task: "daily-planner", now: pt("04:20"), tz, booked: [first, final], errors: [] });
    expect(await watchdogGaps(db, pt("16:45"), tz)).toEqual([]);
    expect(await watchdogGaps(db, pt("16:49"), tz)).toEqual([]); // its five minutes
    const [gap] = await watchdogGaps(db, pt("17:00"), tz);
    expect(gap).toMatchObject({ leagueId: "hypeseason", title: "Lock check: a run did not finish", dueBy: pt("16:45"), detail: expect.stringContaining("check on Yahoo that your lineup is saved") });
    expect(gap!.message).toContain('"Lock check BAL@CIN" booked for 4:45 PM PT');
    // The first check's heartbeat clears it; it does not stand in for the final one (another reason).
    await recordHeartbeat(db, { task: "lineup-lock-check", leagueId: "hypeseason", reason: "Lock check BAL@CIN", outcome: "done", now: pt("16:46"), tz });
    expect(await watchdogGaps(db, pt("17:00"), tz)).toEqual([]);
    expect((await watchdogGaps(db, pt("17:15"), tz)).map((g) => g.message)).toEqual([expect.stringContaining('"Final lock check BAL@CIN"')]);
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

  it("watches the booked Sunday reports: one that threw on both tries is told after its hour (audit Dec 27 2026, BUG-029)", async () => {
    const { db } = await setup({ map: true });
    const sunday = "2026-11-22";
    const gm: BookedRun = { league: "all", task: "weekly-report", at: pt("18:00", sunday).toISOString(), reason: "Sunday GM report" };
    const gwinnett: BookedRun = { league: "all", task: "baseball-report", at: pt("18:00", sunday).toISOString(), reason: "Sunday Gwinnett report" };
    await recordHeartbeat(db, { task: "daily-planner", now: pt("04:20", sunday), tz, booked: [gm, gwinnett], errors: [] });
    // The second try may still be running within the hour.
    expect(await watchdogGaps(db, pt("18:45", sunday), tz)).toEqual([]);
    await recordHeartbeat(db, { task: "baseball-report", leagueId: null, reason: gwinnett.reason, outcome: "done", now: pt("18:02", sunday), tz });
    const gaps = await watchdogGaps(db, pt("19:05", sunday), tz);
    expect(gaps).toEqual([expect.objectContaining({ leagueId: null, title: "Sunday GM report: a run did not finish", message: expect.stringContaining('"Sunday GM report" booked for 6:00 PM PT') })]);
    await recordHeartbeat(db, { task: "weekly-report", leagueId: null, reason: gm.reason, outcome: "done", now: pt("18:50", sunday), tz });
    expect(await watchdogGaps(db, pt("19:20", sunday), tz)).toEqual([]);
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

  it("tells a Hawks season whose nightly FODS pool and G-League reads went stale, unless that stop was told (audit BUG-026)", async () => {
    const { db } = await setup({ map: true });
    await recordHeartbeat(db, { task: "daily-planner", now: pt("04:20"), tz, booked: [], errors: [] });
    await recordHeartbeat(db, { task: "hawks-daily", leagueId: "hawks", outcome: "done", now: pt("09:01"), tz });
    const read = (id: string, kind: string, at: Date) => db.insert(snapshots).values({ id, leagueId: "hawks", source: "fods", kind, fetchedAt: at, sha256: "x", payload: {} });
    // Last night's reads: fresh, nothing to tell.
    await read("pool1", "fods-fa-pool", pt("22:45", "2026-11-18"));
    await read("gl1", "fods-gleague-fa", pt("22:44", "2026-11-18"));
    expect(await watchdogGaps(db, pt("10:00"), tz)).toEqual([]);
    // Over 36 hours later with no newer read: each is a gap, named by its last read.
    const gaps = await watchdogGaps(db, pt("12:00", "2026-11-20"), tz);
    expect(gaps.filter((g) => /FODS/.test(g.title)).map((g) => g.title)).toEqual(["FODS's free-agent pool is not being read", "FODS's G-League page is not being read"]);
    expect(gaps.find((g) => /free-agent pool/.test(g.title))?.message).toMatch(/\(fods-fa-pool\) since 10:45 PM PT on 2026-11-18: pickup offers stop/);
    // The sign-in hold told Kyle when it opened: nothing more.
    await db.insert(exceptions).values({ id: "hold", leagueId: "hawks", kind: "fods-login-required", message: "FODS needs a sign-in", blocks: false });
    expect((await watchdogGaps(db, pt("12:00", "2026-11-20"), tz)).filter((g) => /FODS/.test(g.title))).toEqual([]);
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
    // The league paused as a whole (the offseason switch, Dec 27 2026): its rosters are not watched, the global Stop is not that.
    const stale = pt("12:00", "2026-11-21");
    expect((await watchdogGaps(db, stale, tz)).filter((g) => g.title.startsWith("No Yahoo"))).toHaveLength(1);
    const stop = await pause(db, { reason: "Stop", createdBy: "kyle:site" });
    expect((await watchdogGaps(db, stale, tz)).filter((g) => g.title.startsWith("No Yahoo"))).toHaveLength(1);
    await clearPause(db, stop);
    const off = await pause(db, { leagueId: "hypeseason", reason: "offseason", createdBy: "kyle:site" });
    expect((await watchdogGaps(db, stale, tz)).filter((g) => g.title.startsWith("No Yahoo"))).toEqual([]);
    await clearPause(db, off);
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

  it("watches Gwinnett's booked lineup runs, the later slates the run booked itself among them (audit R-04)", async () => {
    const { db } = await setup();
    await db.insert(leagues).values({ id: "gwinnett", name: "Gwinnett Stripers", sport: "mlb", platform: "fods" });
    const morning: BookedRun = { league: "gwinnett", task: "gwinnett-lineup", at: pt("08:30").toISOString(), reason: "08:30 lineup" };
    const slate: BookedRun = { league: "gwinnett", task: "gwinnett-lineup", at: pt("09:40").toISOString(), reason: "before the 10:20 AM PT slate" };
    await recordHeartbeat(db, { task: "daily-planner", leagueId: null, booked: [morning], now: pt("04:10"), tz });
    // The morning run finished and booked the slate's run; that one was killed (no heartbeat).
    await recordHeartbeat(db, { task: "gwinnett-lineup", leagueId: "gwinnett", reason: "08:30 lineup", outcome: "saved", booked: [slate], now: pt("08:33"), tz });
    expect(await watchdogGaps(db, pt("09:30"), tz)).toEqual([]);
    const gaps = await watchdogGaps(db, pt("10:15"), tz);
    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toMatchObject({ leagueId: "gwinnett", title: "Gwinnett lineup: a run did not finish" });
    expect(gaps[0]!.message).toContain('"before the 10:20 AM PT slate" booked for 9:40 AM PT');
    // A run that failed and told Kyle itself still left its heartbeat: no second alarm.
    await recordHeartbeat(db, { task: "gwinnett-lineup", leagueId: "gwinnett", reason: slate.reason, outcome: "failed", ok: false, told: true, error: "Browserless is down", now: pt("09:42"), tz });
    expect(await watchdogGaps(db, pt("10:15"), tz)).toEqual([]);
  });

  it("tells a baseball feed that did not run by the time its last run said the next was due (audit R-04)", async () => {
    const { db } = await setup();
    await recordHeartbeat(db, { task: "daily-planner", leagueId: null, now: pt("04:10"), tz });
    // No heartbeat yet: the feed's first run starts the watch.
    expect(await watchdogGaps(db, pt("13:30"), tz)).toEqual([]);
    await recordHeartbeat(db, { task: "baseball-desk", leagueId: null, nextBy: pt("12:30").toISOString(), now: pt("08:20", "2026-11-18"), tz });
    expect(await watchdogGaps(db, pt("12:45"), tz)).toEqual([]);
    const told: Gap[] = [];
    expect(await runWatchdog(db, { now: pt("13:15"), tz, notify: async (g) => void told.push(g) })).toEqual({ gaps: 1, raised: 1 });
    expect(told[0]).toMatchObject({ leagueId: null, title: "The baseball desk did not run" });
    expect(told[0]!.message).toBe("The baseball desk (baseball-desk) has not run since 8:20 AM PT on 2026-11-18: its next run was due by 12:30 PM PT on 2026-11-19.");
    expect(await runWatchdog(db, { now: pt("13:30"), tz, notify: async (g) => void told.push(g) })).toEqual({ gaps: 1, raised: 0 });
    // Today's run: quiet again.
    await recordHeartbeat(db, { task: "baseball-desk", leagueId: null, nextBy: pt("12:30", "2026-11-20").toISOString(), now: pt("13:40"), tz });
    expect(await watchdogGaps(db, pt("13:45"), tz)).toEqual([]);
  });

  it("tells a feed whose run caught its failure and said nothing, not one that told Kyle itself (audit R-04)", async () => {
    const { db } = await setup();
    await recordHeartbeat(db, { task: "daily-planner", leagueId: null, now: pt("04:10"), tz });
    await recordHeartbeat(db, { task: "baseball-desk", leagueId: null, ok: false, told: true, error: "FODS asked for a sign-in", now: pt("08:20"), tz });
    expect(await watchdogGaps(db, pt("08:30"), tz)).toEqual([]);
    // The hourly Slack read: one bad hour is not news, three in a row are.
    await recordHeartbeat(db, { task: "baseball-slack", leagueId: null, ok: false, error: "ratelimited", now: pt("08:05"), tz });
    await recordHeartbeat(db, { task: "baseball-slack", leagueId: null, ok: false, error: "ratelimited", now: pt("09:05"), tz });
    expect(await watchdogGaps(db, pt("09:10"), tz)).toEqual([]);
    await recordHeartbeat(db, { task: "baseball-slack", leagueId: null, ok: false, error: "fetch failed", now: pt("10:05"), tz });
    const gaps = await watchdogGaps(db, pt("10:10"), tz);
    expect(gaps).toEqual([{ leagueId: null, title: "The baseball Slack read is failing", message: "The baseball Slack read (baseball-slack) failed its last 3 runs as of 2026-11-19.", detail: "The newest error: fetch failed" }]);
    await recordHeartbeat(db, { task: "baseball-slack", leagueId: null, now: pt("11:05"), tz });
    expect(await watchdogGaps(db, pt("11:10"), tz)).toEqual([]);
  });

  it("watches the Hawks' Slack read and the nightly league map by their heartbeats (audit R-06, R-17)", async () => {
    const { db } = await setup();
    await recordHeartbeat(db, { task: "daily-planner", leagueId: null, now: pt("04:10"), tz });
    // The Slack read: a refused token told Kyle itself; three other failures in a row are a gap; a late read is one too.
    await recordHeartbeat(db, { task: "hawks-slack", leagueId: null, ok: false, told: true, error: "invalid_auth", now: pt("06:05"), tz });
    await recordHeartbeat(db, { task: "hawks-slack", leagueId: null, ok: false, told: true, error: "invalid_auth", now: pt("07:05"), tz });
    await recordHeartbeat(db, { task: "hawks-slack", leagueId: null, ok: false, told: true, error: "invalid_auth", now: pt("08:05"), tz });
    expect(await watchdogGaps(db, pt("08:10"), tz)).toEqual([]);
    await recordHeartbeat(db, { task: "hawks-slack", leagueId: null, ok: false, error: "parse error", now: pt("09:05"), tz });
    await recordHeartbeat(db, { task: "hawks-slack", leagueId: null, ok: false, error: "parse error", now: pt("10:05"), tz });
    await recordHeartbeat(db, { task: "hawks-slack", leagueId: null, ok: false, error: "users is not iterable", nextBy: pt("20:05").toISOString(), now: pt("11:05"), tz });
    expect(await watchdogGaps(db, pt("11:10"), tz)).toEqual([{ leagueId: null, title: "The Hawks' Slack read is failing", message: "The Hawks' Slack read (hawks-slack) failed its last 3 runs as of 2026-11-19.", detail: "The newest error: users is not iterable" }]);
    await recordHeartbeat(db, { task: "hawks-slack", leagueId: null, nextBy: pt("21:05").toISOString(), now: pt("12:05"), tz });
    expect(await watchdogGaps(db, pt("12:10"), tz)).toEqual([]);
    expect((await watchdogGaps(db, pt("21:40"), tz)).map((g) => g.title)).toEqual(["The Hawks' Slack read did not run"]);
    await recordHeartbeat(db, { task: "hawks-slack", leagueId: null, now: pt("21:45"), tz });
    // The league map: one failed night is told with its error, unless the plan run tells that kind itself.
    await recordHeartbeat(db, { task: "hawks-league", leagueId: null, ok: false, told: true, outcome: "failed: FANTRAX_COOKIE is not set", error: "FANTRAX_COOKIE is not set", now: pt("22:50"), tz });
    expect(await watchdogGaps(db, pt("22:55"), tz)).toEqual([]);
    await recordHeartbeat(db, { task: "hawks-league", leagueId: null, ok: false, error: "Cannot read properties of undefined (reading 'players')", now: pt("23:00"), tz });
    expect(await watchdogGaps(db, pt("23:05"), tz)).toEqual([{ leagueId: null, title: "The nightly league map is failing", message: "The nightly league map (hawks-league) failed its last run as of 2026-11-19.", detail: "The newest error: Cannot read properties of undefined (reading 'players')" }]);
  });

  it("reads a run that caught its failure as failed (audit R-04)", () => {
    expect(outcomeOf({ failed: "FODS asked for a sign-in" })).toBe("failed: FODS asked for a sign-in");
    expect(outcomeOf({ skipped: undefined, recorded: 2 })).not.toMatch(/^skipped/);
  });
});

describe("the PC loop's own gaps (audit R-07, X-01)", () => {
  const SHA = "29e4c207aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const lease = (db: Awaited<ReturnType<typeof setup>>["db"], holder: string, lastPassAt: Date) =>
    db.insert(executorLeases).values({ leagueId: "hypeseason", holder, acquiredAt: lastPassAt, expiresAt: new Date(lastPassAt.getTime() + 900_000), lastPassAt }).onConflictDoUpdate({ target: executorLeases.leagueId, set: { holder, lastPassAt } });

  it("tells a PC loop quiet for three hours on a day with a lineup to save, once per stretch, whatever the cloud setting", async () => {
    const { db } = await setup({ map: true });
    await recordHeartbeat(db, { task: "plan-and-alert", leagueId: "hypeseason", reason: "T-90", now: pt("10:00", "2026-11-18"), tz });
    await db.insert(snapshots).values({ id: "imp", leagueId: "hypeseason", source: "pc-executor", kind: "roster-import", fetchedAt: pt("09:00"), sha256: "imp", payload: {} });
    await recordExecutorVersion(db, { leagueId: "hypeseason", host: "DESKTOP", commit: SHA, committedAt: "2026-11-06T23:34:00-08:00", branch: "claude/side", now: pt("04:00") });
    await lease(db, "pc:DESKTOP:26068", pt("05:00"));
    const quiet = async (at: Date) => (await watchdogGaps(db, at, tz)).filter((g) => g.title === "Your PC's Yahoo loop is not running");
    // No lineup booked today: quiet for hours, nothing said.
    await recordHeartbeat(db, { task: "daily-planner", now: pt("04:20"), tz, booked: [], errors: [] });
    expect(await quiet(pt("09:30"))).toEqual([]);
    // A game day: the T-90 is booked.
    await recordHeartbeat(db, { task: "daily-planner", now: pt("04:25"), tz, booked: [t90, lockCheck], errors: [] });
    expect(await quiet(pt("07:59"))).toEqual([]);
    const [gap] = await quiet(pt("08:01"));
    expect(gap!.message).toContain("no executor pass since 5:00 AM PT on 2026-11-19 (your PC's)");
    expect(gap!.message).toContain("commit 29e4c20 from Nov 6, on branch claude/side (not main)");
    const told: Gap[] = [];
    await runWatchdog(db, { now: pt("08:01"), tz, notify: async (g) => told.push(g) });
    await runWatchdog(db, { now: pt("11:00"), tz, notify: async (g) => told.push(g) });
    expect(told.filter((g) => g.title === "Your PC's Yahoo loop is not running")).toHaveLength(1);
    // The league paused as a whole (the offseason switch): its loop is not watched.
    const off = await pause(db, { leagueId: "hypeseason", reason: "offseason", createdBy: "kyle:site" });
    expect(await quiet(pt("11:00"))).toEqual([]);
    await clearPause(db, off);
    expect(await quiet(pt("11:00"))).toHaveLength(1);
    // A pass clears it.
    await lease(db, "pc:DESKTOP:400", pt("11:05"));
    expect(await quiet(pt("11:10"))).toEqual([]);
  });

  it("is pure: only on a game day, only past three hours, and it names the cloud when the cloud passed last", () => {
    const base = { leagueId: "hypeseason", lastPassAt: pt("05:00"), holder: "cloud:run_1", gameDay: true, now: pt("08:30"), tz };
    expect(pcLoopQuietGap(base)!.message).toContain("(the cloud browser's)");
    expect(pcLoopQuietGap({ ...base, gameDay: false })).toBeUndefined();
    expect(pcLoopQuietGap({ ...base, now: pt("08:00") })).toBeUndefined();
  });

  it("tells a loop whose code is behind main, from a fresh version record only", () => {
    const v = { host: "DESKTOP", commit: SHA, committedAt: "2026-11-06T23:34:00-08:00", branch: "main", behindExecutor: 2, at: pt("06:00") };
    const gap = pcLoopBehindGap({ leagueId: "hypeseason", version: v, now: pt("09:00"), tz })!;
    expect(gap.title).toBe("Your PC's Yahoo code is behind");
    expect(gap.message).toContain("runs commit 29e4c20 from Nov 6, and main has 2 newer changes to the code it saves with");
    expect(pcLoopBehindGap({ leagueId: "hypeseason", version: { ...v, behindExecutor: 0 }, now: pt("09:00"), tz })).toBeUndefined();
    expect(pcLoopBehindGap({ leagueId: "hypeseason", version: { ...v, behindExecutor: undefined }, now: pt("09:00"), tz })).toBeUndefined();
    expect(pcLoopBehindGap({ leagueId: "hypeseason", version: { ...v, at: pt("06:00", "2026-11-17") }, now: pt("09:00"), tz })).toBeUndefined();
    expect(pcLoopBehindGap({ leagueId: "hypeseason", version: undefined, now: pt("09:00"), tz })).toBeUndefined();
  });
});

describe("approved lineups the executor never ran (audit BUG-046)", () => {
  const day = "2026-12-29";
  const row = (id: string, approvedAt: Date) => ({ id, leagueId: "hawks", periodKey: `2027-${day}`, payload: { moves: [{ playerId: "p", name: "P", tipoff: pt("16:00", day).toISOString() }] }, approvedAt });
  it("is a gap 30 minutes after its approval (from 9 AM PT), rung at once with the first tip-off named, the same gap all day", () => {
    expect(stuckLineupGap(row("a", pt("09:10", day)), pt("09:35", day), tz)).toBeUndefined();
    const g = stuckLineupGap(row("a", pt("09:10", day)), pt("09:45", day), tz)!;
    expect(g).toMatchObject({ leagueId: "hawks", title: "Hawks: an approved lineup is not saved", message: "The Hawks lineup for 2026-12-29 (a), approved at 9:10 AM PT, was not run by the executor within 30 minutes, so it has not been saved yet.", dueBy: pt("09:45", day) });
    expect(g.detail).toMatch(/^The first moved player's game tips off at 4:00 PM PT\./);
    expect(stuckLineupGap(row("a", pt("09:10", day)), pt("13:00", day), tz)!.message).toBe(g.message);
    // Approved before the passes start: counted from 9:00.
    expect(stuckLineupGap(row("b", pt("08:00", day)), pt("09:20", day), tz)).toBeUndefined();
    expect(stuckLineupGap(row("b", pt("08:00", day)), pt("09:31", day), tz)?.message).toMatch(/\(b\), approved at 8:00 AM PT/);
  });
  it("reads the approved Hawks lineups from the ledger; a row that ran says nothing", async () => {
    const { db, close } = await openMemoryDb();
    try {
      await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" });
      const rec = await recordIntent(db, { leagueId: "hawks", period: { season: 2027, date: day }, type: "set_lineup", payload: { lineup: [] }, actor: "planner:hawks" });
      await transition(db, { actionId: rec.action.id, from: "proposed", to: "submitted", actor: "policy:auto" });
      // Late tomorrow evening (Pacific): far past 9 AM and the approval, whatever the clock says now.
      const tomorrow = new Date(Date.now() + 86_400_000).toLocaleDateString("en-CA", { timeZone: tz });
      const later = pt("23:00", tomorrow);
      expect((await stuckLineupGaps(db, later, tz)).map((g) => g.message)).toEqual([expect.stringContaining(`(${rec.action.id}), approved at`)]);
      await transition(db, { actionId: rec.action.id, from: "submitted", to: "confirmed", actor: "executor:fantrax", platformRef: "re-read" });
      expect(await stuckLineupGaps(db, later, tz)).toEqual([]);
    } finally {
      await close();
    }
  });
});
