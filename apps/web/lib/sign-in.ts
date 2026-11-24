import { type NextRequest, NextResponse } from "next/server";
import { sitePath } from "./session";

/**
 * The way to the sign-in page. A page load keeps its own path and query as "next". A button's post (`/api/act/<name>`, any
 * non-GET) is sent there with a 303, so the browser loads the sign-in page instead of posting the form to it again,
 * and "next" is the page the button was on (the Referer, when it is on this site), never the post's own URL, which
 * answers no GET: the tap itself is not made, and after signing in Kyle is back on that page to tap it again.
 */
export function signInFirst(req: NextRequest): NextResponse {
  const isRead = req.method === "GET" || req.method === "HEAD";
  // A page load keeps its query too (a Trades link with the trade loaded); the sign-in page checks it with `safeNext`.
  let next = `${req.nextUrl.pathname}${req.nextUrl.search}`;
  if (!isRead || next.startsWith("/api/act/")) {
    const ref = req.headers.get("referer");
    let page: URL | undefined;
    try {
      const u = ref ? new URL(ref) : undefined;
      page = u && u.host === req.nextUrl.host ? sitePath(`${u.pathname}${u.search}`) : undefined;
    } catch {
      page = undefined;
    }
    next = page && !page.pathname.startsWith("/api/") && !page.pathname.startsWith("/login") ? `${page.pathname}${page.search}` : "/";
  }
  return NextResponse.redirect(new URL(`/login?next=${encodeURIComponent(next)}`, req.url), isRead ? 307 : 303);
}
