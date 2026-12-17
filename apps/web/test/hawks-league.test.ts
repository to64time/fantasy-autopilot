/**
 * The Hawks' League tab: a thumbs-up drafts the WordPress post as a by-hand move (never sent), a thumbs-down hides the
 * idea for good, the filters, and the deadlines from the calendar.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type LeagueSettings, actionEvents, actions, leagues, recordIntent, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { parseHawksCalendar } from "@fa/planner/nba-calendar";
import type { LeagueIdea } from "@fa/planner/nba-league";
import { eq } from "drizzle-orm";
import { deadlinesFrom, dislikeLeagueIdea, hawksTradeRows, leagueFilterQuery, likeLeagueIdea, openLeagueIdeas, parseLeagueFilters, picksCheckLine, talkIdeas } from "../lib/hawks-league";

const root = new URL("../../../", import.meta.url).pathname;
const idea = (over: Partial<LeagueIdea> = {}): LeagueIdea => ({
  teamId: "n506h542mo1jpstj",
  teamName: "Boston Celtics",
  timeline: "contender",
  give: ["04ewr"],
  get: ["0abcd"],
  giveNames: ["Kyle Kuzma"],
  getNames: ["Young Guard"],
  shape: "1-for-1",
  mePerGame: 1.2,
  themPerGame: 0.4,
  meBySeason: [-100, 200, 300, 300, 300],
  themBySeason: [100, -200, -300, -300, -300],
  salary: { verdict: "unchecked" },
  ...over,
});

describe("the League tab's buttons", () => {
  it("👍 drafts the WordPress post as a by-hand move on the to-do, once", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values([{ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" }]);
    const r = await likeLeagueIdea(db, { leagueId: "hawks", idea: idea(), myName: "Atlanta Hawks", season: 2027, date: "2026-10-28" });
    expect(r.ok).toBe(true);
    const [row] = await db.select().from(actions).where(eq(actions.id, r.actionId!));
    expect(row).toMatchObject({ leagueId: "hawks", type: "trade_propose", status: "alerted", periodKey: "2027-2026-10-28" });
    expect(row!.payload).toEqual({ teamId: "n506h542mo1jpstj", give: ["04ewr"], get: ["0abcd"] });
    const ex = row!.explanation as { summary: string; draft: string };
    expect(ex.summary).toBe("Post on WordPress: Atlanta Hawks give Kyle Kuzma to Boston Celtics for Young Guard");
    expect(ex.draft).toContain("Atlanta Hawks receive: Young Guard");
    const events = await db.select().from(actionEvents).where(eq(actionEvents.actionId, r.actionId!));
    expect(events.map((e) => e.actor)).toEqual(["kyle:site", "kyle:site"]);
    // The same idea again is the same row.
    expect((await likeLeagueIdea(db, { leagueId: "hawks", idea: idea(), myName: "Atlanta Hawks", season: 2027, date: "2026-10-28" })).text).toBe("Already on your to-do.");
    // The liked idea no longer shows.
    const rows = await hawksTradeRows(db, "hawks");
    expect(openLeagueIdeas([idea(), idea({ get: ["0other"], getNames: ["Other"] })], rows, [], {}, () => undefined).map((i) => i.getNames[0])).toEqual(["Other"]);
    await close();
  });

  it("👍 again after the draft ended: a skipped one is drafted afresh, one marked Done is answered as done", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values([{ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" }]);
    const like = () => likeLeagueIdea(db, { leagueId: "hawks", idea: idea(), myName: "Atlanta Hawks", season: 2027, date: "2026-10-28" });
    const first = await like();
    await transition(db, { actionId: first.actionId!, from: "alerted", to: "cancelled", actor: "kyle:site", note: "skipped" });
    // The skipped idea shows again with its 👍, and the 👍 now puts a fresh draft on the to-do (it answered "Already on
    // your to-do." with nothing on it).
    expect(openLeagueIdeas([idea()], await hawksTradeRows(db, "hawks"), [], {}, () => undefined)).toHaveLength(1);
    const again = await like();
    expect(again).toMatchObject({ ok: true, text: expect.stringMatching(/the draft is on your to-do.* Drafted again: you skipped the earlier one\.$/) });
    expect(again.actionId).not.toBe(first.actionId);
    const [row] = await db.select().from(actions).where(eq(actions.id, again.actionId!));
    expect(row).toMatchObject({ status: "alerted", payload: { teamId: "n506h542mo1jpstj", give: ["04ewr"], get: ["0abcd"] } });
    expect(row!.idempotencyKey).toMatch(/:r2$/);
    // Done: answered as done, never drafted twice.
    await transition(db, { actionId: again.actionId!, from: "alerted", to: "reported_done", actor: "kyle:site", note: "done" });
    expect(await like()).toMatchObject({ ok: true, text: "Already done: you marked this one Done today.", actionId: again.actionId });
    expect(await db.select().from(actions)).toHaveLength(2);
    await close();
  });

  it("👍 again on the next night is the same draft, not a second one (audit BUG-151)", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values([{ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" }]);
    const like = (date: string, over: Partial<LeagueIdea> = {}) => likeLeagueIdea(db, { leagueId: "hawks", idea: idea(over), myName: "Atlanta Hawks", season: 2027, date });
    const first = await like("2026-10-28");
    const next = await like("2026-10-29");
    expect(next).toMatchObject({ ok: true, text: "Already on your to-do.", actionId: first.actionId });
    expect(await db.select().from(actions)).toHaveLength(1);
    // Marked Done: a later night still answers from that row, without "today".
    await transition(db, { actionId: first.actionId!, from: "alerted", to: "reported_done", actor: "kyle:site" });
    expect(await like("2026-10-30")).toMatchObject({ text: "Already done: you marked this one Done.", actionId: first.actionId });
    expect(await db.select().from(actions)).toHaveLength(1);
    // Another idea is its own draft; one he skipped is drafted again on a later night.
    const other = await like("2026-10-30", { get: ["0other"], getNames: ["Other"] });
    expect(other.actionId).not.toBe(first.actionId);
    await transition(db, { actionId: other.actionId!, from: "alerted", to: "cancelled", actor: "kyle:site" });
    expect((await like("2026-10-31", { get: ["0other"], getNames: ["Other"] })).actionId).not.toBe(other.actionId);
    await close();
  });

  it("two 👎 at the same moment keep both declined notes (audit BUG-146)", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values([{ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" }]);
    const a = idea();
    const b = idea({ get: ["0other"], getNames: ["Other Guard"] });
    const [ra, rb] = await Promise.all([dislikeLeagueIdea(db, { leagueId: "hawks", idea: a }), dislikeLeagueIdea(db, { leagueId: "hawks", idea: b })]);
    expect([ra.text, rb.text].every((t) => /will not be suggested again/.test(t))).toBe(true);
    const [l] = await db.select().from(leagues).where(eq(leagues.id, "hawks"));
    const s = l!.settings as LeagueSettings;
    expect((s.declinedTrades ?? []).map((n) => n.get?.[0]).sort()).toEqual(["Other Guard", "Young Guard"]);
    expect(s.siteEdits?.preferences).toContain("declinedTrades");
    // The same idea twice at once is one note.
    const c = idea({ get: ["0third"], getNames: ["Third"] });
    const both = await Promise.all([dislikeLeagueIdea(db, { leagueId: "hawks", idea: c }), dislikeLeagueIdea(db, { leagueId: "hawks", idea: c })]);
    expect(both.map((r) => r.text).sort()[0]).toBe("Already declined.");
    const [l2] = await db.select().from(leagues).where(eq(leagues.id, "hawks"));
    expect((l2!.settings as LeagueSettings).declinedTrades).toHaveLength(3);
    await close();
  });

  it("👎 adds a declined note by the players' names; the idea never shows again", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values([{ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" }]);
    expect((await dislikeLeagueIdea(db, { leagueId: "hawks", idea: idea(), now: new Date("2026-10-28T06:00:00Z") })).text).toMatch(/will not be suggested again/);
    expect((await dislikeLeagueIdea(db, { leagueId: "hawks", idea: idea() })).text).toBe("Already declined.");
    const [l] = await db.select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, "hawks"));
    const declined = (l!.settings as LeagueSettings).declinedTrades!;
    // 06:00 UTC on Oct 28 is 11 PM PDT on Oct 27: the note carries Kyle's day, not UTC's (audit BUG-041).
    expect(declined).toEqual([{ give: ["Kyle Kuzma"], get: ["Young Guard"], date: "2026-10-27", note: "declined on the League tab (Boston Celtics)" }]);
    const names = new Map([["04ewr", "Kyle Kuzma"], ["0abcd", "Young Guard"]]);
    expect(openLeagueIdeas([idea()], [], declined, {}, (id) => names.get(id))).toEqual([]);
    await close();
  });
});

describe("filters and deadlines", () => {
  it("keeps only the filters it knows", () => {
    const f = parseLeagueFilters({ fteam: "n506h542mo1jpstj", ftimeline: "contender", fshape: "2-for-2", junk: "x" });
    expect(f).toEqual({ team: "n506h542mo1jpstj", timeline: "contender", shape: "2-for-2" });
    expect(parseLeagueFilters({ fteam: "not-an-id", ftimeline: "dynasty" })).toEqual({});
    expect(leagueFilterQuery(f)).toBe("fteam=n506h542mo1jpstj&ftimeline=contender&fshape=2-for-2");
    expect(openLeagueIdeas([idea(), idea({ timeline: "rebuilder", get: ["x"] })], [], [], { timeline: "rebuilder" }, () => undefined)).toHaveLength(1);
  });

  it("offers League talk every open idea with the filtered team and the liked ones, never the page's other filters (audit BUG-231)", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values([{ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" }]);
    const celtics = idea();
    const celticsRebuild = idea({ timeline: "rebuilder", get: ["0other"], getNames: ["Other"] });
    const knicks = idea({ teamId: "k506h542mo1jpstj", teamName: "New York Knicks", get: ["0nyk"] });
    await likeLeagueIdea(db, { leagueId: "hawks", idea: celtics, myName: "Atlanta Hawks", season: 2027, date: "2026-10-28" });
    const rows = await hawksTradeRows(db, "hawks");
    // The page's own list is narrowed by its filters and hides the liked idea...
    expect(openLeagueIdeas([celtics, celticsRebuild, knicks], rows, [], { timeline: "contender" }, () => undefined)).toEqual([knicks]);
    // ...League talk gets the liked one back (its post says "reply drafted") and ignores the timeline filter.
    expect(talkIdeas([celtics, celticsRebuild, knicks], rows, [], undefined, () => undefined)).toEqual([celtics, celticsRebuild, knicks]);
    expect(talkIdeas([celtics, celticsRebuild, knicks], rows, [], celtics.teamId, () => undefined)).toEqual([celtics, celticsRebuild]);
    // A declined idea stays out.
    const names = new Map([["04ewr", "Kyle Kuzma"], ["0nyk", "Knick"]]);
    expect(talkIdeas([knicks], [], [{ give: ["Kyle Kuzma"], get: ["Knick"] }], undefined, (id) => names.get(id))).toEqual([]);
    await close();
  });

  it("words the picks check: agree, differ, FODS listing none, picks carried from an earlier read", () => {
    const base = { fodsReadAt: "2026-11-24T06:40:00.000Z", agree: true, onlyFantrax: [], onlyFods: [] };
    expect(picksCheckLine(base)).toEqual({ tone: "notes", text: "Fantrax lists the same picks as FODS (checked in the nightly league map)." });
    expect(picksCheckLine({ ...base, agree: false, onlyFantrax: ["2028 1st (ATL)"] })).toEqual({ tone: "warn", text: "Fantrax and FODS differ on your picks: only on Fantrax 2028 1st (ATL); only on FODS none. FODS is the league's record for the Stepien status; check both sites." });
    // FODS listed none: its note, never "differ: only on Fantrax none; only on FODS none".
    const none = picksCheckLine({ ...base, agree: false, fodsListedNone: true, note: "FODS's My Team listed no picks; not compared." });
    expect(none).toEqual({ tone: "warn", text: "FODS's My Team listed no picks; not compared." });
    expect(picksCheckLine({ ...base, agree: false, fodsListedNone: true }).text).not.toMatch(/differ/);
    // Carried: FODS's picks are from an earlier read, in Pacific time.
    expect(picksCheckLine({ ...base, carried: true }).text).toBe("Fantrax lists the same picks as FODS (checked in the nightly league map). FODS's picks are from its read of Nov 23, 10:40 PM PST.");
  });

  it("lists the calendar's deadlines from today, with days left", () => {
    const cal = parseHawksCalendar(JSON.parse(readFileSync(`${root}leagues/hawks/calendar.json`, "utf8")));
    const d = deadlinesFrom(cal, "2026-11-10");
    // The offseason signings became tradeable on Dec 1 this season (the commissioner's 12/1; the CBA says Nov 15).
    expect(d.slice(0, 2)).toMatchObject([{ id: "rookie-team-options", daysLeft: 20 }, { id: "offseason-signings-tradeable", daysLeft: 21 }]);
    // After the CBA's trade deadline only the season's end is left: the last day for a waiver's pull-forward (the
    // assistant commissioner's answer of Nov 30 2026) and the rosters' lock, both Feb 10 (period 62, Fantrax's settings).
    expect(deadlinesFrom(cal, "2027-01-16").map((x) => x.id)).toEqual(["waiver-pull-forward-deadline", "regular-season-ends"]);
  });
});

/**
 * A database holding the move `like` drafts as a row stranded in `proposed` (audit B-31: recorded, and the step to the
 * to-do never made). The row is copied from a scratch database where `like` ran, with no first step.
 */
async function stranded(like: (db: Awaited<ReturnType<typeof openMemoryDb>>["db"]) => Promise<{ actionId?: string }>, league: typeof leagues.$inferInsert) {
  const scratch = await openMemoryDb();
  await scratch.db.insert(leagues).values(league);
  const made = await like(scratch.db);
  const [row] = await scratch.db.select().from(actions).where(eq(actions.id, made.actionId!));
  await scratch.close();
  const h = await openMemoryDb();
  await h.db.insert(leagues).values(league);
  const r = await recordIntent(h.db, { leagueId: row!.leagueId, period: { season: Number(row!.periodKey.slice(0, 4)), date: row!.periodKey.slice(5) }, type: row!.type, payload: row!.payload, explanation: row!.explanation, actor: "kyle:site" });
  return { ...h, strandedId: r.action.id };
}

describe("a 👍 whose step to the to-do never happened (audit B-31)", () => {
  const like = (db: Awaited<ReturnType<typeof openMemoryDb>>["db"], date = "2026-10-28") => likeLeagueIdea(db, { leagueId: "hawks", idea: idea(), myName: "Atlanta Hawks", season: 2027, date });
  it("the same night: the next 👍 puts the stranded row on the to-do and says so, then answers already", async () => {
    const { db, close, strandedId } = await stranded(like, { id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" });
    const r = await like(db);
    expect(r).toMatchObject({ ok: true, actionId: strandedId, text: expect.stringContaining("the draft is on your to-do") });
    expect(await db.select({ id: actions.id, status: actions.status }).from(actions)).toEqual([{ id: strandedId, status: "alerted" }]);
    expect((await db.select().from(actionEvents).where(eq(actionEvents.actionId, strandedId))).map((e) => e.toStatus)).toEqual(["proposed", "alerted"]);
    expect((await like(db)).text).toBe("Already on your to-do.");
    await close();
  });
  it("a later night: the row found live and still proposed is placed, never a second draft", async () => {
    const { db, close, strandedId } = await stranded(like, { id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" });
    const r = await like(db, "2026-10-29");
    expect(r).toMatchObject({ ok: true, actionId: strandedId, text: expect.stringContaining("the draft is on your to-do") });
    expect(await db.select({ id: actions.id, status: actions.status }).from(actions)).toEqual([{ id: strandedId, status: "alerted" }]);
    await close();
  });
});
