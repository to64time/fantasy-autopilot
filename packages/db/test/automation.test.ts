import { describe, expect, it } from "vitest";
import { effectiveAutomation, firstLineupSave, leagues, recordIntent, settingsInForce, transition } from "../src/index";
import { openMemoryDb } from "../src/testing";

const ladder = { automation: { set_lineup: "recommend", add: "observe" }, automationAfterFirstSave: { set_lineup: "auto", add: "recommend" } } as const;

async function setup() {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values([
    { id: "hypeseason", name: "H", sport: "nfl", platform: "yahoo", settings: { ...ladder } },
    { id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: { automation: { set_lineup: "auto" } } },
  ]);
  return h;
}

async function lineup(db: Awaited<ReturnType<typeof setup>>["db"], leagueId: string, n: number, steps: Array<[string, string]>) {
  const r = await recordIntent(db, { leagueId, period: { season: 2026, week: 8 }, type: "set_lineup", payload: { n }, actor: "planner" });
  for (const [from, to] of steps) expect((await transition(db, { actionId: r.action.id, from: from as never, to: to as never, actor: "test", ...(to === "confirmed" ? { platformRef: "re-read" } : {}) })).ok).toBe(true);
  return r.action.id;
}

describe("the ladder in force", () => {
  it("the after-first-save levels sit on top of the stored ladder only once the save exists", () => {
    expect(effectiveAutomation(ladder, false)).toEqual({ set_lineup: "recommend", add: "observe" });
    expect(effectiveAutomation(ladder, true)).toEqual({ set_lineup: "auto", add: "recommend" });
    expect(effectiveAutomation({ automation: { set_lineup: "recommend" } }, true)).toEqual({ set_lineup: "recommend" });
    expect(effectiveAutomation({}, true)).toEqual({});
  });

  it("only an executor's save confirmed from the re-read opens it, for its own league", async () => {
    const { db, close } = await setup();
    expect(await firstLineupSave(db, "hypeseason")).toBeUndefined();
    expect((await settingsInForce(db, "hypeseason")).settings.automation).toEqual(ladder.automation);
    // Approved but never run, failed, or made by hand and matched by an import: none of these is a save.
    await lineup(db, "hypeseason", 1, [["proposed", "awaiting_approval"], ["awaiting_approval", "submitted"]]);
    await lineup(db, "hypeseason", 2, [["proposed", "submitted"], ["submitted", "failed"]]);
    await lineup(db, "hypeseason", 3, [["proposed", "alerted"], ["alerted", "reported_done"], ["reported_done", "confirmed"]]);
    await lineup(db, "hawks", 4, [["proposed", "submitted"], ["submitted", "confirmed"]]);
    expect(await firstLineupSave(db, "hypeseason")).toBeUndefined();
    const saved = await lineup(db, "hypeseason", 5, [["proposed", "awaiting_approval"], ["awaiting_approval", "submitted"], ["submitted", "confirmed"]]);
    const first = await firstLineupSave(db, "hypeseason");
    expect(first?.actionId).toBe(saved);
    const inForce = await settingsInForce(db, "hypeseason");
    expect(inForce.settings.automation).toEqual({ set_lineup: "auto", add: "recommend" });
    expect(inForce.settings.automationAfterFirstSave).toEqual(ladder.automationAfterFirstSave);
    expect(inForce.firstSave?.actionId).toBe(saved);
    // A league without the block is read as stored, and the ledger is not asked.
    expect(await settingsInForce(db, "hawks")).toEqual({ settings: { automation: { set_lineup: "auto" } } });
    // A later save does not move the date it opened.
    await lineup(db, "hypeseason", 6, [["proposed", "submitted"], ["submitted", "confirmed"]]);
    expect((await firstLineupSave(db, "hypeseason"))?.actionId).toBe(saved);
    await close();
  });
});
