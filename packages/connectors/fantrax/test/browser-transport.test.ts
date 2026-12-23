import { readFileSync } from "node:fs";
import { join } from "node:path";
import { requireRuleset } from "@fa/rules";
import { describe, expect, it } from "vitest";
import {
  BrowserFantraxTransport,
  FANTRAX_CONNECTION_BUDGET_MS,
  FANTRAX_ORIGIN_PAGE,
  FANTRAX_PROVIDER_CAP_MS,
  FANTRAX_REQUEST_TIMEOUT_MS,
  FantraxBrowserUnavailableError,
  FantraxClient,
  type FantraxRemoteBrowser,
  FantraxTransportError,
  LoginRequiredError,
  blockedReason,
  busyReason,
  nothingSent,
  parseCookieHeader,
  setLineup,
} from "../src";

type Answer = { status: number; text: string; finalUrl?: string };
type Origin = { url?: string; status?: number; html?: string };

/**
 * A fake Browserless browser: records what the transport did and answers each in-page fetch from `answer`. `origin`
 * may differ per connection (1, 2, ...).
 */
function fakeBrowserless(opts: { answer?: (url: string, body: string) => Answer; origin?: Origin | ((connection: number) => Origin | undefined); failConnect?: number } = {}) {
  const log: string[] = [];
  const fetches: Array<{ url: string; body: string; timeout: number; connection: number }> = [];
  const cookieSets: Array<Array<{ name: string; value: string; url: string }>> = [];
  const browsers: Array<{ connected: boolean; closed: boolean }> = [];
  let connects = 0;
  const connect = async (): Promise<FantraxRemoteBrowser> => {
    connects++;
    if (opts.failConnect && connects <= opts.failConnect) throw new Error("ECONNREFUSED wss://production-sfo.browserless.io");
    const state = { connected: true, closed: false };
    browsers.push(state);
    const n = browsers.length;
    log.push(`connect ${n}`);
    return {
      isConnected: () => state.connected,
      close: async () => {
        state.closed = true;
        state.connected = false;
        log.push(`close ${n}`);
      },
      newContext: async (o) => {
        log.push(`context ua=${o.userAgent ?? "-"}`);
        let at = "about:blank";
        const origin = typeof opts.origin === "function" ? opts.origin(n) : opts.origin;
        return {
          addCookies: async (c) => {
            cookieSets.push(c);
          },
          newPage: async () => ({
            goto: async (url) => {
              log.push(`goto ${url}`);
              at = origin?.url ?? url;
              return { status: () => origin?.status ?? 200 };
            },
            url: () => at,
            content: async () => origin?.html ?? "<html><body><pre>User-agent: *</pre></body></html>",
            evaluate: async (_fn, [url, body, timeout]) => {
              if (!state.connected) throw new Error("Target page, context or browser has been closed");
              fetches.push({ url, body, timeout, connection: n });
              const a = opts.answer?.(url, body) ?? { status: 200, text: JSON.stringify({ responses: [{ data: { ok: true } }] }) };
              return { status: a.status, text: a.text, finalUrl: a.finalUrl ?? url };
            },
          }),
        };
      },
    };
  };
  return { connect, log, fetches, cookieSets, browsers };
}

describe("BrowserFantraxTransport (Fantrax over Browserless)", () => {
  it("a connection that drops mid-request is a named transport error, not a not-sent one (audit BUG-115)", async () => {
    const b = fakeBrowserless();
    const t = new BrowserFantraxTransport({ connect: b.connect, cookie: "a=1" });
    await t.post("https://www.fantrax.com/fxpa/req?leagueId=x", {});
    // The browser drops without the transport noticing (no isConnected signal): the in-page call throws.
    const page = (t as unknown as { page: { evaluate: unknown } }).page;
    page.evaluate = async () => {
      throw new Error("Target page, context or browser has been closed");
    };
    const err = await t.post("https://www.fantrax.com/fxpa/req?leagueId=x", {}).then(() => undefined, (e: unknown) => e);
    expect(err).toBeInstanceOf(FantraxTransportError);
    expect(nothingSent(err)).toBe(false);
    // The dead page is dropped (audit X-07): the next call (the re-read that settles a save) opens a fresh connection.
    expect(b.log).toContain("close 1");
    await t.post("https://www.fantrax.com/fxpa/req?leagueId=x", {});
    expect(b.fetches.at(-1)!.connection).toBe(2);
    expect(t.connections).toBe(2);
  });
  it("sends every API call from inside the Browserless page, on Fantrax's origin, with Kyle's cookies; one connection for a burst", async () => {
    const fake = fakeBrowserless();
    const transport = new BrowserFantraxTransport({ connect: fake.connect, cookie: "Cookie: JSESSIONID=abc; FX_RM=x=y==; uig=12", userAgent: "Mozilla/5.0 Kyle's Chrome" });
    const client = new FantraxClient(transport, "42tulb4qmo1jpsta");
    await client.call("getTeamRosterInfo", { teamId: "ey8ec4urmo1jpsti" });
    await client.call("getStandings");
    expect(fake.log.slice(0, 3)).toEqual(["connect 1", "context ua=Mozilla/5.0 Kyle's Chrome", `goto ${FANTRAX_ORIGIN_PAGE}`]);
    expect(fake.cookieSets).toEqual([
      [
        { name: "JSESSIONID", value: "abc", url: "https://www.fantrax.com/" },
        { name: "FX_RM", value: "x=y==", url: "https://www.fantrax.com/" },
        { name: "uig", value: "12", url: "https://www.fantrax.com/" },
      ],
    ]);
    expect(fake.fetches.map((f) => [f.url, f.connection, f.timeout])).toEqual([
      ["https://www.fantrax.com/fxpa/req?leagueId=42tulb4qmo1jpsta", 1, FANTRAX_REQUEST_TIMEOUT_MS],
      ["https://www.fantrax.com/fxpa/req?leagueId=42tulb4qmo1jpsta", 1, FANTRAX_REQUEST_TIMEOUT_MS],
    ]);
    expect(JSON.parse(fake.fetches[0]!.body)).toEqual({ msgs: [{ method: "getTeamRosterInfo", data: { leagueId: "42tulb4qmo1jpsta", teamId: "ey8ec4urmo1jpsti" } }] });
    expect(transport.connections).toBe(1);
    await transport.close();
    expect(fake.browsers[0]!.closed).toBe(true);
  });

  it("reopens before a request once the connection is past its budget or dropped, so no request straddles the 60 s cap", async () => {
    // Worst cases: a request starting at the budget, and one right after a reopen (origin load + request), both end inside the cap.
    expect(FANTRAX_CONNECTION_BUDGET_MS + FANTRAX_REQUEST_TIMEOUT_MS).toBeLessThan(FANTRAX_PROVIDER_CAP_MS);
    expect(2 * FANTRAX_REQUEST_TIMEOUT_MS).toBeLessThan(FANTRAX_PROVIDER_CAP_MS);
    let t = 0;
    const fake = fakeBrowserless();
    const transport = new BrowserFantraxTransport({ connect: fake.connect, cookie: "a=1", clock: () => t });
    await transport.post("https://www.fantrax.com/fxpa/req?leagueId=x", { msgs: [] });
    t = FANTRAX_CONNECTION_BUDGET_MS;
    await transport.post("https://www.fantrax.com/fxpa/req?leagueId=x", { msgs: [] });
    t = FANTRAX_CONNECTION_BUDGET_MS + 1;
    await transport.post("https://www.fantrax.com/fxpa/req?leagueId=x", { msgs: [] });
    expect(fake.fetches.map((f) => f.connection)).toEqual([1, 1, 2]);
    expect(fake.browsers[0]!.closed).toBe(true);
    fake.browsers[1]!.connected = false;
    await transport.post("https://www.fantrax.com/fxpa/req?leagueId=x", { msgs: [] });
    expect(fake.fetches.map((f) => f.connection)).toEqual([1, 1, 2, 3]);
    expect(transport.connections).toBe(3);
  });

  it("a Browserless connection that cannot be opened throws FantraxBrowserUnavailableError before anything is sent", async () => {
    const fake = fakeBrowserless({ failConnect: 1 });
    const transport = new BrowserFantraxTransport({ connect: fake.connect, cookie: "a=1" });
    const client = new FantraxClient(transport, "x", { allowWrites: true });
    await expect(client.call("confirmOrExecuteTeamRosterChanges", { confirm: true })).rejects.toBeInstanceOf(FantraxBrowserUnavailableError);
    expect(fake.fetches).toEqual([]);
    // The next call tries a fresh connection.
    await client.call("getStandings");
    expect(fake.fetches).toHaveLength(1);
  });

  it("Fantrax's sign-in page or a bot check on the origin load is a LoginRequiredError: nothing is sent, nothing is answered", async () => {
    for (const origin of [{ url: "https://www.fantrax.com/login?redirect=x" }, { status: 403 }, { html: "<html><head><title>Just a moment...</title></head></html>" }]) {
      const fake = fakeBrowserless({ origin });
      const transport = new BrowserFantraxTransport({ connect: fake.connect, cookie: "a=1" });
      await expect(transport.post("https://www.fantrax.com/fxpa/req?leagueId=x", {})).rejects.toBeInstanceOf(LoginRequiredError);
      expect(fake.fetches).toEqual([]);
      expect(fake.browsers[0]!.closed).toBe(true);
    }
    // robots.txt may itself name challenge paths: the body alone is not a bot check.
    expect(blockedReason("https://www.fantrax.com/robots.txt", 200, "<pre>Disallow: /cdn-cgi/challenge-platform/\nDisallow: /captcha</pre>")).toBeUndefined();
  });

  it("an origin-page sign-in stop is flagged as before sending; a challenge title wins even on a 503 (audit BUG-017)", async () => {
    for (const origin of [{ status: 403 }, { status: 503, html: "<html><head><title>Just a moment...</title></head></html>" }]) {
      const fake = fakeBrowserless({ origin });
      const transport = new BrowserFantraxTransport({ connect: fake.connect, cookie: "a=1" });
      const err = await transport.post("https://www.fantrax.com/fxpa/req?leagueId=x", {}).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(LoginRequiredError);
      expect((err as LoginRequiredError).beforeSend).toBe(true);
      expect(nothingSent(err)).toBe(true);
      expect(fake.fetches).toEqual([]);
    }
  });

  it("a bare 429 or 5xx on the origin page is not a sign-in stop: nothing sent, Browserless-unavailable (audit BUG-017)", async () => {
    for (const status of [429, 502, 503]) {
      const fake = fakeBrowserless({ origin: { status } });
      const transport = new BrowserFantraxTransport({ connect: fake.connect, cookie: "a=1" });
      const err = await transport.post("https://www.fantrax.com/fxpa/req?leagueId=x", {}).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(FantraxBrowserUnavailableError);
      expect((err as Error).message).toMatch(new RegExp(`HTTP ${status}.*not a sign-in`));
      expect(nothingSent(err)).toBe(true);
      expect(fake.fetches).toEqual([]);
      expect(fake.browsers[0]!.closed).toBe(true);
    }
    expect(busyReason(200)).toBeUndefined();
    expect(busyReason(404)).toBeUndefined();
    expect(blockedReason("https://www.fantrax.com/robots.txt", 429, "")).toBeUndefined();
  });

  it("setLineup: a bot check on the reopen right before the execute is re-thrown, and the execute never leaves (audit BUG-017)", async () => {
    const root = join(import.meta.dirname, "..", "..", "..", "..");
    const rosterData = JSON.parse(readFileSync(join(root, "fixtures/hawks/fantrax/team-roster-2026-10-21.json"), "utf8")).responses[0].data;
    const ruleset = requireRuleset(JSON.parse(readFileSync(join(root, "leagues/hawks/ruleset.v1.json"), "utf8")));
    const PETERSON = "076t9";
    const TRENT = "04qse";
    let t = 0;
    const fake = fakeBrowserless({
      // The first connection is fine; the one the execute opens after the budget meets Cloudflare.
      origin: (n) => (n === 1 ? undefined : { status: 403, html: "<html><head><title>Attention Required!</title></head></html>" }),
      answer: (_url, body) => {
        const msg = (JSON.parse(body) as { msgs: Array<{ method: string; data: { confirm?: boolean } }> }).msgs[0]!;
        if (msg.method === "getTeamRosterInfo") return { status: 200, text: JSON.stringify({ responses: [{ data: rosterData }] }) };
        // The preview answers, and the slow read + preview have used up the connection's budget.
        t = FANTRAX_CONNECTION_BUDGET_MS + 1;
        return { status: 200, text: JSON.stringify({ responses: [{ data: { fantasyResponse: { msgType: "CONFIRM", lineupChanges: [{ scorerId: TRENT, text: "Reserve to Active" }, { scorerId: PETERSON, text: "Active to Reserve" }] } } }] }) };
      },
    });
    const transport = new BrowserFantraxTransport({ connect: fake.connect, cookie: "a=1", clock: () => t });
    const client = new FantraxClient(transport, "42tulb4qmo1jpsta", { allowWrites: true });
    const err = await setLineup(client, { ruleset, lineup: [{ slot: "BN", playerId: PETERSON }, { slot: "G", playerId: TRENT }] }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LoginRequiredError);
    expect((err as LoginRequiredError).beforeSend).toBe(true);
    // The read and the preview went out on connection 1; nothing went out on connection 2.
    const sent = fake.fetches.map((f) => [(JSON.parse(f.body) as { msgs: Array<{ method: string; data: { confirm?: boolean } }> }).msgs[0]!, f.connection] as const);
    expect(sent.map(([m, c]) => `${m.method}${m.data.confirm ? ":preview" : ""}@${c}`)).toEqual(["getTeamRosterInfo@1", "confirmOrExecuteTeamRosterChanges:preview@1"]);
  });

  it("a login bounce on the API call itself still reads as a login (the client's checks are unchanged)", async () => {
    const fake = fakeBrowserless({ answer: () => ({ status: 200, text: "<html>sign in</html>", finalUrl: "https://www.fantrax.com/login" }) });
    const client = new FantraxClient(new BrowserFantraxTransport({ connect: fake.connect, cookie: "a=1" }), "x");
    await expect(client.call("getTeamRosterInfo")).rejects.toBeInstanceOf(LoginRequiredError);
  });

  it("refuses any url off Fantrax's origin, and an empty cookie", async () => {
    const fake = fakeBrowserless();
    const transport = new BrowserFantraxTransport({ connect: fake.connect, cookie: "a=1" });
    await expect(transport.post("https://example.com/fxpa/req", {})).rejects.toThrow(/non-Fantrax/);
    expect(fake.log).toEqual([]);
    expect(() => new BrowserFantraxTransport({ connect: fake.connect, cookie: "  ; =x; novalue" })).toThrow(/cookie is empty/);
    expect(parseCookieHeader("cookie: a=1;b=2 ; c= 3 ")).toEqual([
      { name: "a", value: "1" },
      { name: "b", value: "2" },
      { name: "c", value: "3" },
    ]);
  });
});
