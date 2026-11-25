/**
 * The app's own web push in every job's push (docs/NOTIFICATIONS-APP.md step 2): off until the VAPID keys are set and a
 * phone has signed up; then each push reaches the phones too, its tap opening the inbox row (`/n/<id>`) and its badge the
 * count of what waits on Kyle; a phone the push service reports gone is switched off.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activePushSubscriptions, exceptions, inboxNotices, leagues, listPushSubscriptions, savePushSubscription } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";

const sent = vi.hoisted(() => ({ calls: [] as Array<{ subs: string[]; payload: { title: string; url: string; badge?: number; tag?: string } }>, answer: "ok" as "ok" | "gone" }));
vi.mock("@fa/notify", async (orig) => ({
  ...(await orig<typeof import("@fa/notify")>()),
  sendAppPush: vi.fn(async (_vapid: unknown, subs: Array<{ id: string }>, payload: { title: string; url: string; badge?: number }) => {
    sent.calls.push({ subs: subs.map((s) => s.id), payload });
    return subs.map((s) => (sent.answer === "ok" ? { id: s.id, ok: true } : { id: s.id, ok: false, gone: true, error: "410 Gone" }));
  }),
}));
const { appChannel, push } = await import("../src/lib/push");

const DAYTIME = new Date("2026-11-05T22:00:00Z");
const phone = { endpoint: "https://web.push.apple.com/QAbc", p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQ", auth: "tBHItJI5svbpez7KI4CCXg", device: "iPhone" };
const KEYS = ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "SLACK_BOT_TOKEN", "SLACK_CHANNEL", "NTFY_ON"] as const;
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

describe("the app channel", () => {
  beforeEach(() => {
    for (const k of KEYS) delete process.env[k];
    process.env.NTFY_ON = "1"; // ntfy as the other channel here (off by default since Nov 13 2026)
    sent.calls = [];
    sent.answer = "ok";
  });
  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
  const ntfyOk = (async () => new Response("ok")) as unknown as typeof fetch;

  it("is off without the keys, and without a phone signed up", async () => {
    const { db, close } = await openMemoryDb();
    expect(await appChannel(db, { url: "/inbox" })).toBeUndefined();
    process.env.VAPID_PUBLIC_KEY = "pub";
    process.env.VAPID_PRIVATE_KEY = "priv";
    expect(await appChannel(db, { url: "/inbox" })).toBeUndefined();
    await savePushSubscription(db, phone);
    expect(await appChannel(db, { url: "/inbox" })).toBeDefined();
    await close();
  });

  it("joins every push once both are there: the tap opens the inbox row, the badge counts what waits", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" });
    process.env.VAPID_PUBLIC_KEY = "pub";
    process.env.VAPID_PRIVATE_KEY = "priv";
    const sub = await savePushSubscription(db, phone);
    const out = await push(db, { leagueId: "hawks", group: "outcome", kind: "hawks-lineup-outcome", actionId: "a1" }, { ntfy: { topic: "t", title: "Hawks: lineup saved", body: "b" } }, { fetch: ntfyOk, now: DAYTIME });
    expect(out.delivered).toEqual(["ntfy", "app"]);
    const [row] = await inboxNotices(db);
    expect(sent.calls).toEqual([{ subs: [sub.id], payload: { title: "Hawks: lineup saved", body: "b", url: `/n/${row!.id}`, tag: "move-a1", badge: 0 } }]);
    expect(row?.channels).toEqual(["ntfy", "app"]);
    // The push service says the phone is gone: it is switched off, and the next push goes without it.
    sent.answer = "gone";
    const second = await push(db, { leagueId: "hawks", group: "outcome", kind: "k" }, { ntfy: { topic: "t", title: "T", body: "b" } }, { fetch: ntfyOk, now: DAYTIME });
    expect(second.delivered).toEqual(["ntfy"]);
    expect(second.failed[0]).toMatchObject({ channel: "app" });
    expect(await activePushSubscriptions(db)).toEqual([]);
    expect((await listPushSubscriptions(db))[0]?.lastError).toBe("410 Gone");
    expect((await db.select().from(exceptions)).map((e) => [e.kind, e.status, e.message])).toEqual([["push-channel-failed", "open", "app is not delivering pushes: 410 Gone"]]);
    // With no phone left the app is no longer a channel: the next push closes its exception (audit BUG-204).
    await push(db, { leagueId: "hawks", group: "outcome", kind: "k" }, { ntfy: { topic: "t", title: "T2", body: "b" } }, { fetch: ntfyOk, now: DAYTIME });
    expect((await db.select().from(exceptions)).map((e) => [e.status, e.resolution])).toEqual([["resolved", "app is no longer set up as a push channel"]]);
    await close();
  });
});
