import { type NextRequest, NextResponse } from "next/server";
import { runFormAction } from "@/lib/act";
import { FORM_ACTIONS } from "@/lib/act-registry";
import { recordTap } from "@/lib/taps";

const NO_STORE = { "cache-control": "no-store" };

/**
 * Every button on the site posts here (lib/act.ts): a fixed URL, so a page opened before a deploy still works. The
 * proxy has checked the sign-in, and `runFormAction` checks it again.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  const hosts = [req.nextUrl.host, req.headers.get("host"), req.headers.get("x-forwarded-host")].filter((h): h is string => !!h);
  // A body that is not a form (no real button sends one) is a 400, not an unhandled 500 (audit BUG-202).
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    await recordTap({ name, outcome: "not-a-form" });
    return new NextResponse("That was not a form.", { status: 400, headers: NO_STORE });
  }
  const r = await runFormAction(name, form, req.headers, hosts, FORM_ACTIONS);
  const field = (k: string) => (typeof form.get(k) === "string" ? String(form.get(k)).slice(0, 120) : undefined);
  await recordTap({ name, outcome: r.outcome, back: field("back"), kind: field("kind"), location: r.location });
  // A tap's answer is never kept by a browser or a cache (audit S-11).
  if (r.status === 403) return new NextResponse(r.text, { status: 403, headers: NO_STORE });
  return NextResponse.redirect(new URL(r.location ?? "/", req.url), { status: 303, headers: NO_STORE });
}

/** A GET here (a bookmark, the history, an old sign-in's "next") is not a tap: home, where the to-do is. */
export function GET(req: NextRequest) {
  return NextResponse.redirect(new URL("/", req.url), 303);
}
