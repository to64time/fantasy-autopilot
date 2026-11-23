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

/** The slice of a Playwright page `fetchJsonInBrowser` uses (a fake in tests). */
export interface JsonPage {
  goto(url: string, options: { waitUntil: "domcontentloaded"; timeout: number }): Promise<{ status(): number; text(): Promise<string>; headers(): Record<string, string> } | null>;
  evaluate<R, A>(fn: (arg: A) => R | Promise<R>, arg: A): Promise<R>;
}

/** The slice of a Playwright browser `fetchJsonInBrowser` uses (a fake in tests). */
export interface JsonBrowser {
  newContext(options: { userAgent?: string; viewport: { width: number; height: number } }): Promise<{ newPage(): Promise<JsonPage> }>;
  close(): Promise<void>;
}

/** A refusal as one line for the archive: the status, who answered (the `server` header) and how the body starts. */
export function refusal(status: number, server: string | undefined, body: string, url: string): string {
  const start = body.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
  return `HTTP ${status} from ${url}${server ? ` (server ${server})` : ""}${start ? `: ${start}` : ""}`;
}

/**
 * Several public JSON documents in ONE Browserless connection (one context, one page, one after another): Browserless
 * bills by the 30 s of a connection, so ~20 short reads cost about one or two units where one connection each would
 * cost twenty. A document that fails is reported with its error and the others go on; reads stop at `budgetMs` (the
 * free plan's sessions are 2 minutes), the rest reported as not read.
 */
export async function fetchJsonsInBrowser(urls: readonly string[], opts: { connect?: () => Promise<JsonBrowser>; timeoutMs?: number; budgetMs?: number; userAgent?: string; now?: () => number } = {}): Promise<Array<{ url: string; json?: unknown; error?: string }>> {
  const now = opts.now ?? Date.now;
  const start = now();
  const browser = await (opts.connect ?? (connectBrowserless as unknown as () => Promise<JsonBrowser>))();
  const out: Array<{ url: string; json?: unknown; error?: string }> = [];
  try {
    const context = await browser.newContext({ userAgent: opts.userAgent, viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    const timeout = opts.timeoutMs ?? 15_000;
    for (const url of urls) {
      if (now() - start > (opts.budgetMs ?? 90_000)) {
        out.push({ url, error: "not read: the session's time budget ran out" });
        continue;
      }
      try {
        const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout });
        if (!res) throw new Error(`no response from ${url}`);
        if (res.status() >= 400) throw new Error(refusal(res.status(), res.headers().server, await res.text().catch(() => ""), url));
        out.push({ url, json: JSON.parse(await res.text()) });
      } catch (e) {
        out.push({ url, error: (e as Error).message });
      }
    }
  } finally {
    await browser.close().catch(() => undefined);
  }
  return out;
}

/**
 * A public JSON document read by a Browserless browser (a fresh context, no cookies): how a cloud job reads a
 * third-party API it may not call directly from Trigger.dev (ESPN's live injury list). One connection, closed after;
 * about one Browserless unit. `userAgent`: a real Chrome's (left out, headless Chrome names itself "HeadlessChrome",
 * which CDNs refuse). When the address itself is refused and `via` is given, the browser opens `via` (the site's own
 * page that shows the data) and fetches the document from there, with that page's origin and referer, as the site's
 * own front end does. A refusal's error names the server and how its page starts, so the archive says who refused.
 */
export async function fetchJsonInBrowser(url: string, opts: { connect?: () => Promise<JsonBrowser>; timeoutMs?: number; userAgent?: string; via?: string } = {}): Promise<unknown> {
  const browser = await (opts.connect ?? (connectBrowserless as unknown as () => Promise<JsonBrowser>))();
  try {
    const context = await browser.newContext({ userAgent: opts.userAgent, viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    const timeout = opts.timeoutMs ?? 15_000;
    const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout });
    if (!res) throw new Error(`no response from ${url}`);
    if (res.status() < 400) return JSON.parse(await res.text());
    const direct = refusal(res.status(), res.headers().server, await res.text().catch(() => ""), url);
    if (!opts.via) throw new Error(direct);
    try {
      const pageRes = await page.goto(opts.via, { waitUntil: "domcontentloaded", timeout });
      if (pageRes && pageRes.status() >= 400) throw new Error(refusal(pageRes.status(), pageRes.headers().server, await pageRes.text().catch(() => ""), opts.via));
      const r = await page.evaluate(
        async ([u, ms]: readonly [string, number]) => {
          // Runs inside ESPN's page: a request from its origin, as the page's own scripts send it.
          const x = await fetch(u, { credentials: "omit", signal: AbortSignal.timeout(ms) });
          return { status: x.status, server: x.headers.get("server") ?? undefined, body: await x.text() };
        },
        [url, timeout] as const,
      );
      if (r.status >= 400) throw new Error(refusal(r.status, r.server, r.body, url));
      return JSON.parse(r.body);
    } catch (e) {
      throw new Error(`${direct}; through ${opts.via}: ${(e as Error).message}`);
    }
  } finally {
    await browser.close().catch(() => undefined);
  }
}
