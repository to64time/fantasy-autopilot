import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseScrape, rosterFromScrape, type ScrapeRow } from "@fa/connector-manual";
import { acquireLease, actions, exceptions, executorLeases, leagues, recordIntent, snapshots, transition } from "@fa/db";
import { ProviderUnavailableError } from "../src/index";
import { openMemoryDb } from "@fa/db/testing";
import { fixtureCrosswalkPath, indexFromCrosswalkFile } from "@fa/players";
import { requireRuleset } from "@fa/rules";
import { type PassContext, RecordedBrowser, readPass, runPass, teamPageUrl } from "../src/index";
import { renderTeamPage } from "./synthetic";

const root = new URL("../../../../", import.meta.url).pathname;
const ruleset = requireRuleset(JSON.parse(readFileSync(`${root}leagues/hypeseason/ruleset.v1.json`, "utf8")));
const index = indexFromCrosswalkFile(fixtureCrosswalkPath(2026));
const scrape = parseScrape(readFileSync(`${root}fixtures/hypeseason/scrape-2026-w05.txt`, "utf8")).rows;
const team6 = scrape.filter((r) => r.team === 6);
const ref = { leagueId: "751011", team: 6 };
const period = { season: 2026, week: 5 };
const url = teamPageUrl(ref, 6, 5);
const current = rosterFromScrape({ leagueId: "hypeseason", season: 2026, team: 6, rows: scrape, ruleset, index });
const brissett = current.players.find((p) => p.name === "Jacoby Brissett")!;
const caleb = current.players.find((p) => p.name === "Caleb Williams")!;
const swapped = current.lineup.map((a) => (a.playerId === brissett.id ? { ...a, slot: "BN" } : a.playerId === caleb.id ? { ...a, slot: "QB" } : a));

function withSlots(rows: ScrapeRow[], changes: Record<string, string>): ScrapeRow[] {
  return rows.map((r) => (changes[r.yahooId] ? { ...r, slot: changes[r.yahooId]! } : r));
}

async function setup() {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo", platformLeagueId: "751011", platformTeamId: "6", settings: { automation: { set_lineup: "recommend" } } });
  const r = await recordIntent(h.db, { leagueId: "hypeseason", period, type: "set_lineup", payload: { lineup: swapped }, actor: "planner" });
  await transition(h.db, { actionId: r.action.id, from: "proposed", to: "submitted", actor: "kyle:link" });
  return h;
}

function ctx(db: PassContext["db"], browser: PassContext["browser"], holder: string, lines: string[] = []): PassContext {
  return { db, browser, leagueId: "hypeseason", ref, season: 2026, ruleset, index, teams: [6], holder, log: (l) => lines.push(l), error: (l) => lines.push(l) };
}

const browserThatSaves = () =>
  new RecordedBrowser({ [url]: renderTeamPage(team6, index) }, (_u, _b, pages) => {
    pages.set(url, renderTeamPage(withSlots(team6, { [brissett.yahooId!]: "BN", [caleb.yahooId!]: "QB" }), index));
  });

describe("executor pass (PC and cloud)", () => {
  it("runs the approved move under the lease, re-reads the rosters after the confirmed save, and gives the lease back", async () => {
    const { db, close } = await setup();
    const browser = browserThatSaves();
    const r = await runPass(ctx(db, browser, "cloud:run_1"), { week: 5 });
    expect(r).toMatchObject({ outcome: "done", imported: 1, report: { results: [{ outcome: "confirmed" }] } });
    expect(browser.posts).toHaveLength(1);
    expect((await db.select().from(actions))[0]!.status).toBe("confirmed");
    expect((await db.select().from(snapshots)).filter((s) => s.kind === "roster-import")).toHaveLength(1);
    expect((await acquireLease(db, "hypeseason", "pc:host:1")).ok).toBe(true);
    await close();
  });

  it("does nothing while the other executor holds the lease: no page load, no post, the move stays approved", async () => {
    const { db, close } = await setup();
    await acquireLease(db, "hypeseason", "pc:host:1");
    const browser = browserThatSaves();
    const lines: string[] = [];
    const r = await runPass(ctx(db, browser, "cloud:run_1", lines), { week: 5, reimportHours: 6 });
    expect(r).toMatchObject({ outcome: "busy", holder: "pc:host:1" });
    expect(browser.posts).toEqual([]);
    expect((await db.select().from(actions))[0]!.status).toBe("submitted");
    expect(lines.join("\n")).toMatch(/another executor \(pc:host:1\) holds the lease/);
    expect(await readPass(ctx(db, browser, "cloud:run_1"), 5)).toMatchObject({ outcome: "busy" });
    expect(await db.select().from(snapshots)).toEqual([]);
    await close();
  });

  it("stops before the post when the lease was lost mid-pass", async () => {
    const { db, close } = await setup();
    const browser = browserThatSaves();
    // The re-import runs first; then another holder takes the lease over, as after an expiry.
    const steal = new RecordedBrowser({ [url]: renderTeamPage(team6, index) });
    const stealing: PassContext["browser"] = {
      get: async (u) => {
        const page = await steal.get(u);
        await db.update(executorLeases).set({ holder: "pc:host:1", expiresAt: new Date(Date.now() + 60_000) });
        return page;
      },
      post: (u, b) => browser.post(u, b),
    };
    const lines: string[] = [];
    expect(await runPass(ctx(db, stealing, "cloud:run_1", lines), { week: 5, reimportHours: 6 })).toMatchObject({ outcome: "busy", holder: "pc:host:1" });
    expect(lines.join("\n")).toMatch(/lease for hypeseason lost to pc:host:1/);
    expect(browser.posts).toEqual([]);
    expect((await db.select().from(actions))[0]!.status).toBe("submitted");
    await close();
  });

  it("turns a Yahoo sign-in page into a login-challenge exception and releases the lease", async () => {
    const { db, close } = await setup();
    const browser = new RecordedBrowser({ [url]: renderTeamPage([], index, { login: true }) });
    const r = await readPass(ctx(db, browser, "cloud:run_1"), 5);
    expect(r).toMatchObject({ outcome: "login-required", message: expect.stringMatching(/login/) });
    expect((await db.select().from(exceptions)).map((e) => e.kind)).toEqual(["login-challenge"]);
    expect((await acquireLease(db, "hypeseason", "pc:host:1")).ok).toBe(true);
    await close();
  });

  it("a sign-in page before the save: nothing posted, the move stays approved, and only the PC opens the league exception", async () => {
    for (const loginBlocks of [true, false]) {
      const { db, close } = await setup();
      const browser = new RecordedBrowser({ [url]: renderTeamPage([], index, { login: true }) });
      const r = await runPass({ ...ctx(db, browser, "pc:host:1"), loginBlocks }, { week: 5 });
      expect(r).toMatchObject({ outcome: "login-required" });
      expect(browser.posts).toEqual([]);
      expect((await db.select().from(actions))[0]!.status).toBe("submitted");
      expect((await db.select().from(exceptions)).map((e) => e.kind)).toEqual(loginBlocks ? ["login-challenge"] : []);
      await close();
    }
  });

  it("a browser that cannot be reached stops the pass before the move: approval kept, nothing posted, no exception", async () => {
    const { db, close } = await setup();
    const browser = browserThatSaves();
    const r = await runPass({ ...ctx(db, browser, "cloud:run_1"), ready: async () => { throw new ProviderUnavailableError("Browserless said 429"); } }, { week: 5 });
    expect(r).toMatchObject({ outcome: "unavailable", message: "Browserless said 429" });
    expect(browser.posts).toEqual([]);
    expect((await db.select().from(actions))[0]!.status).toBe("submitted");
    expect(await db.select().from(exceptions)).toEqual([]);
    expect((await acquireLease(db, "hypeseason", "pc:host:1")).ok).toBe(true);
    await close();
  });

  it("a move another executor finished after the queue was read is not run", async () => {
    const { db, close } = await setup();
    const browser = browserThatSaves();
    const [row] = await db.select().from(actions);
    const r = await runPass({ ...ctx(db, browser, "pc:host:1"), ready: async () => void (await transition(db, { actionId: row!.id, from: "submitted", to: "failed", actor: "executor:yahoo-cloud" })) }, { week: 5 });
    expect(r).toMatchObject({ outcome: "done", report: { results: [{ outcome: "skipped", note: expect.stringMatching(/no longer approved \(now failed\)/) }] } });
    expect(browser.posts).toEqual([]);
    await close();
  });

  it("a signed-in Yahoo error page (top bar with login.yahoo.com links, no roster) fails that move without a sign-in exception", async () => {
    const { db, close } = await setup();
    const topBarOnly = `<html><body><div id="ybar"><a href="https://login.yahoo.com/account/personalinfo">Account</a><a href="https://login.yahoo.com/?logout=1">Sign out</a></div><div class="error">Something went wrong.</div></body></html>`;
    const browser = new RecordedBrowser({ [url]: topBarOnly });
    const r = await runPass(ctx(db, browser, "pc:host:1"), { week: 5 });
    expect(r).toMatchObject({ outcome: "done", report: { results: [{ outcome: "failed", note: expect.stringMatching(/not a team page/) }] } });
    expect(browser.posts).toEqual([]);
    expect(await db.select().from(exceptions)).toEqual([]);
    await close();
  });
});
