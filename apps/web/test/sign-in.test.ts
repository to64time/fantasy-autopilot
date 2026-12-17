/**
 * The way to the sign-in page (lib/sign-in.ts, the proxy's answer when the session cookie is missing or wrong):
 * a page keeps its path; a button's post is sent there with a GET (303) and comes back to the page it was tapped on,
 * never to `/api/act/<name>`, which answers no GET.
 */
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { signInFirst } from "../lib/sign-in";
import { GET } from "../app/api/act/[name]/route";

const SITE = "https://fa.example.com";
const req = (path: string, method = "GET", referer?: string) =>
  new NextRequest(`${SITE}${path}`, { method, headers: { host: "fa.example.com", ...(referer ? { referer } : {}) }, ...(method === "POST" ? { body: "id=a1" } : {}) });
const next = (res: Response) => new URL(res.headers.get("location")!).searchParams.get("next");

describe("signInFirst", () => {
  it("keeps a page load's own path, with a 307 as before", () => {
    const res = signInFirst(req("/l/hawks/brainstorm"));
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/login");
    expect(next(res)).toBe("/l/hawks/brainstorm");
    // With its query: a shared Trades link comes back with the trade loaded (audit section 5, item 14).
    expect(next(signInFirst(req("/l/hawks/trades?team=MIA&give=a,b")))).toBe("/l/hawks/trades?team=MIA&give=a,b");
  });
  it("sends a button's post to the sign-in page with a 303, back to the page it was tapped on", () => {
    const res = signInFirst(req("/api/act/decideMove", "POST", `${SITE}/l/hawks/league?team=MIA`));
    expect(res.status).toBe(303);
    expect(next(res)).toBe("/l/hawks/league?team=MIA");
    // Marked as a lost tap, so the sign-in page says the tap was not recorded (audit S-08); a page load is not.
    expect(new URL(res.headers.get("location")!).searchParams.get("tap")).toBe("1");
    expect(new URL(signInFirst(req("/l/hawks")).headers.get("location")!).searchParams.get("tap")).toBeNull();
  });
  it("never sends it back to the post's own URL, an API path, the sign-in page or another site", () => {
    expect(next(signInFirst(req("/api/act/decideMove", "POST")))).toBe("/");
    expect(next(signInFirst(req("/api/act/decideMove", "POST", "https://evil.example/l/hawks")))).toBe("/");
    expect(next(signInFirst(req("/api/act/decideMove", "POST", `${SITE}/api/act/likeIdea`)))).toBe("/");
    expect(next(signInFirst(req("/api/act/decideMove", "POST", `${SITE}/login?next=/x`)))).toBe("/");
    expect(next(signInFirst(req("/api/act/decideMove", "POST", "not a url")))).toBe("/");
    expect(next(signInFirst(req("/api/act/decideMove")))).toBe("/");
  });
});

describe("GET /api/act/<name>", () => {
  it("is not a tap: it goes home", () => {
    const res = GET(new NextRequest(`${SITE}/api/act/decideMove`));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`${SITE}/`);
  });
});
