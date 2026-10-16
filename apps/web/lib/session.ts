/**
 * The session cookie's value is an HMAC of SITE_SECRET (see auth.ts). This check uses Web Crypto only, so the
 * middleware can run it on any runtime; the login page and the pages keep using auth.ts.
 */
export const SESSION_COOKIE = "fa_session";

export async function sessionValue(secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode("session-v1")));
  return Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** True only for the cookie a correct sign-in sets; a missing secret signs nobody in. */
export async function validSession(cookie: string | undefined, secret: string | undefined): Promise<boolean> {
  if (!cookie || !secret) return false;
  const want = await sessionValue(secret);
  if (cookie.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= cookie.charCodeAt(i) ^ want.charCodeAt(i);
  return diff === 0;
}

/** Where to go after signing in: a path on this site, never another host. */
export function safeNext(next: string | null | undefined): string {
  return next && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") ? next : "/";
}
