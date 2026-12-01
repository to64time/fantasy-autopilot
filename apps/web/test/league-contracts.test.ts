/**
 * The League contracts page's filters (Kyle, Nov 30 2026: "League contracts page"): parsed from the address, applied
 * and sorted, and written back into links.
 */
import { describe, expect, it } from "vitest";
import type { LeagueContractRow } from "@fa/planner/nba-league-contracts";
import { contractQuery, filterContracts, parseContractFilters } from "../lib/league-contracts";

const row = (name: string, extra: Partial<LeagueContractRow>): LeagueContractRow => ({ name, team: "Atlanta Hawks", unit: "active", kind: "standard", salary: 10_000_000, years: [], after: "UFA", seasonsLeft: 1, owed: 10_000_000, ...extra });
const rows: LeagueContractRow[] = [
  row("Kyle Kuzma", { salary: 35_000_000, seasonsLeft: 1, owed: 35_000_000, surplusDeal: -15_000_000, grade: "F", values: [1168, 922, 730, 582, 447] }),
  row("Darryn Peterson", { kind: "rookie-scale", seasonsLeft: 4, owed: 60_000_000, surplusDeal: 36_000_000, grade: "A", values: [1679, 1378, 1496, 1572, 1433] }),
  row("Stash Guy", { unit: "g-league", kind: "second-round", seasonsLeft: 3, salary: 2_000_000 }),
  row("De'Aaron Fox", { team: "Memphis Grizzlies", salary: 46_500_000, seasonsLeft: 5, owed: 269_000_000, surplusDeal: -177_000_000, grade: "F", values: [1038, 1318, 1161, 996, 841] }),
  row("Moved Man", { team: "LA Clippers", teamNow: "Utah Jazz", seasonsLeft: 2, surplusDeal: 5_000_000, grade: "B" }),
];

describe("the League contracts page's filters", () => {
  it("reads the address and ignores what it does not know", () => {
    expect(parseContractFilters({})).toEqual({ sort: "surplus-deal" });
    expect(parseContractFilters({ team: "Atlanta Hawks", grade: "F", unit: "main", ends: "this", sort: "salary", asc: "1", q: " kuz " })).toEqual({ team: "Atlanta Hawks", grade: "F", unit: "main", ends: "this", sort: "salary", asc: true, q: "kuz" });
    expect(parseContractFilters({ grade: "Z", unit: "bench", sort: "luck", ends: "forever", kind: "max" })).toEqual({ sort: "surplus-deal" });
  });

  it("sorts best deal first by default, rows without a grade last", () => {
    expect(filterContracts(rows, { sort: "surplus-deal" }, 3).map((r) => r.name)).toEqual(["Darryn Peterson", "Moved Man", "Kyle Kuzma", "De'Aaron Fox", "Stash Guy"]);
    expect(filterContracts(rows, { sort: "surplus-deal", asc: true }, 3).map((r) => r.name)).toEqual(["De'Aaron Fox", "Kyle Kuzma", "Moved Man", "Darryn Peterson", "Stash Guy"]);
    expect(filterContracts(rows, { sort: "name" }, 3)[0]!.name).toBe("Darryn Peterson");
    expect(filterContracts(rows, { sort: "compete" }, 3).map((r) => r.name).slice(0, 2)).toEqual(["Darryn Peterson", "De'Aaron Fox"]);
  });

  it("filters by team now, unit, grade, length and name", () => {
    expect(filterContracts(rows, { sort: "name", team: "Utah Jazz" }, 3).map((r) => r.name)).toEqual(["Moved Man"]);
    expect(filterContracts(rows, { sort: "name", team: "LA Clippers" }, 3)).toEqual([]);
    expect(filterContracts(rows, { sort: "name", unit: "g-league" }, 3).map((r) => r.name)).toEqual(["Stash Guy"]);
    expect(filterContracts(rows, { sort: "name", grade: "F" }, 3).map((r) => r.name)).toEqual(["De'Aaron Fox", "Kyle Kuzma"]);
    expect(filterContracts(rows, { sort: "name", ends: "this" }, 3).map((r) => r.name)).toEqual(["Kyle Kuzma"]);
    expect(filterContracts(rows, { sort: "name", ends: "longer" }, 3).map((r) => r.name)).toEqual(["De'Aaron Fox"]);
    expect(filterContracts(rows, { sort: "name", ends: "three" }, 3).map((r) => r.name)).toEqual(["Darryn Peterson"]);
    expect(filterContracts(rows, { sort: "name", q: "fox" }, 3).map((r) => r.name)).toEqual(["De'Aaron Fox"]);
  });

  it("writes the filters back into a link, changing one", () => {
    const f = parseContractFilters({ team: "Atlanta Hawks", grade: "F" });
    expect(contractQuery(f)).toBe("?team=Atlanta%20Hawks&grade=F");
    expect(contractQuery(f, { sort: "salary" })).toBe("?team=Atlanta%20Hawks&grade=F&sort=salary");
    expect(contractQuery({ sort: "surplus-deal" })).toBe("");
  });
});
