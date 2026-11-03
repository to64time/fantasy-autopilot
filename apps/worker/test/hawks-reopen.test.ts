/**
 * The Hawks lineup made again after its row ended (audit BUG-004), on PGlite: 9 AM saves lineup L1 at `auto`, Kyle
 * reverts it on Fantrax, and 3 PM wants L1 again: a new revision the run submits; never a lineup Kyle rejected, never in
 * observe mode.
 */
import { describe, expect, it } from "vitest";
import { leagues, recordIntent, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { hawksLineupReopen } from "../src/trigger/hawks-daily";

const period = { season: 2027, date: "2026-11-03" };
const payload = { lineup: [{ slot: "G", playerId: "trae" }], moves: [{ playerId: "trae", name: "Trae Young", tipoff: "2026-11-04T00:00:00.000Z" }] };

describe("the Hawks lineup recorded again after its row ended", () => {
  it("a saved lineup Kyle reverted on Fantrax, or a failed one, is a new revision in recommend mode; a rejected one, or observe mode, is not", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hawks", name: "Atlanta Hawks", sport: "nba", platform: "fantrax" });
    const record = (mode: string) => recordIntent(db, { leagueId: "hawks", period, type: "set_lineup", payload, actor: "planner:hawks", reopenTerminal: hawksLineupReopen(mode) });
    const nine = await record("recommend");
    await transition(db, { actionId: nine.action.id, from: "proposed", to: "submitted", actor: "policy:auto" });
    await transition(db, { actionId: nine.action.id, from: "submitted", to: "confirmed", actor: "executor:fantrax" });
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
