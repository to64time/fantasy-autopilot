import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyAutomation, applyPreferences, leagues, resolvePreferences } from "../src/index";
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
    expect(first).toEqual({ strategy: "compete", automation: { set_lineup: "recommend" }, protectedPlayerIds: ["00-caleb"], protectedPlayers: [{ id: "00-caleb", name: "Caleb Williams", note: undefined }], hiddenPickupPositions: ["QB"], declinedTrades: [], pendingTrades: [], injuryOverrides: [] });
    const second = await applyPreferences(db, "hypeseason", resolvePreferences({ hiddenPickupPositions: [] }, lookup));
    expect(second.protectedPlayerIds).toEqual([]);
    expect(second.automation).toEqual({ set_lineup: "recommend" });
    const [row] = await db.select().from(leagues);
    expect(row!.settings.hiddenPickupPositions).toEqual([]);
    await expect(applyPreferences(db, "nope", resolvePreferences({}, lookup))).rejects.toThrow(/not in the database/);
    await close();
  });
});

describe("the automation ladder from leagues.json", () => {
  it("writes the levels named, keeps the rest, refuses unknown types or levels, and leaves the preferences alone", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo", platformLeagueId: "751011", platformTeamId: "6", settings: { strategy: "compete", automation: { set_lineup: "observe", trade_propose: "off" }, hiddenPickupPositions: ["QB"] } });
    const next = await applyAutomation(db, "hypeseason", { set_lineup: "recommend", waiver_claim: "recommend", add_drop: "recommend" });
    expect(next.automation).toEqual({ set_lineup: "recommend", trade_propose: "off", waiver_claim: "recommend", add_drop: "recommend" });
    expect(next.hiddenPickupPositions).toEqual(["QB"]);
    await expect(applyAutomation(db, "hypeseason", { nope: "recommend" } as never)).rejects.toThrow(/unknown action type/);
    await expect(applyAutomation(db, "hypeseason", { add: "yes" } as never)).rejects.toThrow(/unknown level/);
    const [row] = await db.select().from(leagues);
    expect(row!.settings.automation).toEqual(next.automation); // the refused calls wrote nothing
    await expect(applyAutomation(db, "nope", { add: "recommend" })).rejects.toThrow(/not in the database/);
    await close();
  });
  it("writes the after-first-save block whole, removes it on null and keeps it when left out", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo", settings: { automation: { set_lineup: "recommend" } } });
    const a = await applyAutomation(db, "hypeseason", { add: "observe" }, { afterFirstSave: { set_lineup: "auto", add: "recommend" } });
    expect(a.automation).toEqual({ set_lineup: "recommend", add: "observe" });
    expect(a.automationAfterFirstSave).toEqual({ set_lineup: "auto", add: "recommend" });
    // Whole, not merged: a type the file drops from the block leaves it.
    expect((await applyAutomation(db, "hypeseason", {}, { afterFirstSave: { set_lineup: "auto" } })).automationAfterFirstSave).toEqual({ set_lineup: "auto" });
    expect((await applyAutomation(db, "hypeseason", { add: "observe" })).automationAfterFirstSave).toEqual({ set_lineup: "auto" });
    await expect(applyAutomation(db, "hypeseason", {}, { afterFirstSave: { set_lineup: "always" } as never })).rejects.toThrow(/automationAfterFirstSave: unknown level/);
    expect("automationAfterFirstSave" in (await applyAutomation(db, "hypeseason", {}, { afterFirstSave: null }))).toBe(false);
    const [row] = await db.select().from(leagues);
    expect(row!.settings.automationAfterFirstSave).toBeUndefined();
    await close();
  });
  it("the committed leagues.json carries only known types and levels, and never a trade type", () => {
    const cfg = JSON.parse(readFileSync(new URL("../../../leagues/leagues.json", import.meta.url), "utf8")) as { leagues: Array<{ id: string; mode: string; automation?: Record<string, string>; automationAfterFirstSave?: Record<string, string> }> };
    const hs = cfg.leagues.find((l) => l.id === "hypeseason")!;
    expect(["observe", "recommend"]).toContain(hs.mode);
    for (const [type, level] of Object.entries(hs.automation ?? {})) {
      expect(["set_lineup", "move_to_ir", "add", "drop", "add_drop", "waiver_claim"]).toContain(type);
      expect(["off", "observe", "recommend", "approve"]).toContain(level); // auto is a separate decision, never by file alone
    }
    // After the first confirmed save (Kyle, Oct 27 2026): lineups auto, everything else at most Approve.
    for (const [type, level] of Object.entries(hs.automationAfterFirstSave ?? {})) {
      expect(["set_lineup", "move_to_ir", "add", "drop", "add_drop", "waiver_claim"]).toContain(type);
      expect(type === "set_lineup" ? ["off", "observe", "recommend", "approve", "auto"] : ["off", "observe", "recommend", "approve"]).toContain(level);
    }
  });
});

describe("owner injury overrides", () => {
  const byId = (id: string) => (id === "00-caleb" ? { id: "00-caleb", name: "Caleb Williams" } : undefined);
  const lookup2 = (p: { name: string; position: string; team?: string }) => {
    if (p.name === "Caleb Williams" && p.position === "QB") return { id: "00-caleb", name: "Caleb Williams" };
    if (p.name === "Josh Allen" && p.position === "QB") return { id: "00-allen", name: "Josh Allen" };
    // A name shared across two positions: only resolvable with a position.
    if (p.name === "Lamar Jackson" && p.position === "QB") return { id: "00-lamar-qb", name: "Lamar Jackson" };
    if (p.name === "Lamar Jackson" && p.position === "WR") return { id: "00-lamar-wr", name: "Lamar Jackson" };
    return undefined;
  };
  it("resolves by canonical id, by name at a position, or by name alone when exactly one position matches; keeps the first entry per player", () => {
    const r = resolvePreferences(
      { injuryOverrides: [
        { player: "00-caleb", outThrough: 7, pReturn: 0.6, note: "public return date", date: "2026-10-14" },
        { player: "Josh Allen", outThrough: 6, pReturn: 1 },
        { player: "Lamar Jackson", position: "QB", team: "BAL", outThrough: 8, pReturn: 0.5 },
        { player: "Josh Allen", position: "QB", outThrough: 9, pReturn: 0.2 },
      ] },
      lookup2, byId,
    );
    expect(r.injuryOverrides).toEqual([
      { playerId: "00-caleb", name: "Caleb Williams", outThrough: 7, pReturn: 0.6, note: "public return date", date: "2026-10-14" },
      { playerId: "00-allen", name: "Josh Allen", outThrough: 6, pReturn: 1 },
      { playerId: "00-lamar-qb", name: "Lamar Jackson", outThrough: 8, pReturn: 0.5 },
    ]);
    expect(r.unresolvedOverrides).toEqual([]);
    expect(r.unresolved).toEqual([]);
  });
  it("lists what it could not resolve (unknown name, shared name without a position) and leaves the protected list alone", () => {
    const r = resolvePreferences(
      { protectedPlayers: [{ name: "Caleb Williams", position: "QB" }], injuryOverrides: [{ player: "Nobody Here", outThrough: 7, pReturn: 0.6 }, { player: "Lamar Jackson", outThrough: 7, pReturn: 0.6 }, { player: "Josh Allen", position: "RB", outThrough: 7, pReturn: 0.6 }] },
      lookup2, byId,
    );
    expect(r.injuryOverrides).toEqual([]);
    expect(r.unresolvedOverrides).toEqual([{ player: "Nobody Here", position: undefined, team: undefined }, { player: "Lamar Jackson", position: undefined, team: undefined }, { player: "Josh Allen", position: "RB", team: undefined }]);
    expect(r.protectedPlayerIds).toEqual(["00-caleb"]);
  });
  it("refuses a malformed timeline", () => {
    expect(() => resolvePreferences({ injuryOverrides: [{ player: "Josh Allen", outThrough: 0, pReturn: 0.5 }] }, lookup2, byId)).toThrow(/outThrough/);
    expect(() => resolvePreferences({ injuryOverrides: [{ player: "Josh Allen", outThrough: 6.5, pReturn: 0.5 }] }, lookup2, byId)).toThrow(/outThrough/);
    expect(() => resolvePreferences({ injuryOverrides: [{ player: "Josh Allen", outThrough: 6, pReturn: 1.5 }] }, lookup2, byId)).toThrow(/pReturn/);
    expect(() => resolvePreferences({ injuryOverrides: [{ player: "Josh Allen", outThrough: 6, pReturn: Number.NaN }] }, lookup2, byId)).toThrow(/pReturn/);
  });
  it("writes the overrides into settings and clears them on a run without any; leagues.json starts with none", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo", settings: { automation: { set_lineup: "recommend" } } });
    const first = await applyPreferences(db, "hypeseason", resolvePreferences({ injuryOverrides: [{ player: "Josh Allen", outThrough: 6, pReturn: 1 }] }, lookup2, byId));
    expect(first.injuryOverrides).toEqual([{ playerId: "00-allen", name: "Josh Allen", outThrough: 6, pReturn: 1 }]);
    expect(first.automation).toEqual({ set_lineup: "recommend" });
    const second = await applyPreferences(db, "hypeseason", resolvePreferences({}, lookup2, byId));
    expect(second.injuryOverrides).toEqual([]);
    await close();
    const root = new URL("../../../", import.meta.url).pathname;
    const cfg = (JSON.parse(readFileSync(`${root}leagues/leagues.json`, "utf8")) as { leagues: Array<{ id: string; preferences: Parameters<typeof resolvePreferences>[0] & { injuryOverridesNote?: string } }> }).leagues.find((l) => l.id === "hypeseason")!;
    expect(cfg.preferences.injuryOverrides).toEqual([]);
    expect(typeof cfg.preferences.injuryOverridesNote).toBe("string");
  });
});
