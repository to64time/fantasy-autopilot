/**
 * What the check of the site on Kyle's PC found on Sat Dec 5 2026 (Session 5f): the trade rules merged at 1 PM were
 * missing from the Trades page until the next FODS read; a verdict resting on another team's mid-level did not lead with
 * its condition. The checks here: the rules a FODS read is judged on, and how the salary verdict is headed.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { type CapTradeSide, checkTradeSalary, requireRuleset } from "@fa/rules";

vi.mock("@/lib/db", () => ({ db: () => { throw new Error("no database in this test"); } }));

const file = JSON.parse(readFileSync(new URL("../../../leagues/hawks/ruleset.v1.json", import.meta.url), "utf8")) as Record<string, unknown> & { cap: Record<string, unknown> };
const M = 1_000_000;

describe("the rules a FODS read's cap checks run on", () => {
  it("the ruleset deployed with the site when the read's is the same league and season, so a new rule shows at once", async () => {
    const { capRuleset } = await import("@/lib/rulesets");
    // Fri 11:39 PM's read stored the ruleset as it was before PR #197: none of the new trade rules.
    const { reversal: _r, gLeagueCashMin: _g, gLeagueCashTradeable: _t, mleTradeException: _m, mleAmount: _a, dpe: _d, signAndTrade: _s, ...oldCap } = file.cap;
    const stored = { ...file, cap: oldCap };
    expect(requireRuleset(stored).cap?.reversal).toBeUndefined();
    const rs = capRuleset(stored, "fods-my-team read")!;
    expect(rs.cap?.reversal?.value.hours).toBe(48);
    expect(rs.cap?.gLeagueCashMin?.value).toBe(1000);
    // $500 of G-League cash: illegal on the deployed rules (it passed as a consideration on the stored ones).
    const a: CapTradeSide = { team: "Atlanta Hawks", payroll: 202.578 * M, gives: [{ id: "a", name: "A", salary: 10 * M }], cash: 500 };
    const b: CapTradeSide = { team: "Chicago Bulls", payroll: 175.347 * M, gives: [{ id: "b", name: "B", salary: 10 * M }] };
    const cashLevel = (r: ReturnType<typeof checkTradeSalary>) => r.findings.find((f) => /G-League cash/.test(f.text))?.level;
    expect(cashLevel(checkTradeSalary(requireRuleset(stored), { date: "2026-12-05", a, b }))).toBe("note");
    expect(cashLevel(checkTradeSalary(rs, { date: "2026-12-05", a, b }))).toBe("illegal");
  });

  it("a read from another season or another league keeps its own rules; one that no longer loads is none", async () => {
    const { capRuleset } = await import("@/lib/rulesets");
    const lastSeason = { ...file, cap: { ...file.cap, season: "2025-26" } };
    expect(capRuleset(lastSeason, "fods-my-team read")?.cap?.season).toBe("2025-26");
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(capRuleset({ leagueId: "other" }, "fods-my-team read")).toBeUndefined();
    expect(capRuleset(undefined, "fods-my-team read")).toBeUndefined();
    log.mockRestore();
  });
});

describe("the salary verdict on the Trades page", () => {
  it("leads with another team's mid-level when the verdict rests on it, and lists that exception first, the 48-hour note last", async () => {
    const { findingOrder, mleConditions } = await import("@/components/HawksTrades");
    const rs = requireRuleset(file);
    // Chicago, over the cap and under the tax, takes $12M for a pick: legal only under its own mid-level, not read.
    const a: CapTradeSide = { team: "Atlanta Hawks", payroll: 202.578 * M, gives: [{ id: "gw", name: "Grant Williams", salary: 12 * M }] };
    const b: CapTradeSide = { team: "Chicago Bulls", payroll: 175.347 * M, gives: [], givesPicks: [{ year: 2029, round: 2, from: "CHI" }], ownedPicks: [{ year: 2029, round: 2, from: "CHI" }], mle: { unused: 15_044_000, known: false } };
    const check = checkTradeSalary(rs, { date: "2026-12-05", a, b });
    expect(check.verdict).toBe("legal");
    expect(mleConditions(check)).toEqual([{ team: "Chicago Bulls", amount: 12 * M }]);
    const sorted = [...check.findings].sort((x, y) => findingOrder(x) - findingOrder(y));
    expect(sorted[0]!.about).toBe("exception");
    expect(sorted[0]!.text).toMatch(/^Chicago Bulls: legal if its mid-level has at least \$12M unused/);
    expect(sorted.at(-1)!.about).toBe("reversal");
    // Read for the Hawks (known), it is no condition.
    const known = checkTradeSalary(rs, { date: "2026-12-05", a, b: { ...b, mle: { unused: 15_044_000, known: true } } });
    expect(mleConditions(known)).toEqual([]);
  });
});
