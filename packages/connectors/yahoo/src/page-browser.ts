/**
 * YahooBrowser on a real browser tab, shared by Kyle's PC (a persistent Chromium profile) and the cloud browser (a fresh
 * Chromium with his sealed session). Pages are fetched by navigating the tab; form saves run as a same-origin fetch
 * inside the page, so Yahoo sees an ordinary browser request. The tab is typed structurally (the few Playwright `Page`
 * methods used), so this package needs no browser dependency.
 */
import type { FetchedPage, YahooBrowser } from "./browser";

type PostResult = { status: number; url: string; html: string };

/** The Playwright `Page` methods the connector uses. */
export interface BrowserTab {
  goto(url: string, options: { waitUntil: "domcontentloaded" }): Promise<{ status(): number } | null>;
  content(): Promise<string>;
  url(): string;
  evaluate(fn: (arg: readonly [string, string]) => Promise<PostResult>, arg: readonly [string, string]): Promise<PostResult>;
  /** Playwright's per-page timeout for loads (the cloud sets it under its provider's connection cap). */
  setDefaultTimeout?(ms: number): void;
}

export class TabYahooBrowser implements YahooBrowser {
  private lastLoad = 0;
  /**
   * `tab` opens the browser on first use. It is told what the tab is for: a page load may get a new connection (the
   * cloud browser reconnects inside its provider's session cap), a form save always gets the tab the form page is on.
   * `politeDelayMs` spaces page loads so the connector never hammers Yahoo.
   */
  constructor(private readonly tab: (purpose: "get" | "post") => Promise<BrowserTab>, private readonly politeDelayMs = 1500) {}

  private async polite(): Promise<void> {
    const wait = this.politeDelayMs - (Date.now() - this.lastLoad);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.lastLoad = Date.now();
  }

  async get(url: string): Promise<FetchedPage> {
    const page = await this.tab("get");
    await this.polite();
    const resp = await page.goto(url, { waitUntil: "domcontentloaded" });
    return { html: await page.content(), finalUrl: page.url(), status: resp?.status() ?? 0, fetchedAt: new Date() };
  }

  async post(url: string, body: URLSearchParams): Promise<FetchedPage> {
    const page = await this.tab("post");
    await this.polite();
    const result = await page.evaluate(
      async ([u, b]) => {
        // A save that hangs must not hold the executor lease forever; a timeout reads as a failed post (never retried).
        const r = await fetch(u, { method: "POST", body: new URLSearchParams(b), credentials: "same-origin", headers: { "content-type": "application/x-www-form-urlencoded" }, signal: AbortSignal.timeout(90_000) });
        return { status: r.status, url: r.url, html: await r.text() };
      },
      [url, body.toString()] as const,
    );
    return { html: result.html, finalUrl: result.url, status: result.status, fetchedAt: new Date() };
  }
}
