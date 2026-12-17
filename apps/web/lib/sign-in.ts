import { type NextRequest, NextResponse } from "next/server";
import { sitePath } from "./session";

/**
 * The way to the sign-in page. A page load keeps its own path and query as "next". A button's post (`/api/act/<name>`, any
 * non-GET) is sent there with a 303, so the browser loads the sign-in page instead of posting the form to it again,
 * and "next" is the page the button was on (the Referer, when it is on this site), never the post's own URL, which
 * answers no GET: the tap itself is not made, and after signing in Kyle is back on that page to tap it again.
 * That address carries `tap=1` (audit S-08), so the sign-in page says the tap was not recorded and the page he comes
 * back to says it again: a lost Approve or Stop is never silent. The post is never replayed for him.
 */
export const LOST_TAP_TEXT = "You were signed out, so that tap was not recorded. Tap the button again.";

/** The sign-in page's address for someone going to `next`; `lostTap` when a button's post was turned away. */
export function loginUrl(next: string, lostTap = false): string {
  return `/login?next=${encodeURIComponent(next)}${lostTap ? "&tap=1" : ""}`;
}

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
  return NextResponse.redirect(new URL(loginUrl(next, !isRead), req.url), isRead ? 307 : 303);
}
