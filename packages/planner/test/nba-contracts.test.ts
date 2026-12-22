/**
 * The contracts board on Kyle's real My Team page of Oct 20 2026: contract types and decisions from FODS's colours
 * and the CBA, the calls under Kyle's choices (compete 2029-30, sell expiring vets by the trade deadline), the league's going rate,
 * the starter line, next season's outlook against FODS's own total, and the deadlines' reminder items.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseMyTeamPage } from "@fa/connector-fods";
import { requireRuleset } from "@fa/rules";
import { describe, expect, it } from "vitest";
import { type BoardContractInput, type BoardInput, type BoardValue, boardKind, contractBoard, contractKind, goingRate, leaguePay, parseHawksCalendar, payAt, rateSamples, rateWorth, rookieOptionDue, starterLine } from "../src/nba";

const root = join(__dirname, "../../../");
const page = parseMyTeamPage(readFileSync(join(root, "fixtures/hawks/fods/my-team-2026-10-20.html"), "utf8"));
const contracts = page.units.flatMap((u) => u.contracts);
const calendar = parseHawksCalendar(JSON.parse(readFileSync(join(root, "leagues/hawks/calendar.json"), "utf8")));
const ruleset = requireRuleset(JSON.parse(readFileSync(join(root, "leagues/hawks/ruleset.v1.json"), "utf8")));
const card = (b: ReturnType<typeof contractBoard>, name: string) => b.cards.find((c) => c.name === name)!;

/** Values by season (index 0 = this season's pace), keyed by FODS's names. */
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
const input = (over: Partial<BoardInput> = {}): BoardInput => ({ date: "2026-12-20", currentSeason: 2027, competeSeason: 2030, expiringDefault: "sell", contracts, values, starterLine: LINE, rate: RATE, calendar, cap: ruleset.cap, fodsTotals: page.units.find((u) => u.unit === "active")!.totals, ...over });

describe("contract types and decisions (CBA Pg. 8, 11)", () => {
  const board = contractBoard(input());

  it("reads standard, 1st-round rookie-scale and 2nd-round deals from FODS's colours", () => {
    const kinds = Object.fromEntries(contracts.map((c) => [c.name, contractKind(c).kind]));
    expect(kinds).toMatchObject({ "Kyle Kuzma": "standard", "Isaiah Jackson": "standard", "Zuby Ejiofor": "second-round", "Narcisse Ngoy": "second-round", "Darryn Peterson": "rookie-scale", "Nikola Topic": "rookie-scale", "Noa Essengue": "rookie-scale" });
    expect(contractKind({ unit: "two-way", years: [] }).kind).toBe("two-way");
  });

  it("reads the same kinds from a cap table, whose cells are cut down to the $0.1M (Nov 21 2026)", () => {
    const y = (season: string, salary: number | null, kind?: string) => ({ season, salary, ...(kind ? { kind } : {}) });
    // Ejiofor's 2nd-round deal shows $2.0M / $2.2M / $2.7M TO / $3.5M QO; Peterson's rookie scale $13.1M … $25.7M QO.
    expect(contractKind({ unit: "active", years: [y("2026-27", 2_000_000), y("2027-28", 2_200_000), y("2028-29", 2_700_000, "team-option"), y("2029-30", 3_500_000, "qualifying-offer"), y("2030-31", null)] }).kind).toBe("second-round");
    expect(contractKind({ unit: "active", years: [y("2026-27", 13_100_000), y("2027-28", 13_800_000), y("2028-29", 14_500_000, "team-option"), y("2029-30", 18_300_000, "team-option"), y("2030-31", 25_700_000, "qualifying-offer")] }).kind).toBe("rookie-scale");
    // Off the scale by more than the cut ($2.1M where $2.25M is due) is no 2nd-round deal.
    expect(contractKind({ unit: "active", years: [y("2026-27", 2_000_000), y("2027-28", 2_100_000), y("2028-29", 2_700_000, "team-option"), y("2029-30", 3_500_000, "qualifying-offer")] }).kind).toBe("rookie-scale");
  });

  it("a deal in its final season can be extended until Dec 31, then he is a UFA with Bird rights and a cap hold", () => {
    const k = card(board, "Kyle Kuzma");
    expect(k).toMatchObject({ through: "2026-27", after: { season: "2027-28", status: "UFA", hold: 35_000_000 } });
    expect(k.decisions[0]).toMatchObject({ kind: "extension", date: "2026-12-31", deadlineId: "final-year-extensions", cite: "CBA Pg. 11" });
    // A later final season: the window is dated but belongs to no deadline of this season's calendar.
    expect(card(board, "Gary Trent").decisions[0]).toMatchObject({ kind: "extension", season: "2027-28", date: "2027-12-31" });
    expect(card(board, "Gary Trent").decisions[0]!.deadlineId).toBeUndefined();
  });

  it("rookie deals: options, the QO by the Slack date, the two rookie-scale extension paths; the 2nd-round reading is flagged", () => {
    const t = card(board, "Nikola Topic");
    expect(t).toMatchObject({ through: "2027-28", after: { status: "RFA", qo: 10_990_007 } });
    expect(t.decisions.map((d) => d.kind)).toEqual(["rookie-extension", "team-option", "qualifying-offer"]);
    expect(t.decisions[0]!.text).toContain("the 2027 offseason (accept the 2027-28 option and the 2028-29 QO early) or the 2028 offseason");
    expect(t.decisions.find((d) => d.kind === "qualifying-offer")).toMatchObject({ season: "2028-29", deadlineId: "qualifying-offers", cite: "CBA Pg. 8" });
    const z = card(board, "Zuby Ejiofor");
    expect(z.decisions[0]).toMatchObject({ kind: "extension", season: "2028-29" });
    expect(z.decisions[0]!.unclear).toMatch(/ask the commissioner/);
  });
});

describe("rookie-scale option dates (the commissioner's ruling, Nov 16 2026; ruleset cap.rookieOptionsDue)", () => {
  it("next season's options in fall 2026 by Nov 30; every later season's by Oct 25; none before the rule", () => {
    expect(rookieOptionDue(ruleset.cap, "2027-28")).toBe("2026-11-30");
    expect(rookieOptionDue(ruleset.cap, "2028-29")).toBe("2027-10-25");
    expect(rookieOptionDue(ruleset.cap, "2029-30")).toBe("2028-10-25");
    expect(rookieOptionDue(ruleset.cap, "2026-27")).toBeUndefined();
    expect(rookieOptionDue(undefined, "2027-28")).toBeUndefined();
  });

  it("dates each first-round option, ties Nov 30's to the calendar; a 2nd-round option keeps the CBA's undated text", () => {
    const b = contractBoard(input({ date: "2026-11-22" }));
    const topic = card(b, "Nikola Topic").decisions.find((x) => x.kind === "team-option")!;
    expect(topic).toMatchObject({ season: "2027-28", date: "2026-11-30", deadlineId: "rookie-team-options" });
    expect(topic.text).toBe("Team option for 2027-28 ($7.37M): accept or decline by Nov 30, 2026 on FODS (My Team, exercise or decline); left undecided it is accepted. A declined option keeps Bird rights and leaves a cap hold until renounced");
    expect(topic.cite).toMatch(/commissioner's ruling/);
    const essengue = card(b, "Noa Essengue").decisions.filter((x) => x.kind === "team-option");
    expect(essengue.map((x) => [x.season, x.date, x.deadlineId])).toEqual([["2027-28", "2026-11-30", "rookie-team-options"], ["2028-29", "2027-10-25", undefined]]);
    const peterson = card(b, "Darryn Peterson").decisions.filter((x) => x.kind === "team-option");
    expect(peterson.map((x) => x.date)).toEqual(["2027-10-25", "2028-10-25"]);
    const ngoy = card(b, "Narcisse Ngoy").decisions.find((x) => x.kind === "team-option")!;
    expect(ngoy.date).toBeUndefined();
    expect(ngoy.text).toMatch(/the CBA gives no date/);
  });

  it("after Nov 30 the option reads as past due, on no deadline", () => {
    const t = card(contractBoard(input({ date: "2026-12-01" })), "Nikola Topic").decisions.find((x) => x.kind === "team-option")!;
    expect(t.deadlineId).toBeUndefined();
    expect(t.text).toBe("Team option for 2027-28 ($7.37M): it was due Nov 30, 2026; one left undecided was accepted (FODS shows which)");
  });

  it("without the rule (a ruleset that lacks it) every option keeps the undated text", () => {
    const { rookieOptionsDue: _, ...cap } = ruleset.cap!;
    const t = card(contractBoard(input({ date: "2026-11-22", cap })), "Nikola Topic").decisions.find((x) => x.kind === "team-option")!;
    expect(t.date).toBeUndefined();
    expect(t.text).toMatch(/the CBA gives no date/);
  });
});

describe("the calls (compete 2029-30; expiring vets sold by the trade deadline)", () => {
  const board = contractBoard(input());

  it("keeper above the 2029-30 line, extend for a keeper in his final season, develop for a rookie deal below it", () => {
    expect(card(board, "Isaiah Jackson")).toMatchObject({ call: "keeper", keeper: true, competeValue: 1750 });
    expect(card(board, "Cameron Thomas").call).toBe("keeper");
    expect(card(board, "Darryn Peterson").call).toBe("keeper");
    const g = card(board, "Grant Williams");
    expect(g.call).toBe("extend");
    expect(g.why).toContain("extend by Dec 31 or re-sign him with Bird rights");
    expect(g.worth?.next).toBe(rateWorth(RATE, 1600));
    expect(card(board, "Zuby Ejiofor").call).toBe("develop");
  });

  it("an expiring vet below the line is sold by the deadline; one under contract past this season is a sell-high", () => {
    expect(card(board, "Kyle Kuzma").call).toBe("sell-by-deadline");
    expect(card(board, "Kyle Kuzma").why).toContain("renounce his $35.0M cap hold");
    expect(card(board, "Matisse Thybulle")).toMatchObject({ call: "sell-high" });
    expect(card(board, "Gary Trent").why).toContain("his deal ends 2027-28, before 2029-30");
    expect(board.sell.sort()).toEqual(["fx0", "fx1", "fx5", "fx7", "fx8", "fx9"].sort());
    // The calls Kyle acts on first lead the board.
    expect(board.cards[0]!.call).toBe("extend");
  });

  it("dates the sale from the calendar's trade deadline, never from the code (audit BUG-178 / BUG-221)", () => {
    // Jan 15: the commissioner's announcement of Dec 1 2026, as the CBA says (provision trade-deadline).
    expect(card(board, "Kyle Kuzma").why).toContain("sell by the trade deadline (Jan 15)");
    // The calendar's entry moves and the card follows it.
    const dec31 = { ...calendar, dates: calendar.dates.map((d) => (d.id === "trade-deadline" ? { ...d, date: "2026-12-31" } : d)) };
    const k = card(contractBoard(input({ calendar: dec31, date: "2026-12-30" })), "Kyle Kuzma");
    expect(k).toMatchObject({ call: "sell-by-deadline" });
    expect(k.why).toContain("sell by the trade deadline (Dec 31)");
    expect(card(contractBoard(input({ calendar: undefined })), "Kyle Kuzma").why).toContain("sell by the trade deadline; if unsold");
  });

  it("after the trade deadline an unsold vet is let go; after Dec 31 a keeper's extension window is closed", () => {
    // Dec 31: the extension window is still open that day (Kyle, Dec 6 2026), and the trade deadline (Jan 15) is ahead.
    const jan1 = contractBoard(input({ date: "2026-12-31" }));
    expect(card(contractBoard(input({ date: "2027-01-01" })), "Grant Williams").call).toBe("keeper");
    expect(card(jan1, "Grant Williams").call).toBe("extend");
    expect(card(jan1, "Kyle Kuzma").call).toBe("sell-by-deadline");
    // Jan 16: the trade deadline has passed.
    const jan16 = contractBoard(input({ date: "2027-01-16" }));
    const k = card(jan16, "Kyle Kuzma");
    expect(k.call).toBe("let-expire");
    expect(k.why).toContain("the trade deadline passed (Jan 15, 2027)");
    expect(k.why).toContain("renounce his $35.0M cap hold");
    expect(k.why).not.toMatch(/sell by/);
    expect(jan16.sell).not.toContain(k.fantraxId);
    const jan2 = contractBoard(input({ date: "2027-02-10" }));
    const g = card(jan2, "Grant Williams");
    expect(g.call).toBe("keeper");
    expect(g.why).toContain("the extension window closed Dec 31, 2026: re-sign him with Bird rights");
    expect(g.why).not.toMatch(/extend by/);
    expect(jan2.cards.filter((c) => c.call === "extend" || c.call === "sell-by-deadline")).toEqual([]);
  });

  it("other defaults, no line, no value: never a guess", () => {
    expect(card(contractBoard(input({ expiringDefault: "expire" })), "Kyle Kuzma").call).toBe("let-expire");
    expect(card(contractBoard(input({ expiringDefault: "none" })), "Kyle Kuzma").call).toBe("unknown");
    const noLine = contractBoard(input({ starterLine: undefined, starterNote: "no league map yet" }));
    expect(card(noLine, "Isaiah Jackson")).toMatchObject({ call: "unknown", why: "no league map yet" });
    expect(noLine.sell).toEqual([]);
    expect(card(noLine, "Noa Essengue").why).toMatch(/matched no player/);
    expect(noLine.unmatched).toContain("Noa Essengue");
  });
});

describe("the going rate and the starter line", () => {
  it("fits salary on value by least squares over 30+ contracts, and prices inside the fit's salaries", () => {
    const samples = Array.from({ length: 40 }, (_, i) => ({ value: 400 + i * 50, salary: 2_000_000 + 12_000 * (400 + i * 50) + (i % 2 ? 500_000 : -500_000) }));
    const r = goingRate(samples, "2026-27")!;
    expect(r.n).toBe(40);
    expect(r.perPoint).toBeCloseTo(12_000, -2);
    expect(r.r2).toBeGreaterThan(0.95);
    expect(rateWorth(r, 1_000_000)).toBe(r.max);
    expect(rateWorth(r, -5000)).toBe(r.min);
    expect(goingRate(samples.slice(0, 29), "2026-27")).toBeUndefined();
    expect(goingRate(samples.map((s, i) => ({ ...s, salary: 50_000_000 - i * 1_000_000 })), "2026-27")).toBeUndefined();
  });

  it("reads what the league pays by value in blocks, never falling, beside the line (Dec 22 2026)", () => {
    // Stars paid well over the line, mid-tier players under it: the shape the line alone misprices.
    const samples = Array.from({ length: 48 }, (_, i) => {
      const value = 100 + i * 50;
      const salary = value >= 2_000 ? 40_000_000 + (value - 2_000) * 20_000 : 2_000_000 + value * 5_000 + (i % 3 === 0 ? 3_000_000 : 0);
      return { value, salary };
    });
    const pay = leaguePay(samples, 6);
    expect(pay).toHaveLength(6);
    for (let i = 1; i < pay.length; i++) {
      expect(pay[i]!.value).toBeGreaterThan(pay[i - 1]!.value);
      expect(pay[i]!.salary).toBeGreaterThanOrEqual(pay[i - 1]!.salary);
    }
    expect(pay.at(-1)!.salary).toBeGreaterThan(40_000_000);
    expect(leaguePay(samples.slice(0, 11), 6)).toEqual([]);
    // A dip in the middle is pooled with its neighbour, so pay never falls with value.
    const dip = leaguePay([...Array.from({ length: 8 }, (_, i) => ({ value: 100 + i, salary: 5_000_000 })), ...Array.from({ length: 8 }, (_, i) => ({ value: 500 + i, salary: 3_000_000 })), ...Array.from({ length: 8 }, (_, i) => ({ value: 900 + i, salary: 9_000_000 }))], 3);
    expect(dip.map((b) => b.salary)).toEqual([4_000_000, 4_000_000, 9_000_000]);
    // Between blocks: on the straight line between their medians; past the ends: the end block's pay.
    const r = { pay: [{ value: 1_000, salary: 10_000_000 }, { value: 2_000, salary: 40_000_000 }] };
    expect(payAt(r, 1_500)).toBe(25_000_000);
    expect(payAt(r, 500)).toBe(10_000_000);
    expect(payAt(r, 3_000)).toBe(40_000_000);
    expect(payAt({}, 1_500)).toBeUndefined();
    const rate = goingRate(samples, "2026-27")!;
    expect(rate.pay).toHaveLength(12);
    expect(payAt(rate, 2_300)!).toBeGreaterThan(rateWorth(rate, 2_300));
  });

  it("samples only standard main-roster contracts with one name match and a value", () => {
    const vals: BoardValue[] = [{ name: "Kyle Kuzma", seasons: [1700] }, { name: "Zuby Ejiofor", seasons: [200] }, { name: "Jordan Poole", seasons: [1100] }, { name: "Jordan Poole", seasons: [10] }, { name: "Gary Trent Jr.", seasons: [700] }];
    const s = rateSamples([{ contracts, values: vals }]);
    expect(s.map((x) => x.name).sort()).toEqual(["Gary Trent", "Kyle Kuzma"]);
  });

  it("the starter line is the 180th-best value that season", () => {
    const vs: BoardValue[] = Array.from({ length: 200 }, (_, i) => ({ name: `p${i}`, seasons: [0, 0, 0, 2000 - i * 5] }));
    expect(starterLine(vs, 3, "2029-30")).toEqual({ season: "2029-30", value: 2000 - 179 * 5, rank: 180, players: 200 });
    expect(starterLine(vs.slice(0, 150), 3, "2029-30")).toBeUndefined();
  });
});

describe("next season and the deadlines", () => {
  it("next season's sum by kind equals FODS's own total; the room if the holds go", () => {
    const o = contractBoard(input()).outlook!;
    expect(o.season).toBe("2027-28");
    expect(o.total).toBe(206_235_374);
    expect(o.fodsTotal).toBe(o.total);
    expect(o.holds).toBe(35_000_000 + 12_000_000 + 4_310_000 + 30_235_157 + 20_000_000);
    expect(o.teamOptions).toBe(7_370_897);
    const renounced = o.scenarios[1]!;
    expect(renounced.payroll).toBe(o.total - o.holds);
    expect(renounced.lines.find((l) => l.id === "softCap")!.room).toBe(164_961_000 - renounced.payroll);
    expect(o.gLeague).toBeGreaterThan(0);
  });

  it("lists the Dec 31 extension decisions and the sales by the trade deadline (Jan 15, the commissioner's), with days left; nothing once a date has passed", () => {
    const d = contractBoard(input()).deadlines;
    expect(d.map((x) => [x.id, x.daysLeft])).toEqual([["final-year-extensions", 11], ["trade-deadline", 26]]);
    const ext = d.find((x) => x.id === "final-year-extensions")!.items;
    expect(ext.map((i) => i.name)).toEqual(["Grant Williams", "Kyle Kuzma", "Jordan Poole", "Bogdan Bogdanovic", "Cole Anthony"]);
    expect(ext[0]!.text).toBe("Extend Grant Williams by Dec 31 (about $21.0M a season at the league rate; cap hold $12.0M)");
    expect(ext[1]!.text).toMatch(/^Kyle Kuzma: no extension; the board says sell by Jan 15 \(1,700 now → 1,100 in 2029-30 \(line 1,450\)\)/);
    const sells = d.find((x) => x.id === "trade-deadline")!.items;
    expect(sells.map((i) => i.name)).not.toContain("Grant Williams");
    expect(sells[0]!.text).toMatch(/^Sell .* by Jan 15 \(/);
    // Jan 2: the extensions have closed (Dec 31), the sales are still open; Jan 16: both dates have passed.
    expect(contractBoard(input({ date: "2027-01-02" })).deadlines.map((x) => [x.id, x.daysLeft])).toEqual([["trade-deadline", 13]]);
    expect(contractBoard(input({ date: "2027-01-16" })).deadlines.map((x) => x.id)).toEqual([]);
  });

  it("never lists a rookie deal whose option was declined for a Dec 31 extension: FODS shows it as standard (Topic, Dec 22 2026)", () => {
    // Topic's 2027-28 option declined Nov 25: FODS now shows this season's salary, then a cap hold and no QO year.
    const topic = contracts.find((c) => c.name === "Nikola Topic")!;
    const salary = topic.years[0]!.salary!;
    const declined = { ...topic, years: topic.years.map((y, i) => (i === 0 ? y : i === 1 ? { season: y.season, salary, kind: "cap-hold" } : { season: y.season, salary: null })) };
    const after = contracts.map((c) => (c.name === "Nikola Topic" ? declined : c));
    expect(contractKind(declined).kind).toBe("standard");
    const extensions = (b: ReturnType<typeof contractBoard>) => b.deadlines.find((x) => x.id === "final-year-extensions")!.items.map((i) => i.name);
    expect(extensions(contractBoard(input({ contracts: after })))).toContain("Nikola Topic");
    const NOTED = { "Nikola Topic": "his 2027-28 option declined Nov 25 2026, #rostertransactions" };
    const b = contractBoard(input({ contracts: after, declinedRookieOptions: NOTED }));
    expect(extensions(b)).not.toContain("Nikola Topic");
    const t = card(b, "Nikola Topic");
    expect(t).toMatchObject({ kind: "rookie-scale", through: "2026-27", after: { status: "UFA", hold: salary }, call: "keeper", decisions: [] });
    expect(t.kindNote).toMatch(/team option declined \(his 2027-28 option declined Nov 25 2026, #rostertransactions\)/);
    expect(t.why).toMatch(/his rookie deal ends this season with its option declined: no extension in season \(CBA Pg\. 11\), re-sign him with Bird rights in the offseason/);
    // Below the line, an expiring rookie deal is an expiring deal: sold by the deadline, never "develop".
    const low = contractBoard(input({ contracts: after, declinedRookieOptions: NOTED, values: values.map((v) => (v.name === "Nikola Topic" ? { ...v, seasons: [300, 300, 300, 300, 300] } : v)) }));
    expect(card(low, "Nikola Topic").call).toBe("sell-by-deadline");
    // A name not on the list, or a deal FODS already reads as a rookie deal, is read as before.
    expect(boardKind(declined, { "Someone Else": "x" }).kind).toBe("standard");
    expect(boardKind(topic, NOTED).note).toBe(contractKind(topic).note);
  });

  it("lists the rookie-scale options due Nov 30 (the commissioner's ruling): one item each, undecided = accepted", () => {
    const d = contractBoard(input({ date: "2026-11-22" })).deadlines;
    expect(d.map((x) => [x.id, x.daysLeft])).toEqual([["rookie-team-options", 8], ["final-year-extensions", 39], ["trade-deadline", 54]]);
    const opts = d[0]!.items;
    expect(opts.map((i) => i.name)).toEqual(["Nikola Topic", "Noa Essengue"]);
    expect(opts[0]!.text).toMatch(/^Decide Nikola Topic's 2027-28 team option \(\$7\.37M\) by Nov 30 on FODS; left undecided it is accepted \(/);
    expect(opts[1]!.text).toMatch(/^Decide Noa Essengue's 2027-28 team option \(\$6\.29M\) by Nov 30 on FODS; left undecided it is accepted/);
  });

  it("two-way contracts are listed without a call", () => {
    const tw: BoardContractInput = { id: "tw1", name: "Two Way", unit: "two-way", years: [{ season: "2026-27", salary: 600_000 }] };
    expect(card(contractBoard(input({ contracts: [...contracts, tw] })), "Two Way")).toMatchObject({ kind: "two-way", call: "two-way" });
  });
});
