import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseScrape, rosterFromScrape, type ScrapeRow } from "@fa/connector-manual";
import { fixtureCrosswalkPath, indexFromCrosswalkFile } from "@fa/players";
import { requireRuleset } from "@fa/rules";
import {
  LoginRequiredError, PageUnavailableError,
  AVAILABLE_LIST_PAGES, RecordedBrowser, addDrop, addPlayerUrl, buildTransactionBody, dropPlayerUrl, parsePendingClaims, parsePlayersPage, parseTeamPage, parseTransactionForm, playersUrl, teamPageUrl,
} from "../src/index";
import { renderConfirmPage, renderPlayersPage, renderTeamPage, type FreeAgentRow } from "./synthetic";

const root = new URL("../../../../", import.meta.url).pathname;
const ruleset = requireRuleset(JSON.parse(readFileSync(`${root}leagues/hypeseason/ruleset.v1.json`, "utf8")));
const index = indexFromCrosswalkFile(fixtureCrosswalkPath(2026));
const scrape = parseScrape(readFileSync(`${root}fixtures/hypeseason/scrape-2026-w05.txt`, "utf8")).rows;
const team6 = scrape.filter((r) => r.team === 6);
const ref = { leagueId: "751011", team: 6 };
const period = { season: 2026, week: 5 };
const teamUrl = teamPageUrl(ref, 6, 5);
const current = rosterFromScrape({ leagueId: "hypeseason", season: 2026, team: 6, rows: scrape, ruleset, index });

const rostered = new Set(scrape.map((r) => r.yahooId));
const freeAgents = index.all().filter((p) => p.yahooId && p.team && !rostered.has(p.yahooId)).sort((a, b) => a.yahooId!.localeCompare(b.yahooId!));
const fa = freeAgents.find((p) => p.position === "WR")!;
const fa2 = freeAgents.filter((p) => p.position === "WR")[1]!;
const faK = freeAgents.find((p) => p.position === "K")!;
const benchWr = current.players.find((p) => p.slot === "BN" && p.position === "WR")!;
const benchRow = team6.find((r) => r.yahooId === benchWr.yahooId)!;

const listUrl = (pos: string) => playersUrl(ref, { status: "A", pos, week: 5 });
const faRow = (p: typeof fa, availability = "FA", extra: Partial<FreeAgentRow> = {}): FreeAgentRow => ({ yahooId: p.yahooId!, name: p.name, team: p.team!, position: p.position, availability, projected: 7.5, ...extra });
const afterAddDrop = (rows: ScrapeRow[], add: typeof fa, drop: string): ScrapeRow[] => [...rows.filter((r) => r.yahooId !== drop), { team: 6, week: 5, slot: "BN", yahooId: add.yahooId!, status: "", name: add.name, bye: false, projected: 7.5 }];
const base = () => ({ ref, leagueId: "hypeseason", period, ruleset, index });

describe("parsePlayersPage", () => {
  const html = renderPlayersPage([faRow(fa), faRow(fa2, "W (Wed)", { status: "Q" }), faRow(faK, "Team Three"), faRow(fa, "FA", { jsAdd: true })]);
  const page = parsePlayersPage(html);
  it("reads availability, the add link and its apid, status and projection", () => {
    expect(page.loginRequired).toBe(false);
    expect(page.skipped).toEqual([]);
    expect(page.rows).toHaveLength(4);
    expect(page.rows[0]).toMatchObject({ key: fa.yahooId, name: fa.name, position: "WR", availability: "FA", addId: fa.yahooId, projected: 7.5, status: "" });
    expect(page.rows[0]!.addUrl).toMatch(/\/addplayer\?apid=/);
    expect(page.rows[1]).toMatchObject({ availability: "W", waiverNote: "W (Wed)", status: "Q" });
    expect(page.rows[2]).toMatchObject({ availability: "owned", owner: "Team Three", position: "K" });
    expect(page.rows[3]).toMatchObject({ availability: "FA", addId: undefined });
  });
});

describe("parseTransactionForm and buildTransactionBody", () => {
  it("keeps the hidden fields, offers the drop radios and posts the chosen one with the submit", () => {
    const form = parseTransactionForm(renderConfirmPage({ apid: fa.yahooId, crumb: "c1", dropChoices: [{ yahooId: "1", name: "A" }, { yahooId: "2", name: "B" }] }))!;
    expect(form.action).toBe("/f1/751011/6/addplayer");
    expect(form.fields).toEqual([{ name: "crumb", value: "c1" }, { name: "stage", value: "2" }, { name: "apid", value: fa.yahooId }]);
    expect(form.dropChoices.map((c) => c.key)).toEqual(["1", "2"]);
    expect(form.submit).toEqual({ name: "submit", value: "Continue" });
    const built = buildTransactionBody(form, { drop: "2" });
    expect(built.ok).toBe(true);
    expect(built.body.toString()).toBe(`crumb=c1&stage=2&apid=${fa.yahooId}&dpid=2&submit=Continue`);
    expect(buildTransactionBody(form, { drop: "9" })).toMatchObject({ ok: false, problems: [expect.stringMatching(/does not offer/)] });
    expect(buildTransactionBody(form, {})).toMatchObject({ ok: true });
  });
  it("refuses a form that already carries a drop when none was wanted, and accepts a hidden dpid for the wanted one", () => {
    const pre = parseTransactionForm(renderConfirmPage({ apid: fa.yahooId, dropChoices: [{ yahooId: "1", name: "A" }], preselected: "1" }))!;
    expect(buildTransactionBody(pre, {})).toMatchObject({ ok: false, problems: [expect.stringMatching(/pre-selects 1/)] });
    const hidden = parseTransactionForm(renderConfirmPage({ apid: fa.yahooId, dpid: "1" }))!;
    expect(buildTransactionBody(hidden, { drop: "1" })).toMatchObject({ ok: true });
    expect(buildTransactionBody(hidden, { drop: "2" })).toMatchObject({ ok: false });
    expect(buildTransactionBody(hidden, {})).toMatchObject({ ok: false, problems: [expect.stringMatching(/carries dpid=1/)] });
  });
  it("chooses a defense's radio by its numeric id or its team-page key (audit BUG-015)", () => {
    const form = parseTransactionForm(renderConfirmPage({ apid: fa.yahooId, dropChoices: [{ yahooId: "100004", name: "Bengals", team: true }, { yahooId: "2", name: "B" }] }))!;
    expect(form.dropChoices.map((c) => [c.key, c.value])).toEqual([["DEF:Bengals", "100004"], ["2", "2"]]);
    expect(buildTransactionBody(form, { drop: "100004", dropKey: "DEF:Bengals" }).body.get("dpid")).toBe("100004");
    expect(buildTransactionBody(form, { drop: "100004" }).body.get("dpid")).toBe("100004");
    expect(buildTransactionBody(form, { drop: "100009", dropKey: "DEF:Bears" })).toMatchObject({ ok: false });
  });
  it("reads a drop <select> too, and returns nothing for a page without a form", () => {
    const form = parseTransactionForm(`<form action="/f1/751011/6/dropplayer" method="post"><input type="hidden" name="crumb" value=""><select name="dpid"><option value="">Choose</option><option value="5">Five</option><option value="6" selected>Six</option></select><button type="submit" name="go" value="1">Drop</button></form>`)!;
    expect(form.dropChoices).toEqual([{ key: "5", name: "dpid", value: "5", checked: false }, { key: "6", name: "dpid", value: "6", checked: true }]);
    expect(form.submit).toEqual({ name: "go", value: "1" });
    expect(parseTransactionForm(renderConfirmPage({ noForm: true }))).toBeUndefined();
  });
});

describe("parsePendingClaims", () => {
  it("finds the players named in a pending-transactions block and nothing elsewhere", () => {
    expect(parsePendingClaims(renderTeamPage(team6, index, { pendingClaims: [fa.yahooId!, "DEF:Bears"] }))).toEqual([fa.yahooId, "DEF:Bears"]);
    expect(parsePendingClaims(renderTeamPage(team6, index))).toEqual([]);
  });
});

describe("addDrop", () => {
  const confirmUrl = addPlayerUrl(ref, fa.yahooId!, benchRow.yahooId);
  const postUrl = "https://football.fantasysports.yahoo.com/f1/751011/6/addplayer";
  const pages = (listRows: FreeAgentRow[], confirm = renderConfirmPage({ apid: fa.yahooId, dropChoices: team6.map((r) => ({ yahooId: r.yahooId, name: r.name })) })) => ({
    [teamUrl]: renderTeamPage(team6, index),
    [listUrl("WR")]: renderPlayersPage(listRows),
    [confirmUrl]: confirm,
  });

  it("adds a free agent for a bench player, posting the confirmation once and confirming from the re-read", async () => {
    const browser = new RecordedBrowser(pages([faRow(fa)]), (url, body, p) => {
      expect(url).toBe(postUrl);
      expect(body.get("apid")).toBe(fa.yahooId);
      expect(body.get("dpid")).toBe(benchRow.yahooId);
      p.set(teamUrl, renderTeamPage(afterAddDrop(team6, fa, benchRow.yahooId), index));
    });
    const r = await addDrop(browser, { ...base(), kind: "add_drop", add: fa.id, drop: benchWr.id });
    expect(r).toMatchObject({ outcome: "confirmed", posted: true, added: fa.id, dropped: benchWr.id, claim: false });
    expect(browser.posts).toHaveLength(1);
  });
  it("posts nothing when the confirmation form names another team's or a commissioner's address (audit S-04)", async () => {
    for (const action of ["/f1/751011/2/addplayer", "/f1/751011/commishaddplayer", "/f1/751011/6/dropplayer"]) {
      const browser = new RecordedBrowser(pages([faRow(fa)], renderConfirmPage({ apid: fa.yahooId, dropChoices: team6.map((r) => ({ yahooId: r.yahooId, name: r.name })) }).replace("/f1/751011/6/addplayer", action)));
      const r = await addDrop(browser, { ...base(), kind: "add_drop", add: fa.id, drop: benchWr.id });
      expect(r).toMatchObject({ outcome: "failed", posted: false });
      expect(browser.posts).toEqual([]);
    }
  });
  it("drops a player without an add through the dropplayer page", async () => {
    const dropUrl = dropPlayerUrl(ref, benchRow.yahooId);
    const browser = new RecordedBrowser({ [teamUrl]: renderTeamPage(team6, index), [dropUrl]: renderConfirmPage({ dpid: benchRow.yahooId }).replace("/addplayer", "/dropplayer") }, (url, body, p) => {
      expect(url).toBe("https://football.fantasysports.yahoo.com/f1/751011/6/dropplayer");
      expect(body.get("dpid")).toBe(benchRow.yahooId);
      p.set(teamUrl, renderTeamPage(team6.filter((r) => r.yahooId !== benchRow.yahooId), index));
    });
    const r = await addDrop(browser, { ...base(), kind: "drop", drop: benchWr.id });
    expect(r).toMatchObject({ outcome: "confirmed", posted: true, dropped: benchWr.id, added: undefined });
  });
  it("confirms a drop only from a re-read that shows the rest of the roster: an empty or partial one is an unverified write (audit BUG-163)", async () => {
    const dropUrl = dropPlayerUrl(ref, benchRow.yahooId);
    const others = team6.filter((r) => r.yahooId !== benchRow.yahooId);
    const rereads = {
      // A page that passes the team-page test (its roster table is there) with no rows in it.
      "no rows": `<html><body><table id="statTable0"><tbody></tbody></table></body></html>`,
      // Rows missing besides the dropped one (a page cut short).
      "partial": renderTeamPage(others.slice(0, 5), index),
    };
    for (const [why, html] of Object.entries(rereads)) {
      const browser = new RecordedBrowser({ [teamUrl]: renderTeamPage(team6, index), [dropUrl]: renderConfirmPage({ dpid: benchRow.yahooId }).replace("/addplayer", "/dropplayer") }, (_u, _b, p) => {
        p.set(teamUrl, html);
      });
      const r = await addDrop(browser, { ...base(), kind: "drop", drop: benchWr.id });
      expect(r, why).toMatchObject({ outcome: "failed", posted: true, reason: expect.stringMatching(/re-read does not show/) });
      expect(browser.posts, why).toHaveLength(1);
    }
    // An add/drop's re-read that shows the added player but has lost other rows is not proof either.
    const addDropUrl = addPlayerUrl(ref, fa.yahooId!, benchRow.yahooId);
    const partial = new RecordedBrowser(
      { [teamUrl]: renderTeamPage(team6, index), [listUrl("WR")]: renderPlayersPage([faRow(fa)]), [addDropUrl]: renderConfirmPage({ apid: fa.yahooId, dropChoices: team6.map((r) => ({ yahooId: r.yahooId, name: r.name })) }) },
      (_u, _b, p) => {
        p.set(teamUrl, renderTeamPage(afterAddDrop(others.slice(0, 5), fa, benchRow.yahooId), index));
      },
    );
    expect(await addDrop(partial, { ...base(), kind: "add_drop", add: fa.id, drop: benchWr.id })).toMatchObject({ outcome: "failed", posted: true, reason: expect.stringMatching(/re-read does not show/) });
  });
  it("refuses before posting: a full roster with no drop (also for a player on waivers), a free agent claimed as a waiver, an owned player", async () => {
    const full = await addDrop(new RecordedBrowser(pages([faRow(fa)])), { ...base(), kind: "add", add: fa.id });
    expect(full).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/roster is full/) });
    const fullWaived = await addDrop(new RecordedBrowser(pages([faRow(fa, "W (Wed)")])), { ...base(), kind: "add", add: fa.id, claimIfOnWaivers: true });
    expect(fullWaived).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/roster is full/) });
    const notWaived = await addDrop(new RecordedBrowser(pages([faRow(fa)])), { ...base(), kind: "waiver_claim", add: fa.id, drop: benchWr.id });
    expect(notWaived).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/free agent, not on waivers/) });
    const owned = await addDrop(new RecordedBrowser(pages([faRow(fa, "Team Three")])), { ...base(), kind: "add_drop", add: fa.id, drop: benchWr.id });
    expect(owned).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/owned by Team Three/) });
    const missing = await addDrop(new RecordedBrowser(pages([faRow(fa2)])), { ...base(), kind: "add_drop", add: fa.id, drop: benchWr.id });
    expect(missing).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/not listed as available at WR/) });
  });
  it("looks for the player past Yahoo's first 25 available, a page at a time, bounded (audit BUG-170)", async () => {
    // A synthetic two-page list: Yahoo shows 25 a page with a "Next 25" link (`count=25`, as on the real players page);
    // the real second page has not been captured, so its markup is assumed to be the first page's.
    const others = freeAgents.filter((p) => p.position === "WR" && p.yahooId !== fa.yahooId);
    expect(others.length).toBeGreaterThanOrEqual(100);
    const page = (n: number) => others.slice(n * 25, n * 25 + 25).map((p) => faRow(p));
    const listAt = (count: number) => playersUrl(ref, { status: "A", pos: "WR", week: 5, count });
    expect(listAt(25)).toBe(`${listUrl("WR")}&count=25`);
    const loads: string[] = [];
    const watched = (b: RecordedBrowser) => {
      const get = b.get.bind(b);
      b.get = async (u) => (loads.push(u), get(u));
      return b;
    };
    // On the second page: found there, posted once, confirmed.
    const browser = watched(new RecordedBrowser({ ...pages(page(0)), [listAt(25)]: renderPlayersPage([...page(1).slice(0, 10), faRow(fa)]) }, (_u, _b, p) => {
      p.set(teamUrl, renderTeamPage(afterAddDrop(team6, fa, benchRow.yahooId), index));
    }));
    expect(await addDrop(browser, { ...base(), kind: "add_drop", add: fa.id, drop: benchWr.id })).toMatchObject({ outcome: "confirmed", posted: true, added: fa.id });
    expect(loads.filter((u) => /\/players\?/.test(u))).toEqual([listUrl("WR"), listAt(25)]);
    expect(browser.posts).toHaveLength(1);
    // A short page ends the search: not listed, nothing posted.
    loads.length = 0;
    const short = watched(new RecordedBrowser({ ...pages(page(0)), [listAt(25)]: renderPlayersPage(page(1).slice(0, 10)) }));
    expect(await addDrop(short, { ...base(), kind: "add_drop", add: fa.id, drop: benchWr.id })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/not listed as available at WR/), detail: { listed: 35 } });
    expect(loads.filter((u) => /\/players\?/.test(u))).toHaveLength(2);
    // Every page full and none naming him: the search goes on past the old 100 (audit B-37) and stops at the bound.
    loads.length = 0;
    expect(others.length).toBeGreaterThanOrEqual(AVAILABLE_LIST_PAGES * 25);
    const fullPages = Object.fromEntries(Array.from({ length: AVAILABLE_LIST_PAGES }, (_, n) => [n === 0 ? listUrl("WR") : listAt(n * 25), renderPlayersPage(page(n))]));
    const full = watched(new RecordedBrowser({ ...pages(page(0)), ...fullPages, [listAt(AVAILABLE_LIST_PAGES * 25)]: renderPlayersPage([faRow(fa)]) }));
    expect(await addDrop(full, { ...base(), kind: "add_drop", add: fa.id, drop: benchWr.id })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/not listed as available at WR/), detail: { listed: AVAILABLE_LIST_PAGES * 25 } });
    expect(loads.filter((u) => /\/players\?/.test(u))).toHaveLength(AVAILABLE_LIST_PAGES);
    // A player ranked below Yahoo's first 100 available (its fifth page) is found and added (audit B-37).
    loads.length = 0;
    const deep = watched(new RecordedBrowser({ ...pages(page(0)), ...fullPages, [listAt(100)]: renderPlayersPage([...page(4).slice(0, 24), faRow(fa)]) }, (_u, _b, p) => {
      p.set(teamUrl, renderTeamPage(afterAddDrop(team6, fa, benchRow.yahooId), index));
    }));
    expect(await addDrop(deep, { ...base(), kind: "add_drop", add: fa.id, drop: benchWr.id })).toMatchObject({ outcome: "confirmed", posted: true, added: fa.id });
    expect(loads.filter((u) => /\/players\?/.test(u))).toHaveLength(5);
    // A list that ignores the offset (the same 25 again) is not read over and over.
    loads.length = 0;
    const same = watched(new RecordedBrowser({ ...pages(page(0)), [listAt(25)]: renderPlayersPage(page(0)) }));
    expect(await addDrop(same, { ...base(), kind: "add_drop", add: fa.id, drop: benchWr.id })).toMatchObject({ outcome: "failed", posted: false });
    expect(loads.filter((u) => /\/players\?/.test(u))).toHaveLength(2);
    // A page Yahoo will not show for now holds the move, on the second page as on the first.
    const down = new RecordedBrowser({ ...pages(page(0)) });
    const get = down.get.bind(down);
    down.get = async (u) => (u === listAt(25) ? { html: "<html>503</html>", finalUrl: u, status: 503, fetchedAt: new Date() } : get(u));
    await expect(addDrop(down, { ...base(), kind: "add_drop", add: fa.id, drop: benchWr.id })).rejects.toBeInstanceOf(PageUnavailableError);
    expect(down.posts).toEqual([]);
  });
  it("posts nothing when the team page shows another week than the move's, or the confirmation form does not post (audit, needs-confirmation 10)", async () => {
    // Asked for week 6, Yahoo shows week 5: its locks are another week's.
    const week6 = { ...base(), period: { season: 2026, week: 6 } };
    const otherWeek = new RecordedBrowser({ ...pages([faRow(fa)]), [teamPageUrl(ref, 6, 6)]: renderTeamPage(team6, index) });
    expect(await addDrop(otherWeek, { ...week6, kind: "add_drop", add: fa.id, drop: benchWr.id })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/shows week 5, not week 6/) });
    expect(otherWeek.posts).toEqual([]);
    const getForm = new RecordedBrowser(pages([faRow(fa)], renderConfirmPage({ apid: fa.yahooId, dropChoices: team6.map((r) => ({ yahooId: r.yahooId, name: r.name })) }).replace('method="post"', 'method="get"')));
    expect(await addDrop(getForm, { ...base(), kind: "add_drop", add: fa.id, drop: benchWr.id })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/method is get/) });
    expect(getForm.posts).toEqual([]);
  });
  it("refuses to drop a locked, protected or absent player, and a player already on the roster is not added twice", async () => {
    const lockedPages = { ...pages([faRow(fa)]), [teamUrl]: renderTeamPage(team6, index, { locked: new Set([benchRow.yahooId]) }) };
    const locked = await addDrop(new RecordedBrowser(lockedPages), { ...base(), kind: "add_drop", add: fa.id, drop: benchWr.id });
    expect(locked).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/is locked/) });
    const protectedDrop = await addDrop(new RecordedBrowser(pages([faRow(fa)])), { ...base(), kind: "add_drop", add: fa.id, drop: benchWr.id, protectedPlayerIds: [benchWr.id] });
    expect(protectedDrop).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/protected player/) });
    const absent = await addDrop(new RecordedBrowser(pages([faRow(fa)])), { ...base(), kind: "add_drop", add: fa.id, drop: fa2.id });
    expect(absent).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/not on the roster/) });
    const dup = await addDrop(new RecordedBrowser(pages([faRow(fa)])), { ...base(), kind: "add_drop", add: benchWr.id, drop: benchWr.id });
    expect(dup).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/already on the roster/) });
    expect(await addDrop(new RecordedBrowser(pages([faRow(fa)])), { ...base(), kind: "add", add: fa.id, drop: benchWr.id })).toMatchObject({ outcome: "failed", reason: expect.stringMatching(/use add_drop/) });
  });
  it("fails without posting when the confirmation page has no form, and fails after posting when the re-read shows nothing", async () => {
    const noForm = new RecordedBrowser(pages([faRow(fa)], renderConfirmPage({ noForm: true })));
    expect(await addDrop(noForm, { ...base(), kind: "add_drop", add: fa.id, drop: benchWr.id })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/no transaction form/) });
    expect(noForm.posts).toEqual([]);
    const unchanged = new RecordedBrowser(pages([faRow(fa)]), () => "<html>ok</html>");
    expect(await addDrop(unchanged, { ...base(), kind: "add_drop", add: fa.id, drop: benchWr.id })).toMatchObject({ outcome: "failed", posted: true, reason: expect.stringMatching(/re-read does not show/), detail: { addedShows: false, droppedShows: true } });
    expect(unchanged.posts).toHaveLength(1);
  });
  it("posts nothing when the confirmation form has no submit control (audit B-38)", async () => {
    const noSubmit = renderConfirmPage({ apid: fa.yahooId, dropChoices: team6.map((r) => ({ yahooId: r.yahooId, name: r.name })) }).replace(/<input type="submit"[^>]*>/g, "").replace(/<button\b[^>]*>[^<]*<\/button>/g, "");
    const form = parseTransactionForm(noSubmit)!;
    expect(form.submit).toBeUndefined();
    expect(buildTransactionBody(form, { drop: benchRow.yahooId })).toMatchObject({ ok: false, problems: ["no submit control on the confirmation form"] });
    const browser = new RecordedBrowser(pages([faRow(fa)], noSubmit));
    expect(await addDrop(browser, { ...base(), kind: "add_drop", add: fa.id, drop: benchWr.id })).toMatchObject({ outcome: "failed", posted: false, reason: "could not build the confirmation request", detail: ["no submit control on the confirmation form"] });
    expect(browser.posts).toEqual([]);
  });
  it("posts nothing when the week on the team page cannot be read (audit B-36)", async () => {
    // Yahoo's week selector gone from the page: the guard used to pass, and the move was posted for whatever week showed.
    const noWeek = renderTeamPage(team6, index).replace(/<select name="week">.*?<\/select>/s, "");
    expect(parseTeamPage(noWeek).week).toBeUndefined();
    const browser = new RecordedBrowser({ ...pages([faRow(fa)]), [teamUrl]: noWeek });
    expect(await addDrop(browser, { ...base(), kind: "add_drop", add: fa.id, drop: benchWr.id })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/could not read the week/) });
    expect(browser.posts).toEqual([]);
  });
  it("never reads a claim confirmed from the pending-claims block while that block is not verified on a real page (audit R-07)", async () => {
    // The default (what the executor passes today): the claim is posted from the verified add page, then ends failed
    // "posted, unverified" whether or not the guessed block names the player.
    for (const named of [true, false]) {
      const b = new RecordedBrowser(pages([faRow(fa, "W (Wed)")]), (_u, _b, p) => {
        if (named) p.set(teamUrl, renderTeamPage(team6, index, { pendingClaims: [fa.yahooId!] }));
      });
      const r = await addDrop(b, { ...base(), kind: "waiver_claim", add: fa.id, drop: benchWr.id });
      expect(r).toMatchObject({ outcome: "failed", posted: true, reason: expect.stringMatching(new RegExp(`^posted, unverified: .*not verified on a real page \\(it ${named ? "seems to name him" : "does not name him"}\\)\\. Check Yahoo's pending claims$`)) });
      expect(b.posts).toHaveLength(1);
    }
    // A claim the block seems to show before any post: still never filed twice, and never confirmed from it.
    const pending = new RecordedBrowser({ ...pages([faRow(fa, "W (Wed)")]), [teamUrl]: renderTeamPage(team6, index, { pendingClaims: [fa.yahooId!] }) });
    expect(await addDrop(pending, { ...base(), kind: "add_drop", add: fa.id, drop: benchWr.id, claimIfOnWaivers: true })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/seems to be pending on Yahoo already .*nothing posted/) });
    expect(pending.posts).toEqual([]);
  });
  it("places a waiver claim and confirms it only from a pending-claims block", async () => {
    const claimed = new RecordedBrowser(pages([faRow(fa, "W (Wed)")]), (_u, _b, p) => {
      p.set(teamUrl, renderTeamPage(team6, index, { pendingClaims: [fa.yahooId!] }));
    });
    expect(await addDrop(claimed, { ...base(), trustPendingClaims: true, kind: "waiver_claim", add: fa.id, drop: benchWr.id })).toMatchObject({ outcome: "confirmed", posted: true, claim: true, added: fa.id, dropped: benchWr.id });
    const silent = new RecordedBrowser(pages([faRow(fa, "W (Wed)")]), () => "<html>ok</html>");
    expect(await addDrop(silent, { ...base(), trustPendingClaims: true, kind: "waiver_claim", add: fa.id, drop: benchWr.id })).toMatchObject({ outcome: "failed", posted: true, reason: expect.stringMatching(/no pending claim/) });
  });
  it("confirms a claim only from the re-read, never from the post's own answer (audit BUG-189)", async () => {
    // Yahoo answers the post with its claim page again, an error under its "Submit Waiver Claim" heading naming the player;
    // the re-read shows no pending claim.
    const refused = `<html><body><div class="claim"><h2>Submit Waiver Claim</h2><p class="error">Your claim could not be processed.</p><a href="https://sports.yahoo.com/nfl/players/${fa.yahooId}">${fa.name}</a></div></body></html>`;
    expect(parsePendingClaims(refused)).toEqual([]);
    const browser = new RecordedBrowser(pages([faRow(fa, "W (Wed)")]), () => refused);
    expect(await addDrop(browser, { ...base(), trustPendingClaims: true, kind: "waiver_claim", add: fa.id, drop: benchWr.id })).toMatchObject({ outcome: "failed", posted: true, reason: expect.stringMatching(/no pending claim/) });
    // Even a pending block in the answer is not the re-read: only the team page read after the post confirms.
    const answerOnly = new RecordedBrowser(pages([faRow(fa, "W (Wed)")]), () => renderTeamPage(team6, index, { pendingClaims: [fa.yahooId!] }));
    expect(await addDrop(answerOnly, { ...base(), trustPendingClaims: true, kind: "waiver_claim", add: fa.id, drop: benchWr.id })).toMatchObject({ outcome: "failed", posted: true, reason: expect.stringMatching(/no pending claim/) });
  });
  it("files an approved add_drop of a player on waivers as a claim only when asked, confirmed only from a pending-claims block", async () => {
    const claimed = new RecordedBrowser(pages([faRow(fa, "W (Wed)")]), (_u, _b, p) => {
      p.set(teamUrl, renderTeamPage(team6, index, { pendingClaims: [fa.yahooId!] }));
    });
    expect(await addDrop(claimed, { ...base(), trustPendingClaims: true, kind: "add_drop", add: fa.id, drop: benchWr.id, claimIfOnWaivers: true })).toMatchObject({ outcome: "confirmed", posted: true, claim: true, added: fa.id, dropped: benchWr.id });
    expect(claimed.posts).toHaveLength(1);
    // Not asked (a move for this week only, or a caller that did not say): refused before anything is posted.
    for (const claimIfOnWaivers of [false, undefined]) {
      const stream = new RecordedBrowser(pages([faRow(fa, "W (Wed)")]));
      expect(await addDrop(stream, { ...base(), trustPendingClaims: true, kind: "add_drop", add: fa.id, drop: benchWr.id, claimIfOnWaivers })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/on waivers \(W \(Wed\)\); not filed as a claim/) });
      expect(stream.posts).toEqual([]);
    }
    // The claim does not move anyone yet: a re-read that still shows the old roster and no claim is a failed write, not a success.
    const silent = new RecordedBrowser(pages([faRow(fa, "W (Wed)")]), () => "<html>ok</html>");
    expect(await addDrop(silent, { ...base(), trustPendingClaims: true, kind: "add_drop", add: fa.id, drop: benchWr.id, claimIfOnWaivers: true })).toMatchObject({ outcome: "failed", posted: true, reason: expect.stringMatching(/no pending claim/) });
    // A claim already pending for the player that another of our moves placed is not filed again, for an add_drop or a
    // waiver_claim row; without one (audit BUG-043) it is this move's own earlier save, confirmed from the read, nothing posted.
    for (const kind of ["add_drop", "waiver_claim"] as const) {
      const pending = new RecordedBrowser({ ...pages([faRow(fa, "W (Wed)")]), [teamUrl]: renderTeamPage(team6, index, { pendingClaims: [fa.yahooId!] }) });
      expect(await addDrop(pending, { ...base(), trustPendingClaims: true, kind, add: fa.id, drop: benchWr.id, claimIfOnWaivers: true, claimedByOtherMoves: [fa.id] })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/already pending on Yahoo \(an earlier move\)/) });
      // Its drop is not on the page, so it is not claimed as this row's (audit BUG-190): `dropped` stays empty.
      const own = await addDrop(pending, { ...base(), trustPendingClaims: true, kind, add: fa.id, drop: benchWr.id, claimIfOnWaivers: true, claimedByOtherMoves: [fa2.id] });
      expect(own).toMatchObject({ outcome: "confirmed", posted: false, claim: true, added: fa.id, alreadyPending: true });
      expect(own).not.toHaveProperty("dropped", benchWr.id);
      expect(pending.posts).toEqual([]);
    }
    // A stream (never filed as a claim) does not take someone's pending claim for its own.
    const streamPending = new RecordedBrowser({ ...pages([faRow(fa, "W (Wed)")]), [teamUrl]: renderTeamPage(team6, index, { pendingClaims: [fa.yahooId!] }) });
    expect(await addDrop(streamPending, { ...base(), trustPendingClaims: true, kind: "add_drop", add: fa.id, drop: benchWr.id, claimIfOnWaivers: false })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/not filed as a claim/) });
    // The guards still hold before anything is posted: a protected or locked drop is refused as for a free agent.
    const protectedDrop = new RecordedBrowser(pages([faRow(fa, "W (Wed)")]));
    expect(await addDrop(protectedDrop, { ...base(), trustPendingClaims: true, kind: "add_drop", add: fa.id, drop: benchWr.id, protectedPlayerIds: [benchWr.id], claimIfOnWaivers: true })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/protected player/) });
    expect(protectedDrop.posts).toEqual([]);
  });
  it("refuses to drop a player who is the drop in a claim Yahoo still shows pending, and drops him once the claim is gone", async () => {
    const committed = [{ add: fa2.id, drop: benchWr.id }];
    const pendingPage = { ...pages([faRow(fa)]), [teamUrl]: renderTeamPage(team6, index, { pendingClaims: [fa2.yahooId!] }) };
    const blocked = new RecordedBrowser(pendingPage);
    expect(await addDrop(blocked, { ...base(), kind: "add_drop", add: fa.id, drop: benchWr.id, pendingClaimDrops: committed })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/drop in a waiver claim still pending/) });
    expect(blocked.posts).toEqual([]);
    // The claim has been processed (no pending block names it): the drop goes ahead as usual.
    const browser = new RecordedBrowser(pages([faRow(fa)]), (_u, _b, p) => {
      p.set(teamUrl, renderTeamPage(afterAddDrop(team6, fa, benchRow.yahooId), index));
    });
    expect(await addDrop(browser, { ...base(), kind: "add_drop", add: fa.id, drop: benchWr.id, pendingClaimDrops: committed })).toMatchObject({ outcome: "confirmed", posted: true });
  });
  it("stops at a login page on the players list or the confirmation page", async () => {
    // Yahoo's sign-in form stops the whole pass before anything is posted (the move keeps its approval).
    const login = renderTeamPage([], index, { login: true });
    const onList = new RecordedBrowser({ ...pages([faRow(fa)]), [listUrl("WR")]: login });
    await expect(addDrop(onList, { ...base(), kind: "add_drop", add: fa.id, drop: benchWr.id })).rejects.toBeInstanceOf(LoginRequiredError);
    const onConfirm = new RecordedBrowser({ ...pages([faRow(fa)]), [confirmUrl]: login });
    await expect(addDrop(onConfirm, { ...base(), kind: "add_drop", add: fa.id, drop: benchWr.id })).rejects.toBeInstanceOf(LoginRequiredError);
    expect([...onList.posts, ...onConfirm.posts]).toEqual([]);
    // A page that only links to login.yahoo.com is not proof of a sign-in: that move fails on its content, the pass goes on.
    const linkOnly = new RecordedBrowser({ ...pages([faRow(fa)]), [listUrl("WR")]: `<html><body><a href="https://login.yahoo.com/">Sign in</a></body></html>` });
    expect(await addDrop(linkOnly, { ...base(), kind: "add_drop", add: fa.id, drop: benchWr.id })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/no player rows/) });
  });
  it("goes through signed-in pages that carry Yahoo's top bar (its login.yahoo.com links, as on Kyle's real Week 5 page)", async () => {
    // The links in the real page's #ybar: account, add account, sign out. A signed-in players list or confirmation page
    // has no roster tables, so the loose team-page test would have read them as a sign-in and failed every pickup.
    const topBar = `<div id="ybar"><a href="https://login.yahoo.com/?.crumb=&amp;as=1&amp;login=&amp;src=sports&amp;.done=">Sign in</a><a href="https://login.yahoo.com/myaccount/overview/?src=sports">Account</a><a href="https://login.yahoo.com/account/logout?logout_all=1&amp;src=sports">Sign out</a></div>`;
    const withBar = (html: string) => html.replace("<body>", `<body>${topBar}`);
    const p = pages([faRow(fa)]);
    const browser = new RecordedBrowser({ ...p, [listUrl("WR")]: withBar(p[listUrl("WR")]!), [confirmUrl]: withBar(p[confirmUrl]!) }, (_u, _b, pg) => {
      pg.set(teamUrl, renderTeamPage(afterAddDrop(team6, fa, benchRow.yahooId), index));
    });
    expect(await addDrop(browser, { ...base(), kind: "add_drop", add: fa.id, drop: benchWr.id })).toMatchObject({ outcome: "confirmed", posted: true });
    expect(browser.posts).toHaveLength(1);
  });
  it("holds the move (approval kept, nothing posted) when Yahoo will not show a page for now, and fails it on a 404", async () => {
    const statusOf = (url: string, status: number) => {
      const b = new RecordedBrowser(pages([faRow(fa)]));
      const get = b.get.bind(b);
      b.get = async (u) => ({ ...(await get(u)), ...(u === url ? { status, html: "<html>error</html>" } : {}) });
      return b;
    };
    for (const url of [teamUrl, listUrl("WR"), confirmUrl]) {
      for (const status of [500, 999]) {
        const b = statusOf(url, status);
        await expect(addDrop(b, { ...base(), kind: "add_drop", add: fa.id, drop: benchWr.id })).rejects.toBeInstanceOf(PageUnavailableError);
        expect(b.posts).toEqual([]);
      }
    }
    for (const status of [404, 400, 405, 422]) {
      const wrong = statusOf(confirmUrl, status);
      expect(await addDrop(wrong, { ...base(), kind: "add_drop", add: fa.id, drop: benchWr.id })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(String(status)) });
    }
    for (const status of [403, 429, 503]) {
      await expect(addDrop(statusOf(listUrl("WR"), status), { ...base(), kind: "add_drop", add: fa.id, drop: benchWr.id })).rejects.toBeInstanceOf(PageUnavailableError);
    }
    // A 200 page that is not the team page (Yahoo's "Something went wrong") is not proof of anything either: held.
    const errorPage = new RecordedBrowser({ ...pages([faRow(fa)]), [teamUrl]: "<html><body>Something went wrong.</body></html>" });
    await expect(addDrop(errorPage, { ...base(), kind: "add_drop", add: fa.id, drop: benchWr.id })).rejects.toBeInstanceOf(PageUnavailableError);
  });
  it("confirms from the first read a move Yahoo already shows (a save whose ledger write was cut off), posting nothing (audit BUG-043)", async () => {
    // add_drop: the added player is on the roster and the dropped one gone; no players list, no confirmation page, no post.
    const done = new RecordedBrowser({ [teamUrl]: renderTeamPage(afterAddDrop(team6, fa, benchRow.yahooId), index) });
    const got: string[] = [];
    const get = done.get.bind(done);
    done.get = async (u) => (got.push(u), get(u));
    expect(await addDrop(done, { ...base(), kind: "add_drop", add: fa.id, drop: benchWr.id })).toMatchObject({ outcome: "confirmed", posted: false, added: fa.id, dropped: benchWr.id, claim: false });
    expect(got).toEqual([teamUrl]);
    expect(done.posts).toEqual([]);
    // A drop: the player is gone. An add (a roster with room): the player is there.
    const dropped = new RecordedBrowser({ [teamUrl]: renderTeamPage(team6.filter((r) => r.yahooId !== benchRow.yahooId), index) });
    expect(await addDrop(dropped, { ...base(), kind: "drop", drop: benchWr.id })).toMatchObject({ outcome: "confirmed", posted: false, dropped: benchWr.id, added: undefined });
    expect(dropped.posts).toEqual([]);
    // With the size of the roster at the latest import: the whole roster minus him still confirms; a page cut short
    // (half the rows, him among the missing) is never "already dropped" (audit, Dec 1 2026).
    expect(await addDrop(new RecordedBrowser({ [teamUrl]: renderTeamPage(team6.filter((r) => r.yahooId !== benchRow.yahooId), index) }), { ...base(), kind: "drop", drop: benchWr.id, expectedRosterSize: team6.length })).toMatchObject({ outcome: "confirmed", posted: false });
    const cut = new RecordedBrowser({ [teamUrl]: renderTeamPage(team6.filter((r) => r.yahooId !== benchRow.yahooId).slice(0, Math.floor(team6.length / 2)), index) });
    const short = await addDrop(cut, { ...base(), kind: "drop", drop: benchWr.id, expectedRosterSize: team6.length });
    expect(short.outcome).not.toBe("confirmed");
    expect(cut.posts).toEqual([]);
    const added = new RecordedBrowser({ [teamUrl]: renderTeamPage(afterAddDrop(team6, fa, benchRow.yahooId), index) });
    expect(await addDrop(added, { ...base(), kind: "add", add: fa.id })).toMatchObject({ outcome: "confirmed", posted: false, added: fa.id });
    // Half of it is not the move: the player came some other way while the drop is still there, so it is refused as before.
    const half = new RecordedBrowser({ [teamUrl]: renderTeamPage([...team6, ...afterAddDrop([], fa, "")], index) });
    expect(await addDrop(half, { ...base(), kind: "add_drop", add: fa.id, drop: benchWr.id })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/already on the roster/) });
    expect(half.posts).toEqual([]);
  });
  it("drops a defense by its numeric Yahoo id, never its DEF:<name> key (audit BUG-015)", async () => {
    const defRow = team6.find((r) => r.yahooId.startsWith("DEF:"))!;
    const def = current.players.find((p) => p.position === "DEF")!;
    const ids = { [defRow.yahooId]: "100004" };
    // A drop through the dropplayer page: the address and the posted dpid carry 100004.
    const dropUrl = dropPlayerUrl(ref, "100004");
    const browser = new RecordedBrowser({ [teamUrl]: renderTeamPage(team6, index, { defenseIds: ids }), [dropUrl]: renderConfirmPage({ dpid: "100004" }).replace("/addplayer", "/dropplayer") }, (_u, body, p) => {
      expect(body.get("dpid")).toBe("100004");
      p.set(teamUrl, renderTeamPage(team6.filter((r) => r !== defRow), index, { defenseIds: ids }));
    });
    expect(await addDrop(browser, { ...base(), kind: "drop", drop: def.id })).toMatchObject({ outcome: "confirmed", posted: true, dropped: def.id });
    expect(browser.posts).toHaveLength(1);
    // A defense stream: the add link gets dpid=100004, and the confirmation page's defense radio (a team link) is chosen.
    const bears: FreeAgentRow = { yahooId: "DEF:Bears", name: "Bears", team: "CHI", position: "DEF", availability: "FA" };
    const list = renderPlayersPage([bears]);
    const addHref = parsePlayersPage(list).rows[0]!.addUrl!;
    const confirmUrl = `https://football.fantasysports.yahoo.com${addHref}&dpid=100004`;
    const stream = new RecordedBrowser(
      { [teamUrl]: renderTeamPage(team6, index, { defenseIds: ids }), [listUrl("DEF")]: list, [confirmUrl]: renderConfirmPage({ apid: "1000", dropChoices: [{ yahooId: "100004", name: "Bengals", team: true }, { yahooId: benchRow.yahooId, name: benchRow.name }] }) },
      (_u, body, p) => {
        expect(body.get("dpid")).toBe("100004");
        p.set(teamUrl, renderTeamPage([...team6.filter((r) => r !== defRow), { ...defRow, yahooId: "DEF:Bears", name: "Bears" }], index));
      },
    );
    expect(await addDrop(stream, { ...base(), kind: "add_drop", add: "DEF:CHI", drop: def.id })).toMatchObject({ outcome: "confirmed", posted: true, added: "DEF:CHI", dropped: def.id });
    expect(stream.posts).toHaveLength(1);
    // A defense row the page gives no numeric id: refused before anything is posted, not sent as dpid=DEF:Bengals.
    const noId = new RecordedBrowser({ [teamUrl]: renderTeamPage(team6, index), [dropPlayerUrl(ref, defRow.yahooId)]: renderConfirmPage({ dpid: defRow.yahooId }) });
    expect(await addDrop(noId, { ...base(), kind: "drop", drop: def.id })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/no Yahoo id for this row/) });
    expect(noId.posts).toEqual([]);
  });
});
