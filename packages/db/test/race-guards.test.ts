/**
 * The guards behind the race fixes (BUG-050, BUG-053, BUG-101, BUG-146 and the ledger's "one winner"), tested in a way
 * that can fail (audit H-04).
 *
 * What the older tests do NOT cover: `settings-race`, `exceptions`, `read-requests`, `ledger` and `notifications` call
 * the functions under `Promise.all`, but PGlite is one connection and runs transactions one after another, so those
 * tests stay green with the lock removed. They check behaviour, not the lock.
 *
 * What these tests cover, without real concurrency:
 *  - the lock is in the SQL each function sends, and comes before the read it protects (a `FOR UPDATE` on the row, or
 *    an advisory lock): remove it and the test fails;
 *  - where the guard is in the data itself (a conditional UPDATE, a unique index), the function's own statement is
 *    captured and sent again as a second caller would send it, and must change nothing.
 *
 * What still is not covered here: that two real connections block each other. That needs a real Postgres (Kyle's
 * manual CI run could add a service container); the locks themselves are Postgres's.
 */
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  actionEvents, actions, appendTradeNote, applyAutomation, exceptions, leagues, pause, pauses, raiseException, readRequests, recordIntent, recordNote, recordTradeReaction,
  requestRead, seedRegistry, transition, updateLadder, updatePreferences, updateRegistry,
} from "../src/index";
import { openMemoryDb } from "../src/testing";

const now = new Date("2026-10-31T18:00:00Z");
const week6 = { season: 2026, week: 6 };

interface Sent {
  query: string;
  params: unknown[];
}

async function setup() {
  const sent: Sent[] = [];
  const h = await openMemoryDb({ onQuery: (query, params) => sent.push({ query, params }) });
  await h.db.insert(leagues).values([
    { id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: { automation: { set_lineup: "auto" } } },
    { id: "hypeseason", name: "H", sport: "nfl", platform: "yahoo", settings: { automation: { set_lineup: "recommend", add: "observe" } } },
  ]);
  sent.length = 0;
  return { ...h, sent };
}

const norm = (q: string) => q.toLowerCase().replace(/\s+/g, " ");
/** Index of the first statement matching, or -1. */
const first = (sent: Sent[], re: RegExp) => sent.findIndex((s) => re.test(norm(s.query)));

/** The statements of one call: `fn` runs alone, so everything logged is its own. */
async function statementsOf(sent: Sent[], fn: () => Promise<unknown>): Promise<Sent[]> {
  sent.length = 0;
  await fn();
  return [...sent];
}

describe("the row lock on a league's settings and registry (BUG-050, BUG-146): the SQL each edit sends, not real concurrency", () => {
  const reaction = { key: "a", kind: "sell" as const, teamId: "por", teamName: "Portland", focus: "Kyle Kuzma", reason: "not-now" as const, date: "2026-10-31" };
  const lockedRead = /select .* from "leagues" .* for update$/;
  const write = /^update "leagues" set/;

  it("every settings edit reads the league's row FOR UPDATE before it writes it back", async () => {
    const { db, close, sent } = await setup();
    const edits: Array<[string, () => Promise<unknown>]> = [
      ["recordTradeReaction", () => recordTradeReaction(db, "hawks", reaction, "kyle:site", now)],
      ["updateLadder", () => updateLadder(db, "hawks", { set_lineup: "recommend" }, "kyle:site", now)],
      ["updatePreferences", () => updatePreferences(db, "hawks", { valuableMargin: 3 }, "kyle:site", now)],
      ["applyAutomation", () => applyAutomation(db, "hypeseason", { add: "recommend" })],
      ["appendTradeNote", () => appendTradeNote(db, "hypeseason", "declinedTrades", { team: 3, get: ["A"], date: "2026-10-31", note: "declined on the site" }, () => false, "kyle:site", now)],
    ];
    for (const [name, edit] of edits) {
      const s = await statementsOf(sent, edit);
      const read = first(s, lockedRead);
      const wrote = first(s, write);
      expect(read, `${name}: no SELECT ... FOR UPDATE on leagues`).toBeGreaterThanOrEqual(0);
      expect(wrote, `${name}: no UPDATE of leagues`).toBeGreaterThan(read);
      // No unlocked read of the row comes before the locked one (a read-modify-write on a stale copy).
      expect(s.slice(0, read).some((x) => /from "leagues"/.test(norm(x.query))), `${name}: an unlocked read first`).toBe(false);
    }
    await close();
  });

  it("the registry's seed and its site edit do the same", async () => {
    const { db, close, sent } = await setup();
    const entry = { id: "hypeseason", mode: "recommend", myTeam: 6, rulesetPath: "leagues/hypeseason/ruleset.v1.json", fitPath: "fixtures/models/nfl-v1.json", teamNames: { "1": "One", "2": "Two" }, schedule: {} };
    for (const [name, edit] of [
      ["seedRegistry", () => seedRegistry(db, entry as never, { now })],
      ["updateRegistry", () => updateRegistry(db, "hypeseason", { teamNames: { "1": "Uno" } }, "kyle:site", now)],
    ] as Array<[string, () => Promise<unknown>]>) {
      const s = await statementsOf(sent, edit);
      const read = first(s, lockedRead);
      expect(read, `${name}: no SELECT ... FOR UPDATE on leagues`).toBeGreaterThanOrEqual(0);
      expect(first(s, write), `${name}: no UPDATE of leagues`).toBeGreaterThan(read);
    }
    await close();
  });
});

describe("the advisory lock on check-then-insert (BUG-053, BUG-200, BUG-208): the SQL each call sends, not real concurrency", () => {
  const lock = /pg_advisory_xact_lock\(hashtextextended\(/;

  it("raiseException takes its lock before it looks for an open one and before it inserts", async () => {
    const { db, close, sent } = await setup();
    const s = await statementsOf(sent, () => raiseException(db, { leagueId: "hypeseason", kind: "login-challenge", message: "Yahoo asked for a sign-in" }));
    const locked = first(s, lock);
    expect(locked).toBe(0);
    expect(first(s, /from "exceptions"/)).toBeGreaterThan(locked);
    expect(first(s, /^insert into "exceptions"/)).toBeGreaterThan(first(s, /from "exceptions"/));
    // The lock's key names the league, the kind and the message (or its naming prefix): another exception never waits on it.
    expect(String(s[locked]!.params[0])).toBe("exception|hypeseason|login-challenge|Yahoo asked for a sign-in");
    const prefixed = await statementsOf(sent, () => raiseException(db, { kind: "channel-failed", message: "slack is not delivering pushes: ratelimited", dedupeOn: "slack " }));
    expect(String(prefixed[first(prefixed, lock)]!.params[0])).toBe("exception||channel-failed|prefix:slack ");
    await close();
  });

  it("requestRead and pause take theirs before their first read or write", async () => {
    const { db, close, sent } = await setup();
    const read = await statementsOf(sent, () => requestRead(db, { leagueId: "hawks", kind: "fantrax-team", target: "n506h542mo1jpstj", by: "kyle:site", now }));
    expect(first(read, lock)).toBe(0);
    expect(String(read[0]!.params[0])).toBe("read|hawks|fantrax-team|n506h542mo1jpstj");
    expect(first(read, /^insert into "read_requests"/)).toBeGreaterThan(0);
    const paused = await statementsOf(sent, () => pause(db, { leagueId: "hypeseason", actionType: "add_drop", reason: "paused on the site", createdBy: "kyle:site" }));
    expect(first(paused, lock)).toBe(0);
    expect(String(paused[0]!.params[0])).toBe("pause|hypeseason|add_drop");
    expect(first(paused, /^insert into "pauses"/)).toBeGreaterThan(first(paused, /from "pauses"/));
    await close();
  });

  it("what the lock stands for, step by step on one connection: a second caller that looks after the first one's insert finds it and inserts nothing", async () => {
    const { db, close } = await setup();
    const a = await raiseException(db, { leagueId: "hypeseason", kind: "login-challenge", message: "Yahoo asked for a sign-in" });
    const b = await raiseException(db, { leagueId: "hypeseason", kind: "login-challenge", message: "Yahoo asked for a sign-in" });
    expect([a.created, b.created, b.id === a.id]).toEqual([true, false, true]);
    expect(await db.select().from(exceptions)).toHaveLength(1);
    const p1 = await pause(db, { leagueId: "hypeseason", actionType: "add_drop", reason: "x", createdBy: "kyle:site" });
    expect(await pause(db, { leagueId: "hypeseason", actionType: "add_drop", reason: "x", createdBy: "kyle:site" })).toBe(p1);
    expect(await db.select().from(pauses)).toHaveLength(1);
    const r1 = await requestRead(db, { leagueId: "hawks", kind: "fantrax-team", target: "t", by: "kyle:site", now });
    expect((await requestRead(db, { leagueId: "hawks", kind: "fantrax-team", target: "t", by: "kyle:site", now })).created).toBe(false);
    expect(r1.created).toBe(true);
    expect(await db.select().from(readRequests)).toHaveLength(1);
    await close();
  });
});

describe("the ledger's guards in the data: each function's own statement sent again as a second caller would (no real concurrency)", () => {
  it("transition's UPDATE carries the status it expects: sent a second time it changes no row, so two racing callers have one winner", async () => {
    const { db, close, sent } = await setup();
    const { action } = await recordIntent(db, { leagueId: "hypeseason", period: week6, type: "add_drop", payload: { add: "p1", drop: "p2" }, actor: "planner" });
    const s = await statementsOf(sent, () => transition(db, { actionId: action.id, from: "proposed", to: "submitted", actor: "executor-a" }));
    const update = s[first(s, /^update "actions" set/)]!;
    // The condition is in the statement itself, not in a read made before it.
    expect(norm(update.query)).toMatch(/where \("actions"\."id" = \$\d+ and "actions"\."status" = \$\d+\)/);
    expect(update.params).toContain("proposed");
    // A second caller that read `proposed` before the first one's write sends the very same statement: no row.
    const replay = (await db.execute(sql.raw(inline(update)))) as unknown as { affectedRows?: number; rows?: unknown[] };
    expect(replay.rows ?? []).toEqual([]);
    expect((await db.select().from(actions).where(eq(actions.id, action.id)))[0]!.status).toBe("submitted");
    // ...and the function answers that caller with the row's real status, writing no event.
    const loser = await transition(db, { actionId: action.id, from: "proposed", to: "cancelled", actor: "kyle" });
    expect(loser).toMatchObject({ ok: false, reason: "status-mismatch", current: "submitted" });
    expect((await db.select().from(actionEvents).where(eq(actionEvents.actionId, action.id))).filter((e) => e.toStatus !== "proposed")).toHaveLength(1);
    await close();
  });

  it("recordIntent's INSERT leans on the unique idempotency key: the same move sent again under a new id inserts nothing", async () => {
    const { db, close, sent } = await setup();
    const input = { leagueId: "hypeseason", period: week6, type: "add_drop" as const, payload: { add: "p9", drop: "p8" }, actor: "planner" };
    let created: Awaited<ReturnType<typeof recordIntent>> | undefined;
    const s = await statementsOf(sent, async () => void (created = await recordIntent(db, input)));
    const insert = s[first(s, /^insert into "actions"/)]!;
    expect(norm(insert.query)).toMatch(/on conflict \("idempotency_key"\) do nothing/);
    // The second caller's insert: the same statement, with the id it would have made itself.
    const other = { query: insert.query, params: insert.params.map((p) => (p === created!.action.id ? randomUUID() : p)) };
    expect(other.params).not.toEqual(insert.params);
    const replay = (await db.execute(sql.raw(inline(other)))) as unknown as { rows?: unknown[] };
    expect(replay.rows ?? []).toEqual([]);
    expect(await db.select().from(actions)).toHaveLength(1);
    // Without the ON CONFLICT clause the index itself refuses the second row.
    await expect(db.execute(sql.raw(inline({ query: other.query.replace(/on conflict \("idempotency_key"\) do nothing/i, ""), params: other.params })))).rejects.toThrow();
    expect(await db.select().from(actions)).toHaveLength(1);
    await close();
  });

  it("recordNote reads the row FOR UPDATE before it writes its event, so a note is never written after the row moved on", async () => {
    const { db, close, sent } = await setup();
    const { action } = await recordIntent(db, { leagueId: "hypeseason", period: week6, type: "add_drop", payload: { add: "p3", drop: "p4" }, actor: "planner" });
    const s = await statementsOf(sent, () => recordNote(db, { actionId: action.id, status: "proposed", actor: "executor:yahoo", note: "held" }));
    const read = first(s, /select .* from "actions" .* for update$/);
    expect(read).toBeGreaterThanOrEqual(0); // after the transaction's own lock and statement timeouts (boundWaits)
    expect(first(s, /^insert into "action_events"/)).toBeGreaterThan(read);
    // Step by step: once the row moved on, the note for the old status is refused and nothing is written.
    await transition(db, { actionId: action.id, from: "proposed", to: "cancelled", actor: "kyle" });
    const before = (await db.select().from(actionEvents).where(eq(actionEvents.actionId, action.id))).length;
    expect(await recordNote(db, { actionId: action.id, status: "proposed", actor: "executor:yahoo", note: "late" })).toBe(false);
    expect(await db.select().from(actionEvents).where(eq(actionEvents.actionId, action.id))).toHaveLength(before);
    await close();
  });
});

/** A logged statement with its parameters written in, so it can be sent again exactly as the function sent it. */
function inline(s: Sent): string {
  const lit = (p: unknown): string => {
    if (p === null || p === undefined) return "null";
    if (typeof p === "number" || typeof p === "boolean") return String(p);
    if (p instanceof Date) return `'${p.toISOString()}'`;
    const text = typeof p === "string" ? p : JSON.stringify(p);
    return `'${text.replace(/'/g, "''")}'`;
  };
  return s.query.replace(/\$(\d+)/g, (_m, n: string) => lit(s.params[Number(n) - 1]));
}
