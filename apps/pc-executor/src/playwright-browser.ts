/**
 * YahooBrowser on Playwright with a persistent Chromium profile: Kyle signs in to Yahoo once in that
 * profile window, and later runs reuse the cookies. Page loads and form saves are the shared
 * `TabYahooBrowser` (the cloud browser runs the same code on a Browserless tab).
 * Headful by default so a login or verification prompt is visible; the executor stops at either.
 */
import { openSync, closeSync, readFileSync, readlinkSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright";
import { type FetchedPage, NotPostedError, ProviderUnavailableError, type SessionState, TabYahooBrowser, type YahooBrowser, looksLikeLogin, yahooOnly } from "@fa/connector-yahoo";

/** Playwright's error when the window was closed under it, or its tab crashed. */
const CLOSED = /has been closed|Target closed|Browser closed|browser has disconnected|Page crashed|Target crashed/i;
/**
 * Chromium's refusal to open a profile another process has open: its own messages on Linux and macOS, or (Windows,
 * where chrome.exe hands the command line to the running browser and exits silently) the exit code in Playwright's
 * call log: 21 is Chromium's "profile in use", 0 the hand-over.
 */
const PROFILE_IN_USE = /ProcessSingleton|SingletonLock|profile (directory )?is already in use|Opening in existing browser session|exitCode=(0|21)\b/i;
const IN_USE_MESSAGE = "the Yahoo profile is open in another executor command or login window; stop it (Ctrl+C) and run one command at a time";

/** Whether `pid` is a running Chromium (Linux: /proc/<pid>/comm). Unknown (no /proc, e.g. macOS) counts as no. */
function isChromium(pid: number): boolean {
  try {
    return /chrom/i.test(readFileSync(`/proc/${pid}/comm`, "utf8"));
  } catch {
    return false;
  }
}

/** The two system calls the lock check makes, replaceable in tests (a held Windows lock cannot be made on Linux). */
export interface LockProbe {
  /** Open `path` for writing and close it; on Windows this throws EBUSY while Chromium holds the file. */
  touch(path: string): void;
  /** `process.kill(pid, 0)`: throws ESRCH for no such process, EPERM for one running as another user. */
  signal(pid: number): void;
}
const SYSTEM_LOCKS: LockProbe = { touch: (path) => closeSync(openSync(path, "r+")), signal: (pid) => process.kill(pid, 0) };

/**
 * Whether another Chromium has this profile open, checked before launching (a launch on Windows would only open a blank
 * window in that browser). Windows: its `lockfile` cannot be opened for writing while Chromium holds it. Elsewhere:
 * the `SingletonLock` link names "<host>-<pid>" of a running Chromium. A stale link whose pid now belongs to another
 * process (after a reboot) is not "in use": the launch goes ahead and Chromium sorts out its own lock.
 */
export function profileInUse(dir: string, platform: NodeJS.Platform = process.platform, chromium: (pid: number) => boolean = isChromium, sys: LockProbe = SYSTEM_LOCKS): boolean {
  if (platform === "win32") {
    try {
      sys.touch(join(dir, "lockfile"));
      return false;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      return code === "EBUSY" || code === "EPERM" || code === "EACCES";
    }
  }
  let target: string;
  try {
    target = readlinkSync(join(dir, "SingletonLock"));
  } catch {
    return false;
  }
  const m = target.match(/^(.*)-(\d+)$/);
  if (!m || m[1] !== hostname()) return false;
  try {
    sys.signal(Number(m[2]));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EPERM") return false;
  }
  return chromium(Number(m[2]));
}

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
  /** Whether the profile is already open elsewhere (tests pass a fake). */
  inUse?: (profileDir: string) => boolean;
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
    if ((this.opts.inUse ?? profileInUse)(this.opts.profileDir)) throw new ProviderUnavailableError(IN_USE_MESSAGE);
    let context: BrowserContext;
    try {
      context = await (this.opts.launch ?? ((dir, o) => chromium.launchPersistentContext(dir, o)))(this.opts.profileDir, {
        headless: this.opts.headless ?? false,
        executablePath: this.opts.executablePath,
        viewport: { width: 1280, height: 900 },
      });
    } catch (e) {
      const message = (e as Error).message;
      throw new ProviderUnavailableError(PROFILE_IN_USE.test(message) ? IN_USE_MESSAGE : `could not open the browser: ${message.split("\n")[0]}`);
    }
    this.context = context;
    this.adopt(context.pages()[0] ?? (await context.newPage()));
    // Kyle may close the window: forget it, so the next pass opens a new one instead of failing every move. Only this
    // context's own close counts, never an older one's.
    context.on("close", () => {
      if (this.context !== context) return;
      this.context = undefined;
      this.page = undefined;
    });
  }

  /** Make `page` the executor's tab. A crash ('Aw, Snap!') leaves it open but dead: it is closed and replaced. */
  private adopt(page: Page): void {
    this.page = page;
    page.on("crash", () => {
      if (this.page !== page) return;
      this.page = undefined;
      page.close().catch(() => undefined);
    });
  }

  /**
   * The tab for a page load: the window is opened if needed, and a closed or crashed executor tab is replaced by a new
   * tab (never by one of Kyle's own tabs in the window, which the executor would navigate away).
   */
  private async openTab(): Promise<Page> {
    await this.open();
    if (!this.page || this.page.isClosed()) this.adopt(await this.context!.newPage());
    return this.page!;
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

  /**
   * Open the league page in the window so Kyle can sign in: "signed-in" once a team page loads signed-in, "closed" when
   * he closes the window or the tab (never reopened behind his back), "timed-out" otherwise.
   */
  async waitForLogin(url: string, timeoutMs = 10 * 60_000): Promise<"signed-in" | "closed" | "timed-out"> {
    const page = await this.openTab();
    await page.goto(url, { waitUntil: "domcontentloaded" });
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (page.isClosed() || this.page !== page) return "closed";
      try {
        if (!/login\.yahoo\.com/.test(page.url()) && (await page.$("table[id^=statTable]"))) return "signed-in";
      } catch (e) {
        if (page.isClosed() || CLOSED.test((e as Error).message)) return "closed";
        // The page was navigating (Kyle signing in): look again.
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
    return "timed-out";
  }

  /**
   * The signed-in session for the cloud browser: the profile's Yahoo cookies and storage, and this browser's user agent.
   * Only after `url` (my team page) loads signed in; undefined when Yahoo shows a sign-in page instead.
   */
  async exportSession(url: string): Promise<{ state: SessionState; userAgent: string } | undefined> {
    const page = await this.get(url);
    if (looksLikeLogin(page) || !/statTable/.test(page.html)) return undefined;
    // A headless browser says so in its user agent; the cloud presents this one to Yahoo, so it reads as plain Chrome.
    const userAgent = (await this.page!.evaluate(() => navigator.userAgent)).replace(/HeadlessChrome/g, "Chrome");
    return { state: yahooOnly(await this.context!.storageState()), userAgent };
  }
}
