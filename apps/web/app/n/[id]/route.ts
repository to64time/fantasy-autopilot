import { type NextRequest, NextResponse } from "next/server";
import { markNoticesRead, noticeById } from "@fa/db";
import { db } from "@/lib/db";
import { noticeTarget } from "@/lib/inbox";

/**
 * A tap on an inbox row (and, from the app's step 2, on its notification): marks it read and opens its page (a path on
 * this site only; else its row in the inbox). The middleware has checked the sign-in.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const n = await noticeById(db(), id).catch(() => undefined);
  if (!n) return NextResponse.redirect(new URL("/inbox", req.url), 303);
  await markNoticesRead(db(), { ids: [n.id] }).catch(() => 0);
  return NextResponse.redirect(new URL(noticeTarget(n), req.url), 303);
}
