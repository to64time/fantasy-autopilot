import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BrowserFodsBrowser, FodsBrowserUnavailableError, type FodsRemoteBrowser, LoginRequiredError, MY_TEAM_URL, ROSTERS_URL, ReadOnlyFodsBrowserError, RecordedBrowser, cookiesFromHeader, readLeagueCap } from "../src/index";

const root = join(import.meta.dirname, "../../../..");
const myTeam = readFileSync(join(root, "fixtures/hawks/fods/my-team-2026-10-20.html"), "utf8");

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
          newPage: async () => ({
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
    expect(cookiesFromHeader("a=1; b=2=3")).toEqual([{ name: "a", value: "1" }, { name: "b", value: "2=3" }]);
  });
});

describe("readLeagueCap on recorded pages", () => {
  it("keeps a failed Rosters page as an error and still returns My Team", async () => {
    const read = await readLeagueCap(new RecordedBrowser({ [MY_TEAM_URL]: myTeam }));
    expect(read.myTeam.team).toBe("Atlanta Hawks");
    expect(read.rostersError).toMatch(/404/);
  });
});
