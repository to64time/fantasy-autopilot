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

/** A stand-in origin to resolve paths against; never a real host, so nothing can resolve onto it by accident. */
const LOCAL_ORIGIN = "http://site.invalid";

/**
 * A path on this site, parsed the way a browser will read it, or undefined. Prefix checks alone are not enough: URL
 * parsing drops tabs and newlines, so "/\t/evil.com" passed them and became "//evil.com", another host; "/.//evil.com"
 * normalises to the same (audit BUG-011). So control characters and backslashes are refused outright, the rest is
 * resolved with `URL` against a stand-in origin, and only a result on that origin whose path does not start "//" passes.
 */
export function sitePath(x: unknown): URL | undefined {
  if (typeof x !== "string" || !x.startsWith("/") || /[\u0000-\u001f\u007f\\]/.test(x)) return undefined;
  let u: URL;
  try {
    u = new URL(x, LOCAL_ORIGIN);
  } catch {
    return undefined;
  }
  if (u.origin !== LOCAL_ORIGIN || u.pathname.startsWith("//")) return undefined;
  return u;
}

/** Where to go after signing in: a path on this site (normalised, query and fragment kept), never another host. */
export function safeNext(next: string | null | undefined): string {
  const u = sitePath(next);
  return u ? `${u.pathname}${u.search}${u.hash}` : "/";
}
