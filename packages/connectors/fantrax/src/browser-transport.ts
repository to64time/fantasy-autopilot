/**
 * The cloud transport for Fantrax: every request leaves from a browser at Browserless, never from Trigger.dev itself.
 * Trigger.dev's docs prohibit direct scraping of third-party sites from Trigger.dev Cloud and require a proxy for any
 * tool (the finding of Oct 17 2026 that sent the Yahoo browser to Browserless; CLAUDE.md). So the job only drives the
 * remote browser over CDP: it opens a context holding Kyle's Fantrax cookie (FANTRAX_COOKIE, the same string SETUP §8
 * copies), loads a page on www.fantrax.com so the API call is same-origin, and runs each `/fxpa/req` POST as a `fetch`
 * inside that page. Playwright's own request API is not used: over CDP it would send from the driver, which is
 * Trigger.dev.
 *
 * Browserless's free plan closes a connection after 60 s and bills each started 30 s. A connection is reopened before a
 * request once it is FANTRAX_CONNECTION_BUDGET_MS old (or dropped), so every request starts early enough to finish
 * inside the cap; the jobs close it as soon as their Fantrax calls are done. A connection that cannot be opened, or an
 * origin page answered 429 / 5xx, is a FantraxBrowserUnavailableError; a sign-in page or bot check there is a
 * LoginRequiredError with `beforeSend`. Both are thrown before anything is sent (audit BUG-017).
 *
 * The browser is typed structurally (the few Playwright methods used), so this package needs no browser dependency.
 */
import { FANTRAX_ORIGIN, FantraxNotSentError, type FantraxTransport, FantraxTransportError, LoginRequiredError } from "./api";

/** Browserless's free plan closes a connection after this long. */
export const FANTRAX_PROVIDER_CAP_MS = 60_000;
/** The page load that opens each connection, and each API request, give up after this long. */
export const FANTRAX_REQUEST_TIMEOUT_MS = 15_000;
/**
 * Reopen before a request once the connection is this old (timed from before the connect). A request started at this
 * age ends by budget + timeout; a request right after a reopen ends by load timeout + request timeout. Both are inside
 * the cap (test/browser-transport.test.ts checks the arithmetic).
 */
export const FANTRAX_CONNECTION_BUDGET_MS = 20_000;
/** The page loaded to give the API calls Fantrax's origin: small, public, and not part of the web app. */
export const FANTRAX_ORIGIN_PAGE = `${FANTRAX_ORIGIN}/robots.txt`;

type FetchResult = { status: number; text: string; finalUrl: string };

/** The Playwright `Page` methods used. */
export interface FantraxRemotePage {
  goto(url: string, options: { waitUntil: "domcontentloaded"; timeout: number }): Promise<{ status(): number } | null>;
  url(): string;
  content(): Promise<string>;
  evaluate(fn: (arg: readonly [string, string, number]) => Promise<FetchResult>, arg: readonly [string, string, number]): Promise<FetchResult>;
}
/** The Playwright `BrowserContext` methods used. */
export interface FantraxRemoteContext {
  addCookies(cookies: Array<{ name: string; value: string; url: string }>): Promise<void>;
  newPage(): Promise<FantraxRemotePage>;
}
/** The Playwright `Browser` methods used (connectOverCDP's result). */
export interface FantraxRemoteBrowser {
  newContext(options: { userAgent?: string; viewport: { width: number; height: number } }): Promise<FantraxRemoteContext>;
  close(): Promise<void>;
  isConnected?(): boolean;
}

/**
 * Nothing was sent: the Browserless connection could not be opened, or Fantrax answered the origin page busy (HTTP 429
 * or 5xx). A not-sent error, so a write step never reports it as posted (audit BUG-017); the jobs keep the move
 * approved for the next run.
 */
export class FantraxBrowserUnavailableError extends FantraxNotSentError {
  constructor(detail: string, lead = "could not open a Browserless browser for Fantrax") {
    super(`${lead} (nothing was sent): ${detail}`);
    this.name = "FantraxBrowserUnavailableError";
  }
}

/**
 * The cookie header string as Chrome's DevTools shows it (`name=value; name=value`), with or without a leading
 * `Cookie:`, as browser cookies. Values keep any `=` after the first.
 */
export function parseCookieHeader(header: string): Array<{ name: string; value: string }> {
  const out: Array<{ name: string; value: string }> = [];
  for (const part of header.trim().replace(/^cookie:\s*/i, "").split(";")) {
    const p = part.trim();
    const eq = p.indexOf("=");
    if (eq <= 0) continue;
    out.push({ name: p.slice(0, eq).trim(), value: p.slice(eq + 1).trim() });
  }
  return out;
}

/**
 * Signs that the origin page is not Fantrax answering: its sign-in page, or a CAPTCHA / bot check (never answered).
 * The status and the page title decide, not the body: robots.txt itself may list challenge paths. A challenge title
 * wins whatever the status (Cloudflare's "Just a moment..." comes as a 503). A bare 429 or 5xx is not a sign-in stop:
 * that is `busyReason` (audit BUG-017).
 */
export function blockedReason(url: string, status: number, html: string): string | undefined {
  if (/\/login|signin/i.test(url)) return `redirected to ${url}`;
  if (/<title>[^<]*(just a moment|attention required|captcha|verify you are human)/i.test(html)) return "a CAPTCHA or bot check instead of Fantrax";
  if (status === 403) return `a CAPTCHA or bot check instead of Fantrax (HTTP ${status})`;
  return undefined;
}

/**
 * A transient answer on the origin page (a rate limit, or Fantrax / its CDN down): nothing is sent and the run simply
 * tries later. It used to read as a sign-in stop, which asked Kyle for a cookie he did not need (audit BUG-017).
 */
export function busyReason(status: number): string | undefined {
  if (status === 429 || (status >= 500 && status <= 599)) return `Fantrax answered HTTP ${status} on the origin page (busy or rate-limited, not a sign-in)`;
  return undefined;
}

export class BrowserFantraxTransport implements FantraxTransport {
  private browser?: FantraxRemoteBrowser;
  private page?: FantraxRemotePage;
  private openedAt = 0;
  private readonly cookies: Array<{ name: string; value: string }>;
  /** Connections opened so far (Browserless bills each started 30 s of one). */
  connections = 0;

  constructor(
    private readonly opts: {
      connect: () => Promise<FantraxRemoteBrowser>;
      cookie: string;
      userAgent?: string;
      budgetMs?: number;
      timeoutMs?: number;
      clock?: () => number;
    },
  ) {
    this.cookies = parseCookieHeader(opts.cookie);
    if (!this.cookies.length) throw new Error("Fantrax cookie is empty (expected name=value; name=value)");
  }

  private now(): number {
    return (this.opts.clock ?? Date.now)();
  }

  async post(url: string, body: unknown): Promise<FetchResult> {
    if (!url.startsWith(`${FANTRAX_ORIGIN}/`)) throw new FantraxNotSentError(`refusing a non-Fantrax url: ${url}`);
    const budget = this.opts.budgetMs ?? FANTRAX_CONNECTION_BUDGET_MS;
    if (!this.page || this.now() - this.openedAt > budget || this.browser?.isConnected?.() === false) await this.reopen();
    const sent = this.page!.evaluate(
      async ([u, b, ms]) => {
        // Runs inside the Browserless page: a same-origin request carrying Fantrax's cookies, as the web app sends it.
        const r = await fetch(u, { method: "POST", body: b, credentials: "same-origin", headers: { "content-type": "text/plain", accept: "application/json, text/plain, */*" }, signal: AbortSignal.timeout(ms) });
        return { status: r.status, text: await r.text(), finalUrl: r.url };
      },
      [url, JSON.stringify(body), this.opts.timeoutMs ?? FANTRAX_REQUEST_TIMEOUT_MS] as const,
    );
    try {
      return await sent;
    } catch (e) {
      // The connection dropped or the in-page fetch gave up: no answer. Named, so a read or a preview that ends this way
      // is not taken for Fantrax refusing the lineup (audit BUG-115); a write may still have left. The page is dropped
      // (audit X-07): the next call, the re-read that settles a save, opens a fresh one instead of the dead one.
      await this.close();
      throw new FantraxTransportError(`no answer from the Browserless browser: ${(e as Error).message}`);
    }
  }

  private async reopen(): Promise<void> {
    await this.close();
    this.openedAt = this.now();
    let page: FantraxRemotePage;
    let status = 0;
    try {
      this.browser = await this.opts.connect();
      this.connections++;
      const context = await this.browser.newContext({ userAgent: this.opts.userAgent, viewport: { width: 1280, height: 900 } });
      await context.addCookies(this.cookies.map((c) => ({ ...c, url: `${FANTRAX_ORIGIN}/` })));
      page = await context.newPage();
      status = (await page.goto(FANTRAX_ORIGIN_PAGE, { waitUntil: "domcontentloaded", timeout: this.opts.timeoutMs ?? FANTRAX_REQUEST_TIMEOUT_MS }))?.status() ?? 0;
    } catch (e) {
      await this.close();
      throw new FantraxBrowserUnavailableError((e as Error).message);
    }
    const reason = blockedReason(page.url(), status, await page.content().catch(() => ""));
    if (reason) {
      await this.close();
      // Before the request left: a write step hands this to its caller instead of reporting "posted" (audit BUG-017).
      throw new LoginRequiredError(reason, true);
    }
    const busy = busyReason(status);
    if (busy) {
      await this.close();
      throw new FantraxBrowserUnavailableError(busy, "Fantrax was busy for the Browserless browser");
    }
    this.page = page;
  }

  /** Close the connection (the jobs call this as soon as their Fantrax calls are done; a later call reopens). */
  async close(): Promise<void> {
    const b = this.browser;
    this.browser = undefined;
    this.page = undefined;
    await b?.close().catch(() => undefined);
  }
}
