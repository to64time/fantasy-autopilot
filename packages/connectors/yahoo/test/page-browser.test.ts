import { describe, expect, it } from "vitest";
import { type BrowserTab, NotPostedError, PageUnavailableError, ProviderUnavailableError, STALE_FORM_MS, TabYahooBrowser } from "../src/index";

function fakeTab(opts: { failLoad?: Error } = {}) {
  const posts: string[] = [];
  let at = "about:blank";
  const tab: BrowserTab = {
    goto: async (url) => {
      if (opts.failLoad) throw opts.failLoad;
      at = url;
      return { status: () => 200 };
    },
    content: async () => `<html>${at}</html>`,
    url: () => at,
    evaluate: async (_fn, [u]) => {
      posts.push(u);
      return { status: 200, url: u, html: "ok" };
    },
  };
  return { tab, posts };
}

describe("TabYahooBrowser", () => {
  it("a load that fails or times out is a page Yahoo would not show; a browser that cannot be opened stays unavailable", async () => {
    const timeout = fakeTab({ failLoad: new Error("page.goto: Timeout 15000ms exceeded.") });
    await expect(new TabYahooBrowser(async () => timeout.tab, 0).get("https://y/a")).rejects.toBeInstanceOf(PageUnavailableError);
    await expect(new TabYahooBrowser(async () => { throw new ProviderUnavailableError("Browserless 429"); }, 0).get("https://y/a")).rejects.toBeInstanceOf(ProviderUnavailableError);
  });

  it("refuses, unsent, a save whose form page is over a minute old (the computer slept in between)", async () => {
    let t = 1_000_000;
    const { tab, posts } = fakeTab();
    const b = new TabYahooBrowser(async () => tab, 0, () => t);
    await b.get("https://y/form");
    t += STALE_FORM_MS - 1;
    await b.post("https://y/save", new URLSearchParams("a=1"));
    expect(posts).toEqual(["https://y/save"]);
    // A second step right after the first save is fine; a save after a long gap is not.
    t += 5_000;
    await b.post("https://y/step", new URLSearchParams("b=1"));
    t += STALE_FORM_MS + 1;
    await expect(b.post("https://y/late", new URLSearchParams("c=1"))).rejects.toBeInstanceOf(NotPostedError);
    expect(posts).toEqual(["https://y/save", "https://y/step"]);
  });

  it("checks the form's age after the polite wait, so a computer that sleeps during that wait sends nothing", async () => {
    let t = 1_000_000;
    const { tab, posts } = fakeTab();
    const b = new TabYahooBrowser(async () => tab, 20, () => t);
    await b.get("https://y/form");
    // The save waits 20 ms to be polite; the computer sleeps for a minute in the middle of it.
    setTimeout(() => (t += STALE_FORM_MS + 1), 1);
    await expect(b.post("https://y/save", new URLSearchParams("a=1"))).rejects.toBeInstanceOf(NotPostedError);
    expect(posts).toEqual([]);
  });
});
