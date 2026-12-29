import { describe, expect, it } from "vitest";
import { deliverNotice, dueFailedRings, executorLeases, leagues, notifications, recordIntent, snapshots, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { heldPush } from "../src/lib/alerts";
import { type Booking, lockCheckBookings } from "../src/lib/bookings";
import { executorOffLine, lineupAtLock, lockCheckNoticeId, lockCheckPush } from "../src/lib/lock-check";

// Sun Nov 1 2026 (PST from 2 AM): the 10:00 AM kickoff slot, its T-90 at 8:30.
const kickoff = new Date("2026-11-01T18:00:00Z");
const t90 = new Date("2026-11-01T16:30:00Z");
const lineup = { lineup: [{ slot: "QB", playerId: "00-0039918" }] };
const summary = "Set lineup: Caleb Williams BN→QB";

async function setup(opts: { plan?: "lineup" | "nothing"; status?: "awaiting_approval" | "submitted" | "failed" | "confirmed"; planAt?: Date } = {}) {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo" });
  if (opts.plan) {
    const intents = opts.plan === "lineup" ? [{ type: "set_lineup", payload: lineup, summary }] : [];
    await h.db.insert(snapshots).values({ id: "plan-1", leagueId: "hypeseason", source: "planner", kind: "plan", periodKey: "2026-w08", fetchedAt: opts.planAt ?? t90, sha256: "x", payload: { intents } });
  }
  let id: string | undefined;
  if (opts.plan === "lineup" && opts.status) {
    const r = await recordIntent(h.db, { leagueId: "hypeseason", period: { season: 2026, week: 8 }, type: "set_lineup", payload: lineup, actor: "planner", explanation: { summary } });
    id = r.action.id;
    await transition(h.db, { actionId: id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
    if (opts.status !== "awaiting_approval") await transition(h.db, { actionId: id, from: "awaiting_approval", to: "submitted", actor: "kyle:site" });
    if (opts.status === "failed" || opts.status === "confirmed") await transition(h.db, { actionId: id, from: "submitted", to: opts.status, actor: "executor:yahoo", note: opts.status === "failed" ? "a wanted move touches a locked row" : "saved and re-read", platformRef: "re-read" });
  }
  return { ...h, id };
}
const since = new Date(kickoff.getTime() - 100 * 60_000);
const at = (check: Awaited<ReturnType<typeof lineupAtLock>>, blocking: Array<{ kind: string; message: string }> = []) =>
  lockCheckPush(check, { week: 8, lockAt: kickoff, slot: "CAR@GB", now: new Date("2026-11-01T17:30:00Z"), tz: "America/Los_Angeles", blocking });

describe("the lock check, 30 minutes before a kickoff slot", () => {
  it("is booked for each T-90 only, 30 minutes before its kickoff, keyed on the kickoff", () => {
    const bookings: Booking[] = [
      { at: t90, reason: "T-90 CAR@GB", week: 8, idempotencyKey: "a" },
      { at: t90, reason: "Sunday 8:30 plan", week: 8, idempotencyKey: "b" },
      { at: new Date("2026-11-01T19:35:00Z"), reason: "T-90 KC@BUF DAL@NYG", week: 8, idempotencyKey: "c" },
    ];
    const checks = lockCheckBookings(bookings, new Date("2026-11-01T12:00:00Z"), "hypeseason");
    expect(checks.map((c) => [c.at.toISOString(), c.lockAt.toISOString(), c.slot, c.reason])).toEqual([
      ["2026-11-01T17:30:00.000Z", "2026-11-01T18:00:00.000Z", "CAR@GB", "Lock check CAR@GB"],
      ["2026-11-01T20:35:00.000Z", "2026-11-01T21:05:00.000Z", "KC@BUF DAL@NYG", "Lock check KC@BUF DAL@NYG"],
    ]);
    expect(checks[0]!.idempotencyKey).toBe("hypeseason|8|lock-check|2026-11-01T18:00:00.000Z");
    expect(lockCheckBookings(bookings, new Date("2026-11-01T17:45:00Z"), "hypeseason").map((c) => c.slot)).toEqual(["KC@BUF DAL@NYG"]);
  });

  it("still waiting for Approve: a fresh alert with Approve / Reject, the lock time in PT", async () => {
    const { db, close, id } = await setup({ plan: "lineup", status: "awaiting_approval" });
    const check = await lineupAtLock(db, { leagueId: "hypeseason", season: 2026, week: 8, since });
    expect(check).toEqual({ kind: "awaiting", actionId: id, summary });
    // No executor pass on record at all: the push says an Approve alone saves nothing.
    expect(at(check)).toEqual({ title: "Still waiting for your Approve: Week 8 lineup", body: `${summary}\nLocks at 10:00 AM (CAR@GB). Approve here, or on the site's to-do.\nNo executor pass is on record: an Approve saves nothing until the PC loop runs. Start it, or set the lineup on Yahoo yourself.`, mode: "approve", actionId: id });
    await close();
  });

  it("approved but not saved: when the executor last ran; failed: the reason; saved: nothing", async () => {
    const unsaved = await setup({ plan: "lineup", status: "submitted" });
    await unsaved.db.insert(executorLeases).values({ leagueId: "hypeseason", holder: "pc:DESKTOP:1", acquiredAt: t90, expiresAt: t90, lastPassAt: new Date("2026-11-01T16:00:00Z") });
    const u = await lineupAtLock(unsaved.db, { leagueId: "hypeseason", season: 2026, week: 8, since });
    // The loop's last pass 90 minutes before the check: it is off, and the push says what that means (Nov 22 2026).
    expect(at(u)).toMatchObject({ title: "Approved but not saved yet: Week 8 lineup", body: expect.stringContaining("Your PC loop last ran 90 minutes ago (Sun 8:00 AM): an Approve saves nothing until it runs again"), mode: "info" });
    await unsaved.close();
    const failed = await setup({ plan: "lineup", status: "failed" });
    expect(at(await lineupAtLock(failed.db, { leagueId: "hypeseason", season: 2026, week: 8, since }))).toMatchObject({ title: "Not saved: Week 8 lineup", body: expect.stringContaining("a wanted move touches a locked row") });
    await failed.close();
    const saved = await setup({ plan: "lineup", status: "confirmed" });
    const s = await lineupAtLock(saved.db, { leagueId: "hypeseason", season: 2026, week: 8, since });
    expect(s).toMatchObject({ kind: "quiet", status: "confirmed" });
    expect(at(s, [{ kind: "stale-data", message: "injuries 3 days old" }])).toBeUndefined();
    await saved.close();
  });

  it("no plan for the slot is said; a plan with nothing to change is quiet; an open exception is said first", async () => {
    const none = await setup();
    const n = await lineupAtLock(none.db, { leagueId: "hypeseason", season: 2026, week: 8, since });
    expect(n).toEqual({ kind: "no-plan" });
    expect(at(n)!.title).toBe("No lineup plan ran: Week 8 lineup");
    // An earlier plan (Thursday's) is not this slot's.
    const old = await setup({ plan: "lineup", status: "awaiting_approval", planAt: new Date("2026-10-29T22:45:00Z") });
    expect(await lineupAtLock(old.db, { leagueId: "hypeseason", season: 2026, week: 8, since })).toEqual({ kind: "no-plan" });
    const best = await setup({ plan: "nothing" });
    expect(at(await lineupAtLock(best.db, { leagueId: "hypeseason", season: 2026, week: 8, since }))).toBeUndefined();
    const held = at(n, [{ kind: "alert-failed", message: "T-90 CAR@GB: 2 moves: the alert could not be sent" }]);
    expect(held).toMatchObject({ title: "Held: the Week 8 lineup will not be saved", mode: "info" });
    expect(held!.body).toMatch(/^No lineup plan ran for this kickoff\nLocks at 10:00 AM \(CAR@GB\)\. An open exception holds every move:\n• alert-failed: T-90 CAR@GB/);
    for (const h of [none, old, best]) await h.close();
  });

  it("finds the lineup's latest revision: a failed first try never hides the live row (audit BUG-004)", async () => {
    const { db, close, id } = await setup({ plan: "lineup", status: "failed" });
    // The T-90 proposed the same lineup again as a new revision, waiting for Approve.
    const again = await recordIntent(db, { leagueId: "hypeseason", period: { season: 2026, week: 8 }, type: "set_lineup", payload: lineup, actor: "planner", explanation: { summary }, reopenTerminal: () => true });
    expect(again).toMatchObject({ created: true, revision: 2, reopenedFrom: id });
    await transition(db, { actionId: again.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
    expect(await lineupAtLock(db, { leagueId: "hypeseason", season: 2026, week: 8, since })).toEqual({ kind: "awaiting", actionId: again.action.id, summary });
    await close();
  });

  it("a run held by open exceptions says which run, what holds it and where to clear it", () => {
    const p = heldPush("hypeseason", "Sunday 8:30 plan", [{ kind: "alert-failed", message: "the alert could not be sent" }]);
    expect(p.title).toBe("hypeseason: Sunday 8:30 plan held, nothing proposed");
    expect(p.body).toBe("An open exception holds every move:\n• alert-failed: the alert could not be sent\nResolve it on the site's Exceptions page; until then no lineup is proposed and no approved move is saved.");
  });
});

describe("the PC loop's state in the lock check (Kyle, Nov 22 2026: \"Warn me right away\")", () => {
  // Nov 22: the T-30 ran at 9:30:07 AM PST; the loop's last pass was Sat Nov 21 about 7:40 PM PST.
  const lock = new Date("2026-11-22T18:00:00Z");
  const t30 = new Date("2026-11-22T17:30:07Z");
  const lastNight = new Date("2026-11-22T03:40:00Z");
  const ctx = (now: Date, extra: Record<string, unknown> = {}) => ({ week: 11, lockAt: lock, slot: "BAL@CAR", now, tz: "America/Los_Angeles", ...extra });

  it("says when the loop is off: last ran hours ago, an Approve saves nothing until it is back", () => {
    expect(executorOffLine(lastNight, t30, "America/Los_Angeles")).toBe("Your PC loop last ran 14 hours ago (Sat 7:40 PM): an Approve saves nothing until it runs again. Start it, or set the lineup on Yahoo yourself.");
    expect(executorOffLine(new Date(t30.getTime() - 5 * 60_000), t30, "America/Los_Angeles")).toBe("");
    expect(executorOffLine(lastNight, t30, "America/Los_Angeles", { cloud: true })).toBe("");
  });

  it("this morning's 9:30 push would have named the off loop; a running loop adds nothing", () => {
    const waiting = { kind: "awaiting" as const, actionId: "a1", summary: "Set lineup: Kenny Gainwell BN→W/R", lastPass: lastNight };
    expect(lockCheckPush(waiting, ctx(t30))!.body).toContain("Your PC loop last ran 14 hours ago (Sat 7:40 PM)");
    expect(lockCheckPush({ ...waiting, lastPass: new Date(t30.getTime() - 3 * 60_000) }, ctx(t30))!.body).toBe("Set lineup: Kenny Gainwell BN→W/R\nLocks at 10:00 AM (BAL@CAR). Approve here, or on the site's to-do.");
  });

  it("the final check, 10 minutes before the lock: approved but not saved, or still waiting; nothing else", () => {
    const t10 = new Date("2026-11-22T17:50:00Z");
    const unsaved = { kind: "approved-unsaved" as const, actionId: "a1", summary: "Set lineup: Kenny Gainwell BN→W/R", lastPass: lastNight };
    expect(lockCheckPush(unsaved, ctx(t10, { final: true }))).toEqual({
      title: "10 minutes to lock: Approved but not saved yet: Week 11 lineup",
      body: "Set lineup: Kenny Gainwell BN→W/R\nLocks at 10:00 AM (BAL@CAR). Your PC loop last ran 14 hours ago (Sat 7:40 PM): an Approve saves nothing until it runs again. Start it, or set the lineup on Yahoo yourself.",
      mode: "info",
    });
    expect(lockCheckPush({ kind: "awaiting", actionId: "a1", summary: "x" }, ctx(t10, { final: true }))!.title).toBe("10 minutes to lock: Still waiting for your Approve: Week 11 lineup");
    for (const quiet of [{ kind: "no-plan" as const }, { kind: "quiet" as const }, { kind: "failed" as const, actionId: "a1", summary: "x", note: "locked" }]) {
      expect(lockCheckPush(quiet, ctx(t10, { final: true }))).toBeUndefined();
    }
    // The cloud browser saving the moves: no word about the PC loop.
    expect(lockCheckPush(unsaved, ctx(t10, { final: true, cloud: true }))!.body).not.toContain("PC loop last ran");
  });

  it("is booked 10 minutes before each kickoff too, under its own key", () => {
    const bookings: Booking[] = [{ at: new Date("2026-11-22T16:30:00Z"), reason: "T-90 BAL@CAR", week: 11, idempotencyKey: "a" }];
    const final = lockCheckBookings(bookings, new Date("2026-11-22T12:00:00Z"), "hypeseason", 10);
    expect(final.map((c) => [c.at.toISOString(), c.reason, c.idempotencyKey])).toEqual([["2026-11-22T17:50:00.000Z", "Final lock check BAL@CAR", "hypeseason|11|lock-check-10|2026-11-22T18:00:00.000Z"]]);
    expect(lockCheckBookings(bookings, new Date("2026-11-22T12:00:00Z"), "hypeseason")[0]!.idempotencyKey).toBe("hypeseason|11|lock-check|2026-11-22T18:00:00.000Z");
  });

  it("one inbox row per booked check: the platform's retry reuses it, so the sweep never rings a second copy (audit BUG-074)", async () => {
    const first = { leagueId: "hypeseason", lockAt: kickoff.toISOString() };
    expect(lockCheckNoticeId(first)).toBe(`lock-check-hypeseason-${kickoff.getTime()}-first`);
    expect(lockCheckNoticeId({ ...first, final: true })).not.toBe(lockCheckNoticeId(first));
    const { db, close } = await setup();
    const notice = { leagueId: "hypeseason", group: "warning" as const, kind: "lock-check-pending", title: "Week 8 lineup: 30 minutes to lock", body: "b", dueBy: kickoff, goodUntil: kickoff };
    const id = lockCheckNoticeId(first);
    const at1 = new Date(kickoff.getTime() - 30 * 60_000);
    // Attempt 1: every channel fails, the task throws; attempt 2 a minute later gets through.
    await expect(deliverNotice(db, notice, {}, async () => { throw new Error("slack: fetch failed"); }, { now: at1, id })).rejects.toThrow();
    await deliverNotice(db, notice, {}, async () => ({ delivered: ["slack"], failed: [] }), { now: new Date(at1.getTime() + 60_000), id });
    const rows = await db.select().from(notifications);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.sentAt).toBeInstanceOf(Date);
    expect(await dueFailedRings(db, new Date(at1.getTime() + 10 * 60_000))).toEqual([]);
    await close();
  });
});
