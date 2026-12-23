import { NextResponse, type NextRequest } from "next/server";
import { signInFirst } from "./lib/sign-in";
import { LOGIN_PAGE_HEADER, SESSION_COOKIE, SESSION_COOKIE_OPTIONS, loginPageMark, validSession } from "./lib/session";

/**
 * The paths that need no sign-in, each matched whole (audit BUG-203: prefixes let "/loginx" or "/a/x/y" through): the
 * login page, one signed approval link (`/a/<token>`, its own signature), Slack's webhook (Slack's signature) and
 * Vercel's cron check that the jobs are alive (audit R-03: its own CRON_SECRET, and it answers nobody without one).
 */
export function isPublicPath(pathname: string): boolean {
  return pathname === "/login" || /^\/a\/[^/]+$/.test(pathname) || pathname === "/api/slack/interact" || pathname === "/api/cron/jobs-alive";
}

/** Go on to the page or route. A header a visitor sent under the layout's mark name never reaches it. */
async function pass(req: NextRequest, loginPage: boolean): Promise<NextResponse> {
  const headers = new Headers(req.headers);
  headers.delete(LOGIN_PAGE_HEADER);
  const secret = process.env.SITE_SECRET;
  if (loginPage && secret) headers.set(LOGIN_PAGE_HEADER, await loginPageMark(secret));
  return NextResponse.next({ request: { headers } });
}

/**
 * Everything needs a valid session cookie except the public paths above.
 * The cookie is checked against SITE_SECRET's HMAC: a cookie that merely exists is not a sign-in. A valid cookie is
 * set again on its way out, so it runs out 90 days after the last visit instead of 90 days after the sign-in (audit
 * S-08: each device was signed out on a fixed day, at whatever tap came next).
 *
 * This file was `middleware.ts` until Dec 17 2026 (audit H-08): Next 16 calls the convention `proxy`.
 */
export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const cookie = req.cookies.get(SESSION_COOKIE)?.value;
  const signedIn = await validSession(cookie, process.env.SITE_SECRET);
  if (!signedIn && !isPublicPath(pathname)) return signInFirst(req);
  const res = await pass(req, pathname === "/login");
  if (signedIn && cookie) res.cookies.set(SESSION_COOKIE, cookie, SESSION_COOKIE_OPTIONS);
  return res;
}

// The app's shell files (the manifest, the service worker, the icons) hold nothing private and are fetched without a
// sign-in by the phone; every page and route still needs one. Each skip is anchored (a directory with its slash, a
// file with its end), so "/sw.jsx" or "/favicon.icon" is not skipped.
export const config = { matcher: ["/((?!_next/static/|_next/image$|favicon\\.ico$|manifest\\.webmanifest$|sw\\.js$|icons/).*)"] };
