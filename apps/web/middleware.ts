import { NextResponse, type NextRequest } from "next/server";
import { signInFirst } from "./lib/sign-in";
import { SESSION_COOKIE, validSession } from "./lib/session";

/**
 * Everything needs a valid session cookie except the login page, the signed approval links and Slack's webhook.
 * The cookie is checked against SITE_SECRET's HMAC: a cookie that merely exists is not a sign-in.
 */
export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (pathname.startsWith("/login") || pathname.startsWith("/a/") || pathname.startsWith("/api/slack/")) return NextResponse.next();
  if (!(await validSession(req.cookies.get(SESSION_COOKIE)?.value, process.env.SITE_SECRET))) return signInFirst(req);
  return NextResponse.next();
}

// The app's shell files (the manifest, the service worker, the icons) hold nothing private and are fetched without a
// sign-in by the phone; every page and route still needs one.
export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico|manifest.webmanifest|sw.js|icons/).*)"] };
