import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_RING,
  SettingsError,
  CHANNEL_FAILED,
  clearNoticesBefore,
  deliverNotice,
  exceptions,
  openExceptions,
  deliveryFor,
  claimHeldNotices,
  dueFailedRings,
  dueHeldNotices,
  goodUntilOf,
  releaseHeldClaim,
  inboxNotices,
  leagues,
  markNoticesRead,
  markNoticesSent,
  noteChannelHealth,
  noticeById,
  noticeGroups,
  noticeSeasonStart,
  notifications,
  quietUntil,
  recordIntent,
  ringFor,
  unreadNoticeCounts,
  updateNotifyGroups,
} from "../src/index";
import { openMemoryDb } from "../src/testing";

async function setup() {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values([
    { id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo" },
    { id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" },
  ]);
  return h;
}

// Thu Nov 5 2026, PST (UTC-8): 2 PM, 11:30 PM, and 3 AM Friday.
const afternoon = new Date("2026-11-05T22:00:00Z");
const lateNight = new Date("2026-11-06T07:30:00Z");
const earlyMorning = new Date("2026-11-06T11:00:00Z");
const sevenAm = new Date("2026-11-06T15:00:00Z");
const sent = { delivered: ["ntfy", "slack"], failed: [] };

describe("quiet hours, 11 PM-7 AM Pacific", () => {
  it("are over at the next 7 AM, before or after midnight, and absent in the day", () => {
    expect(quietUntil(afternoon)).toBeUndefined();
    expect(quietUntil(lateNight)?.toISOString()).toBe(sevenAm.toISOString());
    expect(quietUntil(earlyMorning)?.toISOString()).toBe(sevenAm.toISOString());
    expect(quietUntil(new Date("2026-11-06T06:59:00Z"))).toBeUndefined(); // 10:59 PM
    expect(quietUntil(new Date("2026-11-06T15:00:00Z"))).toBeUndefined(); // 7:00 AM sharp
  });
  it("follow the clock across a DST change (Sun Nov 1 2026: 7 AM PST is 15:00 UTC; Sat Oct 31 7 AM PDT is 14:00 UTC)", () => {
    expect(quietUntil(new Date("2026-11-01T07:00:00Z"))?.toISOString()).toBe("2026-11-01T15:00:00.000Z"); // Sat 11 PM PDT
    expect(quietUntil(new Date("2026-10-31T08:00:00Z"))?.toISOString()).toBe("2026-10-31T14:00:00.000Z"); // Sat 1 AM PDT
  });
});

describe("how a push goes out", () => {
  it("rings, waits for 7 AM, or stays in the inbox; a push due before 7 AM still rings", () => {
    expect(deliveryFor({ group: "warning" }, "ring", afternoon)).toEqual({ delivery: "ring" });
    expect(deliveryFor({ group: "report" }, "inbox", afternoon)).toEqual({ delivery: "inbox" });
    expect(deliveryFor({ group: "intel" }, "ring", lateNight)).toEqual({ delivery: "held", heldUntil: sevenAm });
    expect(deliveryFor({ group: "decision", dueBy: new Date("2026-11-06T13:30:00Z") }, "ring", lateNight)).toEqual({ delivery: "ring" });
    expect(deliveryFor({ group: "decision", dueBy: new Date("2026-11-06T20:00:00Z") }, "ring", lateNight)).toEqual({ delivery: "held", heldUntil: sevenAm });
    expect(deliveryFor({ group: "decision" }, "ring", lateNight)).toEqual({ delivery: "held", heldUntil: sevenAm });
    expect(deliveryFor({ group: "decision", dueBy: new Date("2026-11-06T13:30:00Z") }, "inbox", lateNight)).toEqual({ delivery: "inbox" });
    expect(deliveryFor({ group: "report", alwaysRings: true }, "inbox", lateNight)).toEqual({ delivery: "ring" });
    // The lock check's warning before a 6:30 AM London kickoff rings; the same warning without a lock waits.
    expect(deliveryFor({ group: "warning", dueBy: new Date("2026-11-06T14:30:00Z") }, "ring", earlyMorning)).toEqual({ delivery: "ring" });
    expect(deliveryFor({ group: "warning" }, "ring", earlyMorning)).toEqual({ delivery: "held", heldUntil: sevenAm });
  });
  it("defaults to Kyle's choice: reminders and reports in the inbox, the rest ring", () => {
    expect(DEFAULT_RING).toEqual({ decision: "ring", warning: "ring", outcome: "ring", intel: "ring", reminder: "inbox", report: "inbox" });
    expect(ringFor({ notify: { groups: { intel: "inbox", report: "ring" } } }, "intel")).toBe("inbox");
    expect(ringFor({ notify: { groups: { intel: "inbox" } } }, "outcome")).toBe("ring");
    expect(ringFor({ notify: { groups: { intel: "loud" as "ring" } } }, "intel")).toBe("ring");
  });
});

describe("deliverNotice", () => {
  it("records every push, then rings it, holds it or leaves it in the inbox by the league's switch", async () => {
    const { db } = await setup();
    await updateNotifyGroups(db, "hawks", { intel: "inbox" });
    const send = vi.fn(async () => sent);
    const rang = await deliverNotice(db, { leagueId: "hypeseason", group: "outcome", kind: "saved", title: "Saved on Yahoo", body: "Week 9 lineup" }, { title: "Saved on Yahoo" }, send, { now: afternoon });
    expect(rang.delivery).toBe("ring");
    expect(send).toHaveBeenCalledTimes(1);
    const quiet = await deliverNotice(db, { leagueId: "hawks", group: "intel", kind: "league-talk", title: "League talk", body: "x", path: "/l/hawks/league" }, {}, send, { now: afternoon });
    expect(quiet.delivery).toBe("inbox");
    const held = await deliverNotice(db, { leagueId: "hypeseason", group: "warning", kind: "held", title: "Held", body: "y" }, { title: "Held" }, send, { now: lateNight });
    expect(held.delivery).toBe("held");
    const report = await deliverNotice(db, { leagueId: "hypeseason", group: "report", kind: "scorecard", title: "Graded week 9", body: "z" }, {}, send, { now: afternoon });
    expect(report.delivery).toBe("inbox");
    expect(send).toHaveBeenCalledTimes(1);
    const row = await noticeById(db, rang.id!);
    expect(row).toMatchObject({ delivery: "ring", channels: ["ntfy", "slack"], error: null });
    expect(row?.sentAt).toBeInstanceOf(Date);
    const all = await inboxNotices(db);
    expect(all[0]?.kind).toBe("held"); // the newest
    expect(all.map((r) => r.kind).sort()).toEqual(["held", "league-talk", "saved", "scorecard"]);
    expect((await inboxNotices(db, { leagueId: "hawks" })).map((r) => r.kind)).toEqual(["league-talk"]);
  });

  it("notes a push no channel took and throws it on, as a push always did", async () => {
    const { db } = await setup();
    const out = deliverNotice(db, { leagueId: "hypeseason", group: "warning", kind: "held", title: "Held", body: "b" }, {}, async () => {
      throw new Error("ntfy: 429; slack: not_authed");
    }, { now: afternoon });
    await expect(out).rejects.toThrow(/429/);
    const [row] = await inboxNotices(db);
    expect(row).toMatchObject({ delivery: "ring", sentAt: null, error: "ntfy: 429; slack: not_authed" });
  });

  it("a ring-now push no channel took is tried again by the sweep for three hours, claimed like a held one (audit R-18)", async () => {
    const { db } = await setup();
    const fail = async () => {
      throw new Error("slack: fetch failed; app: 503");
    };
    await expect(deliverNotice(db, { leagueId: "hypeseason", group: "decision", kind: "approve", title: "Approve this bid", body: "b" }, { ntfy: { title: "Approve this bid", body: "b" } }, fail, { now: afternoon })).rejects.toThrow();
    // One that rang is never taken, nor one left in the inbox.
    await deliverNotice(db, { leagueId: "hypeseason", group: "outcome", kind: "saved", title: "Saved", body: "b" }, {}, async () => ({ delivered: ["slack"], failed: [] }), { now: afternoon });
    const mins = (m: number) => new Date(afternoon.getTime() + m * 60_000);
    // Its first minutes belong to the job that sent it.
    expect(await dueFailedRings(db, mins(4))).toEqual([]);
    expect((await dueFailedRings(db, mins(6))).map((n) => n.title)).toEqual(["Approve this bid"]);
    // Two sweeps at one moment: one gets it.
    const both = await Promise.all([claimHeldNotices(db, mins(15)), claimHeldNotices(db, mins(15))]);
    expect(both.map((b) => b.length).sort()).toEqual([0, 1]);
    const mine = both.find((b) => b.length)!;
    expect(mine[0]).toMatchObject({ delivery: "ring", heldUntil: null });
    expect(await claimHeldNotices(db, mins(16))).toEqual([]);
    // The retry failed too: handed back, due at the next sweep.
    await releaseHeldClaim(db, [{ id: mine[0]!.id, heldUntil: mins(15) }], "still failing");
    expect(await claimHeldNotices(db, mins(30))).toHaveLength(1);
    // It went out: never again. And after three hours an unsent one is left to the inbox.
    await markNoticesSent(db, [mine[0]!.id], { delivered: ["slack"], failed: [] }, mins(31));
    expect(await dueFailedRings(db, mins(60))).toEqual([]);
    await expect(deliverNotice(db, { leagueId: "hypeseason", group: "warning", kind: "late", title: "Late", body: "b" }, {}, fail, { now: afternoon })).rejects.toThrow();
    expect((await dueFailedRings(db, mins(179))).map((n) => n.title)).toEqual(["Late"]);
    expect(await dueFailedRings(db, mins(181))).toEqual([]);
  });

  it("a push past its good-until time is never rung again, by the sweep or the 7 AM release (audit BUG-059)", async () => {
    const { db } = await setup();
    const mins = (m: number) => new Date(afternoon.getTime() + m * 60_000);
    const fail = async () => {
      throw new Error("slack: fetch failed");
    };
    // A final lock check at 9:50 for a 10:00 lock (here: afternoon + 10 minutes) fails on every channel.
    const lock = mins(10);
    await expect(deliverNotice(db, { leagueId: "hypeseason", group: "warning", kind: "lock-check-final-pending", title: "10 minutes to lock", body: "b", dueBy: lock, goodUntil: lock }, { ntfy: { title: "10 minutes to lock", body: "b" } }, fail, { now: afternoon })).rejects.toThrow();
    const [row] = await inboxNotices(db);
    expect(goodUntilOf((await db.select().from(notifications))[0]!)).toEqual(lock);
    expect(row).toMatchObject({ delivery: "ring", sentAt: null });
    // Before the lock the sweep may still ring it; after the lock it is left in the inbox.
    expect((await dueFailedRings(db, mins(6))).map((n) => n.title)).toEqual(["10 minutes to lock"]);
    expect(await dueFailedRings(db, mins(15))).toEqual([]);
    expect(await claimHeldNotices(db, mins(15))).toEqual([]);
    // A held push the same: good until 6:50 AM, it is not released at 7.
    await deliverNotice(db, { leagueId: "hawks", group: "intel", kind: "talk", title: "stale", body: "s", goodUntil: new Date(sevenAm.getTime() - 10 * 60_000) }, { ntfy: { title: "stale", body: "s" } }, async () => sent, { now: lateNight });
    await deliverNotice(db, { leagueId: "hawks", group: "intel", kind: "talk", title: "fresh", body: "f", goodUntil: new Date(sevenAm.getTime() + 3_600_000) }, { ntfy: { title: "fresh", body: "f" } }, async () => sent, { now: lateNight });
    expect((await dueHeldNotices(db, sevenAm)).map((n) => n.title)).toEqual(["fresh"]);
    // The stored message keeps what the channels need; the time rides beside it.
    expect((await dueHeldNotices(db, sevenAm))[0]!.message).toEqual({ ntfy: { title: "fresh", body: "f" }, goodUntil: new Date(sevenAm.getTime() + 3_600_000).toISOString() });
  });

  it("a channel failing while another delivers opens one exception, never blocking; its next delivery closes it (audit BUG-084)", async () => {
    const { db } = await setup();
    const half = { delivered: ["slack"], failed: [{ channel: "app", error: "410 gone" }] };
    const first = await deliverNotice(db, { leagueId: "hypeseason", group: "outcome", kind: "saved", title: "a", body: "b" }, {}, async () => half, { now: afternoon });
    expect(first.newlyFailing).toEqual(["app"]);
    const again = await deliverNotice(db, { leagueId: "hypeseason", group: "outcome", kind: "saved", title: "a", body: "b" }, {}, async () => half, { now: afternoon });
    expect(again.newlyFailing).toBeUndefined();
    const open = await db.select().from(exceptions);
    expect(open.map((e) => [e.kind, e.status, e.message])).toEqual([[CHANNEL_FAILED, "open", "app is not delivering pushes: 410 gone"]]);
    expect(await openExceptions(db, "hypeseason")).toEqual([]);
    await deliverNotice(db, { leagueId: "hypeseason", group: "outcome", kind: "saved", title: "a", body: "b" }, {}, async () => ({ delivered: ["slack", "app"], failed: [] }), { now: afternoon });
    expect((await db.select().from(exceptions)).map((e) => e.status)).toEqual(["resolved"]);
  });

  it("an exception for a channel no longer set up closes with the next push that names the channels (audit BUG-204)", async () => {
    const { db } = await setup();
    const notice = { leagueId: "hypeseason", group: "outcome" as const, kind: "saved", title: "a", body: "b" };
    await deliverNotice(db, notice, {}, async () => ({ delivered: ["slack"], failed: [{ channel: "ntfy", error: "429 quota" }, { channel: "app", error: "410 gone" }] }), { now: afternoon });
    expect((await db.select().from(exceptions)).filter((e) => e.status === "open")).toHaveLength(2);
    // A send that does not say which channels it tried (the site's test push, app only) closes nothing.
    await deliverNotice(db, notice, {}, async () => ({ delivered: ["slack"], failed: [] }), { now: afternoon });
    expect((await db.select().from(exceptions)).filter((e) => e.status === "open")).toHaveLength(2);
    // ntfy turned off (NTFY_ON) and the phone's subscription gone: the next push tries Slack only, and both close.
    await deliverNotice(db, notice, {}, async () => ({ delivered: ["slack"], failed: [], configured: ["slack"] }), { now: afternoon });
    const rows = await db.select().from(exceptions);
    expect(rows.map((e) => e.status)).toEqual(["resolved", "resolved"]);
    expect(rows.map((e) => e.resolution).sort()).toEqual(["app is no longer set up as a push channel", "ntfy is no longer set up as a push channel"]);
    // The same from a held push's release.
    await deliverNotice(db, notice, {}, async () => ({ delivered: ["slack"], failed: [{ channel: "ntfy", error: "429 quota" }] }), { now: afternoon });
    const held = await deliverNotice(db, { ...notice, group: "intel" }, {}, async () => sent, { now: lateNight });
    await markNoticesSent(db, [held.id!], { delivered: ["slack"], failed: [], configured: ["slack", "app"] }, sevenAm);
    expect((await db.select().from(exceptions)).every((e) => e.status === "resolved")).toBe(true);
  });

  it("two failures of one channel at once, with different errors, open one exception (audit BUG-208)", async () => {
    const { db } = await setup();
    const answers = await Promise.all([
      noteChannelHealth(db, { delivered: ["app"], failed: [{ channel: "slack", error: "ratelimited" }] }),
      noteChannelHealth(db, { delivered: ["app"], failed: [{ channel: "slack", error: "not_authed" }] }),
    ]);
    expect(answers.flat()).toEqual(["slack"]);
    const rows = await db.select().from(exceptions);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.message).toMatch(/^slack is not delivering pushes: (ratelimited|not_authed)$/);
  });

  it("every channel failing opens an exception for each, so a dead Slack is on the to-do (audit BUG-084)", async () => {
    const { db } = await setup();
    const refused = Object.assign(new Error("slack: not_authed"), { failed: [{ channel: "slack", error: "not_authed" }] });
    await expect(deliverNotice(db, { leagueId: "hawks", group: "warning", kind: "held", title: "t", body: "b" }, {}, async () => Promise.reject(refused), { now: afternoon })).rejects.toThrow(/not_authed/);
    expect((await db.select().from(exceptions)).map((e) => e.message)).toEqual(["slack is not delivering pushes: not_authed"]);
  });

  it("never stops a push: when the row cannot be written, the push rings even at night", async () => {
    const { db } = await setup();
    const broken = new Proxy(db, { get: (t, k) => (k === "insert" ? () => ({ values: async () => Promise.reject(new Error("db down")) }) : Reflect.get(t, k)) });
    const send = vi.fn(async () => sent);
    const warn = vi.fn();
    const out = await deliverNotice(broken as typeof db, { leagueId: "hypeseason", group: "intel", kind: "scan", title: "t", body: "b" }, {}, send, { now: lateNight, warn });
    expect(out).toEqual({ id: undefined, delivery: "ring", result: sent });
    expect(send).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/rings anyway/), expect.anything());
  });

  it("takes the group's default for a league not in the database", async () => {
    const { db } = await setup();
    const out = await deliverNotice(db, { leagueId: "golf", group: "report", kind: "r", title: "t", body: "b" }, {}, async () => sent, { now: afternoon });
    expect(out.delivery).toBe("inbox");
  });
});

describe("held pushes and the inbox", () => {
  it("lists held pushes once 7 AM has come, until they are marked sent; old ones stop being retried", async () => {
    const { db } = await setup();
    const a = await deliverNotice(db, { leagueId: "hawks", group: "intel", kind: "talk", title: "a", body: "a" }, { title: "a" }, async () => sent, { now: lateNight });
    await deliverNotice(db, { leagueId: "hawks", group: "intel", kind: "talk", title: "old", body: "o" }, {}, async () => sent, { now: new Date(lateNight.getTime() - 3 * 86_400_000) });
    expect(await dueHeldNotices(db, earlyMorning)).toEqual([]);
    const due = await dueHeldNotices(db, sevenAm);
    expect(due.map((r) => r.title)).toEqual(["a"]);
    expect(due[0]!.message).toEqual({ title: "a" });
    await markNoticesSent(db, [a.id!], sent, sevenAm);
    expect(await dueHeldNotices(db, sevenAm)).toEqual([]);
    // Marked once: a later mark (a second release) keeps when and where it first went (audit BUG-200).
    await markNoticesSent(db, [a.id!], { delivered: ["app"], failed: [] }, new Date(sevenAm.getTime() + 15 * 60_000));
    expect(await noticeById(db, a.id!)).toMatchObject({ sentAt: sevenAm, channels: ["ntfy", "slack"] });
  });

  it("shows the move each row is about, counts and marks unread rows", async () => {
    const { db } = await setup();
    const { action } = await recordIntent(db, { leagueId: "hypeseason", period: { season: 2026, week: 9 }, type: "set_lineup", payload: { lineup: [] }, actor: "planner" });
    await deliverNotice(db, { leagueId: "hypeseason", group: "decision", kind: "nfl-plan", title: "Week 9", body: "b", actionId: action.id }, {}, async () => sent, { now: afternoon });
    await deliverNotice(db, { leagueId: "hawks", group: "outcome", kind: "lineup", title: "Hawks", body: "b" }, {}, async () => sent, { now: afternoon });
    await deliverNotice(db, { leagueId: null, group: "report", kind: "push-test", title: "Test", body: "b" }, {}, async () => sent, { now: afternoon });
    const [hs] = await inboxNotices(db, { leagueId: "hypeseason" });
    expect(hs?.action).toEqual({ id: action.id, status: "proposed", type: "set_lineup" });
    expect(Object.fromEntries(await unreadNoticeCounts(db))).toEqual({ hypeseason: 1, hawks: 1, null: 1 });
    expect(await markNoticesRead(db, { leagueId: "hawks" })).toBe(1);
    expect(await markNoticesRead(db, { ids: [hs!.id] })).toBe(1);
    expect(await markNoticesRead(db, { ids: [] })).toBe(0);
    expect(Object.fromEntries(await unreadNoticeCounts(db))).toEqual({ null: 1 });
  });

  it("keeps a league's season: rows from before its start are cleared, other leagues untouched", async () => {
    const { db } = await setup();
    await db.insert(notifications).values([
      { id: "old", leagueId: "hypeseason", group: "report", kind: "r", title: "t", body: "b", delivery: "inbox", createdAt: new Date("2026-01-20T12:00:00Z") },
      { id: "new", leagueId: "hypeseason", group: "report", kind: "r", title: "t", body: "b", delivery: "inbox", createdAt: new Date("2026-09-20T12:00:00Z") },
      { id: "hawks", leagueId: "hawks", group: "report", kind: "r", title: "t", body: "b", delivery: "inbox", createdAt: new Date("2026-01-20T12:00:00Z") },
    ]);
    expect(noticeSeasonStart("nfl", 2026).toISOString()).toBe("2026-08-01T07:00:00.000Z");
    expect(noticeSeasonStart("nba", 2027).toISOString()).toBe("2026-08-01T07:00:00.000Z");
    expect(noticeSeasonStart("mlb", 2027).toISOString()).toBe("2026-11-01T07:00:00.000Z");
    expect(await clearNoticesBefore(db, "hypeseason", noticeSeasonStart("nfl", 2026))).toBe(1);
    expect((await inboxNotices(db)).map((r) => r.id).sort()).toEqual(["hawks", "new"]);
  });
});

describe("updateNotifyGroups", () => {
  it("sets a league's switches, keeps the rest of its settings, and refuses a bad group or value", async () => {
    const { db } = await setup();
    await db.update(leagues).set({ settings: { strategy: "compete", automation: { set_lineup: "approve" } } });
    expect(await updateNotifyGroups(db, "hypeseason", { report: "ring", outcome: "inbox" })).toEqual({ ...DEFAULT_RING, report: "ring", outcome: "inbox" });
    const [row] = await db.select({ settings: leagues.settings }).from(leagues).where((await import("drizzle-orm")).eq(leagues.id, "hypeseason"));
    expect(row?.settings.automation).toEqual({ set_lineup: "approve" });
    expect(noticeGroups(row?.settings).report).toBe("ring");
    await expect(updateNotifyGroups(db, "hypeseason", { loud: "ring" })).rejects.toThrow(SettingsError);
    await expect(updateNotifyGroups(db, "hypeseason", { report: "loud" })).rejects.toThrow(/ring or inbox/);
    expect(noticeGroups(undefined)).toEqual(DEFAULT_RING);
  });
});
