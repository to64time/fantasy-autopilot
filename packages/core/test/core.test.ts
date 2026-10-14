import { describe, expect, it } from "vitest";
import { ACTION_TRANSITIONS, APPROVAL_TRANSITIONS, TERMINAL_STATUSES, canonicalJson, idempotencyKey, periodKey } from "../src/index";

describe("idempotency keys", () => {
  it("ignore object key order, so the same move always gets the same key", () => {
    const a = idempotencyKey({ leagueId: "hypeseason", period: { season: 2026, week: 6 }, type: "set_lineup", payload: { QB: "x", K: "y" } });
    const b = idempotencyKey({ leagueId: "hypeseason", period: { season: 2026, week: 6 }, type: "set_lineup", payload: { K: "y", QB: "x" } });
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });

  it("differ when anything meaningful differs", () => {
    const base = { leagueId: "hypeseason", period: { season: 2026, week: 6 }, type: "set_lineup" as const, payload: { QB: "x" } };
    const k = idempotencyKey(base);
    expect(idempotencyKey({ ...base, period: { season: 2026, week: 7 } })).not.toBe(k);
    expect(idempotencyKey({ ...base, leagueId: "hawks" })).not.toBe(k);
    expect(idempotencyKey({ ...base, payload: { QB: "z" } })).not.toBe(k);
  });

  it("canonical JSON sorts nested keys and keeps array order", () => {
    expect(canonicalJson({ b: 1, a: { d: [2, 1], c: null } })).toBe('{"a":{"c":null,"d":[2,1]},"b":1}');
  });

  it("period keys", () => {
    expect(periodKey({ season: 2026, week: 6 })).toBe("2026-w06");
    expect(periodKey({ season: 2026, date: "2026-10-27" })).toBe("2026-2026-10-27");
  });
});

describe("action lifecycle", () => {
  it("terminal statuses have no way out except reported_done -> confirmed", () => {
    for (const s of TERMINAL_STATUSES) {
      const next = ACTION_TRANSITIONS[s];
      expect(s === "reported_done" ? next : next.length).toEqual(s === "reported_done" ? ["confirmed"] : 0);
    }
  });

  it("a submitted move can only be confirmed, failed or expired (its week over), never re-submitted", () => {
    expect(ACTION_TRANSITIONS.submitted).toEqual(["confirmed", "failed", "expired"]);
  });
});

describe("approval decisions", () => {
  it("every step a button can take is an allowed ledger transition, and each decision ends where the status docs say", () => {
    for (const [decision, steps] of Object.entries(APPROVAL_TRANSITIONS)) {
      for (const s of steps) expect(ACTION_TRANSITIONS[s.from], `${decision}: ${s.from} -> ${s.to}`).toContain(s.to);
    }
    expect(new Set(APPROVAL_TRANSITIONS.done.map((s) => s.to))).toEqual(new Set(["reported_done"]));
    expect(new Set(APPROVAL_TRANSITIONS.approve.map((s) => s.to))).toEqual(new Set(["submitted"]));
    expect(new Set(APPROVAL_TRANSITIONS.reject.map((s) => s.to))).toEqual(new Set(["cancelled"]));
    // An alerted move can be reported done or skipped, never silently submitted: approval goes through awaiting_approval.
    expect(APPROVAL_TRANSITIONS.approve.some((s) => s.from === "alerted")).toBe(false);
  });
});
