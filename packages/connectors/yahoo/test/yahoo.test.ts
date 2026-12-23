import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseScrape, rosterFromScrape, type ScrapeRow } from "@fa/connector-manual";
import { fixtureCrosswalkPath, indexFromCrosswalkFile } from "@fa/players";
import { requireRuleset } from "@fa/rules";
import {
  yahooPostRefusal,
  LoginRequiredError,
  RecordedBrowser, buildLineupBody, fetchTeamPageAfterSave, isLoginPage, isSignInPage, looksLikeLogin, parseRosterForm, parseTeamOverview, parseTeamPage, rosterFromTeamPage, setLineup, teamPageUrl,
} from "../src/index";
import { LABEL, renderTeamPage } from "./synthetic";

const root = new URL("../../../../", import.meta.url).pathname;
const ruleset = requireRuleset(JSON.parse(readFileSync(`${root}leagues/hypeseason/ruleset.v1.json`, "utf8")));
const index = indexFromCrosswalkFile(fixtureCrosswalkPath(2026));
const scrape = parseScrape(readFileSync(`${root}fixtures/hypeseason/scrape-2026-w05.txt`, "utf8")).rows;
const team6 = scrape.filter((r) => r.team === 6);
const ref = { leagueId: "751011", team: 6 };
const period = { season: 2026, week: 5 };
const url = teamPageUrl(ref, 6, 5);

/** The same rows with one or more slots changed, as Yahoo would show them after a save. */
function withSlots(rows: ScrapeRow[], changes: Record<string, string>): ScrapeRow[] {
  return rows.map((r) => (changes[r.yahooId] ? { ...r, slot: changes[r.yahooId]! } : r));
}

describe("parseTeamPage on the synthetic HypeSeason Week 5 page", () => {
  const html = renderTeamPage(team6, index);
  const page = parseTeamPage(html);

  it("reads every roster row with the slot, key, status and numbers the scrape has", () => {
    expect(page.loginRequired).toBe(false);
    expect(page.skipped).toEqual([]);
    expect(page.rows).toHaveLength(16);
    expect(page.week).toBe(5);
    for (const r of team6) {
      const row = page.rows.find((x) => x.key === r.yahooId);
      expect(row, r.name).toBeDefined();
      expect(row).toMatchObject({ slot: r.slot, name: r.name, status: r.status, bye: r.bye, locked: false });
      expect(row!.projected).toBe(r.projected);
    }
  });
  it("keys defenses by nickname and players by Yahoo id, with team and position when shown", () => {
    const def = page.rows.find((r) => r.key.startsWith("DEF:"))!;
    expect(def).toMatchObject({ key: "DEF:Bengals", position: "DEF", yahooId: undefined });
    const qb = page.rows.find((r) => r.name === "Jacoby Brissett")!;
    // The page labels him with the crosswalk's team (whatever the last build read: ARI, then BAL in 2026).
    const built = index.byId("yahoo", "29325")?.team;
    expect(built).toBeTruthy();
    expect(qb).toMatchObject({ yahooId: "29325", teamLabel: LABEL[built!], position: "QB" });
  });
  it("marks rows without a slot control as locked and handles bye rows", () => {
    const rows = team6.map((r) => (r.name === "Chuba Hubbard" ? { ...r, bye: true, points: undefined, projected: 0 } : r));
    const p = parseTeamPage(renderTeamPage(rows, index, { locked: new Set(["29325"]) }));
    expect(p.rows.find((r) => r.key === "29325")!.locked).toBe(true);
    expect(p.rows.filter((r) => r.locked)).toHaveLength(1);
    expect(p.rows.find((r) => r.name === "Chuba Hubbard")).toMatchObject({ bye: true, projected: 0, points: undefined });
  });
  it("recognizes a login page and never mistakes a team page for one", () => {
    const login = renderTeamPage(team6, index, { login: true });
    expect(isLoginPage(login)).toBe(true);
    expect(parseTeamPage(login)).toMatchObject({ loginRequired: true, rows: [] });
    expect(isLoginPage(html)).toBe(false);
    expect(looksLikeLogin({ html: "", finalUrl: "https://login.yahoo.com/?done=x", status: 200, fetchedAt: new Date() })).toBe(true);
    // A signed-in page with Yahoo's top bar (login.yahoo.com links) and no roster tables is not a sign-in page.
    const topBar = { html: '<div id="ybar"><a href="https://login.yahoo.com/account/logout">Sign out</a></div><form><input name="apid"></form>', finalUrl: "https://football.fantasysports.yahoo.com/f1/751011/6/addplayer", status: 200, fetchedAt: new Date() };
    expect(looksLikeLogin(topBar)).toBe(true);
    expect(isSignInPage(topBar)).toBe(false);
    expect(isSignInPage({ ...topBar, html: '<form><input name="username"></form>' })).toBe(true);
    expect(isSignInPage({ ...topBar, finalUrl: "https://login.yahoo.com/?done=x" })).toBe(true);
  });
});

describe("parseTeamOverview on the classic team card (synthetic snippets in the real page's markup)", () => {
  const card = (cells: string) => `<div class="right"><div class="D-f Gp-lg Nowrap">${cells}</div></div>`;
  const cell = (value: string, label: string) => `<div><span class="Fw-b Fz-xxl">${value}</span><em class="Block F-shade Fz-xs">${label}</em></div>`;

  it("reads record, place and points for from the server HTML, without the script-drawn header", () => {
    const html = card(cell("10-3-1", "1<sup>st</sup> Place") + cell("1,634.20", "Total Points (3<sup>rd</sup>)"));
    expect(parseTeamOverview(html)).toEqual({ record: { wins: 10, losses: 3, ties: 1 }, rank: 1, pointsFor: 1634.2 });
  });
  it("reads each figure only by the label under it, and nothing from a page without the card", () => {
    const html = card(cell("7-2", "Projected") + cell("12th", "Place") + cell("4-4-0", "11<sup>th</sup> Place") + cell("0.00", "Total Points (12<sup>th</sup>)"));
    expect(parseTeamOverview(html)).toEqual({ record: { wins: 4, losses: 4, ties: 0 }, rank: 11, pointsFor: 0 });
    expect(parseTeamOverview("<html><body><table id=\"statTable0\"></table></body></html>")).toEqual({});
  });
});

describe("rosterFromTeamPage", () => {
  it("gives the same canonical roster as the ATMFL scrape import for the same page", () => {
    const fromPage = rosterFromTeamPage({ leagueId: "hypeseason", period, rows: parseTeamPage(renderTeamPage(team6, index)).rows, ruleset, index });
    const fromScrape = rosterFromScrape({ leagueId: "hypeseason", season: 2026, team: 6, rows: scrape, ruleset, index });
    expect(fromPage.ok).toBe(true);
    expect(fromPage.source).toBe("yahoo-page");
    expect(fromPage.unresolved).toEqual([]);
    const key = (s: typeof fromPage) => s.players.map((p) => `${p.slot}:${p.id}:${p.status}`).sort();
    expect(key(fromPage)).toEqual(key(fromScrape));
    expect(fromPage.players.find((p) => p.name === "Ashton Jeanty")?.matchedVia).toBe("exact-name");
  });
  it("imports all 12 teams from their pages without a single unresolved row", () => {
    for (const t of new Set(scrape.map((r) => r.team))) {
      const rows = scrape.filter((r) => r.team === t);
      const snap = rosterFromTeamPage({ leagueId: "hypeseason", period, rows: parseTeamPage(renderTeamPage(rows, index)).rows, ruleset, index });
      expect(snap.unresolved, `team ${t}`).toEqual([]);
      expect(snap.players, `team ${t}`).toHaveLength(rows.length);
    }
  });
});

describe("the roster edit form", () => {
  const html = renderTeamPage(team6, index, { crumb: "c-123" });
  const form = parseRosterForm(html)!;

  it("keeps the hidden fields and finds one slot control per row, keyed like the page rows", () => {
    expect(form.action).toBe("/f1/751011/6/editroster");
    expect(form.fields).toEqual([{ name: "crumb", value: "c-123" }, { name: "week", value: "5" }, { name: "stat1", value: "S" }]);
    expect(form.controls).toHaveLength(16);
    expect(form.controls.find((c) => c.key === "DEF:Bengals")).toMatchObject({ current: "DEF" });
    expect(form.submit).toEqual({ name: "jsubmit", value: "Save Changes" });
  });
  it("builds a body that moves only the wanted rows and ends with Save Changes", () => {
    const qb = team6.find((r) => r.slot === "QB")!;
    const benchQb = team6.find((r) => r.slot === "BN" && r.name === "Caleb Williams")!;
    const built = buildLineupBody(form, new Map([[qb.yahooId, "BN"], [benchQb.yahooId, "QB"]]));
    expect(built.ok).toBe(true);
    expect(built.moves).toEqual([{ key: qb.yahooId, from: "QB", to: "BN" }, { key: benchQb.yahooId, from: "BN", to: "QB" }]);
    expect(built.body.get(`pos[${qb.yahooId}]`)).toBe("BN");
    expect(built.body.get(`pos[${benchQb.yahooId}]`)).toBe("QB");
    expect(built.body.get("crumb")).toBe("c-123");
    expect([...built.body.keys()].pop()).toBe("jsubmit");
    expect(built.body.getAll("jsubmit")).toEqual(["Save Changes"]);
    // Untouched rows keep their current value.
    expect(built.body.get("pos[DEF:Bengals]")).toBe("DEF");
  });
  it("refuses a slot the control does not offer, and a row with no control", () => {
    const qb = team6.find((r) => r.slot === "QB")!;
    const bad = buildLineupBody(form, new Map([[qb.yahooId, "WR"]]));
    expect(bad.ok).toBe(false);
    expect(bad.problems[0]).toMatch(/no option for slot WR/);
    const lockedForm = parseRosterForm(renderTeamPage(team6, index, { locked: new Set([qb.yahooId]) }))!;
    const locked = buildLineupBody(lockedForm, new Map([[qb.yahooId, "BN"]]));
    expect(locked.ok).toBe(false);
    expect(locked.problems[0]).toMatch(/no slot control/);
  });
});

describe("setLineup", () => {
  const current = rosterFromScrape({ leagueId: "hypeseason", season: 2026, team: 6, rows: scrape, ruleset, index });
  const brissett = current.players.find((p) => p.name === "Jacoby Brissett")!;
  const caleb = current.players.find((p) => p.name === "Caleb Williams")!;
  const swapped = current.lineup.map((a) => (a.playerId === brissett.id ? { ...a, slot: "BN" } : a.playerId === caleb.id ? { ...a, slot: "QB" } : a));

  it("posts nothing when Yahoo already shows the wanted lineup, and still confirms from the read", async () => {
    const browser = new RecordedBrowser({ [url]: renderTeamPage(team6, index) });
    const r = await setLineup(browser, { ref, leagueId: "hypeseason", period, ruleset, index, lineup: current.lineup });
    expect(r).toMatchObject({ outcome: "confirmed", posted: false, moves: [] });
    expect(browser.posts).toEqual([]);
  });
  it("saves a swap and confirms it only from the re-read page", async () => {
    const after = renderTeamPage(withSlots(team6, { [brissett.yahooId!]: "BN", [caleb.yahooId!]: "QB" }), index);
    const browser = new RecordedBrowser({ [url]: renderTeamPage(team6, index) }, (postUrl, body, pages) => {
      expect(postUrl).toBe("https://football.fantasysports.yahoo.com/f1/751011/6/editroster");
      expect(body.get(`pos[${brissett.yahooId}]`)).toBe("BN");
      expect(body.get(`pos[${caleb.yahooId}]`)).toBe("QB");
      expect(body.get("jsubmit")).toBe("Save Changes");
      pages.set(url, after);
    });
    const r = await setLineup(browser, { ref, leagueId: "hypeseason", period, ruleset, index, lineup: swapped });
    expect(r.outcome).toBe("confirmed");
    if (r.outcome !== "confirmed") return;
    expect(r.posted).toBe(true);
    expect(r.moves).toHaveLength(2);
    expect(r.after.find((a) => a.playerId === caleb.id)?.slot).toBe("QB");
    expect(browser.posts).toHaveLength(1);
  });
  it("fails, and does not claim success, when the save was accepted but the page did not change", async () => {
    const browser = new RecordedBrowser({ [url]: renderTeamPage(team6, index) }, () => "<html>ok</html>");
    const r = await setLineup(browser, { ref, leagueId: "hypeseason", period, ruleset, index, lineup: swapped });
    expect(r).toMatchObject({ outcome: "failed", posted: true, reason: expect.stringMatching(/re-read does not show/) });
    expect((r as { detail: unknown[] }).detail).toHaveLength(2);
  });
  it("reads the proof again when the first re-read fails, and never saves twice (audit X-06)", async () => {
    const after = renderTeamPage(withSlots(team6, { [brissett.yahooId!]: "BN", [caleb.yahooId!]: "QB" }), index);
    const browser = new RecordedBrowser({ [url]: renderTeamPage(team6, index) }, (_u, _b, pages) => void pages.set(url, after));
    // The first two loads after the save are Yahoo's error page; the third is the team page.
    let badLoads = 0;
    const get = browser.get.bind(browser);
    browser.get = async (u: string) => (browser.posts.length && badLoads < 2 ? (badLoads++, { html: "<html>Something went wrong</html>", finalUrl: u, status: 200, fetchedAt: new Date() }) : get(u));
    const waits: number[] = [];
    const r = await setLineup(browser, { ref, leagueId: "hypeseason", period, ruleset, index, lineup: swapped, reread: { sleep: async (ms) => void waits.push(ms) } });
    expect(r.outcome).toBe("confirmed");
    expect(browser.posts).toHaveLength(1);
    expect(waits).toEqual([3_000, 3_000]);
  });
  it("calls the save unverified only after three failed re-reads; a sign-in page stops at once", async () => {
    const browser = new RecordedBrowser({ [url]: renderTeamPage(team6, index) });
    const get = browser.get.bind(browser);
    let loads = 0;
    browser.get = async (u: string) => (browser.posts.length ? (loads++, { html: "", finalUrl: u, status: 503, fetchedAt: new Date() }) : get(u));
    const r = await setLineup(browser, { ref, leagueId: "hypeseason", period, ruleset, index, lineup: swapped, reread: { sleep: async () => undefined } });
    expect(r).toMatchObject({ outcome: "failed", posted: true, reason: expect.stringMatching(/posted, but the re-read failed: .*503.*\(read 3 times\)/) });
    expect(loads).toBe(3);
    expect(browser.posts).toHaveLength(1);
    const login = new RecordedBrowser({ [url]: renderTeamPage(team6, index, { login: true }) });
    let tries = 0;
    await expect(fetchTeamPageAfterSave({ get: async (u: string) => (tries++, login.get(u)), post: login.post.bind(login) } as never, url, { sleep: async () => undefined })).rejects.toBeInstanceOf(LoginRequiredError);
    expect(tries).toBe(1);
  });
  it("stops before posting on a login page, a locked row, or an illegal lineup", async () => {
    // A sign-in page stops the whole pass (the move keeps its approval); nothing is posted.
    const login = new RecordedBrowser({ [url]: renderTeamPage(team6, index, { login: true }) });
    await expect(setLineup(login, { ref, leagueId: "hypeseason", period, ruleset, index, lineup: swapped })).rejects.toBeInstanceOf(LoginRequiredError);
    expect(login.posts).toEqual([]);

    const locked = new RecordedBrowser({ [url]: renderTeamPage(team6, index, { locked: new Set([brissett.yahooId!]) }) });
    const r2 = await setLineup(locked, { ref, leagueId: "hypeseason", period, ruleset, index, lineup: swapped });
    expect(r2).toMatchObject({ outcome: "failed", posted: false });
    expect(locked.posts).toEqual([]);

    const twoQbs = current.lineup.map((a) => (a.playerId === caleb.id ? { ...a, slot: "QB" } : a));
    const illegal = new RecordedBrowser({ [url]: renderTeamPage(team6, index) });
    const r3 = await setLineup(illegal, { ref, leagueId: "hypeseason", period, ruleset, index, lineup: twoQbs });
    expect(r3).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/not legal/) });
    expect(illegal.posts).toEqual([]);
  });
  it("saves nothing when Yahoo shows another week than the move's, or a form that does not post (audit, needs-confirmation 10)", async () => {
    // Asked for week 6, Yahoo shows week 5 (its form would save week 5's lineup).
    const week6 = teamPageUrl(ref, 6, 6);
    const otherWeek = new RecordedBrowser({ [week6]: renderTeamPage(team6, index) });
    expect(await setLineup(otherWeek, { ref, leagueId: "hypeseason", period: { season: 2026, week: 6 }, ruleset, index, lineup: swapped })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/shows week 5, not week 6/) });
    expect(otherWeek.posts).toEqual([]);
    // The page says week 5, but the form would save another week.
    const formWeek = new RecordedBrowser({ [url]: renderTeamPage(team6, index).replace('name="week" value="5"', 'name="week" value="6"') });
    expect(await setLineup(formWeek, { ref, leagueId: "hypeseason", period, ruleset, index, lineup: swapped })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/form would save week 6, not week 5/) });
    expect(formWeek.posts).toEqual([]);
    // The week cannot be read at all (audit B-36): the guards fail closed, on the page's week and on the form's.
    const noPageWeek = new RecordedBrowser({ [url]: renderTeamPage(team6, index).replace(/<select name="week">.*?<\/select>/s, "") });
    expect(await setLineup(noPageWeek, { ref, leagueId: "hypeseason", period, ruleset, index, lineup: swapped })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/not saved: could not read the week on Yahoo's team page/) });
    expect(noPageWeek.posts).toEqual([]);
    for (const field of ["", '<input type="hidden" name="week" value="">']) {
      const noFormWeek = new RecordedBrowser({ [url]: renderTeamPage(team6, index).replace('<input type="hidden" name="week" value="5">', field) });
      expect(await setLineup(noFormWeek, { ref, leagueId: "hypeseason", period, ruleset, index, lineup: swapped })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/not saved: could not read the week the roster form would save/) });
      expect(noFormWeek.posts).toEqual([]);
    }
    // A form whose method is not POST is never posted.
    const getForm = new RecordedBrowser({ [url]: renderTeamPage(team6, index).replace('id="roster-edit-form" action="/f1/751011/6/editroster" method="post"', 'id="roster-edit-form" action="/f1/751011/6/editroster" method="get"') });
    expect(await setLineup(getForm, { ref, leagueId: "hypeseason", period, ruleset, index, lineup: swapped })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/method is get/) });
    expect(getForm.posts).toEqual([]);
  });
});

describe("yahooPostRefusal (audit Dec 22 2026, S-04)", () => {
  const ref = { leagueId: "751011", team: 6 };
  it("allows only this team's page for the save, on Yahoo Fantasy Football's own host", () => {
    expect(yahooPostRefusal(ref, "https://football.fantasysports.yahoo.com/f1/751011/6/editroster", ["editroster"])).toBeUndefined();
    expect(yahooPostRefusal(ref, "https://football.fantasysports.yahoo.com/f1/751011/6/addplayer/", ["addplayer"])).toBeUndefined();
    expect(yahooPostRefusal(ref, "https://football.fantasysports.yahoo.com/f1/751011/6/dropplayer", ["addplayer"])).toMatch(/not team 6's addplayer page/);
    expect(yahooPostRefusal(ref, "https://football.fantasysports.yahoo.com/f1/751011/5/editroster", ["editroster"])).toMatch(/not team 6's/);
    expect(yahooPostRefusal(ref, "https://football.fantasysports.yahoo.com/f1/751011/commish/editroster", ["editroster"])).toBeDefined();
    expect(yahooPostRefusal(ref, "https://football.fantasysports.yahoo.com/f1/751011/6/editroster/../../commish", ["editroster"])).toBeDefined();
    expect(yahooPostRefusal(ref, "http://football.fantasysports.yahoo.com/f1/751011/6/editroster", ["editroster"])).toMatch(/is not Yahoo Fantasy Football/);
    expect(yahooPostRefusal(ref, "https://basketball.fantasysports.yahoo.com/f1/751011/6/editroster", ["editroster"])).toMatch(/is not Yahoo Fantasy Football/);
    expect(yahooPostRefusal(ref, "not a url", ["editroster"])).toMatch(/not an address/);
  });
});

