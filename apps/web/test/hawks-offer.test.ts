/**
 * A Slack trade offer on the Hawks' Trades page (Kyle, Nov 25 2026: "Contracts + grade"): the other team's contracts
 * from its cap table (every season) before the Rosters page, the change to Kyle's books by season with the cap holds
 * shown as renounceable and never counted, and the Red Team's case against from the numbers on the page (templates, no
 * model). The Memphis offer of Nov 24 against the real My Team page of Oct 20; Fox's years as the archived Memphis cap
 * table shows them.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type FodsRostersPage, parseMyTeamPage } from "@fa/connector-fods";
import type { TradeOffer } from "@fa/planner/nba-trade-offers";
import { requireRuleset } from "@fa/rules";
import { type DynastyPayload, booksBySeason, booksChange, gradeHawksTrade, offerCapTable, offerVersionIndex, redTeamCase } from "../lib/hawks-trade";

const root = new URL("../../../", import.meta.url).pathname;
const fx = (p: string) => readFileSync(root + p, "utf8");
const ruleset = requireRuleset(JSON.parse(fx("leagues/hawks/ruleset.v1.json")));
const myTeam = parseMyTeamPage(fx("fixtures/hawks/fods/my-team-2026-10-20.html"));
const MEM = "mem0000000000001";

const ros = (id: string, name: string, v: number) => ({ id, name, gamesRemaining: 60, perGame: v / 60, pPlay: 0.9, ros: v, horizonGames: 3, horizon: v / 20, note: "" });
const mine = {
  name: "Atlanta Hawks",
  players: [["kuzma", "Kyle Kuzma"], ["poole", "Jordan Poole"], ["achiuwa", "Precious Achiuwa"], ["peterson", "Darryn Peterson"], ["thomas", "Cameron Thomas"], ["jackson", "Isaiah Jackson"], ["trent", "Gary Trent"]].map(([id, name]) => ({ id: id!, name: name!, status: "active" as const })),
  ros: [ros("kuzma", "Kyle Kuzma", 1500), ros("poole", "Jordan Poole", 1600), ros("achiuwa", "Precious Achiuwa", 900), ros("peterson", "Darryn Peterson", 1700), ros("thomas", "Cameron Thomas", 1550), ros("jackson", "Isaiah Jackson", 800), ros("trent", "Gary Trent", 1000)],
};
const theirs = { name: "Memphis Grizzlies", players: [{ id: "fox", name: "De'Aaron Fox", status: "active" as const }, { id: "zion", name: "Zion Williamson", status: "active" as const }], ros: [ros("fox", "De'Aaron Fox", 2100), ros("zion", "Zion Williamson", 1900)] };
const dynasty = (values: Array<[string, string, number[], number?]>): DynastyPayload => ({ model: "nba-dynasty-v1.6", currentSeason: 2027, window: { seasons: 5, decay: 0.9, weights: [0.5, 0.7, 0.9, 1, 1] }, values: values.map(([id, name, later, age]) => ({ id, name, later, basis: "curve", note: "", flags: [], ...(age !== undefined ? { age } : {}) })), picks: [] });
const myDynasty = dynasty([["kuzma", "Kyle Kuzma", [900, 600, 300, 100], 31], ["poole", "Jordan Poole", [1500, 1400, 1300, 1200], 27], ["achiuwa", "Precious Achiuwa", [800, 700, 600, 500], 27], ["peterson", "Darryn Peterson", [1900, 2100, 2300, 2400], 19], ["thomas", "Cameron Thomas", [1500, 1500, 1400, 1300], 25], ["jackson", "Isaiah Jackson", [800, 800, 800, 800], 24], ["trent", "Gary Trent", [900, 800, 700, 600], 28]]);
const theirDynasty = dynasty([["fox", "De'Aaron Fox", [2000, 1900, 1800, 1650], 28], ["zion", "Zion Williamson", [1900, 1850, 1800, 1700], 26]]);

/** The offer as the worker stores it on the talk: Fox's contract from Memphis's cap table (read Nov 22 2026). */
const offer: TradeOffer = {
  id: "D0MEMPHISDM001:1795540560.000100",
  ts: "1795540560.000100",
  at: "2026-11-24T17:16:00.000Z",
  channel: { id: "D0MEMPHISDM001", kind: "dm" },
  kind: "dm",
  teamId: MEM,
  teamName: "Memphis Grizzlies",
  author: "Memphis Grizzlies (Commish)",
  text: "Would you consider\n\nFox\n\nFor\n\nKuzma\nPoole",
  versions: [
    { give: ["kuzma", "poole"], get: ["fox"], givePicks: [], getPicks: [], giveNames: ["Kyle Kuzma", "Jordan Poole"], getNames: ["De'Aaron Fox"], unresolvedPicks: [] },
    { give: ["kuzma", "achiuwa"], get: ["fox"], givePicks: [], getPicks: [], giveNames: ["Kyle Kuzma", "Precious Achiuwa"], getNames: ["De'Aaron Fox"], unresolvedPicks: [] },
    { give: ["poole", "achiuwa"], get: ["fox"], givePicks: [], getPicks: [], giveNames: ["Jordan Poole", "Precious Achiuwa"], getNames: ["De'Aaron Fox"], unresolvedPicks: [] },
  ],
  notes: [{ text: "after 12/1", about: "Precious Achiuwa" }],
  unresolved: [],
  typos: [{ written: "Prescious", name: "Precious Achiuwa" }],
  reply: { id: "D0MEMPHISDM001:1795541101.000100", at: "2026-11-24T17:25:01.000Z", text: "I'll look into it " },
  replies: [
    { id: "D0MEMPHISDM001:1795541101.000100", at: "2026-11-24T17:25:01.000Z", text: "I'll look into it " },
    { id: "D0MEMPHISDM001:1795633980.000100", at: "2026-11-25T19:13:00.000Z", text: "no thanks im not looking for that long term contract" },
  ],
  contracts: [
    {
      side: "get",
      id: "fox",
      name: "De'Aaron Fox",
      source: "cap-table",
      at: "2026-11-22T02:48:36.276Z",
      unit: "active",
      salary: 46_500_000,
      years: [
        { season: "2026-27", salary: 46_500_000 },
        { season: "2027-28", salary: 51_900_000 },
        { season: "2028-29", salary: 54_400_000 },
        { season: "2029-30", salary: 56_900_000 },
        { season: "2030-31", salary: 59_300_000, kind: "player-option" },
        { season: "2031-32", salary: null, kind: "ufa-year" },
      ],
    },
  ],
};
/** Memphis on the Rosters page: this season only, and its payroll for the salary check. */
const rosters: FodsRostersPage = { teams: [{ name: "Memphis Grizzlies", contracts: [{ id: "x", name: "DeAaron Fox", tags: [], unit: "active", salary: 46_500_000, years: [{ season: "2026-27", salary: 46_500_000 }] }], payroll: 237_888_440 }], unassigned: 0, verified: true, layout: "cards", season: "2026-27" };

const grade = (v: number, withTable = true) =>
  gradeHawksTrade({
    date: "2026-11-26",
    me: { ...mine, cap: myTeam, dynasty: myDynasty },
    them: { ...theirs, dynasty: theirDynasty, rosters, ...(withTable ? { capTable: offerCapTable(offer)! } : {}) },
    competeSeason: 2030,
    give: offer.versions[v]!.give,
    get: offer.versions[v]!.get,
    givePicks: [],
    ruleset,
  });

describe("an offer's contracts and the change to Kyle's books", () => {
  it("reads Fox's contract from Memphis's cap table, every season, before the Rosters page", () => {
    const r = grade(0);
    const fox = r.contracts.find((c) => c.id === "fox")!;
    expect(fox).toMatchObject({ side: "get", found: true, source: "cap-table", unit: "active", salary: 46_500_000, through: "2030-31", flags: ["2030-31 player option"] });
    expect(fox.years.map((y) => y.salary)).toEqual([46_500_000, 51_900_000, 54_400_000, 56_900_000, 59_300_000, null]);
    expect(r.contracts.filter((c) => c.side === "give").map((c) => [c.name, c.source, c.salary])).toEqual([["Kyle Kuzma", "my-team", 35_000_000], ["Jordan Poole", "my-team", 30_235_957]]);
    // Every season My Team shows is in the fee table now: no "this season's salary only" hole.
    expect(r.feesUnknown).toBeUndefined();
    expect(r.fees.map((f) => f.season)).toEqual(myTeam.seasons);
    // Without the cap table, the Rosters page's one season leaves the later ones unknown, as before.
    const bare = grade(0, false);
    expect(bare.contracts.find((c) => c.id === "fox")!.source).toBe("rosters");
    expect(bare.feesUnknown!.map((u) => u.season)).toEqual(myTeam.seasons.slice(1));
  });

  it("adds incoming less outgoing by season, the cap holds that leave with Kuzma and Poole renounceable and not counted", () => {
    const books = booksBySeason(grade(0).contracts);
    expect(books.map((b) => [b.season, b.out, b.in, b.net, b.known])).toEqual([
      ["2026-27", 65_235_957, 46_500_000, -18_735_957, true],
      ["2027-28", 0, 51_900_000, 51_900_000, true],
      ["2028-29", 0, 54_400_000, 54_400_000, true],
      ["2029-30", 0, 56_900_000, 56_900_000, true],
      ["2030-31", 0, 59_300_000, 59_300_000, true],
    ]);
    expect(books[1]!.holds).toEqual([{ side: "give", name: "Kyle Kuzma", amount: 35_000_000, kind: "cap-hold" }, { side: "give", name: "Jordan Poole", amount: 30_235_957, kind: "cap-hold" }]);
    expect(books[4]!.options).toEqual([{ side: "get", name: "De'Aaron Fox", kind: "player-option" }]);
    expect(books.map(booksChange)).toEqual(["−$18.736M", "+$51.9M", "+$54.4M", "+$56.9M", "+$59.3M"]);
    // Achiuwa runs through 2029-30 and holds a 2030-31 cap hold on My Team: it leaves with him, never counted.
    const v2 = booksBySeason(grade(1).contracts);
    expect(v2[4]).toMatchObject({ season: "2030-31", out: 0, in: 59_300_000, holds: [{ side: "give", name: "Precious Achiuwa", amount: 17_300_600, kind: "cap-hold" }] });
    // The Rosters page alone: the later seasons are unknown, never $0.
    const partial = booksBySeason(grade(0, false).contracts);
    expect(partial.slice(1).every((b) => !b.known && b.unknown.some((u) => u.name === "De'Aaron Fox" && /this season only/.test(u.why)))).toBe(true);
  });
});

describe("the Red Team's case against", () => {
  it("states what the page shows against the trade: the compete season's salary, the option, the timing note, the age", () => {
    const r = grade(1);
    const books = booksBySeason(r.contracts);
    const lines = redTeamCase({ result: r, books, theirName: "Memphis Grizzlies", competeSeason: 2030, cap: ruleset.cap!, ages: new Map([["fox", 28]]), notes: offer.notes, unresolved: [] });
    // Fox's $56.9M in, Achiuwa's $17.3M out.
    expect(lines).toContain("It adds $39.599M to 2029-30, the compete season (De'Aaron Fox), when the room counts most.");
    expect(lines).toContain("De'Aaron Fox's 2030-31 is a player option: he decides, not you.");
    expect(lines).toContain('Precious Achiuwa comes "after 12/1": until then this version cannot be made as written.');
    expect(lines).toContain("De'Aaron Fox is 28 now and 31 in 2029-30.");
    // Memphis's payroll ($237.9M, its cap table's Year Total) is within apron #2: the Capologist's veto is in the case too.
    expect(lines.some((l) => l.startsWith("The Capologist's check says illegal: Memphis Grizzlies: within apron #2"))).toBe(true);
    // The note is about Achiuwa: version 1 (Kuzma + Poole) does not carry it.
    const v1 = grade(0);
    expect(redTeamCase({ result: v1, books: booksBySeason(v1.contracts), theirName: "Memphis Grizzlies", competeSeason: 2030, notes: offer.notes }).some((l) => l.includes("after 12/1"))).toBe(false);
  });

  it("names the seasons the trade loses value, what is unknown and what the post left unmatched", () => {
    const r = grade(0, false);
    const lines = redTeamCase({ result: r, books: booksBySeason(r.contracts), theirName: "Memphis Grizzlies", competeSeason: 2030, unresolved: [{ text: "Johnson", why: "two players" }] });
    const losing = r.dynasty!.seasons.filter((_, k) => r.dynasty!.my.bySeason[k]!.delta < 0);
    if (losing.length) expect(lines[0]).toMatch(/^It costs you lineup value in /);
    expect(lines).toContain("Salaries unknown in 2027-28, 2028-29, 2029-30, 2030-31 (De'Aaron Fox): the books here are partial.");
    expect(lines.at(-1)).toBe("Not matched in the post, left out of every version: Johnson.");
  });
});

describe("the offer on the page", () => {
  it("knows which version the page shows, whatever the order of the ids", () => {
    expect(offerVersionIndex(offer, { give: ["poole", "kuzma"], get: ["fox"], givePicks: [], getPicks: [] })).toBe(0);
    expect(offerVersionIndex(offer, { give: ["achiuwa", "poole"], get: ["fox"], givePicks: [], getPicks: [] })).toBe(2);
    expect(offerVersionIndex(offer, { give: ["kuzma"], get: ["fox"], givePicks: [], getPicks: [] })).toBe(-1);
  });

  it("takes only their side's cap-table contracts, with the read date", () => {
    const t = offerCapTable(offer)!;
    expect(t.at).toBe("2026-11-22T02:48:36.276Z");
    expect(t.contracts.map((c) => [c.name, c.unit, c.salary, c.years.length])).toEqual([["De'Aaron Fox", "active", 46_500_000, 6]]);
    expect(offerCapTable({ contracts: [{ side: "get", id: "x", name: "X", source: "rosters", years: [] }] })).toBeUndefined();
  });
});

describe("the offer's sections on the page (phone first: lists and a four-column table)", async () => {
  const React = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { vi } = await import("vitest");
  vi.stubGlobal("React", React);
  const page = await import("../components/HawksTrades");
  const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();

  it("puts Kyle's reply at the top, then the post, its versions as links (the one shown in bold), the timing note", () => {
    const html = renderToStaticMarkup(React.createElement(page.OfferBlock, { offer, current: 1, base: "hawks" }));
    const t = text(html);
    // The latest answer on top: his word on it.
    expect(t.indexOf("You replied Wed, Nov 25, 11:13 AM PST: “no thanks im not looking for that long term contract” Earlier, Tue, Nov 24, 9:25 AM PST: “I'll look into it”")).toBe(0);
    expect(t).toContain("Offer from Memphis Grizzlies on Slack, Tue, Nov 24, 9:16 AM PST");
    expect(t).toContain("Memphis Grizzlies (Commish) in a DM to you");
    expect(html).toContain(`href="/l/hawks/trades?team=${MEM}&amp;give=kuzma,poole&amp;get=fox&amp;offer=D0MEMPHISDM001%3A1795540560.000100#offer"`);
    expect(t).toContain("You get De'Aaron Fox for Kyle Kuzma + Precious Achiuwa (graded below)");
    expect(html).not.toContain("give=kuzma,achiuwa"); // the version shown is not a link
    expect(t).toContain("Timing Precious Achiuwa: after 12/1");
    expect(t).toContain("Read “Prescious” as Precious Achiuwa");
  });

  it("lists open offers before answered ones", () => {
    const open: TradeOffer = { ...offer, id: "D0PORTLANDDM01:1795700000.000100", at: "2026-11-25T22:00:00.000Z", teamName: "Portland Trail Blazers", teamId: "por", reply: undefined } as TradeOffer;
    const html = renderToStaticMarkup(React.createElement(page.OfferList, { offers: [open, offer], current: offer.id, league: "hawks" }));
    const t = text(html);
    expect(t).toMatch(/^Offers on Slack · 1 open Portland Trail Blazers: .* Open Memphis Grizzlies: De'Aaron Fox for Kyle Kuzma \+ Jordan Poole \(3 versions\) · Tue, Nov 24, 9:16 AM PST You replied Wed, Nov 25, 11:13 AM PST · shown above$/);
  });

  it("shows every contract year with FODS's marks and the books table by season", () => {
    const r = grade(0);
    const c = text(renderToStaticMarkup(React.createElement(page.Contracts, { contracts: r.contracts, picks: [{ side: "get", label: "2028 2nd (LAC)", from: "LA Clippers" }], capTableAt: "2026-11-22T02:48:36.276Z" })));
    expect(c).toContain("I get: De'Aaron Fox FODS cap table, read");
    expect(c).toContain("2026-27 $46.5M 2027-28 $51.9M 2028-29 $54.4M 2029-30 $56.9M 2030-31 $59.3M player option 2031-32 UFA");
    expect(c).toContain("I give: Kyle Kuzma FODS My Team 2026-27 $35M 2027-28 $35M cap hold");
    expect(c).toContain("I get: 2028 2nd (LAC) originally LA Clippers'; a rookie-scale contract once drafted (CBA Pg. 11)");
    const b = text(renderToStaticMarkup(React.createElement(page.Books, { books: booksBySeason(r.contracts), competeSeason: 2030 })));
    expect(b).toContain("2029-30 (compete) — $56.9M +$56.9M");
    expect(b).toContain("Not counted, renounceable: Kyle Kuzma's 2027-28 cap hold ($35M, leaves with him); Jordan Poole's 2027-28 cap hold ($30.236M, leaves with him).");
    expect(b).toContain("Counted, an option year: De'Aaron Fox's 2030-31 player option.");
  });
});
