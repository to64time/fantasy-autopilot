import { readFileSync } from "node:fs";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { type RegistryFileEntry, RegistryError, leagues, parseRegistry, readRegistry, seedRegistry, updateRegistry } from "../src/index";
import { openMemoryDb } from "../src/testing";

const root = new URL("../../../", import.meta.url).pathname;
const file = JSON.parse(readFileSync(`${root}leagues/leagues.json`, "utf8")) as { leagues: RegistryFileEntry[] };
const hype = file.leagues.find((l) => l.id === "hypeseason")!;
const hawks = file.leagues.find((l) => l.id === "hawks")!;

async function withLeagues() {
  const m = await openMemoryDb();
  await m.db.insert(leagues).values([
    { id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo", platformLeagueId: "751011", platformTeamId: "6" },
    { id: "hawks", name: "Atlanta Hawks (The Dynasty Association)", sport: "nba", platform: "fantrax", platformLeagueId: "42tulb4qmo1jpsta", platformTeamId: "ey8ec4urmo1jpsti" },
  ]);
  return m;
}

describe("league registry", () => {
  it("reads both leagues.json entries as they are committed", () => {
    const h = parseRegistry(hype, "hypeseason");
    expect(h.mode).toBe("recommend");
    expect(h.myTeam).toBe(6);
    expect(h.teamNames["6"]).toBe("HypeSeason");
    expect(Object.keys(h.teamNames)).toHaveLength(12);
    expect(h.waivers?.alert).toEqual({ day: "Tue", time: "18:00" });
    expect(h.schedule["7"]?.length).toBe(6);
    const a = parseRegistry(hawks, "hawks");
    expect(a).toMatchObject({ mode: "recommend", rulesetPath: "leagues/hawks/ruleset.v1.json", fitPath: null, teamNames: {}, schedule: {} });
  });

  it("refuses a malformed entry instead of guessing", () => {
    const base = { id: "x", rulesetPath: "leagues/x.json" };
    expect(() => parseRegistry({ ...base, mode: "auto" }, "x")).toThrow(RegistryError);
    expect(() => parseRegistry({ ...base, rulesetPath: "../secrets.json" }, "x")).toThrow(/not a path inside the repo/);
    expect(() => parseRegistry({ ...base, rulesetPath: "/etc/passwd" }, "x")).toThrow(/not a path inside the repo/);
    expect(() => parseRegistry({ ...base, teamNames: { one: "A" } }, "x")).toThrow(/not a team number/);
    expect(() => parseRegistry({ ...base, teamNames: { 1: "   " } }, "x")).toThrow(/1-60 characters/);
    expect(() => parseRegistry({ ...base, schedule: { 1: [[3, 3]] } }, "x")).toThrow(/two different team numbers/);
    expect(() => parseRegistry({ ...base, waivers: { alert: { day: "Tuesday", time: "18:00" } } }, "x")).toThrow(/day must be one of/);
    expect(() => parseRegistry({ ...base, waivers: { alert: { day: "Tue", time: "6pm" } } }, "x")).toThrow(/HH:MM/);
    expect(parseRegistry(base, "x")).toMatchObject({ mode: "observe", myTeam: null, fitPath: null });
  });

  it("a stored registry that no longer parses stops the seed with the flag that repairs it, and --registry-from-file replaces it with the file's values (audit B-18)", async () => {
    const { db, close } = await withLeagues();
    await seedRegistry(db, hype, { now: new Date("2026-10-22T00:00:00Z") });
    const [good] = await db.select().from(leagues).where(eq(leagues.id, "hypeseason"));
    // A value the current code rejects (a hand edit, a field renamed in a later release).
    await db.update(leagues).set({ registry: { ...good!.registry!, mode: "bogus" } as never }).where(eq(leagues.id, "hypeseason"));
    await expect(seedRegistry(db, hype)).rejects.toThrow(RegistryError);
    await expect(seedRegistry(db, hype)).rejects.toThrow(/mode must be one of.*--registry-from-file replaces it/);
    // Nothing was written by the refused seed.
    expect(((await db.select().from(leagues).where(eq(leagues.id, "hypeseason")))[0]!.registry as { mode?: string }).mode).toBe("bogus");
    const repaired = await seedRegistry(db, hype, { overwrite: true, now: new Date("2026-12-17T00:00:00Z") });
    expect(repaired.replacedUnreadable).toMatch(/mode must be one of/);
    expect(repaired.changed).toEqual(["mode", "myTeam", "rulesetPath", "fitPath", "schedule", "teamNames", "waivers"]);
    const [row] = await readRegistry(db);
    expect(row!.registry).toMatchObject({ mode: hype.mode, myTeam: hype.myTeam });
    // The next plain seed reads it again, with nothing to report.
    expect(await seedRegistry(db, hype)).toEqual({ registry: expect.anything(), changed: [], kept: [] });
    await close();
  });

  it("seeds from the file the first time, then follows the file for what the site cannot edit and keeps the site's edits", async () => {
    const { db, close } = await withLeagues();
    const first = await seedRegistry(db, hype, { now: new Date("2026-10-22T00:00:00Z") });
    expect(first.changed).toEqual(["mode", "myTeam", "rulesetPath", "fitPath", "schedule", "teamNames", "waivers"]);
    expect(first.registry.seededAt).toBe("2026-10-22T00:00:00.000Z");

    await updateRegistry(db, "hypeseason", { teamNames: { 7: "MoneyLine Mafia II" }, waiverAlert: { day: "Wed", time: "19:30" } }, "kyle", new Date("2026-10-23T00:00:00Z"));
    const again = await seedRegistry(db, { ...hype, mode: "observe" });
    expect(again.changed).toEqual(["mode"]);
    expect(again.kept).toEqual(["teamNames", "waivers"]);
    const [row] = await readRegistry(db);
    expect(row!.registry!.mode).toBe("observe");
    expect(row!.registry!.teamNames["7"]).toBe("MoneyLine Mafia II");
    expect(row!.registry!.waivers?.alert).toEqual({ day: "Wed", time: "19:30" });
    expect(row!.registry!.seededAt).toBe("2026-10-22T00:00:00.000Z");
    expect(row!.registry!.editedBy).toBe("kyle");

    const back = await seedRegistry(db, hype, { overwrite: true });
    expect(back.changed).toEqual(["mode", "teamNames", "waivers"]);
    const [restored] = await readRegistry(db);
    expect(restored!.registry!.teamNames["7"]).toBe("MoneyLine Mafia");
    expect(restored!.registry!.waivers?.alert).toEqual({ day: "Tue", time: "18:00" });
    await close();
  });

  it("writes nothing when the file and the database agree", async () => {
    const { db, close } = await withLeagues();
    await seedRegistry(db, hype);
    expect(await seedRegistry(db, hype)).toMatchObject({ changed: [], kept: [] });
    await close();
  });

  it("lists every league, HypeSeason first, with no registry until the seed has run", async () => {
    const { db, close } = await withLeagues();
    await seedRegistry(db, hawks);
    const rows = await readRegistry(db);
    expect(rows.map((r) => [r.id, r.registry ? "seeded" : "not seeded"])).toEqual([["hypeseason", "not seeded"], ["hawks", "seeded"]]);
    expect(rows[1]).toMatchObject({ sport: "nba", platform: "fantrax", platformTeamId: "ey8ec4urmo1jpsti" });
    await close();
  });

  it("a stored registry that does not parse costs only its own league, which reads as not seeded (audit BUG-208)", async () => {
    const { db, close } = await withLeagues();
    await seedRegistry(db, hype);
    await seedRegistry(db, hawks);
    // Written by hand (or by an older version) with a mode the parser refuses.
    await db.update(leagues).set({ registry: sql`jsonb_set(registry, '{mode}', '"auto"')` }).where(eq(leagues.id, "hawks"));
    const warned: Array<[string, Record<string, unknown>]> = [];
    const rows = await readRegistry(db, { warn: (m, d) => void warned.push([m, d]) });
    expect(rows.map((r) => [r.id, r.registry ? "seeded" : "not seeded"])).toEqual([["hypeseason", "seeded"], ["hawks", "not seeded"]]);
    expect(warned).toEqual([["league registry does not parse; read as not seeded", { league: "hawks", error: expect.stringMatching(/mode/) }]]);
    expect((await readRegistry(db)).map((r) => r.id)).toEqual(["hypeseason", "hawks"]);
    await close();
  });

  it("edits from the site: the name, known teams only, a removable waiver alert, nothing before the seed", async () => {
    const { db, close } = await withLeagues();
    await expect(updateRegistry(db, "hypeseason", { name: "Hype" }, "kyle")).rejects.toThrow(/no registry yet/);
    await seedRegistry(db, hype);
    await expect(updateRegistry(db, "hypeseason", { teamNames: { 13: "Ghost" } }, "kyle")).rejects.toThrow(/team 13 is not in this league/);
    await expect(updateRegistry(db, "hypeseason", { name: "" }, "kyle")).rejects.toThrow(/1-60 characters/);
    await expect(updateRegistry(db, "hypeseason", { waiverAlert: { day: "Tue", time: "25:00" } }, "kyle")).rejects.toThrow(/HH:MM/);
    const r = await updateRegistry(db, "hypeseason", { name: "  HypeSeason 2026 ", waiverAlert: null }, "kyle");
    expect(r.name).toBe("HypeSeason 2026");
    expect(r.registry.waivers).toBeUndefined();
    const [row] = await db.select().from(leagues).where(eq(leagues.id, "hypeseason"));
    expect(row!.name).toBe("HypeSeason 2026");
    await close();
  });
});
