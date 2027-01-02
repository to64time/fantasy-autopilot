/**
 * What the proxy (the sign-in gate, `middleware.ts` until Dec 17 2026) lets through without a sign-in (audit BUG-203): exactly the login page, one signed approval link
 * (`/a/<token>`), Slack's webhook and the app's shell files, each matched whole. A path that only starts like one of
 * them needs the session cookie like every other page.
 */
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { config, isPublicPath, proxy } from "../proxy";
import { LOGIN_PAGE_HEADER, SESSION_MAX_AGE, loginPageMark, sessionValue, validLoginPageMark } from "../lib/session";

const SITE = "https://fa.example.com";
const SECRET = "test-site-secret";

describe("the paths that need no sign-in", () => {
  beforeEach(() => vi.stubEnv("SITE_SECRET", SECRET));
  afterEach(() => vi.unstubAllEnvs());
  const run = (path: string, cookie?: string) => proxy(new NextRequest(`${SITE}${path}`, { headers: cookie ? { cookie: `fa_session=${cookie}` } : {} }));
  const passes = (res: Response) => !res.headers.get("location");

  it("lets through the login page, one approval link and Slack's webhook, matched whole", async () => {
    for (const path of ["/login", "/a/abc.def", "/api/slack/interact", "/api/cron/jobs-alive"]) {
      expect(isPublicPath(path), path).toBe(true);
      expect(passes(await run(path)), path).toBe(true);
    }
  });

  it("sends anything that only starts like them to the sign-in page", async () => {
    for (const path of ["/loginx", "/login/x", "/a/", "/a/abc/def", "/a", "/api/slack", "/api/slack/interact/x", "/api/slack/other", "/api/cron", "/api/cron/jobs-alive/x", "/api/cron/other", "/api/act/decideMove", "/l/hawks", "/l/hawks/league/gms", "/l/hawks/league/gms/ey8ec4urmo1jpsti"]) {
      expect(isPublicPath(path), path).toBe(false);
      const res = await run(path);
      expect(new URL(res.headers.get("location")!).pathname, path).toBe("/login");
    }
    // With the session cookie they pass, the GMs scouting pages too (Dec 27 2026: owners' words from Slack, never public).
    expect(passes(await run("/l/hawks", await sessionValue(SECRET)))).toBe(true);
    expect(passes(await run("/l/hawks/league/gms", await sessionValue(SECRET)))).toBe(true);
  });

  it("runs on every page and route, and skips only the shell files themselves", () => {
    const runsOn = (path: string) => unstable_doesMiddlewareMatch({ config, url: `${SITE}${path}` });
    for (const path of ["/_next/static/chunks/main.js", "/_next/image", "/favicon.ico", "/manifest.webmanifest", "/sw.js", "/icons/icon-192.png"]) expect(runsOn(path), path).toBe(false);
    for (const path of ["/", "/l/hawks", "/api/act/decideMove", "/favicon.icon", "/sw.jsx", "/sw.js/x", "/manifest.webmanifest.bak", "/iconsx", "/_next/staticx"]) expect(runsOn(path), path).toBe(true);
  });

  it("sets a valid cookie again for another 90 days, and sets none for a visitor without one (audit S-08)", async () => {
    const value = await sessionValue(SECRET);
    const res = await run("/l/hawks", value);
    const set = res.headers.get("set-cookie") ?? "";
    expect(set).toContain(`fa_session=${value}`);
    expect(set).toContain(`Max-Age=${SESSION_MAX_AGE}`);
    expect(set.toLowerCase()).toContain("httponly");
    expect(set.toLowerCase()).toContain("secure");
    expect(set.toLowerCase()).toContain("samesite=lax");
    expect((await run("/login")).headers.get("set-cookie")).toBeNull();
    expect((await run("/l/hawks", "wrong")).headers.get("set-cookie")).toBeNull();
  });

  it("a button's post without a session goes to the sign-in page marked as a lost tap, and is not run", async () => {
    const res = await proxy(new NextRequest(`${SITE}/api/act/stopAutopilot`, { method: "POST", body: "back=/autopilot", headers: { referer: `${SITE}/autopilot`, "content-type": "application/x-www-form-urlencoded" } }));
    expect(res.status).toBe(303);
    expect(res.headers.get("x-middleware-next")).toBeNull();
    const to = new URL(res.headers.get("location")!);
    expect(to.pathname).toBe("/login");
    expect(to.searchParams.get("tap")).toBe("1");
    expect(to.searchParams.get("next")).toBe("/autopilot");
    // A page load is no tap.
    expect(new URL((await run("/autopilot")).headers.get("location")!).searchParams.get("tap")).toBeNull();
  });

  it("marks the sign-in page for the layout's own check, and drops a mark a visitor sent (audit H-06)", async () => {
    const seen = (res: Response) => res.headers.get(`x-middleware-request-${LOGIN_PAGE_HEADER}`);
    const mark = await loginPageMark(SECRET);
    expect(seen(await run("/login"))).toBe(mark);
    expect(await validLoginPageMark(mark, SECRET)).toBe(true);
    expect(await validLoginPageMark(mark, "other")).toBe(false);
    expect(await validLoginPageMark("x", SECRET)).toBe(false);
    expect(await validLoginPageMark(mark, undefined)).toBe(false);
    for (const path of ["/a/abc.def", "/l/hawks"]) {
      const res = await proxy(new NextRequest(`${SITE}${path}`, { headers: { cookie: `fa_session=${await sessionValue(SECRET)}`, [LOGIN_PAGE_HEADER]: mark } }));
      expect(seen(res), path).toBeNull();
      // The override list names the headers that go on, and the mark is not among them.
      expect(res.headers.get("x-middleware-override-headers") ?? "", path).not.toContain(LOGIN_PAGE_HEADER);
    }
  });
});
