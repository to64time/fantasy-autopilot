import { describe, expect, it, vi } from "vitest";
import { appPayload, newVapidKeys, sendAppPush, sendPush } from "../src/index";

const vapid = { publicKey: "pub", privateKey: "priv", subject: "https://fa.example.com" };
const subs = [
  { id: "a", endpoint: "https://web.push.apple.com/a", p256dh: "k1", auth: "s1" },
  { id: "b", endpoint: "https://web.push.apple.com/b", p256dh: "k2", auth: "s2" },
  { id: "c", endpoint: "https://web.push.apple.com/c", p256dh: "k3", auth: "s3" },
];

describe("the app's web push", () => {
  it("sends one payload to every phone, signed with the site's keys; a 410 means the phone is gone", async () => {
    const send = vi.fn(async (sub: { endpoint: string }) => {
      if (sub.endpoint.endsWith("/b")) throw Object.assign(new Error("Received unexpected response code"), { statusCode: 410 });
      if (sub.endpoint.endsWith("/c")) throw Object.assign(new Error("timeout"), {});
      return {};
    });
    const out = await sendAppPush(vapid, subs, { title: "Saved on Yahoo", body: "Week 9 lineup", url: "/n/1", badge: 2 }, send);
    expect(out).toEqual([
      { id: "a", ok: true },
      { id: "b", ok: false, gone: true, error: "410 Received unexpected response code" },
      { id: "c", ok: false, gone: false, error: "timeout" },
    ]);
    const [sub, body, options] = send.mock.calls[0]! as unknown as [unknown, string, { vapidDetails: unknown; TTL: number }];
    expect(sub).toEqual({ endpoint: "https://web.push.apple.com/a", keys: { p256dh: "k1", auth: "s1" } });
    expect(JSON.parse(body)).toEqual({ title: "Saved on Yahoo", body: "Week 9 lineup", url: "/n/1", badge: 2 });
    expect(options.vapidDetails).toEqual({ subject: "https://fa.example.com", publicKey: "pub", privateKey: "priv" });
    expect(options.TTL).toBe(86_400);
  });

  it("keeps the payload under the push services' limit", () => {
    const p = JSON.parse(appPayload({ title: "t".repeat(500), body: "b".repeat(9000), url: "/n/1" }));
    expect(p.title).toHaveLength(120);
    expect(p.body).toHaveLength(1500);
    expect(appPayload({ title: "t".repeat(500), body: "b".repeat(9000), url: "/n/1" }).length).toBeLessThan(4000);
  });

  it("trims by bytes, not characters: a long body of bullets, accents and emoji still fits (audit BUG-104)", () => {
    const body = "• Dončić → Jokić ✓ ".repeat(100).replace(/[a-z ]/g, "é").slice(0, 1500);
    expect(body).toHaveLength(1500);
    expect(Buffer.byteLength(JSON.stringify(body))).toBeGreaterThan(3000);
    const payload = appPayload({ title: "É".repeat(500), body, url: "/n/0b5f8f0e-6a0e-4a53-9c1b-0f6f5a3f3c11", tag: "move-123", badge: 3 });
    expect(Buffer.byteLength(payload)).toBeLessThan(4000 - 200);
    const p = JSON.parse(payload);
    expect(body.startsWith(p.body)).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(p.body))).toBeLessThanOrEqual(3002);
    expect(Buffer.byteLength(JSON.stringify(p.body))).toBeGreaterThan(2980);
    // Never half an emoji.
    expect(JSON.parse(appPayload({ title: "t", body: "🏀".repeat(1500), url: "/" })).body).toMatch(/^(?:🏀)+$/u);
    // Plain text is as before.
    expect(JSON.parse(appPayload({ title: "t", body: "b".repeat(9000), url: "/" })).body).toHaveLength(1500);
  });

  it("makes a VAPID key pair (P-256: a 65-byte public key, a 32-byte private key)", () => {
    const k = newVapidKeys();
    expect(Buffer.from(k.publicKey, "base64url")).toHaveLength(65);
    expect(Buffer.from(k.privateKey, "base64url")).toHaveLength(32);
  });

  it("counts the app as a channel of its own: delivered when a phone took it, one more chance when ntfy refuses", async () => {
    const fetchFn = (async () => new Response("quota", { status: 429 })) as typeof fetch;
    const app = { send: vi.fn(async () => undefined) };
    const out = await sendPush({ ntfyServer: "https://ntfy.example", app }, { ntfy: { topic: "t", title: "T", body: "B" } }, fetchFn);
    expect(out.delivered).toEqual(["app"]);
    expect(out.failed).toEqual([{ channel: "ntfy", error: "ntfy 429: quota" }]);
    expect(app.send).toHaveBeenCalledWith({ ntfy: { topic: "t", title: "T", body: "B" } });
    await expect(sendPush({ ntfyServer: "https://ntfy.example", app: { send: async () => Promise.reject(new Error("no phone took it")) } }, { ntfy: { topic: "t", title: "T", body: "B" } }, fetchFn)).rejects.toThrow(/app: no phone took it/);
  });
});

describe("the push keys derived from APPROVAL_SECRET", () => {
  it("gives the same valid P-256 pair for the same secret, a different one for another, and web-push signs with it", async () => {
    const { vapidFromSecret } = await import("../src/index");
    const { createPublicKey, verify } = await import("node:crypto");
    const webpush = (await import("web-push")).default;
    const a = vapidFromSecret("a-test-approval-secret-of-32-chars!!");
    expect(vapidFromSecret("a-test-approval-secret-of-32-chars!!")).toEqual(a);
    expect(vapidFromSecret("another-secret").privateKey).not.toBe(a.privateKey);
    const pub = Buffer.from(a.publicKey, "base64url");
    expect(pub).toHaveLength(65);
    expect(pub[0]).toBe(4);
    expect(Buffer.from(a.privateKey, "base64url")).toHaveLength(32);
    expect(() => webpush.setVapidDetails("https://fa.example.com", a.publicKey, a.privateKey)).not.toThrow();
    // the JWT web-push signs with the private half verifies under the public half: the pair matches
    const headers = webpush.getVapidHeaders("https://web.push.apple.com", "https://fa.example.com", a.publicKey, a.privateKey, "aes128gcm");
    const jwt = /vapid t=([^,]+)/.exec(String(headers.Authorization))![1]!;
    const [h, p, s] = jwt.split(".");
    const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33).toString("base64url") }, format: "jwk" });
    expect(verify("sha256", Buffer.from(`${h}.${p}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(s!, "base64url"))).toBe(true);
  });

  it("uses the pasted pair when both halves are set, else the derived one, else none", async () => {
    const { vapidFromSecret, vapidKeysFrom } = await import("../src/index");
    const site = "https://site.example";
    expect(vapidKeysFrom({}, site)).toBeUndefined();
    expect(vapidKeysFrom({ VAPID_PUBLIC_KEY: "p", VAPID_PRIVATE_KEY: "k", APPROVAL_SECRET: "s" }, site)).toEqual({ publicKey: "p", privateKey: "k", subject: site });
    expect(vapidKeysFrom({ VAPID_PUBLIC_KEY: "p", APPROVAL_SECRET: "s" }, site)).toEqual({ ...vapidFromSecret("s"), subject: site });
    expect(vapidKeysFrom({ APPROVAL_SECRET: "s", APPROVAL_BASE_URL: "https://x.example" }, site)?.subject).toBe("https://x.example");
  });
});
