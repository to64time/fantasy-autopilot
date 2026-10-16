/**
 * Single-user sign-in for Release 1: a long random SITE_SECRET typed once on /login, kept as an
 * HttpOnly cookie holding an HMAC of it. Passkeys/GitHub sign-in are the planned upgrade (Security
 * section of the build plan); the approval links (/a/<token>) carry their own signature and work
 * without the cookie, because they open from a phone notification.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";

export { SESSION_COOKIE } from "./session";
import { SESSION_COOKIE } from "./session";

function expected(): string {
  const s = process.env.SITE_SECRET;
  if (!s) throw new Error("SITE_SECRET is not set");
  return createHmac("sha256", s).update("session-v1").digest("hex");
}

export function sessionValueFor(secretAttempt: string): string | null {
  const s = process.env.SITE_SECRET;
  if (!s) return null;
  const a = Buffer.from(secretAttempt);
  const b = Buffer.from(s);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return expected();
}

export async function isSignedIn(): Promise<boolean> {
  const c = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!c) return false;
  const a = Buffer.from(c);
  const b = Buffer.from(expected());
  return a.length === b.length && timingSafeEqual(a, b);
}
