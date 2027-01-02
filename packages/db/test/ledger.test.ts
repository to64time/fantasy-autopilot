import { ACTION_STATUSES, ACTION_TRANSITIONS, type ActionStatus, idempotencyKey } from "@fa/core";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type Db,
  actionByKey,
  actionEvents,
  actions,
  applyDecision,
  expireLapsed,
  expireStaleByHand,
  expireOpen,
  clearPause,
  history,
  isLeaguePaused,
  isPaused,
  leagues,
  manualOverrides,
  mayHaveReachedPlatform,
  openActions,
  ownLeaguePause,
  pause,
  pauses,
  recordIntent,
  recordNote,
  rejectedByKyle,
  restampOpenAction,
  transition,
  undoDone,
  undoDoneUntil,
} from "../src/index";
import { insertActions, openMemoryDb } from "../src/testing";

let db: Db;
let close: () => Promise<void>;

/** Drizzle wraps database errors as "Failed query"; the Postgres message is in `cause`. */
async function expectDbError(p: Promise<unknown>, pattern: RegExp): Promise<void> {
  let err: unknown;
  try {
    await p;
  } catch (e) {
    err = e;
  }
  expect(err, "expected the database to refuse this").toBeDefined();
  const msg = `${(err as Error).message} ${((err as Error).cause as Error | undefined)?.message ?? ""}`;
  expect(msg).toMatch(pattern);
}

beforeAll(async () => {
  ({ db, close } = await openMemoryDb());
  await db.insert(leagues).values({
    id: "hypeseason",
    name: "HypeSeason",
    sport: "nfl",
    platform: "yahoo",
    platformLeagueId: "751011",
    platformTeamId: "6",
  });
});
afterAll(async () => close());

const week6 = { season: 2026, week: 6 };
const lineup = { assignments: [{ slot: "QB", playerId: "p1" }, { slot: "RB", playerId: "p2" }] };

describe("recordIntent", () => {
  it("records a move once and returns the existing row on a duplicate", async () => {
    const a = await recordIntent(db, { leagueId: "hypeseason", period: week6, type: "set_lineup", payload: lineup, actor: "planner" });
    const b = await recordIntent(db, { leagueId: "hypeseason", period: week6, type: "set_lineup", payload: lineup, actor: "planner" });
    expect(a.created).toBe(true);
    expect(b.created).toBe(false);
    expect(b.action.id).toBe(a.action.id);
    const rows = await db.select().from(actions);
    expect(rows.filter((r) => r.idempotencyKey === a.action.idempotencyKey)).toHaveLength(1);
    expect(await history(db, a.action.id)).toHaveLength(1);
  });

  it("treats the same contents with keys in a different order as the same move", async () => {
    const p1 = { assignments: [{ slot: "WR", playerId: "p3" }], note: "x" };
    const p2 = { note: "x", assignments: [{ playerId: "p3", slot: "WR" }] };
    const a = await recordIntent(db, { leagueId: "hypeseason", period: week6, type: "set_lineup", payload: p1, actor: "planner" });
    const b = await recordIntent(db, { leagueId: "hypeseason", period: week6, type: "set_lineup", payload: p2, actor: "planner" });
    expect(b.created).toBe(false);
    expect(b.action.id).toBe(a.action.id);
  });

  it("a different period or type is a different move", async () => {
    const a = await recordIntent(db, { leagueId: "hypeseason", period: { season: 2026, week: 7 }, type: "set_lineup", payload: lineup, actor: "planner" });
    expect(a.created).toBe(true);
  });

  it("many concurrent inserts of the same move yield one row", async () => {
    const payload = { add: "p9", drop: "p8" };
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        recordIntent(db, { leagueId: "hypeseason", period: week6, type: "add_drop", payload, actor: "planner" }),
      ),
    );
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(new Set(results.map((r) => r.action.id)).size).toBe(1);
  });
});

describe("recordIntent revisions (audit BUG-004)", () => {
  const period = { season: 2026, week: 12 };
  const record = (payload: unknown, reopenTerminal?: Parameters<typeof recordIntent>[1]["reopenTerminal"]) =>
    recordIntent(db, { leagueId: "hypeseason", period, type: "set_lineup", payload, actor: "planner", reopenTerminal });

  it("without the opt-in an ended row comes back unchanged; with it the move is recorded again under <key>:r2, r3...", async () => {
    const payload = { lineup: [{ slot: "QB", playerId: "rev1" }] };
    const first = await record(payload);
    const base = idempotencyKey({ leagueId: "hypeseason", period, type: "set_lineup", payload });
    expect(first).toMatchObject({ created: true, revision: 1, action: { idempotencyKey: base } });
    await transition(db, { actionId: first.action.id, from: "proposed", to: "submitted", actor: "kyle:link" });
    await transition(db, { actionId: first.action.id, from: "submitted", to: "failed", actor: "executor:yahoo", note: "locked row" });
    expect(await record(payload)).toMatchObject({ created: false, revision: 1, action: { id: first.action.id, status: "failed" } });
    const seen: Array<{ status: string; actor?: string; note?: string | null }> = [];
    const second = await record(payload, (existing, ending) => (seen.push({ status: existing.status, actor: ending?.actor, note: ending?.note }), true));
    expect(seen).toEqual([{ status: "failed", actor: "executor:yahoo", note: "locked row" }]);
    expect(second).toMatchObject({ created: true, revision: 2, reopenedFrom: first.action.id, action: { idempotencyKey: `${base}:r2`, status: "proposed" } });
    // An open revision is returned as it is, whatever the rule says.
    expect(await record(payload, () => true)).toMatchObject({ created: false, revision: 2, action: { id: second.action.id } });
    expect((await actionByKey(db, base))?.id).toBe(second.action.id);
    await transition(db, { actionId: second.action.id, from: "proposed", to: "expired", actor: "policy" });
    const third = await record(payload, () => true);
    expect(third).toMatchObject({ created: true, revision: 3, reopenedFrom: second.action.id, action: { idempotencyKey: `${base}:r3` } });
    // Without the opt-in a duplicate returns the latest revision, not the first row.
    expect((await record(payload)).action.id).toBe(third.action.id);
    expect((await actionByKey(db, base))?.id).toBe(third.action.id);
  });

  it("never reopens what the rule declines (a move Kyle rejected), and racing reopeners make one revision", async () => {
    const payload = { lineup: [{ slot: "QB", playerId: "rev2" }] };
    const first = await record(payload);
    await transition(db, { actionId: first.action.id, from: "proposed", to: "cancelled", actor: "kyle:slack" });
    const rule = (existing: Parameters<typeof rejectedByKyle>[0], ending: Parameters<typeof rejectedByKyle>[1]) => !rejectedByKyle(existing, ending);
    expect(await record(payload, rule)).toMatchObject({ created: false, action: { id: first.action.id, status: "cancelled" } });
    const other = { lineup: [{ slot: "QB", playerId: "rev3" }] };
    const o = await record(other);
    await transition(db, { actionId: o.action.id, from: "proposed", to: "cancelled", actor: "planner", note: "superseded" });
    const results = await Promise.all(Array.from({ length: 6 }, () => record(other, rule)));
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(new Set(results.map((r) => r.action.id)).size).toBe(1);
    expect(results.every((r) => r.revision === 2)).toBe(true);
  });

  it("tells a move that may have reached the platform from one that never did", async () => {
    const at = new Date();
    const ending = (note: string | null) => ({ fromStatus: "submitted" as const, toStatus: "failed" as const, actor: "executor:yahoo", note, at });
    expect(mayHaveReachedPlatform({ status: "confirmed" }, undefined)).toBe(true);
    expect(mayHaveReachedPlatform({ status: "reported_done" }, undefined)).toBe(true);
    expect(mayHaveReachedPlatform({ status: "failed" }, ending("posted, the re-read did not show it"))).toBe(true);
    expect(mayHaveReachedPlatform({ status: "failed" }, ending("approval expired before execution"))).toBe(false);
    expect(mayHaveReachedPlatform({ status: "expired" }, undefined)).toBe(false);
    expect(rejectedByKyle({ status: "cancelled" }, { ...ending(null), toStatus: "cancelled", actor: "kyle:site" })).toBe(true);
    expect(rejectedByKyle({ status: "cancelled" }, { ...ending(null), toStatus: "cancelled", actor: "planner" })).toBe(false);
  });
});

describe("transition", () => {
  async function fresh(payloadTag: string) {
    const r = await recordIntent(db, { leagueId: "hypeseason", period: week6, type: "add", payload: { add: payloadTag }, actor: "planner" });
    return r.action;
  }

  it("follows the lifecycle and appends an event per step", async () => {
    const a = await fresh("t1");
    const s1 = await transition(db, { actionId: a.id, from: "proposed", to: "submitted", actor: "executor:fods" });
    expect(s1.ok).toBe(true);
    const s2 = await transition(db, { actionId: a.id, from: "submitted", to: "confirmed", actor: "verifier", platformRef: "txn 123" });
    expect(s2.ok && s2.action.status === "confirmed" && s2.action.platformRef === "txn 123").toBe(true);
    const h = await history(db, a.id);
    expect(h.map((e) => e.toStatus)).toEqual(["proposed", "submitted", "confirmed"]);
  });

  it("refuses an illegal transition without touching the database", async () => {
    const a = await fresh("t2");
    const r = await transition(db, { actionId: a.id, from: "proposed", to: "confirmed", actor: "x" });
    expect(r).toEqual({ ok: false, reason: "illegal-transition", from: "proposed", to: "confirmed" });
    expect(await history(db, a.id)).toHaveLength(1);
  });

  it("never confirms a move without what the platform showed (audit BUG-208, hard rule 3)", async () => {
    const a = await fresh("t2-ref");
    await transition(db, { actionId: a.id, from: "proposed", to: "submitted", actor: "kyle:site" });
    expect(await transition(db, { actionId: a.id, from: "submitted", to: "confirmed", actor: "executor:yahoo" })).toEqual({ ok: false, reason: "no-platform-ref", from: "submitted", to: "confirmed" });
    expect(await transition(db, { actionId: a.id, from: "submitted", to: "confirmed", actor: "executor:yahoo", platformRef: "  " })).toMatchObject({ ok: false, reason: "no-platform-ref" });
    expect((await history(db, a.id)).map((e) => e.toStatus)).toEqual(["proposed", "submitted"]);
    expect(await transition(db, { actionId: a.id, from: "submitted", to: "confirmed", actor: "executor:yahoo", platformRef: "https://football.fantasysports.yahoo.com/f1/751011/6 @ 2026-10-18T20:00:00.000Z" })).toMatchObject({ ok: true });
  });

  it("every transition not in ACTION_TRANSITIONS is refused", async () => {
    const a = await fresh("t3");
    for (const from of ACTION_STATUSES) {
      for (const to of ACTION_STATUSES) {
        if (ACTION_TRANSITIONS[from].includes(to)) continue;
        const r = await transition(db, { actionId: a.id, from, to, actor: "x" });
        expect(r.ok).toBe(false);
        if (r.ok === false) expect(r.reason).toBe("illegal-transition");
      }
    }
  });

  it("terminal statuses never move", async () => {
    for (const s of ["confirmed", "failed", "expired", "cancelled"] as ActionStatus[]) {
      expect(ACTION_TRANSITIONS[s]).toEqual([]);
    }
  });

  it("two racing transitions from the same status produce one winner", async () => {
    const a = await fresh("t4");
    const results = await Promise.all([
      transition(db, { actionId: a.id, from: "proposed", to: "submitted", actor: "executor-a" }),
      transition(db, { actionId: a.id, from: "proposed", to: "cancelled", actor: "kyle" }),
      transition(db, { actionId: a.id, from: "proposed", to: "submitted", actor: "executor-b" }),
    ]);
    const winners = results.filter((r) => r.ok);
    expect(winners).toHaveLength(1);
    const losers = results.filter((r) => !r.ok);
    for (const l of losers) expect(l.ok === false && l.reason === "status-mismatch").toBe(true);
    const h = await history(db, a.id);
    expect(h).toHaveLength(2);
  });

  it("the same job delivered twice submits once", async () => {
    const a = await fresh("t5");
    const first = await transition(db, { actionId: a.id, from: "proposed", to: "submitted", actor: "executor" });
    const again = await transition(db, { actionId: a.id, from: "proposed", to: "submitted", actor: "executor" });
    expect(first.ok).toBe(true);
    expect(again.ok === false && again.reason === "status-mismatch" && again.current === "submitted").toBe(true);
  });

  it("reports not-found for an unknown action", async () => {
    const r = await transition(db, { actionId: "nope", from: "proposed", to: "submitted", actor: "x" });
    expect(r).toEqual({ ok: false, reason: "not-found" });
  });

  it("a row the clock expired (status expired) cannot be submitted", async () => {
    const a = await fresh("t6");
    await transition(db, { actionId: a.id, from: "proposed", to: "awaiting_approval", actor: "policy" });
    await transition(db, { actionId: a.id, from: "awaiting_approval", to: "expired", actor: "clock" });
    const late = await transition(db, { actionId: a.id, from: "awaiting_approval", to: "submitted", actor: "kyle:ntfy" });
    expect(late).toEqual({ ok: false, reason: "status-mismatch", expected: "awaiting_approval", current: "expired" });
    expect(await transition(db, { actionId: a.id, from: "expired", to: "submitted", actor: "kyle:ntfy" })).toMatchObject({ ok: false, reason: "illegal-transition" });
  });

  it("a past approvalExpiresAt stays on the row through every step, for the readers that refuse it (audit BUG-208)", async () => {
    // The ledger does not read the clock: the site's Approve (decide.ts), the to-do and the badge (waitingOnKyleCount)
    // and both executors (a submitted row past it fails "approval expired") read this column, so it must never be lost.
    const past = new Date("2026-10-18T16:00:00Z");
    const a = (await recordIntent(db, { leagueId: "hypeseason", period: week6, type: "add", payload: { add: "t7" }, actor: "planner", approvalExpiresAt: past })).action;
    expect(a.approvalExpiresAt).toEqual(past);
    const alerted = await transition(db, { actionId: a.id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
    expect(alerted.ok && alerted.action.approvalExpiresAt).toEqual(past);
    const approved = await transition(db, { actionId: a.id, from: "awaiting_approval", to: "submitted", actor: "kyle:link" });
    expect(approved.ok && approved.action.approvalExpiresAt).toEqual(past);
  });
});

describe("database guards", () => {
  it("action_events cannot be updated or deleted", async () => {
    const a = (await recordIntent(db, { leagueId: "hypeseason", period: week6, type: "drop", payload: { drop: "g1" }, actor: "planner" })).action;
    const [ev] = await history(db, a.id);
    await expectDbError(db.update(actionEvents).set({ note: "edited" }).where(sql`id = ${ev!.id}`), /append-only/);
    await expectDbError(db.delete(actionEvents).where(sql`id = ${ev!.id}`), /append-only/);
  });

  it("an action's payload and identity cannot be rewritten, and rows cannot be deleted", async () => {
    const a = (await recordIntent(db, { leagueId: "hypeseason", period: week6, type: "drop", payload: { drop: "g2" }, actor: "planner" })).action;
    await expectDbError(db.update(actions).set({ payload: { drop: "someone-else" } }).where(sql`id = ${a.id}`), /immutable/);
    await expectDbError(db.update(actions).set({ type: "add" }).where(sql`id = ${a.id}`), /immutable/);
    await expectDbError(db.delete(actions).where(sql`id = ${a.id}`), /append-only/);
  });

  it("the database's lifecycle is @fa/core's, pair by pair (migration 0012, audit BUG-208)", async () => {
    for (const from of ACTION_STATUSES) {
      for (const to of ACTION_STATUSES) {
        const res = (await db.execute(sql`select action_status_allowed(${from}::action_status, ${to}::action_status) as ok`)) as unknown as { rows: Array<{ ok: boolean }> };
        expect(res.rows[0]!.ok, `${from} -> ${to}`).toBe(ACTION_TRANSITIONS[from].includes(to));
      }
    }
  });

  it("a write outside the ledger cannot skip the lifecycle or confirm without a platform ref (audit BUG-208)", async () => {
    const a = (await recordIntent(db, { leagueId: "hypeseason", period: week6, type: "drop", payload: { drop: "g-raw" }, actor: "planner" })).action;
    await expectDbError(db.update(actions).set({ status: "confirmed", platformRef: "page" }).where(sql`id = ${a.id}`), /cannot go from proposed to confirmed/);
    await expectDbError(db.update(actions).set({ status: "failed" }).where(sql`id = ${a.id}`), /cannot go from proposed to failed/);
    await transition(db, { actionId: a.id, from: "proposed", to: "submitted", actor: "kyle:link" });
    await expectDbError(db.update(actions).set({ status: "confirmed" }).where(sql`id = ${a.id}`), /needs platform_ref/);
    await expectDbError(db.update(actions).set({ status: "confirmed", platformRef: " " }).where(sql`id = ${a.id}`), /needs platform_ref/);
    // Events: a step the lifecycle has not got, a first event that is not proposed, one that is not where the row is.
    const ev = (from: ActionStatus | null, to: ActionStatus) => db.insert(actionEvents).values({ id: `ev-${from}-${to}-${Math.random()}`, actionId: a.id, fromStatus: from, toStatus: to, actor: "raw" });
    await expectDbError(ev("proposed", "confirmed"), /cannot record proposed to confirmed/);
    await expectDbError(ev(null, "submitted"), /first event is proposed/);
    await expectDbError(ev("submitted", "failed"), /ends in failed but the action is submitted/);
    // What the ledger's own writers do still goes: a note on the row's status, a legal step, an explanation edit.
    await ev("submitted", "submitted");
    await db.update(actions).set({ explanation: { summary: "edited" } }).where(sql`id = ${a.id}`);
    expect(await transition(db, { actionId: a.id, from: "submitted", to: "confirmed", actor: "executor:yahoo", platformRef: "re-read" })).toMatchObject({ ok: true });
    // A confirmed row keeps saying what the platform showed.
    await expectDbError(db.update(actions).set({ platformRef: null }).where(sql`id = ${a.id}`), /needs platform_ref/);
    expect((await history(db, a.id)).map((e) => `${e.fromStatus}>${e.toStatus}`)).toEqual(["null>proposed", "proposed>submitted", "submitted>submitted", "submitted>confirmed"]);
  });

  it("a raw duplicate insert is refused by the unique constraint", async () => {
    const a = (await recordIntent(db, { leagueId: "hypeseason", period: week6, type: "drop", payload: { drop: "g3" }, actor: "planner" })).action;
    await expectDbError(db.insert(actions).values({ ...a, id: "another-id" }), /unique|duplicate/i);
  });

  it("a row is created proposed with no platform ref, whoever writes it (migration 0022, audit Dec 22 B-06)", async () => {
    const raw = (id: string, more: Record<string, unknown>) => db.insert(actions).values({ id, leagueId: "hypeseason", periodKey: "2026-w06", type: "add", idempotencyKey: id, payload: { add: id }, ...more } as never);
    // A repair statement typed during an incident: confirmed with no history, or with a made-up platform ref.
    for (const status of ACTION_STATUSES.filter((x) => x !== "proposed")) await expectDbError(raw(`raw-${status}`, { status }), new RegExp(`a move starts proposed, not ${status}`));
    await expectDbError(raw("raw-confirmed-ref", { status: "confirmed", platformRef: "yahoo:roster" }), /starts proposed/);
    await expectDbError(raw("raw-ref", { status: "proposed", platformRef: "yahoo:roster" }), /new move has no platform_ref/);
    // A plain proposed row (what the ledger writes) still goes, and then moves only along the lifecycle.
    await raw("raw-ok", { status: "proposed" });
    await expectDbError(db.update(actions).set({ status: "confirmed", platformRef: "x" }).where(sql`id = 'raw-ok'`), /cannot go from proposed to confirmed/);
    // The tests' own seeding helper walks the lifecycle instead.
    const [seeded] = await insertActions(db, [{ id: "seed-1", leagueId: "hypeseason", periodKey: "2026-w06", type: "add", idempotencyKey: "seed-1", payload: { add: "s1" }, status: "confirmed" }]);
    expect(seeded).toMatchObject({ status: "confirmed", platformRef: "test:seed-1" });
  });

  it("an action-type pause must name a league", async () => {
    await expectDbError(db.insert(pauses).values({ id: "bad", leagueId: null, actionType: "add", reason: "x", createdBy: "test" }), /pauses_scope/);
  });

  it("a detected override is recorded once per player and period", async () => {
    const row = { id: "o1", leagueId: "hypeseason", periodKey: "2026-w06", kind: "detected" as const, playerId: "p7", slot: "BN" };
    await db.insert(manualOverrides).values(row);
    await expectDbError(db.insert(manualOverrides).values({ ...row, id: "o2" }), /unique|duplicate/i);
  });
});

describe("pauses", () => {
  it("global, league and action-type pauses each block the right scope", async () => {
    expect(await isPaused(db, "hypeseason", "add")).toBe(false);
    const g = await pause(db, { reason: "maintenance", createdBy: "kyle" });
    expect(await isPaused(db, "hypeseason", "add")).toBe(true);
    await clearPause(db, g);
    expect(await isPaused(db, "hypeseason", "add")).toBe(false);

    const t = await pause(db, { leagueId: "hypeseason", actionType: "trade_propose", reason: "deadline passed", createdBy: "planner" });
    expect(await isPaused(db, "hypeseason", "trade_propose")).toBe(true);
    expect(await isPaused(db, "hypeseason", "add")).toBe(false);
    await clearPause(db, t);

    const l = await pause(db, { leagueId: "hypeseason", reason: "observation week", createdBy: "kyle" });
    expect(await isPaused(db, "hypeseason", "set_lineup")).toBe(true);
    await clearPause(db, l);
  });

  it("isLeaguePaused is a global or whole-league pause only, never one action type (audit BUG-055)", async () => {
    expect(await isLeaguePaused(db, "hypeseason")).toBe(false);
    const t = await pause(db, { leagueId: "hypeseason", actionType: "set_lineup", reason: "lineups by hand", createdBy: "kyle:site" });
    expect(await isLeaguePaused(db, "hypeseason")).toBe(false);
    await clearPause(db, t);
    const l = await pause(db, { leagueId: "hypeseason", reason: "bye week", createdBy: "kyle:site" });
    expect(await isLeaguePaused(db, "hypeseason")).toBe(true);
    await clearPause(db, l);
    const g = await pause(db, { reason: "maintenance", createdBy: "kyle" });
    expect(await isLeaguePaused(db, "hypeseason")).toBe(true);
    await clearPause(db, g);
  });

  it("ownLeaguePause is the league's own whole-league pause only: never the global Stop or one move type (the offseason switch)", async () => {
    expect(await ownLeaguePause(db, "hypeseason")).toBeUndefined();
    const g = await pause(db, { reason: "maintenance", createdBy: "kyle" });
    const t = await pause(db, { leagueId: "hypeseason", actionType: "set_lineup", reason: "lineups by hand", createdBy: "kyle:site" });
    expect(await ownLeaguePause(db, "hypeseason")).toBeUndefined();
    const l = await pause(db, { leagueId: "hypeseason", reason: "offseason", createdBy: "kyle:site" });
    expect(await ownLeaguePause(db, "hypeseason")).toMatchObject({ id: l, reason: "offseason" });
    await clearPause(db, l);
    expect(await ownLeaguePause(db, "hypeseason")).toBeUndefined();
    await clearPause(db, t);
    await clearPause(db, g);
  });

  it("a double tap pauses once; an unpause clears only an active pause of its league or a global one (audit BUG-200)", async () => {
    const active = async () => (await db.select().from(pauses).where(sql`cleared_at is null`)).map((p) => p.id);
    expect(await active()).toEqual([]);
    const [a, b] = await Promise.all([
      pause(db, { leagueId: "hypeseason", actionType: "add_drop", reason: "paused on the site", createdBy: "kyle:site" }),
      pause(db, { leagueId: "hypeseason", actionType: "add_drop", reason: "paused on the site", createdBy: "kyle:site" }),
    ]);
    expect(a).toBe(b);
    expect(await active()).toEqual([a]);
    // Another scope is its own pause.
    const whole = await pause(db, { leagueId: "hypeseason", reason: "bye week", createdBy: "kyle:site" });
    expect(whole).not.toBe(a);
    // Another league's page cannot clear it; its own can, once (the first clear's time stays).
    await db.insert(leagues).values({ id: "other", name: "Other", sport: "nfl", platform: "yahoo" }).onConflictDoNothing();
    expect(await clearPause(db, a, { leagueId: "other" })).toBe(false);
    expect(await clearPause(db, a, { leagueId: "hypeseason" })).toBe(true);
    const [first] = await db.select().from(pauses).where(sql`id = ${a}`);
    expect(await clearPause(db, a, { leagueId: "hypeseason" })).toBe(false);
    const [again] = await db.select().from(pauses).where(sql`id = ${a}`);
    expect(again!.clearedAt).toEqual(first!.clearedAt);
    // A global pause shows on every league's page, so any league's Unpause clears it.
    const g = await pause(db, { reason: "maintenance", createdBy: "kyle" });
    expect(await clearPause(db, g, { leagueId: "other" })).toBe(true);
    expect(await clearPause(db, whole)).toBe(true);
    expect(await active()).toEqual([]);
    // Once cleared, the same pause can be made again.
    const later = await pause(db, { leagueId: "hypeseason", actionType: "add_drop", reason: "paused on the site", createdBy: "kyle:site" });
    expect(later).not.toBe(a);
    await clearPause(db, later);
  });
});

describe("openActions", () => {
  it("lists only non-terminal actions", async () => {
    const open = await openActions(db, "hypeseason");
    expect(open.every((a) => !["confirmed", "failed", "expired", "cancelled", "reported_done"].includes(a.status))).toBe(true);
    expect(open.length).toBeGreaterThan(0);
  });
});

describe("applyDecision and expireOpen", () => {
  const week9 = { season: 2026, week: 9 };
  async function fresh(tag: string, status?: ActionStatus) {
    const r = await recordIntent(db, { leagueId: "hypeseason", period: week9, type: "add", payload: { add: tag }, actor: "planner" });
    if (status === "alerted" || status === "awaiting_approval") await transition(db, { actionId: r.action.id, from: "proposed", to: status, actor: "notifier" });
    return r.action.id;
  }

  it("settles every move a token names from its current status; done needs the move to have been alerted", async () => {
    const alerted = await fresh("d1", "alerted");
    const proposed = await fresh("d2");
    const r = await applyDecision(db, { actionIds: [alerted, proposed], decision: "done", actor: "kyle:link" });
    expect(r.applied).toBe(1);
    expect(r.outcomes).toEqual([
      { actionId: alerted, ok: true, type: "add", status: "reported_done" },
      { actionId: proposed, ok: false, reason: "already-handled", type: "add", status: "proposed" },
    ]);
    expect((await applyDecision(db, { actionIds: [proposed], decision: "reject", actor: "kyle:link" })).outcomes[0]).toMatchObject({ ok: true, status: "cancelled" });
    expect((await history(db, alerted)).map((e) => `${e.toStatus}:${e.actor}`)).toEqual(["proposed:planner", "alerted:notifier", "reported_done:kyle:link"]);
  });
  it("is single use and tells a handled move from a missing one; a repeated id counts once", async () => {
    const a = await fresh("d3", "awaiting_approval");
    expect((await applyDecision(db, { actionIds: [a, a], decision: "approve", actor: "kyle:slack" })).outcomes).toEqual([{ actionId: a, ok: true, type: "add", status: "submitted" }]);
    const again = await applyDecision(db, { actionIds: [a, "nope"], decision: "approve", actor: "kyle:slack" });
    expect(again.applied).toBe(0);
    expect(again.outcomes).toEqual([{ actionId: a, ok: false, reason: "already-handled", type: "add", status: "submitted" }, { actionId: "nope", ok: false, reason: "not-found" }]);
    // Reject after Approve withdraws the approved move while no executor has run it (audit BUG-014); once only.
    expect((await applyDecision(db, { actionIds: [a], decision: "reject", actor: "kyle:slack" })).outcomes).toEqual([{ actionId: a, ok: true, type: "add", status: "cancelled" }]);
    expect((await applyDecision(db, { actionIds: [a], decision: "reject", actor: "kyle:slack" })).outcomes).toEqual([{ actionId: a, ok: false, reason: "already-handled", type: "add", status: "cancelled" }]);
  });
  it("approve never takes an alerted move: it is skipped as already handled, so a manual-mode alert cannot submit", async () => {
    const a = await fresh("d4", "alerted");
    const r = await applyDecision(db, { actionIds: [a], decision: "approve", actor: "kyle:link" });
    expect(r.outcomes[0]).toMatchObject({ ok: false, reason: "already-handled", status: "alerted" });
  });
  it("expireOpen closes the period's proposed, alerted and awaiting moves and leaves the rest alone", async () => {
    const week11 = { season: 2026, week: 11 };
    const make = async (tag: string, status?: ActionStatus) => {
      const r = await recordIntent(db, { leagueId: "hypeseason", period: week11, type: "add", payload: { add: tag }, actor: "planner" });
      if (status === "alerted" || status === "awaiting_approval") await transition(db, { actionId: r.action.id, from: "proposed", to: status, actor: "notifier" });
      return r.action.id;
    };
    const p = await make("e1");
    const al = await make("e2", "alerted");
    const aw = await make("e3", "awaiting_approval");
    const done = await make("e4", "alerted");
    await transition(db, { actionId: done, from: "alerted", to: "reported_done", actor: "kyle:link" });
    const sub = await make("e6");
    await transition(db, { actionId: sub, from: "proposed", to: "submitted", actor: "kyle:link" }); // approved, never executed
    const other = (await recordIntent(db, { leagueId: "hypeseason", period: { season: 2026, week: 12 }, type: "add", payload: { add: "e5" }, actor: "planner" })).action.id;
    const expired = await expireOpen(db, "hypeseason", "2026-w11", "week graded");
    expect(new Set(expired)).toEqual(new Set([p, al, aw, sub]));
    const status = async (id: string) => (await db.select({ s: actions.status }).from(actions).where(sql`${actions.id} = ${id}`))[0]!.s;
    expect(await status(done)).toBe("reported_done");
    expect(await status(other)).toBe("proposed");
    expect((await history(db, al)).at(-1)).toMatchObject({ toStatus: "expired", actor: "policy", note: "week graded" });
    expect(await expireOpen(db, "hypeseason", "2026-w11")).toEqual([]);
  });
});

describe("restampOpenAction", () => {
  it("re-points an open row with an event in the same step, and takes the new approval expiry (audit BUG-208)", async () => {
    const first = new Date("2026-11-24T23:30:00Z");
    const r = await recordIntent(db, { leagueId: "hypeseason", period: { season: 2026, week: 13 }, type: "add", payload: { add: "rs1" }, actor: "planner", explanation: { summary: "old" }, provenance: { snapshotIds: ["plan-1"] }, approvalExpiresAt: first });
    await transition(db, { actionId: r.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier", note: "T-90 KC@DEN" });
    const later = new Date("2026-11-25T00:30:00Z");
    expect(await restampOpenAction(db, { actionId: r.action.id, explanation: { summary: "new" }, provenance: { snapshotIds: ["plan-2"] }, approvalExpiresAt: later })).toBe(true);
    const [row] = await db.select().from(actions).where(sql`${actions.id} = ${r.action.id}`);
    expect(row).toMatchObject({ status: "awaiting_approval", explanation: { summary: "new" }, provenance: { snapshotIds: ["plan-2"] }, approvalExpiresAt: later });
    const last = (await history(db, r.action.id)).at(-1)!;
    expect(last).toMatchObject({ fromStatus: "awaiting_approval", toStatus: "awaiting_approval", actor: "planner", note: null, data: { restamped: { snapshotIds: ["plan-2"], approvalExpiresAt: later.toISOString() } } });
    // Without an expiry the row keeps its own.
    expect(await restampOpenAction(db, { actionId: r.action.id, explanation: { summary: "newer" }, provenance: { snapshotIds: ["plan-3"] }, actor: "planner:t90" })).toBe(true);
    expect((await db.select().from(actions).where(sql`${actions.id} = ${r.action.id}`))[0]!.approvalExpiresAt).toEqual(later);
    expect((await history(db, r.action.id)).at(-1)).toMatchObject({ actor: "planner:t90", data: { restamped: { snapshotIds: ["plan-3"] } } });
    // Approved: left alone, and no event.
    await transition(db, { actionId: r.action.id, from: "awaiting_approval", to: "submitted", actor: "kyle:link" });
    const before = (await history(db, r.action.id)).length;
    expect(await restampOpenAction(db, { actionId: r.action.id, explanation: { summary: "x" }, provenance: { snapshotIds: ["plan-4"] } })).toBe(false);
    expect(await history(db, r.action.id)).toHaveLength(before);
  });
});

describe("recordNote", () => {
  it("adds an event that changes nothing, only while the row is still in the status it names", async () => {
    const r = await recordIntent(db, { leagueId: "hypeseason", period: { season: 2026, week: 9 }, type: "drop", payload: { add: null, drop: "p-note" }, actor: "planner" });
    await transition(db, { actionId: r.action.id, from: "proposed", to: "submitted", actor: "kyle:link" });
    expect(await recordNote(db, { actionId: r.action.id, status: "submitted", actor: "executor:yahoo", note: "held: Yahoo returned 503", data: { held: true } })).toBe(true);
    expect(await recordNote(db, { actionId: r.action.id, status: "proposed", actor: "executor:yahoo", note: "stale" })).toBe(false);
    const events = await history(db, r.action.id);
    expect(events.map((e) => [e.fromStatus, e.toStatus, e.note])).toEqual([[null, "proposed", null], ["proposed", "submitted", null], ["submitted", "submitted", "held: Yahoo returned 503"]]);
    expect((await db.select().from(actions).where(sql`${actions.id} = ${r.action.id}`))[0]!.status).toBe("submitted");
  });
});

describe("recordIntent with a first step (audit R-01)", () => {
  const period = { season: 2026, week: 31 };
  const step = { to: "awaiting_approval", actor: "notifier", note: "on Kyle's to-do" } as const;

  it("records the row and its first step in one transaction: created, then the step, in that order", async () => {
    const r = await recordIntent(db, { leagueId: "hypeseason", period, type: "add_drop", payload: { add: "s1" }, actor: "planner", firstStep: step });
    expect(r).toMatchObject({ created: true, placed: true, revision: 1 });
    expect(r.action.status).toBe("awaiting_approval");
    expect((await history(db, r.action.id)).map((e) => [e.fromStatus, e.toStatus, e.actor, e.note])).toEqual([
      [null, "proposed", "planner", null],
      ["proposed", "awaiting_approval", "notifier", "on Kyle's to-do"],
    ]);
    // The same move again: the row is past `proposed`, so nothing is placed and nothing changes.
    const again = await recordIntent(db, { leagueId: "hypeseason", period, type: "add_drop", payload: { add: "s1" }, actor: "planner", firstStep: step });
    expect(again).toMatchObject({ created: false, revision: 1 });
    expect(again.placed).toBeUndefined();
    expect(await history(db, r.action.id)).toHaveLength(2);
  });

  it("finishes the step on a row an earlier run left proposed, says so, and takes the new approval expiry", async () => {
    const stranded = await recordIntent(db, { leagueId: "hypeseason", period, type: "add_drop", payload: { add: "s2" }, actor: "planner", approvalExpiresAt: new Date("2026-01-01T00:00:00Z") });
    expect(stranded.action.status).toBe("proposed");
    const expires = new Date("2030-01-01T00:00:00Z");
    const healed = await recordIntent(db, { leagueId: "hypeseason", period, type: "add_drop", payload: { add: "s2" }, actor: "planner", approvalExpiresAt: expires, firstStep: step });
    expect(healed).toMatchObject({ created: false, placed: true, revision: 1 });
    expect(healed.action.id).toBe(stranded.action.id);
    expect(healed.action.status).toBe("awaiting_approval");
    expect(healed.action.approvalExpiresAt).toEqual(expires);
    expect((await history(db, healed.action.id)).map((e) => e.toStatus)).toEqual(["proposed", "awaiting_approval"]);
    // Two callers racing to finish it: one places, the other finds it placed.
    const raced = await recordIntent(db, { leagueId: "hypeseason", period, type: "add_drop", payload: { add: "s3" }, actor: "planner" });
    const both = await Promise.all([1, 2].map(() => recordIntent(db, { leagueId: "hypeseason", period, type: "add_drop", payload: { add: "s3" }, actor: "planner", firstStep: step })));
    expect(both.filter((b) => b.placed)).toHaveLength(1);
    expect(await history(db, raced.action.id)).toHaveLength(2);
  });

  it("places a reopened revision too, and refuses a first step the lifecycle does not allow", async () => {
    const first = await recordIntent(db, { leagueId: "hypeseason", period, type: "add_drop", payload: { add: "s4" }, actor: "planner", firstStep: step });
    await transition(db, { actionId: first.action.id, from: "awaiting_approval", to: "expired", actor: "policy" });
    const next = await recordIntent(db, { leagueId: "hypeseason", period, type: "add_drop", payload: { add: "s4" }, actor: "planner", firstStep: { to: "alerted", actor: "notifier" }, reopenTerminal: () => true });
    expect(next).toMatchObject({ created: true, placed: true, revision: 2, reopenedFrom: first.action.id });
    expect(next.action.status).toBe("alerted");
    await expect(recordIntent(db, { leagueId: "hypeseason", period, type: "add_drop", payload: { add: "s5" }, actor: "planner", firstStep: { to: "confirmed", actor: "x" } })).rejects.toThrow(/first step/);
    expect(await actionByKey(db, idempotencyKey({ leagueId: "hypeseason", period, type: "add_drop", payload: { add: "s5" } }))).toBeUndefined();
  });
});

describe("expireLapsed (audit B-02)", () => {
  it("expires proposed and awaiting rows whose approval ran out, and nothing else", async () => {
    const period = { season: 2026, week: 32 };
    const now = new Date("2026-12-17T18:00:00Z");
    const past = new Date("2026-12-16T18:00:00Z");
    const later = new Date("2026-12-18T18:00:00Z");
    const make = async (name: string, o: { expires?: Date; to?: "awaiting_approval" | "alerted" | "submitted"; type?: "add_drop" | "set_lineup" }) =>
      (await recordIntent(db, { leagueId: "hypeseason", period, type: o.type ?? "add_drop", payload: { add: name }, actor: "planner", ...(o.expires ? { approvalExpiresAt: o.expires } : {}), ...(o.to ? { firstStep: { to: o.to, actor: "notifier" } } : {}) })).action.id;
    const lapsedAsk = await make("l1", { expires: past, to: "awaiting_approval" });
    const lapsedProposed = await make("l2", { expires: past });
    const lapsedLineup = await make("l3", { expires: past, to: "awaiting_approval", type: "set_lineup" });
    const stillGood = await make("l4", { expires: later, to: "awaiting_approval" });
    const noExpiry = await make("l5", { to: "awaiting_approval" });
    const byHand = await make("l6", { expires: past, to: "alerted" });
    const approved = await make("l7", { expires: past, to: "submitted" });
    const expired = await expireLapsed(db, now, { exceptTypes: ["set_lineup"] });
    expect([...expired].sort()).toEqual([lapsedAsk, lapsedProposed].sort());
    const statusOf = async (id: string) => (await db.select().from(actions).where(sql`${actions.id} = ${id}`))[0]!.status;
    expect(await Promise.all([lapsedAsk, lapsedProposed, lapsedLineup, stillGood, noExpiry, byHand, approved].map(statusOf))).toEqual(["expired", "expired", "awaiting_approval", "awaiting_approval", "awaiting_approval", "alerted", "submitted"]);
    expect((await history(db, lapsedAsk)).at(-1)).toMatchObject({ fromStatus: "awaiting_approval", toStatus: "expired", actor: "policy", note: "not approved in time" });
    // A second sweep finds nothing; another league's sweep does not touch this one; without the exception the lineup goes.
    expect(await expireLapsed(db, now, { exceptTypes: ["set_lineup"] })).toEqual([]);
    expect(await expireLapsed(db, now, { leagueId: "someone-else" })).toEqual([]);
    expect(await expireLapsed(db, now, { leagueId: "hypeseason" })).toEqual([lapsedLineup]);
  });
});

describe("expireStaleByHand (Kyle, Dec 21 2026: by-hand reminders clear after 7 days)", () => {
  it("expires alerted rows a week after they were first alerted, never a contract deadline or fee row, and a note does not restart the clock", async () => {
    const period = { season: 2026, week: 33 };
    const make = async (name: string, type: "add_drop" | "contract", to: "alerted" | "awaiting_approval", payload: Record<string, string> = { add: name }) =>
      (await recordIntent(db, { leagueId: "hypeseason", period, type, payload, actor: "planner", firstStep: { to, actor: "notifier" } })).action.id;
    const byHand = await make("s1", "add_drop", "alerted");
    const noted = await make("s2", "add_drop", "alerted");
    const contract = await make("s3", "contract", "alerted", { deadline: "extension", player: "s3" });
    const ask = await make("s4", "add_drop", "awaiting_approval");
    // A trade's fee row closes when FODS shows it paid; a signing liked on the League tab clears like any by-hand card
    // (audit BUG-018 of Dec 27: it never closed).
    const fee = await make("s5", "contract", "alerted", { fee: "trade:s5" });
    const signing = await make("s6", "contract", "alerted", { freeAgent: "s6", route: "standard" });
    const statusOf = async (id: string) => (await db.select().from(actions).where(sql`${actions.id} = ${id}`))[0]!.status;
    const day = 86_400_000;
    // Six days on: nothing is old enough.
    expect(await expireStaleByHand(db, new Date(Date.now() + 6 * day))).toEqual([]);
    expect(await recordNote(db, { actionId: noted, status: "alerted", actor: "notifier", note: "nudged again" })).toBe(true);
    const expired = await expireStaleByHand(db, new Date(Date.now() + 8 * day));
    expect(expired).toEqual(expect.arrayContaining([byHand, noted, signing]));
    expect(expired).not.toContain(contract);
    expect(expired).not.toContain(fee);
    expect(expired).not.toContain(ask);
    expect(await Promise.all([byHand, noted, contract, ask, fee, signing].map(statusOf))).toEqual(["expired", "expired", "alerted", "awaiting_approval", "alerted", "expired"]);
    expect((await history(db, byHand)).at(-1)).toMatchObject({ fromStatus: "alerted", toStatus: "expired", actor: "policy", note: "by hand, not done in 7 days" });
    expect(await expireStaleByHand(db, new Date(Date.now() + 8 * day))).toEqual([]);
    expect(await expireStaleByHand(db, new Date(Date.now() + 8 * day), { exceptTypes: [], leagueId: "someone-else" })).toEqual([]);
    // Deadline and fee rows keep their own rule whatever kinds are left out.
    expect(await expireStaleByHand(db, new Date(Date.now() + 8 * day), { exceptTypes: [] })).toEqual([]);
    expect(await Promise.all([contract, fee].map(statusOf))).toEqual(["alerted", "alerted"]);
  });
});

describe("undoDone (audit U-08; Kyle's card Dec 22 2026, \"Undo for 24 hours\")", () => {
  const period = { season: 2026, week: 34 };
  const hour = 3_600_000;
  const byHand = async (name: string) => (await recordIntent(db, { leagueId: "hypeseason", period, type: "add_drop", payload: { add: name }, actor: "planner", firstStep: { to: "alerted", actor: "notifier" } })).action.id;
  const done = async (id: string, actor = "kyle:site") => expect((await applyDecision(db, { actionIds: [id], decision: "done", actor })).applied).toBe(1);
  const statusOf = async (id: string) => (await db.select().from(actions).where(sql`${actions.id} = ${id}`))[0]!.status;

  it("takes back Kyle's own Done within 24 hours: the by-hand card is back, and Done and Undo work again", async () => {
    const id = await byHand("u1");
    await done(id, "kyle:slack");
    const doneAt = (await history(db, id)).at(-1)!.at;
    expect(undoDoneUntil({ status: "reported_done" }, await history(db, id), new Date())).toEqual(new Date(doneAt.getTime() + 24 * hour));
    expect(await undoDone(db, { actionId: id, actor: "kyle:site", now: new Date(Date.now() + 23 * hour) })).toMatchObject({ ok: true, action: { status: "alerted" } });
    expect((await history(db, id)).map((e) => `${e.fromStatus}>${e.toStatus} ${e.actor}`)).toEqual(["null>proposed planner", "proposed>alerted notifier", "alerted>reported_done kyle:slack", "reported_done>alerted kyle:site"]);
    // The card is open again: Done takes it, and that Done can be undone in its turn.
    await done(id);
    expect((await undoDone(db, { actionId: id, actor: "kyle:site", now: new Date() })).ok).toBe(true);
    expect(await statusOf(id)).toBe("alerted");
  });

  it("refuses after 24 hours, a Done that was not Kyle's tap, a move the platform confirmed, and anyone but Kyle; the row stays as it is", async () => {
    const late = await byHand("u2");
    await done(late, "kyle:link");
    expect(await undoDone(db, { actionId: late, actor: "kyle:site", now: new Date(Date.now() + 25 * hour) })).toMatchObject({ ok: false, reason: "too-late", doneAt: expect.any(Date) });
    expect(undoDoneUntil({ status: "reported_done" }, await history(db, late), new Date(Date.now() + 25 * hour))).toBeUndefined();
    const notHis = await byHand("u3");
    expect(await transition(db, { actionId: notHis, from: "alerted", to: "reported_done", actor: "claude:chat", note: "Kyle said so in chat" })).toMatchObject({ ok: true });
    expect(await undoDone(db, { actionId: notHis, actor: "kyle:site", now: new Date() })).toMatchObject({ ok: false, reason: "not-kyles" });
    const confirmed = await byHand("u4");
    await done(confirmed);
    expect(await transition(db, { actionId: confirmed, from: "reported_done", to: "confirmed", actor: "executor:yahoo", platformRef: "roster shows the add" })).toMatchObject({ ok: true });
    expect(await undoDone(db, { actionId: confirmed, actor: "kyle:site", now: new Date() })).toEqual({ ok: false, reason: "not-done", status: "confirmed" });
    expect(undoDoneUntil({ status: "confirmed" }, await history(db, confirmed), new Date())).toBeUndefined();
    const byJob = await byHand("u5");
    await done(byJob);
    expect(await undoDone(db, { actionId: byJob, actor: "policy", now: new Date() })).toEqual({ ok: false, reason: "not-kyles" });
    expect(await undoDone(db, { actionId: await byHand("u6"), actor: "kyle:site", now: new Date() })).toEqual({ ok: false, reason: "not-done", status: "alerted" });
    expect(await undoDone(db, { actionId: "00000000-0000-4000-8000-000000000000", actor: "kyle:site", now: new Date() })).toEqual({ ok: false, reason: "not-found" });
    expect(await Promise.all([late, notHis, confirmed, byJob].map(statusOf))).toEqual(["reported_done", "reported_done", "confirmed", "reported_done"]);
  });

  it("an undone card's 7-day clock still runs from when it first went out", async () => {
    const id = await byHand("u7");
    await done(id);
    expect((await undoDone(db, { actionId: id, actor: "kyle:site", now: new Date() })).ok).toBe(true);
    expect(await expireStaleByHand(db, new Date(Date.now() + 6 * 86_400_000))).not.toContain(id);
    expect(await expireStaleByHand(db, new Date(Date.now() + 8 * 86_400_000))).toContain(id);
  });
});
