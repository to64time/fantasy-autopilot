/**
 * The baseball jobs' model files read by shape (audit H-17): the committed day rates, player values and matchup file
 * pass, and a file of the wrong shape throws naming the field, where a type cast let it run on as missing numbers.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseDayRatesFile, readDayRates } from "../src/mlb/lineup";
import { parseMatchupFile } from "../src/mlb/pitching";
import { MLB_VALUES_FILE, parseMlbValuesFile } from "../src/mlb/strength";

const ROOT = resolve(import.meta.dirname, "../../..");
const json = (path: string) => JSON.parse(readFileSync(resolve(ROOT, path), "utf8"));

describe("the model files by shape (audit H-17)", () => {
  it("read the committed files", () => {
    const rates = parseDayRatesFile(json("leagues/baseball/day-rates-2027.json"));
    expect(readDayRates(rates).byFods.size).toBeGreaterThan(1000);
    expect(Object.keys(parseMlbValuesFile(json(MLB_VALUES_FILE(2027))).players).length).toBeGreaterThan(1000);
    expect(parseMatchupFile(json("fixtures/models/mlb-matchups-2027.json")).model.arm).toBe("M2");
  });

  it("throw on a file of the wrong shape, naming the field", () => {
    const rates = json("leagues/baseball/day-rates-2027.json");
    expect(() => parseDayRatesFile({ ...rates, madeAt: "Dec 11" }, "rates.json")).toThrow(/^rates.json is not of its shape: madeAt:/);
    expect(() => parseDayRatesFile({ ...rates, columns: rates.columns.slice(1) })).toThrow(/columns: the columns must include fodsId/);
    expect(() => parseDayRatesFile({ ...rates, rows: [["x", 1]] })).toThrow(/rows: every row has one value per column/);
    const values = json(MLB_VALUES_FILE(2027));
    const [id, first] = Object.entries(values.players)[0] as [string, Record<string, unknown>];
    expect(() => parseMlbValuesFile({ ...values, players: { [id]: { ...first, elig: "SS" } } })).toThrow(new RegExp(`players\\.${id}\\.elig:`));
    expect(() => parseMlbValuesFile({ ...values, replacement: undefined })).toThrow(/replacement:/);
    const matchups = json("fixtures/models/mlb-matchups-2027.json");
    expect(() => parseMatchupFile({ ...matchups, model: { ...matchups.model, arm: "M3" } })).toThrow(/model\.arm:/);
  });
});
