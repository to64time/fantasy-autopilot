/**
 * The session cookie's value is an HMAC of SITE_SECRET (see auth.ts). This check uses Web Crypto only, so the
 * proxy (proxy.ts, the sign-in gate) can run it on any runtime; the login page and the pages keep using auth.ts.
 */
export const SESSION_COOKIE = "fa_session";

/** The cookie lasts 90 days from its last use: the proxy sets it again on every signed-in request (audit S-08). */
export const SESSION_MAX_AGE = 60 * 60 * 24 * 90;
export const SESSION_COOKIE_OPTIONS = { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: SESSION_MAX_AGE } as const;

/**
 * The request header the proxy sets on the sign-in page only, for the root layout's own check (audit H-06): an HMAC
 * of SITE_SECRET, so a visitor cannot send it himself. Whatever a request carried under this name is dropped first.
 */
export const LOGIN_PAGE_HEADER = "x-fa-login-page";

async function hmacHex(secret: string, text: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(text)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("");
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < b.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** The value of `LOGIN_PAGE_HEADER` for this secret. */
export const loginPageMark = (secret: string): Promise<string> => hmacHex(secret, "login-page-v1");

/** True only for the mark the proxy sets on the sign-in page. */
export async function validLoginPageMark(mark: string | null | undefined, secret: string | undefined): Promise<boolean> {
  if (!mark || !secret) return false;
  return sameText(mark, await loginPageMark(secret));
}

export function sessionValue(secret: string): Promise<string> {
  return hmacHex(secret, "session-v1");
}

/** True only for the cookie a correct sign-in sets; a missing secret signs nobody in. */
export async function validSession(cookie: string | undefined, secret: string | undefined): Promise<boolean> {
  if (!cookie || !secret) return false;
  return sameText(cookie, await sessionValue(secret));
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
