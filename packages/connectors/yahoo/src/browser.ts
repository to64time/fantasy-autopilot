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
 * A save that never left the browser: the connection was already gone, or the form page is too old to post (the
 * computer slept after loading it). Thrown by `post` before anything is sent, so the move stays approved; every other
 * error from a post counts as posted.
 */
export class NotPostedError extends ProviderUnavailableError {
  constructor(message: string) {
    super(message);
    this.name = "NotPostedError";
  }
}

/**
 * Yahoo would not show a page for now: a load that failed or timed out, a "not now" status (`isTransientStatus`: a block,
 * rate-limit or server error page), or a team page without its roster tables (a signed-in error, maintenance or consent
 * page). Met before a move posts, it holds that move: nothing posted, still approved, tried again on a later pass (for
 * an hour at most) while the pass goes on to the next move. Any other error status fails the move. After a post the
 * connectors treat any failed re-read as an unverified write, as always.
 */
export class PageUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PageUnavailableError";
  }
}

/**
 * A status that means "not now" rather than "wrong request": 403 (Yahoo's and its CDN's block page), 408, 425, 429,
 * any 5xx, and Yahoo's own 999 rate-limit answer. Every other error status (400, 401, 404, 405, 410, 422...) fails the
 * move: the address or the request is wrong, and trying again would not help.
 */
export function isTransientStatus(status: number): boolean {
  return status === 403 || status === 408 || status === 425 || status === 429 || (status >= 500 && status < 600) || status === 999;
}

/**
 * Yahoo's sign-in page for sure: the browser landed on login.yahoo.com, or the page carries the username/password
 * form. A stricter test than `looksLikeLogin`: every signed-in Yahoo page carries login.yahoo.com links in its top bar.
 */
export function isSignInPage(page: FetchedPage): boolean {
  return /login\.yahoo\.com/i.test(page.finalUrl) || /name="(username|passwd)"/i.test(page.html);
}

/**
 * A failure met before a move posts that leaves the move approved, so the connectors rethrow it instead of failing the
 * move: Yahoo wants a sign-in or the browser is gone (both stop the pass), or Yahoo would not show a page (holds that
 * move). Never thrown after a post, so nothing is sent twice.
 */
export function leavesMoveApproved(e: unknown): boolean {
  return e instanceof LoginRequiredError || e instanceof ProviderUnavailableError || e instanceof PageUnavailableError;
}

/** A loose test for team pages only (no roster tables and a login link anywhere): never use it on other Yahoo pages. */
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
