import { describe, expect, it } from "vitest";
import { ACTION_TRANSITIONS, ACTION_TYPES, AUTO_ACTOR, APPROVAL_TRANSITIONS, SECOND_TAP_TYPES, TERMINAL_STATUSES, canonicalJson, idempotencyKey, isKyleActor, keyRevision, kyleApproved, mayRunSubmitted, needsSecondTap, periodKey, revisionKey } from "../src/index";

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
    // An object property that is undefined is left out, as JSON does; a plain object from JSON.parse or a null prototype is fine.
    expect(canonicalJson({ a: 1, tipoff: undefined })).toBe('{"a":1}');
    expect(canonicalJson(JSON.parse('{"x":[1,"y",true,{"z":-0.5}]}'))).toBe('{"x":[1,"y",true,{"z":-0.5}]}');
    expect(canonicalJson(Object.assign(Object.create(null) as object, { k: "v" }))).toBe('{"k":"v"}');
  });

  it("canonical JSON refuses what is not JSON, so two different moves can never share a key (audit BUG-206)", () => {
    // Each of these used to collide: two Dates and a Map read "{}", [undefined] read "[]", NaN read "null".
    expect(() => canonicalJson({ a: new Date(0) })).toThrow(/not plain JSON/);
    expect(() => canonicalJson({ a: new Map([["k", 1]]) })).toThrow(/not plain JSON/);
    expect(() => canonicalJson({ a: new Set([1]) })).toThrow(/not plain JSON/);
    expect(() => canonicalJson([undefined])).toThrow(/not plain JSON/);
    expect(() => canonicalJson({ a: [1, undefined] })).toThrow(/not plain JSON/);
    expect(() => canonicalJson({ a: Number.NaN })).toThrow(/not plain JSON/);
    expect(() => canonicalJson({ a: Number.POSITIVE_INFINITY })).toThrow(/not plain JSON/);
    expect(() => canonicalJson({ a: () => 1 })).toThrow(/not plain JSON/);
    expect(() => canonicalJson({ a: 1n })).toThrow(/not plain JSON/);
    expect(() => canonicalJson(undefined)).toThrow(/not plain JSON/);
    expect(() => idempotencyKey({ leagueId: "hawks", period: { season: 2027, date: "2026-11-24" }, type: "set_lineup", payload: { tipoff: new Date(0) } })).toThrow(/payload\.tipoff/);
  });

  it("period keys", () => {
    expect(periodKey({ season: 2026, week: 6 })).toBe("2026-w06");
    expect(periodKey({ season: 2026, date: "2026-10-27" })).toBe("2026-2026-10-27");
  });
});

describe("the second tap (audit U-09; Kyle's card Dec 24 2026, \"Add a second tap\")", () => {
  it("covers messages sent as Kyle, bids, offers and drops; lineups and the rest stay one tap", () => {
    expect([...SECOND_TAP_TYPES].sort()).toEqual(["add_drop", "drop", "fa_bid", "fa_offer", "gleague_bid", "gleague_drop", "league_message", "trade_propose", "trade_respond"]);
    expect(ACTION_TYPES.filter((t) => !needsSecondTap(t))).toEqual(["set_lineup", "move_to_ir", "add", "waiver_claim", "contract", "draft_pick", "two_way", "tender", "restructure", "roster_move"]);
    expect(needsSecondTap("not_a_type")).toBe(false);
  });
});

describe("action lifecycle", () => {
  it("terminal statuses have no way out except reported_done -> confirmed, and back to alerted (Undo, audit U-08)", () => {
    for (const s of TERMINAL_STATUSES) {
      const next = ACTION_TRANSITIONS[s];
      expect(s === "reported_done" ? next : next.length).toEqual(s === "reported_done" ? ["confirmed", "alerted"] : 0);
    }
  });

  it("a submitted move can only be confirmed, failed, expired (its week over) or withdrawn by Kyle, never re-submitted", () => {
    // `cancelled`: Kyle withdraws an approved move no executor has run yet (audit BUG-014).
    expect(ACTION_TRANSITIONS.submitted).toEqual(["confirmed", "failed", "expired", "cancelled"]);
    expect(Object.values(ACTION_TRANSITIONS).some((next) => next.includes("submitted") && next !== ACTION_TRANSITIONS.proposed && next !== ACTION_TRANSITIONS.awaiting_approval)).toBe(false);
  });

  it("a move waiting for Approve can become a by-hand move, never the reverse (audit BUG-012)", () => {
    expect(ACTION_TRANSITIONS.awaiting_approval).toContain("alerted");
    expect(ACTION_TRANSITIONS.alerted).not.toContain("awaiting_approval");
    expect(ACTION_TRANSITIONS.alerted).not.toContain("submitted");
  });
});

describe("revision keys (audit BUG-004)", () => {
  it("the first row keeps the base key; later revisions add :r<n>, and parse back", () => {
    const base = idempotencyKey({ leagueId: "hypeseason", period: { season: 2026, week: 9 }, type: "set_lineup", payload: { lineup: [] } });
    expect(revisionKey(base, 1)).toBe(base);
    expect(revisionKey(base, 2)).toBe(`${base}:r2`);
    expect(keyRevision(base)).toEqual({ base, revision: 1 });
    expect(keyRevision(`${base}:r12`)).toEqual({ base, revision: 12 });
  });
  it("tells Kyle's own actors from the system's", () => {
    expect(["kyle:site", "kyle:link", "kyle:slack", "Kyle:ntfy"].every(isKyleActor)).toBe(true);
    expect(["planner", "policy:auto", "notifier", "executor:yahoo", "kylebot", undefined].some((a) => isKyleActor(a))).toBe(false);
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
    // Reject also withdraws an approved move (audit BUG-014).
    expect(APPROVAL_TRANSITIONS.reject.some((s) => s.from === "submitted")).toBe(true);
  });
});

describe("strictNumber (audits BUG-213, H-13)", () => {
  it("reads only plain decimals", async () => {
    const { strictNumber } = await import("../src/index");
    expect(strictNumber("12")).toBe(12);
    expect(strictNumber(" -0.5 ")).toBe(-0.5);
    expect(strictNumber(".5")).toBe(0.5);
    expect(strictNumber("2e2")).toBe(200);
    expect(strictNumber(7)).toBe(7);
    for (const v of [undefined, null, "", "  ", "NA"]) expect(strictNumber(v)).toBe("missing");
    for (const v of ["0x10", "abc", "1,234", "Infinity", "1e999", "NaN", "1 2"]) expect(strictNumber(v), String(v)).toBe("invalid");
  });
});

describe("pacificStamp (audit B-39)", () => {
  it("writes a moment in Pacific time with its zone, never UTC", async () => {
    const { pacificStamp } = await import("../src/index");
    expect(pacificStamp(new Date("2026-12-14T17:05:12.345Z"))).toBe("Dec 14, 9:05 AM PST");
    expect(pacificStamp(new Date("2026-12-14T17:05:12.345Z"), { seconds: true })).toBe("Dec 14, 9:05:12 AM PST");
    // Past midnight UTC is still the evening before in Pacific; summer is PDT.
    expect(pacificStamp(new Date("2027-07-05T02:30:00Z"))).toBe("Jul 4, 7:30 PM PDT");
    expect(pacificStamp(new Date("nope"))).toBe("unknown time");
  });
});

describe("one approval rule for every executor (audit Dec 22 2026, H-03)", () => {
  const step = (actor: string, from: string | null = "awaiting_approval") => [{ fromStatus: null, toStatus: "proposed", actor: "planner" }, { fromStatus: from, toStatus: "submitted", actor }];
  it("counts only Kyle's own step into submitted as his Approve", () => {
    for (const a of ["kyle:site", "kyle:link", "kyle:slack"]) expect(kyleApproved(step(a)), a).toBe(true);
    for (const a of [AUTO_ACTOR, "notifier", "gm-session", "job:new-autopilot", "executor:slack"]) expect(kyleApproved(step(a)), a).toBe(false);
    // A note of his on a row already submitted is not an Approve.
    expect(kyleApproved([...step(AUTO_ACTOR), { fromStatus: "submitted", toStatus: "submitted", actor: "kyle:site" }])).toBe(false);
    expect(kyleApproved([])).toBe(false);
  });
  it("runs at auto whoever submitted; after approval only Kyle's step or a named automatic move; never below recommend", () => {
    expect(mayRunSubmitted("auto", step(AUTO_ACTOR))).toBe(true);
    for (const level of ["recommend", "approve"] as const) {
      expect(mayRunSubmitted(level, step("kyle:site")), level).toBe(true);
      expect(mayRunSubmitted(level, step(AUTO_ACTOR)), level).toBe(false);
      // A job that approves under a new name is not Kyle (the Hawks and Gwinnett executors used to let it through).
      expect(mayRunSubmitted(level, step("job:new-autopilot")), level).toBe(false);
      expect(mayRunSubmitted(level, step(AUTO_ACTOR), { automatic: true }), level).toBe(true);
    }
    for (const level of ["off", "observe", undefined] as const) expect(mayRunSubmitted(level, step("kyle:site"), { automatic: true }), String(level)).toBe(false);
  });
});
