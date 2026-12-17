/**
 * The cloud browser for Yahoo (Kyle, Oct 16-17 2026: a cloud browser is allowed, on Trigger.dev with Browserless).
 * Trigger.dev's terms forbid browsing third-party sites from its own servers without a proxy, so the browser runs at
 * Browserless (free plan) and this job only drives it over CDP. Kyle's signed-in session comes from his PC, sealed;
 * the job opens it, presents his PC's user agent, and seals the refreshed cookies back after each pass.
 *
 * Browserless's free plan caps a connection at 60 s, so `CloudSession` reconnects before a page load once a connection
 * is CONNECTION_BUDGET_MS old (MOVE_BUDGET_MS inside a move) or dropped, carrying the cookies over, and opens a fresh one
 * before each move. A form save always runs on the tab its form page is on and never triggers a reconnect; on a dropped
 * connection it is refused unsent (NotPostedError). A connection that cannot be opened is a ProviderUnavailableError: the
 * pass stops with every approved move still queued.
 */
import { type BrowserTab, NotPostedError, ProviderUnavailableError, type SessionState, yahooOnly } from "@fa/connector-yahoo";

/** Browserless's free plan closes a connection after this long. */
export const PROVIDER_CAP_MS = 60_000;
/** Playwright's timeout for a page load on the cloud tab (its default is 30 s). */
export const PAGE_TIMEOUT_MS = 15_000;
/** The longest wait between page loads (TabYahooBrowser's polite delay). */
export const POLITE_MS = 1_500;
/** What a save is guaranteed on the connection its form page loaded on (Yahoo usually answers in 1-5 s). */
export const SAVE_ROOM_MS = 30_000;
/**
 * Reconnect before a page load once the connection is this old (timed from before the connect). A typical read then
 * lasts under 30 s per connection, one Browserless unit; the worst case (a load started at 20 s plus the polite wait and
 * PAGE_TIMEOUT_MS) ends by about 37 s, inside the 60 s cap.
 */
export const CONNECTION_BUDGET_MS = 20_000;
/**
 * The same inside a move (after `fresh()`), where a save may follow the load on the same connection: a load started
 * at this age plus the polite wait and PAGE_TIMEOUT_MS still leaves SAVE_ROOM_MS before the cap.
 */
export const MOVE_BUDGET_MS = PROVIDER_CAP_MS - SAVE_ROOM_MS - PAGE_TIMEOUT_MS - POLITE_MS;
/** Before a move, a connection younger than this is kept; an older one is replaced, so the move starts with a full budget. */
export const FRESH_FOR_MOVE_MS = 5_000;

export interface RemoteContext {
  newPage(): Promise<BrowserTab>;
  storageState(): Promise<SessionState>;
}
export interface RemoteBrowser {
  newContext(options: { storageState: SessionState; userAgent?: string; viewport: { width: number; height: number } }): Promise<RemoteContext>;
  close(): Promise<void>;
  isConnected?(): boolean;
}

export class CloudSession {
  private browser?: RemoteBrowser;
  private context?: RemoteContext;
  private page?: BrowserTab;
  private openedAt = 0;
  /** Set by `fresh()` before a move, cleared by its save: a move's form-page loads use the tighter MOVE_BUDGET_MS. */
  private inMove = false;
  /** Connections opened so far (each is billed by Browserless in 30-second units). */
  connections = 0;

  constructor(
    private readonly connect: () => Promise<RemoteBrowser>,
    private state: SessionState,
    private readonly userAgent: string | undefined,
    private readonly budgetMs = CONNECTION_BUDGET_MS,
    private readonly clock: () => number = Date.now,
  ) {}

  /**
   * The tab for `TabYahooBrowser`. A page load may reconnect (old or dropped connection); a form save always runs on the
   * tab its form page was loaded in, and never on a fresh blank tab, where the same-origin save would go out without
   * Yahoo's cookies.
   */
  async tab(purpose: "get" | "post"): Promise<BrowserTab> {
    if (purpose === "post") {
      // Refused unsent, so the move stays approved: a save on a fresh tab would go out without Yahoo's cookies, and one on
      // a dropped connection never leaves.
      if (!this.page) throw new NotPostedError("no Yahoo page is open to save from; nothing was sent");
      if (this.browser?.isConnected?.() === false) throw new NotPostedError("the Browserless connection dropped before the save; nothing was sent");
      // The move's form pages are loaded: from here (its re-read, the rosters after it) the read budget applies again.
      this.inMove = false;
      return this.page;
    }
    const budget = this.inMove ? Math.min(this.budgetMs, MOVE_BUDGET_MS) : this.budgetMs;
    if (!this.page || this.clock() - this.openedAt > budget || this.browser?.isConnected?.() === false) await this.reopen();
    return this.page!;
  }

  /** Before a move: a connection with its whole budget ahead, so the move's reads and save never straddle a reconnect. */
  async fresh(): Promise<void> {
    this.inMove = true;
    if (!this.page || this.clock() - this.openedAt > FRESH_FOR_MOVE_MS || this.browser?.isConnected?.() === false) await this.reopen();
  }

  private async reopen(): Promise<void> {
    await this.saveAndClose();
    this.openedAt = this.clock();
    try {
      this.browser = await this.connect();
      this.connections++;
      this.context = await this.browser.newContext({ storageState: this.state, userAgent: this.userAgent, viewport: { width: 1280, height: 900 } });
      this.page = await this.context.newPage();
      this.page.setDefaultTimeout?.(PAGE_TIMEOUT_MS);
    } catch (e) {
      await this.saveAndClose();
      throw new ProviderUnavailableError(`could not open a Browserless browser: ${(e as Error).message}`);
    }
  }

  private async saveAndClose(): Promise<void> {
    if (this.context) {
      try {
        // Only Yahoo's cookies and storage are kept, as on the PC's export.
        this.state = yahooOnly(await this.context.storageState());
      } catch {
        // The provider closed the connection first: keep the cookies we had.
      }
    }
    await this.browser?.close().catch(() => undefined);
    this.browser = undefined;
    this.context = undefined;
    this.page = undefined;
  }

  /** Close the connection and return the latest cookies (Yahoo refreshes them as pages load). */
  async close(): Promise<SessionState> {
    await this.saveAndClose();
    return this.state;
  }
}

export type CloudMode = "off" | "read" | "run";

/** YAHOO_CLOUD on Trigger.dev: off (default), read (roster reads and probes only) or run (also the approved moves). */
export function cloudMode(value: string | undefined): CloudMode {
  return value === "read" || value === "run" ? value : "off";
}

/** Whether a cloud job of `mode` may run under the YAHOO_CLOUD setting. */
export function cloudPermits(setting: CloudMode, mode: "probe" | "read" | "run"): boolean {
  if (setting === "off") return false;
  return mode !== "run" || setting === "run";
}

/** The Browserless endpoint with the token (never logged). */
export function browserlessEndpoint(base: string, token: string): string {
  const u = new URL(base);
  u.searchParams.set("token", token);
  return u.toString();
}

/**
 * Error text with the Browserless token cut out (audit S-05): the token's own value wherever it stands (plain or
 * URL-encoded) and the value of any `token=` parameter, whatever the address's scheme. Playwright strips the query from
 * a `wss://` endpoint in its errors but prints an `https://` one whole, and that text goes into exceptions, pushes and
 * the run log.
 */
export function scrubBrowserlessToken(text: string, token: string | undefined): string {
  let out = text;
  for (const t of token ? [token, encodeURIComponent(token)] : []) if (t) out = out.split(t).join("[token]");
  return out.replace(/([?&;]token=)[^&\s"'<>)]+/gi, "$1[token]");
}

/** An error with the token cut from its message and stack (the same error object when nothing was cut). */
export function scrubBrowserlessError(e: unknown, token: string | undefined): unknown {
  if (!(e instanceof Error)) return typeof e === "string" ? scrubBrowserlessToken(e, token) : e;
  const message = scrubBrowserlessToken(e.message, token);
  const stack = e.stack ? scrubBrowserlessToken(e.stack, token) : e.stack;
  if (message === e.message && stack === e.stack) return e;
  try {
    e.message = message;
    if (stack) e.stack = stack;
    return e;
  } catch {
    const copy = new Error(message);
    copy.name = e.name;
    return copy;
  }
}
