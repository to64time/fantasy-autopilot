/**
 * The Slack reader against a fake Web API: search paged by 100 newest first, de-duplicated and returned oldest first,
 * a cap that leaves out only the oldest (flagged), a 429 waited out once,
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
    expect(r).toMatchObject({ totalPages: 2, total: 3, truncated: false });
    expect(calls).toHaveLength(2);
    expect(calls.every((u) => u.searchParams.get("sort_dir") === "desc")).toBe(true);
    expect(r.messages.map((m) => m.text)).toEqual(["first", "second", "dm"]);
    expect(r.messages[0]).toMatchObject({ id: "C1:1793039441.000200", channelId: "C1", channelName: "tradeblock", userId: "U1", userName: "logan", at: "2026-10-26T18:30:41.000Z" });
    expect(r.messages[2]).toMatchObject({ channelId: "D01", threadTs: "1793136000.000700" });
    expect(c.calls.every((x) => !JSON.stringify(x).includes("xoxp"))).toBe(true);
  });

  it("past the page cap keeps the newest messages and says it was truncated (audit BUG-045)", async () => {
    // 5 pages of 2 messages, newest first as asked (page 1 holds the two newest); the cap reads 2 pages.
    const base = 1793000000;
    const { fetchFn, calls } = fakeFetch((url) => {
      const page = Number(url.searchParams.get("page"));
      const desc = url.searchParams.get("sort_dir") === "desc";
      const k = desc ? 5 - page : page - 1; // the page's slice in time order
      const matches = [match("C1", `${base + k * 2 + 1}.000100`, `m${k * 2 + 1}`), match("C1", `${base + k * 2}.000100`, `m${k * 2}`)];
      return { body: { ok: true, messages: { matches: desc ? matches : matches.reverse(), paging: { count: 2, total: 10, page, pages: 5 } } } };
    });
    const c = new SlackUserClient("xoxp-test", { fetchFn, sleep: async () => undefined, maxPages: 2 });
    const r = await c.searchSince("2026-10-01");
    expect(calls).toHaveLength(2);
    expect(r).toMatchObject({ pages: 2, totalPages: 5, total: 10, truncated: true });
    // The four newest, oldest first; m0-m5 (the oldest) are the ones left out.
    expect(r.messages.map((m) => m.text)).toEqual(["m6", "m7", "m8", "m9"]);
    // Within the cap nothing is truncated; an empty page ends the read without a flag.
    const short = new SlackUserClient("xoxp-test", { fetchFn: fakeFetch(() => ({ body: { ok: true, messages: { matches: [], paging: { pages: 4 } } } })).fetchFn, sleep: async () => undefined, maxPages: 30 });
    expect(await short.searchSince("2026-10-01")).toMatchObject({ pages: 1, truncated: false });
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

  it("a Retry-After that is not a number of seconds waits 5 s, not zero (audit BUG-210)", async () => {
    for (const [header, wait] of [["Wed, 25 Nov 2026 18:00:00 GMT", 5000], ["soon", 5000], ["", 5000], ["0", 1000], ["600", 60_000]] as const) {
      const waits: number[] = [];
      const { fetchFn } = fakeFetch((_url, call) => (call === 1 ? { status: 429, headers: { "retry-after": header }, body: {} } : { body: { ok: true, messages: { matches: [], paging: { pages: 1 } } } }));
      await new SlackUserClient("xoxp-test", { fetchFn, sleep: async (ms) => void waits.push(ms) }).searchSince("2026-10-27");
      expect([header, waits]).toEqual([header, [wait]]);
    }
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

  it("keeps a channel's topic and purpose, the admins and owners, and says whose token it is", async () => {
    const { fetchFn } = fakeFetch((url) => {
      if (url.pathname === "/api/conversations.list") return { body: { ok: true, channels: [{ id: "C1", name: "rules", topic: { value: " CBA: https://docs.google.com/d/x " }, purpose: { value: "" } }] } };
      if (url.pathname === "/api/pins.list") {
        expect(url.searchParams.get("channel")).toBe("C1");
        return { body: { ok: true, items: [{ type: "message", channel: "C1", message: { ts: "1700000000.000100", user: "U1", text: "Rules: <https://docs.google.com/document/d/abc|CBA>", permalink: "https://x.slack.com/archives/C1/p1700000000000100" } }, { type: "file" }] } };
      }
      if (url.pathname === "/api/auth.test") return { body: { ok: true, user_id: "UKYLE", user: "kyle", team_id: "TBASE", team: "Baseball Dynasty", url: "https://baseball.slack.com/" } };
      return { body: { ok: true, members: [{ id: "U1", name: "commish", is_admin: true, profile: { display_name: "Commish" } }, { id: "U2", name: "founder", is_primary_owner: true, profile: {} }] } };
    });
    const c = new SlackUserClient("xoxp-test", { fetchFn, sleep: async () => undefined });
    expect(await c.conversations()).toEqual([{ id: "C1", name: "rules", kind: "channel", topic: "CBA: https://docs.google.com/d/x" }]);
    expect(await c.users()).toEqual([
      { id: "U1", handle: "commish", displayName: "Commish", isBot: false, deleted: false, isAdmin: true },
      { id: "U2", handle: "founder", displayName: "founder", isBot: false, deleted: false, isOwner: true },
    ]);
    expect(await c.pins("C1")).toEqual([{ id: "C1:1700000000.000100", channelId: "C1", userId: "U1", ts: "1700000000.000100", at: "2023-11-14T22:13:20.000Z", text: "Rules: <https://docs.google.com/document/d/abc|CBA>", permalink: "https://x.slack.com/archives/C1/p1700000000000100" }]);
    expect(await c.whoami()).toEqual({ userId: "UKYLE", user: "kyle", teamId: "TBASE", team: "Baseball Dynasty", url: "https://baseball.slack.com/" });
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
    const read = await r.searchSince("2026-10-27");
    expect(read.messages.map((m) => m.text)).toEqual(["b"]);
    expect(read).toMatchObject({ pages: 1, totalPages: 1, truncated: false });
    expect(r.searches).toEqual(["2026-10-27"]);
  });
});
