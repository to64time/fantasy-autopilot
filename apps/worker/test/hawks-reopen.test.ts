/**
 * The Hawks lineup made again after its row ended (audit BUG-004), on PGlite: 9 AM saves lineup L1 at `auto`, Kyle
 * reverts it on Fantrax, and 3 PM wants L1 again: a new revision the run submits; never a lineup Kyle rejected, never in
 * observe mode.
 */
import { describe, expect, it } from "vitest";
import { actions, history, leagues, recordIntent, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { eq } from "drizzle-orm";
import { closeLineupsAlreadyBest, hawksLineupReopen, lineupStep } from "../src/trigger/hawks-daily";

const period = { season: 2027, date: "2026-11-03" };
const payload = { lineup: [{ slot: "G", playerId: "trae" }], moves: [{ playerId: "trae", name: "Trae Young", tipoff: "2026-11-04T00:00:00.000Z" }] };

describe("the Hawks lineup recorded again after its row ended", () => {
  it("a saved lineup Kyle reverted on Fantrax, or a failed one, is a new revision in recommend mode; a rejected one, or observe mode, is not", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hawks", name: "Atlanta Hawks", sport: "nba", platform: "fantrax" });
    const record = (mode: string) => recordIntent(db, { leagueId: "hawks", period, type: "set_lineup", payload, actor: "planner:hawks", reopenTerminal: hawksLineupReopen(mode) });
    const nine = await record("recommend");
    await transition(db, { actionId: nine.action.id, from: "proposed", to: "submitted", actor: "policy:auto" });
    await transition(db, { actionId: nine.action.id, from: "submitted", to: "confirmed", actor: "executor:fantrax", platformRef: "re-read" });
    // Observe mode never reopens.
    expect(await record("observe")).toMatchObject({ created: false, action: { id: nine.action.id } });
    // 3 PM: Fantrax differs again (Kyle reverted it), the plan wants L1 again.
    const three = await record("recommend");
    expect(three).toMatchObject({ created: true, revision: 2, reopenedFrom: nine.action.id, action: { status: "proposed" } });
    await transition(db, { actionId: three.action.id, from: "proposed", to: "submitted", actor: "policy:auto" });
    await transition(db, { actionId: three.action.id, from: "submitted", to: "failed", actor: "executor:fantrax", note: "Fantrax refused the change" });
    const preTip = await record("recommend");
    expect(preTip).toMatchObject({ created: true, revision: 3 });
    // Kyle rejected it (recommend level, by hand): never proposed again that day.
    await transition(db, { actionId: preTip.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
    await transition(db, { actionId: preTip.action.id, from: "awaiting_approval", to: "cancelled", actor: "kyle:link" });
    expect(await record("recommend")).toMatchObject({ created: false, action: { id: preTip.action.id, status: "cancelled" } });
    await close();
  });
});

describe("the day's lineup row after the plan (audit BUG-232, BUG-187)", () => {
  it("at `auto`, a row still waiting on Approve from before is submitted; at recommend it waits; a decided row is left alone", () => {
    expect(lineupStep({ created: true, status: "proposed" }, "auto")).toBe("auto");
    expect(lineupStep({ created: false, status: "proposed" }, "recommend")).toBe("alert");
    // Alerted at 9 AM while lineups were at recommend, then Kyle raised them to auto: the 3 PM run submits it.
    expect(lineupStep({ created: false, status: "awaiting_approval" }, "auto")).toBe("auto");
    expect(lineupStep({ created: false, status: "awaiting_approval" }, "recommend")).toBe("none");
    for (const status of ["alerted", "submitted", "confirmed", "cancelled"]) expect(lineupStep({ created: false, status }, "auto")).toBe("none");
  });

  it("a plan that finds the lineup already best closes the day's earlier rows: open ones cancelled, approved ones expired unsent", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hawks", name: "Atlanta Hawks", sport: "nba", platform: "fantrax" });
    const row = async (n: number, date = period.date) => (await recordIntent(db, { leagueId: "hawks", period: { ...period, date }, type: "set_lineup", payload: { n }, actor: "planner:hawks" })).action;
    const waiting = await row(1);
    await transition(db, { actionId: waiting.id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
    const approved = await row(2);
    await transition(db, { actionId: approved.id, from: "proposed", to: "submitted", actor: "kyle:link" });
    const saved = await row(3);
    await transition(db, { actionId: saved.id, from: "proposed", to: "submitted", actor: "kyle:link" });
    await transition(db, { actionId: saved.id, from: "submitted", to: "confirmed", actor: "executor:fantrax", platformRef: "re-read" });
    const tomorrow = await row(4, "2026-11-04");
    await transition(db, { actionId: tomorrow.id, from: "proposed", to: "submitted", actor: "kyle:link" });
    const closed = await closeLineupsAlreadyBest(db, { periodKey: waiting.periodKey, note: "the 3:00 PM plan found the lineup already best on Fantrax" });
    expect(closed).toEqual({ cancelled: [waiting.id], expired: [approved.id] });
    const status = async (id: string) => (await db.select().from(actions).where(eq(actions.id, id)))[0]!.status;
    expect([await status(waiting.id), await status(approved.id), await status(saved.id), await status(tomorrow.id)]).toEqual(["cancelled", "expired", "confirmed", "submitted"]);
    const ended = (await history(db, approved.id)).at(-1);
    expect(ended).toMatchObject({ fromStatus: "submitted", toStatus: "expired", actor: "planner:hawks", note: "the 3:00 PM plan found the lineup already best on Fantrax: not run" });
    await close();
  });
});
