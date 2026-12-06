/**
 * The contracts board on the site: the call tags, the words beside a deal, the header's counts, the League tab's
 * "gives" filter that the board links to, and a contract decision on the to-do (decide, post, then Done or Skip).
 */
import { describe, expect, it } from "vitest";
import type { ContractCard } from "@fa/planner/nba-contracts";
import type { LeagueIdea } from "@fa/planner/nba-league";
import { CALL_TONE, afterText, boardSummary, surplus } from "../lib/contracts";
import { actionLabel } from "../lib/format";
import { leagueFilterQuery, openLeagueIdeas, parseLeagueFilters } from "../lib/hawks-league";
import { buildTodo } from "../lib/todo";

const card = (over: Partial<ContractCard>): ContractCard => ({ id: "x", name: "X", unit: "active", tags: [], kind: "standard", kindNote: "", years: [], salary: 10_000_000, call: "keeper", why: "", decisions: [], flags: [], ...over });

describe("the board's words", () => {
  it("what follows a deal, the surplus against the rate, the header's counts, the tones", () => {
    expect(afterText(card({ after: { season: "2027-28", status: "UFA", hold: 35_000_000 } }))).toBe("UFA 2027-28 (hold $35.0M)");
    expect(afterText(card({ after: { season: "2028-29", status: "RFA", qo: 3_500_000 } }))).toBe("RFA 2028-29 (QO $3.50M)");
    expect(surplus(card({ worth: { now: 12_000_000 } }))).toBe(2_000_000);
    expect(surplus(card({}))).toBeUndefined();
    const cards = [card({ call: "extend" }), card({ call: "sell-by-deadline" }), card({ call: "sell-by-deadline" }), card({ call: "keeper" }), card({ call: "keeper" }), card({ call: "develop" })];
    // Both dates are the board's (the calendar's), never a date in the code (BUG-178).
    const tradeDeadline = { id: "trade-deadline", date: "2026-12-31", title: "Trade deadline on Fantrax", daysLeft: 11, items: [] };
    const extensions = { id: "final-year-extensions", date: "2026-12-31", title: "Extensions", daysLeft: 11, items: [] };
    expect(boardSummary({ cards, deadlines: [extensions, tradeDeadline] })).toBe("1 to extend by Dec 31 · 2 to sell by Dec 31 · 2 keepers · 1 to develop");
    expect(boardSummary({ cards, deadlines: [tradeDeadline] })).toContain("1 to extend by the extension deadline");
    expect(boardSummary({ cards, deadlines: [{ ...tradeDeadline, date: "2027-01-15" }] })).toContain("2 to sell by Jan 15");
    expect(boardSummary({ cards, deadlines: [] })).toContain("2 to sell by the trade deadline");
    expect(CALL_TONE["sell-high"]).toBe("bad");
    expect(CALL_TONE.keeper).toBe("good");
  });
});

describe("the League tab's gives filter (the board's 'Trade ideas with him')", () => {
  const idea = (over: Partial<LeagueIdea>): LeagueIdea => ({ teamId: "t1", teamName: "T", timeline: "contender", give: ["k1"], get: ["g1"], giveNames: ["Kuz"], getNames: ["Kid"], shape: "1-for-1", mePerGame: 1, themPerGame: 0, meBySeason: [], themBySeason: [], salary: { verdict: "unchecked" }, ...over });
  it("keeps a player id or 'sell' and filters by it", () => {
    expect(parseLeagueFilters({ fgive: "04ewr" })).toEqual({ give: "04ewr" });
    expect(parseLeagueFilters({ fgive: "x y" })).toEqual({});
    expect(leagueFilterQuery({ give: "sell" })).toBe("fgive=sell");
    const ideas = [idea({ give: ["k1"], sells: ["k1"] }), idea({ give: ["a2"], get: ["g2"] })];
    expect(openLeagueIdeas(ideas, [], [], { give: "sell" }, () => undefined).map((i) => i.give[0])).toEqual(["k1"]);
    expect(openLeagueIdeas(ideas, [], [], { give: "a2" }, () => undefined).map((i) => i.give[0])).toEqual(["a2"]);
  });
});

describe("a contract decision on the to-do", () => {
  it("is a by-hand item with the board's text and its own instruction", () => {
    const now = new Date("2026-12-18T18:00:00Z");
    const t = buildTodo({
      leagues: [{ id: "hawks", name: "Hawks" }],
      actions: [{ id: "c1", leagueId: "hawks", type: "contract", status: "alerted", periodKey: "2027-2027-01-01", explanation: { summary: "Extend Grant Williams by Jan 1 (cap hold $12.0M)", todo: "Decide; if you act, post it on WordPress, then tap Done." }, createdAt: now, updatedAt: now, approvalExpiresAt: null }],
      notes: new Map(),
      exceptions: [],
      now,
    });
    expect(t.needsYou[0]).toMatchObject({ kind: "by-hand", title: "Extend Grant Williams by Jan 1 (cap hold $12.0M)", detail: "Decide; if you act, post it on WordPress, then tap Done.", context: "Hawks · Jan 1 · contract decision" });
    expect(actionLabel("contract")).toBe("contract decision");
  });
});
