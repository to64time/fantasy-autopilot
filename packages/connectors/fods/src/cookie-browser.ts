/**
 * A plain-fetch "browser" for FODS carrying Kyle's signed-in session cookie, **for Kyle's own machine only**: a cloud
 * job reaches FODS through `BrowserFodsBrowser` (Browserless), never with a request from Trigger.dev itself (CLAUDE.md
 * hard rule 7). FODS renders the Lineup page on the server (the roster is a JSON literal in the page) and saves lineups
 * with a JSON POST and no CSRF token, so no JavaScript has to run; a cookie is the whole session. The cookie comes from the hosting platform's
 * environment (FODS_COOKIE), never from the repo or the database, and never a password.
 *
 * Redirects are followed by hand so a bounce to the login page is seen as such (`finalUrl`) instead of being read
 * as a page. When FODS asks for a login the connector stops and Kyle refreshes the cookie (docs/FODS-CONNECTOR.md).
 */
import { type FetchedPage, FODS_ORIGIN, type FodsBrowser } from "./browser";

export interface CookieBrowserOptions {
  /** The Cookie header value, e.g. "session=abc; other=def". */
  cookie: string;
  timeoutMs?: number;
  /** For tests: a fetch stand-in. */
  fetchImpl?: typeof fetch;
}

const UA = "fantasy-autopilot/0.1 (personal; Kyle's own FODS session)";

export class CookieFodsBrowser implements FodsBrowser {
  private readonly fetchImpl: typeof fetch;
  constructor(private readonly opts: CookieBrowserOptions) {
    if (!opts.cookie.trim()) throw new Error("FODS cookie is empty");
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  private async request(url: string, init: RequestInit, hops = 0): Promise<FetchedPage> {
    const abs = new URL(url, FODS_ORIGIN).toString();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.opts.timeoutMs ?? 60_000);
    try {
      const res = await this.fetchImpl(abs, {
        ...init,
        headers: { "user-agent": UA, cookie: this.opts.cookie, accept: "text/html,application/json;q=0.9,*/*;q=0.8", ...(init.headers ?? {}) },
        redirect: "manual",
        signal: ctrl.signal,
      });
      const location = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && location && hops < 5) {
        // A redirect after a POST is followed as a GET (what a browser does for 302/303).
        return this.request(new URL(location, abs).toString(), { method: "GET" }, hops + 1);
      }
      return { html: await res.text(), finalUrl: abs, status: res.status, fetchedAt: new Date() };
    } finally {
      clearTimeout(timer);
    }
  }

  get(url: string): Promise<FetchedPage> {
    return this.request(url, { method: "GET" });
  }

  postJson(url: string, body: unknown): Promise<FetchedPage> {
    return this.request(url, {
      method: "POST",
      headers: { "content-type": "application/json", origin: FODS_ORIGIN, referer: `${FODS_ORIGIN}/nba/lineup` },
      body: JSON.stringify(body),
    });
  }
}
