/**
 * Which rows a plan run alerts, on PGlite: a paused move type holds only its own moves (audit BUG-055); a T-90 run
 * alerts a row still `proposed` from the waiver run (BUG-022); an alert never carries a row that ended or was approved
 * already (BUG-004); a move that needs Kyle's own approval is never submitted by the planner.
 */
import { describe, expect, it } from "vitest";
import { deliveryFor, history, leagues, pause, recordIntent, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { dueByOf, mayAutoSubmit, readyForAlert, rowsToAlert, shouldAlertRun } from "../src/trigger/plan-and-alert";

const period = { season: 2026, week: 9 };

async function setup() {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo", settings: { automation: { set_lineup: "recommend", add_drop: "recommend" } } });
  const row = async (type: "set_lineup" | "add_drop" | "trade_respond", n: number) => (await recordIntent(h.db, { leagueId: "hypeseason", period, type, payload: { n }, actor: "planner" })).action.id;
  return { ...h, row };
}
const rec = (id: string, type: string, summary: string, extra: Partial<{ created: boolean; status: "proposed" | "awaiting_approval" | "cancelled"; approval: string }> = {}) => ({ id, type, summary, created: false, status: "proposed" as const, ...extra });

describe("plan-and-alert's rows", () => {
  it("a paused move type is recorded but not alerted; the other types still are (audit BUG-055)", async () => {
    const { db, close, row } = await setup();
    const lineup = rec(await row("set_lineup", 1), "set_lineup", "Set lineup");
    const pickup = rec(await row("add_drop", 2), "add_drop", "WR: add X");
    await pause(db, { leagueId: "hypeseason", actionType: "set_lineup", reason: "lineups by hand this week", createdBy: "kyle:site" });
    const r = await rowsToAlert(db, "hypeseason", [lineup, pickup], [{ summary: "Set lineup" }, { summary: "WR: add X" }]);
    expect(r.rows.map((a) => a.id)).toEqual([pickup.id]);
    expect(r.paused).toEqual(["set_lineup"]);
    // The waiver run alerts the pickups only.
    expect((await rowsToAlert(db, "hypeseason", [lineup, pickup], [{ summary: "WR: add X" }])).rows.map((a) => a.id)).toEqual([pickup.id]);
    await close();
  });

  it("a T-90 alerts what Kyle has not been alerted about: a row it recorded now, or one still proposed (audit BUG-022)", () => {
    const fromWaiverRun = rec("a", "set_lineup", "Set lineup", { created: false, status: "proposed" });
    const alertedBefore = rec("b", "set_lineup", "Set lineup", { created: false, status: "awaiting_approval" });
    const newRevision = rec("c", "set_lineup", "Set lineup", { created: true, status: "proposed" });
    expect(shouldAlertRun("recommend", true, [fromWaiverRun])).toBe(true);
    expect(shouldAlertRun("recommend", true, [alertedBefore])).toBe(false);
    expect(shouldAlertRun("recommend", true, [newRevision])).toBe(true);
    expect(shouldAlertRun("recommend", false, [alertedBefore])).toBe(true);
    expect(shouldAlertRun("observe", false, [newRevision])).toBe(false);
    expect(shouldAlertRun("recommend", false, [])).toBe(false);
  });

  it("an alert carries only rows waiting on Kyle with its buttons: never one that ended or was approved (audit BUG-004)", async () => {
    const { db, close, row } = await setup();
    const fresh = await row("set_lineup", 1);
    const waiting = await row("set_lineup", 2);
    await transition(db, { actionId: waiting, from: "proposed", to: "awaiting_approval", actor: "notifier" });
    const rejected = await row("set_lineup", 3);
    await transition(db, { actionId: rejected, from: "proposed", to: "cancelled", actor: "kyle:link" });
    const approved = await row("set_lineup", 4);
    await transition(db, { actionId: approved, from: "proposed", to: "submitted", actor: "kyle:link" });
    const byHand = await row("set_lineup", 5);
    await transition(db, { actionId: byHand, from: "proposed", to: "alerted", actor: "notifier" });
    const ids = [fresh, waiting, rejected, approved, byHand].map((id) => ({ id }));
    expect((await readyForAlert(db, ids, "approve", "T-90 CAR@GB")).map((a) => a.id)).toEqual([fresh, waiting]);
    expect((await history(db, fresh)).at(-1)).toMatchObject({ toStatus: "awaiting_approval", actor: "notifier", note: "T-90 CAR@GB" });
    // A by-hand alert takes a row left waiting for Approve once its type left the ladder.
    const trade = await row("trade_respond", 6);
    await transition(db, { actionId: trade, from: "proposed", to: "awaiting_approval", actor: "notifier" });
    expect((await readyForAlert(db, [{ id: trade }, { id: byHand }, { id: rejected }], "manual", "Sunday 8:30 plan")).map((a) => a.id)).toEqual([trade, byHand]);
    expect((await history(db, trade)).at(-1)).toMatchObject({ fromStatus: "awaiting_approval", toStatus: "alerted" });
    await close();
  });

  it("the planner never submits itself a move that needs Kyle's own approval", () => {
    expect(mayAutoSubmit({ type: "set_lineup" })).toBe(true);
    expect(mayAutoSubmit({ type: "add_drop" })).toBe(true);
    expect(mayAutoSubmit({ type: "add_drop", approval: "drops a valuable player: X" })).toBe(false);
    expect(mayAutoSubmit({ type: "trade_respond" })).toBe(false);
    expect(mayAutoSubmit({ type: "trade_propose" })).toBe(false);
  });
});

describe("a T-90 before an early kickoff rings through the quiet hours (audit BUG-085)", () => {
  // Sun Oct 25 2026 (PDT): a London game at 6:30 AM PT, its T-90 at 5:00 AM.
  const t90 = new Date("2026-10-25T12:00:00Z");
  const kickoff = "2026-10-25T13:30:00Z";
  const expires = new Date(t90.getTime() + 6 * 3_600_000);
  it("its decision is due at the kickoff, not when its buttons expire, so it rings", () => {
    expect(dueByOf({ lockAt: kickoff }, expires)).toEqual(new Date(kickoff));
    expect(deliveryFor({ group: "decision", dueBy: dueByOf({ lockAt: kickoff }, expires) }, "ring", t90)).toEqual({ delivery: "ring" });
    // Before the fix: due when the buttons expire (11 AM), held to 7 AM, after the lock.
    expect(deliveryFor({ group: "decision", dueBy: expires }, "ring", t90).delivery).toBe("held");
  });
  it("so do its held and stale warnings; a run with no kickoff keeps the buttons' expiry", () => {
    expect(deliveryFor({ group: "warning", dueBy: dueByOf({ lockAt: kickoff }) }, "ring", t90)).toEqual({ delivery: "ring" });
    expect(dueByOf({}, expires)).toEqual(expires);
    expect(dueByOf({})).toBeUndefined();
    expect(dueByOf({ lockAt: "2026-10-25T20:00:00Z" }, expires)).toEqual(new Date("2026-10-25T18:00:00Z"));
  });
});
