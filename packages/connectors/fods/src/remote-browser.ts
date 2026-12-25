/**
 * The cloud FODS browser: page loads inside a browser at Browserless holding Kyle's FODS session cookie, never a
 * request from Trigger.dev itself (CLAUDE.md hard rule 7, the same reason the Fantrax calls go through Browserless).
 * Reads only: the salary reads (My Team, Rosters, a team's cap table) are GETs, and `postJson` refuses, so the cloud
 * can never save anything on FODS, whatever the write gate allows on Kyle's own machine (Kyle, Oct 27 2026: salaries
 * from FODS, read in the cloud).
 *
 * Browserless's free plan closes a connection after 60 s and bills each started 30 s: the connection is reopened
 * before a load once it is `budgetMs` old, and the jobs close it as soon as their reads are done. A bot check stops the
 * read (`LoginRequiredError`) and nothing is ever typed into it. A sign-in page stops it too, unless Kyle's login is
 * given (Kyle, Nov 21 2026: "could i give you my log in details so you could just log in when needed", then "Store my
 * login"): then it is typed into FODS's own sign-in form, once per run and nowhere else, and a CAPTCHA, a 2-step code
 * or a refused login stops the read instead of trying again (CLAUDE.md hard rule 6; no lockout from retries). It is
 * typed only on FODS's sign-in path (`/login`), never into a password field on any other page (audit S-06). The
 * signed-in cookies carry over to the next connection. The browser is typed structurally (the few Playwright methods
 * used), so this package needs no browser dependency.
 */
import { type FetchedPage, FODS_ORIGIN, type FodsBrowser, type FodsWriteKind, LoginRequiredError, SIGN_IN_PATH, assertAllowedWrite, isSignInPage, writeFieldNames } from "./browser";

export const FODS_PROVIDER_CAP_MS = 60_000;
export const FODS_LOAD_TIMEOUT_MS = 15_000;
/** Reopen before a load once the connection is this old: a load started then ends inside the cap. */
export const FODS_CONNECTION_BUDGET_MS = 30_000;
/** A write sent from inside FODS's page is given up on after this long (audit R-18): the sender then re-reads, never re-posts. */
export const FODS_POST_TIMEOUT_MS = 15_000;
/** FODS's own sign-in page: the only place the stored login is typed (audit S-06). */
export const FODS_SIGN_IN_URL = `${FODS_ORIGIN}/login`;

/** The Playwright `Page` methods used. */
export interface FodsRemotePage {
  goto(url: string, options: { waitUntil: "domcontentloaded"; timeout: number }): Promise<{ status(): number } | null>;
  url(): string;
  content(): Promise<string>;
  /** The sign-in form only (with Kyle's stored login). */
  fill(selector: string, value: string, options: { timeout: number }): Promise<void>;
  click(selector: string, options: { timeout: number }): Promise<void>;
  press(selector: string, key: string, options: { timeout: number }): Promise<void>;
  check(selector: string, options: { timeout: number }): Promise<void>;
  waitForURL(url: (url: URL) => boolean, options: { timeout: number; waitUntil: "domcontentloaded" }): Promise<void>;
  /** Run a function in the page (the G-League writes only: FODS's own fetch, from FODS's own page). */
  evaluate?<R, A>(fn: (arg: A) => R | Promise<R>, arg: A): Promise<R>;
}
/** The Playwright `BrowserContext` methods used. */
export interface FodsRemoteContext {
  addCookies(cookies: Array<{ name: string; value: string; url: string }>): Promise<void>;
  /** The context's cookies for these urls (after a sign-in, to carry them to the next connection). */
  cookies(urls: string[]): Promise<Array<{ name: string; value: string }>>;
  newPage(): Promise<FodsRemotePage>;
}

/** Kyle's FODS login for the cloud browser (FODS_USERNAME / FODS_PASSWORD on Trigger.dev; never in the repo, the database or a log). */
export interface FodsLogin {
  username: string;
  password: string;
}

/** The stored login was typed and FODS did not take it (a changed password, a wrong username): never retried in the run. */
export class FodsSignInRefusedError extends LoginRequiredError {
  constructor(detail: string) {
    super(`${FODS_ORIGIN}/login`);
    this.message = `FODS did not accept the stored login (${detail}): check FODS_USERNAME / FODS_PASSWORD on Trigger.dev. It is tried once per run, so a wrong password never locks the account.`;
    this.name = "FodsSignInRefusedError";
  }
}

/** FODS's sign-in asked for something only Kyle can give (a CAPTCHA, a 2-step code) or had no form to fill: never answered. */
export class FodsSignInStoppedError extends LoginRequiredError {
  constructor(detail: string) {
    super(`${FODS_ORIGIN}/login`);
    this.message = `FODS's sign-in stopped the read: ${detail}. Nothing was answered; sign in to FODS yourself (and refresh FODS_COOKIE) until it clears.`;
    this.name = "FodsSignInStoppedError";
  }
}

/** What a value of the stored login becomes in a message (audit BUG-159). */
const LOGIN_CUT = "[FODS login]";

/**
 * `text` with the stored login's values cut out: each as typed, trimmed and JSON-escaped (audit BUG-159: Playwright's
 * call log repeats a typed value, `fill("…")`, in a failed action's message, which would reach a read request's note
 * and the run log). Longest first, so a value inside another is never left half cut.
 */
export function scrubLogin(text: string, login: FodsLogin | undefined): string {
  if (!login) return text;
  const values = new Set<string>();
  for (const v of [login.password, login.username, login.username.trim()]) {
    if (!v) continue;
    values.add(v);
    values.add(JSON.stringify(v).slice(1, -1));
  }
  let out = text;
  for (const v of [...values].sort((a, b) => b.length - a.length)) out = out.split(v).join(LOGIN_CUT);
  return out;
}

/** The error with the stored login cut out of its message and stack, keeping its class (`instanceof` still holds). */
export function scrubLoginError(e: unknown, login: FodsLogin | undefined): unknown {
  if (!login) return e;
  if (!(e instanceof Error)) return new Error(scrubLogin(String(e), login));
  try {
    e.message = scrubLogin(e.message, login);
    if (e.stack) e.stack = scrubLogin(e.stack, login);
    return e;
  } catch {
    return new Error(scrubLogin(e.message, login));
  }
}

/** The attributes of one HTML tag (`<input type="x" name='y' required>`), names lowercased. */
function attrsOf(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    const name = m[1]!.toLowerCase();
    if (name === "input") continue;
    out[name] = m[2] ?? m[3] ?? m[4] ?? "";
  }
  return out;
}

export interface SignInForm {
  /** CSS selectors on the sign-in page. */
  user?: string;
  password: string;
  remember?: string;
  submit?: string;
  /** A CAPTCHA on the form: never answered. */
  captcha: boolean;
}

/**
 * The sign-in form on a FODS page, read from its HTML: the password field, the username (or email) field beside it, a
 * "remember me" box when there is one, and the submit button. Undefined when the page has no password field.
 */
export function signInForm(html: string): SignInForm | undefined {
  const forms = [...html.matchAll(/<form\b[\s\S]*?<\/form>/gi)].map((m) => m[0]);
  const scope = forms.find((f) => /<input\b[^>]*\btype\s*=\s*["']?password/i.test(f)) ?? html;
  const inputs = [...scope.matchAll(/<input\b[^>]*>/gi)].map((m) => attrsOf(m[0]));
  const pass = inputs.find((a) => (a.type ?? "").toLowerCase() === "password");
  if (!pass) return undefined;
  const sel = (a: Record<string, string>, fallback: string) => (a.name ? `input[name="${a.name}"]` : a.id ? `input[id="${a.id}"]` : fallback);
  const fieldy = (a: Record<string, string>) => ["", "text", "email"].includes((a.type ?? "").toLowerCase());
  const named = (a: Record<string, string>, re: RegExp) => re.test(`${a.name ?? ""} ${a.id ?? ""} ${a.autocomplete ?? ""}`);
  const notUser = /csrf|token|next|search|otp|code/i;
  const candidates = inputs.filter((a) => fieldy(a) && !named(a, notUser));
  const user = candidates.find((a) => (a.type ?? "").toLowerCase() === "email" || named(a, /user|email|login|account/i)) ?? candidates[0];
  const remember = inputs.find((a) => (a.type ?? "").toLowerCase() === "checkbox" && named(a, /remember|keep|persist|stay/i));
  const hasSubmit = /<button\b(?![^>]*\btype\s*=\s*["']?(?:button|reset))[^>]*>|<input\b[^>]*\btype\s*=\s*["']?submit/i.test(scope);
  return {
    ...(user ? { user: sel(user, 'input[type="email"]') } : {}),
    password: sel(pass, 'input[type="password"]'),
    ...(remember ? { remember: sel(remember, 'input[type="checkbox"]') } : {}),
    ...(hasSubmit ? { submit: 'form:has(input[type="password"]) button:not([type="button"]):not([type="reset"]), form:has(input[type="password"]) input[type="submit"]' } : {}),
    captcha: /g-recaptcha|recaptcha\/api|h-captcha|hcaptcha|cf-turnstile|challenges\.cloudflare\.com\/turnstile/i.test(html),
  };
}

/** A page asking for a one-time code after the password (2-step sign-in): never answered. */
export function asksForCode(html: string): boolean {
  if (/autocomplete\s*=\s*["']?one-time-code|name\s*=\s*["']?(otp|totp|mfa_code|two_factor|2fa)\b/i.test(html)) return true;
  // The words alone are no question: a link in the header ("Enable two-factor authentication") on the page a good
  // sign-in lands on used to stop every read (audit, Dec 1 2026). They count beside a field made for a code.
  const codeField = /<input\b[^>]*(?:\b(?:name|id|placeholder|aria-label)\s*=\s*["'][^"']*(?:code|otp|token)[^"']*["']|inputmode\s*=\s*["']?numeric|maxlength\s*=\s*["']?[4-8]["'\s>])/i;
  return /two-factor|2-step|verification code|authenticator app/i.test(html) && codeField.test(html);
}
/** The Playwright `Browser` methods used (connectOverCDP's result). */
export interface FodsRemoteBrowser {
  newContext(options: { userAgent?: string; viewport: { width: number; height: number } }): Promise<FodsRemoteContext>;
  close(): Promise<void>;
  isConnected?(): boolean;
}

export class FodsBrowserUnavailableError extends Error {
  constructor(detail: string) {
    super(`could not open a Browserless browser for FODS (nothing was read): ${detail}`);
    this.name = "FodsBrowserUnavailableError";
  }
}

export class ReadOnlyFodsBrowserError extends Error {
  constructor(url: string) {
    super(`Refusing to POST to ${url}: the cloud FODS browser only reads.`);
    this.name = "ReadOnlyFodsBrowserError";
  }
}

/** A cookie header as Chrome's DevTools shows it (`name=value; name=value`, with or without `Cookie:`). */
export function cookiesFromHeader(header: string): Array<{ name: string; value: string }> {
  const out: Array<{ name: string; value: string }> = [];
  for (const part of header.trim().replace(/^cookie:\s*/i, "").split(";")) {
    const p = part.trim();
    const eq = p.indexOf("=");
    if (eq > 0) out.push({ name: p.slice(0, eq).trim(), value: p.slice(eq + 1).trim() });
  }
  return out;
}

/** A bot check instead of FODS (never answered): a refusal status, or a challenge page's title. */
export function botCheck(status: number, html: string): string | undefined {
  if (/<title>[^<]*(just a moment|attention required|captcha|verify you are human)/i.test(html)) return "a CAPTCHA or bot check instead of FODS";
  if (status === 403) return `a CAPTCHA or bot check instead of FODS (HTTP ${status})`;
  return undefined;
}

/**
 * A bare rate limit or server error (429, 5xx with no challenge page) is FODS being busy or down, not a sign-in stop:
 * reported as the browser being unavailable, so a transient answer never raises "sign in again" (the same rule as the
 * Fantrax transport, audit BUG-017).
 */
export function busyAnswer(status: number): string | undefined {
  return status === 429 || (status >= 500 && status < 600) ? `FODS answered HTTP ${status}` : undefined;
}

export class BrowserFodsBrowser implements FodsBrowser {
  private browser?: FodsRemoteBrowser;
  private context?: FodsRemoteContext;
  private page?: FodsRemotePage;
  private openedAt = 0;
  private cookies: Array<{ name: string; value: string }>;
  /** Whether the stored login was typed in this run (once at most). */
  private signInTried = false;
  /** Connections opened so far (Browserless bills each started 30 s of one). */
  connections = 0;
  /** Sign-ins made with the stored login in this run. */
  signIns = 0;
  /** FODS showed its sign-in page in this run (whatever came of it): the cookies this browser started with are stale. */
  signInSeen = false;

  constructor(
    private readonly opts: {
      connect: () => Promise<FodsRemoteBrowser>;
      cookie?: string;
      /** A cookie jar kept from an earlier run's sign-in (sealed at rest by the caller): used in place of `cookie`. */
      cookies?: ReadonlyArray<{ name: string; value: string }>;
      login?: FodsLogin;
      userAgent?: string;
      budgetMs?: number;
      timeoutMs?: number;
      clock?: () => number;
      /** Unused since the login is typed only on FODS's sign-in page (kept so callers need no change). */
      pollMs?: number;
      /** The time limit of a write sent from inside FODS's page (default `FODS_POST_TIMEOUT_MS`). */
      postTimeoutMs?: number;
      /**
       * The writes this browser may send (Kyle, Dec 6 2026: G-League bids and two-way switches, each behind his
       * Approve). Without it, or empty, it only reads, as before: every POST is refused.
       */
      writes?: readonly Exclude<FodsWriteKind, "lineup">[];
    },
  ) {
    this.cookies = opts.cookies?.length ? opts.cookies.map((c) => ({ name: c.name, value: c.value })) : opts.cookie ? cookiesFromHeader(opts.cookie) : [];
    const login = opts.login && opts.login.username.trim() && opts.login.password ? opts.login : undefined;
    if (!this.cookies.length && !login) throw new Error("FODS cookie is empty (expected name=value; name=value) and no FODS login is given");
  }

  private get login(): FodsLogin | undefined {
    const l = this.opts.login;
    return l && l.username.trim() && l.password ? l : undefined;
  }

  private now(): number {
    return (this.opts.clock ?? Date.now)();
  }

  /** The cookies of a sign-in made in this run, for the caller to keep (sealed) for the next run; undefined without one. */
  sessionCookies(): Array<{ name: string; value: string }> | undefined {
    return this.signIns > 0 && this.cookies.length ? this.cookies.map((c) => ({ ...c })) : undefined;
  }

  async get(url: string): Promise<FetchedPage> {
    const abs = new URL(url, FODS_ORIGIN);
    if (abs.origin !== FODS_ORIGIN) throw new Error(`refusing a non-FODS url: ${url}`);
    if (!this.page || this.now() - this.openedAt > (this.opts.budgetMs ?? FODS_CONNECTION_BUDGET_MS) || this.browser?.isConnected?.() === false) await this.reopen();
    const res = await this.page!.goto(abs.toString(), { waitUntil: "domcontentloaded", timeout: this.opts.timeoutMs ?? FODS_LOAD_TIMEOUT_MS });
    const status = res?.status() ?? 0;
    const html = await this.page!.content();
    const page: FetchedPage = { html, finalUrl: this.page!.url(), status, fetchedAt: new Date(this.now()) };
    const blocked = botCheck(status, html);
    const busy = blocked ? undefined : busyAnswer(status);
    if (busy) {
      await this.close();
      throw new FodsBrowserUnavailableError(`${abs.toString()} (${busy})`);
    }
    if (!blocked && isSignInPage(page)) this.signInSeen = true;
    if (!blocked && isSignInPage(page) && this.login) {
      if (this.signInTried) {
        await this.close();
        throw new FodsSignInRefusedError("FODS asked for a sign-in again right after it");
      }
      await this.signIn(page.finalUrl);
      return this.get(url);
    }
    if (blocked || isSignInPage(page)) {
      await this.close();
      throw new LoginRequiredError(blocked ? `${abs.toString()} (${blocked})` : page.finalUrl);
    }
    return page;
  }

  /**
   * Sign in with the stored login on a fresh connection (the sign-in and the page after it fit the 60 s cap), without the
   * cookies FODS just turned away, on FODS's own sign-in page only; keep the signed-in cookies for the next connections. Once per run: a second sign-in page, a
   * refused login, a CAPTCHA or a code request stops the read. Whatever stops it closes the connection, and nothing
   * that leaves here carries the login (audit BUG-159).
   */
  private async signIn(signInUrl: string): Promise<void> {
    this.signInTried = true;
    const login = this.login!;
    try {
      await this.typeLogin(signInUrl, login);
    } catch (e) {
      await this.close();
      throw scrubLoginError(e, login);
    }
  }

  private async typeLogin(signInUrl: string, login: FodsLogin): Promise<void> {
    const timeout = this.opts.timeoutMs ?? FODS_LOAD_TIMEOUT_MS;
    const asked = new URL(signInUrl, FODS_ORIGIN);
    if (asked.origin !== FODS_ORIGIN) {
      await this.close();
      throw new LoginRequiredError(`${asked.origin}${asked.pathname} (a sign-in off FODS: the login is never typed there)`);
    }
    // A form FODS shows in place on another page is not typed into: the login goes to FODS's sign-in page only
    // (audit S-06: any page with a password field used to get it).
    const at = SIGN_IN_PATH.test(asked.pathname) ? asked : new URL(FODS_SIGN_IN_URL);
    // From a clean browser: FODS just turned these cookies away, and with a run-out session still in the browser it
    // answered the right login with its sign-in page again (Dec 22 and Dec 24, 2026: both sign-ins ever made over a kept
    // session; a month of nightly ones from an empty browser never failed).
    this.cookies = [];
    await this.reopen();
    const res = await this.page!.goto(at.toString(), { waitUntil: "domcontentloaded", timeout });
    const here = new URL(this.page!.url(), FODS_ORIGIN);
    const html = await this.page!.content();
    const stop = async (e: Error) => {
      await this.close();
      return e;
    };
    // The login goes into FODS's own page and nowhere else.
    if (here.origin !== FODS_ORIGIN) throw await stop(new LoginRequiredError(`${here.origin}${here.pathname} (a sign-in off FODS: the login is never typed there)`));
    const blocked = botCheck(res?.status() ?? 0, html);
    if (blocked) throw await stop(new FodsSignInStoppedError(blocked));
    // A busy answer on the sign-in page is a passing outage, as on any other page: not "no sign-in form", which told
    // Kyle to sign in himself (audit, Dec 1 2026). Nothing was typed.
    const busy = busyAnswer(res?.status() ?? 0);
    if (busy) throw await stop(new FodsBrowserUnavailableError(`${here.pathname} (${busy})`));
    if (!SIGN_IN_PATH.test(here.pathname)) throw await stop(new FodsSignInStoppedError(`FODS's sign-in page did not open (${here.pathname} came instead); the login is typed nowhere else`));
    const form = signInForm(html);
    if (!form) throw await stop(new FodsSignInStoppedError(`no sign-in form on ${here.pathname}`));
    if (form.captcha) throw await stop(new FodsSignInStoppedError("a CAPTCHA on FODS's sign-in page"));
    if (!form.user) throw await stop(new FodsSignInStoppedError(`no username field beside the password on ${here.pathname}`));
    const p = this.page!;
    let moved: boolean;
    let after: string;
    try {
      await p.fill(form.user, login.username, { timeout });
      await p.fill(form.password, login.password, { timeout });
      if (form.remember) await p.check(form.remember, { timeout }).catch(() => undefined);
      const left = p.waitForURL((u) => !SIGN_IN_PATH.test(u.pathname), { timeout, waitUntil: "domcontentloaded" }).then(
        () => true,
        () => false,
      );
      if (form.submit) await p.click(form.submit, { timeout });
      else await p.press(form.password, "Enter", { timeout });
      moved = await left;
      after = await p.content();
    } catch {
      // Playwright's call log repeats what was typed (`fill("…")`) in a failed action's message (audit BUG-159): that
      // error is never passed on, only this fixed line.
      throw await stop(new FodsSignInStoppedError("the sign-in form could not be filled or sent"));
    }
    if (asksForCode(after)) throw await stop(new FodsSignInStoppedError("FODS asked for a code after the password (a 2-step sign-in)"));
    const check = botCheck(200, after);
    if (check) throw await stop(new FodsSignInStoppedError(check));
    if (!moved || isSignInPage({ html: after, finalUrl: p.url(), status: 200, fetchedAt: new Date(this.now()) })) throw await stop(new FodsSignInRefusedError("FODS showed its sign-in page again"));
    this.signIns++;
    const jar = await this.context!.cookies([`${FODS_ORIGIN}/`]);
    if (jar.length) this.cookies = jar.map((c) => ({ name: c.name, value: c.value }));
  }

  /**
   * A JSON write, the way FODS's own page sends it (the baseball roster page's `sendRequest`: an option, a call-up, the
   * injured list), only for a write this browser was opened for, through the write gate, from inside FODS's page (the
   * same path as `postForm`). Without named writes it refuses, as before: the NBA lineup kind can never be named here.
   */
  async postJson(url: string, body?: unknown): Promise<FetchedPage> {
    const kinds = this.opts.writes ?? [];
    if (!kinds.length) throw new ReadOnlyFodsBrowserError(url);
    assertAllowedWrite(url, kinds, writeFieldNames(body) ?? null);
    if (!this.page?.evaluate) throw new ReadOnlyFodsBrowserError(url);
    const at = new URL(this.page.url(), FODS_ORIGIN);
    if (at.origin !== FODS_ORIGIN || SIGN_IN_PATH.test(at.pathname)) throw new ReadOnlyFodsBrowserError(`${url} (no signed-in FODS page open: read the page first)`);
    if (this.now() - this.openedAt > (this.opts.budgetMs ?? FODS_CONNECTION_BUDGET_MS) || this.browser?.isConnected?.() === false) await this.get(at.toString());
    const target = new URL(url, FODS_ORIGIN).toString();
    const r = await this.page!.evaluate!(
      async (a: { url: string; body: string; timeoutMs: number }) => {
        // A FODS that never answers is given up on (audit R-18); the sender re-reads before anything else.
        const res = await fetch(a.url, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: a.body, redirect: "manual", signal: AbortSignal.timeout(a.timeoutMs) });
        // A redirect answering a JSON write is FODS's sign-in bounce (the page's own script says so): nothing was saved.
        if (res.type === "opaqueredirect" || res.status === 0) return { status: 401, url: a.url, text: '{"error":"FODS asked for a sign-in (redirect)"}' };
        return { status: res.status, url: res.url, text: await res.text() };
      },
      { url: target, body: JSON.stringify(body ?? {}), timeoutMs: this.opts.postTimeoutMs ?? FODS_POST_TIMEOUT_MS },
    );
    return { html: r.text, finalUrl: r.url || target, status: r.status, fetchedAt: new Date(this.now()) };
  }

  /**
   * A G-League write, sent from inside FODS's own page with the page's own fetch (the request FODS's Bid button or
   * two-way switch makes, the session's cookies with it), only for a write this browser was opened for, through the
   * write gate. The caller reads the page first (`get`): the post goes out from that page, never from Trigger.dev
   * (CLAUDE.md hard rule 7). A page older than the connection budget is read again first (a read only), so the post
   * never lands on a closed connection.
   */
  async postForm(url: string, fields: Record<string, string>, encoding: "multipart" | "urlencoded"): Promise<FetchedPage> {
    const kinds = this.opts.writes ?? [];
    if (!kinds.length) throw new ReadOnlyFodsBrowserError(url);
    assertAllowedWrite(url, kinds, writeFieldNames(fields) ?? null);
    if (!this.page?.evaluate) throw new ReadOnlyFodsBrowserError(url);
    const at = new URL(this.page.url(), FODS_ORIGIN);
    if (at.origin !== FODS_ORIGIN || SIGN_IN_PATH.test(at.pathname)) throw new ReadOnlyFodsBrowserError(`${url} (no signed-in FODS page open: read the page first)`);
    if (this.now() - this.openedAt > (this.opts.budgetMs ?? FODS_CONNECTION_BUDGET_MS) || this.browser?.isConnected?.() === false) await this.get(at.toString());
    const target = new URL(url, FODS_ORIGIN).toString();
    const r = await this.page!.evaluate!(
      async (a: { url: string; fields: Record<string, string>; encoding: "multipart" | "urlencoded"; timeoutMs: number }) => {
        let body: FormData | URLSearchParams;
        if (a.encoding === "multipart") {
          const fd = new FormData();
          for (const [k, v] of Object.entries(a.fields)) fd.append(k, v);
          body = fd;
        } else body = new URLSearchParams(a.fields);
        // Never followed (audit R-18): a 307/308 would send the same fields again to wherever FODS points, past the
        // write gate. FODS's plain forms answer a save with a 302 back to the page: reported as that, with no body, and
        // the sender's re-read (which also shows FODS's flash message) is the word on it. Given up on after a time limit.
        const res = await fetch(a.url, { method: "POST", body, credentials: "same-origin", redirect: "manual", signal: AbortSignal.timeout(a.timeoutMs) });
        if (res.type === "opaqueredirect" || res.status === 0) return { status: 302, url: a.url, text: "" };
        return { status: res.status, url: res.url, text: await res.text() };
      },
      { url: target, fields, encoding, timeoutMs: this.opts.postTimeoutMs ?? FODS_POST_TIMEOUT_MS },
    );
    return { html: r.text, finalUrl: r.url || target, status: r.status, fetchedAt: new Date(this.now()) };
  }

  private async reopen(): Promise<void> {
    await this.close();
    this.openedAt = this.now();
    try {
      this.browser = await this.opts.connect();
      this.connections++;
      const context = await this.browser.newContext({ userAgent: this.opts.userAgent, viewport: { width: 1280, height: 900 } });
      if (this.cookies.length) await context.addCookies(this.cookies.map((c) => ({ ...c, url: `${FODS_ORIGIN}/` })));
      this.context = context;
      this.page = await context.newPage();
    } catch (e) {
      await this.close();
      throw new FodsBrowserUnavailableError((e as Error).message);
    }
  }

  /** Close the connection (a later load reopens one). */
  async close(): Promise<void> {
    const b = this.browser;
    this.browser = undefined;
    this.context = undefined;
    this.page = undefined;
    await b?.close().catch(() => undefined);
  }
}
