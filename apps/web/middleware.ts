import { NextResponse, type NextRequest } from "next/server";

/** Everything needs the session cookie except the login page, the signed approval links and Slack's webhook. */
export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (pathname.startsWith("/login") || pathname.startsWith("/a/") || pathname.startsWith("/api/slack/")) return NextResponse.next();
  if (!req.cookies.get("fa_session")?.value) return NextResponse.redirect(new URL(`/login?next=${encodeURIComponent(pathname)}`, req.url));
  return NextResponse.next();
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
