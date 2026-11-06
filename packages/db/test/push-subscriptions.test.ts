import { describe, expect, it } from "vitest";
import {
  PushSubscriptionError,
  activePushSubscriptions,
  checkPushSubscription,
  disablePushSubscription,
  exceptions,
  leagues,
  listPushSubscriptions,
  markPushResults,
  recordIntent,
  savePushSubscription,
  transition,
  waitingOnKyleCount,
} from "../src/index";
import { openMemoryDb } from "../src/testing";

const phone = { endpoint: "https://web.push.apple.com/QAbc123", p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg", device: "iPhone" };

describe("push subscriptions", () => {
  it("takes only an https endpoint with both keys", () => {
    expect(checkPushSubscription(phone)).toEqual(phone);
    expect(() => checkPushSubscription({ ...phone, endpoint: "http://web.push.apple.com/x" })).toThrow(PushSubscriptionError);
    expect(() => checkPushSubscription({ ...phone, endpoint: "not a url" })).toThrow(/not a push endpoint/);
    expect(() => checkPushSubscription({ ...phone, auth: "" })).toThrow(/keys/);
    expect(() => checkPushSubscription({ ...phone, p256dh: "<script>" })).toThrow(/keys/);
    expect(checkPushSubscription({ ...phone, device: "" }).device).toBe("This phone");
  });

  it("signs a phone up once, takes it back on when it signs up again, and turns it off when gone", async () => {
    const { db, close } = await openMemoryDb();
    const a = await savePushSubscription(db, phone);
    expect((await activePushSubscriptions(db)).map((s) => s.id)).toEqual([a.id]);
    await markPushResults(db, [{ id: a.id, ok: true }], new Date("2026-11-05T22:00:00Z"));
    expect((await listPushSubscriptions(db))[0]?.lastOkAt?.toISOString()).toBe("2026-11-05T22:00:00.000Z");
    await markPushResults(db, [{ id: a.id, ok: false, error: "500 busy" }]);
    expect(await activePushSubscriptions(db)).toHaveLength(1);
    await markPushResults(db, [{ id: a.id, ok: false, gone: true, error: "410 Gone" }]);
    expect(await activePushSubscriptions(db)).toEqual([]);
    const again = await savePushSubscription(db, { ...phone, auth: "newAuthKey123" });
    expect(again.id).toBe(a.id);
    expect(again).toMatchObject({ auth: "newAuthKey123", disabledAt: null, lastError: null });
    expect(await disablePushSubscription(db, a.id)).toBe(true);
    expect(await disablePushSubscription(db, a.id)).toBe(false);
    expect(await listPushSubscriptions(db)).toHaveLength(1);
    await close();
  });
});

describe("waitingOnKyleCount: the app's badge", () => {
  it("counts what the to-do's Needs you shows: open exceptions, moves awaiting Approve (not expired) or by hand", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hypeseason", name: "H", sport: "nfl", platform: "yahoo" });
    const now = new Date("2026-11-05T22:00:00Z");
    expect(await waitingOnKyleCount(db, now)).toBe(0);
    const mk = async (n: number, to: "awaiting_approval" | "alerted" | "submitted", expires?: Date) => {
      const r = await recordIntent(db, { leagueId: "hypeseason", period: { season: 2026, week: n }, type: "set_lineup", payload: { n }, actor: "planner", ...(expires ? { approvalExpiresAt: expires } : {}) });
      await transition(db, { actionId: r.action.id, from: "proposed", to: to === "submitted" ? "awaiting_approval" : to, actor: "notifier" });
      if (to === "submitted") await transition(db, { actionId: r.action.id, from: "awaiting_approval", to: "submitted", actor: "kyle" });
    };
    await mk(1, "awaiting_approval", new Date("2026-11-06T01:00:00Z"));
    await mk(2, "awaiting_approval", new Date("2026-11-05T20:00:00Z")); // expired
    await mk(3, "alerted");
    await mk(4, "submitted");
    await db.insert(exceptions).values({ id: "x1", leagueId: "hypeseason", kind: "login-required", message: "m", status: "open" });
    expect(await waitingOnKyleCount(db, now)).toBe(3);
    await close();
  });
});
