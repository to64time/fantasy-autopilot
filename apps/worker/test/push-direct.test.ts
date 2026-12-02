/** The database-free push (audit, Dec 1 2026): what counts as the database being down, and that it never throws. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { databaseDown, pushDirect } from "../src/lib/push";

afterEach(() => vi.unstubAllEnvs());

describe("databaseDown", () => {
  it("reads connection failures, never a query's own error", () => {
    for (const e of [Object.assign(new Error("connect ECONNREFUSED 10.0.0.1:5432"), { code: "ECONNREFUSED" }), Object.assign(new Error("write CONNECT_TIMEOUT db.example:5432"), { code: "CONNECT_TIMEOUT" }), new Error("sorry, too many clients already"), new Error("getaddrinfo ENOTFOUND db.example")]) expect(databaseDown(e), e.message).toBe(true);
    for (const e of [new Error('relation "scans" does not exist'), new Error("Unexpected token } in JSON"), undefined]) expect(databaseDown(e)).toBe(false);
  });
});

describe("pushDirect", () => {
  it("sends to the Slack DM set in the environment, with no database", async () => {
    vi.stubEnv("SLACK_BOT_TOKEN", "xoxb-test");
    vi.stubEnv("SLACK_CHANNEL", "U0TEST");
    vi.stubEnv("NTFY_ON", "");
    const calls: Array<{ url: string; body: string }> = [];
    const fetchFn = (async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), body: String(init?.body ?? "") });
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const out = await pushDirect("The database is unreachable", "Check your lineups yourself.", { fetch: fetchFn });
    expect(out.delivered).toEqual(["slack"]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toContain("slack.com/api/chat.postMessage");
    expect(calls[0]!.body).toContain("The database is unreachable");
  });
  it("never throws: no channel set, or a channel that fails", async () => {
    vi.stubEnv("SLACK_BOT_TOKEN", "");
    vi.stubEnv("SLACK_CHANNEL", "");
    vi.stubEnv("NTFY_ON", "");
    const warned: string[] = [];
    const out = await pushDirect("t", "b", { fetch: (async () => { throw new Error("offline"); }) as typeof fetch, warn: (m) => warned.push(m) });
    expect(out.delivered).toEqual([]);
  });
});
