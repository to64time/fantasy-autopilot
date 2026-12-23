import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseMlbSeasonStats } from "@fa/ingest";
import { loadRuleset } from "@fa/rules";
import { battingPoints, blendRate, corePoints, dayRateFromValues, dayRatesFile, inSeasonRates, readDayRates } from "../src/mlb/lineup";

const ROOT = resolve(import.meta.dirname, "../../..");
const read = (p: string) => readFileSync(resolve(ROOT, p), "utf8");
const ruleset = loadRuleset(JSON.parse(read("leagues/baseball/ruleset.v1.json"))).ruleset!;
const hitting = parseMlbSeasonStats(JSON.parse(read("fixtures/baseball/mlb/season-stats-2026-hitting.json")), "hitting");
const pitching = parseMlbSeasonStats(JSON.parse(read("fixtures/baseball/mlb/season-stats-2026-pitching.json")), "pitching");
const MODEL = { model: "ros-v1", k: { H: 850, SP: 290, RP: 110 } };

describe("MLB's season so far, scored as the Python model scores it", () => {
  it("batting points leave fielding out, core points leave quality starts out (mlb/src/fa_mlb/ros.py on the same answers)", () => {
    // fa_mlb.ros.batting_points / core_points on these fixtures (Dec 23 2026): Ohtani 459.5 in 618 PA, Judge 205.5 in
    // 285; Webb 211.17 core points in 482 outs, Burnes 4.83 in 31.
    expect(battingPoints(ruleset, hitting.get(660271)!)).toBeCloseTo(459.5, 2);
    expect(hitting.get(660271)!.b_pa).toBe(618);
    expect(battingPoints(ruleset, hitting.get(592450)!)).toBeCloseTo(205.5, 2);
    expect(corePoints(ruleset, pitching.get(657277)!)).toBeCloseTo(211.17, 2);
    expect(pitching.get(657277)!.p_outs).toBe(482);
    expect(corePoints(ruleset, pitching.get(669203)!)).toBeCloseTo(4.83, 2);
    expect(battingPoints(ruleset, { b_hr: 1, f_a: 10, f_e: 1 })).toBe(4);
    expect(corePoints(ruleset, { p_outs: 18, p_ip: 6, p_qs: 1, p_gs: 1 })).toBe(7);
  });

  it("refuses an answer that is not MLB's stats shape", () => {
    expect(() => parseMlbSeasonStats({ copyright: "x" }, "hitting")).toThrow(/no stats/);
  });
});

describe("the in-season blend", () => {
  it("is (p0 K + points) / (K + n)", () => {
    expect(blendRate(0.8, 100, 100, 850)).toBeCloseTo((0.8 * 850 + 100) / 950, 10);
    expect(blendRate(0.8, 0, 0, 850)).toBe(0.8);
  });

  it("moves each day rate by the change in rate times the PA or outs in a start or appearance", () => {
    const file = dayRatesFile(
      [
        { name: "Shohei Ohtani", role: "H", pts: "500", pa: "650", bat_per_pa: "0.7", mlbam_id: "660271", fods_id: "f1" },
        { name: "Logan Webb", role: "SP", slot: "SP", pts: "330", ip: "180", gs: "30", core_per_out: "0.4", pts_per_out: "0.61", outs_per_start: "18", mlbam_id: "657277", fods_id: "f2" },
        { name: "Corbin Burnes", role: "RP", slot: "RP", pts: "80", ip: "60", core_per_out: "0.3", mlbam_id: "669203", fods_id: "f3" },
        { name: "Aaron Judge", role: "H", pts: "520", pa: "640", mlbam_id: "592450", fods_id: "f4" },
        { name: "Not Yet", role: "H", pts: "100", pa: "200", bat_per_pa: "0.5", mlbam_id: "1", fods_id: "f5" },
      ],
      { version: "t", season: 2027, source: "test", madeAt: "2026-12-23" },
    );
    expect(file.columns.slice(-2)).toEqual(["preRate", "preUnit"]);
    const pre = readDayRates(file);
    expect(pre.byFods.get("f2")?.pre).toEqual({ rate: 0.4, unit: 18 });
    expect(pre.byFods.get("f3")?.pre).toEqual({ rate: 0.3, unit: 3 });
    const out = inSeasonRates(pre, { asOf: "2027-06-01", hitting, pitching }, MODEL, ruleset);
    const ohtani = (0.7 * 850 + 459.5) / (850 + 618);
    expect(out.byFods.get("f1")!.hit!.perStart).toBeCloseTo(pre.byFods.get("f1")!.hit!.perStart + 4.2 * (ohtani - 0.7), 2);
    const webb = (0.4 * 290 + corePoints(ruleset, pitching.get(657277)!)) / (290 + 482);
    expect(out.byFods.get("f2")!.sp!.perStart).toBeCloseTo(pre.byFods.get("f2")!.sp!.perStart + 18 * (webb - 0.4), 2);
    const burnes = (0.3 * 110 + 4.83) / (110 + 31);
    expect(out.byFods.get("f3")!.rp!.perApp).toBeCloseTo(pre.byFods.get("f3")!.rp!.perApp + 3 * (burnes - 0.3), 2);
    expect(out.byFods.get("f4")).toBe(pre.byFods.get("f4")); // no preseason rate in his row: unchanged
    expect(out.byFods.get("f5")).toBe(pre.byFods.get("f5")); // not played: unchanged
    expect(out.byMlbam.get(660271)).toBe(out.byFods.get("f1")); // every way to find him gives the moved rate
    expect(out.inSeason).toEqual({ model: "ros-v1", asOf: "2027-06-01", changed: 3 });
  });

  it("leaves a day-rates file without the preseason columns as it is (the file in force, Dec 11 2026)", () => {
    const old = JSON.parse(read("leagues/baseball/day-rates-2027.json"));
    const pre = readDayRates(old);
    const out = inSeasonRates(pre, { asOf: "2027-06-01", hitting, pitching }, MODEL, ruleset);
    expect(out.inSeason?.changed).toBe(0);
  });

  it("reads the preseason rate from a values row only when it is there", () => {
    expect(dayRateFromValues({ name: "A", role: "H", pts: "420", pa: "600", bat_per_pa: "0.61234" })?.pre).toEqual({ rate: 0.6123, unit: 4.2 });
    expect(dayRateFromValues({ name: "B", role: "H", pts: "420", pa: "600" })?.pre).toBeUndefined();
  });

  it("takes per-start points from the unrounded rates, so a player projected for a few PA or part of a start keeps his", () => {
    // Rounded columns alone: 0.7 points in 1 PA read as 2.94 a start; the rate says 0.55 a PA, 2.31 a start.
    expect(dayRateFromValues({ name: "Few PA", role: "H", pts: "0.7", pa: "1" })?.hit?.perStart).toBe(2.94);
    expect(dayRateFromValues({ name: "Few PA", role: "H", pts: "0.7", pa: "1", pts_per_pa: "0.55" })?.hit?.perStart).toBe(2.31);
    // A starter projected for 0.4 starts: no rate from the rounded columns (a start at least), one from the rates.
    expect(dayRateFromValues({ name: "Depth", role: "SP", slot: "SP", pts: "3.4", ip: "2.5", gs: "0.4" })).toBeUndefined();
    expect(dayRateFromValues({ name: "Depth", role: "SP", slot: "SP", pts: "3.4", ip: "2.5", gs: "0.4", pts_per_out: "0.45", core_per_out: "0.33", outs_per_start: "15.6" })).toMatchObject({ sp: { perStart: 7.02 }, pre: { rate: 0.33, unit: 15.6 } });
    expect(dayRateFromValues({ name: "Arm", role: "RP", slot: "RP", pts: "50", ip: "40", pts_per_out: "0.4" })?.rp?.perApp).toBe(1.2);
  });

  it("keeps a hitter projected at no playing time when the table carries his rate, at a start rate of 0", () => {
    expect(dayRateFromValues({ name: "Fringe", role: "H", pts: "0.2", pa: "0", pts_per_pa: "0.5034", bat_per_pa: "0.5" })).toMatchObject({ hit: { perStart: 2.11, startRate: 0 }, pre: { rate: 0.5, unit: 4.2 } });
    expect(dayRateFromValues({ name: "Fringe", role: "H", pts: "0.2", pa: "0" })).toBeUndefined(); // an old table: no rate, as before
  });

  it("uses the amounts the Python study fitted (mlb/models/ros-v1.json) and is off until Kyle turns it on", () => {
    const fitted = JSON.parse(read("mlb/models/ros-v1.json"));
    const cfg = JSON.parse(read("leagues/baseball/lineups.json"));
    expect(cfg.inSeason.k).toEqual(fitted.k);
    expect(cfg.inSeason.model).toBe(fitted.version);
    expect(typeof cfg.inSeason.on).toBe("boolean");
  });
});
