import { readFileSync } from "node:fs";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type CapContract, type CapTradeSide, type DraftPick, capBand, capSheet, checkTradeSalary, coversOneForMany, loadRuleset, money, pairsOneForOne, requireRuleset, stepienGaps, taxBill } from "../src/index";

const root = new URL("../../../", import.meta.url);
const raw = JSON.parse(readFileSync(new URL("leagues/hawks/ruleset.v1.json", root), "utf8"));
const rs = requireRuleset(raw);
const cap = rs.cap!;
const M = 1_000_000;
const c = (name: string, millions: number, extra: Partial<CapContract> = {}): CapContract => ({ id: name, name, salary: Math.round(millions * M), ...extra });
const side = (team: string, payrollM: number, gives: CapContract[], extra: Partial<CapTradeSide> = {}): CapTradeSide => ({ team, payroll: Math.round(payrollM * M), gives, ...extra });
const check = (a: CapTradeSide, b: CapTradeSide, date = "2026-12-01") => checkTradeSalary(rs, { date, a, b });
/** An earlier deadline from another source, as the ruleset held one until the commissioner answered (Fantrax's Dec 31). */
const fantraxDec31 = { date: "2026-12-31", provision: "trade-deadline", source: { source: "fantrax-rules", locator: "League settings: Trades", quote: "Trade Deadline Date: Thu Dec 31, 2026 8:59 PM PST" } };
const withDisputed = () => {
  const r = structuredClone(raw);
  r.trades.disputedEarlierDeadline = structuredClone(fantraxDec31);
  return r;
};

describe("the Hawks' cap block", () => {
  it("loads with every citation resolved and the new open points flagged", () => {
    const res = loadRuleset(raw);
    expect(res.ok).toBe(true);
    expect(res.issues.filter((i) => i.severity === "error")).toEqual([]);
    const open = res.issues.filter((i) => i.code === "unresolved-provision").flatMap((i) => i.ids ?? []);
    expect(open).toEqual(expect.arrayContaining(["tax-method", "g-league-salaries", "apron2-one-for-many", "trade-band-basis", "withheld-salary"]));
  });

  it("rejects bands that do not rise", () => {
    const bad = structuredClone(raw);
    bad.cap.bands.apron1 = bad.cap.bands.luxuryTax;
    expect(loadRuleset(bad).issues.map((i) => i.code)).toContain("cap-bands");
  });

  it("BUG-217: checks the rookie-option and disputed-deadline citations and the provision they name", () => {
    const options = structuredClone(raw);
    options.cap.rookieOptionsDue.source.source = "no-such-source";
    expect(loadRuleset(options)).toMatchObject({ ok: false, issues: expect.arrayContaining([expect.objectContaining({ code: "unknown-source", ids: ["cap.rookieOptionsDue"] })]) });
    const deadline = withDisputed();
    deadline.trades.disputedEarlierDeadline.source.source = "no-such-source";
    expect(loadRuleset(deadline)).toMatchObject({ ok: false, issues: expect.arrayContaining([expect.objectContaining({ code: "unknown-source", ids: ["trades.disputedEarlierDeadline"] })]) });
    const provision = withDisputed();
    provision.trades.disputedEarlierDeadline.provision = "no-such-provision";
    expect(loadRuleset(provision)).toMatchObject({ ok: false, issues: expect.arrayContaining([expect.objectContaining({ code: "unknown-provision", ids: ["no-such-provision"] })]) });
  });

  it("BUG-217: dates are YYYY-MM-DD, so they compare as dates", () => {
    for (const set of [
      (r: typeof raw) => { r.trades.deadline = "1/15/2027"; },
      (r: typeof raw) => { r.trades.disputedEarlierDeadline = { ...structuredClone(fantraxDec31), date: "2026-12-1" }; },
      (r: typeof raw) => { r.effective.fromDate = "Oct 20 2026"; },
    ]) {
      const bad = structuredClone(raw);
      set(bad);
      expect(loadRuleset(bad)).toMatchObject({ ok: false, issues: [expect.objectContaining({ code: "shape" })] });
    }
    // No deadline at all stays allowed.
    const none = structuredClone(raw);
    none.trades.deadline = null;
    delete none.trades.disputedEarlierDeadline;
    expect(loadRuleset(none).ok).toBe(true);
  });

  it("agrees with FODS's My Team space figures of Oct 20 (payroll 199,446,757)", () => {
    const s = capSheet(cap, 199_446_757);
    const room = Object.fromEntries(s.lines.map((l) => [l.id, l.room]));
    expect(room).toMatchObject({ softCap: -34_485_757, luxuryTax: 981_243, apron1: 9_568_243, apron2: 22_239_243 });
    expect(s.band).toBe("over-cap");
  });
});

describe("the league fee (Pg. 1)", () => {
  it("matches the CBA's example: $165.961M owes $0.28", () => {
    expect(taxBill(cap, 165_961_000).fee).toBe(0.28);
    expect(taxBill(cap, 164_961_000).fee).toBe(0);
  });

  it("charges each tier's rate on the part inside it", () => {
    // 10M at 0.28 + 10M at 1.10 + 14.485757M at 1.93
    expect(taxBill(cap, 199_446_757).fee).toBe(41.76);
    const t = taxBill(cap, 230_000_000);
    expect(t.tiers.map((x) => x.dollarsIn)).toEqual([10 * M, 10 * M, 15_467_000, 8_587_000, 12_671_000, 8_314_000]);
  });

  it("never falls as payroll rises", () => {
    fc.assert(fc.property(fc.integer({ min: 100 * M, max: 300 * M }), fc.integer({ min: 0, max: 50 * M }), (p, d) => taxBill(cap, p + d).fee >= taxBill(cap, p).fee));
  });
});

describe("bands", () => {
  it("puts each line's own payroll in the band below it", () => {
    expect(capBand(cap, 164_961_000)).toBe("under-cap");
    expect(capBand(cap, 164_961_001)).toBe("over-cap");
    expect(capBand(cap, 200_428_001)).toBe("tax");
    expect(capBand(cap, 209_015_001)).toBe("apron1");
    expect(capBand(cap, 221_686_001)).toBe("apron2");
    expect(capBand(cap, 140 * M)).toBe("below-floor");
  });
});

describe("salary matching, the CBA's worked examples", () => {
  it("Pg. 5: at $190M, $10M out takes back up to $12.6M", () => {
    expect(check(side("Me", 190, [c("A", 10)]), side("Them", 195, [c("B", 12.6)])).verdict).toBe("legal");
    const over = check(side("Me", 190, [c("A", 10)]), side("Them", 195, [c("B", 12.7)]));
    expect(over.verdict).toBe("illegal");
    expect(over.sides[0].allowedIn).toBe(12.6 * M);
    expect(over.findings.find((f) => f.level === "illegal")?.cite).toContain("Pg. 5");
  });

  it("Pg. 5: a $20M player needs at least $15.92M out", () => {
    expect(check(side("Me", 190, [c("A", 15.92)]), side("Them", 195, [c("B", 20)])).sides[0].verdict).toBe("legal");
    expect(check(side("Me", 190, [c("A", 15.9)]), side("Them", 195, [c("B", 20)])).sides[0].verdict).toBe("illegal");
  });

  it("Pg. 6 legal: a second-apron team sends $30M for $28M", () => {
    const r = check(side("Me", 230, [c("A", 30)]), side("Them", 150, [c("B", 28)]));
    expect(r.sides[0]).toMatchObject({ band: "apron2", verdict: "legal" });
  });

  it("Pg. 6 illegal: a second-apron team sends $16M + $14M for $30M", () => {
    const r = check(side("Me", 230, [c("A", 16), c("A2", 14)]), side("Them", 150, [c("B", 30)]));
    expect(r.sides[0]).toMatchObject({ band: "apron2", verdict: "illegal" });
    expect(r.sides[0].rule).toContain("aggregated");
  });

  it("Pg. 6 legal: $1M over apron #2, $40M + $20M out for $42M + $16M drops the team below it", () => {
    const r = check(side("Me", 222.686, [c("A", 40), c("A2", 20)]), side("Them", 150, [c("B", 42), c("B2", 16)]));
    expect(r.sides[0]).toMatchObject({ bandBefore: "apron2", band: "apron1", verdict: "legal" });
    // judged on the payroll before, the aggregation rule would refuse it: said, not decided
    expect(r.findings.some((f) => f.level === "note" && f.text.includes("trade-band-basis"))).toBe(true);
  });

  it("Pg. 6 illegal: $42M + $5M + $3M out for $40M + $6M + $4M within apron #2", () => {
    const r = check(side("Me", 230, [c("A", 42), c("A2", 5), c("A3", 3)]), side("Them", 150, [c("B", 40), c("B2", 6), c("B3", 4)]));
    expect(r.sides[0].verdict).toBe("illegal");
  });

  it("one outgoing contract for two incoming ones within apron #2 is unclear, not legal", () => {
    const r = check(side("Me", 230, [c("A", 30)]), side("Them", 150, [c("B", 14), c("B2", 12)]));
    expect(r.sides[0].verdict).toBe("unclear");
    expect(r.verdict).toBe("unclear");
  });

  it("within apron #1: 110% of outgoing, no $100k", () => {
    expect(check(side("Me", 212, [c("A", 10)]), side("Them", 150, [c("B", 11)])).sides[0].verdict).toBe("legal");
    expect(check(side("Me", 212, [c("A", 10)]), side("Them", 150, [c("B", 11.1)])).sides[0].verdict).toBe("illegal");
  });

  it("Pg. 6-7: under the cap after the trade, room absorbs salary; over it, the 125% rule applies", () => {
    expect(check(side("Me", 150, []), side("Them", 190, [c("B", 10)])).sides[0]).toMatchObject({ band: "under-cap", verdict: "legal" });
    expect(check(side("Me", 150, [c("A", 5)]), side("Them", 190, [c("B", 20)])).sides[0]).toMatchObject({ band: "over-cap", verdict: "illegal" });
  });

  it("Pg. 3: two-way salaries do not count for matching", () => {
    const r = check(side("Me", 190, [c("TW", 1.5, { twoWay: true })]), side("Them", 190, [c("B", 1)]));
    expect(r.sides[0]).toMatchObject({ matchOut: 0, verdict: "illegal" });
    expect(r.findings.some((f) => f.text.includes("two-way"))).toBe(true);
  });

  it("leaves G-League contracts out of the payroll after the trade both ways, and notes the open point each way (audit BUG-063)", () => {
    // Me sends a $10M main-roster player and gets a $4M G-League contract back; Them the other way round.
    const r = check(side("Me", 190, [c("A", 10)]), side("Them", 195, [c("G", 4, { gLeague: true })]));
    expect(r.sides[0]).toMatchObject({ payrollBefore: 190 * M, payrollAfter: 180 * M }); // the incoming G-League $4M is not added
    expect(r.sides[1]).toMatchObject({ payrollBefore: 195 * M, payrollAfter: 205 * M }); // the outgoing G-League $4M is not taken off
    // Symmetric: undoing the trade (Me sends the G-League contract back, Them the $10M player) undoes each payroll change.
    // Before the fix Me went -6M and then +10M.
    const back = check(side("Me", 180, [c("G", 4, { gLeague: true })]), side("Them", 205, [c("A", 10)]));
    expect(back.sides[0].payrollAfter! - back.sides[0].payrollBefore!).toBe(-(r.sides[0].payrollAfter! - r.sides[0].payrollBefore!));
    expect(back.sides[1].payrollAfter! - back.sides[1].payrollBefore!).toBe(-(r.sides[1].payrollAfter! - r.sides[1].payrollBefore!));
    // Both sides are told the provision is open, still ask-commissioner in the ruleset.
    const notes = r.findings.filter((f) => f.text.includes("provision g-league-salaries"));
    expect(notes.map((f) => f.team).sort()).toEqual(["Me", "Them"]);
    expect(raw.provisions.find((p: { id: string }) => p.id === "g-league-salaries").status).toBe("ask-commissioner");
    // Matching is unchanged: the G-League salary still counts as salary sent and received.
    expect(r.sides[0]).toMatchObject({ matchOut: 10 * M, matchIn: 4 * M });
  });

  it("a G-League salary that decides the match is unclear, never a verdict (audit BUG-095)", () => {
    // The Hawks send a $5M G-League player for a $6M player: counted, 125% + $100k of $5M covers $6M; left out, nothing does.
    const r = check(side("Me", 190, [c("G", 5, { gLeague: true })]), side("Them", 150, [c("B", 6)]));
    expect(r.sides[0].verdict).toBe("unclear");
    expect(r.sides[0].rule).toContain("provision g-league-salaries");
    expect(r.verdict).toBe("unclear");
    expect(r.findings.some((f) => f.level === "unclear" && f.team === "Me" && f.text.includes("g-league-salaries"))).toBe(true);
    // The same trade with a main-roster player stays legal.
    const main = check(side("Me", 190, [c("A", 5)]), side("Them", 150, [c("B", 6)]));
    expect(main.sides[0].verdict).toBe("legal");
    expect(main.verdict).toBe("legal");
    // A G-League salary that changes nothing either way leaves the verdict alone.
    expect(check(side("Me", 190, [c("A", 10), c("G", 1, { gLeague: true })]), side("Them", 150, [c("B", 6)])).sides[0].verdict).toBe("legal");
  });

  it("an incoming IR player does not count toward the 15 (audit BUG-137)", () => {
    const text = (r: ReturnType<typeof check>) => r.findings.filter((f) => f.team === "Me" && f.text.includes("on the main roster")).map((f) => f.text);
    expect(text(check(side("Me", 190, [c("A", 10)], { mainRoster: 15 }), side("Them", 195, [c("B", 5), c("B2", 5, { ir: true })], { mainRoster: 13 })))).toEqual([]);
    expect(text(check(side("Me", 190, [c("A", 10)], { mainRoster: 15 }), side("Them", 195, [c("B", 5), c("B2", 5)], { mainRoster: 13 })))).toHaveLength(1);
  });

  it("a two-way taken in a trade: counted in its own unit, and said when counting it toward the 15 would put the team over (provision two-ways-main-roster)", () => {
    const text = (r: ReturnType<typeof check>) => r.findings.filter((f) => f.team === "Me" && f.text.includes("main roster")).map((f) => f.text);
    // At 15 of 15, a standard player out and a two-way plus a standard player in: 15 as FODS counts, 16 with the two-way.
    const r = check(side("Me", 190, [c("A", 10)], { mainRoster: 15 }), side("Them", 195, [c("B", 9), c("TW", 1.5, { twoWay: true })], { mainRoster: 13 }));
    expect(text(r)).toEqual([expect.stringContaining("would have 15 on the main roster, 16 if the two-way contract it takes count")]);
    expect(text(r)[0]).toContain("provision two-ways-main-roster");
    // Room either way: nothing said.
    expect(text(check(side("Me", 190, [c("A", 10)], { mainRoster: 12 }), side("Them", 195, [c("B", 9), c("TW", 1.5, { twoWay: true })], { mainRoster: 13 })))).toEqual([]);
    expect(rs.provisions?.find((p) => p.id === "two-ways-main-roster")?.status).toBe("ask-commissioner");
  });

  it("says how much withholding would make a failed match fit, without assuming it", () => {
    const r = check(side("Me", 190, [c("A", 10)]), side("Them", 195, [c("B", 14)]));
    expect(r.verdict).toBe("illegal");
    expect(r.findings.find((f) => f.text.includes("withheld"))?.text).toContain(money(1.4 * M));
  });

  it("an unknown salary or payroll makes that side unknown, not legal", () => {
    expect(check(side("Me", 190, [c("A", 10)]), side("Them", 195, [{ id: "x", name: "X" }])).verdict).toBe("unknown");
    expect(check(side("Me", 190, [c("A", 10)]), { team: "Them", gives: [c("B", 10)] }).sides[1].verdict).toBe("unknown");
  });

  it("refuses a trade after the deadline and reminds about offseason signings before Dec 1 (the commissioner's 12/1)", () => {
    expect(check(side("Me", 190, [c("A", 10)]), side("Them", 195, [c("B", 10)]), "2027-01-16").verdict).toBe("illegal");
    const early = check(side("Me", 190, [c("A", 10)]), side("Them", 195, [c("B", 10)]), "2026-11-24");
    expect(early.verdict).toBe("legal");
    expect(early.findings.some((f) => f.text.includes("2026-12-01"))).toBe(true);
    // The restriction is lifted on Dec 1 (#league-announcements, Dec 1 2026 6:24 AM PST).
    expect(check(side("Me", 190, [c("A", 10)]), side("Them", 195, [c("B", 10)]), "2026-12-01").findings.some((f) => f.text.includes("cannot be traded before"))).toBe(false);
  });

  it("the commissioner's Jan 15 governs (Dec 1 2026): a trade through Jan 15 is legal, after it illegal", () => {
    const trade = (date: string) => check(side("Me", 190, [c("A", 10)]), side("Them", 195, [c("B", 10)]), date);
    expect(trade("2026-12-31").verdict).toBe("legal");
    expect(trade("2027-01-10").verdict).toBe("legal");
    expect(trade("2027-01-15").verdict).toBe("legal");
    expect(trade("2027-01-16").verdict).toBe("illegal");
    expect(rs.trades.disputedEarlierDeadline).toBeUndefined();
    expect(rs.provisions.find((p) => p.id === "trade-deadline")).toMatchObject({ status: "encoded", source: { source: "slack-league-announcements" } });
  });

  it("with a disputed earlier deadline, a trade between the two is unclear, never legal (audit BUG-081)", () => {
    const disputed = requireRuleset(withDisputed());
    const trade = (date: string) => checkTradeSalary(disputed, { date, a: side("Me", 190, [c("A", 10)]), b: side("Them", 195, [c("B", 10)]) });
    expect(trade("2026-12-31").verdict).toBe("legal");
    const jan10 = trade("2027-01-10");
    expect(jan10.verdict).toBe("unclear");
    expect(jan10.findings).toContainEqual(expect.objectContaining({ level: "unclear", text: expect.stringContaining("provision trade-deadline") }));
    expect(trade("2027-01-15").verdict).toBe("unclear");
    expect(trade("2027-01-16").verdict).toBe("illegal");
  });

  it("flags a main roster over 15 after the trade", () => {
    const r = check(side("Me", 190, [c("A", 10)], { mainRoster: 15 }), side("Them", 195, [c("B", 5), c("B2", 5)], { mainRoster: 13 }));
    expect(r.findings.some((f) => f.team === "Me" && f.text.includes("16 on the main roster"))).toBe(true);
  });
});

describe("picks", () => {
  const hawks: DraftPick[] = [
    ...[2027, 2027, 2027, 2027, 2028, 2028, 2028, 2028, 2029, 2029, 2030, 2031, 2031, 2032, 2033].map((year, i) => ({ year, round: 1 as const, from: ["ATL", "CLE", "LAC", "MIA", "ATL", "MIA", "MIN", "WSH", "ATL", "LAC", "ATL", "ATL", "LAL", "ATL", "ATL"][i]! })),
  ];
  it("lets the Hawks send their 2030 1st (2029 and 2031 still hold 1sts)", () => {
    const r = check(side("Me", 190, [], { ownedPicks: hawks, givesPicks: [{ year: 2030, round: 1, from: "ATL" }] }), side("Them", 190, []));
    expect(r.verdict).toBe("legal");
  });
  it("refuses a trade that leaves no 1st in 2030 or 2031", () => {
    const r = check(side("Me", 190, [], { ownedPicks: hawks, givesPicks: [{ year: 2030, round: 1, from: "ATL" }, { year: 2031, round: 1, from: "ATL" }, { year: 2031, round: 1, from: "LAL" }] }), side("Them", 190, []));
    expect(r.verdict).toBe("illegal");
    expect(r.findings.find((f) => f.level === "illegal")?.text).toContain("2030 or 2031");
    expect(stepienGaps(cap, hawks)).toEqual([]);
  });
  it("freezes the pick 7 drafts out within apron #2", () => {
    const r = check(side("Me", 230, [], { ownedPicks: hawks, givesPicks: [{ year: 2033, round: 1, from: "ATL" }] }), side("Them", 190, [], { givesPicks: [{ year: 2033, round: 1, from: "BOS" }] }));
    expect(r.findings.some((f) => f.level === "illegal" && f.text.includes("frozen"))).toBe(true);
  });
  it("BUG-220: a pick too far out is reported once, for the team sending it; the frozen text reads right for a 1st and a 2nd", () => {
    const r = check(side("Me", 190, []), side("Them", 190, [], { givesPicks: [{ year: 2034, round: 2, from: "BOS" }] }));
    const far = r.findings.filter((f) => f.text.includes("more than 7 drafts out"));
    expect(far).toEqual([expect.objectContaining({ level: "illegal", team: "Them", text: "2034 2nd (BOS) is more than 7 drafts out" })]);
    const frozen = check(side("Me", 230, [], { ownedPicks: hawks, givesPicks: [{ year: 2033, round: 1, from: "ATL" }, { year: 2033, round: 2, from: "ATL" }] }), side("Them", 190, []));
    expect(frozen.findings.filter((f) => f.text.includes("frozen")).map((f) => f.text)).toEqual([
      "Me is within apron #2 after the trade, so its 2033 picks are frozen: 2033 1st (ATL) cannot go",
      "Me is within apron #2 after the trade, so its 2033 picks are frozen: 2033 2nd (ATL) cannot go",
    ]);
  });
  it("between June 1 and the season's roll, what turns on the season's draft having been held is unknown, not illegal", () => {
    // 2026-27's draft (2027) may be over: the 2027 1st is gone from the list, the 2028 one goes out in the trade.
    const owned = [2028, 2029, 2030, 2031, 2032, 2033].map((year) => ({ year, round: 1 as const, from: "ATL" }));
    const gives = [{ year: 2028, round: 1 as const, from: "ATL" }];
    const stepien = (date: string) => check(side("Me", 190, [], { ownedPicks: owned, givesPicks: gives }), side("Them", 190, []), date).findings.filter((f) => f.text.includes("Stepien"));
    expect(stepien("2027-06-25")).toEqual([expect.objectContaining({ level: "unknown", text: expect.stringContaining("the 2027 draft may already have been held") })]);
    expect(stepien("2026-12-01")).toEqual([expect.objectContaining({ level: "illegal" })]);
    // A pick one draft past the horizon: unknown in the window, illegal before it.
    const far = (date: string) => check(side("Me", 190, []), side("Them", 190, [], { givesPicks: [{ year: 2034, round: 2, from: "BOS" }] }), date).findings.filter((f) => f.text.includes("drafts out"));
    expect(far("2027-06-25")[0]?.level).toBe("unknown");
    expect(far("2026-12-01")[0]?.level).toBe("illegal");
  });

  it("says the Stepien rule is unchecked for a team whose picks are not read", () => {
    const r = check(side("Me", 190, []), side("Them", 190, [], { givesPicks: [{ year: 2028, round: 1, from: "BOS" }] }));
    expect(r.verdict).toBe("unknown");
  });
});

describe("apron #2 pairing", () => {
  const amounts = fc.array(fc.integer({ min: 1, max: 60 }), { maxLength: 5 });
  it("one-for-one pairing does not depend on order", () => {
    fc.assert(fc.property(amounts, amounts, (o, i) => pairsOneForOne(o, i) === pairsOneForOne([...o].reverse(), [...i].reverse())));
  });
  it("a one-for-one pairing is always a one-for-many cover, never the other way round", () => {
    fc.assert(fc.property(amounts, amounts, (o, i) => !pairsOneForOne(o, i) || coversOneForMany(o, i)));
    expect(coversOneForMany([30], [14, 12])).toBe(true);
    expect(pairsOneForOne([30], [14, 12])).toBe(false);
  });
});

describe("matching properties", () => {
  it("over the cap and staying there, a trade is legal exactly when incoming ≤ 125% + $100k of outgoing", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 20 * M }), fc.integer({ min: 0, max: 20 * M }), (out, inc) => {
        const r = check(side("Me", 180, [{ id: "a", name: "a", salary: out }]), side("Them", 150, [{ id: "b", name: "b", salary: inc }]));
        return (r.sides[0].verdict === "legal") === (inc <= 1.25 * out + 100_000);
      }),
    );
  });
  it("taking back no salary is legal in every band", () => {
    fc.assert(fc.property(fc.integer({ min: 120 * M, max: 260 * M }), fc.integer({ min: 0, max: 30 * M }), (p, out) => check({ team: "Me", payroll: p, gives: [{ id: "a", name: "a", salary: out }] }, side("Them", 150, [])).sides[0].verdict === "legal"));
  });
});
