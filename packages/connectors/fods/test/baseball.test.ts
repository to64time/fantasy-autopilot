/**
 * FODS's baseball pages, read from Kyle's real pages of Dec 10 2026 (fixtures/baseball/fods/, trimmed: scripts, styles
 * and images out, the minor-league tables cut short). The roster on his own page (a drag-handle column first) and on
 * another team's, the transaction log (UTC times), the trade block, the empty bids and waivers, the calendar with
 * dates and without, and the offseason pages as states.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BASEBALL_LEAGUE_IDS,
  BaseballRosterUnreadError,
  activityTime,
  baseballDollars,
  baseballPageState,
  baseballUrls,
  contractCell,
  parseBaseballActivity,
  parseBaseballCalendar,
  parseBaseballRoster,
  parseBaseballStandings,
  parsePendingBids,
  parseTradeBlock,
  parseWaivers,
} from "../src/index";

const page = (name: string) => readFileSync(new URL(`../../../../fixtures/baseball/fods/${name}-2026-12-10.html`, import.meta.url), "utf8");

describe("FODS's baseball roster page", () => {
  it("reads Kyle's own: the owner, the counts bar, the money by year, each player's contract and the dead cap", () => {
    const g = parseBaseballRoster(page("roster-gwinnett"));
    expect(g.team).toBe("Gwinnett Stripers");
    expect(g.owner).toBe("to64time");
    expect(g.isbpBalance).toBe(4_232_699);
    expect(g.milbBalance).toBe(277_600);
    expect(g.counts["26-Man"]).toEqual({ n: 25, max: 26 });
    expect(g.counts["40-Man"]).toEqual({ n: 40, max: 40 });
    expect(g.counts.Minors).toEqual({ n: 80 });
    expect(g.counts.Extensions).toEqual({ n: 3, max: 2, note: "Brandon Woodruff, David Peterson, Tyler Stephenson" });
    expect(g.years[0]).toBe("2026");
    expect(g.financials["Total Payroll"]!["2027"]).toBe(217_373_067);
    expect(g.financials["Luxury Tax Limit"]!["2027"]).toBe(244_000_000);
    expect(g.financials["Tax Space (+/-)"]!["2026"]).toBe(-15_391_119);
    expect(g.financials["Tax Space (+/-)"]!["2027"]).toBe(26_626_933);
    expect(g.sections.map((s) => [s.title, s.players])).toEqual([
      ["26-Man Roster", 25],
      ["40-Man Roster (Minors)", 15],
      ["Minor Leagues (Non-40)", 12],
      ["Injured List (0)", 0],
      ["Restricted/Suspended List (0)", 0],
      ["Dead Cap", 0],
      ["Top-6 Lottery Picks", 0],
    ]);
    expect(g.deadCap).toEqual([
      { player: "Jeff Mcneil", year: 2026, amount: 3_125_000, note: "Trade Retention (25%)" },
      { player: "Matt Shaw", year: 2026, amount: 380_000, note: "Trade Retention (50%)" },
    ]);
    // Two players are named Max Muncy in AAA: the id tells them apart. Gwinnett's shows C, LAD, 29.5 points.
    const muncy = g.players.find((p) => p.name === "Max Muncy")!;
    expect(muncy).toMatchObject({ id: "ccbfa5e8-c1b0-40ae-8e50-d48881d69067", milb: true, positions: ["C"], mlbTeam: "LAD", fpts: 29.5, status: "active", contract: { "2026": 12_000_000, "2027": "UFA" } });
    // A negative year (FODS's -$18M for Cole in 2029) is kept as FODS shows it.
    expect(g.players.find((p) => p.name === "Gerrit Cole")!.contract).toEqual({ "2026": 27_000_000, "2027": 36_000_000, "2028": 36_000_000, "2029": -18_000_000 });
    const pages = g.players.find((p) => p.name === "Pedro Pages")!;
    expect(pages).toMatchObject({ status: "forty-minors", statusText: "40-Man (Minors)", options: "1yr / 0s", contract: { "2026": 760_000, "2027": "TC", "2028": "ARB1", "2029": "ARB2", "2030": "ARB3", "2031": "UFA" } });
    expect(g.players.filter((p) => p.status === "minors").length).toBe(12);
    expect(g.teamId).toBeUndefined(); // his own page has no Propose Trade link
  });

  it("reads another team's (no drag handle, a Propose Trade link)", () => {
    const d = parseBaseballRoster(page("roster-durham"));
    expect(d.team).toBe("Durham Bulls");
    expect(d.owner).toBe("Mike");
    expect(d.teamId).toBe("2a0cf61e-53b3-4a94-a9c6-fbdc4888db03");
    expect(d.players[0]).toMatchObject({ id: "49d6b572-7499-4135-b9e4-2ee1a576f068", name: "Ryan Jeffers", positions: ["C", "DH"], mlbTeam: "MIN", fpts: 260.5, status: "active", contract: { "2026": 6_700_000, "2027": "UFA" } });
    const other = d.players.find((p) => p.name === "Max Muncy")!;
    expect(other).toMatchObject({ id: "513977ba-2800-4e72-a96c-f35a1660d1d1", mlbTeam: "OAK", fpts: 495.5 });
  });

  it("reads a money table sorted by its year column (the arrow FODS adds to a sorted header, audit R-02)", () => {
    const sorted = page("roster-gwinnett").replace("<th>Year</th>", "<th>Year \u25B2</th>");
    expect(sorted).not.toBe(page("roster-gwinnett"));
    expect(parseBaseballRoster(sorted).financials["Total Payroll"]!["2027"]).toBe(217_373_067);
  });

  it("never reads a page that is not a roster as a roster of nobody with no payroll (audit R-02)", () => {
    expect(() => parseBaseballRoster(page("bids-pending"))).toThrow(BaseballRosterUnreadError);
    expect(() => parseBaseballRoster(page("bids-pending"))).toThrow(/did not read as a roster \(no money table, no player\)/);
    // His page with the money table gone (FODS renamed its Year column): a loud miss, not a roster without money.
    const noMoney = page("roster-gwinnett").replace(/<th>Year<\/th>/g, "<th>Season</th>");
    expect(() => parseBaseballRoster(noMoney)).toThrow(/no money table/);
  });
});

describe("FODS's baseball league pages", () => {
  it("reads the transaction log newest first, its times in UTC", () => {
    expect(activityTime("Dec 11, 2026 2:40 AM")).toBe("2026-12-11T02:40:00.000Z");
    expect(activityTime("Sep 05, 2026 1:24 PM")).toBe("2026-09-05T13:24:00.000Z");
    expect(activityTime("Dec 11, 2026 12:05 AM")).toBe("2026-12-11T00:05:00.000Z");
    expect(activityTime("yesterday")).toBeUndefined();
    const aaa = parseBaseballActivity(page("activity-aaa"));
    expect(aaa).toHaveLength(60);
    expect(aaa[0]).toEqual({ at: "2026-11-28T02:07:00.000Z", type: "Roster Move", league: "AAA", team: "Rochester Red Wings", details: "Rochester Red Wings promoted Braden Montgomery to 40-Man roster" });
    expect(aaa.every((a) => a.league === "AAA")).toBe(true);
    const all = parseBaseballActivity(page("activity-all"));
    expect(all[0]).toMatchObject({ type: "Dropped Player", league: "MLB", team: "Washington Nationals" });
    expect(all.some((a) => /tendered .* a team-control contract for 2027/.test(a.details))).toBe(true);
  });

  it("reads the trade block with each team's id and notes, and the empty bids and waivers", () => {
    const block = parseTradeBlock(page("trade-block-aaa"));
    expect(block).toHaveLength(55);
    expect(new Set(block.map((b) => b.team)).size).toBe(19);
    expect(block[0]).toMatchObject({ team: "Albuquerque Isotopes", teamId: "fb8f1cfa-cf41-4255-b2b1-cf13b990e698", playerId: "e0f73a89-da1b-48a5-86b2-d283ccca433c", name: "Dominic Smith", positions: ["1B", "DH"], mlbTeam: "ATL", contract: { "2026": 1_000_000 }, notes: "throw me a solid prospect" });
    // "$ARB3" and "$ARB 4" on the block read as the contract words.
    expect(block.find((b) => b.name === "Mackenzie Gore")!.contract).toEqual({ "2026": 3_780_000, "2027": "ARB3", "2028": "ARB4" });
    expect(parsePendingBids(page("bids-pending"))).toEqual([]);
    expect(parseWaivers(page("waivers"))).toEqual([]);
  });

  it("reads the calendar with its dates, and the next year's empty one", () => {
    expect(parseBaseballCalendar(page("calendar-y2026"))).toEqual({
      year: 2026,
      dates: [
        { date: "Sun, Feb 15", event: "IFA Window Opens", when: "passed" },
        { date: "Wed, Mar 25", event: "Extension Deadline", when: "passed" },
        { date: "Thu, Mar 26", event: "Opening Day", when: "passed" },
        { date: "Wed, Jul 15", event: "Trade Deadline", when: "passed" },
      ],
    });
    expect(parseBaseballCalendar(page("calendar-y2027"))).toEqual({ year: 2027, dates: [], empty: "No dates set for 2027 yet." });
  });

  it("reads the standings by league and division, ties and the leader's dash included (2026: 858 matchups, mostly ties)", () => {
    const html = readFileSync(new URL("../../../../fixtures/baseball/fods/standings-y2026-2026-12-16.html", import.meta.url), "utf8");
    const s = parseBaseballStandings(html);
    expect(s.season).toBe(2026);
    expect(s.settled).toBe(858);
    expect(s.rows).toHaveLength(30);
    const nlEast = s.rows.filter((r) => r.league === "National League" && r.division === "East").map((r) => r.team);
    expect(nlEast).toEqual(["Lehigh Valley IronPigs", "Syracuse Mets", "Jacksonville Jumbo Shrimp", "Gwinnett Stripers", "Rochester Red Wings"]);
    expect(s.rows.find((r) => r.team === "Gwinnett Stripers")).toEqual({ team: "Gwinnett Stripers", league: "National League", division: "East", w: 0, l: 1, t: 58, pct: 0, gb: 1, pf: 16.83 });
    expect(s.rows.find((r) => r.team === "Durham Bulls")).toMatchObject({ league: "American League", division: "East", w: 1, l: 0, gb: 0 });
    expect(baseballUrls.standings("22222222-2222-2222-2222-222222222222", 2027)).toBe("https://frontofficedynastysports.com/baseball/standings?league_id=22222222-2222-2222-2222-222222222222&year=2027");
  });

  it("reads the offseason pages as their state: words without the forms, and their tables", () => {
    const tc = baseballPageState(page("team-control"));
    expect(tc.title).toBe("Team Control");
    expect(tc.text).toContain("The commissioner hasn't set the 2026 TC salary yet.");
    expect(baseballPageState(page("draft-room")).title).toBe("Draft Room is Closed");
    expect(baseballPageState(page("rule5-draft")).text).toContain("The Rule V draft room is closed.");
    expect(baseballPageState(page("fypd-lottery")).text).toContain("No lottery program yet");
    const arb = baseballPageState(page("arbitration"));
    expect(arb.text).toBe("Arbitration Management (2026) No arbitration-eligible players found for this team.");
    const qo = baseballPageState(page("qualifying-offers"));
    expect(qo.tables).toHaveLength(1);
    expect(qo.tables[0]!.rows.map((r) => r.cells.Team)).toEqual(Array(5).fill("Gwinnett Stripers"));
    expect(qo.tables[0]!.rows[0]).toMatchObject({ playerId: "1c18dbb1-5223-4775-a58d-369f22c2bc1b", cells: { "2026 Contract": "6000000" } });
  });

  it("builds the baseball addresses on FODS's own origin, the league by id", () => {
    const L = BASEBALL_LEAGUE_IDS.AAA;
    expect(baseballUrls.activity(L)).toBe("https://frontofficedynastysports.com/baseball/activity?league_id=22222222-2222-2222-2222-222222222222&transaction_type=");
    expect(baseballUrls.calendar(L, 2027)).toBe("https://frontofficedynastysports.com/baseball/calendar?league_id=22222222-2222-2222-2222-222222222222&year=2027");
    expect(baseballUrls.roster("1db017ca-548e-4e3c-a419-863e4981d64d")).toBe("https://frontofficedynastysports.com/baseball/roster/1db017ca-548e-4e3c-a419-863e4981d64d");
    expect(Object.values(baseballUrls).every((f) => (f as (a: string, b: number) => string)(L, 2027).startsWith("https://frontofficedynastysports.com/baseball"))).toBe(true);
  });

  it("reads a contract year's cell", () => {
    expect(baseballDollars("$-15,391,119")).toBe(-15_391_119);
    expect(contractCell("$12,000,000")).toBe(12_000_000);
    expect(contractCell(" UFA ")).toBe("UFA");
    expect(contractCell("ARB 1")).toBe("ARB1");
    expect(contractCell("$ARB 4")).toBe("ARB4");
    expect(contractCell("--")).toBeNull();
  });
});
