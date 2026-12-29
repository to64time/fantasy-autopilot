/**
 * The fee after a trade (Kyle, Dec 3 2026: "Fee after a trade", "Trade + FODS", "Push + 12h-left nudge") on the real
 * reads: FODS's My Team of Tue Dec 1 and Wed Dec 2 2026 (11:39 PM PST each) and Kyle's two trades of Wed Dec 2 (Poole to
 * Indiana for Ayton, 7:48 PM; Jackson to New Orleans for Simmons + Keon Johnson, 11:00 PM), salaries from FODS's League
 * Index of Wed Dec 2. The chain from the Dec 1 read lands exactly on FODS's own count after both, $201,578,270.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { requireRuleset } from "@fa/rules";
import { describe, expect, it } from "vitest";
import { type FeeRead, type FeeTrade, FEE_NUDGE_MS, feeDuePush, feePaid, feeTodo, fodsPayroll, fodsRise, tradeFees } from "../src/nba";

const root = join(__dirname, "../../../");
const cap = requireRuleset(JSON.parse(readFileSync(join(root, "leagues/hawks/ruleset.v1.json"), "utf8"))).cap!;

const ATL = "ey8ec4urmo1jpsti";
const IND = "ind00000000000aa";
const NOP = "r0rf6p3bmo1jpstj";
const BOS = "n506h542mo1jpstj";

/** FODS's reads: Dec 1 11:39 PM PST (before both trades) and Dec 2 11:39 PM PST (after them), Paid Up To the soft cap. */
const dec1: FeeRead = { at: "2026-12-02T07:39:20.523Z", payroll: 199_446_757, paidUpTo: 164_961_000, needBilling: true };
const dec2: FeeRead = { at: "2026-12-03T07:39:20.325Z", payroll: 201_578_270, paidUpTo: 164_961_000, needBilling: true };

const poole: FeeTrade = {
  postId: "p-poole",
  at: "2026-12-03T03:48:24.991Z",
  line: "Atlanta Hawks send Jordan Poole to Indiana Pacers for Deandre Ayton, 2031 2nd (IND), 2032 2nd (IND)",
  teams: [
    { teamId: ATL, name: "Atlanta Hawks", sent: ["Jordan Poole"] },
    { teamId: IND, name: "Indiana Pacers", sent: ["Deandre Ayton"] },
  ],
};
const jackson: FeeTrade = {
  postId: "p-jackson",
  at: "2026-12-03T07:00:09.815Z",
  line: "Atlanta Hawks send Isaiah Jackson to New Orleans Pelicans for Keon Johnson, Ben Simmons, 2031 2nd (NO), 2033 2nd (NO)",
  teams: [
    { teamId: ATL, name: "Atlanta Hawks", sent: ["Isaiah Jackson"] },
    { teamId: NOP, name: "New Orleans Pelicans", sent: ["Keon Johnson", "Ben Simmons"] },
  ],
};
const lebron: FeeTrade = {
  postId: "p-lebron",
  at: "2026-12-02T22:30:57.056Z",
  line: "Miami Heat send LeBron James to Los Angeles Lakers for Aaron Nesmith",
  teams: [
    { teamId: "mia0000000000000", name: "Miami Heat", sent: ["LeBron James"] },
    { teamId: "lal0000000000000", name: "Los Angeles Lakers", sent: ["Aaron Nesmith"] },
  ],
};

/** FODS's League Index of Wed Dec 2 2026 (this season's salaries). */
const SALARY: Record<string, number | null> = {
  "Jordan Poole": 30_009_187,
  "Deandre Ayton": 30_000_000,
  "Isaiah Jackson": 15_250_000,
  "Keon Johnson": 12_000_000,
  "Ben Simmons": 5_390_700,
  "Matisse Thybulle": 9_000_000,
  "Lonzo Ball": 10_000_000,
  "Two Way Guy": null,
};
const salaryOf = (name: string) => SALARY[name];

describe("FODS's count of the payroll", () => {
  it("is the luxury-tax line less FODS's space to it, not the active unit's total", () => {
    // Wed Dec 2 2026, 11:39 PM PST: space -$1,150,270 to the tax line; the unit's total read $204,908,100.
    expect(fodsPayroll({ payroll: 204_908_100, space: { softCap: -36_617_270, luxuryTax: -1_150_270, apron1: 7_436_730, apron2: 20_107_730 } }, cap)).toBe(201_578_270);
    expect(fodsPayroll({ payroll: 199_446_757, space: { apron1: 9_568_243 } }, cap)).toBe(199_446_757);
    expect(fodsPayroll({ payroll: 123 }, cap)).toBe(123);
    expect(fodsPayroll({}, cap)).toBeUndefined();
  });
});

describe("tradeFees", () => {
  const dues = tradeFees({ trades: [lebron, jackson, poole], myTeamId: ATL, cap, reads: [dec2, dec1], salaryOf });

  it("takes Kyle's trades only, oldest first, chained from the read before them", () => {
    expect(dues.map((d) => d.key)).toEqual(["trade:p-poole", "trade:p-jackson"]);
    const [p, j] = dues;
    expect(p!.payrollBefore).toBe(199_446_757);
    expect(p!.payrollAfter).toBe(199_437_570);
    expect(p!.feeAdded).toBeLessThanOrEqual(0);
    // Jackson starts from the Dec 1 read plus the Poole trade, and ends on FODS's own count after both.
    expect(j!.payrollBefore).toBe(199_437_570);
    expect(j!.payrollAfter).toBe(dec2.payroll);
    expect(j!.basis).toMatch(/and your trades since/);
  });

  it("gives the fee it adds per tier, what FODS shows unpaid and the 48-hour deadline", () => {
    const j = dues[1]!;
    // $990,430 at $1.93 and $1,150,270 at $3.30 per $1M.
    expect(j.feeAdded).toBeCloseTo(5.71, 2);
    expect(j.unpaid).toBeCloseTo(47.45, 2);
    expect(j.paidUpTo).toBe(164_961_000);
    expect(j.deadline).toBe("2026-12-05T07:00:09.815Z");
    expect(j.partners).toEqual(["New Orleans Pelicans"]);
    expect(j.out).toEqual([{ name: "Isaiah Jackson", salary: 15_250_000 }]);
    expect(j.in.map((x) => x.salary)).toEqual([12_000_000, 5_390_700]);
  });

  it("counts a player FODS does not show as $0 and names him; a G-League contract counts nothing", () => {
    const boston: FeeTrade = { postId: "p-bos", at: "2026-12-04T05:00:00.000Z", line: "Atlanta Hawks send Matisse Thybulle to Boston Celtics for Lonzo Ball, Nobody Known, Two Way Guy", teams: [{ teamId: ATL, name: "Atlanta Hawks", sent: ["Matisse Thybulle"] }, { teamId: BOS, name: "Boston Celtics", sent: ["Lonzo Ball", "Nobody Known", "Two Way Guy"] }] };
    const [b] = tradeFees({ trades: [boston], myTeamId: ATL, cap, reads: [dec1, dec2], salaryOf });
    expect(b!.payrollAfter).toBe(202_578_270);
    expect(b!.feeAdded).toBeCloseTo(3.3, 2);
    expect(b!.unpaid).toBeCloseTo(50.75, 2);
    expect(b!.unknown).toEqual(["Nobody Known"]);
    expect(b!.in.find((x) => x.name === "Two Way Guy")).toEqual({ name: "Two Way Guy", salary: 0, gLeague: true });
    const push = feeDuePush(b!);
    expect(push.title).toBe("Hawks: about $3.30 more in league fees after the Boston trade, pay by Sat, Dec 5, 9:00 PM PST");
    expect(push.body).toContain("Not on FODS: Nobody Known, counted as $0");
    expect(push.body).toContain("FODS shows paid up to $164.961M: about $50.75 unpaid in all.");
    expect(push.body).toContain("CBA Pg. 6 (B)");
    expect(push.path).toBe("/l/hawks/cap");
  });

  it("leaves out a trade with no FODS read before it", () => {
    expect(tradeFees({ trades: [poole], myTeamId: ATL, cap, reads: [dec2], salaryOf })).toEqual([]);
  });
});

describe("fodsRise", () => {
  const later: FeeRead = { at: "2026-12-04T07:39:00.000Z", payroll: 203_000_000, paidUpTo: 164_961_000, needBilling: true };

  it("is a fee owed when FODS shows the payroll up with no trade of Kyle's between the reads, with no deadline", () => {
    const r = fodsRise({ prev: dec2, next: later, cap, trades: [lebron, jackson], myTeamId: ATL })!;
    expect(r.key).toBe(`fods:${later.at}`);
    expect(r.feeAdded).toBeCloseTo(((203_000_000 - 201_578_270) / 1e6) * 3.3, 2);
    expect(r.deadline).toBeUndefined();
    expect(feeDuePush(r).body).toContain("no time is written");
  });

  it("is nothing when a trade of Kyle's falls between the reads (its own reminder covers it), or the payroll fell", () => {
    expect(fodsRise({ prev: dec1, next: dec2, cap, trades: [poole, jackson], myTeamId: ATL })).toBeUndefined();
    expect(fodsRise({ prev: dec2, next: dec1, cap, trades: [] })).toBeUndefined();
    // Under the soft cap: no fee either way.
    expect(fodsRise({ prev: { at: dec1.at, payroll: 150_000_000 }, next: { at: dec2.at, payroll: 160_000_000 }, cap, trades: [] })).toBeUndefined();
  });
});

describe("feePaid", () => {
  const due = tradeFees({ trades: [poole, jackson], myTeamId: ATL, cap, reads: [dec1, dec2], salaryOf })[1]!;
  const after = (r: Partial<FeeRead>): FeeRead => ({ at: "2026-12-04T07:39:00.000Z", payroll: dec2.payroll, ...r });

  it("is FODS's Need Billing NO or Paid Up To covering the payroll after, on a read after the fee came due", () => {
    expect(feePaid(due, after({ needBilling: false }), cap)).toBe(true);
    expect(feePaid(due, after({ paidUpTo: 201_578_270, needBilling: true }), cap)).toBe(true);
    expect(feePaid(due, after({ paidUpTo: 164_961_000, needBilling: true }), cap)).toBe(false);
    // The read of the same night, before the trade's fee was owed, says nothing about it.
    expect(feePaid(due, { ...dec1, needBilling: false }, cap)).toBe(false);
  });

  it("Need Billing NO on a later read that does not show the trade yet is not paid (audit BUG-065)", () => {
    // FODS read after the feed post but before it recorded the trade: the old payroll, paid up to it.
    const lagging = after({ payroll: due.payrollBefore, paidUpTo: due.payrollBefore, needBilling: false });
    expect(due.payrollAfter).toBeGreaterThan(due.payrollBefore);
    expect(feePaid(due, lagging, cap)).toBe(false);
    // The read that shows the trade's payroll (a little off is fine) and Need Billing NO: paid.
    expect(feePaid(due, after({ payroll: due.payrollAfter - 10_000, needBilling: false }), cap)).toBe(true);
    // The audit's repro: a $5.55M rise, FODS still at the old payroll.
    expect(feePaid({ at: "2027-01-05T18:00:00Z", payrollBefore: 199_446_757, payrollAfter: 205e6 }, { at: "2027-01-05T19:00:00Z", payroll: 199_446_757, paidUpTo: 199_446_757, needBilling: false }, cap)).toBe(false);
  });
});

describe("the to-do and the pushes", () => {
  const due = tradeFees({ trades: [poole, jackson], myTeamId: ATL, cap, reads: [dec1, dec2], salaryOf })[1]!;

  it("says what to pay, by when, and what FODS shows unpaid in all", () => {
    const t = feeTodo(due);
    expect(t.summary).toBe("Pay about $5.71 in league fees for the New Orleans trade by Fri, Dec 4, 11:00 PM PST");
    expect(t.todo).toContain("then tap Done");
    expect(t.todo).toContain("FODS shows about $47.45 unpaid in all.");
  });

  it("pushes the fee once and nudges 12 hours before the deadline", () => {
    const first = feeDuePush(due);
    expect(first.title).toBe("Hawks: about $5.71 more in league fees after the New Orleans trade, pay by Fri, Dec 4, 11:00 PM PST");
    expect(first.body.split("\n")[1]).toBe(
      "Payroll $199.438M → $201.578M (Isaiah Jackson $15.25M out; Keon Johnson $12M, Ben Simmons $5.391M in): the fee goes from $41.74 to $47.45, about $5.71 more (from FODS's salary read of Tue, Dec 1, 11:39 PM PST and your trades since).",
    );
    expect(feeDuePush(due, { nudge: true }).title).toBe("Hawks: about 12 hours left to pay the fee for the New Orleans trade");
    expect(FEE_NUDGE_MS).toBe(12 * 3_600_000);
  });
});
