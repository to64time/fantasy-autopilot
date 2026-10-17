/**
 * The connector talks to Yahoo through this interface, so the same read and write code runs under
 * Playwright on Kyle's PC, inside a Claude in Chrome session, or against recorded pages in tests.
 * Implementations send Kyle's own cookies; the connector never sees a password.
 */
export interface YahooBrowser {
  /** GET a page and return its HTML (after redirects; `finalUrl` tells when Yahoo bounced to login). */
  get(url: string): Promise<FetchedPage>;
  /** POST a form body (application/x-www-form-urlencoded) and return the response page. */
  post(url: string, body: URLSearchParams): Promise<FetchedPage>;
}

export interface FetchedPage {
  html: string;
  finalUrl: string;
  status: number;
  fetchedAt: Date;
}

export class LoginRequiredError extends Error {
  constructor(public readonly url: string) {
    super(`Yahoo asked for a login at ${url}. Sign in on your own machine; the connector never logs in, and never answers a CAPTCHA or 2FA prompt.`);
    this.name = "LoginRequiredError";
  }
}

/**
 * The browser itself could not be reached (the cloud browser's provider is down, out of units, or refused the token).
 * Nothing reached Yahoo: a pass stops before its next move and leaves every approved move queued.
 */
export class ProviderUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderUnavailableError";
  }
}

/**
 * Yahoo would not show a page (an error or block page, a status >= 400, a load that timed out). Thrown by the cloud
 * browser only, and only for page loads: before a move posts it stops the pass with the move still approved, so Kyle's
 * PC can run it. After a post the connectors treat any failed re-read as an unverified write, as always.
 */
export class PageUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PageUnavailableError";
  }
}

/**
 * Yahoo's sign-in page for sure: the browser landed on login.yahoo.com, or the page carries the username/password
 * form. A stricter test than `looksLikeLogin` (which also counts a non-team page with a login link), used where a
 * sign-in stops the whole pass instead of failing one move.
 */
export function isSignInPage(page: FetchedPage): boolean {
  return /login\.yahoo\.com/i.test(page.finalUrl) || /name="(username|passwd)"/i.test(page.html);
}

/**
 * A failure that stops the whole pass instead of failing one move: Yahoo wants a sign-in, the browser is gone, or (cloud
 * only) Yahoo would not show a page. Only thrown before a move has posted anything, so the move stays approved and
 * nothing is sent twice.
 */
export function stopsThePass(e: unknown): boolean {
  return e instanceof LoginRequiredError || e instanceof ProviderUnavailableError || e instanceof PageUnavailableError;
}

export function looksLikeLogin(page: FetchedPage): boolean {
  return /login\.yahoo\.com/i.test(page.finalUrl) || (!/statTable/.test(page.html) && /login\.yahoo\.com|name="(username|passwd)"/i.test(page.html));
}

/**
 * Recorded pages for tests and dry runs: a map of URL -> HTML (query string included). Every POST
 * is kept, and `onPost` can swap in the page a later GET returns, to play back a successful save.
 */
export class RecordedBrowser implements YahooBrowser {
  readonly posts: Array<{ url: string; body: URLSearchParams }> = [];
  private readonly pages = new Map<string, string>();
  constructor(
    pages: Record<string, string> = {},
    private readonly onPost?: (url: string, body: URLSearchParams, pages: Map<string, string>) => string | void,
  ) {
    for (const [u, h] of Object.entries(pages)) this.pages.set(u, h);
  }
  set(url: string, html: string): void {
    this.pages.set(url, html);
  }
  async get(url: string): Promise<FetchedPage> {
    const html = this.pages.get(url);
    if (html === undefined) return { html: "", finalUrl: url, status: 404, fetchedAt: new Date() };
    return { html, finalUrl: url, status: 200, fetchedAt: new Date() };
  }
  async post(url: string, body: URLSearchParams): Promise<FetchedPage> {
    this.posts.push({ url, body: new URLSearchParams(body) });
    const html = this.onPost?.(url, body, this.pages) ?? "";
    return { html, finalUrl: url, status: 200, fetchedAt: new Date() };
  }
}
