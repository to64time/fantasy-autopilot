/**
 * YahooBrowser on Playwright with a persistent Chromium profile: Kyle signs in to Yahoo once in that
 * profile window, and later runs reuse the cookies. Page loads and form saves are the shared
 * `TabYahooBrowser` (the cloud browser runs the same code on a Browserless tab).
 * Headful by default so a login or verification prompt is visible; the executor stops at either.
 */
import { chromium, type BrowserContext, type Page } from "playwright";
import { type FetchedPage, NotPostedError, ProviderUnavailableError, type SessionState, TabYahooBrowser, type YahooBrowser, looksLikeLogin, yahooOnly } from "@fa/connector-yahoo";

/** Playwright's error when the window was closed under it. */
const CLOSED = /has been closed|Target closed|Browser closed|browser has disconnected/i;
/** Chromium's refusal to open a profile another process has open (Linux/macOS, Windows). */
const PROFILE_IN_USE = /ProcessSingleton|SingletonLock|profile (directory )?is already in use|Opening in existing browser session/i;

export interface PlaywrightOptions {
  /** Directory for the persistent profile (cookies live here, nowhere else). */
  profileDir: string;
  headless?: boolean;
  /** Use a specific Chromium/Chrome binary instead of Playwright's download. */
  executablePath?: string;
  /** Milliseconds between page loads, so the connector never hammers Yahoo. */
  politeDelayMs?: number;
  /** Opens the persistent context (tests pass a fake). */
  launch?: (profileDir: string, options: Parameters<typeof chromium.launchPersistentContext>[1]) => Promise<BrowserContext>;
}

export class PlaywrightYahooBrowser implements YahooBrowser {
  private context?: BrowserContext;
  private page?: Page;
  private readonly tabs: TabYahooBrowser;
  constructor(private readonly opts: PlaywrightOptions) {
    this.tabs = new TabYahooBrowser(async (purpose) => {
      // A save goes out only from the tab its form page loaded in; if that tab or window is gone, nothing is sent.
      if (purpose === "post") {
        if (!this.page || this.page.isClosed()) throw new NotPostedError("the browser window or tab was closed before the save; nothing was sent");
        return this.page;
      }
      return this.openTab();
    }, opts.politeDelayMs);
  }

  /**
   * Opens the profile window when it is not open. A launch that fails (most often: the profile is open in another
   * executor command or a `login` window) is a ProviderUnavailableError, so the pass stops with every move still approved.
   */
  async open(): Promise<void> {
    if (this.context) return;
    let context: BrowserContext;
    try {
      context = await (this.opts.launch ?? ((dir, o) => chromium.launchPersistentContext(dir, o)))(this.opts.profileDir, {
        headless: this.opts.headless ?? false,
        executablePath: this.opts.executablePath,
        viewport: { width: 1280, height: 900 },
      });
    } catch (e) {
      const message = (e as Error).message;
      throw new ProviderUnavailableError(
        PROFILE_IN_USE.test(message)
          ? "the Yahoo profile is open in another executor command or login window; stop it (Ctrl+C) and run one command at a time"
          : `could not open the browser: ${message.split("\n")[0]}`,
      );
    }
    this.context = context;
    this.page = context.pages()[0] ?? (await context.newPage());
    // Kyle may close the window: forget it, so the next pass opens a new one instead of failing every move. Only this
    // context's own close counts, never an older one's.
    context.on("close", () => {
      if (this.context !== context) return;
      this.context = undefined;
      this.page = undefined;
    });
  }

  /** The tab for a page load: the window is opened if needed, and a closed executor tab is replaced (another open one, or a new one). */
  private async openTab(): Promise<Page> {
    await this.open();
    if (!this.page || this.page.isClosed()) this.page = this.context!.pages().find((p) => !p.isClosed()) ?? (await this.context!.newPage());
    return this.page;
  }

  async close(): Promise<void> {
    const context = this.context;
    this.context = undefined;
    this.page = undefined;
    await context?.close();
  }

  /** A load cut off by a closed window stops the pass with the moves still approved (the next pass reopens it). */
  async get(url: string): Promise<FetchedPage> {
    try {
      return await this.tabs.get(url);
    } catch (e) {
      if (!(e instanceof ProviderUnavailableError) && CLOSED.test((e as Error).message)) throw new ProviderUnavailableError(`the browser window was closed: ${(e as Error).message}`);
      throw e;
    }
  }

  post(url: string, body: URLSearchParams): Promise<FetchedPage> {
    return this.tabs.post(url, body);
  }

  /** Open the league page in the window so Kyle can sign in; returns once a team page loads signed-in. */
  async waitForLogin(url: string, timeoutMs = 10 * 60_000): Promise<boolean> {
    await (await this.openTab()).goto(url, { waitUntil: "domcontentloaded" });
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const page = await this.openTab();
      if (!/login\.yahoo\.com/.test(page.url()) && (await page.$("table[id^=statTable]"))) return true;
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
