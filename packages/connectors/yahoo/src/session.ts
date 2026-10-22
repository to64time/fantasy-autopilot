/**
 * Kyle's signed-in Yahoo session for the cloud browser (CLAUDE.md: a cloud session reuses a signed-in session, stored
 * encrypted; no Yahoo password is ever stored). The PC exports its browser's storage state (cookies and local storage)
 * with `export-session`; it is sealed with AES-256-GCM under a key derived from YAHOO_SESSION_KEY, which lives only in
 * the PC's .env and in Trigger.dev's environment, never in the database or the repo. The database holds the sealed text.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/** Playwright's storage state: what `context.storageState()` returns and `newContext({ storageState })` takes. */
export interface SessionState {
  cookies: Array<{ name: string; value: string; domain: string; path: string; expires: number; httpOnly: boolean; secure: boolean; sameSite: "Strict" | "Lax" | "None" }>;
  origins: Array<{ origin: string; localStorage: Array<{ name: string; value: string }> }>;
}

export const MIN_SESSION_KEY_LENGTH = 32;
const PREFIX = "v1.";
const AAD = Buffer.from("fantasy-autopilot browser-session v1");

function keyFrom(secret: string | undefined): Buffer {
  if (!secret || secret.length < MIN_SESSION_KEY_LENGTH) {
    throw new Error(`YAHOO_SESSION_KEY must be set to ${MIN_SESSION_KEY_LENGTH}+ random characters, the same on the PC and on Trigger.dev`);
  }
  return Buffer.from(hkdfSync("sha256", secret, "fantasy-autopilot", "browser-session-v1", 32));
}

export function sealSession(state: SessionState, secret: string | undefined): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFrom(secret), iv);
  cipher.setAAD(AAD);
  const body = Buffer.concat([cipher.update(JSON.stringify(state), "utf8"), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

/** Throws when the key is wrong or the text was changed: a session that does not open is never used. */
export function openSession(sealed: string, secret: string | undefined): SessionState {
  if (!sealed.startsWith(PREFIX)) throw new Error("not a sealed v1 session");
  const raw = Buffer.from(sealed.slice(PREFIX.length), "base64");
  if (raw.length < 12 + 16 + 1) throw new Error("sealed session is truncated");
  const decipher = createDecipheriv("aes-256-gcm", keyFrom(secret), raw.subarray(0, 12));
  decipher.setAAD(AAD);
  decipher.setAuthTag(raw.subarray(12, 28));
  const text = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
  const state = JSON.parse(text) as SessionState;
  if (!Array.isArray(state.cookies) || !Array.isArray(state.origins)) throw new Error("sealed session has no cookies/origins");
  return state;
}

const isYahoo = (host: string) => /(^|\.)yahoo\.com$/i.test(host.replace(/^\./, ""));

/** Yahoo's cookies in a session (what makes it signed in), for the export's sanity check. */
export function yahooCookieCount(state: SessionState): number {
  return state.cookies.filter((c) => isYahoo(c.domain)).length;
}

/** Yahoo Mail's own hosts: Kyle's main email; nothing of them leaves the PC. */
const isMail = (host: string) => /(^|\.)mail\.yahoo\.com$/i.test(host.replace(/^\./, ""));
/** The hosts whose page storage the fantasy pages and the sign-in can use. */
const isFantasyStorage = (host: string) => /(^|\.)(fantasysports|sports|login|www|guce)\.yahoo\.com$/i.test(host);

/**
 * Only what the fantasy pages need: Yahoo's cookies (those for all of .yahoo.com carry the sign-in) except Mail's own,
 * and page storage of the fantasy, sports and sign-in hosts only. Nothing else the PC's browser profile holds leaves it.
 */
export function yahooOnly(state: SessionState): SessionState {
  return {
    cookies: state.cookies.filter((c) => isYahoo(c.domain) && !isMail(c.domain)),
    origins: state.origins.filter((o) => isFantasyStorage(new URL(o.origin).hostname)),
  };
}

/** Yahoo's sign-in cookies: a jar that held them before a pass and not after was signed out during it. */
const SIGN_IN_COOKIES = ["T", "Y"];

/** True when `after` lost a Yahoo sign-in cookie `before` had: such a jar is never sealed over the stored session. */
export function lostSignInCookies(before: SessionState, after: SessionState): boolean {
  const names = (s: SessionState) => new Set(s.cookies.filter((c) => isYahoo(c.domain)).map((c) => c.name));
  const had = names(before);
  const has = names(after);
  return SIGN_IN_COOKIES.some((n) => had.has(n) && !has.has(n));
}
