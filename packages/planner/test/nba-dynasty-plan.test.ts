import { describe, expect, it } from "vitest";
import { type DynastyPlanInput, type PlanContract, dynastyPlan, keepsRights, phaseOf, planChanges } from "../src/nba/dynasty-plan";

const S = ["2026-27", "2027-28", "2028-29", "2029-30", "2030-31"];
const years = (sal: Array<number | [number, string] | null>) => S.map((season, i) => { const v = sal[i]; return v === null || v === undefined ? { season, salary: null } : Array.isArray(v) ? { season, salary: v[0], kind: v[1] } : { season, salary: v }; });
const rate = { intercept: 5_000_000, perPoint: 12_000, min: 1_300_000, max: 58_000_000 };
const cap = { softCap: 165_000_000, luxuryTax: 200_000_000, apron1: 209_000_000, apron2: 222_000_000 };

const star: PlanContract = { name: "Star", fantraxId: "s", unit: "active", kind: "rookie-scale", keeper: true, call: "keeper", years: years([10e6, 11e6, [12e6, "team-option"], [20e6, "qualifying-offer"], null]), values: [1500, 1500, 1600, 1700, 1700], after: { season: "2029-30", status: "RFA", qo: 20e6 } };
const vet: PlanContract = { name: "Vet", fantraxId: "v", unit: "active", kind: "standard", keeper: false, call: "sell-by-deadline", years: years([30e6, [30e6, "cap-hold"], null, null, null]), values: [1200, 900, 700, 500, 400], after: { season: "2027-28", status: "UFA", hold: 30e6 } };
const cheap: PlanContract = { name: "Cheap", fantraxId: "c", unit: "active", kind: "second-round", keeper: false, call: "develop", years: years([2e6, 2.25e6, [2.75e6, "team-option"], [3.5e6, "qualifying-offer"], null]), values: [500, 600, 650, 700, 700], after: { season: "2029-30", status: "RFA", qo: 3.5e6 } };
const pricey: PlanContract = { name: "Pricey", fantraxId: "p", unit: "active", kind: "standard", keeper: false, call: "sell-high", years: years([25e6, 26e6, [26e6, "cap-hold"], null, null]), values: [700, 650, 600, 550, 500], after: { season: "2028-29", status: "UFA", hold: 26e6 } };

function input(over: Partial<DynastyPlanInput> = {}): DynastyPlanInput {
  const flat = (v: number) => [v, v, v, v, v];
  const others = Array.from({ length: 14 }, (_, k) => ({ teamId: `t${k}`, name: `Team ${k}`, players: Array.from({ length: 8 }, (_, j) => ({ id: `t${k}p${j}`, name: `P${j}`, values: flat(2200 - 50 * j - 20 * k) })), picks: [{ year: 2028, round: 1 as const, from: `T${k}`, values: [0, 0, 300, 400, 500] }] }));
  return {
    date: "2026-12-07",
    currentSeason: 2027,
    competeSeason: 2030,
    myTeamId: "me",
    teams: [
      { teamId: "me", name: "Hawks", players: [star, vet, cheap, pricey].map((c) => ({ id: c.fantraxId!, name: c.name, values: c.values! })), picks: [{ year: 2027, round: 1, from: "ATL", values: [0, 600, 700, 800, 900], salary: 8e6 }, { year: 2031, round: 1, from: "LAL", values: [0, 0, 0, 0, 0], salary: 5e6 }] },
      ...others,
    ],
    contracts: [star, vet, cheap, pricey],
    cap,
    rate,
    starterValue: 750,
    untouchable: ["Star"],
    ...over,
  };
}

describe("phases", () => {
  it("runs tank, build, consolidate, compete to Kyle's compete season", () => {
    expect([2027, 2028, 2029, 2030, 2031].map((y) => phaseOf(y, 2027, 2030))).toEqual(["tank", "build", "consolidate", "compete", "compete"]);
    // A compete season two years out: no build season is the current one.
    expect(phaseOf(2027, 2027, 2029)).toBe("tank");
  });
});

describe("Bird rights", () => {
  it("keeps a keeper and a cheap RFA worth his QO, sells this season's vet, renounces an overpaid hold", () => {
    expect(keepsRights(star, rate, 2027)).toBe(true);
    expect(keepsRights(cheap, rate, 2027)).toBe(true);
    expect(keepsRights(vet, rate, 2027)).toBe(false);
    expect(keepsRights(pricey, rate, 2027)).toBe(false);
    // Without a going rate only keepers are kept.
    expect(keepsRights(cheap, undefined, 2027)).toBe(false);
    const plan = dynastyPlan(input());
    const call = Object.fromEntries(plan.bird.map((b) => [b.name, b.call]));
    expect(call).toEqual({ Vet: "sell", Pricey: "renounce", Star: "qualify", Cheap: "qualify" });
    // Sorted by the summer they are decided.
    expect(plan.bird.map((b) => b.season)).toEqual(["2027-28", "2028-29", "2029-30", "2029-30"]);
  });
});

describe("cap by season", () => {
  it("counts deals and options, leaves holds and QOs out, adds the picks' rookie salaries for four seasons", () => {
    const plan = dynastyPlan(input());
    const s = Object.fromEntries(plan.seasons.map((x) => [x.season, x]));
    expect(s["2026-27"]!.payroll).toBeUndefined();
    // 2027-28: Star 11M + Cheap 2.25M + Pricey 26M + the 2027 first 8M (Vet's hold is out).
    expect(s["2027-28"]!.payroll).toBe(11e6 + 2.25e6 + 26e6 + 8e6);
    // 2028-29: Star's option 12M + Cheap's option 2.75M + the first 8M (Pricey's hold is out).
    expect(s["2028-29"]!.payroll).toBe(12e6 + 2.75e6 + 8e6);
    // 2029-30: Star and Cheap kept past their deals at their worth at the going rate; the first's third season.
    expect(s["2029-30"]!.payroll).toBe(5e6 + 12_000 * 1700 + 5e6 + 12_000 * 700 + 8e6);
    expect(s["2027-28"]!.room!.flat).toBe(cap.softCap - s["2027-28"]!.payroll!);
    expect(s["2028-29"]!.room!.grown).toBeGreaterThan(s["2028-29"]!.room!.flat);
    // The room is spent on starters at the going rate: room / price(750) × 750.
    expect(s["2027-28"]!.roomPoints).toBe(Math.round((s["2027-28"]!.room!.flat / (5e6 + 12_000 * 750)) * 750));
    expect(s["2027-28"]!.leaving).toEqual(["Pricey"]);
    expect(s["2026-27"]!.leaving).toEqual(["Vet"]);
  });
});

describe("the flip", () => {
  it("is behind when the compete season stays under the line, on track or ahead when it reaches it", () => {
    const behind = dynastyPlan(input());
    const c = behind.seasons.find((x) => x.season === "2029-30")!;
    expect(c.reach).toBeLessThan(c.line);
    expect(behind.flip.status).toBe("behind");
    expect(behind.flip.short).toBe(c.line - c.reach);
    expect(behind.flip.firstsToClose).toBeGreaterThan(0);
    // A huge young core reaches the line from next season: ahead.
    const big = input();
    big.teams[0]!.players.push(...Array.from({ length: 6 }, (_, j) => ({ id: `y${j}`, name: `Young ${j}`, values: [0, 2500, 2500, 2500, 2500] })));
    const ahead = dynastyPlan(big);
    expect(ahead.flip.status).toBe("ahead");
    expect(ahead.flip.reached).toBe("2027-28");
    expect(ahead.headline).toContain("ahead");
  });

  it("counts a Hawks player only while under contract or kept (Pricey leaves after 2027-28)", () => {
    const withPricey = dynastyPlan(input());
    const noPricey = input();
    noPricey.contracts = noPricey.contracts.filter((c) => c.name !== "Pricey");
    noPricey.teams[0]!.players = noPricey.teams[0]!.players.filter((p) => p.id !== "p");
    const without = dynastyPlan(noPricey);
    const s = (p: typeof withPricey, season: string) => p.seasons.find((x) => x.season === season)!.strength;
    expect(s(withPricey, "2027-28")).toBeGreaterThan(s(without, "2027-28"));
    expect(s(withPricey, "2028-29")).toBe(s(without, "2028-29"));
    expect(s(withPricey, "2029-30")).toBe(s(without, "2029-30"));
  });
});

describe("picks and the core", () => {
  it("drafts the near picks and trades the far ones, with Peterson-style untouchables first", () => {
    const plan = dynastyPlan(input());
    expect(plan.picks.map((p) => [p.year, p.role])).toEqual([[2027, "draft"], [2031, "currency"]]);
    expect(plan.core[0]).toMatchObject({ name: "Star", untouchable: true, through: "2028-29" });
  });

  it("marks an untouchable whose contract carries another spelling of his name (audit H-17)", () => {
    // The contracts board has "Vét Jr."; the list has "Vet". A raw compare silently stopped marking him.
    const suffixed = { ...vet, name: "Vét Jr." };
    const plan = dynastyPlan(input({ contracts: [star, suffixed, cheap, pricey], untouchable: ["Vet"] }));
    expect(plan.core.find((c) => c.name === "Vét Jr.")).toMatchObject({ untouchable: true });
    expect(plan.core.find((c) => c.name === "Star")).toMatchObject({ untouchable: false });
    expect(plan.core[0]!.name).toBe("Vét Jr.");
  });
});

describe("the log", () => {
  it("records what a move changed and keeps the older entries", () => {
    const first = dynastyPlan(input());
    expect(first.log).toEqual([]);
    const traded = input({ previous: first, date: "2026-12-08" });
    traded.teams[0]!.picks.push({ year: 2028, round: 1, from: "MIN", values: [0, 0, 500, 600, 700], salary: 6e6 });
    const second = dynastyPlan(traded);
    expect(second.log[0]!.at).toBe("2026-12-08");
    expect(second.log[0]!.lines).toContain("Picks in: 2028 MIN 1st.");
    const third = dynastyPlan({ ...traded, previous: second, date: "2026-12-09" });
    expect(third.log).toHaveLength(1);
    expect(planChanges(second, third)).toEqual([]);
  });
});
