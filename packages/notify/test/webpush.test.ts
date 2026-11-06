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
