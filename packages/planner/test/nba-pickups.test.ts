/**
 * The Hawks' pickups (Kyle, Dec 7 2026: "picks up and drops players within your rules, which while tanking means young
 * upside, not wins"). The cases are the night of Dec 6 2026: 14 of 15 on the main roster, payroll $202.58M, apron #1
 * $6.44M above it, Julian Phillips (23, 219 NBA games, 353 projected in 2029-30) in FODS's pool.
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_PICKUP_POLICY, type PickupCandidate, type PickupPlanInput, type PickupRoster, type PlannedOffer, pickupPlanPush, pickupRefusal, planPickups } from "../src";
import { withoutProtectedDrops } from "../src/nba/pickups";

const NOW = new Date("2026-12-07T06:00:00Z");
const phillips: PickupCandidate = { name: "Julian Phillips", fantraxId: "06cdf", age: 23, nbaTeam: "HOU", competeValue: 353, perGame: 6.7, wouldStart: false, windowGain: 1.25, gleagueRoute: "no", fods: { id: "90cbfabf-06e5-458b-a804-41c2210c1715", status: "UFA" } };
const roster: PickupRoster = {
  main: { used: 14, max: 15 },
  payroll: 202_578_270,
  apron1: 209_015_000,
  taxLine: 200_428_000,
  feePerMillion: 3.3,
  players: [
    { name: "Darryn Peterson", competeValue: 1_200, keeper: true, salary: 10_000_000, owed: 40_000_000 },
    { name: "Bench Guy", competeValue: 120, salary: 2_000_000, owed: 1_200_000 },
    { name: "Pricey Vet", competeValue: 90, salary: 20_000_000, owed: 20_000_000 },
  ],
};
const input = (over: Partial<PickupPlanInput> = {}): PickupPlanInput => ({
  candidates: [phillips],
  roster,
  policy: DEFAULT_PICKUP_POLICY,
  now: NOW,
  untouchable: ["Darryn Peterson"],
  pending: new Set(),
  openOffers: 0,
  sentThisWeek: 0,
  ...over,
});

describe("pickupRefusal", () => {
  it("takes a young player past the G-League line who is in FODS's pool and would not start", () => {
    expect(pickupRefusal(phillips, DEFAULT_PICKUP_POLICY)).toBeUndefined();
  });

  it("leaves G-League eligible players to the G-League plan, and refuses the rest by Kyle's rules", () => {
    const p = DEFAULT_PICKUP_POLICY;
    expect(pickupRefusal({ ...phillips, gleagueRoute: "check" }, p)).toMatch(/G-League plan/);
    expect(pickupRefusal({ ...phillips, fods: undefined }, p)).toMatch(/not in FODS's free-agent pool/);
    expect(pickupRefusal({ ...phillips, fods: { id: "x", status: "RFA" } }, p)).toMatch(/restricted/);
    expect(pickupRefusal({ ...phillips, age: 31 }, p)).toMatch(/over 25/);
    expect(pickupRefusal({ ...phillips, wouldStart: true }, p)).toMatch(/wins while tanking/);
    expect(pickupRefusal({ ...phillips, wouldStart: true }, { ...p, tank: false })).toBeUndefined();
    expect(pickupRefusal({ ...phillips, competeValue: 200 }, p)).toMatch(/under 300/);
    expect(pickupRefusal(phillips, { ...p, exclude: ["julian phillips"] })).toMatch(/exclude/);
  });
});

describe("planPickups", () => {
  it("offers the minimum to the best young pickup for the open spot, under apron #1", () => {
    const plan = planPickups(input({ candidates: [{ ...phillips, competeValue: 200, name: "Low" }, phillips, { ...phillips, name: "Vet", age: 31, competeValue: 500 }] }));
    expect(plan.offers.map((o) => [o.player, o.years, o.finalYearOption, o.maxSalary])).toEqual([["Julian Phillips", 2, "team", 3_500_000]]);
    expect(plan.offers[0]!.payrollAfterMax).toBe(206_078_270);
    expect(plan.offers[0]!.why).toMatch(/over the tax line/);
    expect(plan.passed.map((p) => p.player)).toEqual(["Vet", "Low"]);
  });

  it("one offer at a time, two a week, and none for a player already pending", () => {
    expect(planPickups(input({ openOffers: 1 })).offers).toEqual([]);
    expect(planPickups(input({ sentThisWeek: 2 })).offers).toEqual([]);
    expect(planPickups(input({ pending: new Set(["julianphillips"]) })).offers).toEqual([]);
  });

  it("never crosses apron #1 at the cap's worst case", () => {
    const plan = planPickups(input({ roster: { ...roster, payroll: 206_000_000 } }));
    expect(plan.offers).toEqual([]);
    expect(plan.notes.join(" ")).toMatch(/over apron #1/);
  });

  it("a full roster: no offer and no drop (Kyle, Dec 7 2026: \"drop the waiver part\")", () => {
    const plan = planPickups(input({ roster: { ...roster, main: { used: 15, max: 15 } } }));
    expect(plan.offers).toEqual([]);
    expect("waives" in plan).toBe(false);
    expect(plan.notes.join(" ")).toMatch(/never drops anyone/);
  });

  it("the push says what Kyle approves", () => {
    const push = pickupPlanPush(planPickups(input()), true);
    expect(push?.title).toBe("Hawks pickups: 1 offer to approve");
    expect(push?.body).toMatch(/Offer Julian Phillips the minimum \(2 yrs\)/);
    expect(pickupPlanPush(planPickups(input({ openOffers: 1 })), true)).toBeUndefined();
  });
});

describe("the untouchables (audit H-18)", () => {
  it("no plan drops anyone today, and an offer that would drop a listed player is taken out", () => {
    const plan = planPickups(input());
    expect(plan.offers.length).toBeGreaterThan(0);
    expect(plan.offers.every((o) => o.drop === undefined)).toBe(true);
    // If drops are ever added back, the guard is already in the plan's path: any spelling of a listed name is refused.
    const offer = plan.offers[0]!;
    const withDrop = (drop: string): PlannedOffer => ({ ...offer, drop });
    for (const name of ["Darryn Peterson", "D. Peterson", "Darryn Peterson Jr."]) {
      const g = withoutProtectedDrops([withDrop(name)], ["Darryn Peterson"]);
      expect(g.offers, name).toEqual([]);
      expect(g.refused).toEqual([`An offer to ${offer.player} would drop ${name}, who is untouchable: not made.`]);
    }
    expect(withoutProtectedDrops([withDrop("Bench Guy"), offer], ["Darryn Peterson"])).toEqual({ offers: [withDrop("Bench Guy"), offer], refused: [] });
  });
});
