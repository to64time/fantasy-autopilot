/**
 * The cloud browser for Yahoo (Kyle, Oct 16-17 2026: a cloud browser is allowed, on Trigger.dev with Browserless).
 * Trigger.dev's terms forbid browsing third-party sites from its own servers without a proxy, so the browser runs at
 * Browserless (free plan) and this job only drives it over CDP. Kyle's signed-in session comes from his PC, sealed;
 * the job opens it, presents his PC's user agent, and seals the refreshed cookies back after each pass.
 *
 * Browserless's free plan caps a connection at a minute or two (its pages disagree), so `CloudSession` reconnects
 * before a page load once a connection is CONNECTION_BUDGET_MS old, carrying the cookies over. A form save always runs
 * on the tab its form page is on and never triggers a reconnect.
 */
import type { BrowserTab, SessionState } from "@fa/connector-yahoo";

/** Reconnect before a page load past this age: well inside a one-minute cap, with room for the load and a save. */
export const CONNECTION_BUDGET_MS = 40_000;

export interface RemoteContext {
  newPage(): Promise<BrowserTab>;
  storageState(): Promise<SessionState>;
}
export interface RemoteBrowser {
  newContext(options: { storageState: SessionState; userAgent?: string; viewport: { width: number; height: number } }): Promise<RemoteContext>;
  close(): Promise<void>;
}

export class CloudSession {
  private browser?: RemoteBrowser;
  private context?: RemoteContext;
  private page?: BrowserTab;
  private openedAt = 0;
  /** Connections opened so far (each is billed by Browserless in 30-second units). */
  connections = 0;

  constructor(
    private readonly connect: () => Promise<RemoteBrowser>,
    private state: SessionState,
    private readonly userAgent: string | undefined,
    private readonly budgetMs = CONNECTION_BUDGET_MS,
    private readonly clock: () => number = Date.now,
  ) {}

  /** The tab for `TabYahooBrowser`: a page load may reconnect, a form save never does. */
  async tab(purpose: "get" | "post"): Promise<BrowserTab> {
    if (!this.page || (purpose === "get" && this.clock() - this.openedAt > this.budgetMs)) await this.reopen();
    return this.page!;
  }

  private async reopen(): Promise<void> {
    await this.saveAndClose();
    this.browser = await this.connect();
    this.connections++;
    this.context = await this.browser.newContext({ storageState: this.state, userAgent: this.userAgent, viewport: { width: 1280, height: 900 } });
    this.page = await this.context.newPage();
    this.openedAt = this.clock();
  }

  private async saveAndClose(): Promise<void> {
    if (this.context) {
      try {
        this.state = await this.context.storageState();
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
