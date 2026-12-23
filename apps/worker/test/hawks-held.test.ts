/**
 * The Hawks never stop in silence (audit BUG-005) and run only the newest approved lineup of a day (audit BUG-056), on
 * an in-memory database with no Fantrax: an executor stop is pushed when it is raised, approved rows held by an open
 * exception get the held push once per exception per Pacific day (a failed push is tried again), and an older approved
 * lineup of the same day is closed unsent.
 */
import { describe, expect, it } from "vitest";
import { FantraxClient, LoginRequiredError, RecordedTransport } from "@fa/connector-fantrax";
import { actions, applyDecision, leagues, openExceptions, raiseException, recordIntent, recordNote, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { eq } from "drizzle-orm";
import { heldPushOncePerDay } from "../src/lib/alerts";
import { autoSubmit } from "../src/lib/auto";
import { illegalPlanPush } from "../src/lib/hawks";
import { exceptionPushes, executeHawksSubmitted } from "../src/trigger/hawks-execute";

const day = "2026-10-21";
const noon = new Date("2026-10-21T19:00:00Z"); // 12:00 PDT

async function setup(level = "recommend") {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: { automation: { set_lineup: level as "recommend" } } });
  return h;
}

/** A lineup row for the day, approved by Kyle (or submitted by `auto`): in `submitted`. */
async function approved(db: Awaited<ReturnType<typeof setup>>["db"], payload: Record<string, unknown>, date = day) {
  const rec = await recordIntent(db, { leagueId: "hawks", period: { season: 2027, date }, type: "set_lineup", payload, actor: "planner:hawks" });
  await transition(db, { actionId: rec.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
  await applyDecision(db, { actionIds: [rec.action.id], decision: "approve", actor: "kyle" });
  return rec.action.id;
}

const status = async (db: Awaited<ReturnType<typeof setup>>["db"], id: string) => (await db.select().from(actions).where(eq(actions.id, id)))[0]!.status;

describe("Hawks exceptions are heard (audit BUG-005)", () => {
  it("the held push goes once per exception per Pacific day, again for a new one, and again after a failed push", async () => {
    const { db, close } = await setup();
    const a = await raiseException(db, { leagueId: "hawks", kind: "login-required", message: "Fantrax asked for a login" });
    const sent: Array<{ title: string; body: string }> = [];
    let down = false;
    const send = async (p: { title: string; body: string }) => {
      if (down) throw new Error("every push channel failed");
      sent.push(p);
    };
    const blocking = async () => (await openExceptions(db, "hawks")).map((e) => ({ id: e.id, kind: e.kind, message: e.message }));
    const nine = new Date("2026-10-21T16:00:00Z");
    expect(await heldPushOncePerDay(db, { leagueId: "hawks", label: "Hawks", reason: "09:00 plan", blocking: await blocking(), now: nine, send })).toEqual({ pushed: true });
    expect(sent[0]!.title).toBe("Hawks: 09:00 plan held, nothing proposed");
    expect(sent[0]!.body).toContain("login-required: Fantrax asked for a login");
    // The 3 PM run and the pre-tip run: the same exception, nothing more today.
    expect((await heldPushOncePerDay(db, { leagueId: "hawks", label: "Hawks", reason: "15:00 plan", blocking: await blocking(), now: new Date("2026-10-21T22:00:00Z"), send })).pushed).toBe(false);
    // A second exception opens: one push listing both.
    await raiseException(db, { leagueId: "hawks", kind: "illegal-plan", message: "too many players" });
    expect((await heldPushOncePerDay(db, { leagueId: "hawks", label: "Hawks", reason: "16:30 pre-tip plan", blocking: await blocking(), now: new Date("2026-10-21T23:00:00Z"), send })).pushed).toBe(true);
    expect(sent[1]!.body).toMatch(/2 open exceptions hold/);
    // The next Pacific day it is said again, once; a push no channel takes is not noted and goes out at the next run.
    down = true;
    const next = new Date("2026-10-22T16:00:00Z");
    expect(await heldPushOncePerDay(db, { leagueId: "hawks", label: "Hawks", reason: "09:00 plan", blocking: await blocking(), now: next, send })).toEqual({ pushed: false, error: "every push channel failed" });
    down = false;
    expect((await heldPushOncePerDay(db, { leagueId: "hawks", label: "Hawks", reason: "15:00 plan", blocking: await blocking(), now: new Date("2026-10-22T22:00:00Z"), send })).pushed).toBe(true);
    expect(sent).toHaveLength(3);
    // Nothing open: nothing said.
    expect(await heldPushOncePerDay(db, { leagueId: "hawks", label: "Hawks", reason: "x", blocking: [], now: next, send })).toEqual({ pushed: false });
    expect(a.created).toBe(true);
    await close();
  });

  it("a login bounce in the executor is pushed once when raised; the next passes, held by it, say nothing more that day", async () => {
    const { db, close } = await setup();
    const id = await approved(db, { lineup: [{ slot: "G", playerId: "03e6u" }], fantraxPeriod: 2 });
    const bounce = () => {
      throw new LoginRequiredError("redirected to /login");
    };
    const r1 = await executeHawksSubmitted(db, { client: bounce, now: noon });
    expect(r1.results).toEqual([{ actionId: id, outcome: "skipped", note: "login required" }]);
    expect(r1.raised).toHaveLength(1);
    expect(r1.raised[0]).toMatchObject({ kind: "login-required", created: true, push: { title: "Fantrax: sign in needed" } });
    const sent: Array<{ title: string; body: string }> = [];
    const send = async (p: { title: string; body: string }) => void sent.push(p);
    expect(await exceptionPushes(db, r1, { now: noon, send })).toEqual({ pushed: 1 });
    expect(sent[0]!.body).toMatch(/stays approved/);
    // A quarter hour later the open exception holds the row: no new push today (it was just said).
    const r2 = await executeHawksSubmitted(db, { client: bounce, now: new Date("2026-10-21T19:15:00Z") });
    expect(r2.results[0]!.note).toMatch(/^open exception\(s\) block automation: login-required/);
    expect(r2.blocking.map((e) => e.kind)).toEqual(["login-required"]);
    expect(r2.raised).toEqual([]);
    expect(await exceptionPushes(db, r2, { now: new Date("2026-10-21T19:15:00Z"), send })).toEqual({ pushed: 0 });
    // Tomorrow, still open and still holding an approved lineup: the held push, once.
    const tomorrow = new Date("2026-10-22T17:00:00Z");
    const id2 = await approved(db, { lineup: [{ slot: "G", playerId: "03e6u" }], fantraxPeriod: 3 }, "2026-10-22");
    const r3 = await executeHawksSubmitted(db, { client: bounce, now: tomorrow });
    expect(r3.results.find((r) => r.actionId === id2)!.note).toMatch(/block automation/);
    expect(await exceptionPushes(db, r3, { now: tomorrow, send })).toEqual({ pushed: 1 });
    expect(sent[1]!.title).toBe("Hawks: your approved lineup held, nothing proposed");
    expect(await exceptionPushes(db, r3, { now: new Date("2026-10-22T17:15:00Z"), send })).toEqual({ pushed: 0 });
    expect(await status(db, id2)).toBe("submitted");
    await close();
  });

  it("an approved lineup the ladder forbids ends failed, with a non-blocking ladder exception and its own push", async () => {
    const { db, close } = await setup("off");
    await approved(db, { lineup: [{ slot: "G", playerId: "03e6u" }], fantraxPeriod: 2 });
    const report = await executeHawksSubmitted(db, { client: () => new FantraxClient(new RecordedTransport({}), "x", { allowWrites: true }), now: noon });
    expect(report.raised).toHaveLength(1);
    expect(report.raised[0]).toMatchObject({ kind: "ladder", created: true, push: { title: "Hawks: an approved lineup was not run" } });
    expect(report.results[0]).toMatchObject({ outcome: "failed", note: expect.stringMatching(/^not run: /) });
    // The row is finished and the exception holds nothing: the next pass has nothing to raise again.
    expect((await db.select().from(actions)).map((a) => a.status)).toEqual(["failed"]);
    expect(await openExceptions(db, "hawks")).toEqual([]);
    const sent: string[] = [];
    expect(await exceptionPushes(db, report, { now: noon, send: async (p) => void sent.push(p.title) })).toEqual({ pushed: 1 });
    expect(sent).toEqual(["Hawks: an approved lineup was not run"]);
    await close();
  });

  it("a lineup `auto` submitted is not run once lineups are lowered to Approve; Kyle's own Approve still runs (audit BUG-100)", async () => {
    const { db, close } = await setup("auto");
    const rec = await recordIntent(db, { leagueId: "hawks", period: { season: 2027, date: day }, type: "set_lineup", payload: { lineup: [{ slot: "G", playerId: "03e6u" }], fantraxPeriod: 2 }, actor: "planner:hawks" });
    expect(await autoSubmit(db, rec.action.id)).toMatchObject({ submitted: true });
    await db.update(leagues).set({ settings: { automation: { set_lineup: "recommend" } } }).where(eq(leagues.id, "hawks"));
    const transport = new RecordedTransport({});
    let opened = 0;
    const client = () => (opened++, new FantraxClient(transport, "x", { allowWrites: true }));
    const report = await executeHawksSubmitted(db, { client, now: noon });
    expect(report.results[0]).toMatchObject({ outcome: "failed", note: expect.stringMatching(/^not run: level now recommend/) });
    expect(await status(db, rec.action.id)).toBe("failed");
    expect(opened).toBe(0);
    expect(transport.posts).toEqual([]);
    expect(await openExceptions(db, "hawks")).toEqual([]);
    // A row Kyle approved himself at that level goes on to Fantrax (here the recorded transport has no roster: it fails there, not at the level check).
    const mine = await approved(db, { lineup: [{ slot: "G", playerId: "03e6u" }], fantraxPeriod: 2 }, "2026-10-22");
    const next = await executeHawksSubmitted(db, { client, now: noon });
    expect(next.results.find((r) => r.actionId === mine)!.note).not.toMatch(/level now/);
    expect(opened).toBe(1);
    await close();
  });

  it("Fantrax busy on the roster read leaves the approved lineup approved (audit BUG-115)", async () => {
    const { db, close } = await setup();
    const id = await approved(db, { lineup: [{ slot: "G", playerId: "03e6u" }], fantraxPeriod: 2 });
    const busy = { post: async (url: string) => ({ status: 503, text: "Service Unavailable", finalUrl: url }) };
    const report = await executeHawksSubmitted(db, { client: () => new FantraxClient(busy, "x", { allowWrites: true }), now: noon });
    expect(report.results[0]).toMatchObject({ outcome: "skipped", note: expect.stringMatching(/nothing sent; the move stays approved/) });
    expect(await status(db, id)).toBe("submitted");
    // Audit R-01: the skip now tells Kyle, with a notice that holds nothing back.
    expect(report.raised.map((r) => r.kind)).toEqual(["browser-unavailable"]);
    await close();
  });

  it("an illegal plan's push names the broken rules and says the lineups are held", () => {
    const p = illegalPlanPush("2026-10-21", ["main roster has 16 players (limit 15)"]);
    expect(p.title).toBe("Hawks 2026-10-21: the plan breaks the rules, lineups held");
    expect(p.body).toMatch(/^• main roster has 16 players \(limit 15\)\nNo Hawks lineup is saved until/);
    expect(illegalPlanPush("d", ["a", "b", "c", "d", "e", "f"]).body).toContain("and 2 more");
  });
});

describe("a FODS move's unconfirmed write holds the FODS moves, not the lineups (audit X-08)", () => {
  const bounce = () => {
    throw new LoginRequiredError("redirected to /login");
  };
  it("an unconfirmed G-League drop leaves the approved lineup to run; one on no row or on a lineup still holds it", async () => {
    const { db, close } = await setup();
    const id = await approved(db, { lineup: [{ slot: "G", playerId: "03e6u" }], fantraxPeriod: 2 });
    const drop = await recordIntent(db, { leagueId: "hawks", period: { season: 2027, date: day }, type: "gleague_drop", payload: { player: "Flowers" }, actor: "planner:gleague" });
    const fods = await raiseException(db, { leagueId: "hawks", actionId: drop.action.id, kind: "unverified-write", message: "The drop of Flowers was sent to FODS but the re-read did not show him gone" });
    // Past the hold: the executor reaches Fantrax (here a sign-in bounce, so nothing is posted).
    const r1 = await executeHawksSubmitted(db, { client: bounce, now: noon });
    expect(r1.results).toEqual([{ actionId: id, outcome: "skipped", note: "login required" }]);
    expect(r1.blocking).toEqual([]);
    // The FODS moves still read it as holding them.
    expect((await openExceptions(db, "hawks")).map((e) => e.id)).toContain(fods.id);
    // A stop on no row (the sign-in bounce just raised) holds the lineups as before.
    const r2 = await executeHawksSubmitted(db, { client: bounce, now: new Date("2026-10-21T19:15:00Z") });
    expect(r2.results[0]!.note).toMatch(/^open exception\(s\) block automation: login-required$/);
    await close();
  });

  it("an unconfirmed lineup write still holds the lineups", async () => {
    const { db, close } = await setup();
    const id = await approved(db, { lineup: [{ slot: "G", playerId: "03e6u" }], fantraxPeriod: 2 });
    await raiseException(db, { leagueId: "hawks", actionId: id, kind: "unverified-write", message: "A lineup was posted to Fantrax but could not be confirmed" });
    const r = await executeHawksSubmitted(db, { client: bounce, now: noon });
    expect(r.results[0]!.note).toMatch(/^open exception\(s\) block automation: unverified-write$/);
    expect(await status(db, id)).toBe("submitted");
    await close();
  });
});

describe("only the newest approved lineup of a day runs (audit BUG-056)", () => {
  it("an older approved row of the same day is closed unsent; another day's row is left to its own rules", async () => {
    const { db, close } = await setup();
    // The 9 AM lineup approved while Browserless was down, then the 3 PM one (its game already started, so it fails
    // without reaching Fantrax): the morning row must not post first.
    const morning = await approved(db, { lineup: [{ slot: "G", playerId: "03e6u" }], fantraxPeriod: 2, moves: [{ playerId: "03e6u", name: "A", tipoff: "2026-10-22T02:00:00Z" }] });
    const afternoon = await approved(db, { lineup: [{ slot: "G", playerId: "051p8" }], fantraxPeriod: 2, moves: [{ playerId: "051p8", name: "Jordan Poole", tipoff: "2026-10-21T18:30:00Z" }] });
    const transport = new RecordedTransport({});
    const report = await executeHawksSubmitted(db, { client: () => new FantraxClient(transport, "x", { allowWrites: true }), now: noon });
    expect(report.results.find((r) => r.actionId === morning)).toMatchObject({ outcome: "skipped", note: `superseded by ${afternoon}` });
    expect(report.results.find((r) => r.actionId === afternoon)).toMatchObject({ outcome: "failed" });
    expect(await status(db, morning)).toBe("expired");
    expect(transport.posts).toEqual([]);
    await close();
  });

  it("a note on an approved row is not an approval: the row approved last still wins (the Yahoo executor's BUG-160 twin)", async () => {
    const { db, close } = await setup();
    const morning = await approved(db, { n: 1 });
    const afternoon = await approved(db, { n: 2 });
    // A note written on the morning row after the afternoon's Approve (from = to = submitted, as `recordNote` writes it).
    expect(await recordNote(db, { actionId: morning, status: "submitted", actor: "executor:fantrax", note: "held for a later pass", data: { held: true } })).toBe(true);
    const report = await executeHawksSubmitted(db, { client: () => new FantraxClient(new RecordedTransport({}), "x", { allowWrites: true }), now: noon });
    expect(report.results.find((r) => r.actionId === morning)).toMatchObject({ outcome: "skipped", note: `superseded by ${afternoon}` });
    expect(report.results.find((r) => r.actionId === afternoon)).toMatchObject({ outcome: "failed", note: "payload has no lineup" });
    await close();
  });

  it("a note on an auto-submitted row does not hide who submitted it once lineups are lowered to Approve", async () => {
    const { db, close } = await setup("auto");
    const rec = await recordIntent(db, { leagueId: "hawks", period: { season: 2027, date: day }, type: "set_lineup", payload: { n: 1 }, actor: "planner:hawks" });
    expect(await autoSubmit(db, rec.action.id)).toMatchObject({ submitted: true });
    await recordNote(db, { actionId: rec.action.id, status: "submitted", actor: "executor:fantrax", note: "held for a later pass" });
    await db.update(leagues).set({ settings: { automation: { set_lineup: "recommend" } } }).where(eq(leagues.id, "hawks"));
    const report = await executeHawksSubmitted(db, { client: () => new FantraxClient(new RecordedTransport({}), "x", { allowWrites: true }), now: noon });
    expect(report.results[0]).toMatchObject({ outcome: "failed", note: expect.stringMatching(/^not run: level now recommend/) });
    await close();
  });

  it("the newest approval wins, not the newest row: a row created first but approved last is the one run", async () => {
    const { db, close } = await setup();
    const first = await recordIntent(db, { leagueId: "hawks", period: { season: 2027, date: day }, type: "set_lineup", payload: { n: 1 }, actor: "planner:hawks" });
    const second = await recordIntent(db, { leagueId: "hawks", period: { season: 2027, date: day }, type: "set_lineup", payload: { n: 2 }, actor: "planner:hawks" });
    for (const r of [second, first]) {
      await transition(db, { actionId: r.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
      await applyDecision(db, { actionIds: [r.action.id], decision: "approve", actor: "kyle" });
    }
    const other = await approved(db, { n: 3 }, "2026-10-22");
    const report = await executeHawksSubmitted(db, { client: () => new FantraxClient(new RecordedTransport({}), "x", { allowWrites: true }), now: noon });
    expect(report.results.find((r) => r.actionId === second.action.id)).toMatchObject({ outcome: "skipped", note: `superseded by ${first.action.id}` });
    // The newest approval runs (here it has no lineup, so it fails without posting); tomorrow's row is not touched by today's.
    expect(report.results.find((r) => r.actionId === first.action.id)).toMatchObject({ outcome: "failed", note: "payload has no lineup" });
    expect(report.results.find((r) => r.actionId === other)!.note).not.toMatch(/superseded/);
    await close();
  });
});
