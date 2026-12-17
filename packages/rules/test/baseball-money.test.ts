/**
 * Gwinnett's tax line and the allowance over it are Kyle's spending ceiling (audit H-14). They are read from one file;
 * the five files that still carry a copy must agree with it, so a change in one place cannot leave a tool behind.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GWINNETT_MONEY_SOURCE, gwinnettMoney } from "../src/index";

const root = new URL("../../../", import.meta.url);
const read = (p: string) => JSON.parse(readFileSync(new URL(p, root), "utf8"));
const source = gwinnettMoney(read(GWINNETT_MONEY_SOURCE), 2027);

describe("Gwinnett's money ceiling", () => {
  it("reads the line, the allowance and the ceiling with their sources", () => {
    expect(source.taxLine).toBeGreaterThan(0);
    expect(source.ceiling).toBe(source.taxLine + source.overMax);
    expect(source.taxLineSource).toMatch(/aaa-cba/);
    expect(source.overMaxDecided).toMatch(/Kyle's card/);
    // A season past the written ones takes the "later" line.
    expect(gwinnettMoney(read(GWINNETT_MONEY_SOURCE), 2031).taxLine).toBe(read(GWINNETT_MONEY_SOURCE).money.taxLine.later);
  });
  it("throws when either number is not written, never a default", () => {
    expect(() => gwinnettMoney({ budget: { overMax: 1 } }, 2027)).toThrow(/no line for 2027/);
    expect(() => gwinnettMoney({ money: { taxLine: { "2027": 244_000_000 } }, budget: {} }, 2027)).toThrow(/overMax must be dollars/);
    expect(() => gwinnettMoney({ money: { taxLine: { "2027": Number.NaN } }, budget: { overMax: 0 } }, 2027)).toThrow(/no line/);
  });
  it("every other file's copy agrees with it", () => {
    const moves = read("leagues/baseball/offseason-moves.json");
    const deadline = read("leagues/baseball/deadline-2027.json");
    const lineups = read("leagues/baseball/lineups.json");
    const rivals = read("leagues/baseball/rivals.json");
    const report = read("leagues/baseball/report.json");
    const copies = {
      "offseason-moves.json budget.taxLine": [moves.budget.taxLine, source.taxLine],
      "offseason-moves.json budget.overMax": [moves.budget.overMax, source.overMax],
      "deadline-2027.json money.taxLine": [deadline.money.taxLine, source.taxLine],
      "deadline-2027.json money.overMax": [deadline.money.overMax, source.overMax],
      "lineups.json pickups.taxLineM": [lineups.pickups.taxLineM * 1e6, source.taxLine],
      "lineups.json pickups.overAllowedM": [lineups.pickups.overAllowedM * 1e6, source.overMax],
      "rivals.json taxLine": [rivals.taxLine, source.taxLine],
      "rivals.json myOverMax": [rivals.myOverMax, source.overMax],
      "report.json money.overMax": [report.money.overMax, source.overMax],
    };
    const wrong = Object.entries(copies).filter(([, [have, want]]) => have !== want).map(([where, [have, want]]) => `${where} is ${have}, ${GWINNETT_MONEY_SOURCE} says ${want}`);
    expect(wrong).toEqual([]);
  });
  it("the command-line tools and the rival tracker's defaults carry no copy: they read this file", () => {
    const text = (p: string) => readFileSync(new URL(p, root), "utf8");
    for (const tool of ["tools/baseball-rivals.ts", "tools/baseball-deadline.ts"]) {
      expect(text(tool), tool).toMatch(/gwinnettMoney\(json\(GWINNETT_MONEY_SOURCE\)/);
      expect(text(tool), tool).not.toMatch(/24[_,]?4[_,]?000[_,]?000|20[_,]000[_,]000|264/);
    }
    const defaults = text("packages/planner/src/mlb/rivals.ts").split("const DEFAULTS")[1]!.split("};")[0]!;
    expect(defaults).not.toMatch(/taxLine:|myOverMax:/);
  });
  it("the budget note names the restructure Kyle chose (Woodruff), not the plan's first idea", () => {
    const plan = read(GWINNETT_MONEY_SOURCE);
    expect(plan.budget.note).not.toMatch(/Cole restructure/);
    expect(read("leagues/baseball/offseason-moves.json").restructure.note).toMatch(/Woodruff/);
  });
});
