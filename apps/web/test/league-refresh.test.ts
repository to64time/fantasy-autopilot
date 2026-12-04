/**
 * The Trades page's "Rosters and payrolls" card (Kyle's build B, Dec 3 2026: "Button + auto on trades", "2 a day",
 * "Only if it touches my offers"): the refresh button, the automatic refreshes used today, and what became of each feed
 * trade. Made-up rows in the worker's `hawks-refresh` shape.
 */
import { describe, expect, it } from "vitest";
import type { RefreshStateView } from "../components/HawksTrades";

const now = new Date("2026-12-03T23:30:00Z"); // 3:30 PM PST
const state: RefreshStateView = {
  day: "2026-12-03",
  auto: 1,
  trades: [
    { postId: "w0", at: "2026-12-03T15:00:00.000Z", line: "Old trade", status: "seen", attempts: 0 },
    { postId: "w1", at: "2026-12-03T20:00:00.000Z", line: "Golden State Warriors send Spencer Jones to Portland Trail Blazers for Ja Morant", status: "covered", attempts: 1, covered: { at: "2026-12-03T21:47:00.000Z", by: "refresh", reflected: true }, pushed: "2026-12-03T21:52:00.000Z" },
    { postId: "w2", at: "2026-12-03T22:10:00.000Z", line: "New Orleans Pelicans send Gary Harris to Portland Trail Blazers for 2027 2nd (POR)", status: "pending", attempts: 1, covered: { at: "2026-12-03T22:47:00.000Z", by: "refresh", reflected: false, notYet: ["Gary Harris"] } },
  ],
};

describe("the Rosters and payrolls card", async () => {
  const React = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { vi } = await import("vitest");
  vi.stubGlobal("React", React);
  const page = await import("../components/HawksTrades");
  const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();

  it("the button, today's count, the trades newest first with what became of each (the ones before the first read left out)", () => {
    const html = renderToStaticMarkup(React.createElement(page.LeagueRefresh, { state, mapAt: new Date("2026-12-03T22:47:00Z"), base: "/l/hawks/trades", now }));
    const t = text(html);
    expect(html).toContain('name="kind" value="league-refresh"');
    expect(html).toContain('name="back" value="/l/hawks/trades#refresh"');
    expect(t).toContain("Refresh rosters and payrolls");
    expect(t).toContain("(1 of 2 automatic refreshes today;");
    expect(t).not.toContain("Old trade");
    expect(t.indexOf("Gary Harris to Portland")).toBeLessThan(t.indexOf("Ja Morant"));
    expect(t).toContain("Thu, Dec 3, 2:10 PM PST · Fantrax did not show it at Thu, Dec 3, 2:47 PM PST (Gary Harris still with the old team): read again at a later hourly read");
    expect(t).toContain("Thu, Dec 3, 12:00 PM PST · read by a refresh, Thu, Dec 3, 1:47 PM PST, on Fantrax · pushed");
  });

  it("each status in a few words; a new day counts from zero", () => {
    const t = (o: Partial<RefreshStateView["trades"][number]>) => page.refreshStatus({ postId: "x", at: "2026-12-03T20:00:00.000Z", line: "", status: "pending", attempts: 0, ...o });
    expect(t({})).toBe("waiting for a refresh");
    expect(t({ status: "requested" })).toBe("refresh asked for");
    expect(t({ status: "capped" })).toBe("not refreshed (two today already): tonight's sweep");
    expect(t({ status: "covered", covered: { at: "2026-12-04T07:40:00.000Z", by: "nightly", reflected: false, notYet: ["A"] } })).toBe("read by the nightly sweep, Thu, Dec 3, 11:40 PM PST; Fantrax did not show it yet (tonight's sweep reads it again)");
    const html = renderToStaticMarkup(React.createElement(page.LeagueRefresh, { state, base: "/l/hawks/trades", now: new Date("2026-12-04T17:00:00Z") }));
    expect(text(html)).toContain("(0 of 2 automatic refreshes today;");
  });
});
