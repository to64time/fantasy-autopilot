import { describe, expect, it } from "vitest";
import { SlackAuthError, SlackSender } from "../src/index";

type Answer = Record<string, unknown>;
function fake(answers: Record<string, Answer | ((body: URLSearchParams) => Answer)>) {
  const seen: Array<{ method: string; body: URLSearchParams; auth: string | null }> = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    const method = url.split("/api/")[1]!;
    const body = new URLSearchParams(String(init.body));
    seen.push({ method, body, auth: new Headers(init.headers).get("authorization") });
    const a = answers[method];
    const data = typeof a === "function" ? a(body) : (a ?? { ok: false, error: "unknown_method" });
    return new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { fetchFn, seen };
}

describe("SlackSender", () => {
  it("posts into Kyle's DM with the owner and confirms it from the re-read", async () => {
    let posted = "";
    const { fetchFn, seen } = fake({
      "chat.postMessage": (b) => ((posted = b.get("text")!), { ok: true, ts: "1796610000.000100" }),
      "conversations.history": () => ({ ok: true, messages: [{ ts: "1796610000.000100", text: posted }] }),
    });
    const s = new SlackSender("xoxp-test", { fetchFn });
    const r = await s.sendDm("D095YV7KX6U", "  Would Poeltl + your 2032 2nd work for Achiuwa?  ");
    expect(r).toEqual({ channel: "D095YV7KX6U", ts: "1796610000.000100", verified: true });
    expect(seen.map((c) => c.method)).toEqual(["chat.postMessage", "conversations.history"]);
    expect(seen[0]!.body.get("text")).toBe("Would Poeltl + your 2032 2nd work for Achiuwa?");
    expect(seen[0]!.auth).toBe("Bearer xoxp-test");
    expect(s.calls.every((c) => !("text" in c.params))).toBe(true);
  });
  it("opens the DM first when only the user id is known", async () => {
    const { fetchFn, seen } = fake({
      "conversations.open": { ok: true, channel: { id: "D0ABCDEF12" } },
      "chat.postMessage": { ok: true, ts: "1.2" },
      "conversations.history": { ok: true, messages: [{ ts: "1.2", text: "hi" }] },
    });
    const r = await new SlackSender("xoxp-test", { fetchFn }).sendDm("U0775H13VJ4", "hi");
    expect(r.channel).toBe("D0ABCDEF12");
    expect(seen[0]!.body.get("users")).toBe("U0775H13VJ4");
  });
  it("reports a post it cannot re-read as unverified, never sending it again", async () => {
    const { fetchFn, seen } = fake({ "chat.postMessage": { ok: true, ts: "1.2" }, "conversations.history": { ok: false, error: "channel_not_found" } });
    const r = await new SlackSender("xoxp-test", { fetchFn }).sendDm("D095YV7KX6U", "hi");
    expect(r.verified).toBe(false);
    expect(r.note).toMatch(/re-read failed/);
    expect(seen.filter((c) => c.method === "chat.postMessage")).toHaveLength(1);
  });
  it("refuses a channel, an empty or overlong message, and a bot token", async () => {
    const { fetchFn } = fake({});
    const s = new SlackSender("xoxp-test", { fetchFn });
    await expect(s.sendDm("C02560R45L7", "hi")).rejects.toThrow(/neither a DM/);
    await expect(s.sendDm("D095YV7KX6U", "   ")).rejects.toThrow(/empty/);
    await expect(s.sendDm("D095YV7KX6U", "x".repeat(1501))).rejects.toThrow(/over 1500/);
    expect(() => new SlackSender("xoxb-bot")).toThrow(/user token/);
  });
  it("surfaces a refused token as an auth error", async () => {
    const { fetchFn } = fake({ "chat.postMessage": { ok: false, error: "missing_scope" } });
    await expect(new SlackSender("xoxp-test", { fetchFn }).sendDm("D095YV7KX6U", "hi")).rejects.toBeInstanceOf(SlackAuthError);
  });
});
