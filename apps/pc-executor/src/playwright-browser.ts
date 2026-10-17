/**
 * YahooBrowser on Playwright with a persistent Chromium profile: Kyle signs in to Yahoo once in that
 * profile window, and later runs reuse the cookies. Page loads and form saves are the shared
 * `TabYahooBrowser` (the cloud browser runs the same code on a Browserless tab).
 * Headful by default so a login or verification prompt is visible; the executor stops at either.
 */
import { chromium, type BrowserContext, type Page } from "playwright";
import { type FetchedPage, ProviderUnavailableError, type SessionState, TabYahooBrowser, type YahooBrowser, looksLikeLogin, yahooOnly } from "@fa/connector-yahoo";

/** Playwright's error when the window was closed under it. */
const CLOSED = /has been closed|Target closed|Browser closed|browser has disconnected/i;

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
  private readonly tabs: TabYahooBrowser;
  constructor(private readonly opts: PlaywrightOptions) {
    this.tabs = new TabYahooBrowser(async () => {
      await this.open();
      return this.page!;
    }, opts.politeDelayMs);
  }

  async open(): Promise<void> {
    if (this.context) return;
    this.context = await chromium.launchPersistentContext(this.opts.profileDir, {
      headless: this.opts.headless ?? false,
      executablePath: this.opts.executablePath,
      viewport: { width: 1280, height: 900 },
    });
    this.page = this.context.pages()[0] ?? (await this.context.newPage());
    // Kyle may close the window: forget it, so the next pass opens a new one instead of failing every move.
    this.context.on("close", () => {
      this.context = undefined;
      this.page = undefined;
    });
  }

  async close(): Promise<void> {
    await this.context?.close();
    this.context = undefined;
    this.page = undefined;
  }

  /** A load cut off by a closed window stops the pass with the moves still approved (the next pass reopens it). */
  async get(url: string): Promise<FetchedPage> {
    try {
      return await this.tabs.get(url);
    } catch (e) {
      if (CLOSED.test((e as Error).message)) throw new ProviderUnavailableError(`the browser window was closed: ${(e as Error).message}`);
      throw e;
    }
  }

  post(url: string, body: URLSearchParams): Promise<FetchedPage> {
    return this.tabs.post(url, body);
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

  /**
   * The signed-in session for the cloud browser: the profile's Yahoo cookies and storage, and this browser's user agent.
   * Only after `url` (my team page) loads signed in; undefined when Yahoo shows a sign-in page instead.
   */
  async exportSession(url: string): Promise<{ state: SessionState; userAgent: string } | undefined> {
    const page = await this.get(url);
    if (looksLikeLogin(page) || !/statTable/.test(page.html)) return undefined;
    return { state: yahooOnly(await this.context!.storageState()), userAgent: await this.page!.evaluate(() => navigator.userAgent) };
  }
}
