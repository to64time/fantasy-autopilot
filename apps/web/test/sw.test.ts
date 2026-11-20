/**
 * The service worker's notification tap (audit BUG-153): a window the worker does not control rejects `navigate()`,
 * and the tap opened nothing; a push's page that resolves to another origin is the inbox. The file is plain JS served
 * as it is, so it is loaded here with a stand-in `self`.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
const ORIGIN = "https://fa.example";

type Win = { url: string; navigate: (url: string) => Promise<Win | null>; focus: () => Promise<Win> };

function worker(wins: Win[]) {
  const listeners = new Map<string, (event: unknown) => void>();
  const opened: string[] = [];
  const shown: Array<{ title: string; options: { data: { url: string } } }> = [];
  const self = {
    location: { origin: ORIGIN },
    navigator: {},
    addEventListener: (name: string, fn: (event: unknown) => void) => listeners.set(name, fn),
    skipWaiting: () => undefined,
    clients: { claim: async () => undefined, matchAll: async () => wins, openWindow: async (url: string) => (opened.push(url), null) },
    registration: { showNotification: async (title: string, options: { data: { url: string } }) => void shown.push({ title, options }) },
  };
  new Function("self", source)(self);
  const fire = async (name: string, event: Record<string, unknown>) => {
    let work: Promise<unknown> = Promise.resolve();
    listeners.get(name)!({ ...event, waitUntil: (p: Promise<unknown>) => (work = p) });
    await work;
  };
  const tap = (url: unknown) => fire("notificationclick", { notification: { close: () => undefined, data: { url } } });
  const push = (data: unknown) => fire("push", { data: { json: () => data, text: () => "" } });
  return { opened, shown, tap, push };
}

describe("the service worker's notification tap (audit BUG-153)", () => {
  it("opens a new window when the open one is not controlled and navigate() rejects", async () => {
    const win: Win = { url: `${ORIGIN}/`, navigate: () => Promise.reject(new TypeError("This service worker is not the client's active service worker.")), focus: async () => win };
    const w = worker([win]);
    await w.tap("/n/abc");
    expect(w.opened).toEqual([`${ORIGIN}/n/abc`]);
  });

  it("also when navigate() throws, and navigates and focuses a controlled window without opening another", async () => {
    const thrower = { url: `${ORIGIN}/inbox`, navigate: () => { throw new TypeError("no"); }, focus: async () => thrower } as unknown as Win;
    const a = worker([thrower]);
    await a.tap("/n/abc");
    expect(a.opened).toEqual([`${ORIGIN}/n/abc`]);
    const went: string[] = [];
    let focused = 0;
    const win: Win = { url: `${ORIGIN}/inbox`, navigate: async (url) => (went.push(url), win), focus: async () => (focused++, win) };
    const b = worker([win]);
    await b.tap("/n/abc");
    expect([went, focused, b.opened]).toEqual([[`${ORIGIN}/n/abc`], 1, []]);
    // No window of the site open: a new one.
    const c = worker([{ url: "https://elsewhere.example/", navigate: async () => null, focus: async () => win }]);
    await c.tap("/n/abc");
    expect(c.opened).toEqual([`${ORIGIN}/n/abc`]);
  });

  it("keeps a push's page on this site: a url that resolves to another origin is the inbox", async () => {
    const w = worker([]);
    for (const url of ["/\\evil.example", "//evil.example", "https://evil.example/x", "/\\/evil.example", 7, undefined]) await w.push({ title: "t", url });
    expect(w.shown.map((s) => s.options.data.url)).toEqual(Array(6).fill("/inbox"));
    await w.push({ title: "t", url: "/l/hawks/lineup?x=1#top" });
    expect(w.shown.at(-1)!.options.data.url).toBe("/l/hawks/lineup?x=1#top");
    // A stored notification from before the check: the tap goes to the inbox, never off the site.
    await w.tap("/\\evil.example");
    expect(w.opened).toEqual([`${ORIGIN}/inbox`]);
  });
});
