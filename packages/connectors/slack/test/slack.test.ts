/**
 * The Slack reader against a fake Web API: search paged by 100 oldest first and de-duplicated, a 429 waited out once,
 * the directories paged by cursor, a refused token as `SlackAuthError`. No network.
 */
import { describe, expect, it } from "vitest";
import { RecordedSlack, SlackApiError, SlackAuthError, SlackUserClient, conversationKind, matchToMessage, threadTsOf } from "../src";

type Handler = (url: URL, call: number) => { status?: number; headers?: Record<string, string>; body: unknown };

function fakeFetch(handler: Handler): { fetchFn: typeof fetch; calls: URL[] } {
  const calls: URL[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(url);
    expect((init?.headers as Record<string, string>).authorization).toBe("Bearer xoxp-test");
    const r = handler(url, calls.length);
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { "content-type": "application/json", ...(r.headers ?? {}) } });
  }) as typeof fetch;
  return { fetchFn, calls };
}

const match = (channel: string, ts: string, text: string, extra: Record<string, unknown> = {}) => ({ type: "message", channel: { id: channel, name: channel === "D01" ? "D01" : "tradeblock" }, user: "U1", username: "logan", ts, text, permalink: `https://x.slack.com/archives/${channel}/p${ts.replace(".", "")}`, ...extra });

describe("SlackUserClient", () => {
  it("searches since a day, pages by 100, de-duplicates and sorts oldest first", async () => {
    const { fetchFn, calls } = fakeFetch((url) => {
      expect(url.pathname).toBe("/api/search.messages");
      expect(url.searchParams.get("query")).toBe("after:2026-10-20");
      expect(url.searchParams.get("count")).toBe("100");
      const page = Number(url.searchParams.get("page"));
      const matches = page === 1 ? [match("C1", "1793194269.000100", "second"), match("C1", "1793039441.000200", "first")] : [match("C1", "1793194269.000100", "second again"), match("D01", "1793236000.000300", "dm", { permalink: "https://x.slack.com/archives/D01/p1761700000000300?thread_ts=1793136000.000700&cid=D01" })];
      return { body: { ok: true, messages: { matches, paging: { count: 100, total: 3, page, pages: 2 } } } };
    });
    const c = new SlackUserClient("xoxp-test", { fetchFn, sleep: async () => undefined });
    const r = await c.searchSince("2026-10-20");
    expect(r.pages).toBe(2);
    expect(calls).toHaveLength(2);
    expect(r.messages.map((m) => m.text)).toEqual(["first", "second", "dm"]);
    expect(r.messages[0]).toMatchObject({ id: "C1:1793039441.000200", channelId: "C1", channelName: "tradeblock", userId: "U1", userName: "logan", at: "2026-10-26T18:30:41.000Z" });
    expect(r.messages[2]).toMatchObject({ channelId: "D01", threadTs: "1793136000.000700" });
    expect(c.calls.every((x) => !JSON.stringify(x).includes("xoxp"))).toBe(true);
  });

  it("waits out one 429, then reads; refuses a bad day", async () => {
    const waits: number[] = [];
    const { fetchFn } = fakeFetch((_url, call) => (call === 1 ? { status: 429, headers: { "retry-after": "2" }, body: {} } : { body: { ok: true, messages: { matches: [match("C1", "1793194269.000100", "ok")], paging: { pages: 1 } } } }));
    const c = new SlackUserClient("xoxp-test", { fetchFn, sleep: async (ms) => void waits.push(ms) });
    const r = await c.searchSince("2026-10-27");
    expect(waits).toEqual([2000]);
    expect(r.messages).toHaveLength(1);
    await expect(c.searchSince("yesterday")).rejects.toThrow(/a day/);
  });

  it("names a refused token and any other error", async () => {
    const auth = new SlackUserClient("xoxp-test", { fetchFn: fakeFetch(() => ({ body: { ok: false, error: "invalid_auth" } })).fetchFn, sleep: async () => undefined });
    await expect(auth.searchSince("2026-10-27")).rejects.toBeInstanceOf(SlackAuthError);
    const scope = new SlackUserClient("xoxp-test", { fetchFn: fakeFetch(() => ({ body: { ok: false, error: "missing_scope" } })).fetchFn, sleep: async () => undefined });
    await expect(scope.users()).rejects.toThrow("Slack refused the token: missing_scope");
    const other = new SlackUserClient("xoxp-test", { fetchFn: fakeFetch(() => ({ body: { ok: false, error: "ratelimited" } })).fetchFn, sleep: async () => undefined });
    await expect(other.conversations()).rejects.toBeInstanceOf(SlackApiError);
    const http = new SlackUserClient("xoxp-test", { fetchFn: fakeFetch(() => ({ status: 500, body: {} })).fetchFn, sleep: async () => undefined });
    await expect(http.users()).rejects.toThrow("HTTP 500");
  });

  it("lists conversations of every kind and users by cursor", async () => {
    const { fetchFn, calls } = fakeFetch((url) => {
      if (url.pathname === "/api/conversations.list") {
        expect(url.searchParams.get("types")).toBe("public_channel,private_channel,mpim,im");
        const cursor = url.searchParams.get("cursor");
        return cursor
          ? { body: { ok: true, channels: [{ id: "D01", is_im: true, user: "U2" }], response_metadata: { next_cursor: "" } } }
          : { body: { ok: true, channels: [{ id: "C1", name: "tradeblock" }, { id: "G1", name: "owners", is_private: true, is_archived: true }, { id: "G2", name: "mpdm-a--b-1", is_mpim: true }], response_metadata: { next_cursor: "abc" } } };
      }
      expect(url.pathname).toBe("/api/users.list");
      return { body: { ok: true, members: [{ id: "U1", name: "logan", real_name: "Logan C", profile: { display_name: "Portland Trailblazers", real_name: "Logan C" } }, { id: "USLACKBOT", name: "slackbot", profile: {} }, { id: "U9", name: "gone", deleted: true, profile: { real_name: "Gone" } }] } };
    });
    const c = new SlackUserClient("xoxp-test", { fetchFn, sleep: async () => undefined });
    expect(await c.conversations()).toEqual([
      { id: "C1", name: "tradeblock", kind: "channel" },
      { id: "G1", name: "owners", kind: "private", archived: true },
      { id: "G2", name: "mpdm-a--b-1", kind: "group-dm" },
      { id: "D01", kind: "dm", userId: "U2" },
    ]);
    expect(await c.users()).toEqual([
      { id: "U1", handle: "logan", displayName: "Portland Trailblazers", realName: "Logan C", isBot: false, deleted: false },
      { id: "USLACKBOT", handle: "slackbot", displayName: "slackbot", isBot: true, deleted: false },
      { id: "U9", handle: "gone", displayName: "Gone", realName: "Gone", isBot: false, deleted: true },
    ]);
    expect(calls).toHaveLength(3);
  });

  it("helpers: a match without a channel or ts is dropped; kinds; the thread root", () => {
    expect(matchToMessage({ text: "x" })).toBeUndefined();
    expect(conversationKind({ id: "G123" })).toBe("private");
    expect(conversationKind({ id: "C123", is_private: false })).toBe("channel");
    expect(threadTsOf(undefined)).toBeUndefined();
    expect(threadTsOf("https://x/p1?thread_ts=1.5&cid=C")).toBe("1.5");
  });

  it("RecordedSlack answers from its data by day", async () => {
    const r = new RecordedSlack({ messages: [{ id: "C1:1", channelId: "C1", ts: "1", at: "2026-10-27T01:00:00.000Z", text: "a" }, { id: "C1:2", channelId: "C1", ts: "2", at: "2026-10-29T01:00:00.000Z", text: "b" }] });
    expect((await r.searchSince("2026-10-27")).messages.map((m) => m.text)).toEqual(["b"]);
    expect(r.searches).toEqual(["2026-10-27"]);
  });
});
