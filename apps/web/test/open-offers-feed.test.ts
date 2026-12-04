/**
 * The open offers list after a feed trade closed a row (Kyle, Dec 3 2026: "Offers close themselves", "Mine + others'
 * trades", "Push if not my trade"): the closed row says which trade closed it and keeps its Reopen. Made-up rows in the
 * planner's shape.
 */
import { describe, expect, it } from "vitest";
import type { OfferRow } from "@fa/planner";

const row = (o: Partial<OfferRow>): OfferRow =>
  ({
    thread: { key: "D_BOS", teamId: "bos", teamName: "Boston Celtics", channel: { id: "D_BOS", kind: "dm" }, offers: [{ id: "D_BOS:1", at: "2026-12-03T19:52:29.000Z", by: "me" }], last: { id: "D_BOS:1", at: "2026-12-03T19:52:29.000Z", by: "me", text: "an offer" } },
    offer: { id: "D_BOS:1", at: "2026-12-03T19:52:29.000Z", channel: { id: "D_BOS", kind: "dm" }, kind: "dm", teamId: "bos", teamName: "Boston Celtics", versions: [{ give: ["thybulle"], get: ["ball"], givePicks: [], getPicks: [], giveNames: ["Matisse Thybulle"], getNames: ["Lonzo Ball"], unresolvedPicks: [] }], notes: [], unresolved: [], typos: [], sent: true },
    by: "me",
    status: "open",
    move: "them",
    conflicts: [],
    ...o,
  }) as unknown as OfferRow;

describe("a row a feed trade closed", async () => {
  const React = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { vi } = await import("vitest");
  vi.stubGlobal("React", React);
  const page = await import("../components/HawksTrades");
  const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();

  it("says which trade closed it, keeps Reopen, and leaves Kyle's own closes as they were", () => {
    const note = "the trade of Thu, Dec 3, 7:01 PM PST: Atlanta Hawks send Matisse Thybulle to Boston Celtics for Lonzo Ball, 2030 2nd (BOS)";
    const closed = row({ status: "done", closed: { key: "D_BOS", offerId: "D_BOS:1", teamId: "bos", teamName: "Boston Celtics", how: "done", at: "2026-12-04T03:42:00.000Z", by: "auto:feed-trade", note } });
    const html = renderToStaticMarkup(React.createElement(page.OpenOffers, { rows: [closed], league: "hawks" }));
    const t = text(html);
    expect(t).toContain("Open offers · 0");
    expect(t).toContain("Done Thu, Dec 3, 7:42 PM PST");
    expect(t).toContain(`Closed by ${note}`);
    expect(html).toMatch(/<button type="submit" value="open"[^>]*name="how">Reopen</);
    const mine = row({ status: "dead", closed: { key: "D_BOS", offerId: "D_BOS:1", teamId: "bos", teamName: "Boston Celtics", how: "dead", at: "2026-12-04T03:17:10.353Z", by: "kyle:chat" } });
    expect(text(renderToStaticMarkup(React.createElement(page.OpenOffers, { rows: [mine], league: "hawks" })))).not.toContain("Closed by");
  });
});
