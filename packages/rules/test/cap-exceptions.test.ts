/**
 * The trade rules added Dec 5 2026 (Kyle: "Missing trade rules"): the full mid-level as a trade exception with the CBA's
 * own Simultaneous Trades example (Pg. 9), the DPE (Pg. 10), G-League cash (Pg. 6), sign-and-trades with their apron
 * limits and the Deni Avdija rule (Pg. 5-6), and the 48-hour reversal note (Pg. 6).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type CapContract, type CapTradeSide, checkTradeSalary, requireRuleset } from "../src/index";

const root = new URL("../../../", import.meta.url);
const rs = requireRuleset(JSON.parse(readFileSync(new URL("leagues/hawks/ruleset.v1.json", root), "utf8")));
const M = 1_000_000;
const c = (name: string, millions: number, extra: Partial<CapContract> = {}): CapContract => ({ id: name, name, salary: Math.round(millions * M), ...extra });
const side = (team: string, payrollM: number, gives: CapContract[], extra: Partial<CapTradeSide> = {}): CapTradeSide => ({ team, payroll: Math.round(payrollM * M), gives, ...extra });
const check = (a: CapTradeSide, b: CapTradeSide, date = "2026-12-10") => checkTradeSalary(rs, { date, a, b });
const pick = { year: 2029, round: 2 as const, from: "AAA" };
const notes = (r: ReturnType<typeof check>) => r.findings.filter((f) => f.level === "note").map((f) => f.text);

describe("the cap block's new rules, each with its page", () => {
  it("reads the mid-level, the DPE, G-League cash, sign-and-trades and the reversal", () => {
    const cap = rs.cap!;
    expect(cap.mleTradeException?.value).toEqual({ underTaxOnly: true, parse: true });
    expect(cap.mleTradeException?.source.locator).toMatch(/^Pg\. 9/);
    expect(cap.mleAmount?.value).toBe(15_044_000);
    // 9.12% of the soft cap, the real NBA's share for the non-taxpayer mid-level, to the dollar.
    expect(Math.floor((cap.bands.softCap * 0.0912) / 1000) * 1000).toBe(cap.mleAmount!.value);
    expect(cap.dpe?.value.share).toBe(0.5);
    expect(cap.gLeagueCashMin?.value).toBe(1000);
    expect(cap.signAndTrade?.source.locator).toMatch(/^Pg\. 5-6/);
    expect(cap.reversal?.value.hours).toBe(48);
  });
});

describe("the full mid-level as a trade exception (Pg. 9; Kyle: \"Legal if MLE unused\")", () => {
  it("takes a player without matching for a team under the tax, on a named condition when its MLE is not read", () => {
    const a = side("Sellers", 190, [c("X", 12)]);
    const b = side("Buyers", 180, [], { givesPicks: [pick] });
    expect(check(a, b).sides[1].verdict).toBe("illegal");
    const r = check(a, { ...b, mle: { unused: 15_044_000, known: false } });
    expect(r.sides[1].verdict).toBe("legal");
    expect(r.sides[1].exception).toEqual({ kind: "mle", amount: 12 * M, players: ["X"], known: false });
    expect(r.sides[1].rule).toContain("X ($12M) under its mid-level as a trade exception (if $12M of it is unused), no salary matched");
    expect(notes(r).some((t) => t.startsWith("Buyers: legal if its mid-level has at least $12M unused") && t.includes("the full MLE is $15.044M"))).toBe(true);
    // The condition is marked as one, so a pitch carries it on (audit D-16).
    expect(r.findings.filter((f) => f.condition).map((f) => f.team)).toEqual(["Buyers"]);
    // Read and too small: illegal.
    expect(check(a, { ...b, mle: { unused: 10 * M, known: true } }).sides[1].verdict).toBe("illegal");
    // Read and big enough: legal, no condition.
    const known = check(a, { ...b, mle: { unused: 15_044_000, known: true } });
    expect(known.sides[1].verdict).toBe("legal");
    expect(notes(known).some((t) => t.startsWith("Buyers takes X under its mid-level"))).toBe(true);
    expect(known.findings.some((f) => f.condition)).toBe(false);
  });

  it("only under the luxury tax line, judged on the payroll after the trade", () => {
    // $195M + $12M = $207M: in the tax, so no full mid-level (a taxpayer has the TPMLE, never a trade exception).
    const r = check(side("Sellers", 190, [c("X", 12)]), side("Buyers", 195, [], { givesPicks: [pick], mle: { unused: 15 * M, known: false } }));
    expect(r.sides[1].verdict).toBe("illegal");
    expect(r.sides[1].exception).toBeUndefined();
  });

  it("parses the CBA's Simultaneous Trades example: A matches C, B goes under the mid-level", () => {
    // Pg. 9: "Assume both teams are below the luxury tax, and that the value of the mid-level is $14.1M".
    const teamA = side("Team A", 190, [c("Player A", 20), c("Player B", 14)]);
    const teamB = side("Team B", 175, [c("Player C", 20)], { mle: { unused: 14.1 * M, known: true } });
    const r = check(teamA, teamB);
    expect(r.sides[1].verdict).toBe("legal");
    expect(r.sides[1].exception).toMatchObject({ kind: "mle", amount: 14 * M, players: ["Player B"] });
    expect(r.sides[1].rule).toMatch(/^parsed in two \(Pg\. 9 Simultaneous Trades\): Player A matched by outgoing salary/);
    // Less unused than Player B's salary: no split works.
    expect(check(teamA, { ...teamB, mle: { unused: 13 * M, known: true } }).sides[1].verdict).toBe("illegal");
  });

  it("never adds a player's salary to the exception to reach a bigger contract", () => {
    // $12M out allows $15.1M; the $15.04M mid-level cannot be stacked on it for one $30M player.
    const r = check(side("Sellers", 190, [c("Star", 30)]), side("Buyers", 170, [c("Filler", 12)], { mle: { unused: 15_044_000, known: true } }));
    expect(r.sides[1].verdict).toBe("illegal");
  });
});

describe("the Disabled Player Exception (Pg. 10)", () => {
  const dpe = { amount: 2_695_350, player: "Ben Simmons" };
  const seller = (x: CapContract) => side("Sellers", 150, [x]);
  it("takes one expiring contract below it, at any payroll, alone", () => {
    const r = check(seller(c("Vet", 2.5, { through: "2026-27" })), side("Hawks", 202.5, [], { givesPicks: [pick], dpe }));
    expect(r.sides[1].verdict).toBe("legal");
    expect(r.sides[1].exception).toEqual({ kind: "dpe", amount: 2.5 * M, players: ["Vet"], known: true });
    expect(r.sides[1].rule).toContain("Vet ($2.5M) under the DPE for Ben Simmons ($2.695M)");
  });

  it("not a contract at or above it, not one that runs past this season, unclear when its end is unknown", () => {
    const hawks = side("Hawks", 202.5, [], { givesPicks: [pick], dpe });
    expect(check(seller(c("Big", 2.8, { through: "2026-27" })), hawks).sides[1].verdict).toBe("illegal");
    expect(check(seller(c("Long", 2.5, { through: "2027-28" })), hawks).sides[1].verdict).toBe("illegal");
    const unknown = check(seller(c("Who", 2.5)), hawks);
    expect(unknown.sides[1].verdict).toBe("unclear");
    expect(unknown.sides[1].rule).toContain("his contract's end is not known");
  });

  it("with other players matched by outgoing salary: unclear (the parsing is written for the mid-level)", () => {
    const r = check(side("Sellers", 150, [c("Vet", 2.5, { through: "2026-27" }), c("Other", 8)]), side("Hawks", 202.5, [c("Out", 8)], { dpe }));
    expect(r.sides[1].verdict).toBe("unclear");
    expect(r.sides[1].rule).toContain("the CBA writes the parsing for the mid-level, not the DPE");
  });
});

describe("G-League cash (Pg. 6; Kyle, Dec 6 2026: no trade asset in this league)", () => {
  it("is illegal in any trade under the Hawks' ruleset, and never suggested", () => {
    expect(rs.cap!.gLeagueCashTradeable?.value).toBe(false);
    const r = check(side("Sellers", 150, [c("X", 5)]), side("Buyers", 140, [], { cash: 1000, cashBudget: 100_000 }));
    expect(r.verdict).toBe("illegal");
    expect(r.findings.some((f) => f.level === "illegal" && f.text === "Buyers sends $1,000 of G-League cash: G-League cash is no trade asset in this league")).toBe(true);
    expect(notes(check(side("Sellers", 150, [c("X", 5)]), side("Buyers", 140, []))).join(" ")).not.toMatch(/G-League cash/);
  });
});

describe("G-League cash as the CBA writes it (a ruleset without Kyle's override)", () => {
  const { gLeagueCashTradeable: _off, ...cbaCap } = rs.cap!;
  const cba = { ...rs, cap: cbaCap };
  const check = (a: CapTradeSide, b: CapTradeSide, date = "2026-12-10") => checkTradeSalary(cba, { date, a, b });
  it("at least $1k, within the budget when known, and moves no payroll", () => {
    const a = side("Sellers", 150, [c("X", 5)]);
    const low = check(a, side("Buyers", 140, [], { cash: 500 }));
    expect(low.verdict).toBe("illegal");
    expect(low.findings.some((f) => f.level === "illegal" && f.text === "Buyers sends $500 of G-League cash: at least $1,000")).toBe(true);
    const over = check(a, side("Buyers", 140, [], { cash: 200_000, cashBudget: 100_000 }));
    expect(over.findings.some((f) => f.level === "illegal" && f.text.includes("more than its $100,000 G-League budget"))).toBe(true);
    const ok = check(a, side("Buyers", 140, [], { cash: 1000, cashBudget: 100_000 }));
    expect(ok.verdict).toBe("legal");
    expect(ok.sides[1].payrollAfter).toBe(145 * M);
    expect(notes(ok)).toContain("Buyers sends $1,000 of G-League cash: a consideration that moves no payroll");
  });

  it("a side that sends nothing at all is told the CBA's way", () => {
    expect(notes(check(side("Sellers", 150, [c("X", 5)]), side("Buyers", 140, [])))).toContain("Buyers sends nothing: to take a contract without sending an asset, the CBA's way is at least $1,000 of G-League cash");
  });
});

describe("sign-and-trades (Pg. 5-6; Kyle: \"Checker + summer plan\")", () => {
  const kuz = c("Kyle Kuzma", 35, { signAndTrade: { salary: 20 * M } });
  it("matched on the new contract; the hold leaves the sender's books, the new salary joins the receiver's", () => {
    const r = check(side("Hawks", 210, [kuz]), side("Partner", 185, [c("Back", 16)]));
    expect(r.verdict).toBe("legal");
    expect(r.sides[0].matchOut).toBe(20 * M);
    expect(r.sides[1].matchIn).toBe(20 * M);
    expect(r.sides[0].payrollAfter).toBe((210 - 35 + 16) * M);
    expect(r.sides[1].payrollAfter).toBe((185 - 16 + 20) * M);
    expect(notes(r).some((t) => t.startsWith("Kyle Kuzma: a sign-and-trade, matched on his new contract ($20M in its first year); his $35M hold leaves Hawks's books"))).toBe(true);
  });

  it("the receiver must end below apron #1", () => {
    const r = check(side("Hawks", 210, [kuz]), side("Partner", 206, [c("Back", 16)]));
    expect(r.sides[1].verdict).toBe("illegal");
    expect(r.findings.some((f) => f.level === "illegal" && f.text.startsWith("Partner would end at $210M, over apron #1"))).toBe(true);
  });

  it("ending exactly at apron #1 is not over it (the Salary Bands table starts Tax Apron #1 a dollar above; audit BUG-010)", () => {
    const apron1 = rs.cap!.bands.apron1;
    const over = (r: ReturnType<typeof check>) => r.findings.some((f) => f.level === "illegal" && f.text.includes("over apron #1"));
    // The partner gives $16M back and takes Kuzma's $20M: it ends $4M up.
    const at = check(side("Hawks", 210, [kuz]), side("Partner", (apron1 - 4 * M) / M, [c("Back", 16)]));
    expect(at.sides[1].payrollAfter).toBe(apron1);
    expect(over(at)).toBe(false);
    const dollarOver = check(side("Hawks", 210, [kuz]), side("Partner", (apron1 - 4 * M + 1) / M, [c("Back", 16)]));
    expect(dollarOver.sides[1].payrollAfter).toBe(apron1 + 1);
    expect(over(dollarOver)).toBe(true);
  });

  it("a sender above apron #2 takes no salary back", () => {
    expect(check(side("Hawks", 225, [kuz]), side("Partner", 185, [c("Back", 16)])).sides[0].verdict).toBe("illegal");
    // Nothing back but a pick: the partner's room under the cap takes him.
    const r = check(side("Hawks", 225, [kuz]), side("Partner", 140, [], { givesPicks: [pick] }));
    expect(r.sides[0].verdict).toBe("legal");
    expect(r.sides[1].verdict).toBe("legal");
  });

  it("an RFA who signed with another team goes only to that team (the Deni Avdija rule)", () => {
    const rfa = c("Young RFA", 6, { signAndTrade: { salary: 18 * M, offerSheetFrom: "Utah Jazz" } });
    const r = check(side("Hawks", 190, [rfa]), side("Partner", 170, [c("Back", 15)]));
    expect(r.findings.some((f) => f.level === "illegal" && f.text === "Young RFA signed with Utah Jazz as an RFA: he can only be traded to them (the Deni Avdija rule)")).toBe(true);
    expect(check(side("Hawks", 190, [rfa]), side("Utah Jazz", 170, [c("Back", 15)])).verdict).toBe("legal");
  });

  it("the least to keep never offers part of a sign-and-trade's hold (Dec 5 2026: Kuzma at $20M, \"keep $14.186M\")", () => {
    // Chicago over the cap takes $20M for $10M out: illegal, and keeping is no way out for a sign-and-trade.
    const r = check(side("Hawks", 202.578, [kuz]), side("Chicago", 175.347, [c("Olynyk", 16.2, { signAndTrade: { salary: 10 * M } })]));
    expect(r.sides[1].verdict).toBe("illegal");
    const fits = (r.withholding ?? []).filter((f) => f.keeper === "Hawks");
    expect(fits.map((f) => f.reading)).toEqual(["reduced"]); // the commissioner's reading only (Dec 7 2026)
    for (const f of fits) {
      expect(f.amount).toBeUndefined();
      expect(f.why).toBe("Hawks sends no salary on its payroll to keep but by sign-and-trade (Kyle Kuzma: a new contract, not withheld here)");
    }
  });
});

describe("the 48-hour reversal (Pg. 6; Kyle: \"Note only\")", () => {
  it("is a note on every check, naming a fee the trade raises, never a verdict", () => {
    const r = check(side("Hawks", 199, [c("Out", 10)]), side("Partner", 180, [c("In", 12)]));
    expect(r.verdict).toBe("legal");
    const note = notes(r).find((t) => t.startsWith("Once both teams accept on Fantrax or WordPress the trade is final"))!;
    expect(note).toContain("within 48 hours if it puts a team over the roster limits");
    expect(note).toContain("or if it is deemed lopsided or detrimental to the integrity of the league");
    expect(note).toMatch(/Hawks's league fee rises about \$\d+\.\d\d: pay it within 48 hours/);
  });
});
