import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DISPATCH_TASK, JOBS_STOPPED_KIND, closeJobsStopped, dueFailedRings, exceptions, jobsAlive, leagues, newestDispatchBeat, notifications, openExceptions, raiseException, snapshots } from "../src/index";
import { openMemoryDb } from "../src/testing";

const NOW = new Date("2026-12-24T17:00:00Z");
const beat = (source: string, at: Date) => ({ id: randomUUID(), source, kind: "job-heartbeat", periodKey: "2026-12-24", fetchedAt: at, sha256: "x", payload: { task: source.slice(7) } });

describe("are the jobs alive (audit R-03)", () => {
  it("judges the newest dispatcher heartbeat: on time, late after 45 minutes, stopped after an hour", () => {
    expect(jobsAlive(null, NOW)).toEqual({ state: "unknown" });
    expect(jobsAlive(new Date(NOW.getTime() - 45 * 60_000), NOW).state).toBe("ok");
    expect(jobsAlive(new Date(NOW.getTime() - 46 * 60_000), NOW).state).toBe("late");
    expect(jobsAlive(new Date(NOW.getTime() - 60 * 60_000), NOW).state).toBe("late");
    expect(jobsAlive(new Date(NOW.getTime() - 61 * 60_000), NOW).state).toBe("stopped");
  });

  it("reads the dispatcher's own newest heartbeat, not another job's", async () => {
    const { db, close } = await openMemoryDb();
    expect(await newestDispatchBeat(db)).toBeNull();
    await db.insert(snapshots).values([
      beat(`worker:${DISPATCH_TASK}`, new Date(NOW.getTime() - 90 * 60_000)),
      beat(`worker:${DISPATCH_TASK}`, new Date(NOW.getTime() - 75 * 60_000)),
      beat("worker:hawks-daily", new Date(NOW.getTime() - 5 * 60_000)),
    ]);
    expect((await newestDispatchBeat(db))!.getTime()).toBe(NOW.getTime() - 75 * 60_000);
    await close();
  });

  it("the site's notice never holds a league, and closes when the dispatcher runs again", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hypeseason", name: "H", sport: "nfl", platform: "yahoo" });
    // Even raised without `blocks: false`, the kind itself never blocks.
    await raiseException(db, { kind: JOBS_STOPPED_KIND, message: "The scheduled jobs stopped (checked 2026-12-23)." });
    await raiseException(db, { kind: JOBS_STOPPED_KIND, message: "The scheduled jobs stopped (checked 2026-12-24).", blocks: false });
    await raiseException(db, { leagueId: "hypeseason", kind: "stale-data", message: "old" });
    expect((await openExceptions(db, "hypeseason")).map((e) => e.kind)).toEqual(["stale-data"]);
    expect(await closeJobsStopped(db, NOW)).toBe(2);
    expect(await closeJobsStopped(db, NOW)).toBe(0);
    const rows = await db.select().from(exceptions);
    expect(rows.filter((r) => r.status === "open").map((r) => r.kind)).toEqual(["stale-data"]);
    expect(rows.find((r) => r.kind === JOBS_STOPPED_KIND)!.resolution).toBe("The jobs are running again.");
    await close();
  });

  it("a jobs-stopped push the site could not ring is never rung by the jobs once they are back (audit BUG-066)", async () => {
    const { db, close } = await openMemoryDb();
    // 3:00 PM: the site's cron found the jobs stopped, recorded its push, and no phone took it.
    const at = new Date(NOW.getTime() - 45 * 60_000);
    const failed = { group: "warning" as const, title: "The jobs have stopped", body: "No scheduled job has run since 2:00 PM.", delivery: "ring" as const, error: "every: no phone is signed up to the app", createdAt: at, message: { ntfy: { title: "The jobs have stopped", body: "x" } } };
    await db.insert(notifications).values([
      { id: "stopped", leagueId: null, kind: JOBS_STOPPED_KIND, ...failed },
      { id: "other", leagueId: null, kind: "job-missed", ...failed, title: "A run did not finish" },
    ]);
    // 3:45 PM: the dispatcher is back. The sweep would take the other failed ring, never the stale "stopped".
    expect((await dueFailedRings(db, NOW)).map((n) => n.id)).toEqual(["other"]);
    await closeJobsStopped(db, NOW);
    const rows = await db.select().from(notifications);
    expect(rows.find((r) => r.id === "stopped")).toMatchObject({ delivery: "inbox", sentAt: null });
    expect(rows.find((r) => r.id === "other")).toMatchObject({ delivery: "ring" });
    await close();
  });
});
