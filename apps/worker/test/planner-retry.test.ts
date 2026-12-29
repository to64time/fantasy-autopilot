import { leagues, snapshots } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { describe, expect, it, vi } from "vitest";
import { PLANNER_RETRY_MAX, PLANNER_RETRY_TASK, PLANNER_TASK, type PlannerBeat, healPlanner, missedLabel, plannerRetry } from "../src/lib/planner-retry";
import { recordHeartbeat } from "../src/lib/watchdog";

const TZ = "America/Los_Angeles";
// Thu Dec 24 2026 (PST = UTC-8).
const at = (hhmm: string) => new Date(`2026-12-24T${hhmm}:00-08:00`);
const run = (hhmm: string, errors?: PlannerBeat["errors"]): PlannerBeat => ({ task: PLANNER_TASK, at: at(hhmm), ...(errors ? { errors } : {}) });
const tryAt = (hhmm: string): PlannerBeat => ({ task: PLANNER_RETRY_TASK, at: at(hhmm), outcome: "try" });
const ERR = [{ league: "hypeseason", message: "the schedule download failed" }];

describe("the 4 AM planner heals itself (audit R-04)", () => {
  it("waits until 5:15 AM Pacific: the schedule fires up to an hour late", () => {
    expect(plannerRetry([], at("05:00"), TZ)).toEqual({ retry: false });
    expect(plannerRetry([], at("05:14"), TZ)).toEqual({ retry: false });
  });

  it("starts the planner again when it has not run by 5:15", () => {
    expect(plannerRetry([], at("05:15"), TZ)).toEqual({ retry: true, attempt: 1, why: "did not run", idempotencyKey: "daily-planner-retry|2026-12-24|1" });
  });

  it("leaves a clean run alone", () => {
    expect(plannerRetry([run("04:20")], at("05:30"), TZ)).toEqual({ retry: false });
  });

  it("runs it again half an hour after a run that finished with errors, not sooner", () => {
    expect(plannerRetry([run("04:55", ERR)], at("05:15"), TZ)).toEqual({ retry: false });
    expect(plannerRetry([run("04:55", ERR)], at("05:30"), TZ)).toMatchObject({ retry: true, attempt: 1, why: "finished with errors" });
  });

  it("spaces the tries 30 minutes apart and stops after six in a day", () => {
    expect(plannerRetry([tryAt("05:15")], at("05:30"), TZ)).toEqual({ retry: false });
    expect(plannerRetry([tryAt("05:15")], at("05:45"), TZ)).toMatchObject({ retry: true, attempt: 2, idempotencyKey: "daily-planner-retry|2026-12-24|2" });
    // A retry ran and failed again at 5:47: the next waits for 6:17.
    expect(plannerRetry([tryAt("05:15"), tryAt("05:45"), run("05:47", ERR)], at("06:15"), TZ)).toEqual({ retry: false });
    expect(plannerRetry([tryAt("05:15"), tryAt("05:45"), run("05:47", ERR)], at("06:30"), TZ)).toMatchObject({ retry: true, attempt: 3 });
    const six = ["05:15", "05:45", "06:15", "06:45", "07:15", "07:45"].map(tryAt);
    expect(six).toHaveLength(PLANNER_RETRY_MAX);
    expect(plannerRetry(six, at("12:00"), TZ)).toEqual({ retry: false });
  });

  it("says once that the day is whole again, and only after a retry", () => {
    const healed = [run("04:30", ERR), tryAt("05:15"), run("05:16")];
    expect(plannerRetry(healed, at("05:30"), TZ, 7)).toEqual({ retry: false, recovered: { tries: 1, booked: 7 } });
    // Runs already past that nothing replaced are carried to the push (audit BUG-060).
    expect(plannerRetry(healed, at("05:30"), TZ, 7, ["the Hawks' 09:00 plan"])).toEqual({ retry: false, recovered: { tries: 1, booked: 7, missed: ["the Hawks' 09:00 plan"] } });
    expect(missedLabel({ league: "hawks", task: "hawks-daily", reason: "15:00 plan" })).toBe("the Hawks' 15:00 plan");
    expect(plannerRetry([...healed, { task: PLANNER_RETRY_TASK, at: at("05:30"), outcome: "recovered" }], at("05:45"), TZ, 7)).toEqual({ retry: false });
    // A clean run that came before the try (the try's own run has not finished): not a recovery yet.
    expect(plannerRetry([run("04:30"), tryAt("05:15")], at("05:30"), TZ)).toEqual({ retry: false });
  });

  it("one dispatcher pass: starts it with the day's key, records the try, then reports the recovery once", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hypeseason", name: "H", sport: "nfl", platform: "yahoo" });
    const start = vi.fn(async (_key: string) => undefined);
    const recovered = vi.fn(async () => undefined);
    // Yesterday's clean run does not count for today.
    await recordHeartbeat(db, { task: PLANNER_TASK, now: new Date("2026-12-23T04:10:00-08:00"), tz: TZ, booked: [] });
    expect(await healPlanner(db, { now: at("05:15"), tz: TZ, start, recovered })).toMatchObject({ retry: true, attempt: 1 });
    expect(start).toHaveBeenCalledWith("daily-planner-retry|2026-12-24|1");
    // The next pass, 15 minutes later: the try is on record, nothing more is started.
    expect(await healPlanner(db, { now: at("05:30"), tz: TZ, start, recovered })).toEqual({ retry: false });
    expect(start).toHaveBeenCalledTimes(1);
    // The retried run finishes clean with 3 bookings.
    await recordHeartbeat(db, { task: PLANNER_TASK, now: at("05:32"), tz: TZ, booked: [1, 2, 3].map((n) => ({ league: "hypeseason", task: "plan-and-alert", at: at(`1${n}:00`).toISOString(), reason: "x" })) });
    expect(await healPlanner(db, { now: at("05:45"), tz: TZ, start, recovered })).toEqual({ retry: false, recovered: { tries: 1, booked: 3 } });
    expect(await healPlanner(db, { now: at("06:00"), tz: TZ, start, recovered })).toEqual({ retry: false });
    expect(recovered).toHaveBeenCalledTimes(1);
    expect((await db.select().from(snapshots)).filter((s) => s.source === `worker:${PLANNER_RETRY_TASK}`)).toHaveLength(2);
    await close();
  });

  it("a start Trigger.dev refuses is not counted as a try", async () => {
    const { db, close } = await openMemoryDb();
    const start = vi.fn(async () => {
      throw new Error("503");
    });
    await expect(healPlanner(db, { now: at("05:15"), tz: TZ, start, recovered: async () => undefined })).rejects.toThrow("503");
    expect(await db.select().from(snapshots)).toHaveLength(0);
    await close();
  });
});
