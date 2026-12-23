import { describe, expect, it } from "vitest";
import { exceptions, leagues, openExceptions, openExceptionsExcept, raiseException, recordIntent, resolveException, resolveOpenExceptions } from "../src/index";
import { openMemoryDb } from "../src/testing";

describe("exceptions", () => {
  it("jobs racing to raise the same exception open it once (audit BUG-053)", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hypeseason", name: "H", sport: "nfl", platform: "yahoo" });
    const results = await Promise.all(Array.from({ length: 6 }, () => raiseException(db, { leagueId: "hypeseason", kind: "login-challenge", message: "Yahoo asked for a sign-in" })));
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(new Set(results.map((r) => r.id)).size).toBe(1);
    const global = await Promise.all(Array.from({ length: 3 }, () => raiseException(db, { kind: "free-plan-limit", message: "80%" })));
    expect(global.filter((r) => r.created)).toHaveLength(1);
    await close();
  });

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
  it("with dedupeSince, one resolved since then counts as raised too (audit BUG-165)", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hawks", name: "A", sport: "nba", platform: "fantrax" });
    const t0 = new Date("2026-11-19T13:45:00Z");
    const a = await raiseException(db, { leagueId: "hawks", kind: "job-missed", message: "no map", blocks: false, at: t0, dedupeSince: new Date(t0.getTime() - 3 * 86_400_000) });
    expect(a.created).toBe(true);
    await resolveException(db, a.id, "resolved by Kyle on the site");
    const t1 = new Date(t0.getTime() + 15 * 60_000);
    expect(await raiseException(db, { leagueId: "hawks", kind: "job-missed", message: "no map", blocks: false, at: t1, dedupeSince: new Date(t1.getTime() - 3 * 86_400_000) })).toEqual({ id: a.id, created: false });
    // Without the option only an open one counts (the default, unchanged); older than the window, it is raised again.
    expect((await raiseException(db, { leagueId: "hawks", kind: "job-missed", message: "no map", blocks: false, at: t1, dedupeSince: new Date(t0.getTime() + 1) })).created).toBe(true);
    expect((await raiseException(db, { leagueId: "hawks", kind: "job-missed", message: "no map", blocks: false })).created).toBe(false);
    await close();
  });

  it("resolves an open exception once: a second tap or an unknown id changes nothing and says so (audit BUG-200)", async () => {
    const { db, close } = await openMemoryDb();
    const a = await raiseException(db, { kind: "free-plan-limit", message: "80%" });
    expect(await resolveException(db, a.id, "resolved by Kyle on the site")).toBe(true);
    const [first] = await db.select().from(exceptions);
    expect(await resolveException(db, a.id, "overridden by Kyle on the site", "overridden")).toBe(false);
    expect(await resolveException(db, "no-such-id", "resolved by Kyle on the site")).toBe(false);
    const [after] = await db.select().from(exceptions);
    expect(after).toEqual(first);
    expect(after).toMatchObject({ status: "resolved", resolution: "resolved by Kyle on the site" });
    await close();
  });

  it("resolves every open exception of one kind for one league, and says how many", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values([{ id: "hypeseason", name: "H", sport: "nfl", platform: "yahoo" }, { id: "hawks", name: "A", sport: "nba", platform: "fods" }]);
    await raiseException(db, { leagueId: "hypeseason", kind: "login-challenge", message: "Yahoo asked for a login at a" });
    await raiseException(db, { leagueId: "hypeseason", kind: "login-challenge", message: "Yahoo asked for a login at b" });
    await raiseException(db, { leagueId: "hypeseason", kind: "unverified-write", message: "check the page" });
    await raiseException(db, { leagueId: "hawks", kind: "login-challenge", message: "FODS login" });
    expect(await resolveOpenExceptions(db, "hypeseason", "login-challenge", "signed in again on the PC (login)")).toBe(2);
    expect(await resolveOpenExceptions(db, "hypeseason", "login-challenge", "again")).toBe(0);
    expect((await openExceptions(db, "hypeseason")).map((e) => e.kind)).toEqual(["unverified-write"]);
    expect((await openExceptions(db, "hawks")).map((e) => e.kind)).toEqual(["login-challenge"]);
    await close();
  });

  it("an alert that could not be sent never holds a league, even one raised before it was marked non-blocking", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hypeseason", name: "H", sport: "nfl", platform: "yahoo" });
    // As the Week 8 T-90 raised it on Oct 29 2026: no `blocks` at all.
    await raiseException(db, { leagueId: "hypeseason", kind: "alert-failed", message: "T-90 CAR@GB: 2 moves: the alert could not be sent (ntfy 429)" });
    expect(await openExceptions(db, "hypeseason")).toEqual([]);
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

  it("leaves out only the ones raised on a row of the types named; no row or another type still holds (audit X-08)", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hawks", name: "A", sport: "nba", platform: "fantrax" });
    const drop = await recordIntent(db, { leagueId: "hawks", period: { season: 2027, date: "2026-12-23" }, type: "gleague_drop", payload: { player: "Flowers" }, actor: "planner:gleague" });
    const lineup = await recordIntent(db, { leagueId: "hawks", period: { season: 2027, date: "2026-12-23" }, type: "set_lineup", payload: { lineup: [] }, actor: "planner:hawks" });
    const fods = await raiseException(db, { leagueId: "hawks", actionId: drop.action.id, kind: "unverified-write", message: "the drop was not confirmed" });
    expect((await openExceptionsExcept(db, "hawks", ["gleague_drop", "fa_offer"])).map((e) => e.id)).toEqual([]);
    // The FODS moves, reading openExceptions, are still held by it.
    expect((await openExceptions(db, "hawks")).map((e) => e.id)).toEqual([fods.id]);
    const onLineup = await raiseException(db, { leagueId: "hawks", actionId: lineup.action.id, kind: "unverified-write", message: "the lineup was not confirmed" });
    const noRow = await raiseException(db, { leagueId: "hawks", kind: "some-new-kind", message: "nobody listed this" });
    const global = await raiseException(db, { kind: "free-plan-limit", message: "80%" });
    const held = (await openExceptionsExcept(db, "hawks", ["gleague_drop", "fa_offer"])).map((e) => e.id).sort();
    expect(held).toEqual([onLineup.id, noRow.id, global.id].sort());
    // Nothing named: the same list as openExceptions.
    expect((await openExceptionsExcept(db, "hawks", [])).map((e) => e.id).sort()).toEqual([fods.id, ...held].sort());
    await close();
  });
});
