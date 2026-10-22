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

  it("after page errors, waits for nothing but each move's own retry: a move never tried starts at once", () => {
    // Page errors are paced per move (execute.ts: 10 minutes between tries, failed after the hold limit). A lineup
    // approved after a stuck pickup is not kept waiting behind it.
    const afterError = { session: { lastCheck: "page-error", lastCheckedAt: ago(1) }, openExceptions: 0, now };
    expect(dispatchDecision({ ...afterError, waiting: [{ paused: false }] })).toEqual({ start: true });
    expect(dispatchDecision({ ...afterError, waiting: [{ paused: false, retryAt: new Date(now.getTime() + 9 * 60_000) }] })).toMatchObject({ start: false });
    expect(dispatchDecision({ ...afterError, waiting: [{ paused: false, retryAt: new Date(now.getTime() + 9 * 60_000) }, { paused: false }] })).toEqual({ start: true });
  });
  it("does not start a run for moves that are only held before their next try", () => {
    const base = { session: { lastCheck: "signed-in", lastCheckedAt: ago(1) }, openExceptions: 0, now };
    expect(dispatchDecision({ ...base, waiting: [{ paused: false, retryAt: new Date(now.getTime() + 60_000) }] })).toMatchObject({ start: false, reason: /held/ });
    expect(dispatchDecision({ ...base, waiting: [{ paused: false, retryAt: new Date(now.getTime() + 60_000) }, { paused: false }] })).toEqual({ start: true });
    expect(dispatchDecision({ ...base, waiting: [{ paused: false, retryAt: ago(1) }] })).toEqual({ start: true });
  });
});
