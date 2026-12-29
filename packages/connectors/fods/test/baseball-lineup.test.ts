/**
 * Gwinnett's lineup and roster moves on FODS's baseball side, against Kyle's real pages (the Lineup page of Fri Dec 11
 * 2026, the roster of Dec 10; read only, nothing was posted). `RecordedBrowser` plays the pages back: nothing here
 * reaches FODS.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  assertAllowedWrite,
  BASEBALL_LINEUP_SUBMIT_URL,
  BASEBALL_STARTING_SLOTS,
  baseballLineupProblems,
  baseballLineupUrl,
  baseballMoveProblems,
  baseballMoveUrl,
  baseballRosterStatus,
  baseballSlotCaps,
  baseballStarters,
  baseballUrls,
  buildBaseballLineupForm,
  displayName,
  FodsBrowserUnavailableError,
  footnoteCaps,
  ForbiddenWriteError,
  LoginRequiredError,
  lineupFlash,
  moveBaseballPlayer,
  optionsUsed,
  parseBaseballLineupPage,
  parseBaseballRoster,
  RecordedBrowser,
  setBaseballLineup,
  slotCapDisagreements,
} from "../src/index";

const fx = (name: string) => readFileSync(new URL(`../../../../fixtures/baseball/fods/${name}`, import.meta.url), "utf8");
const lineupHtml = fx("lineup-2026-12-11.html");
const rosterHtml = fx("roster-gwinnett-2026-12-10.html");
const GWINNETT = "1db017ca-548e-4e3c-a419-863e4981d64d";
const ruleset = JSON.parse(readFileSync(new URL("../../../../leagues/baseball/ruleset.v1.json", import.meta.url), "utf8")) as {
  roster: { starters: Array<{ slot: string; count: number }> };
};
const ID = {
  cronenworth: "b22d90f9-3c29-4403-b95c-c7095968a5f0",
  marte: "e3a4d6f2-a639-4d7d-9fb3-a5585f5bc465",
  semien: "e386cc8f-a3bc-4960-90de-96d7c63a262b",
  martinez: "2bcbfaa8-7b78-482e-a76a-d301055e97f2",
  webb: "1351c2b9-a050-4e2e-8c4c-5a168cfba68a",
  cole: "e5a0aeb7-8bb3-4016-9043-1f2062b514de",
  musgrove: "ffe58a65-4738-489c-87ff-982350c0ea5d",
  muncy: "ccbfa5e8-c1b0-40ae-8e50-d48881d69067",
  pages: "85648164-a8a4-4e79-86d7-a7c69ff62d14",
};

/** The page with one player's select showing another slot (what FODS would show after a save). */
function withSlot(html: string, id: string, slot: string): string {
  return html.replace(new RegExp(`(<select name="slot\\[${id}\\]">)([\\s\\S]*?)(</select>)`), (_m, open: string, body: string, close: string) => {
    const opts = body.replace(/ selected=""/g, "").replace(`<option value="${slot}">`, `<option value="${slot}" selected="">`);
    return open + opts + close;
  });
}
/** The page with a player's row locked (his first pitch has passed). */
function locked(html: string, id: string): string {
  return html.replace(new RegExp(`<tr>(<td class="player-name">[^<]*</td>(?:(?!</tr>).)*slot\\[${id}\\])`), '<tr class="locked">$1');
}

describe("the Lineup page", () => {
  const page = parseBaseballLineupPage(lineupHtml);

  it("reads Gwinnett's form: the team, the day, 40 rows, FODS's own eligibility per row", () => {
    expect(page.teamId).toBe(GWINNETT);
    expect(page.date).toBe("2026-12-11");
    expect(page.teamName).toBe("Gwinnett Stripers");
    expect(page.league).toBe("AAA");
    expect(page.action).toBe("/baseball/lineup/submit");
    expect(page.rows).toHaveLength(40);
    const cron = page.rows.find((r) => r.id === ID.cronenworth)!;
    expect(cron).toMatchObject({ name: "Jake Cronenworth", listedName: "Cronenworth, Jake", positions: ["1B", "2B", "3B"], mlbTeam: "SD", slot: "BENCH", options: ["1B", "2B", "3B", "UT", "BENCH"], locked: false, il: false, minors: false, sent: true });
    expect(page.rows.find((r) => r.id === ID.martinez)).toMatchObject({ name: "Nick Martinez", positions: ["SP", "RP"], mlbTeam: "(N/A)", options: ["SP", "RP", "BENCH"] });
    expect(page.rows.find((r) => r.id === ID.musgrove)).toMatchObject({ slot: "MINORS", minors: true });
    expect(page.rows.filter((r) => r.minors)).toHaveLength(15);
    expect(baseballStarters(page)).toEqual([]);
  });

  it("reads the footnote's counts: 1 SP on FODS where the CBA says 2, so a lineup uses the smaller", () => {
    expect(page.caps).toEqual({ C: 1, "1B": 1, "2B": 1, "3B": 1, SS: 1, OF: 3, UT: 1, SP: 1, RP: 4 });
    expect(baseballSlotCaps(page, ruleset).SP).toBe(1);
    expect(slotCapDisagreements(page, ruleset)).toEqual([{ slot: "SP", page: 1, ruleset: 2 }]);
    expect(footnoteCaps("no footnote")).toEqual({});
  });

  it("turns FODS's listed names around", () => {
    expect(displayName("Gipson-Long, Sawyer")).toBe("Sawyer Gipson-Long");
    expect(displayName("Hall, DL")).toBe("DL Hall");
    expect(displayName("Ichiro")).toBe("Ichiro");
  });

  it("refuses a minors player, a slot FODS does not offer, a locked row and a count past the smaller cap", () => {
    const caps = baseballSlotCaps(page, ruleset);
    expect(baseballLineupProblems(page, [{ playerId: ID.musgrove, slot: "SP" }], caps)[0]).toMatch(/minors are a roster move/);
    expect(baseballLineupProblems(page, [{ playerId: ID.marte, slot: "SS" }], caps)[0]).toMatch(/cannot play SS/);
    expect(baseballLineupProblems(page, [{ playerId: ID.webb, slot: "SP" }, { playerId: ID.cole, slot: "SP" }], caps)).toEqual(["2 players at SP, where the lineup holds 1"]);
    const lockedPage = parseBaseballLineupPage(locked(lineupHtml, ID.marte));
    expect(lockedPage.rows.find((r) => r.id === ID.marte)!.locked).toBe(true);
    expect(baseballLineupProblems(lockedPage, [{ playerId: ID.marte, slot: "2B" }], caps)[0]).toMatch(/locked/);
    expect(baseballLineupProblems(page, [{ playerId: ID.marte, slot: "2B" }, { playerId: ID.webb, slot: "SP" }], caps)).toEqual([]);
  });

  it("fails closed on every lock and injury sign a game day's page could use (audit X-04)", () => {
    const caps = baseballSlotCaps(page, ruleset);
    // The real off-day page: no row is locked, injured or held, and DL Hall's name is no injury tag.
    expect(page.rows.filter((r) => r.locked || r.il || r.held)).toEqual([]);
    const row = (id: string) => new RegExp(`<tr>(<td class="player-name">)([^<]*)(</td>(?:(?!</tr>).)*?)<select name="slot\\[${id}\\]">((?:(?!</select>).)*)</select>`);
    const marte = (html: string) => parseBaseballLineupPage(html).rows.find((r) => r.id === ID.marte)!;
    const variants: Record<string, string> = {
      // The page's own legend: a dot with the class "locked" beside the name.
      dot: lineupHtml.replace(row(ID.marte), '<tr>$1<span class="dot locked"></span>$2$3<select name="slot[' + ID.marte + ']">$4</select>'),
      icon: lineupHtml.replace(row(ID.marte), '<tr>$1<span class="lock-icon">🔒</span>$2$3<select name="slot[' + ID.marte + ']">$4</select>'),
      disabled: lineupHtml.replace(row(ID.marte), '<tr>$1$2$3<select name="slot[' + ID.marte + ']" disabled>$4</select><input type="hidden" name="slot[' + ID.marte + ']" value="BENCH">'),
      hidden: lineupHtml.replace(row(ID.marte), '<tr>$1$2$3<input type="hidden" name="slot[' + ID.marte + ']" value="BENCH">'),
      data: lineupHtml.replace(row(ID.marte), '<tr data-locked="true">$1$2$3<select name="slot[' + ID.marte + ']">$4</select>'),
    };
    for (const [how, html] of Object.entries(variants)) {
      expect(marte(html).locked, how).toBe(true);
      expect(baseballLineupProblems(parseBaseballLineupPage(html), [{ playerId: ID.marte, slot: "2B" }], caps)[0], how).toMatch(/locked|not part of the page's form/);
    }
    expect(marte(variants.icon!).name).toBe("Ketel Marte");
    // The legend's "MINORS / IR": a row at an IR slot, or tagged by class, is injured and never moved.
    const ir = lineupHtml.replace(row(ID.marte), (_m, a: string, b: string, c: string, opts: string) => `<tr>${a}${b}${c}<select name="slot[${ID.marte}]">${opts.replace(/ selected=""/g, "")}<option value="IR" selected="">IR</option></select>`);
    expect(marte(ir)).toMatchObject({ slot: "IR", il: true, locked: false });
    expect(baseballLineupProblems(parseBaseballLineupPage(ir), [{ playerId: ID.marte, slot: "UT" }], caps)[0]).toMatch(/injured list is a roster move/);
    const tagged = lineupHtml.replace(row(ID.marte), '<tr>$1$2 <span class="badge ir">IR</span>$3<select name="slot[' + ID.marte + ']">$4</select>');
    expect(marte(tagged).il).toBe(true);
    // A selected slot the reader does not know: held where it is.
    const odd = lineupHtml.replace(row(ID.marte), (_m, a: string, b: string, c: string, opts: string) => `<tr>${a}${b}${c}<select name="slot[${ID.marte}]">${opts.replace(/ selected=""/g, "")}<option value="DL" selected="">DL</option></select>`);
    expect(marte(odd)).toMatchObject({ slot: "DL", held: expect.stringMatching(/"DL", a slot the reader does not know/) });
    expect(baseballLineupProblems(parseBaseballLineupPage(odd), [{ playerId: ID.marte, slot: "2B" }], caps)[0]).toMatch(/a slot the reader does not know/);
  });

  it("refuses a wanted lineup naming one player twice, before anything is posted (audit B-29)", async () => {
    const caps = baseballSlotCaps(page, ruleset);
    const twice = [{ playerId: ID.marte, slot: "2B" }, { playerId: ID.marte, slot: "BENCH" }];
    expect(baseballLineupProblems(page, twice, caps)).toEqual([expect.stringMatching(/named 2 times in the wanted lineup/)]);
    const b = new RecordedBrowser({ [baseballLineupUrl({ teamId: GWINNETT, date: page.date })]: lineupHtml }, () => '<main><div class="flash flash-ok">Lineup saved.</div></main>');
    const r = await setBaseballLineup(b, { ownTeamId: GWINNETT, date: page.date, lineup: twice, ruleset });
    expect(r).toMatchObject({ outcome: "failed", posted: false });
    expect(b.posts).toEqual([]);
  });

  it("builds the form the page sends: team_id, date and every row's slot, the wanted ones changed", () => {
    const f = buildBaseballLineupForm(page, [{ playerId: ID.marte, slot: "2B" }]);
    expect(f.team_id).toBe(GWINNETT);
    expect(f.date).toBe("2026-12-11");
    expect(Object.keys(f).filter((k) => k.startsWith("slot["))).toHaveLength(40);
    expect(f[`slot[${ID.marte}]`]).toBe("2B");
    expect(f[`slot[${ID.musgrove}]`]).toBe("MINORS");
    expect(f[`slot[${ID.cronenworth}]`]).toBe("BENCH");
  });

  it("reads FODS's flash", () => {
    expect(lineupFlash('<div class="flash flash-err">Too many SP</div>')).toEqual({ error: "Too many SP" });
    expect(lineupFlash('<div class="flash flash-ok">Lineup saved.</div>')).toEqual({ ok: "Lineup saved." });
  });
});

describe("saving the lineup", () => {
  const url = baseballLineupUrl({ teamId: GWINNETT, date: "2026-12-11" });
  const wanted = [
    { playerId: ID.marte, slot: "2B" },
    { playerId: ID.webb, slot: "SP" },
  ];

  it("posts the page's own form and confirms from the re-read", async () => {
    const b = new RecordedBrowser({ [url]: lineupHtml }, (u, _body, pages) => {
      if (u === BASEBALL_LINEUP_SUBMIT_URL) pages.set(url, withSlot(withSlot(lineupHtml, ID.marte, "2B"), ID.webb, "SP"));
      return '<main><div class="flash flash-ok">Lineup saved.</div></main>';
    });
    const r = await setBaseballLineup(b, { ownTeamId: GWINNETT, date: "2026-12-11", lineup: wanted, ruleset });
    expect(r.outcome).toBe("confirmed");
    if (r.outcome !== "confirmed") return;
    expect(r.posted).toBe(true);
    expect(r.moves).toEqual([
      { playerId: ID.marte, name: "Ketel Marte", from: "BENCH", to: "2B" },
      { playerId: ID.webb, name: "Logan Webb", from: "BENCH", to: "SP" },
    ]);
    expect(b.posts).toHaveLength(1);
    const body = b.posts[0]!.body as Record<string, string>;
    expect(body.encoding).toBe("urlencoded");
    expect(body[`slot[${ID.webb}]`]).toBe("SP");
  });

  it("fails, posted, when the re-read does not show the save", async () => {
    const b = new RecordedBrowser({ [url]: lineupHtml });
    const r = await setBaseballLineup(b, { ownTeamId: GWINNETT, date: "2026-12-11", lineup: wanted, ruleset });
    expect(r).toMatchObject({ outcome: "failed", posted: true, reason: "posted, but the re-read does not show every wanted slot" });
  });

  it("fails, posted, on FODS's refusal", async () => {
    const b = new RecordedBrowser({ [url]: lineupHtml }, () => '<main><div class="flash flash-err">Lineup is locked.</div></main>');
    const r = await setBaseballLineup(b, { ownTeamId: GWINNETT, date: "2026-12-11", lineup: wanted, ruleset });
    expect(r).toMatchObject({ outcome: "failed", posted: true, reason: "FODS refused the lineup: Lineup is locked." });
  });

  it("posts nothing for another team's page, another day, or an illegal lineup", async () => {
    const other = "2a0cf61e-53b3-4a94-a9c6-fbdc4888db03";
    const b1 = new RecordedBrowser({ [baseballLineupUrl({ teamId: other, date: "2026-12-11" })]: lineupHtml });
    expect(await setBaseballLineup(b1, { ownTeamId: other, date: "2026-12-11", lineup: wanted })).toMatchObject({ outcome: "failed", posted: false });
    const b2 = new RecordedBrowser({ [baseballLineupUrl({ teamId: GWINNETT, date: "2026-12-12" })]: lineupHtml });
    expect(await setBaseballLineup(b2, { ownTeamId: GWINNETT, date: "2026-12-12", lineup: wanted })).toMatchObject({ outcome: "failed", posted: false, reason: "the page shows 2026-12-11, not the wanted 2026-12-12" });
    const b3 = new RecordedBrowser({ [url]: lineupHtml });
    const r3 = await setBaseballLineup(b3, { ownTeamId: GWINNETT, date: "2026-12-11", lineup: [...wanted, { playerId: ID.cole, slot: "SP" }], ruleset });
    expect(r3).toMatchObject({ outcome: "failed", posted: false });
    expect(b1.posts.length + b2.posts.length + b3.posts.length).toBe(0);
  });

  it("saves the lineup the caller gives instead when the wanted one cannot go on the page as read, checked the same (audit D-20)", async () => {
    const lockedHtml = locked(lineupHtml, ID.marte);
    const after = (pages: Map<string, string>) => pages.set(url, withSlot(lockedHtml, ID.webb, "SP"));
    const b = new RecordedBrowser({ [url]: lockedHtml }, (u, _body, pages) => {
      if (u === BASEBALL_LINEUP_SUBMIT_URL) after(pages);
      return '<main><div class="flash flash-ok">Lineup saved.</div></main>';
    });
    const seen: string[][] = [];
    const r = await setBaseballLineup(b, { ownTeamId: GWINNETT, date: "2026-12-11", lineup: wanted, ruleset, instead: (_page, problems) => (seen.push(problems), { lineup: [{ playerId: ID.webb, slot: "SP" }], note: "Ketel Marte left out" }) });
    expect(seen).toEqual([["Ketel Marte is locked (his game has started)"]]);
    expect(r).toMatchObject({ outcome: "confirmed", posted: true, moves: [{ playerId: ID.webb, to: "SP" }], instead: { note: "Ketel Marte left out", problems: ["Ketel Marte is locked (his game has started)"] } });
    expect((b.posts[0]!.body as Record<string, string>)[`slot[${ID.marte}]`]).toBe("BENCH");
    // An instead that cannot go either: nothing is posted.
    const b2 = new RecordedBrowser({ [url]: lockedHtml });
    const r2 = await setBaseballLineup(b2, { ownTeamId: GWINNETT, date: "2026-12-11", lineup: wanted, ruleset, instead: () => ({ lineup: [{ playerId: ID.marte, slot: "UT" }], note: "x" }) });
    expect(r2).toMatchObject({ outcome: "failed", posted: false });
    expect(b2.posts).toEqual([]);
    // No instead given: refused whole, as before.
    const b3 = new RecordedBrowser({ [url]: lockedHtml });
    expect(await setBaseballLineup(b3, { ownTeamId: GWINNETT, date: "2026-12-11", lineup: wanted, ruleset })).toMatchObject({ outcome: "failed", posted: false });
  });

  it("confirms without posting when nothing changes", async () => {
    const b = new RecordedBrowser({ [url]: lineupHtml });
    const r = await setBaseballLineup(b, { ownTeamId: GWINNETT, date: "2026-12-11", lineup: [{ playerId: ID.marte, slot: "BENCH" }] });
    expect(r).toMatchObject({ outcome: "confirmed", posted: false, moves: [] });
    expect(b.posts).toHaveLength(0);
  });
});

describe("the write gate for baseball", () => {
  it("lets the lineup and the free roster moves through, only when named", () => {
    expect(() => assertAllowedWrite("/baseball/lineup/submit", ["baseball-lineup"])).not.toThrow();
    expect(() => assertAllowedWrite("/baseball/lineup/submit")).toThrow(ForbiddenWriteError);
    for (const m of ["option", "26man", "40man", "il", "activate"]) expect(() => assertAllowedWrite(`/baseball/roster/move/${m}`, ["baseball-roster-move"])).not.toThrow();
  });
  it("refuses the moves that cost money or touch the player record, whatever is named", () => {
    for (const m of ["dfa", "waive", "restricted", "update-info", "position-swap", "trade-block"]) {
      expect(() => assertAllowedWrite(`/baseball/roster/move/${m}`, ["baseball-roster-move", "baseball-lineup"])).toThrow(ForbiddenWriteError);
    }
    expect(() => assertAllowedWrite("/admin/player/x/delete", ["baseball-roster-move"])).toThrow(ForbiddenWriteError);
  });
});

describe("roster moves", () => {
  const roster = parseBaseballRoster(rosterHtml);
  const url = baseballUrls.roster(GWINNETT);

  it("reads the options column", () => {
    expect(optionsUsed("0yr / 0s")).toEqual({ years: 0, thisSeason: 0 });
    expect(optionsUsed("2yr / 1s")).toEqual({ years: 2, thisSeason: 1 });
    expect(optionsUsed(undefined)).toBeUndefined();
  });

  it("checks each move against the roster as read (Dec 10: 26-man 25/26, 40-man 40/40, SP 6/6)", () => {
    expect(baseballMoveProblems(roster, rosterHtml, { ownTeamId: GWINNETT, playerId: ID.muncy, move: "option" })).toEqual([]);
    expect(baseballMoveProblems(roster, rosterHtml, { ownTeamId: GWINNETT, playerId: ID.pages, move: "26man" })).toEqual([]);
    const sp = roster.players.find((p) => p.status === "forty-minors" && p.positions.includes("SP"))!;
    expect(baseballMoveProblems(roster, rosterHtml, { ownTeamId: GWINNETT, playerId: sp.id, move: "26man" })).toEqual(["the 26-man already has 6 starting pitchers (max 6)"]);
    expect(baseballMoveProblems(roster, rosterHtml, { ownTeamId: GWINNETT, playerId: ID.muncy, move: "il", duration: "15" })).toEqual(["hitters go on the 10-day IL, not the 15-day"]);
    expect(baseballMoveProblems(roster, rosterHtml, { ownTeamId: GWINNETT, playerId: ID.muncy, move: "activate" })).toContain(`Max Muncy is not on the IL`);
    expect(baseballMoveProblems(roster, rosterHtml, { ownTeamId: "2a0cf61e-53b3-4a94-a9c6-fbdc4888db03", playerId: ID.muncy, move: "option" })[0]).toMatch(/not Gwinnett's own page/);
    // A counts bar that did not parse is no room (audit B-24): call-ups and activations are refused, an option is not.
    const noCounts = { ...roster, counts: {} };
    expect(baseballMoveProblems(noCounts, rosterHtml, { ownTeamId: GWINNETT, playerId: ID.pages, move: "26man" })).toEqual(['the roster page\'s "26-Man" count was not read: the move is not sent without it']);
    expect(baseballMoveProblems(noCounts, rosterHtml, { ownTeamId: GWINNETT, playerId: ID.muncy, move: "activate" })).toEqual(expect.arrayContaining([expect.stringMatching(/"26-Man" count was not read/), expect.stringMatching(/"40-Man" count was not read/)]));
    expect(baseballMoveProblems({ ...roster, counts: { ...roster.counts, "SP on 26-Man": { n: 6 } } }, rosterHtml, { ownTeamId: GWINNETT, playerId: sp.id, move: "26man" })).toEqual([expect.stringMatching(/"SP on 26-Man" count was not read/)]);
    expect(baseballMoveProblems(noCounts, rosterHtml, { ownTeamId: GWINNETT, playerId: ID.muncy, move: "option" })).toEqual([]);
  });

  it("reads the injured list by its own words first, and flags a status it does not know (audit B-28)", () => {
    expect(baseballRosterStatus("Active (26-Man)", "26-Man Roster")).toEqual({ status: "active", recognised: true });
    expect(baseballRosterStatus("40-Man (Minors)", "40-Man Roster")).toEqual({ status: "forty-minors", recognised: true });
    expect(baseballRosterStatus("40-Man (10-Day IL)", "40-Man Roster")).toEqual({ status: "il", recognised: true });
    expect(baseballRosterStatus("Active (IL)", "26-Man Roster")).toEqual({ status: "il", recognised: true });
    expect(baseballRosterStatus("60-Day IL", "Injured List")).toEqual({ status: "il", recognised: true });
    expect(baseballRosterStatus("Injured", "Somewhere")).toEqual({ status: "il", recognised: true });
    expect(baseballRosterStatus("Out", "Injured List")).toEqual({ status: "il", recognised: true });
    expect(baseballRosterStatus("Restricted List", "Other")).toEqual({ status: "restricted", recognised: true });
    expect(baseballRosterStatus("Taxi Squad", "Taxi")).toEqual({ status: "other", recognised: false });
    // A constructed row: Muncy worded "Active (10-Day IL)" reads as on the IL, so an activation passes the status
    // check and a second IL move is refused; a row worded in an unknown way is never moved.
    const row = /(data-player-id="ccbfa5e8-c1b0-40ae-8e50-d48881d69067"[\s\S]*?)Active \(26-Man\)/;
    const ilHtml = rosterHtml.replace(row, "$1Active (10-Day IL)");
    const il = parseBaseballRoster(ilHtml);
    expect(il.players.find((p) => p.id === ID.muncy)).toMatchObject({ status: "il", statusText: "Active (10-Day IL)" });
    expect(baseballMoveProblems(il, ilHtml, { ownTeamId: GWINNETT, playerId: ID.muncy, move: "il" })).toContain("Max Muncy is already on the IL");
    expect(baseballMoveProblems(il, ilHtml, { ownTeamId: GWINNETT, playerId: ID.muncy, move: "activate" })).not.toContain("Max Muncy is not on the IL");
    const oddHtml = rosterHtml.replace(row, "$1Taxi Squad");
    const odd = parseBaseballRoster(oddHtml);
    expect(odd.players.find((p) => p.id === ID.muncy)).toMatchObject({ status: "other", statusUnrecognised: true });
    expect(baseballMoveProblems(odd, oddHtml, { ownTeamId: GWINNETT, playerId: ID.muncy, move: "option" })).toEqual([expect.stringMatching(/status was not recognised \("Taxi Squad"/)]);
    expect(roster.players.some((p) => p.statusUnrecognised)).toBe(false);
  });

  it("sends the page's JSON and confirms from the re-read", async () => {
    const after = rosterHtml.replace(/(data-player-id="ccbfa5e8-c1b0-40ae-8e50-d48881d69067"[\s\S]*?)Active \(26-Man\)/, "$140-Man (Minors)");
    const b = new RecordedBrowser({ [url]: rosterHtml }, (u, _body, pages) => {
      if (u === baseballMoveUrl("option")) pages.set(url, after);
      return JSON.stringify({ ok: true });
    });
    const r = await moveBaseballPlayer(b, { ownTeamId: GWINNETT, playerId: ID.muncy, move: "option" });
    expect(r).toMatchObject({ outcome: "confirmed", player: "Max Muncy", from: "Active (26-Man)", to: "40-Man (Minors)" });
    expect(b.posts).toEqual([{ url: baseballMoveUrl("option"), body: { player_id: ID.muncy, team_id: GWINNETT } }]);
  });

  it("reports FODS's error and a re-read that did not change", async () => {
    const refused = new RecordedBrowser({ [url]: rosterHtml }, () => JSON.stringify({ error: "No options remaining" }));
    expect(await moveBaseballPlayer(refused, { ownTeamId: GWINNETT, playerId: ID.muncy, move: "option" })).toMatchObject({ outcome: "failed", posted: true, reason: "FODS refused the move: No options remaining" });
    const unchanged = new RecordedBrowser({ [url]: rosterHtml });
    expect(await moveBaseballPlayer(unchanged, { ownTeamId: GWINNETT, playerId: ID.muncy, move: "option" })).toMatchObject({ outcome: "failed", posted: true });
  });

  it("throws a sign-in or a browser that did not open on the first read, so the approved move is kept (audit BUG-012)", async () => {
    const input = { ownTeamId: GWINNETT, playerId: ID.muncy, move: "option" } as const;
    const signIn = new RecordedBrowser({ [url]: '<main><form action="/login"><input type="password" name="password"></form></main>' });
    await expect(moveBaseballPlayer(signIn, input)).rejects.toBeInstanceOf(LoginRequiredError);
    const down = { ...new RecordedBrowser(), get: async () => { throw new FodsBrowserUnavailableError("429 Too Many Requests"); } } as unknown as RecordedBrowser;
    await expect(moveBaseballPlayer(down, input)).rejects.toBeInstanceOf(FodsBrowserUnavailableError);
    expect(signIn.posts).toEqual([]);
    // Any other stop on the first read is still a failed move, with nothing posted.
    expect(await moveBaseballPlayer(new RecordedBrowser({}), input)).toMatchObject({ outcome: "failed", posted: false, reason: "FODS answered 404 for the roster page" });
  });

  it("never activates into a full 40-man (FODS would zero the lineup)", async () => {
    const onIl = rosterHtml.replace(/(data-player-id="ccbfa5e8-c1b0-40ae-8e50-d48881d69067"[\s\S]*?)Active \(26-Man\)/, "$110-Day IL");
    const b = new RecordedBrowser({ [url]: onIl });
    const r = await moveBaseballPlayer(b, { ownTeamId: GWINNETT, playerId: ID.muncy, move: "activate" });
    expect(r).toMatchObject({ outcome: "failed", posted: false });
    if (r.outcome === "failed") expect(r.detail).toEqual(["the 40-man is full (40/40): make room before activating"]);
    expect(b.posts).toHaveLength(0);
  });
});

describe("the writer's slots against the ruleset (audit H-10)", () => {
  it("are the ruleset's starting slots, so a slot the ruleset adds is never skipped by the save", () => {
    const ruleset = JSON.parse(readFileSync(new URL("../../../../leagues/baseball/ruleset.v1.json", import.meta.url), "utf8")) as { roster: { starters: Array<{ slot: string }> } };
    expect([...BASEBALL_STARTING_SLOTS].sort()).toEqual(ruleset.roster.starters.map((s) => s.slot).sort());
  });
});
