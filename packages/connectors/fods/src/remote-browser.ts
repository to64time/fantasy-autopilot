/**
 * The cloud FODS browser: page loads inside a browser at Browserless holding Kyle's FODS session cookie, never a
 * request from Trigger.dev itself (CLAUDE.md hard rule 7, the same reason the Fantrax calls go through Browserless).
 * Reads only: the salary reads (My Team, Rosters, a team's cap table) are GETs, and `postJson` refuses, so the cloud
 * can never save anything on FODS, whatever the write gate allows on Kyle's own machine (Kyle, Oct 27 2026: salaries
 * from FODS, read in the cloud).
 *
 * Browserless's free plan closes a connection after 60 s and bills each started 30 s: the connection is reopened
 * before a load once it is `budgetMs` old, and the jobs close it as soon as their reads are done. A sign-in page or a
 * bot check stops the read (`LoginRequiredError`); nothing is ever typed into either. The browser is typed
 * structurally (the few Playwright methods used), so this package needs no browser dependency.
 */
import { type FetchedPage, FODS_ORIGIN, type FodsBrowser, LoginRequiredError, isSignInPage } from "./browser";

export const FODS_PROVIDER_CAP_MS = 60_000;
export const FODS_LOAD_TIMEOUT_MS = 15_000;
/** Reopen before a load once the connection is this old: a load started then ends inside the cap. */
export const FODS_CONNECTION_BUDGET_MS = 30_000;

/** The Playwright `Page` methods used. */
export interface FodsRemotePage {
  goto(url: string, options: { waitUntil: "domcontentloaded"; timeout: number }): Promise<{ status(): number } | null>;
  url(): string;
  content(): Promise<string>;
}
/** The Playwright `BrowserContext` methods used. */
export interface FodsRemoteContext {
  addCookies(cookies: Array<{ name: string; value: string; url: string }>): Promise<void>;
  newPage(): Promise<FodsRemotePage>;
}
/** The Playwright `Browser` methods used (connectOverCDP's result). */
export interface FodsRemoteBrowser {
  newContext(options: { userAgent?: string; viewport: { width: number; height: number } }): Promise<FodsRemoteContext>;
  close(): Promise<void>;
  isConnected?(): boolean;
}

export class FodsBrowserUnavailableError extends Error {
  constructor(detail: string) {
    super(`could not open a Browserless browser for FODS (nothing was read): ${detail}`);
    this.name = "FodsBrowserUnavailableError";
  }
}

export class ReadOnlyFodsBrowserError extends Error {
  constructor(url: string) {
    super(`Refusing to POST to ${url}: the cloud FODS browser only reads.`);
    this.name = "ReadOnlyFodsBrowserError";
  }
}

/** A cookie header as Chrome's DevTools shows it (`name=value; name=value`, with or without `Cookie:`). */
export function cookiesFromHeader(header: string): Array<{ name: string; value: string }> {
  const out: Array<{ name: string; value: string }> = [];
  for (const part of header.trim().replace(/^cookie:\s*/i, "").split(";")) {
    const p = part.trim();
    const eq = p.indexOf("=");
    if (eq > 0) out.push({ name: p.slice(0, eq).trim(), value: p.slice(eq + 1).trim() });
  }
  return out;
}

/** A bot check instead of FODS (never answered): a refusal status, or a challenge page's title. */
export function botCheck(status: number, html: string): string | undefined {
  if (/<title>[^<]*(just a moment|attention required|captcha|verify you are human)/i.test(html)) return "a CAPTCHA or bot check instead of FODS";
  if (status === 403) return `a CAPTCHA or bot check instead of FODS (HTTP ${status})`;
  return undefined;
}

/**
 * A bare rate limit or server error (429, 5xx with no challenge page) is FODS being busy or down, not a sign-in stop:
 * reported as the browser being unavailable, so a transient answer never raises "sign in again" (the same rule as the
 * Fantrax transport, audit BUG-017).
 */
export function busyAnswer(status: number): string | undefined {
  return status === 429 || (status >= 500 && status < 600) ? `FODS answered HTTP ${status}` : undefined;
}

export class BrowserFodsBrowser implements FodsBrowser {
  private browser?: FodsRemoteBrowser;
  private page?: FodsRemotePage;
  private openedAt = 0;
  private readonly cookies: Array<{ name: string; value: string }>;
  /** Connections opened so far (Browserless bills each started 30 s of one). */
  connections = 0;

  constructor(
    private readonly opts: { connect: () => Promise<FodsRemoteBrowser>; cookie: string; userAgent?: string; budgetMs?: number; timeoutMs?: number; clock?: () => number },
  ) {
    this.cookies = cookiesFromHeader(opts.cookie);
    if (!this.cookies.length) throw new Error("FODS cookie is empty (expected name=value; name=value)");
  }

  private now(): number {
    return (this.opts.clock ?? Date.now)();
  }

  async get(url: string): Promise<FetchedPage> {
    const abs = new URL(url, FODS_ORIGIN);
    if (abs.origin !== FODS_ORIGIN) throw new Error(`refusing a non-FODS url: ${url}`);
    if (!this.page || this.now() - this.openedAt > (this.opts.budgetMs ?? FODS_CONNECTION_BUDGET_MS) || this.browser?.isConnected?.() === false) await this.reopen();
    const res = await this.page!.goto(abs.toString(), { waitUntil: "domcontentloaded", timeout: this.opts.timeoutMs ?? FODS_LOAD_TIMEOUT_MS });
    const status = res?.status() ?? 0;
    const html = await this.page!.content();
    const page: FetchedPage = { html, finalUrl: this.page!.url(), status, fetchedAt: new Date(this.now()) };
    const blocked = botCheck(status, html);
    const busy = blocked ? undefined : busyAnswer(status);
    if (busy) {
      await this.close();
      throw new FodsBrowserUnavailableError(`${abs.toString()} (${busy})`);
    }
    if (blocked || isSignInPage(page)) {
      await this.close();
      throw new LoginRequiredError(blocked ? `${abs.toString()} (${blocked})` : page.finalUrl);
    }
    return page;
  }

  async postJson(url: string): Promise<FetchedPage> {
    throw new ReadOnlyFodsBrowserError(url);
  }

  private async reopen(): Promise<void> {
    await this.close();
    this.openedAt = this.now();
    try {
      this.browser = await this.opts.connect();
      this.connections++;
      const context = await this.browser.newContext({ userAgent: this.opts.userAgent, viewport: { width: 1280, height: 900 } });
      await context.addCookies(this.cookies.map((c) => ({ ...c, url: `${FODS_ORIGIN}/` })));
      this.page = await context.newPage();
    } catch (e) {
      await this.close();
      throw new FodsBrowserUnavailableError((e as Error).message);
    }
  }

  /** Close the connection (a later load reopens one). */
  async close(): Promise<void> {
    const b = this.browser;
    this.browser = undefined;
    this.page = undefined;
    await b?.close().catch(() => undefined);
  }
}
