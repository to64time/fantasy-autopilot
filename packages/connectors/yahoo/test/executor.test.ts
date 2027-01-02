import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { parseScrape, rosterFromScrape, type ScrapeRow } from "@fa/connector-manual";
import { acquireLease, actionEvents, actions, exceptions, executorLeases, history, leagues, pause, raiseException, recordIntent, snapshots, transition } from "@fa/db";
import { ProviderUnavailableError } from "../src/index";
import { openMemoryDb } from "@fa/db/testing";
import { fixtureCrosswalkPath, indexFromCrosswalkFile } from "@fa/players";
import { requireRuleset } from "@fa/rules";
import { HOLD_RETRY_MS, type PassContext, holdState, RecordedBrowser, SAVE_GRACE_MS, readPass, runPass, teamPageUrl } from "../src/index";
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

  it("a read pass leaves the lease's last pass time to the passes that run the moves (audit BUG-049)", async () => {
    const { db, close } = await setup();
    const browser = browserThatSaves();
    expect(await readPass(ctx(db, browser, "cloud:run_1"), 5)).toMatchObject({ outcome: "done" });
    // The approved move is still waiting: the PC's quick wake must still see it as approved after the latest pass.
    expect((await db.select().from(executorLeases))[0]).toMatchObject({ holder: "cloud:run_1", lastPassAt: null });
    expect(await runPass(ctx(db, browser, "pc:host:1"), { week: 5 })).toMatchObject({ outcome: "done" });
    expect((await db.select().from(executorLeases))[0]!.lastPassAt).toBeInstanceOf(Date);
    await close();
  });

  it("a league paused as a whole reads no Yahoo page: no re-import, no sign-in check; its approved move waits (the offseason switch)", async () => {
    const { db, close } = await setup();
    await pause(db, { leagueId: "hypeseason", reason: "offseason", createdBy: "kyle:site" });
    await raiseException(db, { leagueId: "hypeseason", kind: "login-challenge", message: "Yahoo asked for a login" });
    const gets: string[] = [];
    const inner = browserThatSaves();
    const browser: PassContext["browser"] = { get: async (u) => (gets.push(u), inner.get(u)), post: (u, b) => inner.post(u, b) };
    const lines: string[] = [];
    const r = await runPass(ctx(db, browser, "pc:host:1", lines), { week: 5, reimportHours: 6 });
    expect(r).toMatchObject({ outcome: "done", imported: 0 });
    expect(gets).toEqual([]);
    expect(inner.posts).toEqual([]);
    expect((await db.select().from(actions))[0]!.status).toBe("submitted");
    expect((await db.select().from(snapshots)).filter((s) => s.kind === "roster-import")).toEqual([]);
    expect(lines.join("\n")).toMatch(/the league is paused \(offseason\): no Yahoo page read/);
    await close();
  });

  it("a new season with no plan yet re-imports the schedule's upcoming week by itself (audit BUG-067); paused, it asks nothing", async () => {
    const { db, close } = await setup();
    const asked: string[] = [];
    const scheduleWeek = async () => (asked.push("week"), 5);
    // As before: no plan of the season and no schedule to ask, no week, so no re-import.
    const before = await runPass(ctx(db, browserThatSaves(), "pc:host:1"), { reimportHours: 6 });
    expect(before).toMatchObject({ outcome: "done", imported: 0 });
    expect((await db.select().from(snapshots)).filter((x) => x.kind === "roster-import")).toHaveLength(0);
    // With the schedule's week: week 5's pages are read, the move runs, and its re-read after the save uses week 5 too.
    const lines: string[] = [];
    const r = await runPass({ ...ctx(db, browserThatSaves(), "pc:host:1", lines), scheduleWeek }, { reimportHours: 6 });
    expect(r).toMatchObject({ outcome: "done" });
    expect(asked).toEqual(["week"]);
    expect(lines.some((l) => /re-importing rosters for week 5: latest import none/.test(l))).toBe(true);
    expect((await db.select().from(snapshots)).filter((x) => x.kind === "roster-import").map((x) => x.periodKey)).toContain("2026-w05");
    // A schedule that cannot be read: said, and the pass goes on with no week.
    const failing = await runPass({ ...ctx(db, browserThatSaves(), "pc:host:1", lines), scheduleWeek: async () => { throw new Error("HTTP 503"); } }, { reimportHours: 6 });
    expect(failing.outcome).toBe("done");
    expect(lines.some((l) => /no plan of the 2026 season yet, and the schedule's week was not read: HTTP 503/.test(l))).toBe(true);
    // Paused as a whole (the offseason): the schedule is not asked.
    await pause(db, { leagueId: "hypeseason", reason: "offseason", createdBy: "kyle:site" });
    await runPass({ ...ctx(db, browserThatSaves(), "pc:host:1"), scheduleWeek }, { reimportHours: 6 });
    expect(asked).toEqual(["week"]);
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

  it("the running PC loop clears the sign-in exception once Yahoo shows the team page signed in again, and runs the waiting move in the same pass (audit R-24)", async () => {
    const { db, close } = await setup();
    // The sign-in page first: the exception opens and the move waits.
    const signedOut = new RecordedBrowser({ [url]: renderTeamPage([], index, { login: true }) });
    expect(await runPass(ctx(db, signedOut, "pc:host:1"), { week: 5 })).toMatchObject({ outcome: "login-required" });
    expect((await db.select().from(exceptions)).map((e) => ({ kind: e.kind, status: e.status }))).toEqual([{ kind: "login-challenge", status: "open" }]);
    // Still signed out on the next pass: one page load, nothing posted, the exception stays open.
    const again = new RecordedBrowser({ [url]: renderTeamPage([], index, { login: true }), [teamPageUrl(ref, 6)]: renderTeamPage([], index, { login: true }) });
    expect(await runPass(ctx(db, again, "pc:host:1"), { week: 5 })).toMatchObject({ outcome: "login-required" });
    expect(again.posts).toEqual([]);
    expect((await db.select().from(exceptions)).map((e) => e.status)).toEqual(["open"]);
    // The cloud never clears the PC's exception (its own sign-in state is its session's): the move stays blocked.
    const cloud = browserThatSaves();
    const blocked = await runPass({ ...ctx(db, cloud, "cloud:run_1"), loginBlocks: false }, { week: 5 });
    expect(blocked).toMatchObject({ outcome: "done", report: { results: [{ outcome: "skipped", note: expect.stringMatching(/login-challenge/) }] } });
    expect(cloud.posts).toEqual([]);
    // Kyle signed in again in the loop's own window: the next PC pass sees the team page, resolves it, and saves.
    const back = new RecordedBrowser({ [url]: renderTeamPage(team6, index), [teamPageUrl(ref, 6)]: renderTeamPage(team6, index) }, (_u, _b, pages) => {
      pages.set(url, renderTeamPage(withSlots(team6, { [brissett.yahooId!]: "BN", [caleb.yahooId!]: "QB" }), index));
    });
    const lines: string[] = [];
    const r = await runPass(ctx(db, back, "pc:host:1", lines), { week: 5 });
    expect(r).toMatchObject({ outcome: "done", report: { results: [{ outcome: "confirmed" }] } });
    expect((await db.select().from(exceptions)).map((e) => ({ status: e.status, resolution: e.resolution }))).toEqual([{ status: "resolved", resolution: expect.stringMatching(/signed in again/) }]);
    expect(lines.join("\n")).toMatch(/resolved 1 sign-in exception/);
    expect((await db.select().from(actions))[0]!.status).toBe("confirmed");
    await close();
  });

  it("a successful roster read on the PC clears the sign-in exception too (audit R-24)", async () => {
    const { db, close } = await setup();
    await raiseException(db, { leagueId: "hypeseason", kind: "login-challenge", message: "Yahoo asked to sign in" });
    expect(await readPass(ctx(db, browserThatSaves(), "pc:host:1"), 5)).toMatchObject({ outcome: "done" });
    expect((await db.select().from(exceptions)).map((e) => e.status)).toEqual(["resolved"]);
    await close();
  });

  it("after a confirmed lineup save the pass reads my team's page again, not every team's (audit O-07)", async () => {
    const { db, close } = await setup();
    const teams = [...new Set(scrape.map((r) => r.team))].sort((a, b) => a - b);
    const all = (rows: ScrapeRow[]) => Object.fromEntries(teams.map((t) => [teamPageUrl(ref, t, 5), renderTeamPage(rows.filter((r) => r.team === t), index)]));
    const browser = new RecordedBrowser(all(scrape), (_u, _b, pages) => {
      pages.set(url, renderTeamPage(withSlots(team6, { [brissett.yahooId!]: "BN", [caleb.yahooId!]: "QB" }), index));
    });
    const loads: string[] = [];
    const get = browser.get.bind(browser);
    browser.get = async (u) => (loads.push(u), get(u));
    // A full import of the week first (the loop's own read), then the save.
    expect(await readPass({ ...ctx(db, browser, "pc:host:1"), teams }, 5)).toMatchObject({ outcome: "done" });
    expect(loads).toHaveLength(12);
    loads.length = 0;
    const lines: string[] = [];
    const r = await runPass({ ...ctx(db, browser, "pc:host:1", lines), teams }, { week: 5 });
    expect(r).toMatchObject({ outcome: "done", imported: 1, report: { results: [{ type: "set_lineup", outcome: "confirmed" }] } });
    // The save's own read and re-read of my page, then one more for the import: no other team's page.
    expect(new Set(loads)).toEqual(new Set([url]));
    expect(lines.join("\n")).toMatch(/imported 12 rosters \(my team's page read again, 11 carried over from the last import\)/);
    const imports = (await db.select().from(snapshots)).filter((x) => x.kind === "roster-import").sort((a, b) => new Date(a.fetchedAt).getTime() - new Date(b.fetchedAt).getTime());
    expect(imports).toHaveLength(2);
    expect(Object.keys((imports[1]!.payload as { rosters: Record<string, unknown> }).rosters)).toHaveLength(12);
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

  it("a signed-in Yahoo error page (top bar with login.yahoo.com links, no roster) holds that move: still approved, no sign-in exception", async () => {
    const { db, close } = await setup();
    const topBarOnly = `<html><body><div id="ybar"><a href="https://login.yahoo.com/account/personalinfo">Account</a><a href="https://login.yahoo.com/?logout=1">Sign out</a></div><div class="error">Something went wrong.</div></body></html>`;
    const browser = new RecordedBrowser({ [url]: topBarOnly });
    const r = await runPass(ctx(db, browser, "pc:host:1"), { week: 5 });
    expect(r).toMatchObject({ outcome: "done", report: { results: [{ outcome: "held", note: expect.stringMatching(/still approved: not a team page/) }] } });
    expect(browser.posts).toEqual([]);
    expect((await db.select().from(actions))[0]!.status).toBe("submitted");
    expect(await db.select().from(exceptions)).toEqual([]);
    // The hold is in the ledger; Yahoo shows the page again: the next pass after the retry wait runs the move.
    expect((await history(db, (await db.select().from(actions))[0]!.id)).map((e) => e.note)).toContainEqual(expect.stringMatching(/^held: not a team page/));
    const next = browserThatSaves();
    expect(await runPass(ctx(db, next, "pc:host:1"), { week: 5, now: new Date(Date.now() + HOLD_RETRY_MS + 1_000) })).toMatchObject({ outcome: "done", report: { results: [{ outcome: "confirmed" }] } });
    await close();
  });

  it("a held move is tried again no sooner than 10 minutes later, and fails, nothing sent, after three tries over an hour", async () => {
    const { db, close } = await setup();
    const t0 = Date.now();
    const at = (min: number) => new Date(t0 + min * 60_000);
    const errorPage = () => new RecordedBrowser({ [url]: "<html><body>Something went wrong.</body></html>" });
    expect(await runPass(ctx(db, errorPage(), "pc:host:1"), { week: 5, now: at(0) })).toMatchObject({ report: { results: [{ outcome: "held" }] } });
    // Five minutes later (the PC loop's next pass): not tried, no page loaded.
    const quiet = errorPage();
    const get = quiet.get.bind(quiet);
    let loads = 0;
    quiet.get = async (u) => (loads++, get(u));
    expect(await runPass(ctx(db, quiet, "pc:host:1"), { week: 5, now: at(5) })).toMatchObject({ report: { results: [{ outcome: "skipped", note: expect.stringMatching(/^held .*next try after \w{3} \d+, \d+:\d\d [AP]M P[SD]T$/) }] } });
    expect(loads).toBe(0);
    // Tried again after the wait: held twice more.
    for (const min of [11, 22]) expect(await runPass(ctx(db, errorPage(), "pc:host:1"), { week: 5, now: at(min) })).toMatchObject({ report: { results: [{ outcome: "held" }] } });
    // An hour after the first hold, with three tries: failed with what happened, nothing posted, no exception.
    const late = errorPage();
    const r = await runPass(ctx(db, late, "pc:host:1"), { week: 5, now: at(61) });
    expect(r).toMatchObject({ report: { results: [{ outcome: "failed", note: expect.stringMatching(/^held for over an hour: Yahoo would not show a page this move needs \(3 tries; last: held: not a team page/) }] } });
    expect(late.posts).toEqual([]);
    expect((await db.select().from(actions))[0]!.status).toBe("failed");
    expect(await db.select().from(exceptions)).toEqual([]);
    await close();
  });

  it("the hold limit counts from the first hold, the next try from the last", async () => {
    const { db, close } = await setup();
    const [a] = await db.select().from(actions);
    const t0 = Date.UTC(2026, 9, 18, 16, 0);
    const at = (min: number) => new Date(t0 + min * 60_000);
    // Holds written by passes at :00, :11 and :22 (the database stamps each note; here the stamps are set).
    for (const min of [0, 11, 22]) {
      await db.insert(actionEvents).values({ id: randomUUID(), actionId: a!.id, fromStatus: "submitted", toStatus: "submitted", actor: "executor:yahoo", note: `held: try at :${min}`, data: { held: true }, at: at(min) });
    }
    expect(await holdState(db, a!.id, at(30))).toMatchObject({ holds: 3, retryAt: at(32), overLimit: false });
    // 61 minutes after the first hold, 39 after the last: over the limit.
    expect(await holdState(db, a!.id, at(61))).toEqual({ holds: 3, lastHoldAt: at(22), lastNote: "held: try at :22", retryAt: undefined, overLimit: true });
    await close();
  });

  it("a move held once and then left alone for hours (blocked, paused) is tried again, not failed untried", async () => {
    const { db, close } = await setup();
    const t0 = Date.now();
    const errorPage = () => new RecordedBrowser({ [url]: "<html><body>Something went wrong.</body></html>" });
    await runPass(ctx(db, errorPage(), "pc:host:1"), { week: 5, now: new Date(t0) });
    const later = browserThatSaves();
    expect(await runPass(ctx(db, later, "pc:host:1"), { week: 5, now: new Date(t0 + 3 * 3_600_000) })).toMatchObject({ report: { results: [{ outcome: "confirmed" }] } });
    await close();
  });

  it("a lineup approved after two stuck pickups goes first on the next pass, instead of waiting out their hour", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo", platformLeagueId: "751011", platformTeamId: "6", settings: { automation: { set_lineup: "recommend", add: "recommend" } } });
    const fa = index.all().filter((p) => p.position === "WR" && p.yahooId && p.team && !scrape.some((r) => r.yahooId === p.yahooId));
    for (const p of fa.slice(0, 2)) {
      const pick = await recordIntent(db, { leagueId: "hypeseason", period, type: "add", payload: { add: p.id, drop: null }, actor: "planner" });
      await transition(db, { actionId: pick.action.id, from: "proposed", to: "submitted", actor: "kyle:link" });
      await new Promise((r) => setTimeout(r, 5));
    }
    const lineup = await recordIntent(db, { leagueId: "hypeseason", period, type: "set_lineup", payload: { lineup: swapped }, actor: "planner" });
    await transition(db, { actionId: lineup.action.id, from: "proposed", to: "submitted", actor: "kyle:link" });
    // The players list answers 503 (the pickups are held); the team page is fine.
    const playersDown = () => {
      const b = browserThatSaves();
      const get = b.get.bind(b);
      b.get = async (u) => (/\/players\?/.test(u) ? { html: "<html>503</html>", finalUrl: u, status: 503, fetchedAt: new Date() } : get(u));
      return b;
    };
    const t0 = Date.now();
    // The pickups were approved first: on the first pass both are held and the lineup is not tried.
    expect(await runPass(ctx(db, playersDown(), "cloud:run_1"), { week: 5, now: new Date(t0) })).toMatchObject({ report: { results: [{ outcome: "held" }, { outcome: "held" }, { type: "set_lineup", outcome: "skipped" }] } });
    // The next pass, inside the pickups' retry wait: the lineup, never held, runs.
    expect(await runPass(ctx(db, playersDown(), "cloud:run_1"), { week: 5, now: new Date(t0 + 60_000) })).toMatchObject({ report: { results: [{ type: "set_lineup", outcome: "confirmed" }, { outcome: "skipped" }, { outcome: "skipped" }] } });
    await close();
  });

  it("an unexpected error before anything was saved holds that move; the moves behind it still run", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo", platformLeagueId: "751011", platformTeamId: "6", settings: { automation: { set_lineup: "recommend", add: "recommend" } } });
    const fa = index.all().find((p) => p.position === "WR" && p.yahooId && p.team && !scrape.some((r) => r.yahooId === p.yahooId))!;
    const pick = await recordIntent(db, { leagueId: "hypeseason", period, type: "add", payload: { add: fa.id, drop: null }, actor: "planner" });
    await transition(db, { actionId: pick.action.id, from: "proposed", to: "submitted", actor: "kyle:link" });
    await new Promise((r) => setTimeout(r, 5));
    const lineup = await recordIntent(db, { leagueId: "hypeseason", period, type: "set_lineup", payload: { lineup: swapped }, actor: "planner" });
    await transition(db, { actionId: lineup.action.id, from: "proposed", to: "submitted", actor: "kyle:link" });
    const browser = browserThatSaves();
    const get = browser.get.bind(browser);
    // The players list is a page no parser expected: reading it throws.
    browser.get = async (u) => {
      if (!/\/players\?/.test(u)) return get(u);
      return { finalUrl: u, status: 200, fetchedAt: new Date(), get html(): string { throw new TypeError("Cannot read properties of undefined (reading 'rows')"); } };
    };
    const r = await runPass(ctx(db, browser, "pc:host:1"), { week: 5 });
    expect(r).toMatchObject({ outcome: "done", report: { results: [{ type: "add", outcome: "held", note: expect.stringMatching(/unexpected error before anything was saved: Cannot read properties/) }, { type: "set_lineup", outcome: "confirmed" }] } });
    expect(new Map((await db.select().from(actions)).map((a) => [a.id, a.status])).get(pick.action.id)).toBe("submitted");
    expect(browser.posts).toHaveLength(1);
    await close();
  });

  it("a lease lost before a move is failed for its hour: the failure is not written, the move stays as it is", async () => {
    const { db, close } = await setup();
    const t0 = Date.now();
    const errorPage = () => new RecordedBrowser({ [url]: "<html><body>Something went wrong.</body></html>" });
    for (const min of [0, 11, 22]) await runPass(ctx(db, errorPage(), "pc:host:1"), { week: 5, now: new Date(t0 + min * 60_000) });
    // The re-import's page load stands in for a pass that stalled while the cloud took the lease over.
    const stalls = errorPage();
    const get = stalls.get.bind(stalls);
    stalls.get = async (u) => {
      await db.update(executorLeases).set({ holder: "cloud:run_9", expiresAt: new Date(Date.now() + 600_000) });
      return get(u);
    };
    expect(await runPass(ctx(db, stalls, "pc:host:1"), { week: 5, reimportHours: 6, now: new Date(t0 + 61 * 60_000) })).toMatchObject({ outcome: "busy", holder: "cloud:run_9" });
    expect((await db.select().from(actions))[0]!.status).toBe("submitted");
    await close();
  });

  it("after two moves held in a row, the rest of the pass waits instead of loading more pages", async () => {
    const { db, close } = await setup();
    const fa = index.all().filter((p) => p.position === "WR" && p.yahooId && p.team && !scrape.some((r) => r.yahooId === p.yahooId));
    await db.update(leagues).set({ settings: { automation: { set_lineup: "recommend", add: "recommend" } } });
    for (const p of fa.slice(0, 2)) {
      await new Promise((r) => setTimeout(r, 5));
      const pick = await recordIntent(db, { leagueId: "hypeseason", period, type: "add", payload: { add: p.id, drop: null }, actor: "planner" });
      await transition(db, { actionId: pick.action.id, from: "proposed", to: "submitted", actor: "kyle:link" });
    }
    let loads = 0;
    const blocked: PassContext["browser"] = { get: async (u) => (loads++, { html: "<html>error 999</html>", finalUrl: u, status: 999, fetchedAt: new Date() }), post: async () => { throw new Error("no post expected"); } };
    const r = await runPass(ctx(db, blocked, "cloud:run_1"), { week: 5 });
    expect(r).toMatchObject({ report: { results: [{ outcome: "held" }, { outcome: "held" }, { outcome: "skipped", note: expect.stringMatching(/^not tried: Yahoo would not show pages to the last two moves/) }] } });
    expect(loads).toBe(2);
    await close();
  });

  it("two holds with a move that ran between them are not 'in a row': the moves after them still run", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo", platformLeagueId: "751011", platformTeamId: "6", settings: { automation: { set_lineup: "recommend", add: "recommend" } } });
    const fa = index.all().filter((p) => p.position === "WR" && p.yahooId && p.team && !scrape.some((r) => r.yahooId === p.yahooId));
    // Approved in this order: a pickup, the lineup, another pickup, a third pickup (one lineup only: within a week the
    // newest approved lineup closes the older ones, audit BUG-001).
    const moves = [
      { type: "add" as const, payload: { add: fa[0]!.id, drop: null } },
      { type: "set_lineup" as const, payload: { lineup: swapped } },
      { type: "add" as const, payload: { add: fa[1]!.id, drop: null } },
      { type: "add" as const, payload: { add: fa[2]!.id, drop: null } },
    ];
    for (const m of moves) {
      const r = await recordIntent(db, { leagueId: "hypeseason", period, actor: "planner", ...m });
      await transition(db, { actionId: r.action.id, from: "proposed", to: "submitted", actor: "kyle:link" });
      await new Promise((r) => setTimeout(r, 5));
    }
    const b = browserThatSaves();
    const get = b.get.bind(b);
    b.get = async (u) => (/\/players\?/.test(u) ? { html: "<html>503</html>", finalUrl: u, status: 503, fetchedAt: new Date() } : get(u));
    const r = await runPass(ctx(db, b, "pc:host:1"), { week: 5 });
    // The third pickup is still tried (held on the same 503), not skipped as "two holds in a row".
    expect(r).toMatchObject({ report: { results: [{ outcome: "held" }, { type: "set_lineup", outcome: "confirmed" }, { outcome: "held" }, { type: "add", outcome: "held" }] } });
    await close();
  });

  it("an unexpected error after a save went out never leaves the move approved: failed, with an unverified-write", async () => {
    const { db, close } = await setup();
    const browser = browserThatSaves();
    const get = browser.get.bind(browser);
    const post = browser.post.bind(browser);
    let posted = false;
    // After the save, the re-read's page throws when the connector parses it, outside the connector's own catches
    // (standing in for a bug or a malformed page no parser expected).
    const tricky: PassContext["browser"] = {
      post: async (u, b) => ((posted = true), post(u, b)),
      get: async (u) => {
        const page = await get(u);
        if (!posted) return page;
        let reads = 0;
        return { ...page, get html() {
          if (++reads > 2) throw new URIError("URI malformed");
          return page.html;
        } };
      },
    };
    const r = await runPass(ctx(db, tricky, "pc:host:1"), { week: 5 });
    expect(r).toMatchObject({ outcome: "done", report: { results: [{ outcome: "failed", note: expect.stringMatching(/^posted, then stopped on an unexpected error.*URI malformed/) }] } });
    expect(browser.posts).toHaveLength(1);
    expect((await db.select().from(actions))[0]!.status).toBe("failed");
    expect((await db.select().from(exceptions)).map((e) => e.kind)).toEqual(["unverified-write"]);
    await close();
  });

  it("a save that would start too close to the time limit is not sent: the move stays approved", async () => {
    const { db, close } = await setup();
    const browser = browserThatSaves();
    const get = browser.get.bind(browser);
    const deadline = new Date(Date.now() + 60_000);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      // The move starts before the deadline; its page load takes so long that the save would come past it plus the grace.
      browser.get = async (u) => {
        const page = await get(u);
        vi.setSystemTime(deadline.getTime() + SAVE_GRACE_MS + 1_000);
        return page;
      };
      expect(await runPass({ ...ctx(db, browser, "cloud:run_1"), deadline }, { week: 5 })).toMatchObject({ outcome: "out-of-time" });
    } finally {
      vi.useRealTimers();
    }
    expect(browser.posts).toEqual([]);
    expect((await db.select().from(actions))[0]!.status).toBe("submitted");
    await close();
  });

  it("a lease lost while the move's pages loaded (a sleeping PC): the save is not sent, the move stays approved", async () => {
    const { db, close } = await setup();
    const browser = browserThatSaves();
    const get = browser.get.bind(browser);
    browser.get = async (u) => {
      const page = await get(u);
      // The cloud took the lease after it ran out, between this load and the save.
      await db.update(executorLeases).set({ holder: "cloud:run_9", expiresAt: new Date(Date.now() + 600_000) });
      return page;
    };
    expect(await runPass(ctx(db, browser, "pc:host:1"), { week: 5 })).toMatchObject({ outcome: "busy", holder: "cloud:run_9" });
    expect(browser.posts).toEqual([]);
    expect((await db.select().from(actions))[0]!.status).toBe("submitted");
    await close();
  });

  it("a move already finished elsewhere when its turn comes costs no fresh connection", async () => {
    const { db, close } = await setup();
    // A second approved move (a pickup) is queued behind the swap; the other executor finishes it while the swap runs,
    // after this pass read the queue. (Not a second lineup: within a week the newest approved lineup closes the older.)
    await db.update(leagues).set({ settings: { automation: { set_lineup: "recommend", add: "recommend" } } });
    const fa = index.all().find((p) => p.position === "WR" && p.yahooId && p.team && !scrape.some((r) => r.yahooId === p.yahooId))!;
    const second = await recordIntent(db, { leagueId: "hypeseason", period, type: "add", payload: { add: fa.id, drop: null }, actor: "planner" });
    await transition(db, { actionId: second.action.id, from: "proposed", to: "submitted", actor: "kyle:link" });
    let ready = 0;
    const browser = browserThatSaves();
    const get = browser.get.bind(browser);
    browser.get = async (u) => {
      await transition(db, { actionId: second.action.id, from: "submitted", to: "failed", actor: "executor:yahoo-cloud" });
      return get(u);
    };
    const r = await runPass({ ...ctx(db, browser, "cloud:run_1"), ready: async () => void ready++ }, { week: 5 });
    expect(r).toMatchObject({ outcome: "done", report: { results: [{ outcome: "confirmed" }, { outcome: "skipped", note: expect.stringMatching(/no longer approved \(now failed\)/) }] } });
    expect(ready).toBe(1);
    await close();
  });

  it("a move finished or blocked elsewhere while its pages loaded is not sent", async () => {
    for (const meanwhile of ["finished", "blocked"] as const) {
      const { db, close } = await setup();
      const [row] = await db.select().from(actions);
      const browser = browserThatSaves();
      const get = browser.get.bind(browser);
      browser.get = async (u) => {
        const page = await get(u);
        if (meanwhile === "finished") await transition(db, { actionId: row!.id, from: "submitted", to: "confirmed", actor: "executor:yahoo-cloud", platformRef: "re-read" });
        else await raiseException(db, { leagueId: "hypeseason", kind: "unverified-write", message: "another save could not be confirmed" });
        return page;
      };
      const r = await runPass(ctx(db, browser, "pc:host:1"), { week: 5 });
      expect(r).toMatchObject({ outcome: "done", report: { results: [{ outcome: "skipped", note: meanwhile === "finished" ? expect.stringMatching(/now confirmed/) : expect.stringMatching(/unverified-write/) }] } });
      expect(browser.posts).toEqual([]);
      await close();
    }
  });

  it("a pause, a lowered level or an approval that ran out while the move's pages loaded: the save is not sent (audit BUG-192)", async () => {
    const realNow = Date.now.bind(Date);
    const cases: Record<string, { meanwhile: (db: PassContext["db"]) => Promise<void>; note: RegExp; expiresInMs?: number }> = {
      "paused": { meanwhile: async (db) => void (await pause(db, { leagueId: "hypeseason", reason: "Kyle paused", createdBy: "kyle" })), note: /^paused/ },
      "paused, this type only": { meanwhile: async (db) => void (await pause(db, { leagueId: "hypeseason", actionType: "set_lineup", reason: "Kyle paused lineups", createdBy: "kyle" })), note: /^paused/ },
      "level now observe": { meanwhile: async (db) => void (await db.update(leagues).set({ settings: { automation: { set_lineup: "observe" } } })), note: /automation level for set_lineup is now observe/ },
      // The page loads take the clock past the approval's expiry (half an hour away when the pass began).
      "approval ran out": { meanwhile: async () => void vi.spyOn(Date, "now").mockReturnValue(realNow() + 3_600_000), note: /approval expired at .* before the save/, expiresInMs: 30 * 60_000 },
    };
    for (const [why, c] of Object.entries(cases)) {
      const { db, close } = await openMemoryDb();
      await db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo", platformLeagueId: "751011", platformTeamId: "6", settings: { automation: { set_lineup: "recommend" } } });
      const row = await recordIntent(db, { leagueId: "hypeseason", period, type: "set_lineup", payload: { lineup: swapped }, actor: "planner", approvalExpiresAt: c.expiresInMs ? new Date(Date.now() + c.expiresInMs) : undefined });
      await transition(db, { actionId: row.action.id, from: "proposed", to: "submitted", actor: "kyle:link" });
      const browser = browserThatSaves();
      const get = browser.get.bind(browser);
      browser.get = async (u) => {
        const page = await get(u);
        await c.meanwhile(db);
        return page;
      };
      const r = await runPass(ctx(db, browser, "pc:host:1"), { week: 5 }).finally(() => vi.restoreAllMocks());
      expect(r, why).toMatchObject({ outcome: "done", report: { results: [{ outcome: "skipped", note: expect.stringMatching(c.note) }] } });
      expect(browser.posts, why).toEqual([]);
      // Still approved: the next pass closes it with the reason (or runs it once the pause is lifted).
      expect((await db.select().from(actions))[0]!.status, why).toBe("submitted");
      await close();
    }
  });

  it("a move held on a page Yahoo will not show does not hold the moves behind it", async () => {
    // An approved pickup whose players list answers 503, queued before the lineup.
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo", platformLeagueId: "751011", platformTeamId: "6", settings: { automation: { set_lineup: "recommend", add_drop: "recommend" } } });
    const fa = index.all().find((p) => p.position === "WR" && p.yahooId && p.team && !scrape.some((r) => r.yahooId === p.yahooId))!;
    const benchWr = current.players.find((p) => p.slot === "BN" && p.position === "WR")!;
    const pick = await recordIntent(db, { leagueId: "hypeseason", period, type: "add_drop", payload: { add: fa.id, drop: benchWr.id }, actor: "planner" });
    await transition(db, { actionId: pick.action.id, from: "proposed", to: "submitted", actor: "kyle:link" });
    await new Promise((r) => setTimeout(r, 5));
    const lineup = await recordIntent(db, { leagueId: "hypeseason", period, type: "set_lineup", payload: { lineup: swapped }, actor: "planner" });
    await transition(db, { actionId: lineup.action.id, from: "proposed", to: "submitted", actor: "kyle:link" });
    const lineupRow = lineup.action;
    const browser = browserThatSaves();
    const get = browser.get.bind(browser);
    browser.get = async (u) => (/\/players\?/.test(u) ? { html: "<html>Service unavailable</html>", finalUrl: u, status: 503, fetchedAt: new Date() } : get(u));
    const r = await runPass(ctx(db, browser, "pc:host:1"), { week: 5 });
    expect(r).toMatchObject({ outcome: "done", report: { results: [{ type: "add_drop", outcome: "held" }, { type: "set_lineup", outcome: "confirmed" }] } });
    const rows = new Map((await db.select().from(actions)).map((a) => [a.id, a.status]));
    expect(rows.get(pick.action.id)).toBe("submitted");
    expect(rows.get(lineupRow!.id)).toBe("confirmed");
    expect(browser.posts).toHaveLength(1);
    await close();
  });

  it("a pass that stops early still hands back the moves it ran", async () => {
    const { db, close } = await setup();
    // The save goes through, then Yahoo signs the session out: the re-read after the confirmed move meets the sign-in page.
    let posted = false;
    const browser = new RecordedBrowser({ [url]: renderTeamPage(team6, index) }, (_u, _b, pages) => {
      posted = true;
      pages.set(url, renderTeamPage(withSlots(team6, { [brissett.yahooId!]: "BN", [caleb.yahooId!]: "QB" }), index));
    });
    const get = browser.get.bind(browser);
    let reads = 0;
    browser.get = async (u) => (posted && ++reads > 1 ? { html: renderTeamPage([], index, { login: true }), finalUrl: u, status: 200, fetchedAt: new Date() } : get(u));
    const report = { considered: 0, results: [] };
    const r = await runPass({ ...ctx(db, browser, "cloud:run_1"), loginBlocks: false }, { week: 5, report });
    expect(r).toMatchObject({ outcome: "login-required" });
    expect(report).toMatchObject({ considered: 1, results: [{ outcome: "confirmed" }] });
    await close();
  });

  it("a stale re-import that meets a page Yahoo will not show does not stop the moves", async () => {
    const { db, close } = await setup();
    const browser = browserThatSaves();
    const lines: string[] = [];
    // Team 7's page answers 999 during the re-import (no import yet, so it is stale).
    const team7 = teamPageUrl(ref, 7, 5);
    const get = browser.get.bind(browser);
    browser.get = async (u) => (u === team7 ? { html: "<html>error 999</html>", finalUrl: u, status: 999, fetchedAt: new Date() } : get(u));
    const r = await runPass({ ...ctx(db, browser, "cloud:run_1", lines), teams: [6, 7] }, { week: 5, reimportHours: 6 });
    expect(r).toMatchObject({ outcome: "done", report: { results: [{ outcome: "confirmed" }] } });
    expect(lines.join("\n")).toMatch(/roster re-import failed, continuing: Yahoo returned 999/);
    expect((await db.select().from(actions))[0]!.status).toBe("confirmed");
    await close();
  });
});
