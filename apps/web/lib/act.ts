/**
 * The site's buttons as plain form posts to a fixed URL (Kyle, Nov 5 2026: "Buttons that survive a deploy"). A server
 * action's id changes with every build (Next.js keeps them unguessable), so a page opened before a Vercel deploy posts
 * an id the new build does not know and the tap records nothing (Session 3v: the likeliest reason two of Kyle's taps
 * on Oct 29 were lost; Vercel's skew protection is a paid plan). `/api/act/<name>` never changes: the form posts its
 * fields there, the same server action runs, and its redirect becomes a 303 to the page with its flash.
 *
 * The proxy (proxy.ts) has checked the sign-in (the session cookie is SameSite=Lax, so a cross-site post carries none); this
 * checks it again before any action runs (audit BUG-203: nothing here relies on the proxy's path list alone), and
 * refuses a post whose Origin (or, without one, Referer) is another site.
 */
import { getAccessFallbackHTTPStatus, isHTTPAccessFallbackError } from "next/dist/client/components/http-access-fallback/http-access-fallback";
import { getURLFromRedirectError } from "next/dist/client/components/redirect";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { safeBack, withFlash } from "./flash";
import { SESSION_COOKIE, validSession } from "./session";
import { loginUrl } from "./sign-in";

export type FormAction = (form: FormData) => Promise<void>;

/** The fixed URL a form posts to for the action `name`. */
export const actUrl = (name: string) => `/api/act/${name}`;

/**
 * Whether the post comes from this site: its Origin, else its Referer, names one of the hosts the site answers on. An
 * `Origin: null` (a sandboxed frame, a file, a page that hides where it is) is another site (audit S-06: it used to pass,
 * so the check added nothing to the cookie's SameSite=Lax). The site's own pages send their real origin: their
 * Referrer-Policy is same-origin (next.config.ts), and the approval link's page, the one with no-referrer, posts to its
 * own route, which does not use this check. With neither header there is nothing to judge by and the Lax cookie and the
 * sign-in decide, as before: every browser Kyle uses sends Origin on a post.
 */
export function sameSite(headers: Headers, hosts: readonly string[]): boolean {
  const from = headers.get("origin") ?? headers.get("referer");
  if (from === "null") return false;
  if (!from) return true;
  try {
    return hosts.includes(new URL(from).host);
  } catch {
    return false;
  }
}

/** One cookie's value from a request's Cookie header. */
export function cookieFrom(headers: Headers, name: string): string | undefined {
  for (const part of (headers.get("cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

export interface ActResult {
  status: 303 | 403;
  /** What came of the tap, for the tap trail (lib/taps.ts). */
  outcome: "ran" | "signin" | "refused" | "unknown-action" | "error";
  /** Where the browser goes next (a site path, maybe with a flash), for a 303. */
  location?: string;
  text?: string;
}

/**
 * Run one form action as `/api/act/<name>` does: refuse another site's post; without a valid session cookie run
 * nothing and go to the sign-in page, back to the form's page after it; an unknown name goes back with a flash (a page
 * from a much older build); the action's own `redirect` is followed; an action that returns goes back to the form's
 * `back`; an error goes back with a flash instead of a blank error page. The flash never carries the error's own text
 * (audit BUG-201: a driver's message or Next's "NEXT_HTTP_ERROR_FALLBACK;404" landed in the URL): a league or move
 * that no longer exists says so, anything else says "an error on the site" and its detail goes to the site's log.
 */
export async function runFormAction(name: string, form: FormData, headers: Headers, hosts: readonly string[], actions: Readonly<Record<string, FormAction>>): Promise<ActResult> {
  if (!sameSite(headers, hosts)) return { status: 403, outcome: "refused", text: "Refused: that form was posted from another site." };
  const back = safeBack(form.get("back"));
  if (!(await validSession(cookieFrom(headers, SESSION_COOKIE), process.env.SITE_SECRET))) return { status: 303, outcome: "signin", location: loginUrl(back, true) };
  const action = Object.hasOwn(actions, name) ? actions[name] : undefined;
  if (!action) return { status: 303, outcome: "unknown-action", location: withFlash(back, "bad", "That button is from an older version of the site: reload the page and tap it again.") };
  try {
    await action(form);
  } catch (e) {
    if (isRedirectError(e)) return { status: 303, outcome: "ran", location: getURLFromRedirectError(e) };
    if (isHTTPAccessFallbackError(e)) {
      const text = getAccessFallbackHTTPStatus(e) === 404 ? "Not saved: that league or move no longer exists. Reload the page." : "Not saved: that is not allowed from here. Reload the page.";
      return { status: 303, outcome: "error", location: withFlash(back, "bad", text) };
    }
    console.error(`act ${name}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    return { status: 303, outcome: "error", location: withFlash(back, "bad", "Not saved: an error on the site. Reload the page and try again.") };
  }
  return { status: 303, outcome: "ran", location: back };
}
