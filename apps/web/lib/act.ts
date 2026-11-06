/**
 * The site's buttons as plain form posts to a fixed URL (Kyle, Nov 5 2026: "Buttons that survive a deploy"). A server
 * action's id changes with every build (Next.js keeps them unguessable), so a page opened before a Vercel deploy posts
 * an id the new build does not know and the tap records nothing (Session 3v: the likeliest reason two of Kyle's taps
 * on Oct 29 were lost; Vercel's skew protection is a paid plan). `/api/act/<name>` never changes: the form posts its
 * fields there, the same server action runs, and its redirect becomes a 303 to the page with its flash.
 *
 * The middleware has checked the sign-in (the session cookie is SameSite=Lax, so a cross-site post carries none); this
 * also refuses a post whose Origin (or, without one, Referer) is another site.
 */
import { getURLFromRedirectError } from "next/dist/client/components/redirect";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { safeBack, withFlash } from "./flash";

export type FormAction = (form: FormData) => Promise<void>;

/** The fixed URL a form posts to for the action `name`. */
export const actUrl = (name: string) => `/api/act/${name}`;

/** Whether the post comes from this site: its Origin, else its Referer, names one of the hosts the site answers on. */
export function sameSite(headers: Headers, hosts: readonly string[]): boolean {
  const from = headers.get("origin") ?? headers.get("referer");
  if (!from || from === "null") return true; // no header to judge by: the Lax cookie and the middleware decide
  try {
    return hosts.includes(new URL(from).host);
  } catch {
    return false;
  }
}

export interface ActResult {
  status: 303 | 403;
  /** Where the browser goes next (a site path, maybe with a flash), for a 303. */
  location?: string;
  text?: string;
}

/**
 * Run one form action as `/api/act/<name>` does: refuse another site's post; an unknown name goes back with a flash
 * (a page from a much older build); the action's own `redirect` is followed; an action that returns goes back to the
 * form's `back`; an error goes back with a flash instead of a blank error page.
 */
export async function runFormAction(name: string, form: FormData, headers: Headers, hosts: readonly string[], actions: Readonly<Record<string, FormAction>>): Promise<ActResult> {
  if (!sameSite(headers, hosts)) return { status: 403, text: "Refused: that form was posted from another site." };
  const back = safeBack(form.get("back"));
  const action = Object.hasOwn(actions, name) ? actions[name] : undefined;
  if (!action) return { status: 303, location: withFlash(back, "bad", "That button is from an older version of the site: reload the page and tap it again.") };
  try {
    await action(form);
  } catch (e) {
    if (isRedirectError(e)) return { status: 303, location: getURLFromRedirectError(e) };
    return { status: 303, location: withFlash(back, "bad", `Not saved: ${(e as Error).message || "an error on the site"}. Reload the page and try again.`) };
  }
  return { status: 303, location: back };
}
