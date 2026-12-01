/**
 * Every contract in the league, graded (Kyle, Nov 30 2026): worth at the going rate, surplus this season and over the
 * deal, the grade lines, names matched only when unique, the team summaries and next summer's free-agent class.
 */
import { describe, expect, it } from "vitest";
import { type GoingRate, GRADE_LINES, contractGrade, leagueContracts } from "../src";

// $5M base + $10,000 a point, held between $1M and $50M.
const rate: GoingRate = { season: "2026-27", n: 100, intercept: 5_000_000, perPoint: 10_000, r2: 0.4, min: 1_000_000, max: 50_000_000 };
const yrs = (...xs: Array<[string, number | null, string?]>) => xs.map(([season, salary, kind]) => ({ season, salary, ...(kind ? { kind } : {}) }));

const input = () => ({
  currentSeason: "2026-27",
  rate,
  starterLine: { season: "2029-30", value: 800, k: 3 },
  teams: [
    {
      name: "Atlanta Hawks",
      payroll: 199_000_000,
      contracts: [
        // Standard, ends this season with Bird rights: worth $5M + 1,000 × $10k = $15M against $35M → −$20M.
        { name: "Kyle Kuzma", unit: "active", position: "F", years: yrs(["2026-27", 35_000_000], ["2027-28", 35_000_000, "cap-hold"]) },
        // Rookie scale: two guaranteed seasons, two team options, a QO.
        { name: "Darryn Peterson", unit: "active", position: "G", acquired: "Draft", years: yrs(["2026-27", 13_000_000], ["2027-28", 14_000_000], ["2028-29", 15_000_000, "team-option"], ["2029-30", 18_000_000, "team-option"], ["2030-31", 26_000_000, "qualifying-offer"]) },
        { name: "Stash Guy", unit: "g-league", years: yrs(["2026-27", 2_000_000], ["2027-28", 2_250_000], ["2028-29", 2_750_000, "team-option"], ["2029-30", 3_500_000, "qualifying-offer"]) },
      ],
      dead: [{ name: "Old Deal", years: yrs(["2026-27", 4_000_000], ["2027-28", 4_000_000]) }],
    },
    {
      name: "LA Clippers",
      contracts: [
        { name: "Jalen Brunson", unit: "active", years: yrs(["2026-27", 49_000_000], ["2027-28", 49_000_000], ["2028-29", 49_000_000, "cap-hold"]) },
        { name: "Moved Man", unit: "active", years: yrs(["2026-27", 2_000_000]) },
        { name: "Same Name", unit: "active", years: yrs(["2026-27", 3_000_000]) },
      ],
    },
  ],
  values: [
    { team: "Atlanta Hawks", values: [
      { name: "Kyle Kuzma", age: 31, seasons: [1000, 900, 700, 600, 400] },
      { name: "Darryn Peterson", age: 20, seasons: [1700, 1400, 1500, 1600, 1400] },
      { name: "Same Name", seasons: [500, 500, 500, 500, 500] },
    ] },
    // The Clippers' map uses the long name; Moved Man is on another team tonight.
    { team: "Los Angeles Clippers", values: [{ name: "Jalen Brunson", age: 30, seasons: [2400, 1800, 1600, 1300, 1100] }, { name: "Same Name", seasons: [100, 100, 100, 100, 100] }] },
    { team: "Utah Jazz", values: [{ name: "Moved Man", age: 24, seasons: [900, 800, 800, 800, 800] }] },
  ],
  teamNow: (name: string) => (name === "Moved Man" ? "Utah Jazz" : undefined),
});

describe("every contract in the league, graded", () => {
  it("prices a season at the going rate and sums the surplus over the deal's own seasons", () => {
    const out = leagueContracts(input());
    const kuz = out.rows.find((r) => r.name === "Kyle Kuzma")!;
    expect(kuz).toMatchObject({ kind: "standard", salary: 35_000_000, through: "2026-27", after: "UFA, Bird rights", seasonsLeft: 1, owed: 35_000_000, worthNow: 15_000_000, surplusNow: -20_000_000, surplusDeal: -20_000_000, grade: "F", age: 31, starter: false });
    const pet = out.rows.find((r) => r.name === "Darryn Peterson")!;
    // (22 − 13) + (19 − 14) + (20 − 15) + (21 − 18) = $22M over four seasons, $5.5M a season (the options are the deal; the QO is not)
    expect(pet).toMatchObject({ kind: "rookie-scale", through: "2029-30", after: "RFA", seasonsLeft: 4, owed: 60_000_000, surplusDeal: 22_000_000, grade: "B", starter: true });
  });

  it("grades by the average surplus a season, main roster only", () => {
    expect(contractGrade(GRADE_LINES.A)).toBe("A");
    expect(contractGrade(GRADE_LINES.B)).toBe("B");
    expect(contractGrade(0)).toBe("C");
    expect(contractGrade(GRADE_LINES.C)).toBe("D");
    expect(contractGrade(GRADE_LINES.D)).toBe("F");
    const out = leagueContracts(input());
    expect(out.rows.find((r) => r.name === "Stash Guy")!.grade).toBeUndefined();
  });

  it("matches names on the team first, then a unique name in the league, never a shared one", () => {
    const out = leagueContracts(input());
    // "LA Clippers" on the cap table, "Los Angeles Clippers" in the map: the team match misses, the league match finds him.
    expect(out.rows.find((r) => r.name === "Jalen Brunson")!.values).toEqual([2400, 1800, 1600, 1300, 1100]);
    expect(out.rows.find((r) => r.name === "Moved Man")).toMatchObject({ teamNow: "Utah Jazz", values: [900, 800, 800, 800, 800] });
    // Two players named Same Name, neither on the Clippers' own list under its cap-table name: no value.
    expect(out.rows.find((r) => r.name === "Same Name")!.values).toBeUndefined();
    expect(out.notes.join(" ")).toContain("have no value");
  });

  it("sums each team: payroll, dead money now and later, expiring deals, best and worst", () => {
    const out = leagueContracts(input());
    const atl = out.teams.find((t) => t.name === "Atlanta Hawks")!;
    expect(atl).toMatchObject({ payroll: 199_000_000, contracts: 2, deadThisSeason: 4_000_000, deadLater: 4_000_000, expiring: { count: 1, salary: 35_000_000 }, best: "Darryn Peterson", worst: "Kyle Kuzma", graded: 2 });
    expect(atl.grades).toEqual({ A: 0, B: 1, C: 0, D: 0, F: 1 });
    // No payroll given: this season's main-roster salaries.
    expect(out.teams.find((t) => t.name === "LA Clippers")!.payroll).toBe(54_000_000);
    expect(out.totals).toMatchObject({ contracts: 6, main: 5, gLeague: 1, twoWay: 0, dead: 8_000_000, expiring: { count: 3, salary: 40_000_000 } });
  });

  it("lists next summer's free agents: expiring standard deals by next season's value", () => {
    const out = leagueContracts(input());
    expect(out.freeAgentClass.map((f) => f.name)).toEqual(["Kyle Kuzma", "Moved Man"]);
    expect(out.freeAgentClass[1]).toMatchObject({ team: "Utah Jazz", next: 800, compete: 800 });
  });

  it("without a rate: values and lengths, no worth or grade", () => {
    const { rate: _r, ...rest } = input();
    const out = leagueContracts(rest);
    expect(out.rows.every((r) => r.grade === undefined && r.worthNow === undefined)).toBe(true);
    expect(out.rows.find((r) => r.name === "Kyle Kuzma")!.seasonsLeft).toBe(1);
    expect(out.notes[0]).toContain("No going rate");
  });
});
