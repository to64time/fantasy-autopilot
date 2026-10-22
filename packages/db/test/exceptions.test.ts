import { describe, expect, it } from "vitest";
import { leagues, openExceptions, raiseException, resolveException } from "../src/index";
import { openMemoryDb } from "../src/testing";

describe("exceptions", () => {
  it("raises once per open identical exception, lists league + global ones, resolves", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hypeseason", name: "H", sport: "nfl", platform: "yahoo" });
    const a = await raiseException(db, { leagueId: "hypeseason", kind: "stale-data", message: "injuries 30h old" });
    const b = await raiseException(db, { leagueId: "hypeseason", kind: "stale-data", message: "injuries 30h old" });
    const g = await raiseException(db, { kind: "free-plan-limit", message: "Trigger.dev credit at 80%" });
    expect(a.created).toBe(true);
    expect(b).toEqual({ id: a.id, created: false });
    expect((await openExceptions(db, "hypeseason")).map((e) => e.kind).sort()).toEqual(["free-plan-limit", "stale-data"]);
    await resolveException(db, a.id, "re-fetched");
    expect((await openExceptions(db, "hypeseason")).map((e) => e.id)).toEqual([g.id]);
    await close();
  });

  it("leaves an informational exception (blocks: false) out of what blocks a league", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hawks", name: "A", sport: "nba", platform: "fantrax" });
    await raiseException(db, { leagueId: "hawks", kind: "stale-sources", message: "box scores 2 days behind", blocks: false });
    expect(await openExceptions(db, "hawks")).toEqual([]);
    const login = await raiseException(db, { leagueId: "hawks", kind: "login-required", message: "Fantrax asked for a login" });
    expect((await openExceptions(db, "hawks")).map((e) => e.id)).toEqual([login.id]);
    await close();
  });
});
