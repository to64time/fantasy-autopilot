/**
 * Gwinnett's trade agent in the worker on an in-memory database (Kyle, Dec 11 2026: "all of them if you can"; his card
 * "Slack DM as you"): nothing before the league row exists; a pick becomes one Gwinnett row behind his Approve and one
 * push, never twice; an approved row goes only with the AAA workspace's send token, re-read; the DM's answer is pushed
 * once and the Slack read's own DM push leaves it alone.
 */
import { describe, expect, it } from "vitest";
import { RecordedSlack, type SentDm, type SlackIdentity, type SlackMessage } from "@fa/connector-slack";
import { actions, applyDecision, autopilotDecisions, leagues, recordIntent, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { saveSnapshot } from "@fa/ingest";
import { BASEBALL_DESK_READ_KIND, BASEBALL_LEAGUE_ROSTERS_KIND } from "@fa/planner/mlb-desk";
import { BASEBALL_TRADE_TALKS_KIND, type TradeAgentConfig, type TradeSheet } from "@fa/planner/mlb-trade-agent";
import { and, eq } from "drizzle-orm";
import { readBaseballSlack } from "../src/lib/baseball-slack";
import { CANNOT_SEND, GWINNETT, loadTradeProtections, openBidsHeld, planBaseballPitches, sendBaseballPitches, trackBaseballTalks } from "../src/lib/baseball-trades";

const NOW = new Date("2026-12-11T18:00:00Z"); // 10 AM PST
const sheet: TradeSheet = {
  version: 1,
  asOf: "2026-12-11",
  maxAgeDays: 21,
  offers: [
    {
      key: "durham:cron@50+musgrove>rasmussen",
      source: "package",
      kind: "get",
      team: "Durham Bulls",
      teamId: "t-dur",
      give: [{ name: "Jake Cronenworth", fodsId: "p-cron", cover: 0.5 }, { name: "Joe Musgrove", fodsId: "p-mus" }],
      get: [{ name: "Drew Rasmussen", fodsId: "p-ras" }],
      gwinnettGainM: 11.17,
      partnerGainM: 11.48,
      neutralBalanceM: 0.3,
      mayLookLopsided: false,
      salary2027M: -6.2,
      lineupPar2027: 40,
      fills2027: "SP",
      partnerTalentRatio: 1.1,
      givesCore: [],
      priority: 1,
    },
  ],
};
const config: TradeAgentConfig = {
  pitchesPerDay: 2,
  minGainM: 1,
  lopsidedM: 10,
  quietAfterDays: 5,
  afterPassDays: 3,
  passesToStop: 2,
  repitchExpiredDays: 7,
  rejectedDays: 30,
  rosterMaxAgeDays: 9,
  owners: [{ team: "Durham Bulls", teamId: "t-dur", slackUser: "U0AH3F44V44", slackName: "Durham Bulls (Mike)" }],
};
const AAA = "T04N19DPL3U";

async function setup(registered = true) {
  const h = await openMemoryDb();
  if (registered) await h.db.insert(leagues).values({ id: GWINNETT, name: "Gwinnett", sport: "mlb", platform: "fods", settings: { automation: { trade_propose: "approve" } } as never });
  await saveSnapshot(h.db, {
    source: "fods",
    kind: BASEBALL_DESK_READ_KIND,
    fetchedAt: new Date("2026-12-11T16:30:00Z"),
    payload: { readAt: "2026-12-11T16:30:00Z", myTeam: { team: "Gwinnett Stripers", players: [{ id: "p-cron", name: "Jake Cronenworth" }, { id: "p-mus", name: "Joe Musgrove" }] }, activity: [], calendars: [], windows: {}, missed: [] },
  });
  await saveSnapshot(h.db, { source: "fods", kind: BASEBALL_LEAGUE_ROSTERS_KIND, fetchedAt: new Date("2026-12-11T03:42:00Z"), payload: { readAt: "2026-12-11T03:42:00Z", teams: [{ team: "Durham Bulls", teamId: "t-dur", players: [{ id: "p-ras", name: "Drew Rasmussen" }] }] } });
  const pushes: Array<{ title: string; body: string; actionId: string }> = [];
  const armed: string[] = [];
  const deps = { now: NOW, sheet, config, notify: async (p: { title: string; body: string; actionId: string }) => void pushes.push(p), arm: async (id: string) => void armed.push(id) };
  return { ...h, pushes, armed, deps };
}

const gwRows = (db: Awaited<ReturnType<typeof openMemoryDb>>["db"]) => db.select().from(actions).where(eq(actions.leagueId, GWINNETT));

function fakeSender(identity: Partial<SlackIdentity>, sent: Array<{ to: string; text: string }>, opened: string[] = []) {
  return () => ({
    whoami: async () => ({ userId: "U0CQTKWR9R7", teamId: AAA, team: "AAA", ...identity }) as SlackIdentity,
    // The DM with the owner is opened by his user id before the send is claimed (audit R-22); the post goes to it.
    openDm: async (to: string) => (opened.push(to), to.startsWith("D") ? to : "D0DURHAM1"),
    sendDm: async (to: string, text: string) => {
      sent.push({ to, text });
      return { channel: "D0DURHAM1", ts: "1765476000.000100", verified: true, note: "" } as SentDm;
    },
  });
}

describe("Gwinnett's trade agent", () => {
  it("waits for the league row", async () => {
    const { db, close, deps, pushes } = await setup(false);
    const r = await planBaseballPitches(db, { ...deps, anyHour: true });
    expect(r.note).toMatch(/not registered/);
    expect(pushes).toEqual([]);
    await close();
  });

  it("records a pick behind Kyle's Approve and pushes it once", async () => {
    const { db, close, deps, pushes, armed } = await setup();
    const r = await planBaseballPitches(db, { ...deps, anyHour: true });
    expect(r.recorded).toHaveLength(1);
    const [row] = await gwRows(db);
    expect(row).toMatchObject({ type: "trade_propose", status: "awaiting_approval" });
    expect(row!.payload).toMatchObject({ channel: "slack-dm", to: "U0AH3F44V44", toUser: "U0AH3F44V44", team: "Durham Bulls", workspace: AAA, ideaKey: sheet.offers[0]!.key, give: ["Jake Cronenworth", "Joe Musgrove"], get: ["Drew Rasmussen"] });
    expect((row!.payload as { text: string }).text).toBe("Would you do Jake Cronenworth + Joe Musgrove for Drew Rasmussen, with me covering 50% of Jake Cronenworth's salary?");
    expect(pushes.map((p) => p.title)).toEqual(["Trade pitch to Durham Bulls: approve to send"]);
    expect(pushes[0]!.body).toContain("from your AAA Slack, as you, to Durham Bulls (Mike)");
    // Why it was picked (round 2, Dec 16 2026), after the message; no token line when the token is set.
    expect(pushes[0]!.body).toContain(
      "salary?\n\nGwinnett: Drew Rasmussen starts at SP in 2027, +40 lineup points in 2027, 2027 salary -$6.2M. Durham Bulls: +$11.5M of value by their own reading, 1.10x the talent they send, salary aside.",
    );
    expect(pushes[0]!.body).not.toContain(CANNOT_SEND);
    expect(armed).toEqual([row!.id]);
    const journal = await db.select().from(autopilotDecisions).where(and(eq(autopilotDecisions.leagueId, GWINNETT), eq(autopilotDecisions.kind, "trade_pitch")));
    expect(journal.map((j) => j.outcome)).toEqual(["ask"]);
    // The next hour: the same offer is waiting, so nothing new and no second push.
    const again = await planBaseballPitches(db, { ...deps, now: new Date(NOW.getTime() + 3_600_000), anyHour: true });
    expect(again.recorded).toEqual([]);
    expect(again.result?.skipped.map((s) => s.why)).toEqual(["already waiting for your Approve or for the send"]);
    expect(pushes).toHaveLength(1);
    await close();
  });

  it("says in the push when an Approve cannot send yet", async () => {
    const { db, close, deps, pushes } = await setup();
    await planBaseballPitches(db, { ...deps, anyHour: true, sendReady: false });
    expect(pushes).toHaveLength(1);
    expect(pushes[0]!.body.endsWith(`\n\n${CANNOT_SEND}`)).toBe(true);
    await close();
  });

  it("never records a pitch that sends a player Kyle keeps, and holds a pitch to the 2027 ceiling (audit B-14, B-62, B-64)", async () => {
    const protect = { keep: ["Joe Musgrove"], core: [], ceiling: 264_000_000, season: 2027 };
    const a = await setup();
    const kept = await planBaseballPitches(a.db, { ...a.deps, anyHour: true, protect });
    expect(kept.recorded).toEqual([]);
    expect(kept.result?.skipped.map((s) => s.why)).toEqual([expect.stringMatching(/Joe Musgrove is kept: never offered until Kyle says/)]);
    expect(await gwRows(a.db)).toEqual([]);
    expect(a.pushes).toEqual([]);
    await a.close();

    // A deal that adds 2027 salary: FODS's payroll from the desk's read plus the open bids against the ceiling.
    const adds = { ...sheet, offers: [{ ...sheet.offers[0]!, salary2027M: 5 }] };
    const open = { keep: [], core: [], ceiling: 264_000_000, season: 2027 };
    // No tenders in the plan for these first checks (the real plan's are below, audit BUG-071).
    const noTenders = { season: 2027, team: { name: "Gwinnett Stripers" }, tenders: { tender: [] } };
    const b = await setup();
    const bdeps = { ...b.deps, offseasonMoves: noTenders as unknown };
    expect((await planBaseballPitches(b.db, { ...bdeps, sheet: adds, anyHour: true, protect: open })).result?.skipped.map((s) => s.why)).toEqual([expect.stringMatching(/2027 payroll is not known/)]);
    const desk = (db: typeof b.db, payroll: number, agoMs = 60_000) =>
      saveSnapshot(db, {
        source: "fods",
        kind: BASEBALL_DESK_READ_KIND,
        fetchedAt: new Date(NOW.getTime() - agoMs),
        payload: { readAt: new Date(NOW.getTime() - agoMs).toISOString(), myTeam: { team: "Gwinnett Stripers", players: [{ id: "p-cron", name: "Jake Cronenworth", contract: { "2027": 11_000_000 } }, { id: "p-mus", name: "Joe Musgrove" }], financials: { "Total Payroll": { "2027": payroll } } }, activity: [], calendars: [], windows: {}, missed: [] },
      });
    await desk(b.db, 252_000_000);
    // An open bid of $8M holds its place: 252 + 8 + 5 is over 264.
    const bid = await recordIntent(b.db, { leagueId: GWINNETT, period: { season: 2027, date: "2026-12-11" }, type: "fa_bid", payload: { player: "Chris Sale", years: 1, aav: 8_000_000 }, actor: "baseball-offseason", firstStep: { to: "awaiting_approval", actor: "notifier" } });
    expect(await openBidsHeld(b.db)).toBe(8_000_000);
    const over = await planBaseballPitches(b.db, { ...bdeps, sheet: adds, anyHour: true, protect: open });
    expect(over.result?.skipped.map((s) => s.why)).toEqual([expect.stringMatching(/would take 2027 payroll to \$265\.0M with the open bids, over the \$264\.0M ceiling/)]);
    // A tender FODS does not carry yet counts as the bids count it (audit BUG-071); one already on his row does not.
    await applyDecision(b.db, { actionIds: [bid.action.id], decision: "reject", actor: "kyle:site" });
    const tenders = (pages: number) => ({ ...noTenders, tenders: { tender: [{ player: "Jake Cronenworth", expected: 11_000_000 }, { player: "Pedro Pages", expected: pages }] } });
    const tendered = await planBaseballPitches(b.db, { ...bdeps, offseasonMoves: tenders(8_000_000), sheet: adds, anyHour: true, protect: open });
    expect(tendered.result?.skipped.map((s) => s.why)).toEqual([expect.stringMatching(/would take 2027 payroll to \$265\.0M with the open bids and \$8\.0M of tenders not on FODS's payroll yet, over the \$264\.0M ceiling/)]);
    // The bid rejected and the tender smaller, the same deal fits.
    expect((await planBaseballPitches(b.db, { ...bdeps, offseasonMoves: tenders(2_000_000), sheet: adds, anyHour: true, protect: open })).recorded).toHaveLength(1);
    await b.close();

    // A desk read past the bids' 30 hours: the payroll is not stood on, and the skip says why.
    const c = await setup();
    await desk(c.db, 200_000_000);
    const stale = await planBaseballPitches(c.db, { ...c.deps, now: new Date(NOW.getTime() + 31 * 3_600_000), offseasonMoves: noTenders, sheet: adds, anyHour: true, protect: open });
    expect(stale.result?.skipped.map((s) => s.why)).toEqual(["adds 2027 salary, and Gwinnett's 2027 payroll is not known (the desk's last read of it is 1 day old, past the 30 hours the bids allow): not pitched until it is"]);
    await c.close();
  });

  it("pitches nothing when the kept names cannot be read, and reads them from the plan files", async () => {
    expect(loadTradeProtections()).toMatchObject({ ceiling: 274_000_000, season: 2027 });
    expect(loadTradeProtections().keep).toContain("DL Hall");
    expect(() => loadTradeProtections(() => "{}")).toThrow(/offseason plan/);
  });

  it("picks nothing outside the pick hours", async () => {
    const { db, close, deps } = await setup();
    const r = await planBaseballPitches(db, { ...deps, now: new Date("2026-12-11T05:00:00Z") });
    expect(r.note).toMatch(/outside the pick hours/);
    expect(await gwRows(db)).toEqual([]);
    await close();
  });

  it("sends an approved pitch only with the AAA workspace's token", async () => {
    const { db, close, deps } = await setup();
    await planBaseballPitches(db, { ...deps, anyHour: true });
    const [row] = await gwRows(db);
    await transition(db, { actionId: row!.id, from: "awaiting_approval", to: "submitted", actor: "kyle:site" });
    const sent: Array<{ to: string; text: string }> = [];
    // No token: waits. The Hawks' workspace token: waits, nothing sent.
    expect((await sendBaseballPitches(db, { now: NOW, token: undefined, workspace: AAA }))[0]).toMatchObject({ outcome: "skipped", note: expect.stringMatching(/SLACK_BASEBALL_SEND_TOKEN is not set/) });
    expect((await sendBaseballPitches(db, { now: NOW, token: "xoxp-x", workspace: AAA, sender: fakeSender({ teamId: "T022S1CA466", team: "The Dynasty Association" }, sent) }))[0]).toMatchObject({ outcome: "skipped", note: expect.stringMatching(/The Dynasty Association, not the AAA workspace/) });
    expect(sent).toEqual([]);
    // The right token: sent once, re-read, confirmed with the DM's ref.
    const opened: string[] = [];
    const r = await sendBaseballPitches(db, { now: NOW, token: "xoxp-y", workspace: AAA, sender: fakeSender({}, sent, opened) });
    expect(r).toEqual([{ actionId: row!.id, outcome: "confirmed", sent: "yes", note: "sent to Durham Bulls" }]);
    // The owner's DM opened by his user id, then the message posted to that DM.
    expect(opened).toEqual(["U0AH3F44V44"]);
    expect(sent).toEqual([{ to: "D0DURHAM1", text: (row!.payload as { text: string }).text }]);
    const [after] = await gwRows(db);
    expect([after!.status, after!.platformRef]).toEqual(["confirmed", "D0DURHAM1:1765476000.000100"]);
    expect(await sendBaseballPitches(db, { now: NOW, token: "xoxp-y", workspace: AAA, sender: fakeSender({}, sent) })).toEqual([]);
    await close();
  });

  it("tracks the DM: their answer pushed once, the Slack read's own push skips it", async () => {
    const { db, close, deps } = await setup();
    await planBaseballPitches(db, { ...deps, anyHour: true });
    const [row] = await gwRows(db);
    await transition(db, { actionId: row!.id, from: "awaiting_approval", to: "submitted", actor: "kyle:site" });
    await sendBaseballPitches(db, { now: NOW, token: "xoxp-y", workspace: AAA, sender: fakeSender({}, []) });
    const reply: SlackMessage = { id: "D0DURHAM1:1765479600.000100", channelId: "D0DURHAM1", userId: "U0AH3F44V44", ts: "1765479600.000100", at: "2026-12-11T19:00:00.000Z", text: "Deal. Send it over on FODS" };
    const told: Array<{ title: string; body: string }> = [];
    const later = new Date("2026-12-11T19:30:00Z");
    const t1 = await trackBaseballTalks(db, { now: later, messages: [reply], me: "U0CQTKWR9R7", config, notify: async (p) => void told.push(p) });
    expect(t1.talks.map((t) => [t.team, t.status, t.open])).toEqual([["Durham Bulls", "yes", true]]);
    expect(told.map((p) => p.title)).toEqual(["Durham Bulls says yes on your trade pitch"]);
    expect([...t1.handled].sort()).toEqual(["D0DURHAM1:1765476000.000100", "D0DURHAM1:1765479600.000100"]);
    const t2 = await trackBaseballTalks(db, { now: new Date(later.getTime() + 3_600_000), messages: [reply], me: "U0CQTKWR9R7", config, notify: async (p) => void told.push(p) });
    expect(t2.pushed).toBe(0);
    expect(told).toHaveLength(1);
    const { snapshots } = await import("@fa/db");
    expect(await db.select().from(snapshots).where(eq(snapshots.kind, BASEBALL_TRADE_TALKS_KIND))).toHaveLength(1);

    // The hourly read: the answer is a DM to Kyle, which its own push would send; the talk has it, so it does not.
    const identity = { userId: "U0CQTKWR9R7", teamId: AAA, team: "AAA" };
    const users = [{ id: "U0AH3F44V44", handle: "mike", displayName: "Durham Bulls (Mike)", isBot: false, deleted: false }, { id: "U0CQTKWR9R7", handle: "kyle", displayName: "Kyle", isBot: false, deleted: false }];
    const conversations = [{ id: "D0DURHAM1", kind: "dm" as const, userId: "U0AH3F44V44" }, { id: "CGEN", name: "general", kind: "channel" as const }];
    const first = { id: "CGEN:1765400000.000100", channelId: "CGEN", userId: "U0AH3F44V44", ts: "1765400000.000100", at: "2026-12-10T20:53:20.000Z", text: "hi all" };
    const pushed: string[] = [];
    const cfg = { workspace: AAA, notWorkspaces: [], commissioners: [], myTeam: ["Gwinnett"], notOwners: [] };
    await readBaseballSlack(db, { now: new Date("2026-12-11T17:00:00Z"), client: new RecordedSlack({ messages: [first], conversations, users, identity }), notify: async (p) => void pushed.push(p.title), config: cfg });
    const r = await readBaseballSlack(db, {
      now: new Date("2026-12-11T19:30:00Z"),
      client: new RecordedSlack({ messages: [first, reply], conversations, users, identity }),
      notify: async (p) => void pushed.push(p.title),
      config: cfg,
      talks: ({ messages, me }) => trackBaseballTalks(db, { now: new Date("2026-12-11T19:30:00Z"), messages, ...(me ? { me } : {}), config, notify: async () => undefined }),
    });
    expect(r.pushed).toEqual([]);
    expect(r.note).toContain("trade talks: 1 talk (1 open)");
    await close();
  });
});
