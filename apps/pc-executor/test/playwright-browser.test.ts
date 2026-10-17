/**
 * The PC's browser without a browser: a fake persistent context stands in for Chromium, so the window and tab handling
 * (Kyle closing the window or the executor's tab, a second command meeting the open profile) is checked in CI.
 */
import { mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright";
import { describe, expect, it } from "vitest";
import { NotPostedError, ProviderUnavailableError } from "@fa/connector-yahoo";
import { PlaywrightYahooBrowser, profileInUse } from "../src/playwright-browser";

class FakePage {
  closed = false;
  crashed = false;
  posts: string[] = [];
  at = "about:blank";
  private onCrash: Array<() => void> = [];
  constructor(private readonly ctx: FakeContext) {}
  isClosed() {
    return this.closed;
  }
  on(event: string, cb: () => void) {
    if (event === "crash") this.onCrash.push(cb);
  }
  crash() {
    this.crashed = true;
    for (const cb of this.onCrash) cb();
  }
  async goto(url: string) {
    if (this.closed || this.ctx.closed) throw new Error("page.goto: Target page, context or browser has been closed");
    if (this.crashed) throw new Error("page.goto: Page crashed");
    this.at = url;
    return { status: () => 200 };
  }
  async $(selector: string) {
    if (this.closed) throw new Error("page.$: Target page, context or browser has been closed");
    if (this.ctx.navigations > 0) {
      this.ctx.navigations--;
      throw new Error("page.$: Execution context was destroyed, most likely because of a navigation");
    }
    return selector.startsWith("table") && this.at.includes("/team") ? {} : null;
  }
  async content() {
    return `<html><body><table id="statTable0"></table>${this.at}</body></html>`;
  }
  url() {
    return this.at;
  }
  async evaluate(_fn: unknown, arg?: readonly [string, string]) {
    if (!arg) return "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/141.0.0.0 Safari/537.36";
    const [u] = arg;
    if (this.closed || this.ctx.closed) throw new Error("page.evaluate: Target page, context or browser has been closed");
    this.posts.push(u);
    return { status: 200, url: u, html: "saved" };
  }
  async close() {
    this.closed = true;
  }
}

class FakeContext {
  closed = false;
  /** How many of the next page.$ calls meet a page in the middle of a navigation (Yahoo's sign-in redirects). */
  navigations = 0;
  readonly tabs: FakePage[] = [];
  private onClose: Array<() => void> = [];
  constructor(open = 1) {
    for (let i = 0; i < open; i++) this.tabs.push(new FakePage(this));
  }
  pages() {
    return this.tabs.filter((p) => !p.closed) as unknown as Page[];
  }
  async newPage() {
    const p = new FakePage(this);
    this.tabs.push(p);
    return p as unknown as Page;
  }
  on(event: string, cb: () => void) {
    if (event === "close") this.onClose.push(cb);
  }
  async close() {
    this.closed = true;
    for (const cb of this.onClose) cb();
  }
  async storageState() {
    return { cookies: [{ name: "T", value: "v", domain: ".yahoo.com", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" as const }], origins: [] };
  }
}

function browserWith(contexts: FakeContext[], fail?: Error, inUse = false) {
  let launches = 0;
  const b = new PlaywrightYahooBrowser({
    profileDir: "/tmp/none",
    politeDelayMs: 0,
    inUse: () => inUse,
    launch: async () => {
      if (fail) throw fail;
      return contexts[launches++] as unknown as BrowserContext;
    },
  });
  return { b, launches: () => launches };
}

describe("PlaywrightYahooBrowser", () => {
  it("Kyle closes the window: the load under way stops the pass, and the next pass opens a new window", async () => {
    const first = new FakeContext();
    const second = new FakeContext();
    const { b, launches } = browserWith([first, second]);
    await b.get("https://y/team");
    await first.close();
    await expect(b.get("https://y/team")).resolves.toMatchObject({ finalUrl: "https://y/team" });
    expect(launches()).toBe(2);
  });

  it("a load cut off by the closing window is a ProviderUnavailableError (the move stays approved)", async () => {
    const ctx = new FakeContext();
    const { b } = browserWith([ctx, new FakeContext()]);
    await b.get("https://y/team");
    ctx.closed = true; // closed under the load, before the close event
    await expect(b.get("https://y/team")).rejects.toBeInstanceOf(ProviderUnavailableError);
  });

  it("Kyle closes only the executor's tab: loads go on in a new tab, never in one of his own, never stuck on the closed one", async () => {
    const ctx = new FakeContext(2);
    const { b, launches } = browserWith([ctx]);
    ctx.tabs[1]!.at = "https://mail.yahoo.com/kyle";
    await b.get("https://y/a");
    await ctx.tabs[0]!.close();
    await expect(b.get("https://y/b")).resolves.toMatchObject({ finalUrl: "https://y/b" });
    expect(ctx.tabs[1]!.url()).toBe("https://mail.yahoo.com/kyle");
    expect(ctx.tabs).toHaveLength(3);
    expect(ctx.tabs[2]!.url()).toBe("https://y/b");
    expect(launches()).toBe(1);
  });

  it("a crashed executor tab ('Aw, Snap!') stops the pass with moves kept, and the next pass loads in a new tab", async () => {
    const ctx = new FakeContext();
    const { b } = browserWith([ctx]);
    await b.get("https://y/a");
    ctx.tabs[0]!.crashed = true; // the renderer died under a load
    await expect(b.get("https://y/b")).rejects.toBeInstanceOf(ProviderUnavailableError);
    ctx.tabs[0]!.crash(); // Playwright's crash event
    expect(ctx.tabs[0]!.closed).toBe(true);
    await expect(b.get("https://y/c")).resolves.toMatchObject({ finalUrl: "https://y/c" });
    expect(ctx.tabs[1]!.url()).toBe("https://y/c");
  });

  it("login: when Kyle closes the sign-in window it stops, instead of opening a blank one again and again", async () => {
    const ctx = new FakeContext();
    const { b, launches } = browserWith([ctx, new FakeContext(), new FakeContext()]);
    const waiting = b.waitForLogin("https://y/league", 60_000);
    await new Promise((r) => setTimeout(r, 10));
    await ctx.close();
    expect(await waiting).toBe("closed");
    expect(launches()).toBe(1);
    // A sign-in that works ends the wait at once.
    const ok = browserWith([new FakeContext()]);
    expect(await ok.b.waitForLogin("https://y/team", 60_000)).toBe("signed-in");
  });

  it("login keeps waiting through the sign-in's own redirects", async () => {
    const ctx = new FakeContext();
    ctx.navigations = 1;
    const { b } = browserWith([ctx]);
    expect(await b.waitForLogin("https://y/team", 60_000)).toBe("signed-in");
    expect(ctx.navigations).toBe(0);
  });

  it("export-session: the user agent the cloud will present never says HeadlessChrome", async () => {
    const { b } = browserWith([new FakeContext()]);
    const exported = await b.exportSession("https://y/team");
    expect(exported!.userAgent).toMatch(/ Chrome\/141/);
    expect(exported!.userAgent).not.toMatch(/Headless/);
  });

  it("never sends a save from a new tab: a save after the form's tab or window closed is refused unsent", async () => {
    const ctx = new FakeContext(2);
    const { b } = browserWith([ctx, new FakeContext()]);
    await b.get("https://y/form");
    await ctx.tabs[0]!.close();
    await expect(b.post("https://y/save", new URLSearchParams("a=1"))).rejects.toBeInstanceOf(NotPostedError);
    await b.get("https://y/form");
    await ctx.close();
    await expect(b.post("https://y/save", new URLSearchParams("a=1"))).rejects.toBeInstanceOf(NotPostedError);
    expect(ctx.tabs.flatMap((t) => t.posts)).toEqual([]);
  });

  it("a second command meeting the open profile stops before any move, with a message that says what to do", async () => {
    const lock = new Error("browserType.launchPersistentContext: Failed to create a ProcessSingleton for your profile directory. This usually means that the profile is already in use by another instance of Chromium.");
    const { b } = browserWith([], lock);
    const e = await b.get("https://y/team").catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ProviderUnavailableError);
    expect((e as Error).message).toMatch(/open in another executor command or login window; stop it \(Ctrl\+C\)/);
    const other = browserWith([], new Error("Executable doesn't exist at /x/chrome\nmore lines"));
    await expect(other.b.get("https://y/team")).rejects.toThrow(/^could not open the browser: Executable doesn't exist at \/x\/chrome$/);
    // Windows: chrome.exe hands over to the running browser and exits without a word; only the call log says so.
    const windows = browserWith([], new Error("browserType.launchPersistentContext: Target page, context or browser has been closed\nCall log:\n  - <launched> pid=4242\n  - [pid=4242] <process did exit: exitCode=21, signal=null>"));
    await expect(windows.b.get("https://y/team")).rejects.toThrow(/open in another executor command or login window/);
    // Seen before launching (no stray window in the running browser).
    const locked = browserWith([new FakeContext()], undefined, true);
    await expect(locked.b.get("https://y/team")).rejects.toThrow(/open in another executor command or login window/);
    expect(locked.launches()).toBe(0);
  });

  it("tells a profile another Chromium has open from one left behind", () => {
    const dir = mkdtempSync(join(tmpdir(), "profile-"));
    expect(profileInUse(dir, "linux")).toBe(false);
    symlinkSync(`${hostname()}-${process.pid}`, join(dir, "SingletonLock"));
    expect(profileInUse(dir, "linux", () => true)).toBe(true);
    // The pid is running but is not a Chromium (reused after a reboot): not in use, the launch goes ahead.
    expect(profileInUse(dir, "linux", () => false)).toBe(false);
    expect(profileInUse(dir, "linux")).toBe(false); // this test's own pid is node, not Chromium
    const stale = mkdtempSync(join(tmpdir(), "profile-"));
    symlinkSync(`${hostname()}-999999`, join(stale, "SingletonLock"));
    expect(profileInUse(stale, "linux")).toBe(false);
    const other = mkdtempSync(join(tmpdir(), "profile-"));
    symlinkSync(`another-machine-${process.pid}`, join(other, "SingletonLock"));
    expect(profileInUse(other, "linux")).toBe(false);
    // Windows: a lockfile nobody holds opens fine (the held case needs Windows; there it is EBUSY).
    const win = mkdtempSync(join(tmpdir(), "profile-"));
    expect(profileInUse(win, "win32")).toBe(false);
    writeFileSync(join(win, "lockfile"), "");
    expect(profileInUse(win, "win32")).toBe(false);
  });

  it("a profile held open by Chromium is in use: a locked Windows lockfile, or a live Chromium of another user", () => {
    const fail = (code: string) => () => {
      throw Object.assign(new Error(code), { code });
    };
    const ok = () => undefined;
    for (const code of ["EBUSY", "EPERM", "EACCES"]) expect(profileInUse("/p", "win32", () => true, { touch: fail(code), signal: ok })).toBe(true);
    expect(profileInUse("/p", "win32", () => true, { touch: fail("ENOENT"), signal: ok })).toBe(false);
    const dir = mkdtempSync(join(tmpdir(), "profile-"));
    symlinkSync(`${hostname()}-4242`, join(dir, "SingletonLock"));
    // kill(pid, 0) answers EPERM for a process of another user: it is running, so it counts if it is a Chromium.
    expect(profileInUse(dir, "linux", () => true, { touch: ok, signal: fail("EPERM") })).toBe(true);
    expect(profileInUse(dir, "linux", () => false, { touch: ok, signal: fail("EPERM") })).toBe(false);
    expect(profileInUse(dir, "linux", () => true, { touch: ok, signal: fail("ESRCH") })).toBe(false);
  });

  it("an older window's close never resets the window opened after it", async () => {
    const first = new FakeContext();
    const second = new FakeContext();
    const { b, launches } = browserWith([first, second]);
    await b.get("https://y/a");
    await b.close();
    await b.get("https://y/b");
    await first.close(); // a late close event from the old window
    await b.get("https://y/c");
    expect(launches()).toBe(2);
    expect(second.tabs[0]!.url()).toBe("https://y/c");
  });
});
