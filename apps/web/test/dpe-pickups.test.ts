/**
 * The DPE pickup list on the Hawks' Trades page (Kyle, Dec 6 2026: "Add a DPE pickup list"): the approved DPE, each
 * pickup linked to its grade with nothing sent, legal or unclear, and the empty case. Made-up rows in the snapshot's shape.
 */
import { describe, expect, it } from "vitest";
import type { DpePickups } from "@fa/planner/nba-brainstorm";

const pickups: DpePickups = {
  dpe: { player: "Ben Simmons", amount: 2_695_350 },
  rows: [
    { teamId: "cha", teamName: "Charlotte Hornets", id: "rent", name: "Good Rental", salary: 2_000_000, through: "2026-27", mePerGame: 0.84, themPerGame: -0.3, verdict: "legal" },
    { teamId: "bos", teamName: "Boston Celtics", id: "unk", name: "Unread Rental", salary: 2_500_000, mePerGame: 0.5, themPerGame: -0.1, verdict: "unclear", note: "if his contract expires this season" },
  ],
  skipped: 4,
};

describe("the DPE pickups section", async () => {
  const React = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { vi } = await import("vitest");
  vi.stubGlobal("React", React);
  const page = await import("../components/HawksTrades");
  const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();
  const at = new Date("2026-12-07T07:00:00Z");

  it("names the DPE, links each pickup to its grade with nothing sent, legal before unclear", () => {
    const html = renderToStaticMarkup(React.createElement(page.DpePickups, { pickups, at, league: "hawks" }));
    const t = text(html);
    expect(t).toContain("DPE pickups · Ben Simmons's $2.695M · 2");
    expect(html).toContain('href="/l/hawks/trades?team=cha&amp;get=rent"');
    expect(t).toContain("Good Rental · Charlotte Hornets · $2M, ends 2026-27 Legal under the DPE");
    expect(t).toContain("you +0.84 a game this season · them -0.30");
    expect(t).toContain("Unread Rental · Boston Celtics · $2.5M, deal end not read Unclear");
    expect(t).toContain("if his contract expires this season");
    expect(t).toContain("4 more below it");
    expect(t).toContain("press Used on the Cap tab");
  });

  it("says so when nothing below it helps", () => {
    const t = text(renderToStaticMarkup(React.createElement(page.DpePickups, { pickups: { ...pickups, rows: [], skipped: 0 }, at, league: "hawks" })));
    expect(t).toContain("No expiring contract below $2.695M adds a tenth of a point a game");
  });
});
