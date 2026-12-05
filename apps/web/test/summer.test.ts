/**
 * Summer 2027 on the Cap tab (build F, Dec 5 2026): the section rendered from a plan built on Kyle's real My Team page of
 * Oct 20 2026, his Keep / Renounce switches moving the room at once, the WordPress post for a renouncement, and the
 * "stale" line when a switch changed after the nightly grades.
 */
import { readFileSync } from "node:fs";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { parseMyTeamPage } from "@fa/connector-fods";
import { contractBoard } from "@fa/planner/nba-contracts";
import { offseasonPlan } from "@fa/planner/nba-offseason";
import { requireRuleset } from "@fa/rules";
import type { HawksOffseasonSnapshot } from "../lib/offseason";
import { type HawksSummerSnapshot, summerView } from "../lib/summer";

vi.stubGlobal("React", React);
const { SummerPlan } = await import("../components/SummerPlan");

const root = new URL("../../../", import.meta.url).pathname;
const page = parseMyTeamPage(readFileSync(root + "fixtures/hawks/fods/my-team-2026-10-20.html", "utf8"));
const cap = requireRuleset(JSON.parse(readFileSync(root + "leagues/hawks/ruleset.v1.json", "utf8"))).cap!;
const contracts = page.units.flatMap((u) => u.contracts);
const values = contracts.map((c, i) => ({ name: c.name, id: `p${i}`, age: 25, seasons: [1000 + 50 * i, 1000 + 60 * i, 1000 + 70 * i, 1000 + 80 * i, 1000 + 90 * i] }));
const RATE = { season: "2026-27", n: 210, intercept: -3_000_000, perPoint: 15_000, r2: 0.48, min: 1_200_000, max: 55_000_000 };
const board = contractBoard({ date: "2026-12-01", currentSeason: 2027, competeSeason: 2030, expiringDefault: "sell", contracts, values, starterLine: { season: "2029-30", value: 1700, rank: 180, players: 500 }, rate: RATE, cap });
const plan: HawksOffseasonSnapshot = {
  ...offseasonPlan({ date: "2026-12-01", currentSeason: 2027, competeSeason: 2030, cap, cards: board.cards, rate: RATE, exceptions: { mle: 15_044_000, bae: 5_477_000, baeUsed: false }, picks: [{ year: 2027, round: 1, from: "CLE", fromRank: 4 }], teams: 30 }),
  generatedAt: "2026-12-02T07:40:00.000Z",
  sources: { boardAt: "2026-12-02T07:39:00.000Z" },
};
const absorb = {
  key: "absorb:t1:x1", kind: "absorb" as const, playerId: "x1", name: "Bad Deal", teamId: "t1", teamName: "Denver Nuggets",
  picks: [{ id: "k1", name: "2028 1st (DEN)", year: 2028, round: 1 as const, from: "DEN" }],
  salaryBySeason: [0, 9_000_000, 9_000_000, 0, 0], next: 9_000_000, through: "2028-29", me: 1.25, gross: 3.5, cost: 2.25, them: 0.4, feeSaved: 3.1, values: [500, 450, 0, 0], notes: [],
};
const fa = { ...absorb, key: "fa:t2:x2", kind: "free-agent" as const, playerId: "x2", name: "Market Guy", teamId: "t2", teamName: "Utah Jazz", picks: [], me: -0.5, gross: 1, cost: 1.5, them: undefined, feeSaved: undefined };
const uses = (choices: Record<string, "keep" | "renounce">): HawksSummerSnapshot => ({ season: "2027-28", endBy: "2028-29", uses: [absorb, fa], looked: { teams: 29, absorbs: 1, freeAgents: 1, holds: 0 }, notes: [], date: "2026-12-05", generatedAt: "2026-12-05T15:00:00.000Z", holdChoices: choices });
const render = (v: NonNullable<ReturnType<typeof summerView>>, u = uses({})) => renderToStaticMarkup(React.createElement(SummerPlan, { view: v, uses: u.uses, league: "hawks", gradedAt: new Date(u.generatedAt) }));

describe("the Cap tab's summer section", () => {
  const view = summerView({ plan, uses: uses({}), cap, choices: {} })!;
  const hold = view.plan.holds[0]!;

  it("lists each hold with its switch, the steps in order, the room after each and the graded uses", () => {
    expect(view.plan.holds.length).toBeGreaterThan(0);
    const html = render(view);
    expect(html).toContain("Summer 2027 · in order");
    expect(html).toContain(`Cap holds · keep, renounce or sign-and-trade · ${view.plan.holds.length}`);
    expect(html).toContain('action="/api/act/saveHoldChoice"');
    expect(html).toContain(`name="name" value="${hold.name}"`);
    // Only the choice he does not have is offered, and Board's call only after a switch.
    expect(html).toContain(hold.choice === "keep" ? 'value="renounce"' : 'value="keep"');
    expect(html).not.toContain('value="default"');
    expect(html).toContain("Use the room, best first");
    expect(html).toContain("take Bad Deal ($9.00M, through 2028-29) from Denver Nuggets with 2028 1st (DEN)");
    expect(html).toContain("taken");
    expect(html).toContain("Market Guy");
    expect(html).toContain("no gain");
    expect(html).toContain("saves $3.10 fee");
    expect(html).not.toContain("You changed a switch");
  });

  it("a switch moves the hold at once, offers Board's call, writes the WordPress post and says the grades are stale", () => {
    const flip = hold.choice === "keep" ? "renounce" : "keep";
    const switched = summerView({ plan, uses: uses({}), cap, choices: { [hold.name]: flip } })!;
    const row = switched.plan.holds.find((h) => h.name === hold.name)!;
    expect(row.choice).toBe(flip);
    expect(row.source).toBe("switch");
    expect(switched.stale).toBe(true);
    const html = render(switched);
    expect(html).toContain('value="default"');
    expect(html).toContain("You changed a switch since tonight&#x27;s grades");
    const renounced = flip === "renounce" ? switched : view;
    expect(renounced.plan.holds.some((h) => h.choice === "renounce" && h.draft?.startsWith("Atlanta Hawks renounce "))).toBe(true);
    expect(render(renounced)).toContain("WordPress post (you post it)");
    // The same switch stored with the grades is not stale.
    expect(summerView({ plan, uses: uses({ [hold.name]: flip }), cap, choices: { [hold.name]: flip } })!.stale).toBe(false);
  });

  it("needs the plan and the cap; the grades are optional", () => {
    expect(summerView({ plan: undefined, uses: uses({}), cap, choices: {} })).toBeUndefined();
    expect(summerView({ plan, uses: undefined, cap: undefined, choices: {} })).toBeUndefined();
    const bare = summerView({ plan, uses: undefined, cap, choices: {} })!;
    expect(bare.stale).toBe(false);
    expect(renderToStaticMarkup(React.createElement(SummerPlan, { view: bare, uses: [], league: "hawks" }))).toContain("No graded uses yet");
  });
});
