import { describe, expect, it } from "vitest";
import { actions, history, leagues, snapshots, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { planReopenRule, recordPlan, stampAlertedRows, type Plan } from "../src/index";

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

  it("proposes again a move whose row ended without reaching Yahoo, as a new revision; never one Kyle rejected (audit BUG-004)", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo" });
    const first = await recordPlan(db, plan, { mode: "recommend" });
    const [lineup, stream] = first.actions.map((a) => a.id) as [string, string];
    expect(first.actions.map((a) => a.status)).toEqual(["proposed", "proposed"]);
    // The lineup failed before anything was posted; Kyle rejected the stream.
    await transition(db, { actionId: lineup, from: "proposed", to: "submitted", actor: "kyle:link" });
    await transition(db, { actionId: lineup, from: "submitted", to: "failed", actor: "executor:yahoo", note: "not saved: Egbuka is locked" });
    await transition(db, { actionId: stream, from: "proposed", to: "cancelled", actor: "kyle:ntfy" });
    const second = await recordPlan(db, plan, { mode: "recommend" });
    expect(second.actions[0]).toMatchObject({ created: true, status: "proposed", reopenedFrom: lineup });
    expect(second.actions[0]!.id).not.toBe(lineup);
    expect(second.actions[1]).toMatchObject({ id: stream, created: false, status: "cancelled" });
    // Observe mode never reopens (each of its rows is closed at once).
    await transition(db, { actionId: second.actions[0]!.id, from: "proposed", to: "expired", actor: "policy" });
    const observed = await recordPlan(db, plan, { mode: "observe" });
    expect(observed.actions.map((a) => a.created)).toEqual([false, false]);
    await close();
  });

  it("a move that may already be on Yahoo is proposed again only from a roster read newer than its end, and only a lineup once confirmed", () => {
    const ended = new Date("2026-10-18T17:00:00Z");
    const row = (status: string) => ({ status, updatedAt: ended }) as never;
    const ending = (status: string, actor: string, note: string | null = null) => ({ fromStatus: "submitted" as const, toStatus: status as never, actor, note, at: ended });
    const before = new Date("2026-10-18T16:45:00Z");
    const after = new Date("2026-10-18T17:15:00Z");
    const lineupRule = (read?: Date) => planReopenRule({ type: "set_lineup" }, read);
    const pickupRule = (read?: Date) => planReopenRule({ type: "add_drop" }, read);
    // Never reached Yahoo: proposed again whatever the read.
    expect(lineupRule(before)(row("failed"), ending("failed", "executor:yahoo", "approval expired before execution"))).toBe(true);
    expect(pickupRule(undefined)(row("expired"), ending("expired", "policy"))).toBe(true);
    expect(lineupRule(before)(row("cancelled"), ending("cancelled", "planner", "superseded"))).toBe(true);
    // Kyle's own rejection: never.
    expect(lineupRule(after)(row("cancelled"), ending("cancelled", "kyle:site"))).toBe(false);
    // Confirmed lineup: only from a newer read (Yahoo changed since the save).
    expect(lineupRule(before)(row("confirmed"), ending("confirmed", "executor:yahoo"))).toBe(false);
    expect(lineupRule(after)(row("confirmed"), ending("confirmed", "executor:yahoo"))).toBe(true);
    expect(lineupRule(undefined)(row("confirmed"), ending("confirmed", "executor:yahoo"))).toBe(false);
    // A confirmed pickup (a waiver claim stays pending): never; one posted and not confirmed: only from a newer read.
    expect(pickupRule(after)(row("confirmed"), ending("confirmed", "executor:yahoo", "waiver claim placed for x"))).toBe(false);
    expect(pickupRule(before)(row("failed"), ending("failed", "executor:yahoo", "posted, the re-read did not show it"))).toBe(false);
    expect(pickupRule(after)(row("failed"), ending("failed", "executor:yahoo", "posted, the re-read did not show it"))).toBe(true);
  });

  it("BUG-132: a newer plan's pickup closes the week's older pickup still waiting that shares its add or drop", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo" });
    const stream = (add: string, drop: string): Plan => ({ ...plan, intents: [{ type: "add_drop", payload: { add, drop, position: "DEF" }, summary: `DEF: add ${add}, drop ${drop}` }] });
    const first = await recordPlan(db, stream("DEF:A", "DEF:X"), { mode: "recommend" });
    const other = await recordPlan(db, stream("K:1", "K:2"), { mode: "recommend" });
    expect(first.superseded ?? other.superseded).toBeUndefined();
    // The same plan again supersedes nothing; a new stream for the same dropped player closes the older row only.
    expect((await recordPlan(db, stream("DEF:A", "DEF:X"), { mode: "recommend" })).superseded).toBeUndefined();
    const second = await recordPlan(db, stream("DEF:B", "DEF:X"), { mode: "recommend" });
    expect(second.superseded).toEqual([first.actions[0]!.id]);
    const status = new Map((await db.select().from(actions)).map((r) => [r.id, r.status]));
    expect(status.get(first.actions[0]!.id)).toBe("cancelled");
    expect(status.get(other.actions[0]!.id)).toBe("proposed");
    expect(status.get(second.actions[0]!.id)).toBe("proposed");
    expect((await history(db, first.actions[0]!.id)).at(-1)!.note).toMatch(/^superseded by .* a newer plan's pickup with the same player/);
    // An approved one is the executor's, never closed here.
    await transition(db, { actionId: second.actions[0]!.id, from: "proposed", to: "submitted", actor: "kyle:site" });
    expect((await recordPlan(db, stream("DEF:C", "DEF:X"), { mode: "recommend" })).superseded).toBeUndefined();
    await close();
  });
});
