/**
 * A plain fetch carrying Kyle's session cookie, for his own machine only (a local dry run or a capture). Never from
 * Trigger.dev Cloud: its terms prohibit direct requests to third-party sites from there, so the cloud jobs use
 * BrowserFantraxTransport (Browserless). Fantrax's API is cookie-signed JSON. Redirects are kept visible (`finalUrl`)
 * so a bounce to the login page is seen as one.
 */
import { FANTRAX_ORIGIN, type FantraxTransport } from "./api";

export class CookieFantraxTransport implements FantraxTransport {
  private readonly fetchImpl: typeof fetch;
  constructor(private readonly opts: { cookie: string; timeoutMs?: number; fetchImpl?: typeof fetch }) {
    if (!opts.cookie.trim()) throw new Error("Fantrax cookie is empty");
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }
  async post(url: string, body: unknown): Promise<{ status: number; text: string; finalUrl: string }> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.opts.timeoutMs ?? 60_000);
    try {
      const res = await this.fetchImpl(url, {
        method: "POST",
        headers: {
          "content-type": "text/plain",
          accept: "application/json, text/plain, */*",
          cookie: this.opts.cookie,
          origin: FANTRAX_ORIGIN,
          referer: `${FANTRAX_ORIGIN}/`,
          "user-agent": "Mozilla/5.0 (fantasy-autopilot; Kyle's own Fantrax session)",
        },
        body: JSON.stringify(body),
        redirect: "manual",
        signal: ctrl.signal,
      });
      const location = res.headers.get("location");
      const finalUrl = res.status >= 300 && res.status < 400 && location ? new URL(location, url).toString() : url;
      return { status: res.status, text: await res.text(), finalUrl };
    } finally {
      clearTimeout(timer);
    }
  }
}
