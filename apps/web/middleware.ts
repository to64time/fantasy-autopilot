import { NextResponse, type NextRequest } from "next/server";
import { signInFirst } from "./lib/sign-in";
import { SESSION_COOKIE, validSession } from "./lib/session";

/**
 * The paths that need no sign-in, each matched whole (audit BUG-203: prefixes let "/loginx" or "/a/x/y" through): the
 * login page, one signed approval link (`/a/<token>`, its own signature) and Slack's webhook (Slack's signature).
 */
export function isPublicPath(pathname: string): boolean {
  return pathname === "/login" || /^\/a\/[^/]+$/.test(pathname) || pathname === "/api/slack/interact";
}

/**
 * Everything needs a valid session cookie except the public paths above.
 * The cookie is checked against SITE_SECRET's HMAC: a cookie that merely exists is not a sign-in.
 */
export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (isPublicPath(pathname)) return NextResponse.next();
  if (!(await validSession(req.cookies.get(SESSION_COOKIE)?.value, process.env.SITE_SECRET))) return signInFirst(req);
  return NextResponse.next();
}

// The app's shell files (the manifest, the service worker, the icons) hold nothing private and are fetched without a
// sign-in by the phone; every page and route still needs one. Each skip is anchored (a directory with its slash, a
// file with its end), so "/sw.jsx" or "/favicon.icon" is not skipped.
export const config = { matcher: ["/((?!_next/static/|_next/image$|favicon\\.ico$|manifest\\.webmanifest$|sw\\.js$|icons/).*)"] };
