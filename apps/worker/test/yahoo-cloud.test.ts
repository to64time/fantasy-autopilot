/**
 * The cloud browser without Browserless: a fake remote browser serves the synthetic Yahoo pages, keeps every form post,
 * and hands out cookies whose value counts the page loads, so the tests can see which cookies were sealed back.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseScrape, rosterFromScrape, type ScrapeRow } from "@fa/connector-manual";
import { type BrowserTab, NotPostedError, ProviderUnavailableError, RecordedBrowser, type SessionState, openSession, runPass, sealSession, teamPageUrl } from "@fa/connector-yahoo";
import { acquireLease, actions, browserSessions, exceptions, inboxNotices, leagues, loadBrowserSession, recordIntent, recordSessionCheck, saveExportedSession, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { fixtureCrosswalkPath, indexFromCrosswalkFile } from "@fa/players";
import { requireRuleset } from "@fa/rules";
import { renderTeamPage } from "../../../packages/connectors/yahoo/test/synthetic";
import { CONNECTION_BUDGET_MS, CloudSession, MOVE_BUDGET_MS, PAGE_TIMEOUT_MS, POLITE_MS, PROVIDER_CAP_MS, type RemoteBrowser, SAVE_ROOM_MS, browserlessEndpoint, cloudMode, cloudPermits } from "../src/lib/cloud-browser";
import { push } from "../src/lib/push";
import { type CloudPassInput, cloudPass } from "../src/lib/yahoo-cloud";

const root = new URL("../../../", import.meta.url).pathname;
const ruleset = requireRuleset(JSON.parse(readFileSync(`${root}leagues/hypeseason/ruleset.v1.json`, "utf8")));
const index = indexFromCrosswalkFile(fixtureCrosswalkPath(2026));
const scrape = parseScrape(readFileSync(`${root}fixtures/hypeseason/scrape-2026-w05.txt`, "utf8")).rows;
const team6 = scrape.filter((r) => r.team === 6);
/** The same roster on next week's page (Yahoo's page says week 6, and the connectors check it). */
const team6w6 = team6.map((r) => ({ ...r, week: 6 }));
const ref = { leagueId: "751011", team: 6 };
const weekUrl = teamPageUrl(ref, 6, 5);
const current = rosterFromScrape({ leagueId: "hypeseason", season: 2026, team: 6, rows: scrape, ruleset, index });
const brissett = current.players.find((p) => p.name === "Jacoby Brissett")!;
const caleb = current.players.find((p) => p.name === "Caleb Williams")!;
const swapped = current.lineup.map((a) => (a.playerId === brissett.id ? { ...a, slot: "BN" } : a.playerId === caleb.id ? { ...a, slot: "QB" } : a));
const KEY = "x".repeat(40);

function withSlots(rows: ScrapeRow[], changes: Record<string, string>): ScrapeRow[] {
  return rows.map((r) => (changes[r.yahooId] ? { ...r, slot: changes[r.yahooId]! } : r));
}

const cookieState = (n: number): SessionState => ({ cookies: [{ name: "T", value: `loads=${n}`, domain: ".yahoo.com", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" }], origins: [] });
const loadsIn = (s: SessionState) => Number(s.cookies[0]!.value.split("=")[1]);

/** A fake Browserless: pages by URL, posts kept, `onPost` swaps pages; each load bumps the cookie. */
function fakeRemote(pages: Map<string, string>, onPost?: (pages: Map<string, string>) => void, opts: { status?: Map<string, number>; down?: boolean; onLoad?: (url: string) => Promise<void>; onContent?: (url: string) => void; signOutOnPost?: boolean } = {}) {
  const log = { connects: 0, contexts: [] as SessionState[], posts: [] as string[], userAgents: [] as Array<string | undefined>, timeouts: [] as number[], connected: true };
  const connect = async (): Promise<RemoteBrowser> => {
    if (opts.down) throw new Error("connect ECONNREFUSED production-sfo.browserless.io");
    log.connects++;
    log.connected = true;
    return {
      close: async () => undefined,
      isConnected: () => log.connected,
      newContext: async ({ storageState, userAgent }) => {
        log.contexts.push(storageState);
        log.userAgents.push(userAgent);
        let loads = loadsIn(storageState);
        let at = "about:blank";
        let signedOut = false;
        const tab: BrowserTab = {
          goto: async (url) => {
            at = url;
            loads++;
            await opts.onLoad?.(url);
            return { status: () => opts.status?.get(url) ?? (pages.has(url) ? 200 : 404) };
          },
          content: async () => {
            opts.onContent?.(at);
            return pages.get(at) ?? "";
          },
          url: () => at,
          evaluate: async (_fn, [u]) => {
            if (!log.connected) throw new Error("page.evaluate: Target page, context or browser has been closed");
            log.posts.push(u);
            if (opts.signOutOnPost) signedOut = true;
            onPost?.(pages);
            return { status: 200, url: u, html: "<html>saved</html>" };
          },
          setDefaultTimeout: (ms) => void log.timeouts.push(ms),
        };
        // Third-party cookies pile up in a real browser; only Yahoo's may be sealed back.
        const withAds = (n: number): SessionState => ({ ...cookieState(n), cookies: [...cookieState(n).cookies, { name: "ad", value: "1", domain: ".doubleclick.net", path: "/", expires: -1, httpOnly: false, secure: true, sameSite: "None" }] });
        const state = (): SessionState => {
          const all = withAds(loads);
          return signedOut ? { ...all, cookies: all.cookies.filter((c) => c.name !== "T") } : all;
        };
        return { newPage: async () => tab, storageState: async () => state() };
      },
    };
  };
  return { connect, log };
}

async function setup(opts: { session?: boolean; submitted?: boolean; extra?: Array<{ lineup?: unknown }>; extraWeek?: number } = {}) {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo", platformLeagueId: "751011", platformTeamId: "6", settings: { automation: { set_lineup: "recommend" } } });
  if (opts.session !== false) await saveExportedSession(h.db, { platform: "yahoo", sealed: sealSession(cookieState(0), KEY), userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/141", now: new Date("2026-10-17T20:00:00Z") });
  if (opts.submitted) {
    const r = await recordIntent(h.db, { leagueId: "hypeseason", period: { season: 2026, week: 5 }, type: "set_lineup", payload: { lineup: swapped }, actor: "planner" });
    await transition(h.db, { actionId: r.action.id, from: "proposed", to: "submitted", actor: "kyle:link" });
  }
  for (const payload of opts.extra ?? []) {
    await new Promise((r) => setTimeout(r, 5));
    const r = await recordIntent(h.db, { leagueId: "hypeseason", period: { season: 2026, week: opts.extraWeek ?? 5 }, type: "set_lineup", payload, actor: "planner" });
    await transition(h.db, { actionId: r.action.id, from: "proposed", to: "submitted", actor: "kyle:link" });
  }
  return h;
}

function input(db: CloudPassInput["db"], connect: CloudPassInput["connect"], over: Partial<CloudPassInput> = {}) {
  const pushes: Array<{ title: string; body: string }> = [];
  const i: CloudPassInput = {
    db, leagueId: "hypeseason", mode: "read", week: 5, setting: "run", sessionKey: KEY, connect, holder: "cloud:run_1", season: 2026, ruleset, index, teams: [6],
    notify: async (title, body) => void pushes.push({ title, body }), log: () => undefined, error: () => undefined, politeDelayMs: 0, pushRetryMs: 0, ...over,
  };
  return { i, pushes };
}

describe("CloudSession", () => {
  it("reconnects before a page load once the connection is old, carrying the cookies, and never before a save", async () => {
    let t = 0;
    const { connect, log } = fakeRemote(new Map([["https://y/a", "a"]]));
    const s = new CloudSession(connect, cookieState(0), "UA", 40_000, () => t);
    const tab1 = await s.tab("get");
    await tab1.goto("https://y/a", { waitUntil: "domcontentloaded" });
    t = 30_000;
    expect(await s.tab("get")).toBe(tab1);
    t = 41_000;
    expect(await s.tab("post")).toBe(tab1);
    const tab2 = await s.tab("get");
    expect(tab2).not.toBe(tab1);
    expect(log.connects).toBe(2);
    expect(log.contexts.map(loadsIn)).toEqual([0, 1]);
    expect(log.userAgents).toEqual(["UA", "UA"]);
    await tab2.goto("https://y/a", { waitUntil: "domcontentloaded" });
    const saved = await s.close();
    expect(loadsIn(saved)).toBe(2);
    expect(saved.cookies.map((c) => c.domain)).toEqual([".yahoo.com"]);
    expect(s.connections).toBe(2);
    expect(log.timeouts).toEqual([15_000, 15_000]);
  });
  it("never saves from a blank tab, reconnects a dropped connection, and gives each move a fresh one", async () => {
    let t = 0;
    const { connect, log } = fakeRemote(new Map());
    const s = new CloudSession(connect, cookieState(0), "UA", 30_000, () => t);
    await expect(s.tab("post")).rejects.toThrow(/no Yahoo page is open/);
    expect(log.connects).toBe(0);
    const tab1 = await s.tab("get");
    log.connected = false;
    expect(await s.tab("get")).not.toBe(tab1);
    expect(log.connects).toBe(2);
    t = 3_000;
    await s.fresh();
    expect(log.connects).toBe(2);
    t = 6_000;
    await s.fresh();
    expect(log.connects).toBe(3);
  });
  it("inside a move, reconnects early enough that a save always has room under Browserless's 60 s cap", async () => {
    expect(MOVE_BUDGET_MS + POLITE_MS + PAGE_TIMEOUT_MS + SAVE_ROOM_MS).toBeLessThanOrEqual(PROVIDER_CAP_MS);
    expect(CONNECTION_BUDGET_MS + POLITE_MS + PAGE_TIMEOUT_MS).toBeLessThan(PROVIDER_CAP_MS);
    expect(SAVE_ROOM_MS).toBeGreaterThanOrEqual(30_000);
    let t = 0;
    // The connect itself takes 3 s: the budget counts from before it.
    const { connect, log } = fakeRemote(new Map());
    const slow = async () => {
      const b = await connect();
      t += 3_000;
      return b;
    };
    const s = new CloudSession(slow, cookieState(0), "UA", CONNECTION_BUDGET_MS, () => t);
    await s.tab("get");
    t = MOVE_BUDGET_MS + 500; // a read before any move keeps its connection up to CONNECTION_BUDGET_MS
    await s.tab("get");
    expect(log.connects).toBe(1);
    t = CONNECTION_BUDGET_MS + 1; // old for a read too (3 s of it went to the connect)
    await s.tab("get");
    expect(log.connects).toBe(2);
    await s.fresh(); // a move starts on the connection just opened
    expect(log.connects).toBe(2);
    t += MOVE_BUDGET_MS - 3_000; // inside a move: still young enough
    await s.tab("get");
    expect(log.connects).toBe(2);
    t += 3_001; // inside a move: too old to load a form page whose save must still fit
    await s.tab("get");
    expect(log.connects).toBe(3);
    // After the save the read budget applies again: the move's re-read at 15 s keeps the save's connection.
    await s.tab("post");
    t += 15_000;
    await s.tab("get");
    expect(log.connects).toBe(3);
  });
  it("refuses a save it cannot send, so the move stays approved", async () => {
    const { connect, log } = fakeRemote(new Map());
    const s = new CloudSession(connect, cookieState(0), "UA");
    await expect(s.tab("post")).rejects.toBeInstanceOf(NotPostedError);
    await s.tab("get");
    log.connected = false;
    await expect(s.tab("post")).rejects.toThrow(/dropped before the save; nothing was sent/);
  });
  it("turns a Browserless that cannot be reached into ProviderUnavailableError", async () => {
    const { connect } = fakeRemote(new Map(), undefined, { down: true });
    await expect(new CloudSession(connect, cookieState(0), "UA").tab("get")).rejects.toBeInstanceOf(ProviderUnavailableError);
  });
  it("reads YAHOO_CLOUD strictly and keeps the token out of the base URL", () => {
    expect(["read", "run", "on", undefined, "RUN"].map(cloudMode)).toEqual(["read", "run", "off", "off", "off"]);
    expect(cloudPermits("off", "probe")).toBe(false);
    expect(cloudPermits("read", "probe") && cloudPermits("read", "read")).toBe(true);
    expect(cloudPermits("read", "run")).toBe(false);
    expect(cloudPermits("run", "run")).toBe(true);
    expect(browserlessEndpoint("wss://production-sfo.browserless.io", "t0k")).toBe("wss://production-sfo.browserless.io/?token=t0k");
  });
});

describe("cloudPass", () => {
  it("does nothing while YAHOO_CLOUD is off, before a session is exported, or for a run when only reads are allowed", async () => {
    const { db, close } = await setup({ session: false });
    const { connect, log } = fakeRemote(new Map());
    expect(await cloudPass(input(db, connect, { setting: "off" }).i)).toMatchObject({ outcome: "skipped", reason: /YAHOO_CLOUD is off/ });
    expect(await cloudPass(input(db, connect, { setting: "read", mode: "run" }).i)).toMatchObject({ outcome: "skipped" });
    expect(await cloudPass(input(db, connect).i)).toMatchObject({ outcome: "skipped", reason: /no Yahoo session exported/ });
    expect(log.connects).toBe(0);
    await close();
  });

  it("probe: one page load, the refreshed cookies sealed back, the check recorded", async () => {
    const { db, close } = await setup();
    const { connect, log } = fakeRemote(new Map([[teamPageUrl(ref, 6), renderTeamPage(team6, index)]]));
    const r = await cloudPass(input(db, connect, { mode: "probe", setting: "read" }).i);
    expect(r).toMatchObject({ outcome: "signed-in", connections: 1 });
    expect(log.userAgents).toEqual(["Mozilla/5.0 (Windows NT 10.0) Chrome/141"]);
    const row = (await loadBrowserSession(db, "yahoo"))!;
    expect(row).toMatchObject({ savedBy: "cloud:run_1", lastCheck: "signed-in", exportedAt: new Date("2026-10-17T20:00:00Z") });
    expect(loadsIn(openSession(row.sealed, KEY))).toBe(1);
    await close();
  });

  it("run: the approved lineup is saved through the remote tab, confirmed from the re-read, and the rosters re-read", async () => {
    const { db, close } = await setup({ submitted: true });
    const pages = new Map([[weekUrl, renderTeamPage(team6, index)]]);
    const { connect, log } = fakeRemote(pages, (p) => p.set(weekUrl, renderTeamPage(withSlots(team6, { [brissett.yahooId!]: "BN", [caleb.yahooId!]: "QB" }), index)));
    const { i, pushes } = input(db, connect, { mode: "run", week: 5 });
    const r = await cloudPass(i);
    expect(r).toMatchObject({ outcome: "signed-in", pass: { outcome: "done", imported: 2, report: { results: [{ outcome: "confirmed" }] } } });
    expect(log.posts).toHaveLength(1);
    const [row] = await db.select().from(actions);
    expect(row!.status).toBe("confirmed");
    // Kyle hears it was saved, once (Oct 29 2026: no push means not saved).
    expect(pushes.map((p) => p.title)).toEqual(["Saved on Yahoo: lineup"]);
    await close();
  });

  it("run while Kyle's PC holds the lease: no connection to Browserless at all", async () => {
    const { db, close } = await setup({ submitted: true });
    await acquireLease(db, "hypeseason", "pc:host:1");
    const { connect, log } = fakeRemote(new Map([[weekUrl, renderTeamPage(team6, index)]]));
    const r = await cloudPass(input(db, connect, { mode: "run", week: 5 }).i);
    expect(r).toMatchObject({ outcome: "busy", connections: 0, pass: { outcome: "busy", holder: "pc:host:1" } });
    expect(log.connects).toBe(0);
    expect((await db.select().from(actions))[0]!.status).toBe("submitted");
    await close();
  });

  it("a sign-in page: marked and pushed once, refused cookies not saved, no league exception, no pass until a fresh export", async () => {
    const { db, close } = await setup();
    const before = (await loadBrowserSession(db, "yahoo"))!.sealed;
    const { connect, log } = fakeRemote(new Map([[weekUrl, renderTeamPage([], index, { login: true })]]));
    const { i, pushes } = input(db, connect);
    expect(await cloudPass(i)).toMatchObject({ outcome: "login-page" });
    // The PC's own session may be fine: no login-challenge, which would stop the PC executor and the alerts.
    expect(await db.select().from(exceptions)).toEqual([]);
    expect(pushes.map((p) => p.title)).toEqual(["Yahoo wants the cloud browser to sign in again"]);
    expect(pushes[0]!.body).toMatch(/export-session/);
    expect(pushes[0]!.body).toMatch(/does not stop your PC executor or the alerts/);
    const row = (await loadBrowserSession(db, "yahoo"))!;
    expect(row).toMatchObject({ sealed: before, lastCheck: "login-page" });
    expect(await cloudPass(i)).toMatchObject({ outcome: "skipped", reason: /waiting for a fresh export-session/ });
    expect(log.connects).toBe(1);
    expect(pushes).toHaveLength(1);
    // Kyle exports again: the mark is cleared.
    await saveExportedSession(db, { platform: "yahoo", sealed: sealSession(cookieState(5), KEY) });
    expect((await db.select().from(browserSessions))[0]!.lastCheck).toBeNull();
    await close();
  });

  it("after a cloud sign-in prompt, the PC executor still runs Kyle's approved move", async () => {
    const { db, close } = await setup({ submitted: true });
    const { connect } = fakeRemote(new Map([[weekUrl, renderTeamPage([], index, { login: true })]]));
    expect(await cloudPass(input(db, connect, { mode: "run", week: 5 }).i)).toMatchObject({ outcome: "login-page", pass: { outcome: "login-required" } });
    expect((await db.select().from(actions))[0]!.status).toBe("submitted");
    const pc = new RecordedBrowser({ [weekUrl]: renderTeamPage(team6, index) }, (_u, _b, pages) => {
      pages.set(weekUrl, renderTeamPage(withSlots(team6, { [brissett.yahooId!]: "BN", [caleb.yahooId!]: "QB" }), index));
    });
    const r = await runPass({ db, browser: pc, leagueId: "hypeseason", ref, season: 2026, ruleset, index, teams: [6], holder: "pc:host:1", log: () => undefined, error: () => undefined }, { week: 5 });
    expect(r).toMatchObject({ outcome: "done", report: { results: [{ outcome: "confirmed" }] } });
    await close();
  });

  it("a block page on the probe is not 'signed-in'; a read that meets one is recorded, and Kyle is pushed once", async () => {
    const { db, close } = await setup();
    const probeUrl = teamPageUrl(ref, 6);
    const blocked = fakeRemote(new Map([[probeUrl, "<html>Sorry, Unable to process request at this time -- error 999.</html>"], [weekUrl, "<html>error 999</html>"]]), undefined, { status: new Map([[probeUrl, 999], [weekUrl, 999]]) });
    const { i, pushes } = input(db, blocked.connect, { mode: "probe", setting: "read" });
    expect(await cloudPass(i)).toMatchObject({ outcome: "page-error", detail: /^999 / });
    expect((await loadBrowserSession(db, "yahoo"))!.lastCheck).toBe("page-error");
    expect(await cloudPass({ ...i, mode: "read" })).toMatchObject({ outcome: "page-error", pass: { outcome: "page-unavailable" }, detail: /Yahoo returned 999/ });
    expect(pushes.map((p) => p.title)).toEqual(["Cloud browser: a pass failed"]);
    await close();
  });

  it("a page Yahoo will not show before a cloud save (an error status, a 200 error page, a load that times out): the move is held for the PC, nothing posted, one push", async () => {
    const cases: Array<[string, Parameters<typeof fakeRemote>[2]]> = [
      ["<html>error 999</html>", { status: new Map([[weekUrl, 999]]) }],
      ["<html><body>Something went wrong. Please try again later.</body></html>", {}],
      [renderTeamPage(team6, index), { onLoad: async (u) => { if (u === weekUrl) throw new Error("page.goto: Timeout 15000ms exceeded."); } }],
    ];
    for (const [page, opts] of cases) {
      const { db, close } = await setup({ submitted: true });
      const blocked = fakeRemote(new Map([[weekUrl, page]]), undefined, opts);
      const { i, pushes } = input(db, blocked.connect, { mode: "run", week: 5 });
      // The stale re-import meets the same page first and goes on; the move's own page load holds the move.
      expect(await cloudPass(i)).toMatchObject({ outcome: "page-error", pass: { outcome: "done", report: { results: [{ outcome: "held", note: expect.stringMatching(/^nothing posted, still approved/) }] } } });
      expect((await db.select().from(actions))[0]!.status).toBe("submitted");
      expect(blocked.log.posts).toEqual([]);
      expect(await db.select().from(exceptions)).toEqual([]);
      expect(pushes.map((p) => p.title)).toEqual(["Cloud browser: a pass failed"]);
      expect(pushes[0]!.body).toMatch(/stay approved; your PC executor can run them/);
      await close();
    }
  });

  it("a sign-in page on the re-read after a cloud save: a sign-in, not 'signed-in'; the signed-out cookies are not sealed; Kyle hears both", async () => {
    const { db, close } = await setup({ submitted: true });
    const before = (await loadBrowserSession(db, "yahoo"))!.sealed;
    const pages = new Map([[weekUrl, renderTeamPage(team6, index)]]);
    const { connect } = fakeRemote(pages, (p) => p.set(weekUrl, renderTeamPage([], index, { login: true })));
    const { i, pushes } = input(db, connect, { mode: "run", week: 5 });
    expect(await cloudPass(i)).toMatchObject({ outcome: "login-page", pass: { outcome: "done" } });
    expect((await db.select().from(actions))[0]!.status).toBe("failed");
    expect((await db.select().from(exceptions)).map((e) => e.kind)).toEqual(["unverified-write"]);
    expect((await loadBrowserSession(db, "yahoo"))!).toMatchObject({ sealed: before, lastCheck: "login-page" });
    expect(pushes.map((p) => p.title)).toEqual(["Cloud browser: a save could not be confirmed", "Yahoo wants the cloud browser to sign in again"]);
    await close();
  });

  it("a save that could not be confirmed is pushed even when the pass ends on a sign-in page", async () => {
    // Two approved lineups (this week's and next week's: within one week the newest approval closes the older one): the
    // first saves and confirms; the second posts, then Yahoo signs the session out, so its re-read and the roster re-read
    // after the first both meet the sign-in page.
    const { db, close } = await setup({ submitted: true, extra: [{ lineup: current.lineup }], extraWeek: 6 });
    let saves = 0;
    const nextWeekUrl = teamPageUrl(ref, 6, 6);
    // Next week's page shows the swap, so the second lineup (the current one) has a move to make.
    const pages = new Map([[weekUrl, renderTeamPage(team6, index)], [nextWeekUrl, renderTeamPage(withSlots(team6w6, { [brissett.yahooId!]: "BN", [caleb.yahooId!]: "QB" }), index)]]);
    const { connect } = fakeRemote(pages, (p) => {
      saves++;
      if (saves === 1) p.set(weekUrl, renderTeamPage(withSlots(team6, { [brissett.yahooId!]: "BN", [caleb.yahooId!]: "QB" }), index));
      else for (const u of [weekUrl, nextWeekUrl]) p.set(u, renderTeamPage([], index, { login: true }));
    });
    const { i, pushes } = input(db, connect, { mode: "run", week: 5 });
    expect(await cloudPass(i)).toMatchObject({ outcome: "login-page", pass: { outcome: "login-required" } });
    expect((await db.select().from(actions)).map((a) => a.status).sort()).toEqual(["confirmed", "failed"]);
    // The first lineup's save is told as saved; the second's as not confirmed.
    expect(pushes.map((p) => p.title)).toEqual(["Saved on Yahoo: lineup", "Cloud browser: a save could not be confirmed", "Yahoo wants the cloud browser to sign in again"]);
    expect(pushes[0]!.body).toMatch(/Cloud browser, checked on Yahoo's page after the save\.$/);
    expect(pushes[1]!.body).toMatch(/^set_lineup: posted, but the re-read failed/);
    await close();
  });

  it("a move refused before anything was sent: Kyle hears it was not made, not that a save could not be confirmed", async () => {
    const { db, close } = await setup({ extra: [{}] });
    const { connect } = fakeRemote(new Map([[weekUrl, renderTeamPage(team6, index)]]));
    const { i, pushes } = input(db, connect, { mode: "run", week: 5 });
    expect(await cloudPass(i)).toMatchObject({ outcome: "signed-in", pass: { report: { results: [{ outcome: "failed", note: "payload has no lineup" }] } } });
    expect(pushes.map((p) => p.title)).toEqual(["Cloud browser: an approved move was not made"]);
    expect(pushes[0]!.body).toMatch(/^set_lineup: payload has no lineup\. Nothing was posted/);
    // Told once: a later pass does not repeat it (the move is failed and never runs again).
    const again = input(db, connect, { mode: "run", week: 5 });
    await cloudPass(again.i);
    expect(again.pushes).toEqual([]);
    await close();
  });

  it("the push about a save that could not be confirmed goes out before the roster re-read, and a push that hangs gives up", async () => {
    // Two moves (this week's lineup and next week's: within one week the newest approval closes the older one): the first
    // confirms (so the rosters are re-read after), the second posts but its re-read fails.
    const { db, close } = await setup({ submitted: true, extra: [{ lineup: current.lineup }], extraWeek: 6 });
    let saves = 0;
    let restore = false;
    const order: string[] = [];
    const nextWeekUrl = teamPageUrl(ref, 6, 6);
    // Next week's page shows the swap, so the second lineup (the current one) has a move to make.
    const pages = new Map([[weekUrl, renderTeamPage(team6, index)], [nextWeekUrl, renderTeamPage(withSlots(team6w6, { [brissett.yahooId!]: "BN", [caleb.yahooId!]: "QB" }), index)]]);
    const { connect } = fakeRemote(pages, (p) => {
      saves++;
      // The second save's re-read gets one error page; every load after it shows the team page again.
      if (saves === 1) p.set(weekUrl, renderTeamPage(withSlots(team6, { [brissett.yahooId!]: "BN", [caleb.yahooId!]: "QB" }), index));
      else p.set(nextWeekUrl, "<html>error</html>");
    }, {
      onLoad: async (u) => void order.push(`load ${u === weekUrl ? "team6" : u}`),
      onContent: (u) => {
        if (u !== nextWeekUrl) return;
        if (restore) (restore = false), pages.set(nextWeekUrl, renderTeamPage(withSlots(team6w6, { [brissett.yahooId!]: "BN", [caleb.yahooId!]: "QB" }), index));
        else if (pages.get(nextWeekUrl) === "<html>error</html>") restore = true;
      },
    });
    const { i } = input(db, connect, { mode: "run", week: 5, teams: [6], notify: async (title) => void order.push(`push ${title}`) });
    await cloudPass(i);
    const pushAt = order.indexOf("push Cloud browser: a save could not be confirmed");
    expect(pushAt).toBeGreaterThan(-1);
    expect(order.slice(pushAt + 1)).toContain("load team6"); // the roster re-read came after
    // A push service that never answers: given up after its timeout, the pass's result stands.
    const errors: string[] = [];
    const signals: AbortSignal[] = [];
    const hung = input(db, connect, { notify: (_t, _b, signal) => (signal && signals.push(signal), new Promise(() => undefined)), pushTimeoutMs: 20, error: (l) => void errors.push(l) });
    await saveExportedSession(db, { platform: "yahoo", sealed: sealSession(cookieState(0), KEY), now: new Date("2026-10-17T22:00:00Z") });
    const blocked = fakeRemote(new Map([[weekUrl, renderTeamPage([], index, { login: true })]]));
    expect(await cloudPass({ ...hung.i, connect: blocked.connect })).toMatchObject({ outcome: "login-page" });
    expect(errors).toContainEqual(expect.stringMatching(/failed after 3 tries: no answer in time/));
    // Each attempt that timed out was cancelled, so a slow push cannot still land after its retry.
    expect(signals).toHaveLength(3);
    expect(signals.every((sg) => sg.aborted)).toBe(true);
    await close();
  });

  it("a connection that drops after the form page loads: the save is refused unsent, the move stays approved, no exception", async () => {
    const { db, close } = await setup({ submitted: true });
    let loads = 0;
    const remote = fakeRemote(new Map([[weekUrl, renderTeamPage(team6, index)]]), undefined, {
      onContent: (u) => {
        if (u === weekUrl && ++loads === 2) remote.log.connected = false; // the re-import's load, then the move's
      },
    });
    const { i } = input(db, remote.connect, { mode: "run", week: 5 });
    expect(await cloudPass(i)).toMatchObject({ outcome: "browser-unavailable", pass: { outcome: "unavailable", message: expect.stringMatching(/dropped before the save; nothing was sent/) } });
    expect(remote.log.posts).toEqual([]);
    expect((await db.select().from(actions))[0]!.status).toBe("submitted");
    expect(await db.select().from(exceptions)).toEqual([]);
    await close();
  });

  it("a pass that loads no Yahoo page leaves an earlier failure mark, and the dispatcher's wait, as they are", async () => {
    const { db, close } = await setup();
    const { connect } = fakeRemote(new Map([[weekUrl, renderTeamPage(team6, index)]]));
    expect(await cloudPass(input(db, connect).i)).toMatchObject({ outcome: "signed-in" }); // a fresh import
    const exportedAt = (await loadBrowserSession(db, "yahoo"))!.exportedAt;
    await recordSessionCheck(db, { platform: "yahoo", check: "page-error", exportedAt, at: new Date("2026-10-18T16:00:00Z") });
    const empty = fakeRemote(new Map());
    expect(await cloudPass(input(db, empty.connect, { mode: "run", week: 5 }).i)).toMatchObject({ outcome: "signed-in", connections: 0 });
    expect((await loadBrowserSession(db, "yahoo"))!).toMatchObject({ lastCheck: "page-error", lastCheckedAt: new Date("2026-10-18T16:00:00Z") });
    await close();
  });

  it("a run past its time limit starts no move: the move stays approved for the next dispatch", async () => {
    const { db, close } = await setup({ submitted: true });
    const { connect, log } = fakeRemote(new Map([[weekUrl, renderTeamPage(team6, index)]]), (p) => p.set(weekUrl, renderTeamPage(withSlots(team6, { [brissett.yahooId!]: "BN", [caleb.yahooId!]: "QB" }), index)));
    const r = await cloudPass(input(db, connect, { mode: "run", week: 5, deadline: new Date(Date.now() - 1) }).i);
    expect(r).toMatchObject({ pass: { outcome: "out-of-time" } });
    expect(log.posts).toEqual([]);
    expect((await db.select().from(actions))[0]!.status).toBe("submitted");
    await close();
  });

  it("a failure while sealing the session back does not skip the pushes about the moves (audit BUG-227)", async () => {
    // Two approved lineups (this week's and next week's): the first saves; the clock then reaches the run's time limit,
    // so the pass stops before the second, and the moves are told only at the end, after the session is sealed back.
    const { db, close } = await setup({ submitted: true, extra: [{ lineup: current.lineup }], extraWeek: 6 });
    const deadline = new Date(Date.now() + 600_000);
    const pages = new Map([[weekUrl, renderTeamPage(team6, index)]]);
    const { connect, log } = fakeRemote(pages, (p) => {
      p.set(weekUrl, renderTeamPage(withSlots(team6, { [brissett.yahooId!]: "BN", [caleb.yahooId!]: "QB" }), index));
      deadline.setTime(Date.now() - 1);
    });
    const errors: string[] = [];
    const { i, pushes } = input(db, connect, { mode: "run", week: 5, deadline, error: (l) => void errors.push(l) });
    // The session key opens the stored session, then is gone when the refreshed cookies are sealed: sealing throws.
    let reads = 0;
    Object.defineProperty(i, "sessionKey", { get: () => (reads++ === 0 ? KEY : undefined) });
    const r = await cloudPass(i);
    expect(r).toMatchObject({ outcome: "signed-in", pass: { outcome: "out-of-time" } });
    expect(log.posts).toHaveLength(1);
    expect(pushes.map((p) => p.title)).toEqual(["Saved on Yahoo: lineup"]);
    expect(errors).toContainEqual(expect.stringMatching(/could not seal the refreshed session back: YAHOO_SESSION_KEY must be set/));
    await close();
  });

  it("a push that fails is tried again, and one that keeps failing does not hide the pass's result", async () => {
    const { db, close } = await setup();
    const { connect } = fakeRemote(new Map([[weekUrl, renderTeamPage([], index, { login: true })]]));
    let tries = 0;
    const errors: string[] = [];
    const flaky = input(db, connect, { notify: async () => void (++tries < 3 && (() => { throw new Error("ntfy 429"); })()), error: (l) => void errors.push(l) });
    expect(await cloudPass(flaky.i)).toMatchObject({ outcome: "login-page" });
    expect(tries).toBe(3);
    expect(errors.filter((e) => /push/.test(e))).toEqual([]);
    await saveExportedSession(db, { platform: "yahoo", sealed: sealSession(cookieState(5), KEY) });
    const down = input(db, connect, { notify: async () => { throw new Error("ntfy 503"); }, error: (l) => void errors.push(l) });
    expect(await cloudPass(down.i)).toMatchObject({ outcome: "login-page" });
    expect(errors.filter((e) => /push/.test(e))).toEqual([expect.stringMatching(/failed after 3 tries: ntfy 503/)]);
    await close();
  });

  it("a push that answers after its timeout is one inbox row, and is not sent again once it got through (audit BUG-105)", async () => {
    const { db, close } = await setup();
    const { connect } = fakeRemote(new Map([[weekUrl, renderTeamPage([], index, { login: true })]]));
    const saved = { token: process.env.SLACK_BOT_TOKEN, channel: process.env.SLACK_CHANNEL, ntfy: process.env.NTFY_ON };
    delete process.env.SLACK_BOT_TOKEN;
    delete process.env.SLACK_CHANNEL;
    process.env.NTFY_ON = "1";
    try {
      let sends = 0;
      // A push service slower than the timeout that still delivers (as a web push does: the abort never reaches it).
      const slow = (async () => {
        sends++;
        await new Promise((r) => setTimeout(r, 60));
        return new Response('{"ok":true}');
      }) as typeof fetch;
      const errors: string[] = [];
      const { i } = input(db, connect, {
        pushTimeoutMs: 20,
        pushRetryMs: 500,
        error: (l) => void errors.push(l),
        notify: async (title, body, _signal, about) =>
          void (await push(db, { leagueId: "hypeseason", group: about?.group ?? "warning", kind: about?.kind ?? "yahoo-cloud" }, { ntfy: { topic: "t", title, body } }, { fetch: slow, now: new Date("2026-11-05T22:00:00Z"), ...(about?.noticeId ? { noticeId: about.noticeId } : {}) })),
      });
      expect(await cloudPass(i)).toMatchObject({ outcome: "login-page" });
      const rows = await inboxNotices(db);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ kind: "yahoo-cloud-login-page", channels: ["ntfy"] });
      expect(rows[0]!.sentAt).toBeTruthy();
      expect(sends).toBe(1);
      expect(errors.filter((e) => /push/.test(e))).toEqual([]);
      // A push every channel refuses is still tried three times, on the one row.
      await saveExportedSession(db, { platform: "yahoo", sealed: sealSession(cookieState(5), KEY) });
      const refused = (async () => new Response("quota", { status: 429 })) as typeof fetch;
      const down = input(db, connect, {
        pushRetryMs: 0,
        error: (l) => void errors.push(l),
        notify: async (title, body, _signal, about) =>
          void (await push(db, { leagueId: "hypeseason", group: "warning", kind: "yahoo-cloud" }, { ntfy: { topic: "t", title, body } }, { fetch: refused, now: new Date("2026-11-05T22:00:00Z"), ...(about?.noticeId ? { noticeId: about.noticeId } : {}) })),
      });
      await cloudPass(down.i);
      expect(errors.filter((e) => /push/.test(e))).toEqual([expect.stringMatching(/failed after 3 tries/)]);
      expect(await inboxNotices(db)).toHaveLength(2);
    } finally {
      for (const [k, v] of [["SLACK_BOT_TOKEN", saved.token], ["SLACK_CHANNEL", saved.channel], ["NTFY_ON", saved.ntfy]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
    await close();
  });

  it("a cloud save the re-read cannot confirm: failed, unverified-write, and Kyle is pushed at once", async () => {
    const { db, close } = await setup({ submitted: true });
    const pages = new Map([[weekUrl, renderTeamPage(team6, index)]]);
    // The save "goes through" but the re-read shows Yahoo's error page.
    const { connect } = fakeRemote(pages, (p) => p.set(weekUrl, "<html>error</html>"), { status: new Map() });
    const { i, pushes } = input(db, connect, { mode: "run", week: 5 });
    const r = await cloudPass(i);
    expect(r).toMatchObject({ outcome: "signed-in", pass: { outcome: "done", report: { results: [{ outcome: "failed", note: expect.stringMatching(/^posted/) }] } } });
    expect((await db.select().from(exceptions)).map((e) => e.kind)).toEqual(["unverified-write"]);
    expect(pushes.map((p) => p.title)).toEqual(["Cloud browser: a save could not be confirmed"]);
    expect(pushes[0]!.body).toMatch(/Exceptions page/);
    await close();
  });

  it("a probe whose page load times out reports page-error, without failing the run", async () => {
    const { db, close } = await setup();
    const { connect } = fakeRemote(new Map([[teamPageUrl(ref, 6), renderTeamPage(team6, index)]]), undefined, { onLoad: async () => { throw new Error("page.goto: Timeout 15000ms exceeded."); } });
    expect(await cloudPass(input(db, connect, { mode: "probe", setting: "read" }).i)).toMatchObject({ outcome: "page-error", detail: /Timeout 15000ms/ });
    await close();
  });

  it("a cookie jar that lost Yahoo's sign-in cookie during a pass is never sealed over the stored session", async () => {
    const { db, close } = await setup({ submitted: true });
    const before = (await loadBrowserSession(db, "yahoo"))!.sealed;
    const { connect } = fakeRemote(new Map([[weekUrl, renderTeamPage(team6, index)]]), (p) => p.set(weekUrl, renderTeamPage(withSlots(team6, { [brissett.yahooId!]: "BN", [caleb.yahooId!]: "QB" }), index)), { signOutOnPost: true });
    expect(await cloudPass(input(db, connect, { mode: "run", week: 5 }).i)).toMatchObject({ outcome: "signed-in" });
    expect((await loadBrowserSession(db, "yahoo"))!.sealed).toBe(before);
    await close();
  });

  it("a probe while Browserless is down says browser-unavailable", async () => {
    const { db, close } = await setup();
    const { connect } = fakeRemote(new Map(), undefined, { down: true });
    expect(await cloudPass(input(db, connect, { mode: "probe", setting: "read" }).i)).toMatchObject({ outcome: "browser-unavailable", connections: 0 });
    expect((await loadBrowserSession(db, "yahoo"))!.lastCheck).toBe("browser-unavailable");
    await close();
  });

  it("Browserless down: the approved move stays queued, nothing posted, the session untouched, one push", async () => {
    const { db, close } = await setup({ submitted: true });
    const before = (await loadBrowserSession(db, "yahoo"))!.sealed;
    const { connect } = fakeRemote(new Map(), undefined, { down: true });
    const { i, pushes } = input(db, connect, { mode: "run", week: 5 });
    expect(await cloudPass(i)).toMatchObject({ outcome: "browser-unavailable", connections: 0 });
    expect(await cloudPass(i)).toMatchObject({ outcome: "browser-unavailable" });
    expect((await db.select().from(actions))[0]!.status).toBe("submitted");
    expect(await db.select().from(exceptions)).toEqual([]);
    expect(pushes.map((p) => p.title)).toEqual(["Cloud browser: Browserless is unavailable"]);
    expect((await loadBrowserSession(db, "yahoo"))!).toMatchObject({ sealed: before, lastCheck: "browser-unavailable" });
    await close();
  });

  it("a fresh export during a pass wins: the pass's cookies and result are not written over it", async () => {
    const { db, close } = await setup();
    const fresh = sealSession(cookieState(50), KEY);
    let exported = false;
    const { connect } = fakeRemote(new Map([[weekUrl, renderTeamPage(team6, index)]]), undefined, {
      onLoad: async () => {
        if (exported) return;
        exported = true;
        await saveExportedSession(db, { platform: "yahoo", sealed: fresh, now: new Date("2026-10-17T21:00:00Z") });
      },
    });
    expect(await cloudPass(input(db, connect).i)).toMatchObject({ outcome: "signed-in" });
    expect((await loadBrowserSession(db, "yahoo"))!).toMatchObject({ sealed: fresh, savedBy: "pc:export", lastCheck: null });
    await close();
  });

  it("a session sealed with another key is never used, and Kyle is told once", async () => {
    const { db, close } = await setup();
    const { connect, log } = fakeRemote(new Map());
    const { i, pushes } = input(db, connect, { sessionKey: "y".repeat(40) });
    expect(await cloudPass(i)).toMatchObject({ outcome: "bad-key", detail: /YAHOO_SESSION_KEY on Trigger.dev must match/ });
    expect(await cloudPass(i)).toMatchObject({ outcome: "bad-key" });
    expect(pushes).toHaveLength(1);
    expect((await loadBrowserSession(db, "yahoo"))!.lastCheck).toBe("bad-key");
    expect(log.connects).toBe(0);
    await close();
  });
});

describe("the Browserless token never reaches error text (audit S-05)", () => {
  it("is cut from a connect failure whatever the address's scheme", async () => {
    const { connectBrowserless } = await import("../src/lib/browserless");
    const { scrubBrowserlessToken } = await import("../src/lib/cloud-browser");
    const token = "s3cr3t/t0k+en";
    for (const url of ["https://production-sfo.browserless.io", "http://localhost:3000/chromium", "wss://production-sfo.browserless.io"]) {
      const err = await connectBrowserless({ url, token, connect: async (endpoint) => Promise.reject(new Error(`browserType.connectOverCDP: Unexpected status 401 when connecting to ${endpoint}\nCall log:\n  - <ws preparing> retrieving websocket url from ${endpoint}`)) }).catch((e: Error) => e);
      expect(err).toBeInstanceOf(Error);
      const text = `${(err as Error).message}\n${(err as Error).stack}`;
      expect(text, url).not.toContain(token);
      expect(text, url).not.toContain(encodeURIComponent(token));
      expect(text, url).toContain("token=[token]");
      expect(text).toContain("Unexpected status 401");
    }
    // Any token parameter goes, also one that is not the configured value; other text is left alone.
    expect(scrubBrowserlessToken("GET https://x.test/a?b=1&token=abc123&c=2 failed", undefined)).toBe("GET https://x.test/a?b=1&token=[token]&c=2 failed");
    expect(scrubBrowserlessToken("no secrets here", "tok")).toBe("no secrets here");
  });
});
