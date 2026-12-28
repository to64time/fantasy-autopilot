/**
 * The weekly Gwinnett report (Kyle, Dec 11 2026; docs/BASEBALL-REPORT.md) on a small AAA league: the NL East race by
 * projected lineup strength with the week's change and who moved it, the playoff line, money against the tax line and
 * Kyle's $20M-over ceiling in real dollars, the farm, the open moves (ledger, bids, windows, dates, DMs) and the league's
 * week, each with one push line.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { BaseballDeskRead, BaseballRosterPage, BaseballRosterPlayer } from "../src/mlb/desk";
import type { MlbValuesFile } from "../src/mlb/strength";
import { type GwinnettReportConfig, type GwinnettReportInput, buildGwinnettReport, projectedSeeds, realCost } from "../src/mlb/weekly-report";

const file = JSON.parse(readFileSync(new URL("../../../leagues/baseball/report.json", import.meta.url), "utf8")) as Omit<GwinnettReportConfig, "myTeam" | "league">;
const config: GwinnettReportConfig = { ...file, myTeam: { id: "gw", name: "Gwinnett Stripers" }, league: "AAA" };

const REPL = { C: 1.7, "1B": 1.8, "2B": 1.9, SS: 1.9, "3B": 2.0, OF: 2.0, UT: 2.0, SP: 8.3, RP: 1.9 };
const values: MlbValuesFile = {
  season: 2027,
  modelDate: "2026-12-11",
  model: "test",
  sources: {},
  replacement: REPL,
  players: {
    g1: { name: "Gwinnett First", elig: ["1B", "UT"], hit: [500, 150] }, // 230 at 1B
    g2: { name: "Gwinnett Ace", elig: ["SP"], pitchPar: 120 },
    gk: { name: "Aaron Walton", elig: [], prospect: { valueM: 27.59, level: "AA", org: "CLE", age: 22 } },
    gk2: { name: "Gone Kid", elig: [], prospect: { valueM: 5, level: "A", org: "ATL", age: 19 } },
    j1: { name: "Jax Outfielder", elig: ["OF", "UT"], hit: [520, 150] }, // 220 at OF
    j2: { name: "Jax Ace", elig: ["SP"], pitchPar: 200 },
    j3: { name: "Jax Closer", elig: ["RP"], pitchPar: 40 },
    jk: { name: "Jax Kid", elig: [], prospect: { valueM: 40, level: "AAA", org: "MIA", age: 21 } },
    l1: { name: "Lehigh Second", elig: ["2B", "UT"], hit: [400, 150] }, // 115
    e1: { name: "El Paso Ace", elig: ["SP"], pitchPar: 600 },
    lo1: { name: "Louisville Ace", elig: ["SP"], pitchPar: 500 },
    m1: { name: "Memphis Ace", elig: ["SP"], pitchPar: 450 },
    n1: { name: "Nashville Ace", elig: ["SP"], pitchPar: 400 },
    i1: { name: "Iowa Ace", elig: ["SP"], pitchPar: 380 },
  },
};

const p = (id: string, status = "active", contract: BaseballRosterPlayer["contract"] = { "2027": 1_000_000 }): BaseballRosterPlayer => ({ id, name: values.players[id]?.name ?? id, milb: false, positions: [], status, statusText: status, section: "", contract });
const fin = (payroll: number, line = 244_000_000, next?: number) => ({ "Total Payroll": { "2027": payroll, ...(next !== undefined ? { "2028": next } : {}) }, "Luxury Tax Limit": { "2027": line, "2028": line }, "Tax Space (+/-)": { "2027": line - payroll } });
const team = (name: string, players: BaseballRosterPlayer[], payroll = 150_000_000): BaseballRosterPage => ({ team: name, teamId: name, counts: {}, financials: fin(payroll), years: ["2026", "2027"], players, deadCap: [], sections: [] });

const others = [team("El Paso Chihuahuas", [p("e1")]), team("Louisville Bats", [p("lo1")]), team("Memphis Red Birds", [p("m1")]), team("Nashville Sounds", [p("n1")]), team("Iowa Cubs", [p("i1")]), team("Lehigh Valley IronPigs", [p("l1")], 120_000_000)];
const gwinnett = (kids: string[]) => team("Gwinnett Stripers", [p("g1"), p("g2"), ...kids.map((k) => p(k, "minors", {})), { ...p("yandy"), name: "Yandy Diaz", contract: { "2026": 6e6, "2027": "UFA" } }], 217_373_067);
const rostersNow = { readAt: "2026-12-13T16:40:00.000Z", teams: [gwinnett(["gk"]), team("Jacksonville Jumbo Shrimp", [p("j1"), p("j2"), p("j3"), p("jk", "minors", {})], 230_000_000), ...others] };
const rostersBefore = { readAt: "2026-12-06T16:40:00.000Z", teams: [gwinnett(["gk", "gk2"]), team("Jacksonville Jumbo Shrimp", [p("j1"), p("j2"), p("jk", "minors", {})], 222_000_000), ...others] };

const NOW = new Date("2026-12-14T02:00:00Z"); // Sun Dec 13, 6 PM PST
const desk = (payroll: number, over: Partial<BaseballDeskRead> = {}): BaseballDeskRead => ({
  readAt: "2026-12-13T16:40:00.000Z",
  myTeam: { ...gwinnett(["gk"]), financials: fin(payroll, 244_000_000, 180_000_000) },
  activity: [],
  bids: [],
  waivers: [],
  tradeBlock: [],
  calendars: [],
  windows: {},
  missed: [],
  ...over,
});
const deskNow = desk(217_373_067, {
  activity: [
    { at: "2026-12-12T20:00:00.000Z", type: "Trade", league: "AAA", team: "Durham Bulls", details: "Durham Bulls traded Joe Example to Memphis Red Birds for Pick" },
    { at: "2026-12-11T20:00:00.000Z", type: "Free Agent Signing", league: "AAA", team: "Jacksonville Jumbo Shrimp", details: "Jacksonville Jumbo Shrimp signed Jax Closer (1 yr, $5,000,000)" },
    { at: "2026-12-10T20:00:00.000Z", type: "Roster Move", league: "AAA", team: "Gwinnett Stripers", details: "Gwinnett Stripers released Gone Kid" },
    { at: "2026-11-20T20:00:00.000Z", type: "Roster Move", league: "AAA", team: "Reno Aces", details: "old" },
  ],
  bids: [
    { cells: { Player: "Randy Arozarena", Position: "OF", "High Bidder": "Gwinnett Stripers", Years: "2", AAV: "$18,000,000", "Time Remaining": "1d 4h" } },
    { cells: { Player: "David Bednar", Position: "RP", "High Bidder": "Durham Bulls", Years: "1", AAV: "$6,000,000" } },
  ],
  windows: { "team-control": { title: "Team Control", text: "Team Control Tender team control salaries by the deadline.", lines: ["Team control tenders are due."], tables: [{ headers: ["Player", "Team"], rows: [{ cells: { Player: "Pedro Pages", Team: "Gwinnett Stripers" } }] }] } },
  calendars: [{ year: 2027, dates: [{ date: "Sun, Jan 10", event: "Team control deadline", when: "in 28 days" }] }],
  tradeBlock: [{ team: "Jacksonville Jumbo Shrimp", name: "Jax Spare", positions: ["C"], contract: {} }],
});

const input = (over: Partial<GwinnettReportInput> = {}): GwinnettReportInput => ({
  now: NOW,
  config,
  values,
  rosters: rostersNow,
  rostersBefore,
  desk: deskNow,
  deskBefore: desk(215_273_067, { readAt: "2026-12-06T16:40:00.000Z" }),
  slack: [
    { id: "s1", at: "2026-12-12T18:00:00.000Z", author: "Justin", conversation: "dm", tags: ["dm"], text: "Hey, are you keeping Marte?", mine: false, bot: false },
    { id: "s2", at: "2026-11-30T18:00:00.000Z", author: "Old", conversation: "dm", tags: ["dm"], text: "old", mine: false, bot: false },
  ],
  waiting: [{ leagueId: "baseball", type: "fa_bid", status: "awaiting_approval", summary: "Bid on Ian Happ, 2 yr at $16M", updatedAt: NOW }],
  settled: [],
  ...over,
});

const head = (r: ReturnType<typeof buildGwinnettReport>, id: string) => r.sections.find((s) => s.id === id)?.headline;
const lines = (r: ReturnType<typeof buildGwinnettReport>, id: string) => r.sections.find((s) => s.id === id)?.lines ?? [];

describe("buildGwinnettReport", () => {
  const r = buildGwinnettReport(input());

  it("leads with the NL East race: the gap to the leader, the week's change and who moved it", () => {
    expect(head(r, "race")).toBe("NL East: 2nd, 110 behind Jacksonville Jumbo Shrimp (350 vs 460); no change this week.");
    const race = lines(r, "race");
    expect(race).toContain("1. Jacksonville Jumbo Shrimp: 460, 3rd of 8, +40 this week.");
    expect(race).toContain("2. Gwinnett Stripers (you): 350, 7th of 8, no change this week.");
    // Division leaders El Paso, Louisville and Jacksonville; wild cards Memphis 450, Nashville 400, Iowa 380.
    expect(race).toContain("NL: 7th of 15; 30 short of the last playoff spot (Iowa Cubs, 380) (6 make it: 3 division winners and 3 wild cards).");
    expect(race).toContain("Jacksonville Jumbo Shrimp: added Jax Closer (40).");
    expect(race.find((l) => l.startsWith("Your thin spots"))).toMatch(/^Your thin spots \(PAR under 15, "none" = no starter above replacement\): C none; 2B none; SS none; 3B none; OF none, none, none; UT none; SP none, none, none, none, none; RP none, none, none, none\.$/);
  });

  it("puts the money against the tax line and Kyle's ceiling, in real dollars", () => {
    expect(head(r, "money")).toBe("Money: 2027 $217.4M, $26.6M under the line, $56.6M to your ceiling (+$2.1M this week).");
    const money = lines(r, "money");
    expect(money[1]).toBe("Your ceiling, up to $30M over (your card): $274M, $56.6M of room left.");
    expect(money[2]).toBe("What it costs at this payroll: $86.95 (buy-in $86.95).");
    expect(money[3]).toMatch(/^At the ceiling it would be \$136\.60 \(tax \$39\.00: 2026 was over, so a 2027 over is a second straight season\)\. Over the line:/);
    expect(money).toContain("2028 already committed: $180M ($64M under its line).");
    expect(money).toContain("NL East rivals' 2027 room: Lehigh Valley IronPigs $124M (payroll $120M); Jacksonville Jumbo Shrimp $14M (payroll $230M).");
  });

  it("ranks the farm and names the week's prospects in and out", () => {
    expect(head(r, "farm")).toBe("Farm: $28M, 2nd of 8; top Aaron Walton $28M (−5M this week).");
    expect(lines(r, "farm")).toContain("This week: lost Gone Kid $5.0M (−5M).");
    expect(lines(r, "farm")).toContain("Top: Aaron Walton (CLE, AA, 22) $28M.");
  });

  it("lists the open moves: the ledger, Gwinnett's bids, the windows with his players, the dates, the DMs", () => {
    expect(head(r, "moves")).toBe("Open: 1 to approve; 1 bid leading; Team Control (1 yours); next date Team control deadline: Sun, Jan 10; 1 DM from Justin.");
    const moves = lines(r, "moves");
    expect(moves[0]).toBe("Waiting for your Approve: Bid on Ian Happ, 2 yr at $16M.");
    expect(moves).toContain("Your bid leads: Randy Arozarena (OF), 2 yr at $18,000,000, 1d 4h left.");
    expect(moves).toContain("Team control deadline: Sun, Jan 10 (in 28 days)");
    expect(moves.some((l) => l.startsWith("Team Control: ") && l.endsWith("Yours: Pedro Pages."))).toBe(true);
  });

  it("sums up the league's week", () => {
    expect(head(r, "league")).toBe("AAA this week: 3 moves, 1 trade; NL East 1 move; 1 of yours.");
    expect(lines(r, "league")).toContain("Trade block: 1 player from 1 team; NL East rivals shopping Jax Spare (Jacksonville Jumbo Shrimp).");
  });

  it("makes one push line per section", () => {
    expect(r.push.title).toBe("Gwinnett Stripers weekly report, Dec 13");
    expect(r.push.body.split("\n")).toHaveLength(5);
    expect(r.numbers.strength?.[0]).toEqual({ team: "El Paso Chihuahuas", total: 600, rank: 1 });
  });

  it("says what is missing instead of guessing", () => {
    const bare = buildGwinnettReport({ now: NOW, config, waiting: [], settled: [] });
    expect(head(bare, "race")).toBe("NL East: no projection this week (the model's player values are not in the repo yet).");
    expect(head(bare, "money")).toBe("Money: no 2027 payroll on record (the GM desk reads it each morning).");
    expect(head(bare, "moves")).toBe("Open: nothing waiting on you.");
    const first = buildGwinnettReport(input({ rostersBefore: undefined, deskBefore: undefined }));
    expect(lines(first, "race")).toContain("The week's change starts with next Sunday's report (no earlier roster read to compare).");
    expect(head(first, "money")).toBe("Money: 2027 $217.4M, $26.6M under the line, $56.6M to your ceiling.");
  });
});

describe("the first real run's fixes (Sun Dec 13 2026)", () => {
  it("keeps a team FODS renamed in its division, by its FODS id, with the week's change", () => {
    const renamed = (read: typeof rostersNow, name: string) => ({ ...read, teams: read.teams.map((t) => (t.team === "Jacksonville Jumbo Shrimp" ? { ...t, team: name, teamId: "jx" } : t)) });
    const r = buildGwinnettReport(input({ config: { ...config, teamIds: { "Jacksonville Jumbo Shrimp": "jx" } }, rosters: renamed(rostersNow, "Jacksonville Icemen"), rostersBefore: renamed(rostersBefore, "Jacksonville Jumbo Shrimp") }));
    const race = lines(r, "race");
    expect(head(r, "race")).toBe("NL East: 2nd, 110 behind Jacksonville Icemen (350 vs 460); no change this week.");
    expect(race).toContain("1. Jacksonville Icemen: 460, 3rd of 8, +40 this week.");
    expect(race).toContain("Jacksonville Icemen: added Jax Closer (40).");
    // (The small test league leaves other teams unread; none of those lines may name either Jacksonville.)
    expect(race.filter((l) => (l.startsWith("No roster on record") || l.startsWith("Not in this read")) && l.includes("Jacksonville"))).toEqual([]);
  });

  it("keeps a team whose roster page failed this morning, from the read before, and says so", () => {
    const noLehigh = { ...rostersNow, teams: rostersNow.teams.filter((t) => t.team !== "Lehigh Valley IronPigs") };
    const r = buildGwinnettReport(input({ rosters: noLehigh }));
    const race = lines(r, "race");
    expect(race).toContain("Not in this read (FODS's page failed): Lehigh Valley IronPigs (its roster of Sun, Dec 6, 8:40 AM is used).");
    expect(race).toContain("3. Lehigh Valley IronPigs: 115, 8th of 8, roster of Dec 6.");
    expect(r.numbers.strength).toHaveLength(8);
    expect(r.numbers.farm).toHaveLength(8);
  });

  it("says so for a team the desk itself carried from an earlier read", () => {
    const carried = { ...rostersNow, teams: rostersNow.teams.map((t) => (t.team === "Lehigh Valley IronPigs" ? { ...t, carriedFrom: "2026-12-11T03:43:00.000Z" } : t)) };
    const r = buildGwinnettReport(input({ rosters: carried }));
    expect(lines(r, "race")).toContain("Not in this read (FODS's page failed): Lehigh Valley IronPigs (its roster of Thu, Dec 10, 7:43 PM is used).");
    expect(lines(r, "race")).toContain("3. Lehigh Valley IronPigs: 115, 8th of 8, roster of Dec 10.");
  });

  it("names a division team with no read at all instead of ranking without it", () => {
    const noLehigh = (read: typeof rostersNow) => ({ ...read, teams: read.teams.filter((t) => t.team !== "Lehigh Valley IronPigs") });
    const r = buildGwinnettReport(input({ rosters: noLehigh(rostersNow), rostersBefore: noLehigh(rostersBefore) }));
    expect(lines(r, "race").find((l) => l.startsWith("No roster on record for"))).toMatch(/Lehigh Valley IronPigs/);
  });

  it("does not count a contract that ended at the rollover as a loss", () => {
    const vals: MlbValuesFile = { ...values, players: { ...values.players, ov: { name: "Old Vet", elig: ["OF", "UT"], hit: [520, 150] }, g3: { name: "Gwinnett Third", elig: ["3B", "UT"], hit: [400, 150] } } };
    const was = { ...rostersBefore, teams: rostersBefore.teams.map((t) => (t.team === "Gwinnett Stripers" ? { ...t, players: [...t.players, { ...p("ov", "active", { "2026": 5e6 }), name: "Old Vet" }, { ...p("g3"), name: "Gwinnett Third" }] } : t)) };
    const r = buildGwinnettReport(input({ values: vals, rostersBefore: was, deskBefore: undefined }));
    const you = lines(r, "race").find((l) => l.startsWith("You: "));
    expect(you).toBe("You: lost Gwinnett Third (100).");
  });

  it("writes a changed window with no text as one sentence", () => {
    const empty = { title: "Arbitration Management (2027)", text: "", lines: [], tables: [] };
    const r = buildGwinnettReport(input({ desk: { ...deskNow, windows: { arb: empty } }, deskBefore: desk(215_273_067, { readAt: "2026-12-06T16:40:00.000Z", windows: { arb: { ...empty, text: "Arbitration Management (2027) Hearings open." } } }) }));
    expect(lines(r, "moves")).toContain("Arbitration Management (2027) (changed this week).");
  });
});

describe("the money and the playoff line", () => {
  it("prices the tax by band at the season's rate", () => {
    const m = config.money;
    expect(realCost(200_000_000, 244_000_000, m, 2)).toEqual({ buyIn: 80, tax: 0, total: 80 });
    expect(realCost(264_000_000, 244_000_000, m, 1)).toEqual({ buyIn: 97.6, tax: 15, total: 112.6 });
    // $30M over at the repeat rate: 20 x 1.25 + 10 x 1.40.
    expect(realCost(274_000_000, 244_000_000, m, 2).tax).toBeCloseTo(39);
  });

  it("seeds division leaders first, then the best of the rest", () => {
    const s = (team: string, total: number) => ({ team, total, hit: 0, pitch: total, rank: 0, starters: [] });
    const { seeds, lastIn } = projectedSeeds([s("Gwinnett Stripers", 900), s("Jacksonville Jumbo Shrimp", 1000), s("El Paso Chihuahuas", 500), s("Louisville Bats", 400)], config.divisions, "NL", config.playoffs);
    expect(seeds.map((t) => t.team)).toEqual(["Jacksonville Jumbo Shrimp", "El Paso Chihuahuas", "Louisville Bats", "Gwinnett Stripers"]);
    expect(lastIn?.team).toBe("Gwinnett Stripers");
  });
});
