import { readFileSync } from "node:fs";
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
  it("carries trade notes with players by name (ATMFL's declined pairs) through unchanged, and leagues.json holds them in that shape", () => {
    const note = { give: ["Justin Herbert"], get: ["Trey McBride"], date: "2026-09-24", note: "owner declined" };
    const r = resolvePreferences({ declinedTrades: [note], pendingTrades: [{ team: 7, give: ["Kyren Williams"], get: ["James Cook"] }] }, lookup);
    expect(r.declinedTrades).toEqual([note]);
    expect(r.pendingTrades).toEqual([{ team: 7, give: ["Kyren Williams"], get: ["James Cook"] }]);
    const root = new URL("../../../", import.meta.url).pathname;
    const cfg = (JSON.parse(readFileSync(`${root}leagues/leagues.json`, "utf8")) as { leagues: Array<{ id: string; preferences: Parameters<typeof resolvePreferences>[0] }> }).leagues.find((l) => l.id === "hypeseason")!;
    const declined = resolvePreferences(cfg.preferences, lookup).declinedTrades;
    expect(declined.map((n) => [n.give, n.get, n.date])).toEqual([[["Justin Herbert"], ["Trey McBride"], "2026-09-24"], [["Caleb Williams"], ["Trey McBride"], "2026-09-24"]]);
    for (const n of declined) expect(typeof n.note).toBe("string");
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
