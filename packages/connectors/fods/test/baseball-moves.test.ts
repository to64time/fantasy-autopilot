/**
 * Gwinnett's offseason moves on FODS: the bid and the restructure, read and written against Kyle's real pages of
 * Dec 11 2026 (fixtures/baseball/fods/moves/, scripts and styles cut; nothing was posted when they were read).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BASEBALL_BID_URL,
  BASEBALL_LEAGUE_IDS,
  BASEBALL_RESTRUCTURE_URL,
  FODS_ORIGIN,
  ForbiddenWriteError,
  RecordedBrowser,
  aavForPoints,
  assertAllowedWrite,
  baseballBidHistoryUrl,
  baseballFreeAgentListUrl,
  baseballFreeAgentsUrl,
  baseballPendingBidsUrl,
  baseballPlayerUrl,
  bidPoints,
  findLeagueFreeAgent,
  highBid,
  parseBaseballBidHistory,
  parseBaseballFreeAgents,
  parseBaseballMyBids,
  parseBaseballPendingBids,
  pointsToBeat,
  parseBaseballPlayerPage,
  readBaseballFreeAgentList,
  searchTerms,
  submitBaseballBid,
  submitBaseballRestructure,
} from "../src/index";

const moves = (name: string) => readFileSync(new URL(`../../../../fixtures/baseball/fods/moves/${name}-2026-12-11.html`, import.meta.url), "utf8");
const desk = (name: string) => readFileSync(new URL(`../../../../fixtures/baseball/fods/${name}-2026-12-10.html`, import.meta.url), "utf8");

const AAA = BASEBALL_LEAGUE_IDS.AAA;
const GWINNETT = "1db017ca-548e-4e3c-a419-863e4981d64d";
const ABAD = "cf15ef45-d7ed-4a64-8180-4bc499f1abb8";
const COLE = "e5a0aeb7-8bb3-4016-9043-1f2062b514de";
const EMPTY_PENDING = desk("bids-pending");

/** The free agent's page with a bid history (rows: team, points, years, aav, at). */
function withHistory(html: string, rows: Array<[string, number, number, number, string]>): string {
  const top = [...rows].sort((a, b) => b[1] - a[1])[0];
  const banner = top
    ? `<div class="bid-status-banner"><h3>Active Bid</h3><p><strong>Current Bid:</strong> $${Math.round(top[1])} by <strong><span class="team-name-colored">${top[0]}</span></strong></p><p><strong>Bid Expires:</strong> <span id="bid-countdown" data-end="2027-01-05T04:59:59Z"></span></p></div>`
    : "";
  const table = `<div class="bid-history-section"><details><summary><strong>Bid History (${rows.length} bids)</strong></summary><table class="fantasy-table-base"><thead><tr><th>Team</th><th>Bid Points</th><th>Years</th><th>AAV</th><th>Date</th></tr></thead><tbody>${rows
    .map(([t, p, y, a, at]) => `<tr><td><span class="team-name-colored">${t}</span></td><td>${p.toFixed(2)}</td><td>${y}</td><td>$${a.toLocaleString("en-US")}</td><td>${at}</td></tr>`)
    .join("")}</tbody></table></details></div>`;
  return html.replace("<h3>Contract Details", `${banner}<h3>Contract Details`).replace('<div id="game-log-section"', `${table}<div id="game-log-section"`);
}

describe("baseball bid points", () => {
  it("are FODS's calculator: years x AAV x the length's multiplier", () => {
    expect(bidPoints(1, 23_150_000)).toBe(46.3);
    expect(bidPoints(5, 18_270_000)).toBe(109.62);
    expect(bidPoints(3, 8_710_000)).toBe(41.81);
    expect(() => bidPoints(6, 1_000_000)).toThrow(/1-5/);
  });
  it("beat a high bid by a full point, over the next whole number when only the rounded header gave it (audit X-16)", () => {
    expect(pointsToBeat({ points: 46.3 })).toBe(47.3);
    expect(pointsToBeat({ points: 46.3, exact: true })).toBe(47.3);
    expect(pointsToBeat({ points: 46, exact: false })).toBe(48);
  });
  it("finds the smallest AAV, in $10,000 steps, that reaches a point total", () => {
    expect(aavForPoints(1, 47.3)).toBe(23_650_000);
    expect(bidPoints(5, aavForPoints(5, 110.62))).toBeGreaterThanOrEqual(110.62);
    expect(aavForPoints(5, 110.62) % 10_000).toBe(0);
  });
});

describe("the baseball player page", () => {
  it("reads a free agent's bid form, leaving the MiLB signing aside", () => {
    const p = parseBaseballPlayerPage(moves("player-free-agent"));
    expect(p.name).toBe("Andelzon Abad");
    expect(p.milb).toBe(true);
    expect(p.status).toBe("Available");
    expect(p.fantasyTeam).toBeUndefined();
    expect(p.bidForm).toEqual({ playerId: ABAD, years: [1, 2, 3, 4, 5], minAav: 760_000 });
    expect(p.stInvite).toBeUndefined();
    expect(p.currentBid).toBeUndefined();
    expect(p.bidHistory).toEqual([]);
    expect(p.contract).toEqual({});
  });
  it("reads a pending bid: the header, the history and the spring-training invite", () => {
    const p = parseBaseballPlayerPage(moves("player-pending-bid"));
    expect(p.name).toBe("Eduardo Rodriguez");
    expect(p.status).toBe("Pending Bid");
    expect(p.currentBid).toEqual({ points: 46, team: "Houston Astros", endsAt: "2027-01-05T04:59:59Z" });
    expect(p.bidHistory).toEqual([{ team: "Houston Astros", points: 46.3, years: 1, aav: 23_150_000, at: "2026-12-09T05:07:30" }]);
    expect(p.stInvite).toEqual({ playerId: "2780dd0e-2470-4033-954f-e2bea770deb0", aav: 780_000 });
    expect(p.contract).toEqual({ "2026": 24_000_000 });
    expect(highBid(p)).toEqual({ points: 46.3, team: "Houston Astros", exact: true, years: 1, aav: 23_150_000, at: "2026-12-09T05:07:30.000Z" });
    // Only this offseason's rows: one before `since` is an earlier auction's; the live banner (rounded) still shows his bid.
    expect(highBid(p, { since: "2026-12-12T10:25:00Z" })).toEqual({ points: 46, team: "Houston Astros", exact: false });
  });
  it("reads Kyle's own player: the contract and the restructure form", () => {
    const p = parseBaseballPlayerPage(moves("player-restructure-cole"));
    expect(p.name).toBe("Gerrit Cole");
    expect(p.fantasyTeam).toBe("Gwinnett Stripers");
    expect(p.contract).toEqual({ "2026": 27_000_000, "2027": 36_000_000, "2028": 36_000_000, "2029": -18_000_000 });
    expect(p.restructure).toEqual({ playerId: COLE, teamId: GWINNETT, fromYears: [2026, 2027, 2028, 2029], toYears: [2026, 2027, 2028, 2029] });
    expect(p.bidForm).toBeUndefined();
  });
});

describe("the baseball lists", () => {
  it("reads the free-agent search", () => {
    const rows = parseBaseballFreeAgents(moves("free-agents-aaa-abad"));
    expect(rows.map((r) => r.name)).toEqual(["Fernando Abad", "Dailoui Abad", "Andelzon Abad"]);
    expect(rows[2]).toEqual({ id: ABAD, name: "Andelzon Abad", pos: "RP", mlbTeam: "(N/A)", status: "Available", milb: true });
  });
  it("reads the list with the 2026 points column it has carried since the rollover (Dec 16 2026)", () => {
    const html = readFileSync(new URL("../../../../fixtures/baseball/fods/moves/free-agents-aaa-2026-12-16.html", import.meta.url), "utf8");
    const rows = parseBaseballFreeAgents(html);
    expect(rows.map((r) => r.name)).toEqual(["Randy Arozarena", "Chris Sale", "Ian Happ"]);
    expect(rows[0]).toEqual({ id: "790e8ebe-374f-4eed-9369-83639586bb7c", name: "Randy Arozarena", pos: "OF", mlbTeam: "TB", status: "Available", milb: false });
  });
  it("reads the list sorted by name, whose Name header carries the sort arrow (Dec 22 2026)", () => {
    const html = readFileSync(new URL("../../../../fixtures/baseball/fods/moves/free-agents-aaa-by-name-2026-12-22.html", import.meta.url), "utf8");
    expect(html).toContain("<th>Name ▲</th>");
    const rows = parseBaseballFreeAgents(html);
    expect(rows.map((r) => r.name)).toEqual(["Bryan Abreu", "Alec Bohm", "Aroldis Chapman"]);
    expect(rows[1]).toEqual({ id: "7815dc16-13f3-4c7b-8d3d-2e68eb1b4d4a", name: "Alec Bohm", pos: "3B", mlbTeam: "PHI", status: "Available", milb: false });
  });
  it("finds a target on a name-sorted search page, by FODS's own form's address", async () => {
    const html = readFileSync(new URL("../../../../fixtures/baseball/fods/moves/free-agents-aaa-by-name-2026-12-22.html", import.meta.url), "utf8");
    expect(baseballFreeAgentsUrl(AAA, "Alec Bohm")).toBe(`${FODS_ORIGIN}/baseball/free-agents?type=mlb&league_id=${AAA}&q=Alec+Bohm&sort=points`);
    const b = new RecordedBrowser({ [baseballFreeAgentsUrl(AAA, "Alec Bohm")]: html, [baseballPendingBidsUrl(AAA)]: EMPTY_PENDING });
    expect(await findLeagueFreeAgent(b, AAA, "Alec Bohm", "7815dc16-13f3-4c7b-8d3d-2e68eb1b4d4a")).toEqual({ id: "7815dc16-13f3-4c7b-8d3d-2e68eb1b4d4a", name: "Alec Bohm", via: "free-agents" });
  });
  it("tries the search with the whole name, then the surname alone", () => {
    expect(searchTerms("Chris Sale")).toEqual(["Chris Sale", "Sale"]);
    expect(searchTerms("  Mark   Leiter Jr. ")).toEqual(["Mark Leiter Jr.", "Leiter"]);
    expect(searchTerms("Ronald Acuna III")).toEqual(["Ronald Acuna III", "Acuna"]);
    expect(searchTerms("Ichiro")).toEqual(["Ichiro"]);
  });
  it("reads FODS's free-agent list page by page as its pager links it, and stops once the players wanted are in it", async () => {
    const page1 = readFileSync(new URL("../../../../fixtures/baseball/fods/moves/free-agents-aaa-2026-12-16.html", import.meta.url), "utf8");
    const page2 = readFileSync(new URL("../../../../fixtures/baseball/fods/moves/free-agents-aaa-page-2-2026-12-16.html", import.meta.url), "utf8");
    expect(baseballFreeAgentListUrl(AAA)).toBe(`${FODS_ORIGIN}/baseball/free-agents?league_id=${AAA}&type=mlb`);
    expect(baseballFreeAgentListUrl(AAA, 3)).toBe(`${FODS_ORIGIN}/baseball/free-agents?league_id=${AAA}&page=3&type=mlb`);
    // The pager's own "Next" link is the address read for the next page.
    expect(page2).toContain(`/baseball/free-agents?league_id=${AAA}&amp;page=3&amp;type=mlb`);
    const b = new RecordedBrowser({ [baseballFreeAgentListUrl(AAA)]: page1, [baseballFreeAgentListUrl(AAA, 2)]: page2, [baseballFreeAgentListUrl(AAA, 3)]: page2 });
    const got: string[] = [];
    const browser = { get: (u: string) => (got.push(u), b.get(u)), postJson: b.postJson.bind(b) };
    const rows = await readBaseballFreeAgentList(browser, AAA, { pages: 4, done: (r) => r.some((x) => x.name === "Ramon Laureano") });
    expect(rows.map((r) => r.name)).toEqual(["Randy Arozarena", "Chris Sale", "Ian Happ", "Bryan Abreu", "Ramon Laureano", "Luis Severino"]);
    expect(got).toHaveLength(2);
    // Past the last page (one that adds no one new) it stops on its own.
    got.length = 0;
    expect(await readBaseballFreeAgentList(browser, AAA, { pages: 4 })).toHaveLength(6);
    expect(got).toHaveLength(3);
  });
  it("finds a target on FODS's list when the name search shows no one (Dec 22-24 2026), the search tried by surname first", async () => {
    const page1 = readFileSync(new URL("../../../../fixtures/baseball/fods/moves/free-agents-aaa-2026-12-16.html", import.meta.url), "utf8");
    const page2 = readFileSync(new URL("../../../../fixtures/baseball/fods/moves/free-agents-aaa-page-2-2026-12-16.html", import.meta.url), "utf8");
    const pendingNone = readFileSync(new URL("../../../../fixtures/baseball/fods/moves/bids-pending-aaa-empty-2026-12-24.html", import.meta.url), "utf8");
    const none = "<html><body><main><h2>MLB Free Agents</h2><p>No players found.</p></main></body></html>";
    const LAUREANO = "2b3a5037-18bb-4fa3-b9db-4414e79be992";
    const b = new RecordedBrowser({
      [baseballFreeAgentsUrl(AAA, "Ramon Laureano")]: none,
      [baseballFreeAgentsUrl(AAA, "Laureano")]: none,
      [baseballPendingBidsUrl(AAA)]: pendingNone,
      [baseballFreeAgentListUrl(AAA)]: page1,
      [baseballFreeAgentListUrl(AAA, 2)]: page2,
    });
    const got: string[] = [];
    const browser = { get: (u: string) => (got.push(u), b.get(u)), postJson: b.postJson.bind(b) };
    expect(await findLeagueFreeAgent(browser, AAA, "Ramon Laureano", LAUREANO)).toEqual({ id: LAUREANO, name: "Ramon Laureano", via: "free-agents" });
    expect(got).toEqual([baseballFreeAgentsUrl(AAA, "Ramon Laureano"), baseballFreeAgentsUrl(AAA, "Laureano"), baseballPendingBidsUrl(AAA), baseballFreeAgentListUrl(AAA), baseballFreeAgentListUrl(AAA, 2)]);
    // A surname search that finds him ends it there.
    b.set(baseballFreeAgentsUrl(AAA, "Laureano"), page2);
    got.length = 0;
    expect(await findLeagueFreeAgent(browser, AAA, "Ramon Laureano", LAUREANO)).toMatchObject({ id: LAUREANO });
    expect(got).toEqual([baseballFreeAgentsUrl(AAA, "Ramon Laureano"), baseballFreeAgentsUrl(AAA, "Laureano")]);
    // The caller's list read: looked in first, so no search at all, and never read again here.
    got.length = 0;
    const list = await readBaseballFreeAgentList(b, AAA, { pages: 2 });
    expect(await findLeagueFreeAgent(browser, AAA, "Chris Sale", "616a715b-6f65-4db7-9267-222ce1f0a74f", { list })).toMatchObject({ id: "616a715b-6f65-4db7-9267-222ce1f0a74f" });
    expect(got).toEqual([]);
    // Another uuid on the list under his name is not him.
    expect(await findLeagueFreeAgent(b, AAA, "Ramon Laureano", "00000000-0000-4000-8000-000000000000", { list, pendingBids: [] })).toBeUndefined();
  });
  it("never says a player is not in the market when the pending bids did not read and no list or search found him (audit X-09)", async () => {
    const none = "<html><body><main><h2>MLB Free Agents</h2><p>No players found.</p></main></body></html>";
    const b = new RecordedBrowser({ [baseballFreeAgentsUrl(AAA, "Chris Sale")]: none, [baseballFreeAgentsUrl(AAA, "Sale")]: none, [baseballPendingBidsUrl(AAA)]: "<html><body><main><h2>Pending</h2></main></body></html>", [baseballFreeAgentListUrl(AAA)]: none });
    await expect(findLeagueFreeAgent(b, AAA, "Chris Sale", "616a715b-6f65-4db7-9267-222ce1f0a74f")).rejects.toThrow(/FODS changed the pending bids/);
    // With the pending bids read (none), the answer is "not in the market".
    expect(await findLeagueFreeAgent(b, AAA, "Chris Sale", "616a715b-6f65-4db7-9267-222ce1f0a74f", { pendingBids: [] })).toBeUndefined();
  });
  it("says so when a list's table has headers it does not know, and reads a page with no table as empty (the pending bids only on FODS's words)", () => {
    const html = readFileSync(new URL("../../../../fixtures/baseball/fods/moves/free-agents-aaa-by-name-2026-12-22.html", import.meta.url), "utf8");
    const changed = html.replace("<th>Status</th>", "<th>State</th>");
    expect(() => parseBaseballFreeAgents(changed)).toThrow(/FODS changed the free-agent search: its table's headers are Name \| Position \| MLB Team \| 2026 Pts \| State \| Action/);
    expect(() => parseBaseballPendingBids(changed)).toThrow(/FODS changed the pending bids/);
    expect(() => parseBaseballBidHistory(changed)).toThrow(/FODS changed the bid history/);
    const empty = "<html><body><main><h2>MLB Free Agents</h2><p>No players found.</p></main></body></html>";
    expect(parseBaseballFreeAgents(empty)).toEqual([]);
    expect(parseBaseballBidHistory(empty)).toEqual([]);
    // The pending bids are empty only on FODS's own words (audit X-09); a page with neither is not "no bids".
    expect(parseBaseballPendingBids(EMPTY_PENDING)).toEqual([]);
    expect(() => parseBaseballPendingBids(empty)).toThrow(/FODS changed the pending bids: no table and no "No pending bids"/);
  });
  it("reads FODS's empty pending bids in their words of Dec 23 2026 (\"No MLB pending bids found.\")", () => {
    const html = readFileSync(new URL("../../../../fixtures/baseball/fods/moves/bids-pending-aaa-empty-2026-12-24.html", import.meta.url), "utf8");
    expect(parseBaseballPendingBids(html)).toEqual([]);
    // The page's other words alone ("MLB Pending Bids" in its heading) are no empty state.
    expect(() => parseBaseballPendingBids(html.replace("<p>No MLB pending bids found.</p>", ""))).toThrow(/FODS changed the pending bids: no table/);
  });
  it("never reads the pending bids as empty when a column is renamed or no row reads (audit X-09)", () => {
    const html = moves("bids-pending-mlb");
    expect(() => parseBaseballPendingBids(html.replace("<th>AAV</th>", "<th>Avg Salary</th>"))).toThrow(/FODS changed the pending bids: its table has no AAV column/);
    expect(() => parseBaseballPendingBids(html.replace("<th>Player</th>", "<th>Name</th>"))).toThrow(/FODS changed the pending bids: its table has no Player column/);
    // A new money format in every row: a loud miss, never "every auction closed".
    const millions = html.replace(/<td>\$[\d,]+<\/td>/g, () => "<td>$1.2M</td>");
    expect(millions).not.toBe(html);
    expect(() => parseBaseballPendingBids(millions)).toThrow(/FODS changed the pending bids: none of its 2 rows read/);
    // One odd row is left out and the other still reads.
    const oneOdd = html.replace("<td>$23,150,000</td>", () => "<td>$23.15M</td>");
    expect(oneOdd).not.toBe(html);
    expect(parseBaseballPendingBids(oneOdd).map((r) => r.name)).toHaveLength(1);
  });
  it("never reads the league's bid history as nobody bid when a column is renamed or no row reads (audit X-09)", () => {
    const html = readFileSync(new URL("../../../../fixtures/baseball/fods/moves/bids-history-aaa-2026-12-16.html", import.meta.url), "utf8");
    expect(() => parseBaseballBidHistory(html.replace("<th>Years</th>", "<th>Length</th>"))).toThrow(/FODS changed the bid history: its table has no Years column/);
    const millions = html.replace(/<td>\$[\d,]+<\/td>/g, () => "<td>$1.2M</td>");
    expect(millions).not.toBe(html);
    expect(() => parseBaseballBidHistory(millions)).toThrow(/FODS changed the bid history: none of its \d+ rows read/);
  });
  it("never reads a player's bid history as no bid when a column is renamed or no row reads (audit X-09)", () => {
    const html = withHistory(moves("player-free-agent"), [["Durham Bulls", 36, 2, 10_000_000, "2026-12-20T18:00:00"]]);
    expect(parseBaseballPlayerPage(html).bidHistory).toHaveLength(1);
    expect(() => parseBaseballPlayerPage(html.replace("<th>AAV</th>", "<th>Salary</th>"))).toThrow(/FODS changed the player page's bid history: its table has no AAV column/);
    expect(() => parseBaseballPlayerPage(html.replace("<td>$10,000,000</td>", () => "<td>$10M</td>"))).toThrow(/FODS changed the player page's bid history: none of its 1 row read/);
  });
  it("reads the pending bids with each bid's end", () => {
    const rows = parseBaseballPendingBids(moves("bids-pending-mlb"));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({ playerId: "2780dd0e-2470-4033-954f-e2bea770deb0", name: "Eduardo Rodriguez", league: "MLB", highBidder: "Houston Astros", points: 46.3, years: 1, aav: 23_150_000, endsAt: "2027-01-05T04:59:59.000Z" });
    expect(parseBaseballPendingBids(EMPTY_PENDING)).toEqual([]);
  });
  it("reads an empty My Bids, and a table when one shows", () => {
    expect(parseBaseballMyBids(moves("my-bids-empty"))).toEqual({ open: [], outbid: [] });
    const html = moves("my-bids-empty").replace(
      /<h2>My Open Bids<\/h2>\s*<div[\s\S]*?<\/div>/,
      `<h2>My Open Bids</h2><table><thead><tr><th>Player</th><th>Bid Points</th></tr></thead><tbody><tr><td><a href="/player/${ABAD}">Andelzon Abad</a></td><td>1.52</td></tr></tbody></table>`,
    );
    expect(parseBaseballMyBids(html).open).toEqual([{ playerId: ABAD, cells: { Player: "Andelzon Abad", "Bid Points": "1.52" } }]);
  });
});

describe("the league's bid history (every team's bids; Dec 16 2026)", () => {
  const html = readFileSync(new URL("../../../../fixtures/baseball/fods/moves/bids-history-aaa-2026-12-16.html", import.meta.url), "utf8");
  const rows = parseBaseballBidHistory(html);

  it("is the MLB tab of AAA's history", () => {
    expect(baseballBidHistoryUrl(AAA)).toBe(`${FODS_ORIGIN}/baseball/bids/history?league_id=${AAA}&type=mlb`);
  });

  it("reads each major-league bid, the losing ones too, with its time in UTC", () => {
    expect(rows).toHaveLength(25);
    const wacha = rows.filter((r) => r.player === "Michael Wacha");
    expect(wacha.map((r) => [r.team, r.points, r.years, r.aav])).toEqual([
      ["Round Rock Express", 3.6, 2, 1_000_000],
      ["Buffalo Bisons", 10, 1, 5_000_000],
      ["Round Rock Express", 25.2, 2, 7_000_000],
      ["Buffalo Bisons", 36, 2, 10_000_000],
      ["Round Rock Express", 43.2, 2, 12_000_000],
      ["Buffalo Bisons", 50.4, 2, 14_000_000],
    ]);
    expect(wacha.at(-1)).toMatchObject({ playerId: "9d4d4688-8e39-4622-ad99-c9caabe53039", league: "AAA", at: "2026-03-08T23:01:06.000Z" });
    expect(rows.filter((r) => r.team === "Gwinnett Stripers").map((r) => r.player)).toEqual(["Tyler Alexander", "Jalen Beeks"]);
  });

  it("leaves out the minor-league and international rows the MLB tab also carries", () => {
    // Juan Cespedes at 1,000 "points" for $1,000, and the $1,000 international signings: no contract FODS's calculator prices.
    for (const name of ["Juan Cespedes", "Leanders Matos", "Chan-Min Park", "Mingxuan Zhang"]) expect(rows.some((r) => r.player === name)).toBe(false);
    expect(rows.every((r) => r.aav >= 760_000 && Math.abs(bidPoints(r.years, r.aav) - r.points) < 0.011)).toBe(true);
  });
});

describe("the write gate for baseball", () => {
  it("lets the bid and the restructure through only when named, and never an extension", () => {
    expect(() => assertAllowedWrite(BASEBALL_BID_URL, ["baseball-bid"])).not.toThrow();
    expect(() => assertAllowedWrite(BASEBALL_RESTRUCTURE_URL, ["baseball-restructure"])).not.toThrow();
    expect(() => assertAllowedWrite(BASEBALL_BID_URL, ["lineup", "fa-offer"])).toThrow(ForbiddenWriteError);
    expect(() => assertAllowedWrite(BASEBALL_RESTRUCTURE_URL, ["baseball-bid"])).toThrow(ForbiddenWriteError);
    for (const p of ["/baseball/extension", "/baseball/extension/submit", "/baseball/real-life-extension", "/admin/player/x/delete"]) {
      expect(() => assertAllowedWrite(`${FODS_ORIGIN}${p}`, ["baseball-bid", "baseball-restructure"])).toThrow(ForbiddenWriteError);
    }
  });
});

describe("submitBaseballBid", () => {
  const input = { leagueId: AAA, teamName: "Gwinnett Stripers", player: "Andelzon Abad", years: 2, aav: 1_000_000 };
  const pages = (player: string) => ({
    [baseballFreeAgentsUrl(AAA, "Andelzon Abad")]: moves("free-agents-aaa-abad"),
    [baseballPendingBidsUrl(AAA)]: EMPTY_PENDING,
    [baseballPlayerUrl(ABAD)]: player,
  });

  it("finds him in AAA's pool, sends the form from his page and confirms from the Bid History", async () => {
    const b = new RecordedBrowser(pages(moves("player-free-agent")), (_url, _body, p) => {
      p.set(baseballPlayerUrl(ABAD), withHistory(moves("player-free-agent"), [["Gwinnett Stripers", 3.6, 2, 1_000_000, "2026-12-11T18:00:00"]]));
    });
    const r = await submitBaseballBid(b, input);
    expect(b.posts).toEqual([{ url: BASEBALL_BID_URL, body: { player_id: ABAD, years: "2", aav: "1000000", encoding: "urlencoded" } }]);
    expect(r).toMatchObject({ outcome: "confirmed", posted: true, playerId: ABAD, points: 3.6, years: 2, aav: 1_000_000, high: true });
  });

  it("posts nothing for a player not in AAA's own market", async () => {
    const b = new RecordedBrowser({ [baseballFreeAgentsUrl(AAA, "Randy Arozarena")]: moves("free-agents-aaa-abad"), [baseballPendingBidsUrl(AAA)]: EMPTY_PENDING });
    const r = await submitBaseballBid(b, { ...input, player: "Randy Arozarena" });
    expect(b.posts).toEqual([]);
    expect(r).toMatchObject({ outcome: "failed", posted: false });
    expect((r as { reason: string }).reason).toMatch(/not in this league's free-agent pool/);
  });

  it("posts nothing under another team's bid plus a point, and says what a raise needs", async () => {
    const b = new RecordedBrowser(pages(withHistory(moves("player-free-agent"), [["Durham Bulls", 46.3, 1, 23_150_000, "2026-12-11T05:07:30"]])));
    const r = await submitBaseballBid(b, { ...input, years: 1, aav: 23_500_000 });
    expect(b.posts).toEqual([]);
    expect(r).toMatchObject({ outcome: "failed", posted: false, outbid: { team: "Durham Bulls", points: 46.3, needed: 47.3 } });
    const ok = new RecordedBrowser(pages(withHistory(moves("player-free-agent"), [["Durham Bulls", 46.3, 1, 23_150_000, "2026-12-11T05:07:30"]])));
    await submitBaseballBid(ok, { ...input, years: 1, aav: aavForPoints(1, 47.3) });
    expect(ok.posts).toHaveLength(1);
  });

  it("posts nothing when Kyle's team already holds a bid this high", async () => {
    const b = new RecordedBrowser(pages(withHistory(moves("player-free-agent"), [["Gwinnett Stripers", 3.6, 2, 1_000_000, "2026-12-11T18:00:00"]])));
    const r = await submitBaseballBid(b, input);
    expect(b.posts).toEqual([]);
    expect(r).toMatchObject({ outcome: "confirmed", posted: false, high: true });
  });

  it("counts only this offseason's bids: an earlier season's on his page is no high bid now", async () => {
    const old: Array<[string, number, number, number, string]> = [["Round Rock Express", 6, 1, 3_000_000, "2026-02-23T13:59:49"]];
    // An ended auction: the rows stay on his page, the Active Bid banner does not.
    const ended = withHistory(moves("player-free-agent"), old).replace(/<div class="bid-status-banner">[\s\S]*?<\/p><\/div>/, "");
    const since = "2026-12-12T10:25:00Z";
    const refused = new RecordedBrowser(pages(ended));
    expect(await submitBaseballBid(refused, input)).toMatchObject({ outcome: "failed", posted: false, outbid: { team: "Round Rock Express", points: 6 } });
    expect(refused.posts).toEqual([]);
    const b = new RecordedBrowser(pages(ended), (_url, _body, p) => {
      p.set(baseballPlayerUrl(ABAD), withHistory(moves("player-free-agent"), [...old, ["Gwinnett Stripers", 3.6, 2, 1_000_000, "2026-12-20T18:00:00"]]));
    });
    const r = await submitBaseballBid(b, { ...input, since });
    expect(b.posts).toHaveLength(1);
    expect(r).toMatchObject({ outcome: "confirmed", posted: true, points: 3.6, high: true });
  });

  it("sends a raise past the walk-away only over the rival Kyle allowed it against", async () => {
    const jax: Array<[string, number, number, number, string]> = [["Jacksonville Jumbo Shrimp", 46.3, 1, 23_150_000, "2026-12-20T05:07:30"]];
    const raise = { ...input, years: 1, aav: aavForPoints(1, 47.3), onlyOver: "Jacksonville Jumbo Shrimp" };
    const ok = new RecordedBrowser(pages(withHistory(moves("player-free-agent"), jax)));
    await submitBaseballBid(ok, raise);
    expect(ok.posts).toHaveLength(1);
    const durham = new RecordedBrowser(pages(withHistory(moves("player-free-agent"), [["Durham Bulls", 46.3, 1, 23_150_000, "2026-12-20T05:07:30"]])));
    const r = await submitBaseballBid(durham, raise);
    expect(durham.posts).toEqual([]);
    expect(r).toMatchObject({ outcome: "failed", posted: false });
    expect((r as { reason: string }).reason).toMatch(/only against Jacksonville Jumbo Shrimp, and Durham Bulls holds the high bid now/);
  });

  it("refuses terms the form does not take", async () => {
    const b = new RecordedBrowser(pages(moves("player-free-agent")));
    expect(await submitBaseballBid(b, { ...input, aav: 700_000 })).toMatchObject({ outcome: "failed", posted: false });
    expect(await submitBaseballBid(b, { ...input, years: 6 })).toMatchObject({ outcome: "failed", posted: false });
    expect(await submitBaseballBid(b, { ...input, years: 1, aav: 780_000, stInvite: true })).toMatchObject({ outcome: "failed", posted: false });
    expect(b.posts).toEqual([]);
  });

  it("is failed, posted, when the Bid History does not show it afterwards", async () => {
    const b = new RecordedBrowser(pages(moves("player-free-agent")));
    const r = await submitBaseballBid(b, input);
    expect(b.posts).toHaveLength(1);
    expect(r).toMatchObject({ outcome: "failed", posted: true });
  });
});

describe("submitBaseballRestructure", () => {
  const roster = desk("roster-gwinnett");
  const coleInput = { teamId: GWINNETT, player: "Gerrit Cole", fodsId: COLE, fromYear: 2027, toYear: 2028, amount: 18_000_000 };
  const cole = moves("player-restructure-cole");
  const moved = (html: string, from: [string, string], to: [string, string]) => html.replace(`<td>${from[0]}</td>\n<td>${to[0]}</td>`, `<td>${from[1]}</td>\n<td>${to[1]}</td>`);
  const pages = (player: string) => ({ [`${FODS_ORIGIN}/baseball/roster/${GWINNETT}`]: roster, [baseballPlayerUrl(COLE)]: player });

  it("refuses Cole: his contract shows an earlier restructure, and the CBA allows one per contract", async () => {
    const b = new RecordedBrowser(pages(cole));
    const r = await submitBaseballRestructure(b, coleInput);
    expect(b.posts).toEqual([]);
    expect(r).toMatchObject({ outcome: "failed", posted: false });
    expect((r as { reason: string }).reason).toMatch(/-18,000,000 in 2029.*one per contract/);
  });

  it("with the commissioner's word, sends the form and confirms the two years moved", async () => {
    const b = new RecordedBrowser(pages(cole), (_url, _body, p) => {
      p.set(baseballPlayerUrl(COLE), moved(cole, ["$36,000,000", "$18,000,000"], ["$36,000,000", "$54,000,000"]));
      return JSON.stringify({ message: "Restructure processed" });
    });
    const r = await submitBaseballRestructure(b, { ...coleInput, allowAfterEarlier: true });
    expect(b.posts).toEqual([{ url: BASEBALL_RESTRUCTURE_URL, body: { player_id: COLE, team_id: GWINNETT, from_year: "2027", to_year: "2028", amount: "18000000", encoding: "multipart" } }]);
    expect(r).toMatchObject({ outcome: "confirmed", posted: true, from: { year: 2027, before: 36_000_000, after: 18_000_000 }, to: { year: 2028, before: 36_000_000, after: 54_000_000 } });
  });

  it("refuses more than half the year, odd amounts and the same year", async () => {
    const b = new RecordedBrowser(pages(cole));
    for (const bad of [{ amount: 18_010_000 }, { amount: 1_234_567 }, { toYear: 2027 }]) {
      expect(await submitBaseballRestructure(b, { ...coleInput, allowAfterEarlier: true, ...bad })).toMatchObject({ outcome: "failed", posted: false });
    }
    expect(b.posts).toEqual([]);
  });

  it("refuses when the team's restructure is used", async () => {
    const used = roster.replace('<span class="roster-count-label">Restructures</span>\n<span class="roster-count-value">0/1</span>', '<span class="roster-count-label">Restructures</span>\n<span class="roster-count-value">1/1</span>');
    expect(used).not.toBe(roster);
    const b = new RecordedBrowser({ [`${FODS_ORIGIN}/baseball/roster/${GWINNETT}`]: used, [baseballPlayerUrl(COLE)]: cole });
    const r = await submitBaseballRestructure(b, { ...coleInput, allowAfterEarlier: true });
    expect(b.posts).toEqual([]);
    expect((r as { reason: string }).reason).toMatch(/used its restructure/);
  });

  // FODS's answer on Dec 12 2026 to Woodruff's restructure: the contract stayed, the counter read 1/1 with his name, and the
  // log said "to64time submitted a restructure request for Brandon Woodruff" (the commissioner approves it).
  const requested = (name: string) =>
    roster.replace('<span class="roster-count-label">Restructures</span>\n<span class="roster-count-value">0/1</span>', `<span class="roster-count-label">Restructures</span>\n<span class="roster-count-value" title="${name}">1/1 <span class="info-hint" title="${name}">ⓘ</span></span>`);

  it("confirms a request FODS took for the commissioner, the contract not yet moved", async () => {
    expect(requested("Gerrit Cole")).not.toBe(roster);
    const b = new RecordedBrowser(pages(cole), (_url, _body, p) => {
      p.set(`${FODS_ORIGIN}/baseball/roster/${GWINNETT}`, requested("Gerrit Cole"));
      return JSON.stringify({ message: "Restructure request submitted" });
    });
    const r = await submitBaseballRestructure(b, { ...coleInput, allowAfterEarlier: true });
    expect(b.posts).toHaveLength(1);
    expect(r).toMatchObject({ outcome: "confirmed", posted: true, request: true, from: { year: 2027, before: 36_000_000, after: 36_000_000 } });
    expect((r as { note: string }).note).toMatch(/Restructures 1\/1, Gerrit Cole.*commissioner approves/);
  });

  it("never sends it again once FODS counts his request, and refuses when the count names someone else", async () => {
    const mine = new RecordedBrowser({ [`${FODS_ORIGIN}/baseball/roster/${GWINNETT}`]: requested("Gerrit Cole"), [baseballPlayerUrl(COLE)]: cole });
    expect(await submitBaseballRestructure(mine, { ...coleInput, allowAfterEarlier: true })).toMatchObject({ outcome: "confirmed", posted: false, request: true });
    expect(mine.posts).toEqual([]);
    const other = new RecordedBrowser({ [`${FODS_ORIGIN}/baseball/roster/${GWINNETT}`]: requested("Brandon Woodruff"), [baseballPlayerUrl(COLE)]: cole });
    expect(await submitBaseballRestructure(other, { ...coleInput, allowAfterEarlier: true })).toMatchObject({ outcome: "failed", posted: false });
    expect(other.posts).toEqual([]);
  });

  it("is a clean refusal when FODS says no and nothing moved", async () => {
    const b = new RecordedBrowser(pages(cole), () => JSON.stringify({ error: "This contract has already been restructured" }));
    const r = await submitBaseballRestructure(b, { ...coleInput, allowAfterEarlier: true });
    expect(b.posts).toHaveLength(1);
    expect(r).toMatchObject({ outcome: "failed", posted: false });
    expect((r as { reason: string }).reason).toMatch(/already been restructured/);
  });
});
