/**
 * YahooBrowser on Playwright with a persistent Chromium profile: Kyle signs in to Yahoo once in that
 * profile window, and later runs reuse the cookies. Pages are fetched by navigating a real tab;
 * form saves run as a same-origin fetch inside the page, so Yahoo sees an ordinary browser request.
 * Headful by default so a login or verification prompt is visible; the executor stops at either.
 */
import { chromium, type BrowserContext, type Page } from "playwright";
import type { FetchedPage, YahooBrowser } from "@fa/connector-yahoo";

export interface PlaywrightOptions {
  /** Directory for the persistent profile (cookies live here, nowhere else). */
  profileDir: string;
  headless?: boolean;
  /** Use a specific Chromium/Chrome binary instead of Playwright's download. */
  executablePath?: string;
  /** Milliseconds between page loads, so the connector never hammers Yahoo. */
  politeDelayMs?: number;
}

export class PlaywrightYahooBrowser implements YahooBrowser {
  private context?: BrowserContext;
  private page?: Page;
  private lastLoad = 0;
  constructor(private readonly opts: PlaywrightOptions) {}

  async open(): Promise<void> {
    if (this.context) return;
    this.context = await chromium.launchPersistentContext(this.opts.profileDir, {
      headless: this.opts.headless ?? false,
      executablePath: this.opts.executablePath,
      viewport: { width: 1280, height: 900 },
    });
    this.page = this.context.pages()[0] ?? (await this.context.newPage());
  }

  async close(): Promise<void> {
    await this.context?.close();
    this.context = undefined;
    this.page = undefined;
  }

  private async polite(): Promise<void> {
    const wait = (this.opts.politeDelayMs ?? 1500) - (Date.now() - this.lastLoad);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.lastLoad = Date.now();
  }

  async get(url: string): Promise<FetchedPage> {
    await this.open();
    await this.polite();
    const resp = await this.page!.goto(url, { waitUntil: "domcontentloaded" });
    return { html: await this.page!.content(), finalUrl: this.page!.url(), status: resp?.status() ?? 0, fetchedAt: new Date() };
  }

  async post(url: string, body: URLSearchParams): Promise<FetchedPage> {
    await this.open();
    await this.polite();
    const result = await this.page!.evaluate(
      async ([u, b]) => {
        const r = await fetch(u, { method: "POST", body: new URLSearchParams(b), credentials: "same-origin", headers: { "content-type": "application/x-www-form-urlencoded" } });
        return { status: r.status, url: r.url, html: await r.text() };
      },
      [url, body.toString()] as const,
    );
    return { html: result.html, finalUrl: result.url, status: result.status, fetchedAt: new Date() };
  }

  /** Open the league page in the window so Kyle can sign in; returns once a team page loads signed-in. */
  async waitForLogin(url: string, timeoutMs = 10 * 60_000): Promise<boolean> {
    await this.open();
    await this.page!.goto(url, { waitUntil: "domcontentloaded" });
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (!/login\.yahoo\.com/.test(this.page!.url()) && (await this.page!.$("table[id^=statTable]"))) return true;
      await new Promise((r) => setTimeout(r, 2000));
    }
    return false;
  }
}
