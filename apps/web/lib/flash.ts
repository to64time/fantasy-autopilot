/**
 * The one-line answer a form shows after it redirects back ("Approved. It runs at the executor's next pass."), carried
 * in the page's query string. Pure, so tested without a page.
 */
import { sitePath } from "./session";

/**
 * Where a form may send Kyle back to: a path on this site, never another site, without its query or fragment. Parsed
 * as the browser will read it (`sitePath`), so a tab or "/.//" cannot turn it into another host (audit BUG-011).
 */
export function safeBack(x: unknown, fallback = "/"): string {
  return sitePath(x)?.pathname ?? fallback;
}

export function withFlash(path: string, tone: "good" | "bad", text: string): string {
  return `${path}?${new URLSearchParams({ flash: text.slice(0, 300), tone }).toString()}`;
}

export function readFlash(sp: { flash?: string | string[]; tone?: string | string[] } | undefined): { text: string; tone: "good" | "bad" } | undefined {
  const text = Array.isArray(sp?.flash) ? sp.flash[0] : sp?.flash;
  if (!text) return undefined;
  const tone = (Array.isArray(sp?.tone) ? sp.tone[0] : sp?.tone) === "bad" ? "bad" : "good";
  return { text: text.slice(0, 300), tone };
}
