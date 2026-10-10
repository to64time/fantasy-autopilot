import { describe, expect, it } from "vitest";
import { applyPreferences, leagues, resolvePreferences } from "../src/index";
import { openMemoryDb } from "../src/testing";

const lookup = (p: { name: string; position: string }) => (p.name === "Caleb Williams" && p.position === "QB" ? { id: "00-caleb", name: "Caleb Williams" } : undefined);

describe("owner preferences", () => {
  it("resolves protected names to ids, keeps the rest verbatim and reports what it could not resolve", () => {
    const r = resolvePreferences(
      { protectedPlayers: [{ name: "Caleb Williams", position: "QB", note: "untouchable" }, { name: "Caleb Williams", position: "QB" }, { name: "Nobody Here", position: "RB" }], hiddenPickupPositions: ["QB"], declinedTrades: [{ team: 3, note: "declined Sep 30" }] },
      lookup,
    );
    expect(r.protectedPlayerIds).toEqual(["00-caleb"]);
    expect(r.protectedPlayers).toEqual([{ id: "00-caleb", name: "Caleb Williams", note: "untouchable" }]);
    expect(r.hiddenPickupPositions).toEqual(["QB"]);
    expect(r.declinedTrades).toEqual([{ team: 3, note: "declined Sep 30" }]);
    expect(r.pendingTrades).toEqual([]);
    expect(r.unresolved).toEqual([{ name: "Nobody Here", position: "RB", team: undefined }]);
  });
  it("writes the preferences into settings without touching the automation ladder, and refreshes on a second run", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo", platformLeagueId: "751011", platformTeamId: "6", settings: { strategy: "compete", automation: { set_lineup: "recommend" } } });
    const first = await applyPreferences(db, "hypeseason", resolvePreferences({ protectedPlayers: [{ name: "Caleb Williams", position: "QB" }], hiddenPickupPositions: ["QB"] }, lookup));
    expect(first).toEqual({ strategy: "compete", automation: { set_lineup: "recommend" }, protectedPlayerIds: ["00-caleb"], protectedPlayers: [{ id: "00-caleb", name: "Caleb Williams", note: undefined }], hiddenPickupPositions: ["QB"], declinedTrades: [], pendingTrades: [] });
    const second = await applyPreferences(db, "hypeseason", resolvePreferences({ hiddenPickupPositions: [] }, lookup));
    expect(second.protectedPlayerIds).toEqual([]);
    expect(second.automation).toEqual({ set_lineup: "recommend" });
    const [row] = await db.select().from(leagues);
    expect(row!.settings.hiddenPickupPositions).toEqual([]);
    await expect(applyPreferences(db, "nope", resolvePreferences({}, lookup))).rejects.toThrow(/not in the database/);
    await close();
  });
});
