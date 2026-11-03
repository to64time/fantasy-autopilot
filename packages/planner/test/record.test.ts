import { describe, expect, it } from "vitest";
import { actions, history, leagues, snapshots, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { recordPlan, stampAlertedRows, type Plan } from "../src/index";

const plan: Plan = {
  leagueId: "hypeseason", period: { season: 2026, week: 6 }, periodKey: "2026-w06", modelVersion: "nfl-forecast-v1", seed: 1,
  generatedAt: "2026-10-15T12:00:00Z", forecasts: {}, lineup: [], previousLineup: [], changes: [],
  myTotal: { mean: 80, sd: 15, p10: 60, p50: 80, p90: 100 }, winProbability: 0.52, streaming: [], scratches: [],
  intents: [
    { type: "set_lineup", payload: { lineup: [{ slot: "QB", playerId: "a" }] }, summary: "Set lineup" },
    { type: "add_drop", payload: { add: "DEF:NYJ", drop: "DEF:CIN", position: "DEF" }, summary: "Stream DEF" },
  ],
  notes: [],
};

describe("recordPlan", () => {
  it("stores the plan snapshot and the intents once, closed as observe-only", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo" });
    const first = await recordPlan(db, plan, { mode: "observe" });
    expect(first.actions.map((a) => a.created)).toEqual([true, true]);
    const rows = await db.select().from(actions);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.status === "cancelled")).toBe(true);
    expect((await history(db, rows[0]!.id)).map((e) => e.toStatus)).toEqual(["proposed", "cancelled"]);
    const second = await recordPlan(db, plan, { mode: "observe" });
    expect(second.actions.map((a) => a.created)).toEqual([false, false]);
    expect(await db.select().from(actions)).toHaveLength(2);
    expect(await db.select().from(snapshots)).toHaveLength(2); // every run keeps its own snapshot
    await close();
  });

  it("re-points an open row at the plan alerting it, so its summary and roster read are that plan's (audit BUG-002)", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo" });
    const first = await recordPlan(db, { ...plan, previousLineup: [{ slot: "BN", playerId: "a" }] }, { mode: "recommend" });
    const lineupId = first.actions[0]!.id;
    await transition(db, { actionId: lineupId, from: "proposed", to: "awaiting_approval", actor: "notifier" });
    // A later plan wants the same lineup from a newer read: same row, its own summary and base.
    const later: Plan = { ...plan, generatedAt: "2026-10-18T15:30:00Z", previousLineup: [{ slot: "WR", playerId: "a" }], intents: [{ ...plan.intents[0]!, summary: "Set lineup: a WR→QB" }, plan.intents[1]!] };
    const second = await recordPlan(db, later, { mode: "recommend" });
    expect(second.actions[0]).toMatchObject({ id: lineupId, created: false });
    expect(await stampAlertedRows(db, later, second, [lineupId])).toBe(1);
    const [row] = await db.select().from(actions).where((await import("drizzle-orm")).eq(actions.id, lineupId));
    expect(row!.provenance?.snapshotIds).toEqual([second.snapshotId]);
    expect((row!.explanation as { summary: string }).summary).toBe("Set lineup: a WR→QB");
    // Once Kyle approved it, a later plan never changes what he approved.
    await transition(db, { actionId: lineupId, from: "awaiting_approval", to: "submitted", actor: "kyle:slack" });
    const third = await recordPlan(db, { ...later, generatedAt: "2026-10-18T19:35:00Z" }, { mode: "recommend" });
    expect(await stampAlertedRows(db, later, third, [lineupId])).toBe(0);
    await close();
  });
});
