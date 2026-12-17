/**
 * The home-screen app on the site (docs/NOTIFICATIONS-APP.md step 2): a phone signs up (`/api/push/subscribe`, this
 * site's posts only), the test push reaches it through the app channel alone and is recorded in the inbox, a phone is
 * turned off; the keys and device names.
 */
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { inboxNotices, listPushSubscriptions, savePushSubscription } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { deviceName, siteVapid } from "../lib/vapid";

const holder = vi.hoisted(() => ({ db: undefined as unknown, answer: "ok" as "ok" | "fail", payloads: [] as unknown[] }));
vi.mock("@/lib/db", () => ({ db: () => holder.db }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@fa/notify", async (orig) => ({
  ...(await orig<typeof import("@fa/notify")>()),
  sendAppPush: vi.fn(async (_v: unknown, subs: Array<{ id: string }>, payload: unknown) => {
    holder.payloads.push(payload);
    return subs.map((s) => (holder.answer === "ok" ? { id: s.id, ok: true } : { id: s.id, ok: false, error: "500 busy" }));
  }),
}));
const { POST } = await import("../app/api/push/subscribe/route");
const { sendTestPush, turnOffDevice } = await import("../app/actions");

const SITE = "https://fa.example.com";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const sub = { endpoint: "https://web.push.apple.com/QAbc", keys: { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQ", auth: "tBHItJI5svbpez7KI4CCXg" } };
// The route checks the session itself (audit H-06): the cookie is the HMAC the sign-in sets.
const SITE_SECRET = "test-site-secret";
vi.stubEnv("SITE_SECRET", SITE_SECRET);
const SESSION = createHmac("sha256", SITE_SECRET).update("session-v1").digest("hex");
const subscribe = (body: unknown, origin = SITE, cookie: string | undefined | null = `fa_session=${SESSION}`) =>
  POST(new NextRequest(`${SITE}/api/push/subscribe`, { method: "POST", body: JSON.stringify(body), headers: { origin, host: "fa.example.com", "user-agent": IPHONE, "content-type": "application/json", ...(cookie ? { cookie } : {}) } }));

async function redirectOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (e) {
    const digest = (e as { digest?: string }).digest ?? "";
    if (digest.startsWith("NEXT_REDIRECT")) return decodeURIComponent(digest.split(";")[2]!).replace(/\+/g, " ");
    throw e;
  }
  throw new Error("no redirect");
}

describe("signing a phone up", () => {
  it("stores this site's post as the phone's subscription, named from its browser; refuses another site's and a bad one", async () => {
    const h = await openMemoryDb();
    holder.db = h.db;
    const ok = await subscribe(sub);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ ok: true, device: "iPhone" });
    expect((await listPushSubscriptions(h.db)).map((s) => s.endpoint)).toEqual([sub.endpoint]);
    expect((await subscribe(sub, "https://evil.example")).status).toBe(403);
    // Without the session cookie, or with a forged one, nothing is stored (audit H-06).
    const other = { ...sub, endpoint: "https://web.push.apple.com/Other" };
    for (const cookie of ["", "fa_session=forged"]) expect((await subscribe(other, SITE, cookie || null)).status).toBe(401);
    const bad = await subscribe({ endpoint: "http://insecure.example/x", keys: sub.keys });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ ok: false, error: "That is not a push endpoint." });
    // JSON that is not an object is a 400, not an unhandled 500 (audit BUG-202).
    for (const body of [null, "x", 3, []]) {
      const r = await subscribe(body);
      expect(r.status, JSON.stringify(body)).toBe(400);
    }
    expect((await listPushSubscriptions(h.db)).map((s) => s.endpoint)).toEqual([sub.endpoint]);
    await h.close();
  });
});

describe("the test push and turning a phone off", () => {
  it("says what is missing: the keys, then a phone", async () => {
    const h = await openMemoryDb();
    holder.db = h.db;
    const f = new FormData();
    f.set("back", "/devices");
    delete process.env.VAPID_PUBLIC_KEY;
    // The keys are also derived from APPROVAL_SECRET: a shell that exports it must not change this test (audit, Dec 1 2026).
    delete process.env.APPROVAL_SECRET;
    expect(await redirectOf(() => sendTestPush(f))).toMatch(/push keys are not set on the site yet: APPROVAL_SECRET or the VAPID pair/);
    process.env.VAPID_PUBLIC_KEY = "pub";
    process.env.VAPID_PRIVATE_KEY = "priv";
    expect(await redirectOf(() => sendTestPush(f))).toMatch(/No phone is signed up/);
    await h.close();
  });

  it("sends through the app alone, recorded in the inbox; a phone that did not take it says so; Turn off stops it", async () => {
    const h = await openMemoryDb();
    holder.db = h.db;
    holder.payloads = [];
    process.env.VAPID_PUBLIC_KEY = "pub";
    process.env.VAPID_PRIVATE_KEY = "priv";
    const phone = await savePushSubscription(h.db, { endpoint: sub.endpoint, ...sub.keys, device: "iPhone" });
    const f = new FormData();
    f.set("back", "/devices");
    holder.answer = "ok";
    expect(await redirectOf(() => sendTestPush(f))).toBe("/devices?flash=Sent to 1 of 1 phone.&tone=good");
    const [row] = await inboxNotices(h.db);
    expect(row).toMatchObject({ kind: "app-test", leagueId: null, delivery: "ring", channels: ["app"] });
    expect(holder.payloads[0]).toMatchObject({ title: "Test from the app", url: `/n/${row!.id}`, badge: 0 });
    expect((await listPushSubscriptions(h.db))[0]?.lastOkAt).toBeInstanceOf(Date);
    holder.answer = "fail";
    // The push service's own words stay out of the address (audit B-32): a fixed sentence, the detail in the log.
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failed = await redirectOf(() => sendTestPush(f));
    expect(failed).toBe("/devices?flash=Not delivered: the phone refused it. Open the app on the phone and turn notifications on again.&tone=bad");
    expect(failed).not.toMatch(/500|busy/);
    expect(logged.mock.calls.join(" ")).toMatch(/500 busy/);
    logged.mockRestore();
    const off = new FormData();
    off.set("id", phone.id);
    off.set("back", "/devices");
    expect(await redirectOf(() => turnOffDevice(off))).toMatch(/Turned off/);
    expect(await redirectOf(() => turnOffDevice(off))).toMatch(/Already off/);
    expect(await redirectOf(() => sendTestPush(f))).toMatch(/No phone is signed up/);
    delete process.env.VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
    await h.close();
  });
});

describe("the keys and the device names", () => {
  it("reads both keys or none, the site as the sender", () => {
    expect(siteVapid({})).toBeUndefined();
    expect(siteVapid({ VAPID_PUBLIC_KEY: "p" })).toBeUndefined();
    expect(siteVapid({ VAPID_PUBLIC_KEY: "p", VAPID_PRIVATE_KEY: "k" })).toEqual({ publicKey: "p", privateKey: "k", subject: "https://fantasy-autopilot-nine.vercel.app" });
    expect(siteVapid({ VAPID_PUBLIC_KEY: "p", VAPID_PRIVATE_KEY: "k", APPROVAL_BASE_URL: "https://x.example" })?.subject).toBe("https://x.example");
  });
  it("names a phone from its browser", () => {
    expect(deviceName(IPHONE)).toBe("iPhone");
    expect(deviceName("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130")).toBe("Windows PC");
    expect(deviceName(undefined)).toBe("This device");
  });
});

describe("the phone's own state", () => {
  it("the page's endpoint hash is the SHA-256 the browser computes, so a subscription the site holds as off reads off", async () => {
    const { endpointHash } = await import("../lib/push-endpoint");
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(sub.endpoint));
    const browser = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
    expect(endpointHash(sub.endpoint)).toBe(browser);
    expect(endpointHash(`${sub.endpoint}x`)).not.toBe(browser);
  });
});
