/**
 * The 2027 offseason plan on Kyle's real My Team page of Oct 20 2026 (the contracts board's test values): each
 * contract's 2027-28 status and call, Kyle's decided options, the three scenarios against this season's lines and lines
 * grown 7%, the picks' rookie salaries, the league's free-agent class, and a trade's effect on next summer.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseCapTablePage, parseMyTeamPage } from "@fa/connector-fods";
import { requireRuleset } from "@fa/rules";
import { describe, expect, it } from "vitest";
import { type BoardContractInput, type BoardValue, type OffseasonInput, contractBoard, grownCap, offseasonPlan, parseHawksCalendar, rateWorth, rookieScale, roomAfterTrade } from "../src/nba";

const root = join(__dirname, "../../../");
const page = parseMyTeamPage(readFileSync(join(root, "fixtures/hawks/fods/my-team-2026-10-20.html"), "utf8"));
const contracts = page.units.flatMap((u) => u.contracts);
const calendar = parseHawksCalendar(JSON.parse(readFileSync(join(root, "leagues/hawks/calendar.json"), "utf8")));
const ruleset = requireRuleset(JSON.parse(readFileSync(join(root, "leagues/hawks/ruleset.v1.json"), "utf8")));
const cap = ruleset.cap!;

/** The contracts board test's values (index 0 = this season's pace). */
const VALUES: Record<string, [number, number[]]> = {
  "Kyle Kuzma": [31, [1700, 1500, 1300, 1100, 900]],
  "Jordan Poole": [27, [1100, 1150, 1150, 1100, 1050]],
  "Precious Achiuwa": [27, [2000, 1900, 1850, 1800, 1700]],
  "Isaiah Jackson": [24, [1500, 1600, 1700, 1750, 1750]],
  "Darryn Peterson": [19, [1400, 1800, 2200, 2500, 2700]],
  "Bogdan Bogdanovic": [34, [600, 500, 400, 300, 200]],
  "Grant Williams": [28, [1600, 1600, 1550, 1500, 1450]],
  "Cole Anthony": [26, [500, 900, 1000, 1000, 1000]],
  "Gary Trent": [28, [700, 700, 650, 600, 550]],
  "Matisse Thybulle": [29, [1200, 1100, 1000, 900, 800]],
  "Cameron Thomas": [25, [1400, 1450, 1500, 1500, 1500]],
  "Nikola Topic": [21, [800, 1100, 1300, 1500, 1600]],
  "Zuby Ejiofor": [22, [200, 400, 600, 800, 900]],
};
const values: BoardValue[] = Object.entries(VALUES).map(([name, [age, seasons]], i) => ({ name, id: `fx${i}`, age, seasons }));
const LINE = { season: "2029-30", value: 1450, rank: 180, players: 520 };
const RATE = { season: "2026-27", n: 210, intercept: -3_000_000, perPoint: 15_000, r2: 0.48, min: 1_200_000, max: 55_000_000 };
const board = contractBoard({ date: "2026-12-20", currentSeason: 2027, competeSeason: 2030, expiringDefault: "sell", contracts, values, starterLine: LINE, rate: RATE, calendar, cap, fodsTotals: page.units.find((u) => u.unit === "active")!.totals });

/** A rookie scale of 30 slots: $12M at slot 1 down by $300k a slot. */
const SCALE = { season: "2026-27", bySlot: Array.from({ length: 30 }, (_, i) => 12_000_000 - i * 300_000), note: "test scale" };
const PICKS: OffseasonInput["picks"] = [
  { year: 2027, round: 1, from: "ATL", fromRank: 22 },
  { year: 2027, round: 1, from: "CLE", fromRank: 5 },
  { year: 2027, round: 2, from: "ATL", fromRank: 22 },
  { year: 2028, round: 1, from: "ATL" },
];
const input = (over: Partial<OffseasonInput> = {}): OffseasonInput => ({
  date: "2026-12-20",
  currentSeason: 2027,
  competeSeason: 2030,
  cap,
  cards: board.cards,
  rate: RATE,
  exceptions: { mle: page.mle!.used! + page.mle!.remaining!, bae: page.bae!.remaining!, baeUsed: (page.bae!.used ?? 0) > 0 },
  picks: PICKS,
  teams: 30,
  rookieScale: SCALE,
  ...over,
});
const row = (p: ReturnType<typeof offseasonPlan>, name: string) => [...p.rows, ...p.gLeague].find((r) => r.name === name)!;

describe("each contract's 2027-28 call (CBA Pg. 8-11)", () => {
  const plan = offseasonPlan(input());

  it("reads next season's status from FODS's colours", () => {
    expect(plan.season).toBe("2027-28");
    expect(row(plan, "Kyle Kuzma")).toMatchObject({ status: "cap-hold", listed: 35_000_000 });
    expect(row(plan, "Darryn Peterson")).toMatchObject({ status: "contract" });
    expect(row(plan, "Nikola Topic")).toMatchObject({ status: "team-option", listed: 7_370_897 });
    expect(row(plan, "Noa Essengue")).toMatchObject({ unit: "g-league", status: "team-option" });
    expect(plan.gLeague.map((r) => r.name)).toContain("Noa Essengue");
    expect(plan.rows.map((r) => r.name)).not.toContain("Noa Essengue");
  });

  it("renounces a vet's hold below the line, re-signs a keeper's at his worth with Bird rights", () => {
    expect(row(plan, "Kyle Kuzma")).toMatchObject({ action: "renounce", cost: 0, bird: "given-up", keeper: false });
    // Grant Williams: 1500 in 2029-30, at the 1450 line: a keeper whose hold becomes a deal at his worth.
    const gw = row(plan, "Grant Williams");
    expect(gw).toMatchObject({ status: "cap-hold", action: "re-sign", bird: "kept", priced: true, keeper: true });
    expect(gw.cost).toBe(Math.round(rateWorth(RATE, 1600)));
    expect(gw.why).toMatch(/the agent sets the price/);
  });

  it("exercises a keeper's team option; Kyle's decided choices stand over the rule", () => {
    expect(row(plan, "Nikola Topic")).toMatchObject({ action: "exercise", cost: 7_370_897 });
    const decided = offseasonPlan(input({ decided: { "Nikola Topic": "decline", "Noa Essengue": "exercise" } }));
    expect(row(decided, "Nikola Topic")).toMatchObject({ action: "decline", cost: 0, decided: true });
    expect(row(decided, "Noa Essengue")).toMatchObject({ action: "exercise", decided: true });
    expect(row(decided, "Nikola Topic").why).toMatch(/your call/);
    // "Most room" keeps an option Kyle already exercised on the books while FODS still shows the year as an option
    // (audit, Dec 1 2026): exercising Topic's option adds his salary to it, declining leaves it out.
    const mostRoom = (p: ReturnType<typeof offseasonPlan>) => p.scenarios.find((x) => x.id === "most-room")!.beforePicks;
    const kept = offseasonPlan(input({ decided: { "Nikola Topic": "exercise" } }));
    expect(row(kept, "Nikola Topic")).toMatchObject({ status: "team-option", action: "exercise", decided: true });
    expect(mostRoom(kept) - mostRoom(decided)).toBe(row(kept, "Nikola Topic").listed);
  });

  it("keeps guaranteed salary; a sell-high stays a trade, not an offseason call", () => {
    expect(row(plan, "Isaiah Jackson")).toMatchObject({ action: "keep", status: "contract" });
    const sells = plan.rows.filter((r) => r.status === "contract" && /a trade, not an offseason call/.test(r.why)).map((r) => r.name);
    expect(sells.length).toBeGreaterThan(0);
  });
});

describe("the scenarios against this season's lines and lines grown 7%", () => {
  const plan = offseasonPlan(input());
  const s = (id: string) => plan.scenarios.find((x) => x.id === id)!;

  it("FODS's books add up to FODS's own 2027-28 total for the active unit", () => {
    expect(s("books").beforePicks).toBe(page.units.find((u) => u.unit === "active")!.totals![1]);
  });

  it("orders the scenarios: most room ≤ the plan ≤ the books here; the grown lines give more room", () => {
    expect(s("most-room").beforePicks).toBeLessThan(s("plan").beforePicks);
    expect(s("plan").beforePicks).toBeLessThan(s("books").beforePicks);
    const [flat, grown] = s("most-room").cases;
    expect(grown!.capRoomBeforePicks - flat!.capRoomBeforePicks).toBe(grownCap(cap, 0.07).bands.softCap - cap.bands.softCap);
    expect(flat!.lines.map((l) => l.id)).toEqual(["softCap", "luxuryTax", "apron1", "apron2"]);
  });

  it("names the exceptions by band after the picks", () => {
    const books = s("books").cases[0]!;
    expect(books.exceptions.join("; ")).toMatch(books.band === "apron2" ? /no MLE/ : books.band === "tax" || books.band === "apron1" ? /taxpayer MLE/ : /full MLE/);
    const room = s("most-room").cases[0]!;
    if (room.band === "under-cap") expect(room.exceptions[0]).toBe("cap room");
    expect(room.exceptions.join("; ")).toMatch(/the BAE/);
    expect(offseasonPlan(input({ exceptions: { mle: 15_044_000, bae: 5_477_000, baeUsed: true } })).scenarios[2]!.cases[0]!.exceptions.join("; ")).toMatch(/no BAE \(used this season/);
  });

  it("grows the lines and the tax tiers by the same share", () => {
    const g = grownCap(cap, 0.07);
    expect(g.bands.softCap).toBe(Math.round(cap.bands.softCap * 1.07));
    expect(g.tax.tiers[0]!.above).toBe(Math.round(cap.tax.tiers[0]!.above * 1.07));
    expect(grownCap(cap, 0)).toBe(cap);
  });
});

describe("the cap table standing in for My Team: every amount cut down to the $0.1M (audit BUG-221)", () => {
  // The Hawks' real cap table of Nov 21 2026: 2027-28's cells sum to $205.8M; FODS's own total is $206,235,374.
  const table = parseCapTablePage(readFileSync(join(root, "fixtures/hawks/fods/cap-table-hawks-2026-11-21.html"), "utf8"));
  const cutCards = contractBoard({ date: "2026-11-22", currentSeason: 2027, competeSeason: 2030, expiringDefault: "sell", contracts: table.units.flatMap((u) => u.contracts), values, starterLine: LINE, rate: RATE, calendar, cap }).cards;
  const books = (p: ReturnType<typeof offseasonPlan>) => p.scenarios.find((x) => x.id === "books")!.beforePicks;
  const total = table.units.find((u) => u.unit === "active")!.totals![1]!;

  it("the books take FODS's own exact total; the plan and most room say how far under they may be", () => {
    expect(total).toBe(206_235_374);
    expect(books(offseasonPlan(input({ date: "2026-11-22", cards: cutCards })))).toBe(205_800_000);
    const p = offseasonPlan(input({ date: "2026-11-22", cards: cutCards, cut: { fodsTotal: total } }));
    expect(books(p)).toBe(206_235_374);
    expect(p.notes.join(" ")).toMatch(/cap table's .*cut down to the \$0\.1M.*the plan and most room may be up to \$0\.44M low/);
  });

  it("without FODS's total (or one the cut cannot explain) it states the bound", () => {
    const none = offseasonPlan(input({ date: "2026-11-22", cards: cutCards, cut: {} }));
    expect(books(none)).toBe(205_800_000);
    expect(none.notes.join(" ")).toMatch(/may be up to \$1\.30M low \(13 amounts\)/);
    const off = offseasonPlan(input({ date: "2026-11-22", cards: cutCards, cut: { fodsTotal: total + 5_000_000 } }));
    expect(books(off)).toBe(205_800_000);
    expect(off.notes.join(" ")).toMatch(/may be up to \$1\.30M low/);
    // My Team's own exact cells: no note.
    expect(offseasonPlan(input()).notes.join(" ")).not.toMatch(/cut down/);
  });
});

describe("a rookie option past its due date (the commissioner's ruling: undecided = accepted; audit BUG-180)", () => {
  // Topic below the line and worth less than his $7.37M option: declined while it is open.
  const low = values.map((v) => (v.name === "Nikola Topic" ? { ...v, seasons: [300, 300, 300, 300, 300] } : v));
  const cardsOn = (date: string) => contractBoard({ date, currentSeason: 2027, competeSeason: 2030, expiringDefault: "sell", contracts, values: low, starterLine: LINE, rate: RATE, calendar, cap }).cards;
  const most = (p: ReturnType<typeof offseasonPlan>) => p.scenarios.find((x) => x.id === "most-room")!.beforePicks;

  it("declines it while it is open; after Nov 30 it was accepted, in the plan and in most room", () => {
    const open = offseasonPlan(input({ date: "2026-11-30", cards: cardsOn("2026-11-30") }));
    expect(row(open, "Nikola Topic")).toMatchObject({ status: "team-option", action: "decline", cost: 0 });
    const past = offseasonPlan(input({ date: "2026-12-01", cards: cardsOn("2026-12-01") }));
    expect(row(past, "Nikola Topic")).toMatchObject({ status: "team-option", action: "exercise", cost: 7_370_897 });
    expect(row(past, "Nikola Topic").why).toMatch(/due Nov 30, 2026.*accepted/);
    expect(most(past)).toBe(most(open) + 7_370_897);
    expect(past.scenarios.find((x) => x.id === "plan")!.beforePicks).toBe(open.scenarios.find((x) => x.id === "plan")!.beforePicks + 7_370_897);
  });

  it("Kyle's decided choice still stands after the date", () => {
    const decided = offseasonPlan(input({ date: "2026-12-01", cards: cardsOn("2026-12-01"), decided: { "Nikola Topic": "decline" } }));
    expect(row(decided, "Nikola Topic")).toMatchObject({ action: "decline", cost: 0, decided: true });
    expect(most(decided)).toBeLessThanOrEqual(decided.scenarios.find((x) => x.id === "plan")!.beforePicks);
  });
});

describe("two-way contracts (CBA Pg. 3: off the payroll, except a third-year cap hold; audit BUG-171)", () => {
  const y = (season: string, salary: number | null, kind?: string) => ({ season, salary, ...(kind ? { kind } : {}) });
  // In his first season (2027-28 is his $2.0M second year) and in his second (2027-28 is his $2.0M third-year hold).
  const first: BoardContractInput = { id: "tw1", name: "Two Way First", unit: "two-way", years: [y("2026-27", 1_500_000), y("2027-28", 2_000_000), y("2028-29", 2_000_000, "cap-hold")] };
  const second: BoardContractInput = { id: "tw2", name: "Two Way Second", unit: "two-way", years: [y("2026-27", 2_000_000), y("2027-28", 2_000_000, "cap-hold")] };
  const withTw = contractBoard({ date: "2026-12-20", currentSeason: 2027, competeSeason: 2030, expiringDefault: "sell", contracts: [...contracts, first, second], values, starterLine: LINE, rate: RATE, calendar, cap });
  const base = offseasonPlan(input());
  const plan = offseasonPlan(input({ cards: withTw.cards }));
  const before = (p: ReturnType<typeof offseasonPlan>, id: string) => p.scenarios.find((x) => x.id === id)!.beforePicks;

  it("keeps both rows visible; a two-way year under contract costs nothing", () => {
    expect(row(plan, "Two Way First")).toMatchObject({ unit: "two-way", status: "contract", listed: 2_000_000, cost: 0 });
    expect(row(plan, "Two Way First").why).toMatch(/two-way/);
    expect(row(plan, "Two Way Second")).toMatchObject({ unit: "two-way", status: "cap-hold", listed: 2_000_000 });
  });

  it("counts only the third-year cap hold: on the books as listed, renounced in most room", () => {
    expect(before(plan, "books")).toBe(before(base, "books") + 2_000_000);
    expect(before(plan, "plan")).toBe(before(base, "plan") + row(plan, "Two Way Second").cost);
    expect(before(plan, "most-room")).toBe(before(base, "most-room"));
  });

  it("the board's next-season outlook counts the same hold, so the Cap tab's two sections agree", () => {
    const o = withTw.outlook!;
    expect(o.holds).toBe(board.outlook!.holds + 2_000_000);
    expect(o.total).toBe(before(plan, "books"));
  });
});

describe("the 2027 picks and the rookie scale (CBA Pg. 11)", () => {
  const plan = offseasonPlan(input());

  it("slots each 2027 pick by its original team's place today, worst first; 2nd-rounders $2.00M", () => {
    expect(plan.picks.map((p) => [p.round, p.from, p.slot])).toEqual([[1, "ATL", 9], [1, "CLE", 26], [2, "ATL", 39]]);
    expect(plan.picks[0]!.salary).toEqual([SCALE.bySlot[8], Math.round(SCALE.bySlot[8]! * 1.07)]);
    expect(plan.picks[2]!.salary).toEqual([2_000_000, 2_000_000]);
    const plan2 = s(plan, "plan");
    expect(plan2.cases[0]!.picks).toBe(SCALE.bySlot[8]! + SCALE.bySlot[25]! + 2_000_000);
    expect(plan2.cases[0]!.payroll).toBe(plan2.beforePicks + plan2.cases[0]!.picks);
  });

  it("a pick with no rank takes the class's average; no scale leaves first-round salaries unknown", () => {
    const p = offseasonPlan(input({ picks: [{ year: 2027, round: 1, from: "BOS" }] })).picks[0]!;
    expect(p.slot).toBeUndefined();
    expect(p.salary[0]).toBe(Math.round(SCALE.bySlot.reduce((a, b) => a + b, 0) / 30));
    const none = offseasonPlan(input({ rookieScale: undefined }));
    expect(none.picks[0]!.salary).toEqual([0, 0]);
    expect(none.notes.join(" ")).toMatch(/No rookie scale/);
  });

  it("reads the league's scale from the newest first-round class on the cap tables, highest first", () => {
    const y = (season: string, salary: number | null, kind?: string) => ({ season, salary, ...(kind ? { kind } : {}) });
    const rookie = (i: number): BoardContractInput => ({ id: `r${i}`, name: `R ${i}`, unit: "active", years: [y("2026-27", 3_000_000 + i * 500_000), y("2027-28", 3_100_000 + i * 500_000), y("2028-29", 3_300_000 + i * 500_000, "team-option"), y("2029-30", 4_000_000 + i * 500_000, "team-option"), y("2030-31", 6_000_000 + i * 500_000, "qualifying-offer")] });
    const older: BoardContractInput = { id: "o", name: "Older", unit: "active", years: [y("2026-27", 20_000_000, "team-option"), y("2027-28", 25_000_000, "team-option"), y("2028-29", 30_000_000, "qualifying-offer")] };
    const scale = rookieScale([{ contracts: Array.from({ length: 12 }, (_, i) => rookie(i)) }, { contracts: [older, ...contracts] }], 2027)!;
    // Peterson's (the Hawks' 2026 first-rounder) is in; the older class's and the standard deals are not.
    expect(scale.bySlot).toHaveLength(13);
    expect(scale.bySlot[0]).toBe(contracts.find((c) => c.name === "Darryn Peterson")!.years[0]!.salary);
    expect(scale.bySlot[1]).toBe(8_500_000);
    expect([...scale.bySlot].sort((a, b) => b - a)).toEqual(scale.bySlot);
    expect(scale.bySlot).not.toContain(20_000_000);
    expect(rookieScale([{ contracts: [rookie(1)] }], 2027)).toBeUndefined();
  });
});

describe("the 2027 free-agent class", () => {
  const y = (season: string, salary: number | null, kind?: string) => ({ season, salary, ...(kind ? { kind } : {}) });
  const league: OffseasonInput["league"] = [
    {
      team: "Boston Celtics",
      contracts: [
        { id: "a", name: "Ufa Star", unit: "active", years: [y("2026-27", 30_000_000), y("2027-28", 30_000_000, "cap-hold")] },
        { id: "b", name: "Rfa Kid", unit: "active", years: [y("2026-27", 4_000_000), y("2027-28", 6_000_000, "qualifying-offer")] },
        { id: "c", name: "Signed Guy", unit: "active", years: [y("2026-27", 10_000_000), y("2027-28", 10_000_000)] },
        { id: "d", name: "Two Names", unit: "active", years: [y("2026-27", 5_000_000), y("2027-28", 5_000_000, "cap-hold")] },
        { id: "e", name: "Minor Leaguer", unit: "g-league", years: [y("2026-27", 1_000_000), y("2027-28", 1_000_000, "cap-hold")] },
      ],
      values: [
        { name: "Ufa Star", age: 29, seasons: [2000, 1900, 1700, 1500, 1300] },
        { name: "Rfa Kid", age: 22, seasons: [800, 1000, 1200, 1400, 1500] },
        { name: "Signed Guy", seasons: [1000, 1000, 1000, 1000, 1000] },
        { name: "Two Names", seasons: [900, 900, 900, 900, 900] },
        { name: "Two Names", seasons: [100, 100, 100, 100, 100] },
        { name: "Minor Leaguer", seasons: [500, 500, 500, 500, 500] },
      ],
    },
  ];
  const plan = offseasonPlan(input({ league }));

  it("lists main-roster contracts ending this season with a hold (UFA) or a QO (RFA), by next season's value", () => {
    expect(plan.freeAgents.map((f) => [f.name, f.status])).toEqual([["Ufa Star", "UFA"], ["Rfa Kid", "RFA"]]);
    expect(plan.freeAgentCount).toBe(2);
    expect(plan.teamsRead).toBe(1);
    const star = plan.freeAgents[0]!;
    expect(star).toMatchObject({ team: "Boston Celtics", salary: 30_000_000, listed: 30_000_000, age: 30, next: 1900, compete: 1500, worth: Math.round(rateWorth(RATE, 1900)) });
    expect(plan.freeAgents[1]!.note).toMatch(/may match within 48 hours/);
  });

  it("fits a free agent under the plan's room, else the MLE, else not", () => {
    const room = Math.max(0, plan.scenarios.find((s) => s.id === "plan")!.cases[0]!.capRoomBeforePicks);
    for (const f of plan.freeAgents) expect(f.fits).toBe(f.worth! <= room ? "room" : f.worth! <= 15_044_000 ? "mle" : "no");
    expect(offseasonPlan(input({ league, rate: undefined })).freeAgents[0]!.fits).toBe("unknown");
  });
});

describe("a trade against next summer", () => {
  const plan = offseasonPlan(input());

  it("moves the plan's payroll and room by the salary it adds in 2027-28", () => {
    const before = plan.scenarios.find((s) => s.id === "plan")!;
    const after = roomAfterTrade(plan, 10_000_000);
    expect(after).toHaveLength(2);
    expect(after[0]).toMatchObject({ growth: 0, payroll: before.cases[0]!.payroll + 10_000_000, capRoomAfter: before.cases[0]!.capRoomBeforePicks - 10_000_000 });
    expect(roomAfterTrade(plan, -5_000_000)[1]!.capRoomAfter).toBe(before.cases[1]!.capRoomBeforePicks + 5_000_000);
  });

  it("sums it up in one line for the app", () => {
    expect(plan.summary).toMatch(/^2027 offseason \(the plan\): \$\d+(\.\d+)?M with 3 picks, /);
    expect(plan.notes[0]).toMatch(/2027-28's cap lines are not announced/);
    // Next year's plan names next year's offseason (audit BUG-221: "2027" was in the code).
    expect(offseasonPlan(input({ currentSeason: 2028, picks: [] })).summary).toMatch(/^2028 offseason \(the plan\)/);
  });

  it("a compete season past a player's last value takes his last, as the board does (audit BUG-221)", () => {
    const far = offseasonPlan(input({ competeSeason: 2040 }));
    expect(row(far, "Isaiah Jackson").compete).toBe(1750);
  });
});

function s(plan: ReturnType<typeof offseasonPlan>, id: string) {
  return plan.scenarios.find((x) => x.id === id)!;
}
