/**
 * The 2027 offseason plan on the site: the Cap tab's section rendered from a plan built on Kyle's real My Team page of
 * Oct 20 2026, the calls' tones, and a trade idea's next-summer line.
 */
import { readFileSync } from "node:fs";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { parseMyTeamPage } from "@fa/connector-fods";
import { contractBoard } from "@fa/planner/nba-contracts";
import { offseasonPlan } from "@fa/planner/nba-offseason";
import { requireRuleset } from "@fa/rules";
import { type HawksOffseasonSnapshot, actionTone, nextSummerLine } from "../lib/offseason";

vi.stubGlobal("React", React);
const { OffseasonPlan } = await import("../components/OffseasonPlan");

const root = new URL("../../../", import.meta.url).pathname;
const page = parseMyTeamPage(readFileSync(root + "fixtures/hawks/fods/my-team-2026-10-20.html", "utf8"));
const cap = requireRuleset(JSON.parse(readFileSync(root + "leagues/hawks/ruleset.v1.json", "utf8"))).cap!;
const contracts = page.units.flatMap((u) => u.contracts);
const values = contracts.map((c, i) => ({ name: c.name, id: `p${i}`, age: 25, seasons: [1000 + 50 * i, 1000 + 60 * i, 1000 + 70 * i, 1000 + 80 * i, 1000 + 90 * i] }));
const RATE = { season: "2026-27", n: 210, intercept: -3_000_000, perPoint: 15_000, r2: 0.48, min: 1_200_000, max: 55_000_000 };
const board = contractBoard({ date: "2026-12-01", currentSeason: 2027, competeSeason: 2030, expiringDefault: "sell", contracts, values, starterLine: { season: "2029-30", value: 1700, rank: 180, players: 500 }, rate: RATE, cap });
const plan: HawksOffseasonSnapshot = {
  ...offseasonPlan({ date: "2026-12-01", currentSeason: 2027, competeSeason: 2030, cap, cards: board.cards, rate: RATE, exceptions: { mle: 15_044_000, bae: 5_477_000, baeUsed: false }, decided: { "Nikola Topic": "decline" }, picks: [{ year: 2027, round: 1, from: "CLE", fromRank: 4 }], teams: 30 }),
  generatedAt: "2026-12-02T07:40:00.000Z",
  sources: { boardAt: "2026-12-02T07:39:00.000Z" },
};

describe("the Cap tab's offseason section", () => {
  const html = renderToStaticMarkup(React.createElement(OffseasonPlan, { plan }));

  it("shows the scenarios against both cases of lines, the calls, the picks and the free agents' empty state", () => {
    expect(html).toContain("2027 offseason · the books for 2027-28");
    expect(html).toContain("Cap room · flat");
    expect(html).toContain("Cap room · +7%");
    for (const label of ["FODS&#x27;s books as listed", "The plan", "Most room"]) expect(html).toContain(label);
    expect(html).toContain("2027-28 calls · 17 contracts");
    expect(html).toContain("Decline the option");
    expect(html).toContain("your call");
    expect(html).toContain("2027 1st (CLE)");
    expect(html).toContain("No cap tables read yet");
    // Two-way contracts are left out of the payroll too, except a third-year cap hold (the planner, Nov 24 2026).
    expect(html).toContain("two-way contracts are left out too, except a third-year cap hold");
  });

  it("with cap tables read but no team valued, gives the plan's notes, not \"no cap tables read\"", () => {
    const read = renderToStaticMarkup(React.createElement(OffseasonPlan, { plan: { ...plan, teamsRead: 0, sources: { ...plan.sources, capTablesAt: "2026-12-01T07:00:00.000Z" }, notes: ["Cap tables read, but the league map had no values: free agents not priced."] } }));
    expect(read).not.toContain("No cap tables read yet");
    expect(read).toContain("No free agent could be valued from the cap tables read");
    expect(read).toContain("the league map had no values: free agents not priced.");
  });

  it("tones a kept player green and a let-go one rust", () => {
    expect(actionTone({ action: "re-sign" })).toBe("good");
    expect(actionTone({ action: "renounce" })).toBe("bad");
    expect(actionTone({ action: "keep" })).toBe("");
  });
});

describe("a trade idea's next-summer line", () => {
  it("says the 2027-28 salary it adds and the plan's cap room after it, flat and grown", () => {
    const p = plan.scenarios.find((s) => s.id === "plan")!;
    const line = nextSummerLine(plan, [5_000_000, 12_000_000, 0])!;
    expect(line).toMatch(/^2027-28: \+\$12\.0M on the books; the plan's cap room after it /);
    expect(line).toContain(`(+7%)`);
    const flat = p.cases[0]!.capRoomBeforePicks - 12_000_000;
    expect(line).toContain(`${flat < 0 ? "-" : ""}$${(Math.abs(flat) / 1e6).toFixed(1)}M`);
    expect(nextSummerLine(plan, [1_000_000, -8_000_000])).toMatch(/^2027-28: -\$8\.0M/);
    expect(nextSummerLine(undefined, [1, 2])).toBeUndefined();
    expect(nextSummerLine(plan, [1])).toBeUndefined();
  });
});
