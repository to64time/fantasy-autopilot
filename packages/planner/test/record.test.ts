import { describe, expect, it } from "vitest";
import { SITE_ACTOR } from "@fa/core";
import { actions, history, leagues, recordIntent, snapshots, transition } from "@fa/db";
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
    const pick = (add: string, drop: string, position = "DEF") => ({ type: "add_drop" as const, payload: { add, drop, position }, summary: `${position}: add ${add}, drop ${drop}` });
    const stream = (...picks: ReturnType<typeof pick>[]): Plan => ({ ...plan, intents: picks });
    const k = pick("K:1", "K:2", "K");
    const first = await recordPlan(db, stream(pick("DEF:A", "DEF:X"), k), { mode: "recommend" });
    expect(first.superseded).toBeUndefined();
    // The same plan again supersedes nothing; a new stream for the same dropped player closes the older row only.
    expect((await recordPlan(db, stream(pick("DEF:A", "DEF:X"), k), { mode: "recommend" })).superseded).toBeUndefined();
    const second = await recordPlan(db, stream(pick("DEF:B", "DEF:X"), k), { mode: "recommend" });
    expect(second.superseded).toEqual([first.actions[0]!.id]);
    const status = new Map((await db.select().from(actions)).map((r) => [r.id, r.status]));
    expect(status.get(first.actions[0]!.id)).toBe("cancelled");
    expect(status.get(first.actions[1]!.id)).toBe("proposed");
    expect(second.actions[1]!.id).toBe(first.actions[1]!.id);
    expect(status.get(second.actions[0]!.id)).toBe("proposed");
    expect((await history(db, first.actions[0]!.id)).at(-1)!.note).toMatch(/^superseded by .* a newer plan's pickup with the same player/);
    // An approved one is the executor's, never closed here.
    await transition(db, { actionId: second.actions[0]!.id, from: "proposed", to: "submitted", actor: "kyle:site" });
    expect((await recordPlan(db, stream(pick("DEF:C", "DEF:X"), k), { mode: "recommend" })).superseded).toBeUndefined();
    await close();
  });

  it("BUG-195: a newer plan closes every planner pickup of the week still waiting that it no longer proposes, shared player or not", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo" });
    const pick = (add: string, drop: string, position = "DEF") => ({ type: "add_drop" as const, payload: { add, drop, position }, summary: `${position}: add ${add}, drop ${drop}` });
    const first = await recordPlan(db, { ...plan, intents: [pick("DEF:A", "DEF:X"), pick("K:1", "K:2", "K"), pick("WR:1", "RB:9", "WR")] }, { mode: "recommend" });
    const [def, kick, wr] = first.actions.map((a) => a.id) as [string, string, string];
    // Kyle answered the WR pickup's alert on the site (still waiting on his second Approve): his, never closed here.
    await transition(db, { actionId: wr, from: "proposed", to: "awaiting_approval", actor: SITE_ACTOR, note: "drops a valuable player: one more Approve" });
    // A move Kyle built himself on the site, and another week's planner pickup: neither is this plan's to close.
    const own = await recordIntent(db, { leagueId: "hypeseason", period: plan.period, type: "add", payload: { add: "TE:7", drop: null, position: "TE" }, actor: SITE_ACTOR });
    const lastWeek = await recordIntent(db, { leagueId: "hypeseason", period: { season: 2026, week: 5 }, type: "add_drop", payload: { add: "DEF:Q", drop: "DEF:X", position: "DEF" }, actor: "planner" });
    // The DEF edge is gone and nothing replaces it: a plan with only the K stream (and its lineup).
    const later = await recordPlan(db, { ...plan, intents: [plan.intents[0]!, pick("K:1", "K:2", "K")] }, { mode: "recommend" });
    expect(later.superseded).toEqual([def]);
    const status = new Map((await db.select().from(actions)).map((r) => [r.id, r.status]));
    expect(status.get(def)).toBe("cancelled");
    expect(status.get(kick)).toBe("proposed");
    expect(status.get(wr)).toBe("awaiting_approval");
    expect(status.get(own.action.id)).toBe("proposed");
    expect(status.get(lastWeek.action.id)).toBe("proposed");
    expect((await history(db, def)).at(-1)).toMatchObject({ actor: "planner", note: "superseded: a newer plan no longer proposes this pickup" });
    // A plan with no pickup at all closes the K stream too.
    expect((await recordPlan(db, { ...plan, intents: [plan.intents[0]!] }, { mode: "recommend" })).superseded).toEqual([kick]);
    // Observe mode closes nothing of the recommending runs'.
    const again = await recordPlan(db, { ...plan, intents: [pick("DEF:B", "DEF:Y")] }, { mode: "recommend" });
    expect((await recordPlan(db, { ...plan, intents: [] }, { mode: "observe" })).superseded).toBeUndefined();
    expect((await db.select().from(actions)).find((r) => r.id === again.actions[0]!.id)!.status).toBe("proposed");
    await close();
  });

  it("a newer plan's lineup closes the week's older lineup still waiting on Kyle, never his own or an approved one (audit BUG-044)", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo" });
    const lineup = (playerId: string, at: string): Plan => ({ ...plan, generatedAt: at, intents: [{ type: "set_lineup", payload: { lineup: [{ slot: "QB", playerId }] }, summary: `Set lineup: ${playerId} at QB` }] });
    // The Sunday plan's lineup X is alerted; the T-90 plan's lineup Y (a player ruled out since) replaces it.
    const x = (await recordPlan(db, lineup("x", "2026-10-18T15:00:00Z"), { mode: "recommend" })).actions[0]!.id;
    await transition(db, { actionId: x, from: "proposed", to: "awaiting_approval", actor: "notifier" });
    const second = await recordPlan(db, lineup("y", "2026-10-18T18:30:00Z"), { mode: "recommend" });
    const y = second.actions[0]!.id;
    expect(second.superseded).toEqual([x]);
    const status = async () => new Map((await db.select().from(actions)).map((r) => [r.id, r.status]));
    expect((await status()).get(x)).toBe("cancelled");
    expect((await status()).get(y)).toBe("proposed");
    expect((await history(db, x)).at(-1)).toMatchObject({ actor: "planner", note: `superseded by ${y}, a newer plan's lineup for the week (Set lineup: y at QB)` });
    // The same plan again closes nothing; another week's lineup is not this plan's to close.
    expect((await recordPlan(db, lineup("y", "2026-10-18T18:35:00Z"), { mode: "recommend" })).superseded).toBeUndefined();
    const lastWeek = await recordIntent(db, { leagueId: "hypeseason", period: { season: 2026, week: 5 }, type: "set_lineup", payload: { lineup: [{ slot: "QB", playerId: "q" }] }, actor: "planner" });
    // A lineup Kyle answered on the site (still waiting) and one he approved are never closed by a newer plan.
    await transition(db, { actionId: y, from: "proposed", to: "awaiting_approval", actor: SITE_ACTOR, note: "one more Approve" });
    const z = (await recordPlan(db, lineup("z", "2026-10-18T19:00:00Z"), { mode: "recommend" })).actions[0]!.id;
    await transition(db, { actionId: z, from: "proposed", to: "submitted", actor: "kyle:site" });
    const last = await recordPlan(db, lineup("w", "2026-10-18T19:30:00Z"), { mode: "recommend" });
    expect(last.superseded).toBeUndefined();
    expect((await status()).get(y)).toBe("awaiting_approval");
    expect((await status()).get(z)).toBe("submitted");
    expect((await status()).get(lastWeek.action.id)).toBe("proposed");
    // A plan whose own lineup Kyle rejected closes nothing: the older one he left open stays his to answer.
    const w = last.actions[0]!.id;
    await transition(db, { actionId: w, from: "proposed", to: "cancelled", actor: "kyle:site", note: "rejected" });
    const v = (await recordPlan(db, lineup("v", "2026-10-18T19:40:00Z"), { mode: "recommend" })).actions[0]!.id;
    expect((await recordPlan(db, lineup("w", "2026-10-18T19:45:00Z"), { mode: "recommend" })).superseded).toBeUndefined();
    expect((await status()).get(v)).toBe("proposed");
    await close();
  });
});
