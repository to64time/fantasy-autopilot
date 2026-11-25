/**
 * Kyle's own moves from the site (BUILD-QUEUE item 8) on PGlite: an illegal lineup is refused before anything is
 * recorded; a legal one is sent on his tap (submitted by kyle:site), replaces the plan's lineups waiting on him and
 * holds for the week; a move whose type is off the ladder waits by hand; a valuable player's drop waits for one more
 * Approve; a protected player is refused.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type LeagueSettings, actions, heldLineup, history, leagues, recordIntent, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { requireRuleset } from "@fa/rules";
import { eq } from "drizzle-orm";
import { ownMoveStatus, ownPickup, ownTradeProposal, setOwnLineup } from "../lib/own-moves";

const root = new URL("../../../", import.meta.url).pathname;
const ruleset = requireRuleset(JSON.parse(readFileSync(`${root}leagues/hypeseason/ruleset.v1.json`, "utf8")));
const names: Record<string, string> = { qa: "Caleb Williams", qb: "Justin Herbert", r1: "RB One", w1: "WR One", t1: "TE One", fa: "Free Agent" };
const nameOf = (id: string) => names[id] ?? id;
const roster = [
  { id: "qa", positions: ["QB"] }, { id: "qb", positions: ["QB"] }, { id: "r1", positions: ["RB"] }, { id: "w1", positions: ["WR"] }, { id: "t1", positions: ["TE"], locked: true },
];
const previous = [{ slot: "QB", playerId: "qa" }, { slot: "BN", playerId: "qb" }, { slot: "RB", playerId: "r1" }, { slot: "WR", playerId: "w1" }, { slot: "TE", playerId: "t1" }];
const swapQbs = previous.map((a) => (a.playerId === "qa" ? { ...a, slot: "BN" } : a.playerId === "qb" ? { ...a, slot: "QB" } : a));

async function setup(automation: LeagueSettings["automation"]) {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values({ id: "hypeseason", name: "H", sport: "nfl", platform: "yahoo", settings: { automation } });
  return h;
}
const lineupInput = (lineup: typeof previous) => ({ leagueId: "hypeseason", periodKey: "2026-w08", ruleset, roster, previous, lineup, nameOf });

describe("ownMoveStatus", () => {
  it("sends on the tap where the ladder lets an executor run the type, by hand where it does not, Approve for a valuable drop", () => {
    expect(ownMoveStatus("recommend")).toBe("submitted");
    expect(ownMoveStatus("auto")).toBe("submitted");
    expect(ownMoveStatus("observe")).toBe("alerted");
    expect(ownMoveStatus(undefined)).toBe("alerted");
    expect(ownMoveStatus("recommend", { valuableDrop: "a starter" })).toBe("awaiting_approval");
    expect(ownMoveStatus("observe", { valuableDrop: "a starter" })).toBe("alerted");
  });
});

describe("Kyle's lineup", () => {
  it("refuses an illegal lineup before anything is recorded, naming the players", async () => {
    const { db, close } = await setup({ set_lineup: "recommend" });
    const twoQbs = previous.map((a) => (a.playerId === "qb" ? { ...a, slot: "QB" } : a));
    const r = await setOwnLineup(db, lineupInput(twoQbs));
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/^Not saved: Slot QB has 2 players; it holds 1/);
    const ineligible = previous.map((a) => (a.playerId === "r1" ? { ...a, slot: "QB" } : a.playerId === "qa" ? { ...a, slot: "BN" } : a));
    expect((await setOwnLineup(db, lineupInput(ineligible))).text).toContain("RB One (RB) cannot play QB");
    const lockedMoved = previous.map((a) => (a.playerId === "t1" ? { ...a, slot: "BN" } : a));
    expect((await setOwnLineup(db, lineupInput(lockedMoved))).text).toContain("TE One is locked in TE");
    expect(await db.select().from(actions)).toHaveLength(0);
    await close();
  });

  it("a legal lineup is sent on his tap, replaces the plan's lineup waiting on him, and holds for the week", async () => {
    const { db, close } = await setup({ set_lineup: "recommend" });
    const plan = await recordIntent(db, { leagueId: "hypeseason", period: { season: 2026, week: 8 }, type: "set_lineup", payload: { lineup: previous }, actor: "planner" });
    await transition(db, { actionId: plan.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
    const r = await setOwnLineup(db, lineupInput(swapQbs));
    expect(r).toMatchObject({ ok: true, status: "submitted" });
    expect(r.text).toMatch(/^Your lineup: Caleb Williams QB→BN, Justin Herbert BN→QB\. Sent to the executor/);
    expect((await history(db, r.actionId!)).map((e) => [e.toStatus, e.actor])).toEqual([["proposed", "kyle:site"], ["submitted", "kyle:site"]]);
    expect((await db.select().from(actions).where(eq(actions.id, plan.action.id)))[0]!.status).toBe("cancelled");
    expect(await heldLineup(db, "hypeseason", "2026-w08")).toMatchObject({ actionId: r.actionId });
    expect((await setOwnLineup(db, lineupInput(previous))).text).toMatch(/^Nothing to save/);
    await close();
  });

  it("the same lineup as the plan's: his tap queues it as his own, whether the plan's row is waiting, failed or rejected (audit BUG-003)", async () => {
    const { db, close } = await setup({ set_lineup: "recommend" });
    const week8 = { season: 2026, week: 8 };
    // The plan's lineup is exactly his (the editor starts from it), waiting for Approve.
    const plan = await recordIntent(db, { leagueId: "hypeseason", period: week8, type: "set_lineup", payload: { lineup: swapQbs }, actor: "planner" });
    await transition(db, { actionId: plan.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
    const r = await setOwnLineup(db, lineupInput(swapQbs));
    expect(r).toMatchObject({ ok: true, status: "submitted" });
    expect(r.text).toMatch(/Sent to the executor/);
    expect(r.actionId).not.toBe(plan.action.id);
    expect((await db.select().from(actions).where(eq(actions.id, plan.action.id)))[0]!.status).toBe("cancelled");
    expect((await history(db, r.actionId!)).map((e) => [e.toStatus, e.actor])).toEqual([["proposed", "kyle:site"], ["submitted", "kyle:site"]]);
    expect(await heldLineup(db, "hypeseason", "2026-w08")).toMatchObject({ actionId: r.actionId });
    // A second tap: already queued, said in plain words, nothing new.
    const again = await setOwnLineup(db, lineupInput(swapQbs));
    expect(again).toMatchObject({ ok: true, actionId: r.actionId, status: "submitted" });
    expect(again.text).toMatch(/^That lineup is already approved and waiting for the executor/);
    // It failed on Yahoo (a locked row): the same lineup again is a new revision, sent.
    await transition(db, { actionId: r.actionId!, from: "submitted", to: "failed", actor: "executor:yahoo", note: "not saved: a locked row" });
    const retry = await setOwnLineup(db, lineupInput(swapQbs));
    expect(retry).toMatchObject({ ok: true, status: "submitted" });
    expect(retry.actionId).not.toBe(r.actionId);
    expect((await db.select().from(actions).where(eq(actions.id, retry.actionId!)))[0]!.idempotencyKey).toMatch(/:r3$/);
    await close();
  });

  it("the same lineup as a plan lineup he approved: recorded again as his own, so it does hold for the week (audit BUG-147)", async () => {
    const { db, close } = await setup({ set_lineup: "recommend" });
    const plan = await recordIntent(db, { leagueId: "hypeseason", period: { season: 2026, week: 8 }, type: "set_lineup", payload: { lineup: swapQbs }, actor: "planner" });
    await transition(db, { actionId: plan.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
    await transition(db, { actionId: plan.action.id, from: "awaiting_approval", to: "submitted", actor: "kyle:site" });
    // The planner's row, approved: nothing is held yet.
    expect(await heldLineup(db, "hypeseason", "2026-w08")).toBeUndefined();
    const r = await setOwnLineup(db, lineupInput(swapQbs));
    expect(r).toMatchObject({ ok: true, status: "submitted" });
    expect(r.text).toMatch(/It holds for the week/);
    expect(r.actionId).not.toBe(plan.action.id);
    expect((await db.select().from(actions).where(eq(actions.id, plan.action.id)))[0]!.status).toBe("cancelled");
    expect(await heldLineup(db, "hypeseason", "2026-w08")).toMatchObject({ actionId: r.actionId });
    // One lineup waits for the executor, not two.
    expect((await db.select().from(actions).where(eq(actions.status, "submitted"))).map((a) => a.id)).toEqual([r.actionId]);
    await close();
  });

  it("with lineups off the ladder it waits on his to-do, by hand", async () => {
    const { db, close } = await setup({ set_lineup: "observe" });
    expect((await setOwnLineup(db, lineupInput(swapQbs))).status).toBe("alerted");
    await close();
  });
});

describe("Kyle's pickups", () => {
  const base = { leagueId: "hypeseason", periodKey: "2026-w08", myRosterIds: new Set(["qa", "qb", "r1", "w1", "t1"]), rosteredIds: new Set(["qa", "qb", "r1", "w1", "t1", "x9"]), protectedIds: ["qa"], valuable: new Map([["r1", "RB One: this week's starter"]]) };
  const fa = { id: "fa", name: "Free Agent", position: "WR" };
  it("before the first save (pickups observe) a pickup waits by hand; once on Approve it is sent, a valuable drop waits for one more Approve", async () => {
    const off = await setup({ add: "observe", add_drop: "observe", drop: "observe" });
    expect((await ownPickup(off.db, { ...base, add: fa, drop: { id: "w1", name: "WR One" } })).status).toBe("alerted");
    await off.close();
    const on = await setup({ add: "recommend", add_drop: "recommend", drop: "recommend" });
    const r = await ownPickup(on.db, { ...base, add: fa, drop: { id: "w1", name: "WR One" } });
    expect(r).toMatchObject({ ok: true, status: "submitted" });
    expect((await on.db.select().from(actions).where(eq(actions.id, r.actionId!)))[0]).toMatchObject({ type: "add_drop", payload: { add: "fa", drop: "w1", position: "WR" } });
    const v = await ownPickup(on.db, { ...base, add: fa, drop: { id: "r1", name: "RB One" } });
    expect(v.status).toBe("awaiting_approval");
    expect(v.text).toContain("one more Approve");
    await on.close();
  });

  it("the plan's open pickup of the same move is moved on as his own; one already made is never queued twice (audit BUG-003)", async () => {
    const { db, close } = await setup({ add: "recommend", add_drop: "recommend", drop: "recommend" });
    const plan = await recordIntent(db, { leagueId: "hypeseason", period: { season: 2026, week: 8 }, type: "add_drop", payload: { add: "fa", drop: "w1", position: "WR" }, actor: "planner", explanation: { summary: "WR: add Free Agent, drop WR One (+2.0)", expected: { gainThisWeek: 2 } } });
    await transition(db, { actionId: plan.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
    const r = await ownPickup(db, { ...base, add: fa, drop: { id: "w1", name: "WR One" } });
    expect(r).toMatchObject({ ok: true, status: "submitted", actionId: plan.action.id });
    expect((await history(db, plan.action.id)).at(-1)).toMatchObject({ fromStatus: "awaiting_approval", toStatus: "submitted", actor: "kyle:site" });
    // The plan's explanation (a this-week stream) stays on the row, so the executor still never files it as a claim.
    expect((await db.select().from(actions).where(eq(actions.id, plan.action.id)))[0]!.explanation).toMatchObject({ expected: { gainThisWeek: 2 } });
    await transition(db, { actionId: plan.action.id, from: "submitted", to: "confirmed", actor: "executor:yahoo", note: "waiver claim placed for fa", platformRef: "re-read" });
    const twice = await ownPickup(db, { ...base, add: fa, drop: { id: "w1", name: "WR One" } });
    expect(twice).toMatchObject({ ok: false, actionId: plan.action.id });
    expect(twice.text).toMatch(/^Not queued: this exact move is already done/);
    expect(await db.select().from(actions)).toHaveLength(1);
    await close();
  });

  it("refuses a protected drop, a rostered add and a drop that is not his", async () => {
    const { db, close } = await setup({ add_drop: "recommend", drop: "recommend", add: "recommend" });
    expect((await ownPickup(db, { ...base, drop: { id: "qa", name: "Caleb Williams" } })).text).toBe("Not queued: Caleb Williams is protected.");
    expect((await ownPickup(db, { ...base, add: { id: "x9", name: "Taken", position: "RB" } })).ok).toBe(false);
    expect((await ownPickup(db, { ...base, drop: { id: "zz", name: "Nobody" } })).ok).toBe(false);
    expect(await db.select().from(actions)).toHaveLength(0);
    await close();
  });
});

describe("Kyle's trade proposals", () => {
  const input = { leagueId: "hypeseason", periodKey: "2026-w08", team: 8, teamName: "Team 8", give: ["w1"], get: ["x9"], nameOf, protectedIds: ["qa"] };
  it("off the ladder by hand; on it, sent on his tap (the executor counts kyle:site as his own approval)", async () => {
    const off = await setup({ set_lineup: "recommend" });
    expect((await ownTradeProposal(off.db, input)).status).toBe("alerted");
    await off.close();
    const on = await setup({ trade_propose: "recommend" } as LeagueSettings["automation"]);
    const r = await ownTradeProposal(on.db, input);
    expect(r.status).toBe("submitted");
    expect((await history(on.db, r.actionId!)).at(-1)).toMatchObject({ toStatus: "submitted", actor: "kyle:site" });
    expect((await ownTradeProposal(on.db, { ...input, give: ["qa"] })).ok).toBe(false);
    await on.close();
  });
});

describe("the editor's and picker's shaping", () => {
  it("offers each player the slots he is eligible at plus the bench, and reads the form back over the whole roster", async () => {
    const { freeAgentList, parseLineupForm, rosterFromPlan, slotOptions } = await import("../lib/own-moves-form");
    const f = (position: string, extra: Record<string, unknown> = {}) => ({ name: position, position, expected: 1, status: "", onBye: false, locked: false, meanIfPlays: 1, sdIfPlays: 1, pPlay: 1, ...extra });
    const plan = { previousLineup: [{ slot: "RB", playerId: "r" }, { slot: "TE", playerId: "t" }, { slot: "BN", playerId: "k" }], forecasts: { r: f("RB"), t: f("TE", { locked: true, status: "Q" }), k: f("K") } };
    const roster = rosterFromPlan(plan);
    expect(roster).toEqual([{ id: "r", positions: ["RB"], status: undefined, locked: false }, { id: "t", positions: ["TE"], status: "Q", locked: true }, { id: "k", positions: ["K"], status: undefined, locked: false }]);
    expect(slotOptions(ruleset, roster[0]!)).toEqual(["RB", "W/R", "BN"]);
    expect(slotOptions(ruleset, roster[1]!)).toEqual(["TE", "W/T", "BN"]);
    const form = new Map<string, string>([["slot:r", "W/R"], ["slot:k", "K"]]);
    expect(parseLineupForm({ get: (n) => form.get(n) ?? null }, roster, plan.previousLineup)).toEqual([{ slot: "W/R", playerId: "r" }, { slot: "TE", playerId: "t" }, { slot: "K", playerId: "k" }]);
    const fas = { freeAgents: [{ id: "a", name: "A", position: "WR", week: 5, ros: 40 }, { id: "b", name: "B", position: "WR", week: 9, ros: 55 }, { id: "c", name: "C", position: "K", week: 8, ros: 0 }] };
    expect(freeAgentList(fas).map((x) => x.id)).toEqual(["b", "a", "c"]);
    expect(freeAgentList(fas, "K").map((x) => x.id)).toEqual(["c"]);
  });
  it("locks a player whose kickoff has passed since the plan ran, and the save refuses to move him (audit BUG-152)", async () => {
    const { rosterFromPlan } = await import("../lib/own-moves-form");
    const f = (position: string, extra: Record<string, unknown> = {}) => ({ name: position, position, expected: 1, status: "", onBye: false, locked: false, meanIfPlays: 1, sdIfPlays: 1, pPlay: 1, ...extra });
    // The plan ran Thursday morning: nobody locked. The QB's game kicked off at 5:15 PM PST Thursday; the others play Sunday.
    const plan = {
      previousLineup: [{ slot: "QB", playerId: "qa" }, { slot: "BN", playerId: "qb" }, { slot: "RB", playerId: "r1" }],
      forecasts: { qa: f("QB", { kickoff: "2026-11-20T01:15:00.000Z" }), qb: f("QB", { kickoff: "2026-11-22T18:00:00.000Z" }), r1: f("RB") },
    };
    const locks = (now: string) => rosterFromPlan(plan, new Date(now)).map((p) => p.locked);
    expect(locks("2026-11-20T01:14:00Z")).toEqual([false, false, false]);
    expect(locks("2026-11-20T01:15:00Z")).toEqual([true, false, false]);
    expect(locks("2026-11-23T00:00:00Z")).toEqual([true, true, false]); // no kickoff in the plan: the plan's own flag
    const { db, close } = await setup({ set_lineup: "recommend" });
    const roster = rosterFromPlan(plan, new Date("2026-11-20T02:00:00Z"));
    const swap = [{ slot: "BN", playerId: "qa" }, { slot: "QB", playerId: "qb" }, { slot: "RB", playerId: "r1" }];
    const r = await setOwnLineup(db, { leagueId: "hypeseason", periodKey: "2026-w11", ruleset, roster, previous: plan.previousLineup, lineup: swap, nameOf });
    expect(r.ok).toBe(false);
    expect(r.text).toContain("Caleb Williams is locked in QB");
    expect(await db.select().from(actions)).toHaveLength(0);
    await close();
  });
});
