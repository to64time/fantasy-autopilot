import { describe, expect, it } from "vitest";
import { SlackApiError, SlackAuthError, SlackNoAnswerError, SlackSender, retryableSlackError, sameSlackText, slackPlainText } from "../src/index";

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

describe("SlackSender: a post Slack never answered (audit B-08)", () => {
  /** `chat.postMessage` fails the given way; the history answers with `messages`, or fails too. */
  function noAnswer(post: "timeout" | "network" | 502 | 429, history: Answer | "down") {
    const seen: string[] = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      const method = url.split("/api/")[1]!;
      seen.push(method);
      if (method === "chat.postMessage") {
        if (post === "timeout") throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
        if (post === "network") throw new TypeError("fetch failed");
        return new Response("upstream", { status: post });
      }
      if (history === "down") return new Response("upstream", { status: 503 });
      void init;
      return new Response(JSON.stringify(history), { status: 200 });
    }) as unknown as typeof fetch;
    return { fetchFn, seen };
  }

  it.each(["timeout", "network", 502] as const)("%s: confirms from the DM's re-read when the message is there", async (how) => {
    const { fetchFn, seen } = noAnswer(how, { ok: true, messages: [{ ts: "1796610000.000200", text: "Would you do A for B?" }, { ts: "1796600000.000100", text: "older" }] });
    const r = await new SlackSender("xoxp-test", { fetchFn }).sendDm("D095YV7KX6U", "Would you do A for B?");
    expect(r).toMatchObject({ channel: "D095YV7KX6U", ts: "1796610000.000200", verified: true });
    expect(seen).toEqual(["chat.postMessage", "conversations.history"]);
  });
  it("is uncertain, never 'nothing sent', when the DM does not show it or cannot be read; never posts twice", async () => {
    const absent = noAnswer("timeout", { ok: true, messages: [{ ts: "1.1", text: "something else" }] });
    const a = await new SlackSender("xoxp-test", { fetchFn: absent.fetchFn }).sendDm("D095YV7KX6U", "hi");
    expect(a).toMatchObject({ verified: false, uncertain: true, ts: "" });
    expect(a.note).toMatch(/did not answer the post.*does not show it yet/);
    const down = noAnswer(502, "down");
    const b = await new SlackSender("xoxp-test", { fetchFn: down.fetchFn }).sendDm("D095YV7KX6U", "hi");
    expect(b).toMatchObject({ verified: false, uncertain: true });
    expect(b.note).toMatch(/could not be re-read/);
    expect(down.seen.filter((m) => m === "chat.postMessage")).toHaveLength(1);
  });
  it("still throws on a definite refusal (429, ok: false): nothing was sent", async () => {
    const { fetchFn, seen } = noAnswer(429, { ok: true, messages: [] });
    await expect(new SlackSender("xoxp-test", { fetchFn }).sendDm("D095YV7KX6U", "hi")).rejects.toThrow(/HTTP 429/);
    expect(seen).toEqual(["chat.postMessage"]);
    const refused = fake({ "chat.postMessage": { ok: false, error: "channel_not_found" } });
    await expect(new SlackSender("xoxp-test", { fetchFn: refused.fetchFn }).sendDm("D095YV7KX6U", "hi")).rejects.toThrow(/channel_not_found/);
  });
});

describe("the re-read's text comparison (audit B-09)", () => {
  it.each([
    ["Smith & Jones for Lee?", "Smith &amp; Jones for Lee?"],
    ["a < b > c", "a &lt; b &gt; c"],
    ["see https://example.com/x?a=1&b=2 for it", "see <https://example.com/x?a=1&amp;b=2> for it"],
    ["check example.com today", "check <http://example.com|example.com> today"],
    ["Deal 👍", "Deal :+1:"],
    ["Deal 👍🏽 done", "Deal :+1::skin-tone-4: done"],
    ["two  spaces\nand a line", "two spaces and a line"],
  ])("%j is confirmed when Slack hands back %j", async (sent, stored) => {
    expect(sameSlackText(sent, stored)).toBe(true);
    const { fetchFn } = fake({ "chat.postMessage": { ok: true, ts: "1.2" }, "conversations.history": { ok: true, messages: [{ ts: "1.2", text: stored }] } });
    expect((await new SlackSender("xoxp-test", { fetchFn }).sendDm("D095YV7KX6U", sent)).verified).toBe(true);
  });
  it("still refuses a different text, and reads mentions the same on both sides", () => {
    expect(sameSlackText("Smith for Lee?", "Smith for Jones?")).toBe(false);
    expect(sameSlackText("a & b", "a &amp;amp; b")).toBe(false);
    expect(slackPlainText("hi <@U0775H13VJ4> in <#C02560R45L7|trade-block>")).toBe("hi @U0775H13VJ4 in #trade-block");
  });
});

describe("openDm and retryableSlackError (audit Dec 22 2026, R-22)", () => {
  it("returns a DM id as it is, with no call, and opens a user's DM", async () => {
    let calls = 0;
    const fetchFn = (async () => (calls++, new Response(JSON.stringify({ ok: true, channel: { id: "D0OPENED01" } })))) as unknown as typeof fetch;
    const s = new SlackSender("xoxp-test", { fetchFn });
    expect(await s.openDm("D095YV7KX6U")).toBe("D095YV7KX6U");
    expect(calls).toBe(0);
    expect(await s.openDm("U0775H13VJ4")).toBe("D0OPENED01");
    expect(s.calls.map((c) => c.method)).toEqual(["conversations.open"]);
    await expect(s.openDm("C02560R45L7")).rejects.toThrow(/neither a DM/);
  });
  it("calls a no-answer or a slow-down retryable, never a refusal", () => {
    expect(retryableSlackError(new SlackNoAnswerError("conversations.open", "HTTP 503"))).toBe(true);
    expect(retryableSlackError(new SlackApiError("conversations.open", "ratelimited"))).toBe(true);
    expect(retryableSlackError(new SlackApiError("conversations.open", "HTTP 429"))).toBe(true);
    expect(retryableSlackError(new SlackApiError("conversations.open", "user_not_found"))).toBe(false);
    expect(retryableSlackError(new SlackAuthError("invalid_auth"))).toBe(false);
    expect(retryableSlackError(new Error("x"))).toBe(false);
  });
});

