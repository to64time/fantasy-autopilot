/**
 * What the middleware lets through without a sign-in (audit BUG-203): exactly the login page, one signed approval link
 * (`/a/<token>`), Slack's webhook and the app's shell files, each matched whole. A path that only starts like one of
 * them needs the session cookie like every other page.
 */
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { config, isPublicPath, middleware } from "../middleware";
import { sessionValue } from "../lib/session";

const SITE = "https://fa.example.com";
const SECRET = "test-site-secret";

describe("the paths that need no sign-in", () => {
  beforeEach(() => vi.stubEnv("SITE_SECRET", SECRET));
  afterEach(() => vi.unstubAllEnvs());
  const run = (path: string, cookie?: string) => middleware(new NextRequest(`${SITE}${path}`, { headers: cookie ? { cookie: `fa_session=${cookie}` } : {} }));
  const passes = (res: Response) => !res.headers.get("location");

  it("lets through the login page, one approval link and Slack's webhook, matched whole", async () => {
    for (const path of ["/login", "/a/abc.def", "/api/slack/interact"]) {
      expect(isPublicPath(path), path).toBe(true);
      expect(passes(await run(path)), path).toBe(true);
    }
  });

  it("sends anything that only starts like them to the sign-in page", async () => {
    for (const path of ["/loginx", "/login/x", "/a/", "/a/abc/def", "/a", "/api/slack", "/api/slack/interact/x", "/api/slack/other", "/api/act/decideMove", "/l/hawks"]) {
      expect(isPublicPath(path), path).toBe(false);
      const res = await run(path);
      expect(new URL(res.headers.get("location")!).pathname, path).toBe("/login");
    }
    // With the session cookie they pass.
    expect(passes(await run("/l/hawks", await sessionValue(SECRET)))).toBe(true);
  });

  it("runs on every page and route, and skips only the shell files themselves", () => {
    const runsOn = (path: string) => unstable_doesMiddlewareMatch({ config, url: `${SITE}${path}` });
    for (const path of ["/_next/static/chunks/main.js", "/_next/image", "/favicon.ico", "/manifest.webmanifest", "/sw.js", "/icons/icon-192.png"]) expect(runsOn(path), path).toBe(false);
    for (const path of ["/", "/l/hawks", "/api/act/decideMove", "/favicon.icon", "/sw.jsx", "/sw.js/x", "/manifest.webmanifest.bak", "/iconsx", "/_next/staticx"]) expect(runsOn(path), path).toBe(true);
  });
});
