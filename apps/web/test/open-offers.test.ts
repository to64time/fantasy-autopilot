/**
 * The open offers list on the Hawks' Trades page (build E; Kyle, Dec 3 2026): Done, Dead and Reopen find the row again
 * in the latest talk's conversations (never trusting the form for the offer), record it in the Hawks' settings, and the
 * rows read the record back: closed while the newest offer is the one closed. Nothing is sent.
 */
import { describe, expect, it } from "vitest";
import { leagues } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import type { OfferThread } from "@fa/planner/nba-open-offers";
import type { TradeOffer } from "@fa/planner/nba-trade-offers";
import { closeOfferRow, offerClosesOf, rowsOf } from "../lib/open-offers";

const DEN = "n8oc3tr2mo1jpstj";
const thread = (offerId: string, at: string): OfferThread => ({
  key: "D095YV7KX6U",
  teamId: DEN,
  teamName: "Denver Nuggets",
  channel: { id: "D095YV7KX6U", kind: "dm" },
  offers: [{ id: offerId, at, by: "them" }],
  last: { id: offerId, at, by: "them", text: "Matisse and Kuz for Patty and Zach Collins with a 1" },
});
const offer = (id: string, at: string): TradeOffer => ({ id, at, channel: { id: "D095YV7KX6U", kind: "dm" }, kind: "dm", teamId: DEN, teamName: "Denver Nuggets", author: "Denver Nuggets (Sam)", text: "…", versions: [{ give: ["thybulle"], get: ["collins"], givePicks: [], getPicks: [], giveNames: ["Matisse Thybulle"], getNames: ["Zach Collins"], unresolvedPicks: [] }], notes: [], unresolved: [], typos: [] });

async function setup() {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values([{ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: { automation: { set_lineup: "auto" } } }]);
  return h;
}

describe("Done, Dead and Reopen on the open offers list", () => {
  it("closes the row on its newest offer, reads it back closed, and a newer offer opens it again", async () => {
    const { db, close } = await setup();
    const t1 = thread("D095YV7KX6U:1", "2026-12-03T20:45:34Z");
    const now = new Date("2026-12-04T01:00:00Z");
    expect(await closeOfferRow(db, { leagueId: "hawks", key: t1.key, how: "dead", threads: [t1], now })).toEqual({ ok: true, text: "Denver Nuggets: marked Dead. It moves to the closed list until a newer offer comes in that conversation." });
    const closes = await offerClosesOf(db, "hawks");
    expect(closes).toEqual([{ key: t1.key, offerId: "D095YV7KX6U:1", teamId: DEN, teamName: "Denver Nuggets", how: "dead", at: now.toISOString(), by: expect.any(String) }]);
    expect(rowsOf({ offers: [offer("D095YV7KX6U:1", t1.offers[0]!.at)], sent: [], offerThreads: [t1] }, closes, now)[0]!.status).toBe("dead");
    // Denver's next offer in the same DM: open again, with no button pressed.
    const t2 = { ...t1, offers: [...t1.offers, { id: "D095YV7KX6U:2", at: "2026-12-04T02:00:00Z", by: "them" as const }] };
    expect(rowsOf({ offers: [offer("D095YV7KX6U:2", "2026-12-04T02:00:00Z")], sent: [], offerThreads: [t2] }, closes, now)[0]!.status).toBe("open");
    // Reopen clears the close; pressing it again changes nothing.
    expect((await closeOfferRow(db, { leagueId: "hawks", key: t1.key, how: "open", threads: [t1], now })).text).toBe("Denver Nuggets: open again.");
    expect(await offerClosesOf(db, "hawks")).toEqual([]);
    expect((await closeOfferRow(db, { leagueId: "hawks", key: t1.key, how: "open", threads: [t1], now })).text).toBe("Denver Nuggets: already open.");
    await close();
  });

  it("refuses a conversation no longer in the talk and a button that is none of the three, changing nothing", async () => {
    const { db, close } = await setup();
    const t1 = thread("D095YV7KX6U:1", "2026-12-03T20:45:34Z");
    expect((await closeOfferRow(db, { leagueId: "hawks", key: "D0SOMEOTHER", how: "done", threads: [t1] })).ok).toBe(false);
    expect((await closeOfferRow(db, { leagueId: "hawks", key: t1.key, how: "accept", threads: [t1] })).ok).toBe(false);
    expect(await offerClosesOf(db, "hawks")).toEqual([]);
    await close();
  });

  it("shows the old list until the worker has stored the conversations (no rows without them)", () => {
    expect(rowsOf({ offers: [offer("D095YV7KX6U:1", "2026-12-03T20:45:34Z")] }, [], new Date())).toEqual([]);
    expect(rowsOf(undefined, [], new Date())).toEqual([]);
  });
});
