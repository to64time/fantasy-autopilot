/**
 * The scouting reports in the worker (Kyle, Dec 27 2026: "Hawks GM scouting reports"). Made-up teams and players only:
 * the real reports live in the database.
 */
import { describe, expect, it } from "vitest";
import { actions, leagues } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { parseMarketTrade } from "@fa/planner";
import { allTrades, pendingPitches, scoutValues } from "../src/lib/hawks-scouting";
import { recordPitch } from "../src/lib/pitch-send";

const line = (s: string) => `:left_right_arrow: *Trade* — ${s} /nba/trades`;

describe("the scouting's inputs", () => {
  it("the archive's trades and the talk's, once each, the first sighting kept", () => {
    const a = parseMarketTrade(line("Denver Nuggets send Player One to Utah Jazz for Player Two."), "2026-12-02T10:00:00Z")!;
    const later = parseMarketTrade(line("Denver Nuggets send Player One to Utah Jazz for Player Two."), "2026-12-03T10:00:00Z")!;
    const b = parseMarketTrade(line("Utah Jazz send Player Three to Denver Nuggets for 2028 2nd (DEN)."), "2026-11-01T10:00:00Z")!;
    expect(allTrades([later], [a, b]).map((t) => t.at)).toEqual(["2026-11-01T10:00:00Z", "2026-12-02T10:00:00Z"]);
  });

  it("each player's market value and age by name", () => {
    const values = [{ teamId: "den", dynasty: { values: [{ id: "p1", age: 24 }] } }] as never;
    const assets = () => [{ id: "p1", name: "Player One", kind: "player" as const, values: [410, 1500] }, { id: "k", name: "2028 1st (DEN)", kind: "pick" as const, values: [0, 300] }];
    const of = scoutValues({ values, assets, gamesLeft: 41 });
    expect(of("player one")).toEqual({ value: 1160, age: 24 });
    expect(of("2028 1st (DEN)")).toBeUndefined();
  });

  it("the pitches waiting for Kyle's Approve, not the replies", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" });
    const base = { channel: "slack-dm" as const, to: "D0000000001", teamId: "den", team: "DEN" };
    const now = new Date("2026-12-27T20:00:00Z");
    await recordPitch(db, { payload: { ...base, text: "Would you do A for B?", ideaKey: "sell:a:den", give: ["Player A"], get: ["Player B"] }, day: "2026-12-27", outcome: "ask", now, explanation: "x" });
    await recordPitch(db, { payload: { ...base, text: "Not for me.", ideaKey: "reply:x", give: [], get: [], replyTo: "D0000000001:1.1", reply: "decline" }, day: "2026-12-27", outcome: "ask", now, explanation: "x", actor: "counter-autopilot" });
    expect((await db.select().from(actions)).length).toBe(2);
    expect(await pendingPitches(db)).toEqual([{ teamId: "den", at: expect.any(String), line: "Player A for Player B" }]);
    await close();
  });
});
