/**
 * The one way a cloud job reaches a third-party site: a browser at Browserless, driven over CDP. Trigger.dev's docs
 * prohibit direct scraping of third-party sites from Trigger.dev Cloud (account suspension) and require a proxy for any
 * tool, so the Yahoo cloud browser and the Hawks' Fantrax calls both go through here (CLAUDE.md, SETUP §8 and §9).
 * playwright-core is imported on the first connect only, so a job that never connects (the 4 AM planner) never loads it.
 */
import type { Browser } from "playwright-core";
import { browserlessEndpoint } from "./cloud-browser";
import { env } from "./env";

export async function connectBrowserless(): Promise<Browser> {
  const { chromium } = await import("playwright-core");
  return chromium.connectOverCDP(browserlessEndpoint(env.browserlessUrl(), env.browserlessToken()));
}

/** The slice of a Playwright browser `fetchJsonInBrowser` uses (a fake in tests). */
export interface JsonBrowser {
  newContext(options: { viewport: { width: number; height: number } }): Promise<{ newPage(): Promise<{ goto(url: string, options: { waitUntil: "domcontentloaded"; timeout: number }): Promise<{ status(): number; text(): Promise<string> } | null> }> }>;
  close(): Promise<void>;
}

/**
 * A public JSON document read by a Browserless browser (a fresh context, no cookies): how a cloud job reads a
 * third-party API it may not call directly from Trigger.dev (ESPN's live injury list). One connection, closed after;
 * about one Browserless unit.
 */
export async function fetchJsonInBrowser(url: string, opts: { connect?: () => Promise<JsonBrowser>; timeoutMs?: number } = {}): Promise<unknown> {
  const browser = await (opts.connect ?? (connectBrowserless as unknown as () => Promise<JsonBrowser>))();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: opts.timeoutMs ?? 15_000 });
    if (!res) throw new Error(`no response from ${url}`);
    if (res.status() >= 400) throw new Error(`HTTP ${res.status()} from ${url}`);
    return JSON.parse(await res.text());
  } finally {
    await browser.close().catch(() => undefined);
  }
}

