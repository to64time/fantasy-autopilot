/**
 * The cloud browser without Browserless: a fake remote browser serves the synthetic Yahoo pages, keeps every form post,
 * and hands out cookies whose value counts the page loads, so the tests can see which cookies were sealed back.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseScrape, rosterFromScrape, type ScrapeRow } from "@fa/connector-manual";
import { type BrowserTab, type SessionState, openSession, sealSession, teamPageUrl } from "@fa/connector-yahoo";
import { acquireLease, actions, browserSessions, exceptions, leagues, loadBrowserSession, recordIntent, saveExportedSession, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { fixtureCrosswalkPath, indexFromCrosswalkFile } from "@fa/players";
import { requireRuleset } from "@fa/rules";
import { renderTeamPage } from "../../../packages/connectors/yahoo/test/synthetic";
import { CloudSession, type RemoteBrowser, browserlessEndpoint, cloudMode, cloudPermits } from "../src/lib/cloud-browser";
import { type CloudPassInput, cloudPass } from "../src/lib/yahoo-cloud";

const root = new URL("../../../", import.meta.url).pathname;
const ruleset = requireRuleset(JSON.parse(readFileSync(`${root}leagues/hypeseason/ruleset.v1.json`, "utf8")));
const index = indexFromCrosswalkFile(fixtureCrosswalkPath(2026));
const scrape = parseScrape(readFileSync(`${root}fixtures/hypeseason/scrape-2026-w05.txt`, "utf8")).rows;
const team6 = scrape.filter((r) => r.team === 6);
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
function fakeRemote(pages: Map<string, string>, onPost?: (pages: Map<string, string>) => void) {
  const log = { connects: 0, contexts: [] as SessionState[], posts: [] as string[], userAgents: [] as Array<string | undefined> };
  const connect = async (): Promise<RemoteBrowser> => {
    log.connects++;
    return {
      close: async () => undefined,
      newContext: async ({ storageState, userAgent }) => {
        log.contexts.push(storageState);
        log.userAgents.push(userAgent);
        let loads = loadsIn(storageState);
        let at = "about:blank";
        const tab: BrowserTab = {
          goto: async (url) => {
            at = url;
            loads++;
            return { status: () => (pages.has(url) ? 200 : 404) };
          },
          content: async () => pages.get(at) ?? "",
          url: () => at,
          evaluate: async (_fn, [u]) => {
            log.posts.push(u);
            onPost?.(pages);
            return { status: 200, url: u, html: "<html>saved</html>" };
          },
        };
        return { newPage: async () => tab, storageState: async () => cookieState(loads) };
      },
    };
  };
  return { connect, log };
}

async function setup(opts: { session?: boolean; submitted?: boolean } = {}) {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo", platformLeagueId: "751011", platformTeamId: "6", settings: { automation: { set_lineup: "recommend" } } });
  if (opts.session !== false) await saveExportedSession(h.db, { platform: "yahoo", sealed: sealSession(cookieState(0), KEY), userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/141", now: new Date("2026-10-17T20:00:00Z") });
  if (opts.submitted) {
    const r = await recordIntent(h.db, { leagueId: "hypeseason", period: { season: 2026, week: 5 }, type: "set_lineup", payload: { lineup: swapped }, actor: "planner" });
    await transition(h.db, { actionId: r.action.id, from: "proposed", to: "submitted", actor: "kyle:link" });
  }
  return h;
}

function input(db: CloudPassInput["db"], connect: CloudPassInput["connect"], over: Partial<CloudPassInput> = {}) {
  const pushes: Array<{ title: string; body: string }> = [];
  const i: CloudPassInput = {
    db, leagueId: "hypeseason", mode: "read", week: 5, setting: "run", sessionKey: KEY, connect, holder: "cloud:run_1", season: 2026, ruleset, index, teams: [6],
    notify: async (title, body) => void pushes.push({ title, body }), log: () => undefined, error: () => undefined, politeDelayMs: 0, ...over,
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
    expect(loadsIn(await s.close())).toBe(2);
    expect(s.connections).toBe(2);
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
    const r = await cloudPass(input(db, connect, { mode: "run", week: 5 }).i);
    expect(r).toMatchObject({ outcome: "signed-in", pass: { outcome: "done", imported: 2, report: { results: [{ outcome: "confirmed" }] } } });
    expect(log.posts).toHaveLength(1);
    const [row] = await db.select().from(actions);
    expect(row!.status).toBe("confirmed");
    await close();
  });

  it("run while Kyle's PC holds the lease: no connection to Browserless at all", async () => {
    const { db, close } = await setup({ submitted: true });
    await acquireLease(db, "hypeseason", "pc:host:1");
    const { connect, log } = fakeRemote(new Map([[weekUrl, renderTeamPage(team6, index)]]));
    const r = await cloudPass(input(db, connect, { mode: "run", week: 5 }).i);
    expect(r).toMatchObject({ outcome: "signed-in", connections: 0, pass: { outcome: "busy", holder: "pc:host:1" } });
    expect(log.connects).toBe(0);
    expect((await db.select().from(actions))[0]!.status).toBe("submitted");
    await close();
  });

  it("a sign-in page: exception, push to Kyle, the refused cookies not saved, and no further pass until a fresh export", async () => {
    const { db, close } = await setup();
    const before = (await loadBrowserSession(db, "yahoo"))!.sealed;
    const { connect, log } = fakeRemote(new Map([[weekUrl, renderTeamPage([], index, { login: true })]]));
    const { i, pushes } = input(db, connect);
    expect(await cloudPass(i)).toMatchObject({ outcome: "login-required" });
    expect((await db.select().from(exceptions)).map((e) => e.kind)).toEqual(["login-challenge"]);
    expect(pushes.map((p) => p.title)).toEqual(["Yahoo wants you to sign in again"]);
    expect(pushes[0]!.body).toMatch(/export-session/);
    const row = (await loadBrowserSession(db, "yahoo"))!;
    expect(row).toMatchObject({ sealed: before, lastCheck: "login-page" });
    expect(await cloudPass(i)).toMatchObject({ outcome: "skipped", reason: /waiting for a fresh export-session/ });
    expect(log.connects).toBe(1);
    // Kyle exports again: the next pass runs.
    await saveExportedSession(db, { platform: "yahoo", sealed: sealSession(cookieState(5), KEY) });
    expect((await db.select().from(browserSessions))[0]!.lastCheck).toBeNull();
    await close();
  });

  it("a session sealed with another key is never used, and Kyle is told why", async () => {
    const { db, close } = await setup();
    const { connect, log } = fakeRemote(new Map());
    const { i, pushes } = input(db, connect, { sessionKey: "y".repeat(40) });
    expect(await cloudPass(i)).toMatchObject({ outcome: "skipped", reason: /YAHOO_SESSION_KEY on Trigger.dev must match/ });
    expect(pushes).toHaveLength(1);
    expect(log.connects).toBe(0);
    await close();
  });
});
