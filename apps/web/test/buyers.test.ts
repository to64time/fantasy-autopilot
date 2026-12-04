/**
 * The buyer screen on the Hawks' Trades page (Kyle's build D, Dec 3 2026: "Trades page section", "Picks first", "Sell
 * list, nightly", "Page only"): the player picker, each team's deal as a link to its grade, its needs, band, the picks it
 * can trade alone, the salary back that works alone, and why a team has no deal. Made-up rows in the snapshot's shape.
 */
import { describe, expect, it } from "vitest";
import type { Buyers } from "@fa/planner/nba-brainstorm";

const v = (get: string[], getNames: string[], o: Record<string, unknown> = {}) => ({ label: "expected" as const, give: ["thybulle"], get, giveNames: ["Matisse Thybulle"], getNames, mePerGame: 0.4, mePerGameToday: 0.1, themPerGame: 0.2, salary: { verdict: "legal" as const }, ...o });
const buyers: Buyers = {
  teams: [
    { teamId: "cha", name: "Charlotte Hornets", timeline: "rebuilder", needs: ["F"], payroll: 150_000_000, band: "under-cap", picks: [{ id: "pick:2027|1|CHA", name: "2027 1st (CHA)", year: 2027, round: 1, locked: "stepien" }, { id: "pick:2027|2|CHA", name: "2027 2nd (CHA)", year: 2027, round: 2 }], shopping: ["Miles Bridges"] },
    { teamId: "bos", name: "Boston Celtics", timeline: "contender", needs: [], payroll: 205_000_000, band: "tax", picks: [], shopping: [] },
    { teamId: "emp", name: "Empty Team", timeline: "middle", needs: ["G"], picks: [], shopping: [] },
  ],
  screens: [
    {
      focus: { id: "thybulle", name: "Matisse Thybulle", salary: 11_000_000, through: "2026-27", positions: ["G", "F"] },
      rows: [
        { teamId: "cha", deal: "expected", version: v(["pick:2027|2|CHA"], ["2027 2nd (CHA)"], { mePerGameNet: 0.62 }), firsts: 0, seconds: 1, pickValue: 400, me: 0.62, fits: ["F"], payrollAfter: 161_000_000, bandAfter: "under-cap", takeBack: [{ id: "x", name: "Vet Guard", salary: 9_000_000, through: "2026-27", expiring: true, verdict: "legal" }], notes: [] },
        { teamId: "bos", deal: "best-for-you", version: { ...v(["kid"], ["Kid Wing"]), label: "best-for-you", themPerGame: -0.4 }, firsts: 0, seconds: 0, pickValue: 0, me: 1.1, fits: [], takeBack: [], reason: "no version leaves Boston Celtics even: the best for you costs them 0.40 a game", notes: ['you marked Boston Celtics "wrong team"'] },
        { teamId: "emp", deal: "none", firsts: 0, seconds: 0, pickValue: 0, fits: [], takeBack: [], reason: "Empty Team has nothing to send back: no picks, rising young players or salary to match", notes: [] },
      ],
    },
    { focus: { id: "kuzma", name: "Kyle Kuzma", salary: 35_000_000, through: "2026-27" }, rows: [] },
  ],
};

describe("the Buyers section", async () => {
  const React = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { vi } = await import("vitest");
  vi.stubGlobal("React", React);
  const page = await import("../components/HawksTrades");
  const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();
  const at = new Date("2026-12-04T11:00:00Z");

  it("shows the player picked, every team in the snapshot's order, each deal linked to its grade", () => {
    const html = renderToStaticMarkup(React.createElement(page.Buyers, { buyers, sell: "thybulle", at, base: "/l/hawks/trades", league: "hawks" }));
    const t = text(html);
    expect(t).toContain("Buyers · Matisse Thybulle · 1 of 3 teams even");
    expect(html).toContain('action="/l/hawks/trades#buyers"');
    expect(html).toMatch(/<option value="thybulle" selected="">Matisse Thybulle · \$11M through 2026-27<\/option><option value="kuzma">Kyle Kuzma · \$35M through 2026-27<\/option>/);
    expect(t.indexOf("Charlotte Hornets")).toBeLessThan(t.indexOf("Boston Celtics"));
    expect(t.indexOf("Boston Celtics")).toBeLessThan(t.indexOf("Empty Team"));
    expect(html).toContain('href="/l/hawks/trades?team=cha&amp;give=thybulle&amp;tpicks=2027%7C2%7CCHA"');
    expect(t).toContain("Charlotte Hornets Even for them · rebuilder · needs F (Matisse Thybulle plays F) · under the soft cap");
    expect(t).toContain("Matisse Thybulle for 2027 2nd (CHA) · you +0.62 a game after salary · them +0.20 · salary legal · their payroll after $161M (under the soft cap)");
    expect(t).toContain("Picks it can trade: 2027 2nd (CHA); locked alone (Stepien): 2027 1st (CHA)");
    expect(t).toContain("Salary back that works alone: Vet Guard ($9M, expiring)");
    expect(t).toContain("Shopping on Slack: Miles Bridges");
  });

  it("says why a team only costs itself or has no deal, and keeps Kyle's reactions on the row", () => {
    const t = text(renderToStaticMarkup(React.createElement(page.Buyers, { buyers, sell: "thybulle", at, base: "/l/hawks/trades", league: "hawks" })));
    expect(t).toContain("Boston Celtics Costs them · contender · no need on the map · in the luxury tax");
    expect(t).toContain("no version leaves Boston Celtics even: the best for you costs them 0.40 a game");
    expect(t).toContain('you marked Boston Celtics "wrong team"');
    expect(t).toContain("Empty Team No deal · middle · needs G");
    expect(t).toContain("Empty Team has nothing to send back");
    expect(t).toContain("Picks it can trade: none");
  });

  it("falls back to the first player on the list for an unknown or missing pick", () => {
    const t = text(renderToStaticMarkup(React.createElement(page.Buyers, { buyers, sell: "nobody", at, base: "/l/hawks/trades", league: "hawks" })));
    expect(t).toContain("Buyers · Matisse Thybulle");
  });
});
