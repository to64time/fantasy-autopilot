import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BrowserFodsBrowser, FODS_SIGN_IN_URL, type FodsBrowser, ForbiddenWriteError, assertAllowedWrite, capTableUrl, isSignInPage, FodsBrowserUnavailableError, FodsMyTeamIncompleteError, type FodsRemoteBrowser, type FodsRemotePage, FodsSignInRefusedError, FodsSignInStoppedError, LoginRequiredError, MY_TEAM_URL, ROSTERS_URL, ReadOnlyFodsBrowserError, RecordedBrowser, asksForCode, cookiesFromHeader, readLeagueCap, scrubLogin, signInForm } from "../src/index";

const root = join(import.meta.dirname, "../../../..");
const myTeam = readFileSync(join(root, "fixtures/hawks/fods/my-team-2026-10-20.html"), "utf8");
/** The real page cut off after the active unit's first player row, as Chromium hands it back (closed): the Nov 22 2026 read. */
const cutShort = readFileSync(join(root, "fixtures/hawks/fods/my-team-2026-10-20-cut-short.html"), "utf8");
const southeast = readFileSync(join(root, "fixtures/hawks/fods/rosters-2026-10-30-southeast.html"), "utf8");
const hawksCapTable = readFileSync(join(root, "fixtures/hawks/fods/cap-table-hawks-2026-11-21.html"), "utf8");
/** The Atlanta Hawks on the recorded Rosters page (its cap table link). */
const HAWKS_TABLE = capTableUrl("11111111-1111-1111-1111-aaaaaaaa0011");

const noForm: Pick<FodsRemotePage, "fill" | "click" | "press" | "check" | "waitForURL"> = {
  fill: async () => {
    throw new Error("typed into a page without a stored login");
  },
  click: async () => {
    throw new Error("clicked without a stored login");
  },
  press: async () => {
    throw new Error("pressed a key without a stored login");
  },
  check: async () => {
    throw new Error("ticked a box without a stored login");
  },
  waitForURL: async () => undefined,
};

function fakeRemote(pages: Record<string, { status: number; html: string; finalUrl?: string }>) {
  const log = { connects: 0, closes: 0, cookies: [] as Array<{ name: string; value: string; url: string }>, gotos: [] as string[], userAgent: undefined as string | undefined };
  const connect = async (): Promise<FodsRemoteBrowser> => {
    log.connects++;
    let current = "";
    return {
      newContext: async (o) => {
        log.userAgent = o.userAgent;
        return {
          addCookies: async (c) => void log.cookies.push(...c),
          cookies: async () => [],
          newPage: async () => ({
            ...noForm,
            goto: async (url) => {
              log.gotos.push(url);
              current = url;
              const p = pages[url];
              return p ? { status: () => p.status } : { status: () => 404 };
            },
            url: () => pages[current]?.finalUrl ?? current,
            content: async () => pages[current]?.html ?? "",
          }),
        };
      },
      close: async () => void log.closes++,
    };
  };
  return { connect, log };
}

describe("BrowserFodsBrowser", () => {
  it("loads pages in a Browserless context holding the cookie, one connection for several loads", async () => {
    const { connect, log } = fakeRemote({ [MY_TEAM_URL]: { status: 200, html: myTeam }, [ROSTERS_URL]: { status: 200, html: "<html><body><h2>Boston Celtics</h2></body></html>" } });
    const b = new BrowserFodsBrowser({ connect, cookie: "Cookie: session=abc=1; csrftoken=x", userAgent: "Chrome/141" });
    const read = await readLeagueCap(b);
    await b.close();
    expect(read.myTeam.payroll).toBe(199_446_757);
    expect(read.rostersError).toContain("no franchise blocks");
    expect(read.rostersHtml).toContain("Boston Celtics");
    expect(log.connects).toBe(1);
    expect(log.closes).toBe(1);
    expect(log.userAgent).toBe("Chrome/141");
    expect(log.cookies).toEqual([
      { name: "session", value: "abc=1", url: "https://frontofficedynastysports.com/" },
      { name: "csrftoken", value: "x", url: "https://frontofficedynastysports.com/" },
    ]);
  });

  it("stops at a sign-in page or a bot check, closing the connection", async () => {
    const login = fakeRemote({ [MY_TEAM_URL]: { status: 200, html: '<form><input type="password"></form>', finalUrl: "https://frontofficedynastysports.com/login" } });
    await expect(readLeagueCap(new BrowserFodsBrowser({ connect: login.connect, cookie: "s=1" }))).rejects.toBeInstanceOf(LoginRequiredError);
    expect(login.log.closes).toBe(1);
    const bot = fakeRemote({ [MY_TEAM_URL]: { status: 403, html: "<title>Just a moment...</title>" } });
    await expect(new BrowserFodsBrowser({ connect: bot.connect, cookie: "s=1" }).get(MY_TEAM_URL)).rejects.toThrow(/bot check/);
  });
  it("a bare 429 or 5xx is FODS busy or down, not a sign-in stop", async () => {
    for (const status of [429, 502, 503]) {
      const busy = fakeRemote({ [MY_TEAM_URL]: { status, html: "<html><body>Too busy</body></html>" } });
      const err = await new BrowserFodsBrowser({ connect: busy.connect, cookie: "s=1" }).get(MY_TEAM_URL).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(FodsBrowserUnavailableError);
      expect(err).not.toBeInstanceOf(LoginRequiredError);
      expect(busy.log.closes).toBe(1);
    }
  });

  it("reopens the connection once it is past its budget", async () => {
    let t = 0;
    const { connect, log } = fakeRemote({ [MY_TEAM_URL]: { status: 200, html: myTeam } });
    const b = new BrowserFodsBrowser({ connect, cookie: "s=1", clock: () => t });
    await b.get(MY_TEAM_URL);
    t += 10_000;
    await b.get(MY_TEAM_URL);
    t += 31_000;
    await b.get(MY_TEAM_URL);
    expect(log.connects).toBe(2);
  });

  it("only reads: a POST is refused, a non-FODS address too", async () => {
    const { connect } = fakeRemote({});
    const b = new BrowserFodsBrowser({ connect, cookie: "s=1" });
    await expect(b.postJson("https://frontofficedynastysports.com/nba/lineup/submit")).rejects.toBeInstanceOf(ReadOnlyFodsBrowserError);
    await expect(b.get("https://example.com/")).rejects.toThrow(/non-FODS/);
  });

  it("says when Browserless cannot open a browser, before anything is read", async () => {
    const b = new BrowserFodsBrowser({ connect: async () => { throw new Error("429 too many sessions"); }, cookie: "s=1" });
    await expect(b.get(MY_TEAM_URL)).rejects.toBeInstanceOf(FodsBrowserUnavailableError);
  });

  it("refuses an empty cookie", () => {
    expect(() => new BrowserFodsBrowser({ connect: fakeRemote({}).connect, cookie: "  " })).toThrow(/empty/);
    expect(() => new BrowserFodsBrowser({ connect: fakeRemote({}).connect, login: { username: " ", password: "" } })).toThrow(/no FODS login/);
    expect(cookiesFromHeader("a=1; b=2=3")).toEqual([{ name: "a", value: "1" }, { name: "b", value: "2=3" }]);
  });
});

describe("readLeagueCap on recorded pages", () => {
  it("keeps a failed Rosters page as an error and still returns My Team", async () => {
    const read = await readLeagueCap(new RecordedBrowser({ [MY_TEAM_URL]: myTeam }));
    expect(read.myTeam.team).toBe("Atlanta Hawks");
    expect(read.rostersError).toMatch(/404/);
  });

  /** A browser serving My Team's loads in turn (the last one again after that), the Rosters page never. */
  function myTeamLoads(...pages: string[]): FodsBrowser & { loads: number } {
    const b = {
      loads: 0,
      get: async (url: string) => {
        if (url !== MY_TEAM_URL) return { html: "", finalUrl: url, status: 404, fetchedAt: new Date(0) };
        const html = pages[Math.min(b.loads++, pages.length - 1)]!;
        return { html, finalUrl: url, status: 200, fetchedAt: new Date(b.loads * 1000) };
      },
      postJson: async () => {
        throw new Error("no POST");
      },
    };
    return b;
  }

  it("loads My Team again once when it comes back short, and takes the whole page", async () => {
    const b = myTeamLoads(cutShort, myTeam);
    const read = await readLeagueCap(b);
    expect(b.loads).toBe(2);
    expect(read.myTeam.units.flatMap((u) => u.contracts)).toHaveLength(17);
    expect(read.myTeamAt).toEqual(new Date(2000));
  });

  it("refuses My Team when it comes back short twice, keeping the page served (and never loads it a third time)", async () => {
    const b = myTeamLoads(cutShort);
    const err = await readLeagueCap(b).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FodsMyTeamIncompleteError);
    expect((err as Error).message).toMatch(/15-MAN ROSTER: 1 player rows read, the meter says 13.*two loads in a row/);
    expect((err as FodsMyTeamIncompleteError).html).toBe(cutShort);
    expect(b.loads).toBe(2);
  });

  it("takes the contracts from the team's cap table when My Team comes back short twice (FODS, Nov 22-23 2026)", async () => {
    const read = await readLeagueCap(new RecordedBrowser({ [MY_TEAM_URL]: cutShort, [ROSTERS_URL]: southeast, [HAWKS_TABLE]: hawksCapTable }));
    expect(read.myTeamFrom).toBe("cap-table");
    expect(read.myTeamProblem).toMatch(/15-MAN ROSTER: 1 player rows read, the meter says 13/);
    const units = read.myTeam.units.map((u) => [u.unit, u.contracts.length]);
    expect(units).toEqual([["active", 13], ["g-league", 4]]);
    // My Team's own summary stands: exact payroll and Total row, the meters, the exceptions.
    expect(read.myTeam.payroll).toBe(199_446_757);
    expect(read.myTeam.units[0]!.totals?.[0]).toBe(199_446_757);
    expect(read.myTeam.capacity["15-MAN ROSTER"]).toEqual({ used: 13, max: 15 });
    expect(read.myTeam.mle?.used).toBe(15_044_000);
    expect(read.myTeam.check?.ok).toBe(true);
    const topic = read.myTeam.units.flatMap((u) => u.contracts).find((c) => c.name === "Nikola Topic")!;
    expect(topic.years.slice(0, 3).map((y) => [y.salary, y.kind])).toEqual([[5_100_000, undefined], [7_300_000, "team-option"], [10_900_000, "qualifying-offer"]]);
    expect(read.rosters?.teams).toHaveLength(5);
  });

  it("refuses My Team when the cap table cannot stand in, saying why", async () => {
    const noLink = await readLeagueCap(new RecordedBrowser({ [MY_TEAM_URL]: cutShort, [ROSTERS_URL]: southeast })).catch((e: unknown) => e);
    expect((noLink as Error).message).toMatch(/two loads in a row, and FODS answered 404 for the Atlanta Hawks cap table; nothing was saved/);
    const notATable = await readLeagueCap(new RecordedBrowser({ [MY_TEAM_URL]: cutShort, [ROSTERS_URL]: southeast, [HAWKS_TABLE]: cutShort })).catch((e: unknown) => e);
    expect(notATable).toBeInstanceOf(FodsMyTeamIncompleteError);
    expect((notATable as Error).message).toMatch(/the Atlanta Hawks cap table: no roster units/);
  });

  it("a sign-in stop on the Rosters page stops the read, whichever sign-in error it is (audit BUG-173)", async () => {
    for (const stop of [new LoginRequiredError("https://frontofficedynastysports.com/login"), new FodsSignInStoppedError("a CAPTCHA on FODS's sign-in page"), new FodsSignInRefusedError("FODS showed its sign-in page again")]) {
      const b: FodsBrowser = {
        get: async (url) => {
          if (url === ROSTERS_URL) throw stop;
          return { html: myTeam, finalUrl: url, status: 200, fetchedAt: new Date(0) };
        },
        postJson: async () => {
          throw new Error("no POST");
        },
      };
      await expect(readLeagueCap(b)).rejects.toBe(stop);
    }
  });

  it("a page with no active unit gets the same second load", async () => {
    const b = myTeamLoads("<html><body><h1>Maintenance</h1></body></html>", myTeam);
    expect((await readLeagueCap(b)).myTeam.payroll).toBe(199_446_757);
    expect(b.loads).toBe(2);
  });
});

// A Django-style sign-in page, as FODS redirects to it (`/login?next=/nba/my-team`).
const LOGIN_URL = "https://frontofficedynastysports.com/login?next=%2Fnba%2Fmy-team";
const loginPage = (extra = "") => `<html><body><header><form action="/search"><input type="text" name="q"></form></header>
<form method="post" action="/login?next=%2Fnba%2Fmy-team"><input type="hidden" name="csrfmiddlewaretoken" value="t">
<label>Username <input type="text" name="username" autocomplete="username" required></label>
<label>Password <input type="password" name="password" required></label>
<label><input type="checkbox" name="remember_me"> Remember me</label>${extra}
<button type="submit">Sign in</button></form></body></html>`;

/**
 * What Playwright 1.64 throws for an action that times out: its call log repeats the typed value (`fill("…")`), the
 * leak audit BUG-159 is about.
 */
const playwrightTimeout = (action: string, selector: string, value?: string) =>
  new Error(`page.${action}: Timeout 15000ms exceeded.\nCall log:\n  - waiting for locator('${selector}')\n${value !== undefined ? `  -   ${action}("${value}")\n` : ""}`);

/** A FODS stand-in with a session: signed out until the stored login is typed and sent; the session cookie then signs in later connections. */
function fakeFods(opts: { password?: string; loginExtra?: string; afterSubmit?: string; signInOrigin?: string; failFill?: string; failClick?: boolean; cookiesError?: string; inline?: boolean; slowSubmitMs?: number; oldSessionBlocks?: boolean } = {}) {
  const log = { connects: 0, closes: 0, typed: [] as Array<{ selector: string; value: string; url: string }>, checked: [] as string[], submits: 0, added: [] as string[] };
  const connect = async (): Promise<FodsRemoteBrowser> => {
    log.connects++;
    return {
      newContext: async () => {
        const jar = new Map<string, string>();
        return {
          addCookies: async (c) => {
            for (const x of c) {
              jar.set(x.name, x.value);
              log.added.push(`${x.name}=${x.value}`);
            }
          },
          cookies: async () => {
            if (opts.cookiesError) throw new Error(opts.cookiesError);
            return [...jar].map(([name, value]) => ({ name, value }));
          },
          newPage: async () => {
            let current = "";
            let html = "";
            let pending: { pred: (u: URL) => boolean; res: () => void; rej: (e: Error) => void } | undefined;
            const signedIn = () => jar.get("sessionid") === "fresh";
            const load = (url: string): number => {
              const u = new URL(url);
              if (u.pathname === "/nba/my-team") {
                if (signedIn()) {
                  current = url;
                  html = myTeam;
                } else {
                  // `inline`: FODS shows its form in place, on the page asked for (audit #5).
                  current = opts.inline ? url : opts.signInOrigin ? `${opts.signInOrigin}/login` : LOGIN_URL;
                  html = loginPage(opts.loginExtra);
                }
                return 200;
              }
              if (u.pathname === "/login") {
                current = opts.signInOrigin ? `${opts.signInOrigin}/login` : url;
                html = loginPage(opts.loginExtra);
                return (opts as { loginStatus?: number }).loginStatus ?? 200;
              }
              current = url;
              html = "";
              return 404;
            };
            const fields = new Map<string, string>();
            const submit = () => {
              log.submits++;
              // A real browser: the page changes a moment after the click, not within it.
              if (opts.slowSubmitMs) {
                setTimeout(apply, opts.slowSubmitMs);
                return;
              }
              apply();
            };
            const apply = () => {
              // `oldSessionBlocks`: what FODS did on Dec 22 and Dec 24, 2026: the right login, typed in a browser that
              // still held the run-out session, came back to the sign-in page.
              const blocked = opts.oldSessionBlocks && jar.size > 0;
              if (!blocked && fields.get('input[name="username"]') === "kyle" && fields.get('input[name="password"]') === (opts.password ?? "hunter2")) {
                if (opts.afterSubmit) {
                  html = opts.afterSubmit;
                  current = "https://frontofficedynastysports.com/login/verify";
                } else {
                  jar.set("sessionid", "fresh");
                  load(MY_TEAM_URL);
                }
              } else html = loginPage('<p class="error">Please enter a correct username and password.</p>');
              if (pending) (pending.pred(new URL(current)) ? pending.res : () => pending!.rej(new Error("timeout")))();
            };
            return {
              goto: async (url) => {
                const status = load(url);
                return { status: () => status };
              },
              url: () => current,
              content: async () => html,
              fill: async (selector, value) => {
                if (selector === opts.failFill) throw playwrightTimeout("fill", selector, value);
                log.typed.push({ selector, value, url: current });
                fields.set(selector, value);
              },
              check: async (selector) => void log.checked.push(selector),
              click: async (selector) => {
                // The worst case: a message carrying every value typed so far.
                if (opts.failClick) throw playwrightTimeout("click", selector, [...fields.values()].join(" "));
                submit();
              },
              press: async () => submit(),
              // As Playwright: a page already at a matching URL resolves at once.
              waitForURL: (pred) => (pred(new URL(current)) ? Promise.resolve() : new Promise<void>((res, rej) => void (pending = { pred, res, rej }))),
            };
          },
        };
      },
      close: async () => void log.closes++,
    };
  };
  return { connect, log };
}

describe("BrowserFodsBrowser with Kyle's stored login (Nov 21 2026)", () => {
  const login = { username: "kyle", password: "hunter2" };

  it("reads the sign-in form: the username beside the password, remember me, the submit button, no CAPTCHA", () => {
    expect(signInForm(loginPage())).toEqual({
      user: 'input[name="username"]',
      password: 'input[name="password"]',
      remember: 'input[name="remember_me"]',
      submit: expect.stringContaining('form:has(input[type="password"]) button'),
      captcha: false,
    });
    expect(signInForm(myTeam)).toBeUndefined();
    expect(signInForm(loginPage('<div class="g-recaptcha" data-sitekey="x"></div>'))?.captcha).toBe(true);
    expect(asksForCode('<input name="otp" autocomplete="one-time-code">')).toBe(true);
    expect(asksForCode(myTeam)).toBe(false);
    // The words in a link on a signed-in page are no question; beside a code field they are (audit, Dec 1 2026).
    expect(asksForCode(`${myTeam}<a href="/settings/security">Enable two-factor authentication</a><form action="/search"><input type="text" name="q"></form>`)).toBe(false);
    expect(asksForCode('<h1>Enter your verification code</h1><form><input type="text" name="code" maxlength="6"><button>Verify</button></form>')).toBe(true);
  });

  it("a sign-in form FODS shows in place is never typed into: the login goes to /login only (audit S-06)", async () => {
    const { connect, log } = fakeFods({ inline: true, slowSubmitMs: 5 });
    const b = new BrowserFodsBrowser({ connect, login, clock: () => 0 });
    const page = await b.get(MY_TEAM_URL);
    expect(page.html).toBe(myTeam);
    expect(b.signIns).toBe(1);
    expect(b.signInSeen).toBe(true);
    expect(log.typed.map((t) => t.url)).toEqual([FODS_SIGN_IN_URL, FODS_SIGN_IN_URL]);
    expect(b.sessionCookies()).toEqual([{ name: "sessionid", value: "fresh" }]);
    // A wrong password there: refused, once.
    const wrong = fakeFods({ inline: true, slowSubmitMs: 5, password: "other" });
    const w = new BrowserFodsBrowser({ connect: wrong.connect, login, clock: () => 0, timeoutMs: 100 });
    await expect(w.get(MY_TEAM_URL)).rejects.toBeInstanceOf(FodsSignInRefusedError);
    expect(wrong.log.submits).toBe(1);
    expect(w.sessionCookies()).toBeUndefined();
  });

  it("a signed-in page with a password field (a change-password form) is no sign-in page; one without a sign-out link is (audit S-06)", () => {
    const at = (html: string, finalUrl = MY_TEAM_URL) => isSignInPage({ html, finalUrl, status: 200, fetchedAt: new Date() });
    const changePassword = `<html><body><header><a href="/logout">Sign out</a></header><form action="/account/password"><input type="password" name="new_password"><input type="password" name="confirm"></form></body></html>`;
    expect(at(changePassword)).toBe(false);
    expect(at(loginPage())).toBe(true);
    expect(at(changePassword, LOGIN_URL)).toBe(true);
    expect(at(myTeam)).toBe(false);
  });

  it("stops, typing nothing, when FODS's sign-in page does not open as one (audit S-06)", async () => {
    // Signed out in place, and /login answers with a page that is not on the sign-in path.
    const pages = { [MY_TEAM_URL]: { status: 200, html: loginPage() }, [FODS_SIGN_IN_URL]: { status: 200, html: loginPage(), finalUrl: "https://frontofficedynastysports.com/account/password" } };
    const { connect } = fakeRemote(pages);
    const b = new BrowserFodsBrowser({ connect, login, clock: () => 0 });
    const e = await b.get(MY_TEAM_URL).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(FodsSignInStoppedError);
    expect((e as Error).message).toMatch(/sign-in page did not open/);
  });

  it("a stored cookie jar is used in place of FODS_COOKIE", async () => {
    const { connect, log } = fakeRemote({ [MY_TEAM_URL]: { status: 200, html: myTeam } });
    const b = new BrowserFodsBrowser({ connect, cookie: "old=1", cookies: [{ name: "sessionid", value: "kept" }] });
    await b.get(MY_TEAM_URL);
    expect(log.cookies.map((c) => `${c.name}=${c.value}`)).toEqual(["sessionid=kept"]);
    expect(b.signInSeen).toBe(false);
  });

  it("signs in from a clean browser when the kept session has run out: the old cookies stay out of the sign-in and of the new jar (Dec 24 2026)", async () => {
    let t = 0;
    for (const old of [{ cookies: [{ name: "sessionid", value: "run-out" }, { name: "remember", value: "old" }] }, { cookie: "sessionid=run-out; remember=old" }]) {
      const { connect, log } = fakeFods({ oldSessionBlocks: true });
      const b = new BrowserFodsBrowser({ connect, ...old, login, clock: () => t, timeoutMs: 100 });
      expect((await b.get(MY_TEAM_URL)).html).toBe(myTeam);
      expect(b.signIns).toBe(1);
      expect(log.submits).toBe(1);
      // The first page load tried the old session; the sign-in's browser was given nothing.
      expect(log.connects).toBe(2);
      expect(log.added).toEqual(["sessionid=run-out", "remember=old"]);
      expect(b.sessionCookies()).toEqual([{ name: "sessionid", value: "fresh" }]);
      // The next connection of the run carries the new session alone.
      t += 31_000;
      expect((await b.get(MY_TEAM_URL)).html).toBe(myTeam);
      expect(log.added.slice(2)).toEqual(["sessionid=fresh"]);
      expect(log.submits).toBe(1);
    }
  });

  it("signs in on FODS's own form when the page bounces to it, once, and keeps the session for the next connections", async () => {
    let t = 0;
    const { connect, log } = fakeFods();
    const b = new BrowserFodsBrowser({ connect, login, clock: () => t });
    const page = await b.get(MY_TEAM_URL);
    expect(page.html).toBe(myTeam);
    expect(b.signIns).toBe(1);
    expect(log.submits).toBe(1);
    expect(log.typed).toEqual([
      { selector: 'input[name="username"]', value: "kyle", url: LOGIN_URL },
      { selector: 'input[name="password"]', value: "hunter2", url: LOGIN_URL },
    ]);
    expect(log.checked).toEqual(['input[name="remember_me"]']);
    // A later connection (past the 30 s budget) carries the signed-in cookie and types nothing.
    t += 31_000;
    expect((await b.get(MY_TEAM_URL)).html).toBe(myTeam);
    expect(log.added).toContain("sessionid=fresh");
    expect(log.submits).toBe(1);
    await b.close();
  });

  it("uses a working cookie first and never types the login while it holds", async () => {
    const { connect, log } = fakeFods();
    const b = new BrowserFodsBrowser({ connect, cookie: "sessionid=fresh", login });
    expect((await b.get(MY_TEAM_URL)).html).toBe(myTeam);
    expect(log.typed).toEqual([]);
    expect(b.signIns).toBe(0);
  });

  it("a refused login stops the read after one try: no second attempt, no lockout", async () => {
    const { connect, log } = fakeFods({ password: "changed" });
    const b = new BrowserFodsBrowser({ connect, cookie: "sessionid=stale", login });
    const err = await b.get(MY_TEAM_URL).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FodsSignInRefusedError);
    expect(err).toBeInstanceOf(LoginRequiredError);
    expect((err as Error).message).not.toContain("hunter2");
    expect(log.submits).toBe(1);
    expect(log.closes).toBeGreaterThan(0);
    // The same run never types it again.
    await expect(b.get(MY_TEAM_URL)).rejects.toBeInstanceOf(FodsSignInRefusedError);
    expect(log.submits).toBe(1);
  });

  it("a busy answer on the sign-in page is a passing outage, not a sign-in stop: nothing typed (audit, Dec 1 2026)", async () => {
    for (const loginStatus of [503, 429]) {
      const busy = fakeFods({ loginStatus } as never);
      await expect(new BrowserFodsBrowser({ connect: busy.connect, login }).get(MY_TEAM_URL)).rejects.toBeInstanceOf(FodsBrowserUnavailableError);
      expect(busy.log.typed).toEqual([]);
      expect(busy.log.submits).toBe(0);
    }
  });

  it("a CAPTCHA on the sign-in page, or a code asked after the password, stops it: nothing answered", async () => {
    const captcha = fakeFods({ loginExtra: '<div class="cf-turnstile" data-sitekey="x"></div>' });
    await expect(new BrowserFodsBrowser({ connect: captcha.connect, login }).get(MY_TEAM_URL)).rejects.toBeInstanceOf(FodsSignInStoppedError);
    expect(captcha.log.typed).toEqual([]);
    const code = fakeFods({ afterSubmit: '<form><input name="otp" autocomplete="one-time-code"><button>Verify</button></form>' });
    const err = await new BrowserFodsBrowser({ connect: code.connect, login }).get(MY_TEAM_URL).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FodsSignInStoppedError);
    expect((err as Error).message).toMatch(/code after the password/);
  });

  it("a form that cannot be filled or sent stops the read with a fixed line, never Playwright's call log, and closes the browser (audit BUG-159)", async () => {
    const secret = { username: "fake-user-zq1", password: "fake-pass-zq2" };
    for (const fail of [{ failFill: 'input[name="username"]' }, { failFill: 'input[name="password"]' }, { failClick: true }]) {
      const { connect, log } = fakeFods(fail);
      const b = new BrowserFodsBrowser({ connect, login: secret });
      const err = await b.get(MY_TEAM_URL).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(FodsSignInStoppedError);
      expect((err as Error).message).toMatch(/the sign-in form could not be filled or sent/);
      for (const text of [(err as Error).message, (err as Error).stack ?? ""]) {
        expect(text).not.toContain(secret.username);
        expect(text).not.toContain(secret.password);
      }
      expect(log.closes).toBe(log.connects);
      expect(log.submits).toBe(0);
      // Once per run: the next load stops without typing it again.
      await expect(b.get(MY_TEAM_URL)).rejects.toBeInstanceOf(FodsSignInRefusedError);
      expect(log.submits).toBe(0);
    }
  });

  it("anything else that leaves the sign-in has the stored login cut out, keeping its class (audit BUG-159)", async () => {
    const { connect, log } = fakeFods({ cookiesError: 'cookies: target closed after fill("hunter2") as kyle' });
    const err = await new BrowserFodsBrowser({ connect, login }).get(MY_TEAM_URL).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe('cookies: target closed after fill("[FODS login]") as [FODS login]');
    expect((err as Error).stack ?? "").not.toMatch(/hunter2|kyle/);
    expect(log.closes).toBe(log.connects);
  });

  it("scrubLogin cuts out both values, as typed, trimmed and JSON-escaped", () => {
    const l = { username: " fake@example.com ", password: 'p"w\\1' };
    expect(scrubLogin('fill(" fake@example.com ") fill("p\\"w\\\\1") user=fake@example.com;pw=p"w\\1', l)).toBe('fill("[FODS login]") fill("[FODS login]") user=[FODS login];pw=[FODS login]');
    expect(scrubLogin("nothing to cut", undefined)).toBe("nothing to cut");
  });

  it("never types the login into a sign-in page off FODS", async () => {
    const { connect, log } = fakeFods({ signInOrigin: "https://accounts.example.com" });
    const err = await new BrowserFodsBrowser({ connect, login }).get(MY_TEAM_URL).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LoginRequiredError);
    expect(log.typed).toEqual([]);
  });

  it("without a stored login a sign-in page stops the read as before", async () => {
    const { connect, log } = fakeFods();
    await expect(new BrowserFodsBrowser({ connect, cookie: "sessionid=stale" }).get(MY_TEAM_URL)).rejects.toBeInstanceOf(LoginRequiredError);
    expect(log.typed).toEqual([]);
  });
});

describe("writes from inside FODS's page (audits R-18, S-07)", () => {
  const WAIVE = "https://frontofficedynastysports.com/nba/waive";
  const BID = "https://frontofficedynastysports.com/baseball/bid";
  function writable(answer: (url: string, init: RequestInit) => Partial<Response> & { type?: string }) {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const connect = async (): Promise<FodsRemoteBrowser> => ({
      newContext: async () => ({
        addCookies: async () => undefined,
        cookies: async () => [],
        newPage: async () => {
          let current = "";
          return {
            ...noForm,
            goto: async (url) => ((current = url), { status: () => 200 }),
            url: () => current,
            content: async () => myTeam,
            evaluate: async <R, A>(fn: (arg: A) => R | Promise<R>, arg: A): Promise<R> => {
              const real = globalThis.fetch;
              globalThis.fetch = (async (url: string, init: RequestInit) => {
                calls.push({ url, init });
                return { status: 200, url, type: "basic", text: async () => "ok", ...answer(url, init) };
              }) as never;
              try {
                return await fn(arg);
              } finally {
                globalThis.fetch = real;
              }
            },
          };
        },
      }),
      close: async () => undefined,
    });
    return { connect, calls };
  }

  it("a form POST is never followed on a redirect and carries a time limit", async () => {
    const { connect, calls } = writable(() => ({ status: 0, type: "opaqueredirect", url: "" }));
    const b = new BrowserFodsBrowser({ connect, cookie: "s=1", writes: ["gleague-waive"] });
    await b.get(MY_TEAM_URL);
    const r = await b.postForm(WAIVE, { player_id: "x", notes: "", dm_2026: "0" }, "urlencoded");
    expect(r).toMatchObject({ status: 302, html: "", finalUrl: WAIVE });
    expect(calls[0]!.init.redirect).toBe("manual");
    expect(calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("a JSON POST carries a time limit too, and a FODS that never answers ends the write as an error", async () => {
    const hang = writable((_u, init) => ({ text: () => new Promise<string>((_res, rej) => init.signal!.addEventListener("abort", () => rej(new Error("The operation timed out")))) }));
    const b = new BrowserFodsBrowser({ connect: hang.connect, cookie: "s=1", writes: ["baseball-roster-move"], postTimeoutMs: 20 });
    await b.get(MY_TEAM_URL);
    await expect(b.postJson("https://frontofficedynastysports.com/baseball/roster/move/option", { player_id: "p", team_id: "t" })).rejects.toThrow(/timed out/);
    expect(hang.calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("refuses a query string on a write path, a field that is not the form's (FODS's MiLB switch), and a body that is no form", async () => {
    const { connect, calls } = writable(() => ({}));
    const b = new BrowserFodsBrowser({ connect, cookie: "s=1", writes: ["baseball-bid", "gleague-waive", "baseball-roster-move"] });
    await b.get(MY_TEAM_URL);
    await expect(b.postForm(`${BID}?milb=1`, { player_id: "p", years: "1", aav: "780000" }, "urlencoded")).rejects.toBeInstanceOf(ForbiddenWriteError);
    await expect(b.postForm(BID, { player_id: "p", years: "1", aav: "780000", milb: "1" }, "urlencoded")).rejects.toBeInstanceOf(ForbiddenWriteError);
    await expect(b.postForm(`${WAIVE}?player=x`, { player_id: "x", notes: "" }, "urlencoded")).rejects.toBeInstanceOf(ForbiddenWriteError);
    await expect(b.postJson("https://frontofficedynastysports.com/baseball/roster/move/option", ["p"])).rejects.toBeInstanceOf(ForbiddenWriteError);
    expect(calls).toEqual([]);
    await b.postForm(BID, { player_id: "p", years: "1", aav: "780000", st_invite: "1" }, "urlencoded");
    expect(calls).toHaveLength(1);
  });

  it("the gate itself: every form's own fields pass, a stray one or a query does not", () => {
    expect(() => assertAllowedWrite(BID, ["baseball-bid"], ["player_id", "years", "aav"])).not.toThrow();
    expect(() => assertAllowedWrite(BID, ["baseball-bid"], ["player_id", "years", "aav", "milb"])).toThrow(ForbiddenWriteError);
    expect(() => assertAllowedWrite(`${BID}?x=1`, ["baseball-bid"])).toThrow(ForbiddenWriteError);
    expect(() => assertAllowedWrite(`${BID}#x`, ["baseball-bid"])).toThrow(ForbiddenWriteError);
    expect(() => assertAllowedWrite(WAIVE, ["gleague-waive"], ["player_id", "notes", "dm_2026", "dm_2027"])).not.toThrow();
    expect(() => assertAllowedWrite(WAIVE, ["gleague-waive"], ["player_id", "notes", "force"])).toThrow(ForbiddenWriteError);
    expect(() => assertAllowedWrite("https://frontofficedynastysports.com/baseball/lineup/submit", ["baseball-lineup"], ["team_id", "date", "slot[7f559d1d-0890-4042-8e28-d909b034f6ee]"])).not.toThrow();
    expect(() => assertAllowedWrite("https://frontofficedynastysports.com/nba/lineup/submit", ["lineup"], ["team_id", "date", "slots", "admin"])).toThrow(ForbiddenWriteError);
    expect(() => assertAllowedWrite(BID, ["baseball-bid"], null)).toThrow(ForbiddenWriteError);
  });
});
