/**
 * The jobs take Gwinnett's tax line and Kyle's allowance from the one file that holds them (audit H-14), not from the
 * copy in each job's own config: a changed ceiling reaches the bids, the pickups and the plans at once.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GWINNETT_MONEY_SOURCE } from "@fa/rules";
import { offseasonMovesConfig } from "../src/lib/baseball-moves";
import { repoFile } from "../src/lib/env";
import { gwinnettLineupConfig } from "../src/lib/gwinnett";
import { gwinnettMoneyInForce, gwinnettMoneyOrCopy } from "../src/lib/gwinnett-money";

const file = (p: string) => readFileSync(repoFile(p), "utf8");
const other = (season: number) => ({ season, taxLine: 250_000_000, overMax: 5_000_000, ceiling: 255_000_000 });

describe("Gwinnett's money in the jobs", () => {
  it("is the source file's: $274M for 2027 as the files stand (Kyle's card of Dec 16 2026)", () => {
    const m = gwinnettMoneyInForce(2027);
    expect([m.taxLine, m.overMax, m.ceiling]).toEqual([244_000_000, 30_000_000, 274_000_000]);
    const plan = offseasonMovesConfig();
    expect(plan.budget.taxLine + plan.budget.overMax).toBe(274_000_000);
    const cfg = gwinnettLineupConfig();
    expect([cfg.pickups.taxLineM, cfg.pickups.overAllowedM]).toEqual([244, 30]);
  });
  it("the loaders follow the source, not their own file's copy", () => {
    const plan = offseasonMovesConfig(() => file("leagues/baseball/offseason-moves.json"), other);
    expect(plan.budget).toMatchObject({ taxLine: 250_000_000, overMax: 5_000_000 });
    const cfg = gwinnettLineupConfig(() => file("leagues/baseball/lineups.json"), other);
    expect([cfg.pickups.taxLineM, cfg.pickups.overAllowedM]).toEqual([250, 5]);
    // Everything else in each file is left as written.
    expect(cfg.pickups.minAav).toBe(JSON.parse(file("leagues/baseball/lineups.json")).pickups.minAav);
  });
  it("throws for a job that spends when the source is not there, and warns for one that only reports", () => {
    const missing = (p: string) => {
      if (p === GWINNETT_MONEY_SOURCE) throw new Error("no such file");
      return file(p);
    };
    expect(() => gwinnettMoneyInForce(2027, missing)).toThrow(/no such file/);
    const warned: string[] = [];
    expect(gwinnettMoneyOrCopy(2027, missing, (m) => void warned.push(m))).toBeUndefined();
    expect(warned.join(" ")).toMatch(/own copy/);
    expect(gwinnettMoneyOrCopy(2027)?.ceiling).toBe(274_000_000);
  });
});
