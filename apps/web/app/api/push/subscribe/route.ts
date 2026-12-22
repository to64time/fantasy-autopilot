import { type NextRequest, NextResponse } from "next/server";
import { PushSubscriptionError, savePushSubscription } from "@fa/db";
import { cookieFrom, sameSite } from "@/lib/act";
import { SESSION_COOKIE, validSession } from "@/lib/session";
import { db } from "@/lib/db";
import { deviceName } from "@/lib/vapid";

/**
 * The home-screen app signs this phone up for its own web push (docs/NOTIFICATIONS-APP.md step 2): the browser's
 * subscription (endpoint and keys), stored in `push_subscriptions`. The proxy has checked the sign-in and this checks it again (audit
 * H-06: a subscription gets every alert's title and text); another site's post is refused, as for every button.
 */
export async function POST(req: NextRequest) {
  const hosts = [req.nextUrl.host, req.headers.get("host"), req.headers.get("x-forwarded-host")].filter((h): h is string => !!h);
  if (!sameSite(req.headers, hosts)) return NextResponse.json({ ok: false, error: "Refused: posted from another site." }, { status: 403 });
  if (!(await validSession(cookieFrom(req.headers, SESSION_COOKIE), process.env.SITE_SECRET))) return NextResponse.json({ ok: false, error: "Sign in first." }, { status: 401 });
  let body: { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "That was not a subscription." }, { status: 400 });
  }
  // JSON that is not an object (`null`, a string, a list) is no subscription either: a 400, not a 500 (audit BUG-202).
  if (typeof body !== "object" || body === null || Array.isArray(body)) return NextResponse.json({ ok: false, error: "That was not a subscription." }, { status: 400 });
  const ua = req.headers.get("user-agent");
  try {
    const row = await savePushSubscription(db(), { endpoint: body.endpoint ?? "", p256dh: body.keys?.p256dh ?? "", auth: body.keys?.auth ?? "", device: deviceName(ua), ...(ua ? { userAgent: ua } : {}) });
    return NextResponse.json({ ok: true, id: row.id, device: row.device });
  } catch (e) {
    if (e instanceof PushSubscriptionError) return NextResponse.json({ ok: false, error: e.message }, { status: 400 });
    throw e;
  }
}
