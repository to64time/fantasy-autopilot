/**
 * Gwinnett's money plan beyond 2027 (`mlb/money.ts`; docs/BASEBALL-MONEY.md): each season's payroll from FODS's read
 * plus the bids not signed and the control years FODS shows no salary for, the plan's moves on top, the releases with
 * their dates and status, and what is pushed.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { GWINNETT_MONEY_SOURCE, gwinnettMoney } from "@fa/rules";
import { describe, expect, it } from "vitest";
import type { BaseballDeskRead, BaseballRosterPage, BaseballRosterPlayer, ContractCell } from "../src/mlb/desk";
import { type MoneyFile, buildMoneyPlan, MLB_MONEY_FILE, parseMoneyFile } from "../src/mlb/money";

const root = resolve(import.meta.dirname, "../../..");
const repoJson = (p: string) => JSON.parse(readFileSync(resolve(root, p), "utf8")) as unknown;
const at = (day: string) => new Date(`${day}T17:00:00Z`);
const M = 1_000_000;

/** A small plan: one dead contract to release, one star to extend, a bid, a kept control year. */
function file(): MoneyFile {
  return parseMoneyFile({
    season: 2027,
    years: [2027, 2028, 2029],
    modelDate: "2026-12-17",
    model: "money-v1",
    source: "fa-mlb money (test)",
    baseline: "fods",
    readings: {
      fods: { label: "FODS today", line: { "2027": 244 * M, "2028": 244 * M, "2029": 244 * M }, minimum: { "2027": 780_000 } },
      players: { label: "MLB players' proposal", line: { "2027": 244 * M, "2028": 300 * M, "2029": 315 * M }, minimum: { "2027": 780_000 } },
    },
    priorOver: [2026],
    ceiling: { "2027": 264 * M },
    pricePerPar: 182_649,
    marketPerPar: 113_242,
    deals: [
      { name: "Dead Arm", kind: "guaranteed", fodsId: "dead", value: { "2027": 0 }, salary: { "2027": 20, "2028": 20, "2029": 20 } },
      { name: "Star", kind: "guaranteed", fodsId: "star", value: { "2027": 30 }, salary: { "2027": 200, "2028": 200 } },
      { name: "Bid Bat", kind: "signing", fodsId: "bid", value: { "2027": 10 }, salary: { "2027": 30, "2028": 30 } },
      { name: "Kid", kind: "control", fodsId: "kid", value: { "2027": 5 }, control: { "2027": "TC", "2028": "ARB1" }, cost: { "2027": 0.78, "2028": 2 }, kept: { "2027": true, "2028": true } },
    ],
    moves: {
      releases: [{ player: "Dead Arm", year: 2027, release_by: "2027-12-11", saves_m: 25, gives_up_m: 0, net_m: 25 }],
      extensions: [{ player: "Star", window: 2028, from: 2029, to: 2029, aavM: 300, surplusM: 5, basis: "150% of his top salary (200M)", fodsBreakevenWar: 9 }],
      restructures: [],
    },
    strength: [{ season: 2027, gwinnett_par: 1100, gwinnett_par_without_bids: 700, league_rank: 6, division_rank: 1, best_rival: "Jacksonville Jumbo Shrimp", best_rival_par: 1060, holes: [] }],
    calendar: [{ league_year: 2028, opens: "2027-12-12", what: "extend", text: "Star" }],
  });
}

const player = (id: string, name: string, contract: Record<string, ContractCell>): BaseballRosterPlayer => ({ id, name, milb: false, positions: ["SP"], status: "active", statusText: "Active (26-Man)", section: "26-Man Roster", contract });

function desk(players: BaseballRosterPlayer[], total: Record<string, number>, deadCap: BaseballRosterPage["deadCap"] = []): BaseballDeskRead {
  return {
    readAt: "2026-12-17T16:40:00Z",
    missed: [],
    myTeam: { team: "Gwinnett Stripers", counts: {}, financials: { "Total Payroll": total }, years: Object.keys(total), players, deadCap, sections: [] },
  };
}

const today = () =>
  desk(
    [player("dead", "Dead Arm", { "2027": 20 * M, "2028": 20 * M, "2029": 20 * M }), player("star", "Star", { "2027": 200 * M, "2028": 200 * M }), player("kid", "Kid", { "2027": "TC", "2028": "ARB1" })],
    { "2027": 220 * M, "2028": 220 * M, "2029": 20 * M },
  );

describe("the model's file", () => {
  it("parses the committed plan", () => {
    const f = parseMoneyFile(repoJson(MLB_MONEY_FILE(2027)));
    expect(f.years).toEqual([2027, 2028, 2029, 2030, 2031]);
    // The committed plan carries Kyle's ceiling in force when it was built ($274M since PR #270): the one source.
    expect(f.ceiling["2027"]).toBe(gwinnettMoney(repoJson(GWINNETT_MONEY_SOURCE), 2027).ceiling);
    expect(f.deals.some((d) => d.kind === "signing")).toBe(true);
    const plan = buildMoneyPlan({ now: at("2026-12-17"), file: f });
    expect(plan.payrollFrom).toBe("plan");
    expect(plan.seasons).toHaveLength(5);
    expect(plan.push?.title).toBe("Gwinnett money plan is on");
  });
  it("names an unconfirmed extension and prices it by FODS's calculator", () => {
    const f = parseMoneyFile(repoJson(MLB_MONEY_FILE(2027)));
    const young = f.moves.extensions.filter((e) => e.unconfirmed);
    expect(young.map((e) => e.player)).toContain("Jackson Holliday");
    const plan = buildMoneyPlan({ now: at("2027-01-02"), file: f });
    const lines = plan.sections.find((s) => s.id === "extensions")!.lines;
    expect(lines.find((l) => l.startsWith("Jackson Holliday"))).toContain("(unconfirmed");
    expect(lines.join(" ")).toContain("FODS's calculator");
  });
  it("refuses a file without its moves", () => {
    expect(() => parseMoneyFile({ ...(repoJson(MLB_MONEY_FILE(2027)) as object), moves: undefined })).toThrow();
  });
});

describe("each season's payroll", () => {
  it("adds the bids not signed and the control years FODS shows no salary for to FODS's total", () => {
    const p = buildMoneyPlan({ now: at("2026-12-17"), file: file(), desk: today() });
    const [s27, s28, s29] = p.seasons;
    expect(p.payrollFrom).toBe("fods");
    expect(s27).toMatchObject({ fods: 220 * M, pending: 30 * M, control: 0.78 * M, projected: 250.78 * M });
    expect(s27!.room).toBeCloseTo(244 * M - 250.78 * M);
    // The plan's release takes 25% of 2027 and half of each later season off; the extension adds 2029.
    expect(s27!.planned).toBeCloseTo(250.78 * M - 5 * M);
    expect(s28!.planned).toBeCloseTo(220 * M + 30 * M + 2 * M - 10 * M);
    expect(s29!.planned).toBeCloseTo(20 * M - 10 * M + 300 * M);
    expect(s27!.offenseIfOver).toBe(2); // over in 2026
    expect(s28!.offenseIfOver).toBe(3); // 2027 is over too
    expect(s29!.byReading.players!.line).toBe(315 * M);
    expect(p.sections.find((s) => s.id === "seasons")!.lines[0]).toContain("your $264M ceiling");
  });

  it("counts a signing once it is on the roster and a control salary once FODS shows it", () => {
    const d = today();
    d.myTeam!.players.push(player("bid", "Bid Bat", { "2027": 30 * M, "2028": 30 * M }));
    d.myTeam!.players[2] = player("kid", "Kid", { "2027": 780_000, "2028": "ARB1" });
    d.myTeam!.financials["Total Payroll"] = { "2027": 250.78 * M, "2028": 250 * M, "2029": 20 * M };
    const p = buildMoneyPlan({ now: at("2026-12-17"), file: file(), desk: d });
    expect(p.seasons[0]).toMatchObject({ pending: 0, control: 0, projected: 250.78 * M });
    expect(p.seasons[1]!.control).toBe(2 * M);
    expect(p.signings).toEqual([{ name: "Bid Bat", signed: true, aav: 30 * M, years: 2 }]);
  });
});

describe("the releases", () => {
  it("counts down to the day before the rollover and reads a release as done once he is off the roster", () => {
    const p = buildMoneyPlan({ now: at("2027-11-11"), file: file(), desk: today() });
    expect(p.releases[0]).toMatchObject({ status: "due", daysLeft: 30, releaseBy: "2027-12-11" });
    expect(p.releases[0]!.bySeason).toEqual({ "2027": 5 * M, "2028": 10 * M, "2029": 10 * M });
    const d = today();
    d.myTeam!.players = d.myTeam!.players.filter((x) => x.id !== "dead");
    const done = buildMoneyPlan({ now: at("2027-11-12"), file: file(), desk: d, previous: p });
    expect(done.releases[0]!.status).toBe("done");
    expect(done.seasons[1]!.planned).toBe(done.seasons[1]!.projected); // nothing left to take off 2028
    expect(done.matters[0]).toMatch(/^Release made: Dead Arm/);
    const late = buildMoneyPlan({ now: at("2027-12-12"), file: file(), desk: today() });
    expect(late.releases[0]!.status).toBe("missed");
  });
});

describe("what is pushed", () => {
  it("sends a summary the first morning, then only what changed", () => {
    const first = buildMoneyPlan({ now: at("2026-12-17"), file: file(), desk: today() });
    expect(first.push?.title).toBe("Gwinnett money plan is on");
    expect(first.matters.join(" ")).toMatch(/Release by Sat, Dec 11, 2027: Dead Arm/);
    const same = buildMoneyPlan({ now: at("2026-12-18"), file: file(), desk: today(), previous: first });
    expect(same.matters).toEqual([]);
    expect(same.push).toBeUndefined();
    const warn = buildMoneyPlan({ now: at("2027-11-11"), file: file(), desk: today(), previous: same });
    expect(warn.matters).toEqual(["Release due: Dead Arm by Sat, Dec 11, 2027 (30 days), saves $25M."]);
  });

  it("pushes a season crossing the line, 2027 past the ceiling and FODS's later payroll moving", () => {
    const first = buildMoneyPlan({ now: at("2026-12-17"), file: file(), desk: today() });
    const d = today();
    d.myTeam!.financials["Total Payroll"] = { "2027": 240 * M, "2028": 220 * M, "2029": 35 * M };
    const p = buildMoneyPlan({ now: at("2026-12-18"), file: file(), desk: d, previous: first });
    expect(p.matters).toContain("2027 past your ceiling: $270.8M against $264M.");
    expect(p.matters.some((m) => m.startsWith("2029 payroll moved on FODS: $35M (+$15M)"))).toBe(true);
    expect(p.push?.title).toBe("Gwinnett money: 2027 past your ceiling");
  });
});
