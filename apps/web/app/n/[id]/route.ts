import { type NextRequest, NextResponse } from "next/server";
import { markNoticesRead, noticeById } from "@fa/db";
import { cookieFrom } from "@/lib/act";
import { db } from "@/lib/db";
import { noticeTarget } from "@/lib/inbox";
import { SESSION_COOKIE, validSession } from "@/lib/session";
import { loginUrl } from "@/lib/sign-in";

/**
 * A tap on an inbox row (and, from the app's step 2, on its notification): marks it read and opens its page (a path on
 * this site only; else its row in the inbox). The proxy has checked the sign-in and this checks it again (audit H-06).
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!(await validSession(cookieFrom(req.headers, SESSION_COOKIE), process.env.SITE_SECRET))) return NextResponse.redirect(new URL(loginUrl(req.nextUrl.pathname), req.url), 307);
  const n = await noticeById(db(), id).catch(() => undefined);
  if (!n) return NextResponse.redirect(new URL("/inbox", req.url), 303);
  await markNoticesRead(db(), { ids: [n.id] }).catch(() => 0);
  return NextResponse.redirect(new URL(noticeTarget(n), req.url), 303);
}
