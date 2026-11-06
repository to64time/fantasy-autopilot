import { type NextRequest, NextResponse } from "next/server";
import { runFormAction } from "@/lib/act";
import { FORM_ACTIONS } from "@/lib/act-registry";

/**
 * Every button on the site posts here (lib/act.ts): a fixed URL, so a page opened before a deploy still works. The
 * middleware has checked the sign-in.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  const hosts = [req.nextUrl.host, req.headers.get("host"), req.headers.get("x-forwarded-host")].filter((h): h is string => !!h);
  const form = await req.formData();
  const r = await runFormAction(name, form, req.headers, hosts, FORM_ACTIONS);
  if (r.status === 403) return new NextResponse(r.text, { status: 403 });
  return NextResponse.redirect(new URL(r.location ?? "/", req.url), 303);
}

/** A GET here (a bookmark, the history, an old sign-in's "next") is not a tap: home, where the to-do is. */
export function GET(req: NextRequest) {
  return NextResponse.redirect(new URL("/", req.url), 303);
}
