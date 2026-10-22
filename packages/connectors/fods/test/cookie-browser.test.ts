/** The cookie browser: sends the cookie, follows a login bounce so it is seen as one, posts JSON with the origin. */
import { describe, expect, it } from "vitest";
import { CookieFodsBrowser, isSignInPage } from "../src";

function fakeFetch(routes: Record<string, { status: number; body?: string; location?: string }>, calls: Array<{ url: string; init: RequestInit }>): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init: init ?? {} });
    const r = routes[new URL(url).pathname] ?? { status: 404, body: "" };
    return new Response(r.body ?? "", { status: r.status, headers: r.location ? { location: r.location } : {} });
  }) as typeof fetch;
}

describe("CookieFodsBrowser", () => {
  it("sends the cookie on GET and reads the page", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const b = new CookieFodsBrowser({ cookie: "session=abc", fetchImpl: fakeFetch({ "/nba/lineup": { status: 200, body: "<html>ok</html>" } }, calls) });
    const page = await b.get("/nba/lineup");
    expect(page).toMatchObject({ status: 200, html: "<html>ok</html>", finalUrl: "https://frontofficedynastysports.com/nba/lineup" });
    expect((calls[0]!.init.headers as Record<string, string>).cookie).toBe("session=abc");
    expect(calls[0]!.init.redirect).toBe("manual");
  });

  it("follows a bounce to the login page and reports it as a sign-in page", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const b = new CookieFodsBrowser({
      cookie: "session=stale",
      fetchImpl: fakeFetch({ "/nba/lineup": { status: 302, location: "/login?next=%2Fnba%2Flineup" }, "/login": { status: 200, body: '<form><input type="password" name="password"></form>' } }, calls),
    });
    const page = await b.get("/nba/lineup");
    expect(page.finalUrl).toBe("https://frontofficedynastysports.com/login?next=%2Fnba%2Flineup");
    expect(isSignInPage(page)).toBe(true);
  });

  it("posts JSON with the content type and origin", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const b = new CookieFodsBrowser({ cookie: "session=abc", fetchImpl: fakeFetch({ "/nba/lineup/submit": { status: 200, body: '{"ok":true}' } }, calls) });
    const reply = await b.postJson("/nba/lineup/submit", { team_id: "t", date: "2026-10-21", slots: {} });
    expect(reply.status).toBe(200);
    const h = calls[0]!.init.headers as Record<string, string>;
    expect(h["content-type"]).toBe("application/json");
    expect(h.origin).toBe("https://frontofficedynastysports.com");
    expect(calls[0]!.init.body).toBe('{"team_id":"t","date":"2026-10-21","slots":{}}');
  });

  it("refuses an empty cookie", () => {
    expect(() => new CookieFodsBrowser({ cookie: " " })).toThrow(/empty/);
  });
});
