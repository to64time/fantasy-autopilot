import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, validSession } from "./lib/session";

/**
 * Everything needs a valid session cookie except the login page, the signed approval links and Slack's webhook.
 * The cookie is checked against SITE_SECRET's HMAC: a cookie that merely exists is not a sign-in.
 */
export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (pathname.startsWith("/login") || pathname.startsWith("/a/") || pathname.startsWith("/api/slack/")) return NextResponse.next();
  if (!(await validSession(req.cookies.get(SESSION_COOKIE)?.value, process.env.SITE_SECRET))) {
    return NextResponse.redirect(new URL(`/login?next=${encodeURIComponent(pathname)}`, req.url));
  }
  return NextResponse.next();
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
