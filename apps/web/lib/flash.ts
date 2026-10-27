/**
 * The one-line answer a form shows after it redirects back ("Approved. It runs at the executor's next pass."), carried
 * in the page's query string. Pure, so tested without a page.
 */

/** Where a form may send Kyle back to: a path on this site, never another site. */
export function safeBack(x: unknown, fallback = "/"): string {
  if (typeof x !== "string" || !x.startsWith("/") || x.startsWith("//") || x.includes("\\")) return fallback;
  return x.split("?")[0]!.split("#")[0]!;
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
