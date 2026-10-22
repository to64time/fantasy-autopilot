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
