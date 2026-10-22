/**
 * The FODS connector talks to Front Office Dynasty Sports through this interface, so the same read and
 * write code runs under Playwright on Kyle's PC, inside a Claude in Chrome session, a cloud browser, or
 * against recorded pages in tests. Implementations send Kyle's own session cookie; the connector never
 * sees a password and never logs in.
 *
 * FODS was built by someone else and Kyle is not its commissioner. His account still shows forms that
 * look commissioner-only (contract edits, injuries, acquisitions, awards, /admin). `assertAllowedWrite`
 * is the single gate every POST goes through: only the paths a team owner may use for his own team pass,
 * and the daily-lineup slice allows exactly one of them.
 */
export interface FodsBrowser {
  /** GET a page and return its HTML (after redirects; `finalUrl` tells when FODS bounced to the login page). */
  get(url: string): Promise<FetchedPage>;
  /** POST a JSON body (Content-Type application/json) and return the response as text. */
  postJson(url: string, body: unknown): Promise<FetchedPage>;
}

export interface FetchedPage {
  html: string;
  finalUrl: string;
  status: number;
  fetchedAt: Date;
}

export const FODS_ORIGIN = "https://frontofficedynastysports.com";

/** Write paths a team owner may use for his own team. The daily-lineup slice allows only the first. */
export const ALLOWED_WRITE_PATHS = ["/nba/lineup/submit"] as const;

/**
 * Paths that are commissioner-only or irreversible cap moves. Listed so a mistake in a later slice fails
 * loudly here instead of reaching the site. Never extend ALLOWED_WRITE_PATHS with any of these without
 * Kyle's explicit decision in CLAUDE.md.
 */
export const FORBIDDEN_WRITE_PATTERNS: readonly RegExp[] = [
  /^\/admin(\/|$)/i,
  /^\/nba\/player\/[^/]+\/(contract|injury|acquisition|awards?)$/i,
  /^\/nba\/key-dates/i,
];

export class ForbiddenWriteError extends Error {
  constructor(public readonly url: string) {
    super(`Refusing to POST to ${url}: not an allowed team-owner write path. Commissioner-only controls are never used.`);
    this.name = "ForbiddenWriteError";
  }
}

export class LoginRequiredError extends Error {
  constructor(public readonly url: string) {
    super(`FODS asked for a login at ${url}. Sign in on your own machine; the connector never logs in, and never answers a CAPTCHA or 2FA prompt.`);
    this.name = "LoginRequiredError";
  }
}

/** The path part of an absolute or site-relative FODS url. Throws on another origin. */
export function fodsPath(url: string): string {
  const u = new URL(url, FODS_ORIGIN);
  if (u.origin !== FODS_ORIGIN) throw new ForbiddenWriteError(url);
  return u.pathname;
}

/** Throws unless `url` is one of the allowed team-owner write paths. Every POST calls this first. */
export function assertAllowedWrite(url: string): void {
  const path = fodsPath(url);
  if (FORBIDDEN_WRITE_PATTERNS.some((re) => re.test(path))) throw new ForbiddenWriteError(url);
  if (!(ALLOWED_WRITE_PATHS as readonly string[]).includes(path)) throw new ForbiddenWriteError(url);
}

/** Wrap any browser so its POSTs pass through the write gate. The connector only ever uses a guarded browser. */
export function guarded(browser: FodsBrowser): FodsBrowser {
  return {
    get: (url) => browser.get(url),
    postJson: async (url, body) => {
      assertAllowedWrite(url);
      return browser.postJson(url, body);
    },
  };
}

/**
 * A signed-out FODS page: the browser landed on /login (or /logout), or the page carries a password field.
 * A signed-in page links to /logout in its header, which is not a sign-in page.
 */
export function isSignInPage(page: FetchedPage): boolean {
  const path = (() => {
    try {
      return new URL(page.finalUrl, FODS_ORIGIN).pathname;
    } catch {
      return page.finalUrl;
    }
  })();
  return /^\/(login|signin|sign-in|auth)(\/|$)/i.test(path) || /<input\b[^>]*\btype=["']?password/i.test(page.html);
}

/**
 * Recorded pages for tests and dry runs: a map of URL -> body (query string included). Every POST is kept,
 * and `onPost` can swap in the page a later GET returns, to play back a successful save.
 */
export class RecordedBrowser implements FodsBrowser {
  readonly posts: Array<{ url: string; body: unknown }> = [];
  private readonly pages = new Map<string, string>();
  constructor(
    pages: Record<string, string> = {},
    private readonly onPost?: (url: string, body: unknown, pages: Map<string, string>) => string | void,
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
  async postJson(url: string, body: unknown): Promise<FetchedPage> {
    this.posts.push({ url, body });
    const reply = this.onPost?.(url, body, this.pages);
    return { html: reply ?? JSON.stringify({ ok: true }), finalUrl: url, status: 200, fetchedAt: new Date() };
  }
}
