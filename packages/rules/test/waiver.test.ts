import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { feesUnpaid, nextSeason, requireRuleset, taxBill, waiverRows, waiverRuling } from "../src";

const root = new URL("../../../", import.meta.url);
const rs = requireRuleset(JSON.parse(readFileSync(new URL("leagues/hawks/ruleset.v1.json", root), "utf8")));
const cap = rs.cap!;
const PAYROLL = 199_446_757; // FODS, My Team, Nov 29 2026

const thomas = { name: "Cameron Thomas", years: [{ season: "2026-27", salary: 24_150_000 }, { season: "2027-28", salary: 25_300_000 }, { season: "2028-29", salary: 26_450_000 }, { season: "2029-30", salary: 26_450_000, kind: "cap-hold" }, { season: "2030-31", salary: null }] };
const peterson = { name: "Darryn Peterson", years: [{ season: "2026-27", salary: 13_195_320 }, { season: "2027-28", salary: 13_855_320 }, { season: "2028-29", salary: 14_515_320, kind: "team-option" }, { season: "2029-30", salary: 18_318_335, kind: "team-option" }, { season: "2030-31", salary: 25_737_261, kind: "qualifying-offer" }] };
const kuzma = { name: "Kyle Kuzma", years: [{ season: "2026-27", salary: 35_000_000 }, { season: "2027-28", salary: 35_000_000, kind: "cap-hold" }] };

describe("the waiver ruling of Nov 30 2026 (provision waivers-dead-money)", () => {
  it("is in the Hawks ruleset with its source", () => {
    const r = waiverRuling(rs);
    expect(r?.cite).toContain("Nov 30 2026");
    expect(waiverRuling({ ...rs, provisions: rs.provisions.filter((p) => p.id !== "waivers-dead-money") })).toBeUndefined();
  });

  it("pulls every later season forward into this one, at the fee bands' price", () => {
    const [row] = waiverRows(cap, PAYROLL, [thomas]);
    expect(row!.later).toEqual([{ season: "2027-28", salary: 25_300_000 }, { season: "2028-29", salary: 26_450_000 }]);
    expect(row!.laterTotal).toBe(51_750_000);
    expect(row!.pullForward.payroll).toBe(251_196_757);
    expect(row!.pullForward.band).toBe("apron2");
    // 0.981243M x 1.93 + 8.587M x 3.30 + 12.671M x 4.40 + 29.510757M x 5.50
    expect(row!.pullForward.feeAdded).toBeCloseTo(248.29, 1);
    expect(row!.pullForward.feeAdded).toBeCloseTo(taxBill(cap, 251_196_757).fee - taxBill(cap, PAYROLL).fee, 2);
    // Over the soft cap already: no extra fee only once the same dollars have left.
    expect(row!.pullForward.shedForNoFee).toBe(51_750_000);
  });

  it("counts options and leaves out cap holds and qualifying offers", () => {
    const [row] = waiverRows(cap, PAYROLL, [peterson]);
    expect(row!.later.map((y) => y.season)).toEqual(["2027-28", "2028-29", "2029-30"]);
    expect(row!.laterTotal).toBe(13_855_320 + 14_515_320 + 18_318_335);
  });

  it("stretches the later money evenly over five seasons from the next one", () => {
    const [row] = waiverRows(cap, PAYROLL, [thomas]);
    expect(row!.stretch).toEqual({ seasons: 5, perSeason: 10_350_000, from: "2027-28", through: "2031-32" });
  });

  it("shows the offseason waiver only when two later seasons remain", () => {
    const rows = waiverRows(cap, PAYROLL, [thomas, { name: "Gary Trent", years: [{ season: "2026-27", salary: 14_104_200 }, { season: "2027-28", salary: 14_745_300 }, { season: "2028-29", salary: 14_745_300, kind: "cap-hold" }] }]);
    expect(rows[0]!.nextOffseason).toEqual({ season: "2027-28", dead: 51_750_000, pulled: 26_450_000 });
    expect(rows[1]!.nextOffseason).toBeUndefined();
  });

  it("lists no one whose deal ends this season, or whose first listed season is not this one", () => {
    expect(waiverRows(cap, PAYROLL, [kuzma])).toEqual([]);
    expect(waiverRows(cap, PAYROLL, [{ name: "Later", years: [{ season: "2027-28", salary: 5_000_000 }, { season: "2028-29", salary: 5_000_000 }] }])).toEqual([]);
  });

  it("needs less shed when the payroll starts under the soft cap", () => {
    const [row] = waiverRows(cap, 150_000_000, [thomas]);
    expect(row!.pullForward.payroll).toBe(201_750_000);
    expect(row!.pullForward.shedForNoFee).toBe(201_750_000 - cap.bands.softCap);
  });
});

describe("league fees not yet paid", () => {
  it("is the fee between FODS's paid-up-to and the payroll", () => {
    // 10M x 0.28 + 10M x 1.10 + 14.485757M x 1.93
    expect(feesUnpaid(cap, PAYROLL, 164_961_000)).toBeCloseTo(41.76, 2);
    expect(feesUnpaid(cap, PAYROLL, PAYROLL)).toBe(0);
    expect(feesUnpaid(cap, PAYROLL, 210_000_000)).toBe(0);
  });
  it("names the next season", () => {
    expect(nextSeason("2026-27")).toBe("2027-28");
    expect(nextSeason("2099-00", 2)).toBe("2101-02");
  });
});
