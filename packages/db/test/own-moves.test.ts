import { describe, expect, it } from "vitest";
import { heldLineup, leagues, recordIntent, transition } from "../src/index";
import { openMemoryDb } from "../src/testing";

describe("heldLineup", () => {
  it("is Kyle's newest site lineup of the week that is approved, saved or done by hand; never the planner's or a failed one", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hypeseason", name: "H", sport: "nfl", platform: "yahoo" });
    const period = { season: 2026, week: 8 };
    const lineup = (p: string) => ({ lineup: [{ slot: "QB", playerId: p }] });
    // the planner's lineup, submitted: not Kyle's
    const planner = await recordIntent(db, { leagueId: "hypeseason", period, type: "set_lineup", payload: lineup("planner"), actor: "planner" });
    await transition(db, { actionId: planner.action.id, from: "proposed", to: "submitted", actor: "policy:auto" });
    expect(await heldLineup(db, "hypeseason", "2026-w08")).toBeUndefined();
    // Kyle's, failed: holds nothing
    const failed = await recordIntent(db, { leagueId: "hypeseason", period, type: "set_lineup", payload: lineup("failed"), actor: "kyle:site" });
    await transition(db, { actionId: failed.action.id, from: "proposed", to: "submitted", actor: "kyle:site" });
    await transition(db, { actionId: failed.action.id, from: "submitted", to: "failed", actor: "executor:yahoo" });
    expect(await heldLineup(db, "hypeseason", "2026-w08")).toBeUndefined();
    // Kyle's, submitted: holds
    const mine = await recordIntent(db, { leagueId: "hypeseason", period, type: "set_lineup", payload: lineup("kyle"), actor: "kyle:site" });
    await transition(db, { actionId: mine.action.id, from: "proposed", to: "submitted", actor: "kyle:site" });
    expect(await heldLineup(db, "hypeseason", "2026-w08")).toMatchObject({ actionId: mine.action.id, lineup: [{ slot: "QB", playerId: "kyle" }] });
    // while it waits in `submitted` it has no save time; once confirmed it has (audit BUG-086)
    expect((await heldLineup(db, "hypeseason", "2026-w08"))!.savedAt).toBeUndefined();
    await transition(db, { actionId: mine.action.id, from: "submitted", to: "confirmed", actor: "executor:yahoo", platformRef: "re-read" });
    expect((await heldLineup(db, "hypeseason", "2026-w08"))!.savedAt).toBeInstanceOf(Date);
    // another week holds nothing
    expect(await heldLineup(db, "hypeseason", "2026-w09")).toBeUndefined();
    await close();
  });
});
