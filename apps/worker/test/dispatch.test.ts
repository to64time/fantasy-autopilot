import { describe, expect, it } from "vitest";
import { dispatchDecision } from "../src/lib/dispatch";

const now = new Date("2026-10-18T16:00:00Z");
const ago = (min: number) => new Date(now.getTime() - min * 60_000);
const waiting = [{ paused: false }];

describe("dispatchDecision", () => {
  it("starts a run when a usable session is stored and an approved move waits", () => {
    expect(dispatchDecision({ session: { lastCheck: "signed-in", lastCheckedAt: ago(1) }, waiting, openExceptions: 0, now })).toEqual({ start: true });
    expect(dispatchDecision({ session: { lastCheck: null, lastCheckedAt: null }, waiting, openExceptions: 0, now })).toEqual({ start: true });
  });

  it("never starts without a session, after a sign-in page (until a fresh export), with only paused moves, or past an open exception", () => {
    const base = { waiting, openExceptions: 0, now };
    expect(dispatchDecision({ ...base })).toMatchObject({ start: false, reason: /no Yahoo session/ });
    expect(dispatchDecision({ ...base, session: { lastCheck: "login-page", lastCheckedAt: ago(600) } })).toMatchObject({ start: false, reason: /fresh export-session/ });
    expect(dispatchDecision({ ...base, session: { lastCheck: "signed-in", lastCheckedAt: ago(1) }, waiting: [{ paused: true }] })).toMatchObject({ start: false, reason: /no approved move/ });
    expect(dispatchDecision({ ...base, session: { lastCheck: "signed-in", lastCheckedAt: ago(1) }, waiting: [] })).toMatchObject({ start: false });
    expect(dispatchDecision({ ...base, session: { lastCheck: "signed-in", lastCheckedAt: ago(1) }, openExceptions: 1 })).toMatchObject({ start: false, reason: /open exception/ });
  });

  it("waits 30 minutes after a failure that costs no Browserless units", () => {
    for (const lastCheck of ["browser-unavailable", "bad-key"]) {
      expect(dispatchDecision({ session: { lastCheck, lastCheckedAt: ago(29) }, waiting, openExceptions: 0, now })).toMatchObject({ start: false, reason: /backing off 30 min/ });
      expect(dispatchDecision({ session: { lastCheck, lastCheckedAt: ago(31) }, waiting, openExceptions: 0, now })).toEqual({ start: true });
    }
  });

  it("after a held move's page error, waits for nothing but each move's own retry: a move never tried starts at once", () => {
    // Page errors from a hold are paced per move (execute.ts: 10 minutes between tries, failed after the hold limit). A
    // lineup approved after a stuck pickup is not kept waiting behind it.
    const afterError = { session: { lastCheck: "page-error", lastCheckedAt: ago(1) }, openExceptions: 0, now };
    const held = { paused: false, retryAt: new Date(now.getTime() + 9 * 60_000), lastHoldAt: ago(1) };
    expect(dispatchDecision({ ...afterError, waiting: [held] })).toMatchObject({ start: false });
    expect(dispatchDecision({ ...afterError, waiting: [held, { paused: false }] })).toEqual({ start: true });
    // Its retry time passed: tried again.
    expect(dispatchDecision({ ...afterError, session: { lastCheck: "page-error", lastCheckedAt: ago(11) }, waiting: [{ paused: false, lastHoldAt: ago(11) }] })).toEqual({ start: true });
  });

  it("waits 30 minutes after a page error no hold explains: the pass threw, or the page never loaded (audit #6)", () => {
    const at = (min: number) => ({ session: { lastCheck: "page-error", lastCheckedAt: ago(min) }, openExceptions: 0, now });
    expect(dispatchDecision({ ...at(1), waiting: [{ paused: false }] })).toMatchObject({ start: false, reason: /backing off 30 min after a page error/ });
    expect(dispatchDecision({ ...at(29), waiting: [{ paused: false }] })).toMatchObject({ start: false });
    expect(dispatchDecision({ ...at(31), waiting: [{ paused: false }] })).toEqual({ start: true });
    // A hold from an earlier pass (yesterday) does not explain today's error.
    expect(dispatchDecision({ ...at(1), waiting: [{ paused: false, lastHoldAt: ago(24 * 60) }] })).toMatchObject({ start: false, reason: /backing off/ });
  });
  it("does not start a run for moves that are only held before their next try", () => {
    const base = { session: { lastCheck: "signed-in", lastCheckedAt: ago(1) }, openExceptions: 0, now };
    expect(dispatchDecision({ ...base, waiting: [{ paused: false, retryAt: new Date(now.getTime() + 60_000) }] })).toMatchObject({ start: false, reason: /held/ });
    expect(dispatchDecision({ ...base, waiting: [{ paused: false, retryAt: new Date(now.getTime() + 60_000) }, { paused: false }] })).toEqual({ start: true });
    expect(dispatchDecision({ ...base, waiting: [{ paused: false, retryAt: ago(1) }] })).toEqual({ start: true });
  });
});

describe("the dispatcher's first query (audit O-03)", () => {
  it("is every approved move waiting on a Yahoo league, and nothing else", async () => {
    const { insertActions, openMemoryDb } = await import("@fa/db/testing");
    const { actions, leagues } = await import("@fa/db");
    const { yahooQueue } = await import("../src/trigger/yahoo-cloud");
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values([{ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo" }, { id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" }]);
    expect(await yahooQueue(db)).toEqual([]);
    const row = (id: string, leagueId: string, status: string) => ({ id, leagueId, type: "set_lineup", status, periodKey: `2026-w1-${id}`, idempotencyKey: id, payload: {} });
    await insertActions(db, [row("y-approved", "hypeseason", "submitted"), row("y-waiting", "hypeseason", "awaiting_approval"), row("y-done", "hypeseason", "confirmed"), row("h-approved", "hawks", "submitted")] as never);
    expect(await yahooQueue(db)).toEqual([{ id: "y-approved", type: "set_lineup", leagueId: "hypeseason" }]);
    await close();
  });
});
