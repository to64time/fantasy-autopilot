import { describe, expect, it } from "vitest";
import { acquireLease, applyDecision, approvedSinceLastPass, leagues, recordIntent, recordNote, releaseLease, saveWakeup, takeWakeups, transition } from "../src/index";
import { openMemoryDb } from "../src/testing";

async function setup() {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values([
    { id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" },
    { id: "hypeseason", name: "H", sport: "nfl", platform: "yahoo" },
  ]);
  return h;
}

async function alerted(db: Awaited<ReturnType<typeof setup>>["db"], leagueId: string, n: number) {
  const r = await recordIntent(db, { leagueId, period: { season: 2027, date: "2026-10-24" }, type: "set_lineup", payload: { n }, actor: "planner" });
  await transition(db, { actionId: r.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
  return r.action.id;
}

describe("executor wakeups", () => {
  it("a token is taken once, only while unexpired, and only for the moves asked", async () => {
    const { db, close } = await setup();
    const a = await alerted(db, "hawks", 1);
    const b = await alerted(db, "hawks", 2);
    const now = new Date("2026-10-24T16:00:00Z");
    await saveWakeup(db, { actionId: a, taskId: "hawks-execute-now", token: "tok-a", expiresAt: new Date("2026-10-24T23:00:00Z") });
    await saveWakeup(db, { actionId: b, taskId: "hawks-execute-now", token: "tok-b", expiresAt: new Date("2026-10-24T15:00:00Z") });
    expect(await takeWakeups(db, [], { now })).toEqual([]);
    // b's expired; a's is handed out once (a second tap, e.g. Slack after ntfy, gets nothing).
    expect(await takeWakeups(db, [a, b], { now })).toEqual([{ actionId: a, taskId: "hawks-execute-now", token: "tok-a" }]);
    expect(await takeWakeups(db, [a], { now })).toEqual([]);
    // A re-alert replaces the token and makes it usable again.
    await saveWakeup(db, { actionId: a, taskId: "hawks-execute-now", token: "tok-a2", expiresAt: new Date("2026-10-24T23:00:00Z") });
    expect(await takeWakeups(db, [a], { now })).toEqual([{ actionId: a, taskId: "hawks-execute-now", token: "tok-a2" }]);
    await close();
  });

  it("approvedSinceLastPass sees a tap after the latest pass started, not a held move's note or another league's tap", async () => {
    const { db, close } = await setup();
    const nfl = await alerted(db, "hypeseason", 1);
    const nba = await alerted(db, "hawks", 1);
    expect(await approvedSinceLastPass(db, "hypeseason")).toBe(false);
    // No pass yet: an approval counts.
    await applyDecision(db, { actionIds: [nfl], decision: "approve", actor: "kyle:link" });
    expect(await approvedSinceLastPass(db, "hypeseason")).toBe(true);
    // A pass starts (the lease's last_pass_at) just after the tap: until it leaves a trace on the move, the tap may have
    // committed after the pass read the queue, so it still wakes (the race below).
    await acquireLease(db, "hypeseason", "pc:host:1");
    expect(await approvedSinceLastPass(db, "hypeseason")).toBe(true);
    // The pass held the move: a note, still submitted, does not wake the PC again.
    await recordNote(db, { actionId: nfl, status: "submitted", actor: "executor:yahoo", note: "held: page unavailable" });
    expect(await approvedSinceLastPass(db, "hypeseason")).toBe(false);
    // The Hawks' tap is the Hawks' business.
    await applyDecision(db, { actionIds: [nba], decision: "approve", actor: "kyle:link" });
    expect(await approvedSinceLastPass(db, "hypeseason")).toBe(false);
    // A new NFL tap after the pass wakes it; once the move leaves `submitted` it no longer does.
    const nfl2 = await alerted(db, "hypeseason", 2);
    await applyDecision(db, { actionIds: [nfl2], decision: "approve", actor: "kyle:slack" });
    expect(await approvedSinceLastPass(db, "hypeseason")).toBe(true);
    await transition(db, { actionId: nfl2, from: "submitted", to: "confirmed", actor: "executor:yahoo", platformRef: "re-read" });
    expect(await approvedSinceLastPass(db, "hypeseason")).toBe(false);
    await close();
  });

  it("a read pass started after a tap does not count it as handled: the PC still wakes for it (audit BUG-049)", async () => {
    const { db, close } = await setup();
    const id = await alerted(db, "hypeseason", 1);
    await acquireLease(db, "hypeseason", "pc:host:1", { now: new Date(Date.now() - 60_000) });
    await applyDecision(db, { actionIds: [id], decision: "approve", actor: "kyle:link" });
    expect(await approvedSinceLastPass(db, "hypeseason")).toBe(true);
    // The cloud's roster read takes the lease right after the tap: no move runs, so the tap still wakes the PC.
    await releaseLease(db, "hypeseason", "pc:host:1");
    expect((await acquireLease(db, "hypeseason", "cloud:read_1", { now: new Date(Date.now() + 1000), runsMoves: false })).ok).toBe(true);
    expect(await approvedSinceLastPass(db, "hypeseason")).toBe(true);
    // A pass that runs the moves does count it.
    await releaseLease(db, "hypeseason", "cloud:read_1");
    expect((await acquireLease(db, "hypeseason", "pc:host:1", { now: new Date(Date.now() + 60_000), runsMoves: true })).ok).toBe(true);
    expect(await approvedSinceLastPass(db, "hypeseason")).toBe(false);
    await close();
  });

  it("a tap that committed after the pass read the queue still wakes the PC, until the pass touches it or 30 s pass (audit, Nov 24)", async () => {
    const { db, close } = await setup();
    const id = await alerted(db, "hypeseason", 1);
    // The approval's transaction began just before the pass, and committed after the pass loaded its queue.
    await applyDecision(db, { actionIds: [id], decision: "approve", actor: "kyle:link" });
    await acquireLease(db, "hypeseason", "pc:host:1");
    expect(await approvedSinceLastPass(db, "hypeseason")).toBe(true);
    // Once a pass touched the move (a hold note at or after its start), it is handled.
    await recordNote(db, { actionId: id, status: "submitted", actor: "executor:yahoo", note: "held: page unavailable" });
    expect(await approvedSinceLastPass(db, "hypeseason")).toBe(false);
    // A tap more than 30 s before the pass started was there to see: no wake.
    const id2 = await alerted(db, "hypeseason", 2);
    await applyDecision(db, { actionIds: [id2], decision: "approve", actor: "kyle:link" });
    await releaseLease(db, "hypeseason", "pc:host:1");
    await acquireLease(db, "hypeseason", "pc:host:1", { now: new Date(Date.now() + 31_000) });
    expect(await approvedSinceLastPass(db, "hypeseason")).toBe(false);
    await close();
  });
});
