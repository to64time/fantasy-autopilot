/**
 * The connector against a real saved Yahoo team page (Kyle's team 6, Week 5, saved Sat Oct 10 after the Thursday
 * game), at fixtures/hypeseason/yahoo/team-6-w05.html (captured from a signed-in browser and run through
 * `pnpm yahoo:sanitize`). Until the file is there this suite is skipped, so CI stays honest about
 * what has been verified: nothing here is asserted against synthetic markup.
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "node-html-parser";
import { describe, expect, it } from "vitest";
import { fixtureCrosswalkPath, indexFromCrosswalkFile } from "@fa/players";
import { requireRuleset } from "@fa/rules";
import { buildLineupBody, buildProposeBody, buildTransactionBody, decisionControl, isLoginPage, parsePendingClaims, parsePlayersPage, parseProposeForm, parseRosterForm, parseTeamOverview, parseTeamPage, parseTradeOffers, parseTradeReviewPage, parseTransactionForm, residualTokens, rosterFromTeamPage } from "../src/index";

// fileURLToPath, not `.pathname`: on Windows `.pathname` gives "/C:/…" and the suite cannot open its files (Dec 6 2026).
const root = fileURLToPath(new URL("../../../../", import.meta.url));
export const REAL_PAGE = `${root}fixtures/hypeseason/yahoo/team-6-w05.html`;
const WEEK = 5;

describe.skipIf(!existsSync(REAL_PAGE))("the real HypeSeason team 6 page (Week 5)", () => {
  const html = existsSync(REAL_PAGE) ? readFileSync(REAL_PAGE, "utf8") : "";
  const ruleset = requireRuleset(JSON.parse(readFileSync(`${root}leagues/hypeseason/ruleset.v1.json`, "utf8")));
  const index = indexFromCrosswalkFile(fixtureCrosswalkPath(2026));
  const page = parseTeamPage(html);

  it("carries no crumb, session token, login or owner name", () => {
    expect(residualTokens(html)).toEqual([]);
    expect(html).not.toMatch(/to64time|Connell|asghSWfK/);
  });
  it("is a team page, not a login page, with a full 16-man roster and nothing skipped", () => {
    expect(isLoginPage(html)).toBe(false);
    expect(page.loginRequired).toBe(false);
    expect(page.skipped).toEqual([]);
    expect(page.week).toBe(WEEK);
    expect(page.rows).toHaveLength(ruleset.roster.starters.reduce((n, s) => n + s.count, 0) + ruleset.roster.bench + ruleset.roster.ir.count);
    const slots = page.rows.filter((r) => r.slot !== "BN" && r.slot !== "IR").map((r) => r.slot).sort();
    expect(slots).toEqual(["DEF", "K", "QB", "RB", "RB", "TE", "W/R", "W/T", "WR", "WR"]);
    for (const r of page.rows) {
      expect(r.name, r.key).not.toBe("");
      expect(r.key, r.name).toMatch(/^(\d+|DEF:.+)$/);
      if (!r.bye) expect(r.projected, r.name).toBeDefined();
    }
  });
  it("shows the Thursday player as locked and played, everyone else editable, with opponents from the game line", () => {
    const egbuka = page.rows.find((r) => r.name === "Emeka Egbuka")!;
    expect(egbuka).toMatchObject({ slot: "W/R", locked: true, played: true, opponent: "Dal", points: 11.6 });
    expect(egbuka.gameStatus).toMatch(/^Final/);
    expect(page.rows.filter((r) => r.locked)).toHaveLength(1);
    const brissett = page.rows.find((r) => r.name === "Jacoby Brissett")!;
    expect(brissett).toMatchObject({ locked: false, played: false, opponent: "Det", teamLabel: "Ari", position: "QB" });
    expect(page.rows.filter((r) => r.bye).map((r) => r.name).sort()).toEqual(["Chuba Hubbard", "Rashee Rice", "Xavier Worthy"]);
    expect(page.rows.find((r) => r.key === "DEF:Bengals")).toMatchObject({ slot: "DEF", position: "DEF", locked: false });
  });
  it("keeps the defense's numeric Yahoo id, the dpid Yahoo's add/drop pages take, beside its DEF:<name> key (audit BUG-015)", () => {
    expect(page.rows.find((r) => r.key === "DEF:Bengals")).toMatchObject({ key: "DEF:Bengals", yahooId: "100004" });
    // Without the link's data-ys-playerid, the slot control's name carries the same id.
    const noAttr = parseTeamPage(html.replace(/data-ys-playerid="100004"/g, ""));
    expect(noAttr.rows.find((r) => r.key === "DEF:Bengals")?.yahooId).toBe("100004");
    // Players keep their own id, the same as their key.
    for (const r of page.rows.filter((r) => !r.key.startsWith("DEF:"))) expect(r.yahooId, r.name).toBe(r.key);
  });
  it("keeps the pre-game projection on the played row and projects 0 on a bye (item E reads these as Yahoo's number)", () => {
    const egbuka = page.rows.find((r) => r.name === "Emeka Egbuka")!;
    expect(egbuka.played).toBe(true);
    expect(egbuka.projected).toBe(6.47);
    for (const r of page.rows.filter((r) => r.bye)) expect(r.projected, r.name).toBe(0);
    for (const r of page.rows.filter((r) => !r.bye)) expect(r.projected, r.name).toBeGreaterThan(0);
    const snap = rosterFromTeamPage({ leagueId: "hypeseason", period: { season: 2026, week: WEEK }, rows: page.rows, ruleset, index });
    expect(snap.players.find((p) => p.name === "Emeka Egbuka")).toMatchObject({ yahooProjected: 6.47, yahooPoints: 11.6 });
    expect(snap.players.filter((p) => p.bye).map((p) => p.yahooProjected)).toEqual([0, 0, 0]);
  });
  it("reads the header: record 2-2-0, 4th place, 414.60 points for, waiver priority 9", () => {
    expect(page.record).toEqual({ wins: 2, losses: 2, ties: 0 });
    expect(page.rank).toBe(4);
    expect(page.pointsFor).toBe(414.6);
    expect(page.waiverPriority).toBe(9);
  });
  it("reads the same header from the server HTML alone, without the script-drawn #hybrid_entry_point (the page as the executors save it)", () => {
    const doc = parse(html);
    const hybrid = doc.querySelector("#hybrid_entry_point");
    expect(hybrid, "the saved page carries the newer header in #hybrid_entry_point").not.toBeNull();
    hybrid!.remove();
    const served = doc.toString();
    expect(served).not.toContain('data-tst="fantasy-team-overview-name"');
    expect(parseTeamOverview(served)).toEqual({ record: { wins: 2, losses: 2, ties: 0 }, rank: 4, pointsFor: 414.6, waiverPriority: 9 });
  });
  it("resolves every row to a canonical player and passes the ruleset's roster checks", () => {
    const snap = rosterFromTeamPage({ leagueId: "hypeseason", period: { season: 2026, week: WEEK }, rows: page.rows, ruleset, index });
    expect(snap.unresolved).toEqual([]);
    expect(snap.violations.filter((v) => v.severity === "error")).toEqual([]);
    expect(snap.ok).toBe(true);
    expect(snap.players).toHaveLength(page.rows.length);
  });
  it("has the roster edit form with one slot control per unlocked row, posting to editroster with Save Changes", () => {
    const form = parseRosterForm(html);
    expect(form).toBeDefined();
    expect(form!.action).toMatch(/\/f1\/751011\/6\/editroster/);
    expect(form!.method).toBe("post");
    expect(form!.fields.find((f) => f.name === "crumb")).toEqual({ name: "crumb", value: "" });
    expect(form!.submit).toEqual({ name: "jsubmit", value: "Save Changes" });
    const unlocked = page.rows.filter((r) => !r.locked);
    expect(form!.controls.map((c) => c.key).sort()).toEqual(unlocked.map((r) => r.key).sort());
    // The locked row is posted back unchanged through its hidden input, as the page itself would.
    expect(form!.fields.find((f) => f.name === "41804")).toEqual({ name: "41804", value: "W/R" });
    expect(form!.controls.find((c) => c.key === "DEF:Bengals")).toMatchObject({ name: "100004", current: "DEF" });
    for (const c of form!.controls) {
      const row = page.rows.find((r) => r.key === c.key)!;
      const current = c.options.find((o) => o.value === c.current);
      expect(current, `${row.name} current option`).toBeDefined();
      expect([current!.value, current!.label], `${row.name} control shows the page slot`).toContain(row.slot);
      expect(c.options.some((o) => o.value === "BN" || o.label === "BN"), `${row.name} can be benched`).toBe(true);
    }
    // Re-posting what the page shows moves nothing.
    const identity = buildLineupBody(form!, new Map(unlocked.map((r) => [r.key, r.slot])));
    expect(identity.problems).toEqual([]);
    expect(identity.moves).toEqual([]);
    expect([...identity.body.keys()].pop()).toBe("jsubmit");
  });
});

describe.skipIf(!existsSync(REAL_PAGE))("setLineup against the real page (recorded, nothing reaches Yahoo)", async () => {
  const { RecordedBrowser, setLineup, teamPageUrl } = await import("../src/index");
  const html = existsSync(REAL_PAGE) ? readFileSync(REAL_PAGE, "utf8") : "";
  const ruleset = requireRuleset(JSON.parse(readFileSync(`${root}leagues/hypeseason/ruleset.v1.json`, "utf8")));
  const index = indexFromCrosswalkFile(fixtureCrosswalkPath(2026));
  const ref = { leagueId: "751011", team: 6 };
  const url = teamPageUrl(ref, 6, WEEK);
  const before = rosterFromTeamPage({ leagueId: "hypeseason", period: { season: 2026, week: WEEK }, rows: parseTeamPage(html).rows, ruleset, index });
  const brissett = before.players.find((p) => p.name === "Jacoby Brissett")!;
  const caleb = before.players.find((p) => p.name === "Caleb Williams")!;
  const egbuka = before.players.find((p) => p.name === "Emeka Egbuka")!;
  const shakir = before.players.find((p) => p.name === "Khalil Shakir")!;
  const swapQb = before.lineup.map((a) => (a.playerId === brissett.id ? { ...a, slot: "BN" } : a.playerId === caleb.id ? { ...a, slot: "QB" } : a));

  it("builds the save Yahoo expects: real control names, the locked row's hidden input, blank crumb, Save Changes last", async () => {
    let posted: URLSearchParams | undefined;
    const browser = new RecordedBrowser({ [url]: html }, (postUrl, body, pages) => {
      posted = body;
      expect(postUrl).toBe("https://football.fantasysports.yahoo.com/f1/751011/6/editroster");
      // Play back what Yahoo would show after the save.
      pages.set(url, html.replace('<select name="29325" class="Miw-100"><option value="QB" selected="">QB</option><option value="BN">BN</option>', '<select name="29325" class="Miw-100"><option value="QB">QB</option><option value="BN" selected="">BN</option>').replace('<select name="40900" class="Miw-100"><option value="QB">QB</option><option value="BN" selected="">BN</option>', '<select name="40900" class="Miw-100"><option value="QB" selected="">QB</option><option value="BN">BN</option>').replace(/(Jacoby Brissett">)QB(<\/span>)/, "$1BN$2").replace(/(Caleb Williams">)BN(<\/span>)/, "$1QB$2"));
    });
    const r = await setLineup(browser, { ref, leagueId: "hypeseason", period: { season: 2026, week: WEEK }, ruleset, index, lineup: swapQb });
    expect(posted).toBeDefined();
    expect(posted!.get("29325")).toBe("BN");
    expect(posted!.get("40900")).toBe("QB");
    expect(posted!.get("41804")).toBe("W/R");
    expect(posted!.get("100004")).toBe("DEF");
    expect(posted!.get("crumb")).toBe("");
    expect(posted!.get("week")).toBe(String(WEEK));
    expect([...posted!.keys()].pop()).toBe("jsubmit");
    expect(posted!.get("jsubmit")).toBe("Save Changes");
    // The slot labels on the played-back page decide the outcome, not the post's response.
    expect(r).toMatchObject({ outcome: "confirmed", posted: true });
    if (r.outcome === "confirmed") expect(r.moves).toEqual([{ key: "29325", from: "QB", to: "BN" }, { key: "40900", from: "BN", to: "QB" }]);
  });
  it("posts only to this team's roster form: a form naming another address saves nothing (audit S-04)", async () => {
    for (const action of ["/f1/751011/3/editroster", "/f1/751011/commish/editroster", "https://evil.example/f1/751011/6/editroster", "/f1/999999/6/editroster"]) {
      const page = html.replace('action="/f1/751011/6/editroster"', `action="${action}"`).replace('action="https://football.fantasysports.yahoo.com/f1/751011/6/editroster"', `action="${action}"`);
      expect(page).toContain(action);
      const browser = new RecordedBrowser({ [url]: page });
      const r = await setLineup(browser, { ref, leagueId: "hypeseason", period: { season: 2026, week: WEEK }, ruleset, index, lineup: swapQb });
      expect(r).toMatchObject({ outcome: "failed", posted: false });
      if (r.outcome === "failed") expect(r.reason).toMatch(/not saved: the roster form posts to/);
      expect(browser.posts).toEqual([]);
    }
  });
  it("refuses to move the player whose game is final, before posting anything", async () => {
    const browser = new RecordedBrowser({ [url]: html });
    const lineup = before.lineup.map((a) => (a.playerId === egbuka.id ? { ...a, slot: "BN" } : a.playerId === shakir.id ? { ...a, slot: "W/R" } : a));
    const r = await setLineup(browser, { ref, leagueId: "hypeseason", period: { season: 2026, week: WEEK }, ruleset, index, lineup });
    expect(r.outcome).toBe("failed");
    expect(browser.posts).toEqual([]);
  });
});

/**
 * The transaction pages (docs/YAHOO-CONNECTOR.md → "What is still needed"). The add and drop pages were saved on
 * Kyle's PC on Sun Dec 6 2026 (week 13, GET only, nothing pressed) with the team page they belong to; the players list
 * on Oct 20. Each suite is skipped until its file exists, so nothing below is asserted against synthetic markup.
 */
const REAL_PLAYERS = `${root}fixtures/hypeseason/yahoo/players-w06.html`;
const REAL_TEAM_W13 = `${root}fixtures/hypeseason/yahoo/team-6-w13.html`;
const REAL_ADD = `${root}fixtures/hypeseason/yahoo/add-w13.html`;
const REAL_DROP = `${root}fixtures/hypeseason/yahoo/drop-w13.html`;

describe.skipIf(!existsSync(REAL_PLAYERS))("the real available-players page", () => {
  const html = existsSync(REAL_PLAYERS) ? readFileSync(REAL_PLAYERS, "utf8") : "";
  it("carries no token and lists players with a readable availability and an add link", () => {
    expect(residualTokens(html)).toEqual([]);
    const page = parsePlayersPage(html);
    expect(page.loginRequired).toBe(false);
    expect(page.rows.length).toBeGreaterThan(0);
    expect(page.skipped).toEqual([]);
    expect(page.rows.filter((r) => r.availability === "unknown")).toEqual([]);
    for (const r of page.rows.filter((r) => r.availability !== "owned")) expect(r.addId ?? r.yahooId, r.name).toBeDefined();
  });
});

describe.skipIf(!existsSync(REAL_TEAM_W13))("the real team 6 page (Week 13, Dec 6 2026)", () => {
  const html = existsSync(REAL_TEAM_W13) ? readFileSync(REAL_TEAM_W13, "utf8") : "";
  const page = parseTeamPage(html);
  it("carries no token or owner name, reads 16 rows with nothing skipped, and builds the unchanged lineup cleanly", () => {
    expect(residualTokens(html)).toEqual([]);
    expect(html).not.toMatch(/to64time|Connell/);
    expect(page.loginRequired).toBe(false);
    expect(page.skipped).toEqual([]);
    expect(page.rows).toHaveLength(16);
    for (const r of page.rows) expect(r.key, r.name).toMatch(/^(\d+|DEF:.+)$/);
    expect(page.rows.find((r) => r.key === "DEF:Broncos")).toMatchObject({ yahooId: "100007" });
    const form = parseRosterForm(html)!;
    expect(form.action).toMatch(/\/f1\/751011\/6\/editroster/);
    // Every editable row kept where it is: a clean body, nothing to change.
    expect(buildLineupBody(form, new Map(page.rows.filter((r) => !r.locked).map((r) => [r.key, r.slot]))).ok).toBe(true);
  });
  it("shows no trade offer (the league's trade deadline has passed) and no pending claim", () => {
    expect(parseTradeOffers(html, { leagueId: "751011", myTeam: 6, myKeys: page.rows.map((r) => r.key) }).offers).toEqual([]);
    expect(parsePendingClaims(html)).toEqual([]);
  });
});

for (const [label, file, kind, submitValue, stage] of [
  ["add", REAL_ADD, "addplayer", "Add this player and drop another player", "2"],
  ["drop", REAL_DROP, "dropplayer", "Drop player", "1"],
] as const) {
  describe.skipIf(!existsSync(file) || !existsSync(REAL_TEAM_W13))(`the real ${label} confirmation page (Week 13)`, () => {
    const html = existsSync(file) ? readFileSync(file, "utf8") : "";
    const team = existsSync(REAL_TEAM_W13) ? parseTeamPage(readFileSync(REAL_TEAM_W13, "utf8")) : undefined;
    it(`carries no token and has a form posting to ${kind} that re-posts cleanly`, () => {
      expect(residualTokens(html)).toEqual([]);
      const form = parseTransactionForm(html);
      expect(form).toBeDefined();
      expect(form!.action).toBe(`/f1/751011/6/${kind}`);
      expect(form!.method).toBe("post");
      expect(form!.fields.find((f) => f.name === "crumb")).toEqual({ name: "crumb", value: "" });
      expect(form!.fields.find((f) => f.name === "stage")).toEqual({ name: "stage", value: stage });
    });
    it("offers each droppable roster player as a dpid checkbox, keyed like the team page, none ticked", () => {
      const form = parseTransactionForm(html)!;
      // One checkbox per row except the player on the can't-cut list (no checkbox on Yahoo's page).
      expect(form.dropChoices).toHaveLength(15);
      expect(form.dropChoices.every((c) => c.name === "dpid" && !c.checked)).toBe(true);
      const keys = new Set(team!.rows.map((r) => r.key));
      for (const c of form.dropChoices) expect(keys.has(c.key), c.key).toBe(true);
      expect(form.dropChoices.find((c) => c.key === "DEF:Broncos")).toMatchObject({ value: "100007" });
      const missing = team!.rows.filter((r) => !form.dropChoices.some((c) => c.key === r.key)).map((r) => r.key);
      expect(missing).toEqual(["33393"]);
    });
    it("finds the submit Yahoo's page carries after the roster tables, and builds the body for a drop", () => {
      const form = parseTransactionForm(html)!;
      expect(form.submit).toEqual({ name: "submit_drop_player", value: submitValue });
      const def = buildTransactionBody(form, { drop: "100007", dropKey: "DEF:Broncos" });
      expect(def.ok).toBe(true);
      expect(def.body.getAll("dpid")).toEqual(["100007"]);
      expect(def.body.get("submit_drop_player")).toBe(submitValue);
      const player = buildTransactionBody(form, { drop: "40900" });
      expect(player.body.getAll("dpid")).toEqual(["40900"]);
      // The can't-cut player is refused before anything is posted.
      expect(buildTransactionBody(form, { drop: "33393" }).ok).toBe(false);
      // An add with no drop wanted is clean: nothing is pre-ticked.
      expect(buildTransactionBody(form).ok).toBe(true);
    });
  });
}

/**
 * The trade pages (docs/YAHOO-CONNECTOR.md → "What is still needed" item 5): a team page saved while an offer is
 * pending, that offer's review page, and the propose form. Each suite is skipped until its file exists.
 */
const REAL_TRADES = `${root}fixtures/hypeseason/yahoo/trades-w06.html`;
const REAL_REVIEW = `${root}fixtures/hypeseason/yahoo/review-w06.html`;
const REAL_PROPOSE = `${root}fixtures/hypeseason/yahoo/propose-w06.html`;

describe.skipIf(!existsSync(REAL_TRADES))("the real team page with a pending trade offer", () => {
  const html = existsSync(REAL_TRADES) ? readFileSync(REAL_TRADES, "utf8") : "";
  it("carries no token and lists at least one offer with a team, both sides and a review link", () => {
    expect(residualTokens(html)).toEqual([]);
    const page = parseTeamPage(html);
    expect(page.rows.length).toBeGreaterThan(0);
    const offers = parseTradeOffers(html, { leagueId: "751011", myTeam: 6, myKeys: page.rows.map((r) => r.key) });
    expect(offers.offers.length).toBeGreaterThan(0);
    for (const o of offers.offers) {
      expect(o.otherTeam, o.text).toBeDefined();
      expect(o.give.length + o.get.length, o.text).toBeGreaterThan(0);
      expect(o.reviewUrl, o.text).toBeDefined();
    }
    expect(parsePendingClaims(html).filter((k) => offers.offers.some((o) => o.give.includes(k) || o.get.includes(k)))).toEqual([]);
  });
});

describe.skipIf(!existsSync(REAL_REVIEW))("the real trade review page", () => {
  const html = existsSync(REAL_REVIEW) ? readFileSync(REAL_REVIEW, "utf8") : "";
  it("carries no token and has a form with exactly one accept and one reject control that names the players", () => {
    expect(residualTokens(html)).toEqual([]);
    const page = parseTradeReviewPage(html, { leagueId: "751011", myTeam: 6 });
    expect(page).toBeDefined();
    expect(page!.method).toBe("post");
    expect(page!.players.length).toBeGreaterThan(0);
    expect(decisionControl(page!, "accept")).toBeDefined();
    expect(decisionControl(page!, "reject")).toBeDefined();
    expect(page!.fields.find((f) => f.name === "crumb")).toEqual({ name: "crumb", value: "" });
  });
});

describe.skipIf(!existsSync(REAL_PROPOSE))("the real propose-trade form", () => {
  const html = existsSync(REAL_PROPOSE) ? readFileSync(REAL_PROPOSE, "utf8") : "";
  it("carries no token, offers every player of both rosters as a choice, and builds an empty body cleanly", () => {
    expect(residualTokens(html)).toEqual([]);
    const form = parseProposeForm(html);
    expect(form).toBeDefined();
    expect(form!.method).toBe("post");
    expect(form!.choices.length).toBeGreaterThanOrEqual(20);
    expect(form!.choices.filter((c) => c.checked)).toEqual([]);
    expect(buildProposeBody(form!, { players: [] }).ok).toBe(true);
    expect(form!.fields.find((f) => f.name === "crumb")).toEqual({ name: "crumb", value: "" });
  });
});
