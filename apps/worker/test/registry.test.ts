import { describe, expect, it } from "vitest";
import { leagues, seedRegistry, updateRegistry } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { loadJobLeagues, planLeague, readLeagueFile } from "../src/lib/registry";

const root = new URL("../../../", import.meta.url).pathname;
const file = () => readLeagueFile(`${root}leagues/leagues.json`);

async function db() {
  const m = await openMemoryDb();
  await m.db.insert(leagues).values([
    { id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo", platformLeagueId: "751011", platformTeamId: "6" },
    { id: "hawks", name: "Atlanta Hawks", sport: "nba", platform: "fantrax", platformLeagueId: "42tulb4qmo1jpsta", platformTeamId: "ey8ec4urmo1jpsti" },
    { id: "gwinnett", name: "Gwinnett Stripers", sport: "mlb", platform: "fods", platformLeagueId: "22222222-2222-2222-2222-222222222222", platformTeamId: "1db017ca-548e-4e3c-a419-863e4981d64d" },
  ]);
  return m;
}

describe("the jobs' league list", () => {
  it("before the seed: every league from leagues.json, with a warning per league", async () => {
    const { db: d, close } = await db();
    const warnings: string[] = [];
    const out = await loadJobLeagues(d, { file, warn: (m) => warnings.push(m) });
    expect(out.map((l) => [l.id, l.sport, l.mode, l.source])).toEqual([["hypeseason", "nfl", "recommend", "file"], ["hawks", "nba", "recommend", "file"], ["gwinnett", "mlb", "recommend", "file"]]);
    expect(warnings).toHaveLength(3);
    expect(planLeague(out[0]!)).toMatchObject({ id: "hypeseason", myTeam: 6, rulesetPath: "leagues/hypeseason/ruleset.v1.json", fitPath: "fixtures/models/nfl-v1.json", waivers: { alert: { day: "Tue", time: "18:00" } } });
    await close();
  });

  it("after the seed: the database, including an edit made on the site, and the file is never read", async () => {
    const { db: d, close } = await db();
    for (const l of file()) await seedRegistry(d, l);
    await updateRegistry(d, "hypeseason", { waiverAlert: { day: "Wed", time: "19:00" } }, "kyle");
    const out = await loadJobLeagues(d, { file: () => { throw new Error("file read"); } });
    expect(out.map((l) => l.source)).toEqual(["database", "database", "database"]);
    expect(planLeague(out[0]!).waivers).toEqual({ alert: { day: "Wed", time: "19:00" } });
    expect(planLeague(out[0]!).schedule["7"]).toEqual(file().find((l) => l.id === "hypeseason")!.schedule!["7"]);
    await close();
  });

  it("an unreadable database or an empty one falls back to the file", async () => {
    const broken = { select: () => { throw new Error("connection refused"); } } as unknown as Parameters<typeof loadJobLeagues>[0];
    const warnings: string[] = [];
    expect((await loadJobLeagues(broken, { file, warn: (m) => warnings.push(m) })).map((l) => l.id)).toEqual(["hypeseason", "hawks", "gwinnett"]);
    expect(warnings[0]).toMatch(/unreadable/);
    const empty = await openMemoryDb();
    expect((await loadJobLeagues(empty.db, { file })).map((l) => l.source)).toEqual(["file", "file", "file"]);
    await empty.close();
  });

  it("the Hawks cannot be planned as an NFL league", async () => {
    const { db: d, close } = await db();
    for (const l of file()) await seedRegistry(d, l);
    const hawks = (await loadJobLeagues(d)).find((l) => l.id === "hawks")!;
    expect(() => planLeague(hawks)).toThrow(/no team number|no model fit/);
    // Nor the baseball team (Dec 11 2026): it has no team number and no NFL fit.
    const gwinnett = (await loadJobLeagues(d)).find((l) => l.id === "gwinnett")!;
    expect(() => planLeague(gwinnett)).toThrow(/no team number|no model fit/);
    await close();
  });
});
