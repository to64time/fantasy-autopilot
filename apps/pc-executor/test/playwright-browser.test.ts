/**
 * The PC's browser without a browser: a fake persistent context stands in for Chromium, so the window and tab handling
 * (Kyle closing the window or the executor's tab, a second command meeting the open profile) is checked in CI.
 */
import type { BrowserContext, Page } from "playwright";
import { describe, expect, it } from "vitest";
import { NotPostedError, ProviderUnavailableError } from "@fa/connector-yahoo";
import { PlaywrightYahooBrowser } from "../src/playwright-browser";

class FakePage {
  closed = false;
  posts: string[] = [];
  at = "about:blank";
  constructor(private readonly ctx: FakeContext) {}
  isClosed() {
    return this.closed;
  }
  async goto(url: string) {
    if (this.closed || this.ctx.closed) throw new Error("page.goto: Target page, context or browser has been closed");
    this.at = url;
    return { status: () => 200 };
  }
  async content() {
    return `<html><body><table id="statTable0"></table>${this.at}</body></html>`;
  }
  url() {
    return this.at;
  }
  async evaluate(_fn: unknown, [u]: readonly [string, string]) {
    if (this.closed || this.ctx.closed) throw new Error("page.evaluate: Target page, context or browser has been closed");
    this.posts.push(u);
    return { status: 200, url: u, html: "saved" };
  }
  close() {
    this.closed = true;
  }
}

class FakeContext {
  closed = false;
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
}

function browserWith(contexts: FakeContext[], fail?: Error) {
  let launches = 0;
  const b = new PlaywrightYahooBrowser({
    profileDir: "/tmp/none",
    politeDelayMs: 0,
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

  it("Kyle closes only the executor's tab: loads go on in another open tab, never stuck on the closed one", async () => {
    const ctx = new FakeContext(2);
    const { b, launches } = browserWith([ctx]);
    await b.get("https://y/a");
    ctx.tabs[0]!.close();
    await expect(b.get("https://y/b")).resolves.toMatchObject({ finalUrl: "https://y/b" });
    expect(ctx.tabs[1]!.url()).toBe("https://y/b");
    ctx.tabs[1]!.close();
    await expect(b.get("https://y/c")).resolves.toMatchObject({ finalUrl: "https://y/c" });
    expect(ctx.tabs).toHaveLength(3);
    expect(launches()).toBe(1);
  });

  it("never sends a save from a new tab: a save after the form's tab or window closed is refused unsent", async () => {
    const ctx = new FakeContext(2);
    const { b } = browserWith([ctx, new FakeContext()]);
    await b.get("https://y/form");
    ctx.tabs[0]!.close();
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
