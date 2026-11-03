/**
 * Settings and registry edits made at the same moment (audit BUG-050): two quick 👎 taps, or a Settings save during a
 * reaction, each read the whole JSON column and wrote it back, so one edit was lost. Each edit now runs in a
 * transaction holding the league's row (SELECT ... FOR UPDATE), so both land.
 */
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { applyAutomation, applyPreferences, leagues, recordTradeReaction, seedRegistry, updateLadder, updatePreferences, updateRegistry } from "../src/index";
import { openMemoryDb } from "../src/testing";

const now = new Date("2026-10-31T18:00:00Z");
const reaction = (key: string) => ({ key, kind: "sell" as const, teamId: "por", teamName: "Portland", focus: "Kyle Kuzma", reason: "not-now" as const, date: "2026-10-31" });

async function setup() {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values([
    { id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: { automation: { set_lineup: "auto" } } },
    { id: "hypeseason", name: "H", sport: "nfl", platform: "yahoo", settings: { automation: { set_lineup: "recommend", add: "observe" } } },
  ]);
  return h;
}
const settings = async (db: Awaited<ReturnType<typeof setup>>["db"], id: string) => (await db.select().from(leagues)).find((l) => l.id === id)!.settings;

describe("concurrent settings edits (audit BUG-050)", () => {
  it("two reactions tapped together are both kept", async () => {
    const { db, close } = await setup();
    const r = await Promise.all([recordTradeReaction(db, "hawks", reaction("a"), "kyle:site", now), recordTradeReaction(db, "hawks", reaction("b"), "kyle:site", now)]);
    expect(r.map((x) => x.created)).toEqual([true, true]);
    expect((await settings(db, "hawks")).tradeReactions?.map((x) => x.key).sort()).toEqual(["a", "b"]);
    await close();
  });

  it("a Settings save during a reaction keeps both, and the site-edit stamps survive", async () => {
    const { db, close } = await setup();
    await Promise.all([
      updateLadder(db, "hawks", { set_lineup: "recommend" }, "kyle:site", now),
      recordTradeReaction(db, "hawks", reaction("c"), "kyle:site", now),
      updatePreferences(db, "hawks", { valuableMargin: 3 }, "kyle:site", now),
    ]);
    const s = await settings(db, "hawks");
    expect(s.automation?.set_lineup).toBe("recommend");
    expect(s.tradeReactions?.map((x) => x.key)).toEqual(["c"]);
    expect(s.valuableMargin).toBe(3);
    expect(s.siteEdits).toMatchObject({ automation: ["set_lineup"], preferences: ["valuableMargin"] });
    await close();
  });

  it("a seed's preferences and ladder written beside a site edit keep all three", async () => {
    const { db, close } = await setup();
    await Promise.all([
      applyAutomation(db, "hypeseason", { add: "recommend" }),
      applyPreferences(db, "hypeseason", { protectedPlayerIds: ["00-x"], protectedPlayers: [{ id: "00-x", name: "X" }], hiddenPickupPositions: [], declinedTrades: [], pendingTrades: [], unresolved: [] } as never),
      updatePreferences(db, "hypeseason", { stashMargin: 2 }, "kyle:site", now),
    ]);
    const s = await settings(db, "hypeseason");
    expect(s.automation).toEqual({ set_lineup: "recommend", add: "recommend" });
    expect(s.protectedPlayerIds).toEqual(["00-x"]);
    expect(s.stashMargin).toBe(2);
    await close();
  });

  it("two registry edits from the site at once keep both", async () => {
    const { db, close } = await setup();
    await seedRegistry(db, { id: "hypeseason", mode: "recommend", myTeam: 6, rulesetPath: "leagues/hypeseason/ruleset.v1.json", fitPath: "fixtures/models/nfl-v1.json", teamNames: { "1": "One", "2": "Two" }, schedule: {} }, { now });
    await Promise.all([updateRegistry(db, "hypeseason", { teamNames: { "1": "Uno" } }, "kyle:site", now), updateRegistry(db, "hypeseason", { teamNames: { "2": "Dos" } }, "kyle:site", now)]);
    const [row] = await db.select().from(leagues).where(eq(leagues.id, "hypeseason"));
    expect(row!.registry?.teamNames).toEqual({ "1": "Uno", "2": "Dos" });
    await close();
  });
});
