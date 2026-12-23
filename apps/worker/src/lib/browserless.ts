/**
 * The one way a cloud job reaches a third-party site: a browser at Browserless, driven over CDP. Trigger.dev's docs
 * prohibit direct scraping of third-party sites from Trigger.dev Cloud (account suspension) and require a proxy for any
 * tool, so the Yahoo cloud browser and the Hawks' Fantrax calls both go through here (CLAUDE.md, SETUP §8 and §9).
 * playwright-core is imported on the first connect only, so a job that never connects (the 4 AM planner) never loads it.
 */
import { type BrowserlessUse, openPostgres, recordBrowserlessUse } from "@fa/db";
import type { Browser } from "playwright-core";
import { browserlessEndpoint, scrubBrowserlessError } from "./cloud-browser";
import { env } from "./env";

/** What the meter needs from a connected browser (Playwright's `Browser`; a test's fake may have neither). */
interface Metered {
  close(...args: never[]): Promise<void>;
  on?(event: "disconnected", listener: () => void): unknown;
}

/**
 * Count a connection for the month's meter (audit R-05; `@fa/db` `recordBrowserlessUse`): recorded once, when the
 * browser is closed or the far end drops it, with the seconds since before the connect. `close()` waits for the record
 * (a job ends right after it). A record that fails is a warning, never the job's failure.
 */
export function meterConnection<B extends Metered>(browser: B, opts: { label: string; startedAt: Date; record: (use: BrowserlessUse) => Promise<void>; now?: () => number }): B {
  const now = opts.now ?? Date.now;
  let recorded: Promise<void> | undefined;
  const record = () => (recorded ??= opts.record({ label: opts.label, startedAt: opts.startedAt, seconds: (now() - opts.startedAt.getTime()) / 1000 }).catch((e: unknown) => console.warn(`browserless meter: not recorded: ${(e as Error).message}`)));
  browser.on?.("disconnected", () => void record());
  const close = browser.close.bind(browser);
  browser.close = (async (...args: never[]) => {
    try {
      return await close(...args);
    } finally {
      await record();
    }
  }) as B["close"];
  return browser;
}

/** The meter's own short database connection, like a heartbeat's. */
async function recordUse(use: BrowserlessUse): Promise<void> {
  const { db, close } = openPostgres(env.databaseUrl());
  try {
    await recordBrowserlessUse(db, use);
  } finally {
    await close();
  }
}

/**
 * Every job's connection. A failure is rethrown with the token cut from its text (audit S-05): this is the one place
 * the endpoint with the token is used, so no caller's stored or logged error can carry it. Each real connection is
 * metered (`label`: the site it is for); a test's injected `connect` is not, unless it passes `record`.
 */
export async function connectBrowserless(deps: { connect?: (endpoint: string) => Promise<Browser>; url?: string; token?: string; label?: string; record?: (use: BrowserlessUse) => Promise<void> } = {}): Promise<Browser> {
  const token = deps.token ?? env.browserlessToken();
  const startedAt = new Date();
  try {
    const connect = deps.connect ?? (async (endpoint: string) => (await import("playwright-core")).chromium.connectOverCDP(endpoint));
    const browser = await connect(browserlessEndpoint(deps.url ?? env.browserlessUrl(), token));
    const record = deps.record ?? (deps.connect ? undefined : recordUse);
    return record ? meterConnection(browser as Browser & Metered, { label: deps.label ?? "other", startedAt, record }) : browser;
  } catch (e) {
    throw scrubBrowserlessError(e, token);
  }
}

/** The slice of a Playwright page `readJsonInBrowser` uses (a fake in tests). */
export interface JsonPage {
  goto(url: string, options: { waitUntil: "domcontentloaded"; timeout: number }): Promise<{ status(): number; text(): Promise<string>; headers(): Record<string, string> } | null>;
  /** A function with its argument, or a script as a string (an expression; no bundler can rewrite it). */
  evaluate<R, A>(fn: string | ((arg: A) => R | Promise<R>), arg?: A): Promise<R>;
  /** Playwright's: resolves once the page's `load` event has fired (left out in some fakes). */
  waitForLoadState?(state: "load", options: { timeout: number }): Promise<void>;
}

/** The slice of a Playwright browser `readJsonInBrowser` uses (a fake in tests). */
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
export async function fetchJsonsInBrowser(urls: readonly string[], opts: { connect?: () => Promise<JsonBrowser>; timeoutMs?: number; budgetMs?: number; userAgent?: string; now?: () => number; label?: string } = {}): Promise<Array<{ url: string; json?: unknown; error?: string }>> {
  const now = opts.now ?? Date.now;
  const start = now();
  const browser = await (opts.connect ?? ((() => connectBrowserless({ label: opts.label ?? "mlb" })) as unknown as () => Promise<JsonBrowser>))();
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

/** What `readJsonInBrowser` read, by which route, and what was refused before it. */
export interface BrowserRead {
  json: unknown;
  /** `address`: an address opened on its own; `page-fetch`: fetched from inside the site's page; `page`: the page itself. */
  how: "address" | "page-fetch" | "page";
  /** The address that answered (for `page`, the page's). */
  route: string;
  /** Each earlier route's failure, in order (empty when the first address answered). */
  refused: string[];
}

/** Playwright's error when the page navigated while a script ran in it (ESPN's page reloads itself once it loaded). */
const navigated = (e: unknown) => /Execution context was destroyed|navigat/i.test((e as Error)?.message ?? "");

/**
 * A public JSON document read by a Browserless browser (a fresh context, no cookies): how a cloud job reads a
 * third-party API it may not call directly from Trigger.dev (ESPN's live injury list). One connection, closed after;
 * about one Browserless unit. `userAgent`: a real Chrome's (left out, headless Chrome names itself "HeadlessChrome",
 * which CDNs refuse). The routes, in order, until one answers:
 *   1. each of `urls` opened on its own (the API's own address, then its mirrors);
 *   2. with `via` (the site's own page that shows the data): the page opened and left to settle (its `load` event; ESPN's
 *      page reloads itself once after it loaded, Dec 2 2026), then each address fetched from inside it, with the page's
 *      origin and referer, as the site's own front end does; a fetch the page's navigation cut off is tried once more;
 *   3. with `scrape` too: the data read off the page itself (`scrape` runs in Node and reads the page through
 *      `page.evaluate`), when no address answered.
 * Throws with every route's failure when none answered: a refusal names its server and how its page starts, so the
 * archive says who refused. Routes stop at `budgetMs` (the free plan closes a connection at 60 s), the rest reported
 * as not tried.
 */
export async function readJsonInBrowser(
  urls: readonly string[],
  opts: { connect?: () => Promise<JsonBrowser>; timeoutMs?: number; budgetMs?: number; now?: () => number; userAgent?: string; via?: string; scrape?: (page: JsonPage) => Promise<unknown>; label?: string } = {},
): Promise<BrowserRead> {
  const now = opts.now ?? Date.now;
  const start = now();
  const budget = opts.budgetMs ?? 40_000;
  const refused: string[] = [];
  const late = (what: string) => {
    if (now() - start <= budget) return false;
    refused.push(`${what}: not tried, the session's time budget ran out`);
    return true;
  };
  const browser = await (opts.connect ?? ((() => connectBrowserless({ label: opts.label ?? "espn" })) as unknown as () => Promise<JsonBrowser>))();
  try {
    const context = await browser.newContext({ userAgent: opts.userAgent, viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    const timeout = opts.timeoutMs ?? 15_000;
    for (const url of urls) {
      if (late(url)) continue;
      try {
        const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout });
        if (!res) throw new Error(`no response from ${url}`);
        const body = await res.text().catch(() => "");
        if (res.status() >= 400) throw new Error(refusal(res.status(), res.headers().server, body, url));
        return { json: parseJson(body, url), how: "address", route: url, refused };
      } catch (e) {
        refused.push((e as Error).message);
      }
    }
    if (!opts.via || late(opts.via)) throw new Error(refused.join("; "));
    const via = opts.via;
    const settle = () => page.waitForLoadState?.("load", { timeout }).catch(() => undefined) ?? Promise.resolve();
    // Twice at most: a script the page's own navigation cut off runs once more on the page it landed on.
    const inPage = async <R>(run: () => Promise<R>): Promise<R> => {
      try {
        return await run();
      } catch (e) {
        if (!navigated(e)) throw e;
        await settle();
        return run();
      }
    };
    try {
      const pageRes = await page.goto(via, { waitUntil: "domcontentloaded", timeout });
      if (pageRes && pageRes.status() >= 400) throw new Error(refusal(pageRes.status(), pageRes.headers().server, await pageRes.text().catch(() => ""), via));
    } catch (e) {
      refused.push(`${via}: ${(e as Error).message}`);
      throw new Error(refused.join("; "));
    }
    await settle();
    for (const url of urls) {
      if (late(`${url} from ${via}`)) continue;
      try {
        const r = await inPage(() =>
          page.evaluate(
            async ([u, ms]: readonly [string, number]) => {
              // Runs inside the site's page: a request from its origin, as the page's own scripts send it.
              const x = await fetch(u, { credentials: "omit", signal: AbortSignal.timeout(ms) });
              return { status: x.status, server: x.headers.get("server") ?? undefined, body: await x.text() };
            },
            [url, timeout] as const,
          ),
        );
        if (r.status >= 400) throw new Error(refusal(r.status, r.server, r.body, url));
        return { json: parseJson(r.body, url), how: "page-fetch", route: url, refused };
      } catch (e) {
        refused.push(`${url} from ${via}: ${(e as Error).message}`);
      }
    }
    if (opts.scrape && !late(`reading ${via}`)) {
      try {
        const json = await inPage(() => opts.scrape!(page));
        if (json !== undefined) return { json, how: "page", route: via, refused };
        refused.push(`reading ${via}: nothing on the page`);
      } catch (e) {
        refused.push(`reading ${via}: ${(e as Error).message}`);
      }
    }
    throw new Error(refused.join("; "));
  } finally {
    await browser.close().catch(() => undefined);
  }
}

/** JSON, or an error that says the address answered something else (an HTML page served with 200). */
function parseJson(body: string, url: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    throw new Error(`not JSON from ${url}: ${body.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 120)}`);
  }
}
