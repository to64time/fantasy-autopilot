/**
 * The trade check's input hardening and season awareness (audit B-40, B-41, B-43): a number it cannot work with or a
 * date that is not a day answers "unknown", the deadline stops refusing once the season it belongs to has ended, and a
 * pick a team sends is checked against its pick list and against drafts already held.
 */
import { readFileSync } from "node:fs";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type CapContract, type CapTradeSide, type DraftPick, checkTradeSalary, loadRuleset, requireRuleset } from "../src/index";

const root = new URL("../../../", import.meta.url);
const raw = JSON.parse(readFileSync(new URL("leagues/hawks/ruleset.v1.json", root), "utf8"));
const rs = requireRuleset(raw);
const M = 1_000_000;
const c = (name: string, salary: number, extra: Partial<CapContract> = {}): CapContract => ({ id: name, name, salary, ...extra });
const side = (team: string, payroll: number | undefined, gives: CapContract[], extra: Partial<CapTradeSide> = {}): CapTradeSide => ({ team, ...(payroll !== undefined ? { payroll } : {}), gives, ...extra });
const check = (a: CapTradeSide, b: CapTradeSide, date = "2026-12-17", rules = rs) => checkTradeSalary(rules, { date, a, b });
const even = () => [side("Me", 190 * M, [c("A", 10 * M)]), side("Them", 195 * M, [c("B", 10 * M)])] as const;

describe("B-40: inputs the check cannot work with answer unknown, never legal", () => {
  it("the same trade with sound inputs is legal", () => {
    const [a, b] = even();
    expect(check(a, b).verdict).toBe("legal");
  });
  it("a NaN, infinite or negative salary or payroll", () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, -5 * M]) {
      const salary = check(side("Me", 190 * M, [c("A", bad)]), side("Them", 195 * M, [c("B", 10 * M)]));
      expect(salary.verdict).toBe("unknown");
      expect(salary.findings).toEqual([expect.objectContaining({ level: "unknown", text: expect.stringContaining("A's salary is not a dollar amount") })]);
      expect(salary.sides.map((s) => s.verdict)).toEqual(["unknown", "unknown"]);
      const payroll = check(side("Me", bad, [c("A", 10 * M)]), side("Them", 195 * M, [c("B", 10 * M)]));
      expect(payroll.verdict).toBe("unknown");
      expect(payroll.findings[0]!.text).toContain("Me's payroll is not a dollar amount");
      expect(check(side("Me", 190 * M, [c("A", 10 * M)]), side("Them", bad, [c("B", 10 * M)])).verdict).toBe("unknown");
    }
  });
  it("a sign-and-trade salary, a mid-level room or a DPE that is not an amount", () => {
    expect(check(side("Me", 190 * M, [c("A", 10 * M, { signAndTrade: { salary: Number.NaN } })]), side("Them", 195 * M, [c("B", 10 * M)])).verdict).toBe("unknown");
    expect(check(side("Me", 190 * M, [c("A", 10 * M)], { mle: { unused: Number.NaN, known: true } }), side("Them", 195 * M, [c("B", 10 * M)])).verdict).toBe("unknown");
    expect(check(side("Me", 190 * M, [c("A", 10 * M)], { dpe: { amount: -1, player: "X" } }), side("Them", 195 * M, [c("B", 10 * M)])).verdict).toBe("unknown");
  });
  it("a date that is not a real YYYY-MM-DD day", () => {
    const [a, b] = even();
    for (const date of ["12/17/2026", "2027-1-20", "2026-12-17T10:00:00Z", "", "2026-02-30", "Dec 17 2026"]) {
      const r = check(a, b, date);
      expect(r.verdict, date).toBe("unknown");
      expect(r.findings[0]!.text).toContain("is not a YYYY-MM-DD day");
    }
  });
  it("a salary or payroll that is simply not read keeps its own unknown, and a zero is an amount", () => {
    expect(check(side("Me", undefined, [c("A", 10 * M)]), side("Them", 195 * M, [c("B", 10 * M)])).findings.some((f) => f.text === "Me's payroll is not known")).toBe(true);
    expect(check(side("Me", 190 * M, [c("A", 0)]), side("Them", 195 * M, [])).verdict).not.toBe("unknown");
  });
  it("property: no non-finite or negative number anywhere is ever graded legal", () => {
    const bad = fc.oneof(fc.constant(Number.NaN), fc.constant(Number.POSITIVE_INFINITY), fc.constant(Number.NEGATIVE_INFINITY), fc.double({ max: -0.01, noNaN: true }));
    fc.assert(
      fc.property(bad, fc.integer({ min: 0, max: 3 }), fc.integer({ min: 1, max: 60 }), fc.integer({ min: 1, max: 60 }), (v, where, sa, sb) => {
        const a = side("Me", where === 0 ? v : 190 * M, [c("A", where === 1 ? v : sa * M)]);
        const b = side("Them", where === 2 ? v : 195 * M, [c("B", where === 3 ? v : sb * M)]);
        expect(check(a, b).verdict).toBe("unknown");
      }),
    );
  });
});

describe("B-41: the deadline belongs to one season", () => {
  const trade = (date: string, rules = rs) => { const [a, b] = even(); return check(a, b, date, rules); };
  it("the Hawks ruleset cites its season's last day and has no reopening date", () => {
    expect(rs.trades.seasonEnds).toMatchObject({ date: "2027-04-11", source: { source: "fantrax-rules" } });
    expect(rs.trades.reopens).toBeUndefined();
  });
  it("after the deadline it is illegal through the season's last day", () => {
    for (const d of ["2027-01-16", "2027-02-10", "2027-04-11"]) {
      const r = trade(d);
      expect(r.verdict, d).toBe("illegal");
      expect(r.findings).toContainEqual(expect.objectContaining({ level: "illegal", text: "after the trade deadline (2027-01-15)" }));
    }
  });
  it("after the season's end it is unclear with the reason, never illegal and never legal", () => {
    for (const d of ["2027-04-12", "2027-06-20", "2027-09-30"]) {
      const r = trade(d);
      expect(r.verdict, d).toBe("unclear");
      expect(r.findings.filter((f) => f.level === "illegal")).toEqual([]);
      expect(r.findings).toContainEqual(expect.objectContaining({ level: "unclear", text: expect.stringContaining("the ruleset has no reopening date") }));
    }
  });
  it("a ruleset with neither date keeps the old answer", () => {
    const bare = structuredClone(raw);
    delete bare.trades.seasonEnds;
    expect(trade("2027-06-20", requireRuleset(bare)).verdict).toBe("illegal");
  });
  it("a written reopening date is used: illegal before it, unclear from it (the cap numbers are still last season's)", () => {
    const withReopen = structuredClone(raw);
    withReopen.trades.reopens = { date: "2027-05-01", source: { source: "slack-league-announcements", locator: "test" } };
    const r2 = requireRuleset(withReopen);
    expect(trade("2027-04-20", r2).findings).toContainEqual(expect.objectContaining({ level: "illegal", text: "after the trade deadline (2027-01-15); trading reopens 2027-05-01" }));
    const open = trade("2027-05-01", r2);
    expect(open.verdict).toBe("unclear");
    expect(open.findings).toContainEqual(expect.objectContaining({ level: "unclear", text: expect.stringContaining("trading reopened on 2027-05-01") }));
    const badSource = structuredClone(withReopen);
    badSource.trades.reopens.source.source = "nope";
    expect(loadRuleset(badSource)).toMatchObject({ ok: false, issues: expect.arrayContaining([expect.objectContaining({ code: "unknown-source", ids: ["trades.reopens"] })]) });
  });
});

describe("B-43: a pick a team sends", () => {
  const hawks: DraftPick[] = [2027, 2028, 2029, 2030, 2031, 2032, 2033].flatMap((year) => [{ year, round: 1 as const, from: "ATL" }, { year, round: 2 as const, from: "ATL" }]);
  const gives = (picks: DraftPick[], extra: Partial<CapTradeSide> = {}, date?: string) => check(side("Me", 190 * M, [], { givesPicks: picks, ...extra }), side("Them", 190 * M, []), date);
  it("is legal when it is in the team's pick list", () => {
    expect(gives([{ year: 2028, round: 2, from: "ATL" }], { ownedPicks: hawks }).verdict).toBe("legal");
  });
  it("is illegal when the list does not hold it, naming the list's date when given", () => {
    const r = gives([{ year: 2028, round: 1, from: "BOS" }], { ownedPicks: hawks, ownedPicksAsOf: "Dec 17" });
    expect(r.verdict).toBe("illegal");
    expect(r.findings).toContainEqual(expect.objectContaining({ level: "illegal", team: "Me", text: "Me does not own 2028 1st (BOS) by its pick list read Dec 17: traded away already, or the list is out of date" }));
    expect(gives([{ year: 2028, round: 2, from: "BOS" }], { ownedPicks: [] }).verdict).toBe("illegal");
  });
  it("is unknown, not legal, when the team's picks are not read (a 2nd-round pick too)", () => {
    const r = gives([{ year: 2028, round: 2, from: "ATL" }]);
    expect(r.verdict).toBe("unknown");
    expect(r.findings).toContainEqual(expect.objectContaining({ level: "unknown", text: "Me's picks are not read, so it is not checked that it still owns 2028 2nd (ATL)" }));
    // A 1st keeps its Stepien line first, as before.
    const first = gives([{ year: 2028, round: 1, from: "ATL" }]).findings.filter((f) => f.level === "unknown");
    expect(first.map((f) => f.text)).toEqual([expect.stringContaining("Stepien rule is not checked"), expect.stringContaining("it is not checked that it still owns 2028 1st (ATL)")]);
  });
  it("is illegal from a draft already held, and unknown once the next draft may have been", () => {
    const past = gives([{ year: 2026, round: 2, from: "ATL" }], { ownedPicks: [...hawks, { year: 2026, round: 2, from: "ATL" }] });
    expect(past.verdict).toBe("illegal");
    expect(past.findings).toContainEqual(expect.objectContaining({ level: "illegal", text: expect.stringContaining("the 2026 draft has already been held") }));
    expect(gives([{ year: 2027, round: 2, from: "ATL" }], { ownedPicks: hawks }, "2026-12-17").verdict).toBe("legal");
  });
  it("a trade with no picks is not touched by any of this", () => {
    const [a, b] = even();
    expect(check(a, b).findings.filter((f) => f.level !== "note")).toEqual([]);
  });
});
