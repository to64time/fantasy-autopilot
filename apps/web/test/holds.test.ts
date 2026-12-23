/**
 * What holds an approved move (audit Dec 22 2026, U-01): an Approve's answer and the to-do's "Waiting to run" card say
 * Stop, a pause or a blocking exception plainly, by the executors' own rules, instead of "Saving it now".
 */
import { describe, expect, it } from "vitest";
import { leagues, pause, raiseException, recordIntent, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { decideFromSite } from "../lib/decide";
import { heldText, holdsFor } from "../lib/holds";
import { type HoldState, buildTodo, holdReason } from "../lib/todo";

const platforms = new Map([["hypeseason", "yahoo"], ["hawks", "fantrax"], ["gwinnett", "fods"]]);
const names = new Map([["hypeseason", "HypeSeason"], ["hawks", "Atlanta Hawks"]]);
const state = (s: Partial<HoldState>): HoldState => ({ pauses: [], exceptions: [], platforms, names, ...s });
const lineup = { leagueId: "hypeseason", type: "set_lineup" };

describe("holdReason", () => {
  it("names Stop, a league pause and a pause on the move's type", () => {
    expect(holdReason(lineup, state({}))).toBeUndefined();
    expect(holdReason(lineup, state({ pauses: [{ leagueId: null, actionType: null }] }))).toBe("Stop is on");
    expect(holdReason(lineup, state({ pauses: [{ leagueId: "hypeseason", actionType: null }] }))).toBe("HypeSeason is paused");
    expect(holdReason(lineup, state({ pauses: [{ leagueId: "hypeseason", actionType: "set_lineup" }] }))).toBe("HypeSeason's lineup moves are paused");
    // Another league's pause, or a pause on another type, holds nothing here.
    expect(holdReason(lineup, state({ pauses: [{ leagueId: "hawks", actionType: null }, { leagueId: "hypeseason", actionType: "add_drop" }] }))).toBeUndefined();
  });
  it("names a blocking exception of the league or of every league, and never a notice", () => {
    const signIn = { leagueId: "hypeseason", kind: "login-challenge" };
    expect(holdReason(lineup, state({ exceptions: [signIn] }))).toBe("held by Sign in again: the executor met a sign-in page");
    expect(holdReason(lineup, state({ exceptions: [{ leagueId: null, kind: "setup-required" }] }))).toBe("held by Setup needed before this can run");
    expect(holdReason(lineup, state({ exceptions: [signIn, { leagueId: null, kind: "stale-data" }] }))).toMatch(/and 1 more open problem\)$/);
    expect(holdReason(lineup, state({ exceptions: [{ ...signIn, blocks: false }, { leagueId: "hypeseason", kind: "alert-failed" }, { leagueId: "hawks", kind: "login-required" }] }))).toBeUndefined();
  });
  it("lets a Slack message through an exception (the sender checks only the pauses), never a Yahoo trade", () => {
    const signIn = { leagueId: null, kind: "login-required" };
    expect(holdReason({ leagueId: "hawks", type: "trade_propose" }, state({ exceptions: [signIn] }))).toBeUndefined();
    expect(holdReason({ leagueId: "gwinnett", type: "trade_propose" }, state({ exceptions: [signIn] }))).toBeUndefined();
    expect(holdReason({ leagueId: "hawks", type: "league_message" }, state({ exceptions: [signIn], pauses: [{ leagueId: null, actionType: null }] }))).toBe("Stop is on");
    expect(holdReason({ leagueId: "hypeseason", type: "trade_propose" }, state({ exceptions: [signIn] }))).toMatch(/^held by/);
  });
  it("words one move and several", () => {
    expect(heldText(["a"], new Map())).toBe("");
    expect(heldText(["a"], new Map([["a", "Stop is on"]]))).toBe(" But nothing runs yet: Stop is on. It runs once that is cleared, if its time has not run out; Cancel it on the to-do if it should not.");
    expect(heldText(["a", "b"], new Map([["a", "Stop is on"]]))).toMatch(/^ 1 of the 2 approved will not run yet: Stop is on\./);
  });
});

describe("the Waiting to run card", () => {
  const now = new Date("2026-12-23T18:00:00Z");
  const waiting = { id: "w1", leagueId: "hypeseason", type: "set_lineup", status: "submitted", periodKey: "2026-w16", explanation: { summary: "Lineup for Week 16" }, createdAt: now, updatedAt: now, approvalExpiresAt: null };
  it("says what holds it, ahead of the usual line", () => {
    const free = buildTodo({ leagues: [{ id: "hypeseason", name: "HypeSeason" }], actions: [waiting], notes: new Map(), exceptions: [], platforms, now });
    expect(free.fyi[0]!.detail).toMatch(/^Approved\. The next executor pass makes it/);
    const held = buildTodo({ leagues: [{ id: "hypeseason", name: "HypeSeason" }], actions: [waiting], notes: new Map(), exceptions: [{ id: "x1", leagueId: "hypeseason", kind: "login-challenge", message: "Yahoo asked to sign in", createdAt: now }], platforms, now });
    expect(held.fyi[0]!.detail).toBe("Approved, but nothing runs yet: held by Sign in again: the executor met a sign-in page. It runs once that is cleared; Cancel withdraws it.");
    const stopped = buildTodo({ leagues: [{ id: "hypeseason", name: "HypeSeason" }], actions: [waiting], notes: new Map([["w1", { note: "held: waiting for the lock", at: now }]]), exceptions: [], pauses: [{ leagueId: null, actionType: null }], platforms, now });
    expect(stopped.fyi[0]!.detail).toBe("Approved, but nothing runs yet: Stop is on. It runs once that is cleared; Cancel withdraws it. · held: waiting for the lock");
  });
});

describe("an Approve's answer", () => {
  async function setup() {
    const h = await openMemoryDb();
    await h.db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo", settings: { automation: { set_lineup: "recommend" } } });
    const move = async (n: number) => {
      const r = await recordIntent(h.db, { leagueId: "hypeseason", period: { season: 2026, week: 16 }, type: "set_lineup", payload: { n }, actor: "planner" });
      await transition(h.db, { actionId: r.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
      return r.action.id;
    };
    return { ...h, move };
  }
  const wake = async (_db: unknown, ids: readonly string[]) => ({ woken: [...ids], failed: [] });

  it("says 'Saving it now' only when nothing holds the move", async () => {
    const { db, close, move } = await setup();
    expect((await decideFromSite(db, { actionId: await move(1), decision: "approve" }, { wake })).text).toBe("Approved. Saving it now; a push follows when the platform confirms it.");
    await raiseException(db, { leagueId: "hypeseason", kind: "login-challenge", message: "Yahoo asked to sign in" });
    const held = await decideFromSite(db, { actionId: await move(2), decision: "approve" }, { wake });
    expect(held.ok).toBe(true);
    expect(held.text).toBe("Approved. But nothing runs yet: held by Sign in again: the executor met a sign-in page. It runs once that is cleared, if its time has not run out; Cancel it on the to-do if it should not.");
    await close();
  });
  it("says Stop is on, and reads each move's own hold", async () => {
    const { db, close, move } = await setup();
    const a = await move(1);
    await pause(db, { reason: "Kyle tapped Stop", createdBy: "kyle:site" });
    expect((await decideFromSite(db, { actionId: a, decision: "approve" }, { wake })).text).toMatch(/^Approved\. But nothing runs yet: Stop is on\./);
    expect([...(await holdsFor(db, [a, "no-such-move"])).entries()]).toEqual([[a, "Stop is on"]]);
    await close();
  });
});
