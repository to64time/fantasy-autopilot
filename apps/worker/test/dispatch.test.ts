import { describe, expect, it } from "vitest";
import { DISPATCH_BACKOFF_MS, MAX_PAGE_ERROR_BACKOFF_MS, dispatchBackoffMs, dispatchDecision } from "../src/lib/dispatch";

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

  it("after page errors, waits longer the longer Yahoo has been failing, up to 3 hours", () => {
    expect(dispatchBackoffMs("page-error", ago(60), now)).toBe(DISPATCH_BACKOFF_MS);
    expect(dispatchBackoffMs("page-error", ago(6 * 60), now)).toBe(90 * 60_000);
    expect(dispatchBackoffMs("page-error", ago(48 * 60), now)).toBe(MAX_PAGE_ERROR_BACKOFF_MS);
    expect(dispatchBackoffMs("page-error", undefined, now)).toBe(MAX_PAGE_ERROR_BACKOFF_MS);
    // Sunday morning: the 8:15 read worked, a move's page failed at 9:00, the retry comes 30 minutes later.
    const sunday = { session: { lastCheck: "page-error", lastCheckedAt: ago(31) }, waiting, openExceptions: 0, lastImportAt: ago(45), now };
    expect(dispatchDecision(sunday)).toEqual({ start: true });
    // A blocked weekend with the PC off: one try every 3 hours, not every 40 minutes.
    expect(dispatchDecision({ ...sunday, session: { lastCheck: "page-error", lastCheckedAt: ago(170) }, lastImportAt: ago(30 * 60) })).toMatchObject({ start: false, reason: /backing off 180 min/ });
    expect(dispatchDecision({ ...sunday, session: { lastCheck: "page-error", lastCheckedAt: ago(181) }, lastImportAt: ago(30 * 60) })).toEqual({ start: true });
  });
  it("does not start a run for moves that are only held before their next try", () => {
    const base = { session: { lastCheck: "signed-in", lastCheckedAt: ago(1) }, openExceptions: 0, now };
    expect(dispatchDecision({ ...base, waiting: [{ paused: false, retryAt: new Date(now.getTime() + 60_000) }] })).toMatchObject({ start: false, reason: /held/ });
    expect(dispatchDecision({ ...base, waiting: [{ paused: false, retryAt: new Date(now.getTime() + 60_000) }, { paused: false }] })).toEqual({ start: true });
    expect(dispatchDecision({ ...base, waiting: [{ paused: false, retryAt: ago(1) }] })).toEqual({ start: true });
  });
});
