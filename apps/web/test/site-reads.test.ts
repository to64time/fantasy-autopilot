/**
 * The site's narrower reads (audit of Dec 17 2026): the roster imports behind claim states and trade history (P-10),
 * the plan's fields for the cards (P-06), the app start page's names for declined ideas (P-01), and the "Older"
 * paging of Activity and the inbox (U-05). On an in-memory database.
 */
import { describe, expect, it, vi } from "vitest";
import { WAIVER_CLAIM_NOTE, WAIVER_CLAIM_SETTLE_MS } from "@fa/core";
import { deliverNotice, leagues, snapshots } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { claimStatesFrom } from "../lib/claims";
import { openLeagueIdeas } from "../lib/hawks-league";
import { ideaNames } from "../lib/idea-names";
import { inboxPage, noticeTarget, pastFirstInboxPage } from "../lib/inbox";
import { INBOX_PAGE, pageOf, parseBefore } from "../lib/paging";
import { myRosterImportsSince } from "../lib/roster-imports";

const holder = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({ db: () => holder.db }));
const { latestHawksPlan, latestHawksPlanFields } = await import("../lib/hawks");

describe("myRosterImportsSince (audit P-10)", () => {
  const roster = (ids: string[]) => ({ rosters: { "6": ids.map((id) => ({ id, name: id, slot: "BN" })) } });
  const day = (d: number, h = 12) => new Date(Date.UTC(2026, 9, d, h));

  it("loads the first and last import of each run of unchanged reads, and the claim states come out the same", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hypeseason", name: "H", sport: "nfl", platform: "yahoo" });
    // Oct 20-24: "old" on the roster, read ten times with nothing changed; Oct 25 on: the claim went through ("new").
    const rows = [];
    for (let i = 0; i < 10; i++) rows.push({ id: `a${i}`, leagueId: "hypeseason", source: "yahoo", kind: "roster-import", periodKey: "2026-w08", fetchedAt: day(20, i), sha256: "same-a", payload: roster(["old"]) });
    for (let i = 0; i < 10; i++) rows.push({ id: `b${i}`, leagueId: "hypeseason", source: "yahoo", kind: "roster-import", periodKey: "2026-w08", fetchedAt: day(25, i), sha256: "same-b", payload: roster(["new"]) });
    rows.push({ id: "other", leagueId: "hypeseason", source: "yahoo", kind: "plan", periodKey: "2026-w08", fetchedAt: day(22), sha256: "x", payload: {} });
    await db.insert(snapshots).values(rows);
    const since = day(19);
    const kept = await myRosterImportsSince(db, "hypeseason", 6, since);
    expect(kept.map((k) => k.fetchedAt.toISOString())).toEqual([day(20, 0), day(20, 9), day(25, 0), day(25, 9)].map((d) => d.toISOString()));
    expect(kept[0]!.roster).toEqual([{ id: "old", name: "old", slot: "BN" }]);
    // Every import, as the pages read them before.
    const all = rows.filter((r) => r.kind === "roster-import").map((r) => ({ fetchedAt: r.fetchedAt, roster: (r.payload as ReturnType<typeof roster>).rosters["6"] }));
    const claim = (id: string, add: string, drop: string) => ({ id, leagueId: "hypeseason", type: "add_drop", payload: { add, drop }, status: "confirmed" });
    for (const placed of [day(19, 13), day(20, 4), day(24), day(25, 5)]) {
      const moves = [claim("won", "new", "old"), claim("never", "ghost", "old")];
      const events = moves.map((m) => ({ actionId: m.id, toStatus: "confirmed", note: WAIVER_CLAIM_NOTE, at: placed }));
      expect(claimStatesFrom(moves, events, new Map([["hypeseason", kept]])), placed.toISOString()).toEqual(claimStatesFrom(moves, events, new Map([["hypeseason", all]])));
    }
    // "Lost" needs an import three days after the claim: the run's last one is that import when any of the run is.
    expect(day(25, 9).getTime() - day(20, 4).getTime()).toBeGreaterThan(WAIVER_CLAIM_SETTLE_MS);
    // Nothing before `since`, and a single import is kept.
    expect((await myRosterImportsSince(db, "hypeseason", 6, day(25, 8))).map((k) => k.fetchedAt.toISOString())).toEqual([day(25, 9).toISOString()]);
    expect(await myRosterImportsSince(db, "hypeseason", 6, day(26))).toEqual([]);
    await close();
  });
});

describe("latestHawksPlanFields (audit P-06)", () => {
  it("reads only the named fields and the date, with the same lineup row as the whole plan", async () => {
    const h = await openMemoryDb();
    holder.db = h.db;
    await h.db.insert(leagues).values({ id: "hawks", name: "Atlanta Hawks", sport: "nba", platform: "fantrax", platformLeagueId: "L", platformTeamId: "T", settings: {} });
    const plan = { date: "2026-12-17", games: 5, moves: [], expected: 201.5, currentExpected: 190, record: "3-9", roster: [{ id: "p1" }], dynasty: { big: "x".repeat(1000) } };
    await h.db.insert(snapshots).values({ id: "hp", leagueId: "hawks", source: "worker", kind: "hawks-plan", periodKey: "2026-12-17", fetchedAt: new Date("2026-12-17T17:00:00Z"), sha256: "hp", payload: plan });
    const narrow = await latestHawksPlanFields("hawks", ["games", "expected", "record", "matchup"]);
    expect(narrow?.plan).toEqual({ date: "2026-12-17", games: 5, expected: 201.5, record: "3-9" });
    const whole = await latestHawksPlan("hawks");
    expect(narrow?.fetchedAt).toEqual(whole?.fetchedAt);
    expect(narrow?.action).toEqual(whole?.action);
    expect(await latestHawksPlanFields("nobody", ["games"])).toBeUndefined();
    await h.close();
  });
});

describe("ideaNames (audit P-01)", () => {
  it("names each idea's players from the idea itself, so a declined note by name still hides it", () => {
    const idea = { teamId: "t1", teamName: "Miami", timeline: "contend", give: ["a1"], get: ["b1", "b2"], giveNames: ["Clint Capela"], getNames: ["Jaime Jaquez", "Nikola Jovic"], shape: "2-for-1" } as never as Parameters<typeof openLeagueIdeas>[0][number];
    const other = { ...(idea as object), teamId: "t2", give: ["a2"], giveNames: ["Onyeka Okongwu"] } as typeof idea;
    const nameOf = ideaNames([idea, other]);
    expect([nameOf("a1"), nameOf("b2"), nameOf("zz")]).toEqual(["Clint Capela", "Nikola Jovic", undefined]);
    const declined = [{ give: ["Clint Capela"], get: ["Nikola Jovic", "Jaime Jaquez"], date: "2026-12-01" }];
    expect(openLeagueIdeas([idea, other], [], declined, {}, nameOf)).toEqual([other]);
    // Without names the note could only match ids: the idea would come back.
    expect(openLeagueIdeas([idea, other], [], declined, {}, () => undefined)).toEqual([idea, other]);
  });
});

describe("\"Older\" paging (audit U-05)", () => {
  it("reads a real time from the address or nothing", () => {
    expect(parseBefore("2026-12-17T18:00:00.000Z")?.toISOString()).toBe("2026-12-17T18:00:00.000Z");
    expect(parseBefore(["2026-12-17T18:00:00.000Z", "x"])?.toISOString()).toBe("2026-12-17T18:00:00.000Z");
    for (const bad of [undefined, "", "yesterday-ish", "x".repeat(60)]) expect(parseBefore(bad)).toBeUndefined();
  });
  it("shows a page and links the next older one only when there is more", () => {
    const rows = [3, 2, 1].map((n) => ({ id: n, createdAt: new Date(Date.UTC(2026, 11, n)) }));
    expect(pageOf(rows, 3, "/activity")).toEqual({ rows });
    expect(pageOf(rows, 2, "/activity")).toEqual({ rows: rows.slice(0, 2), older: "/activity?before=2026-12-02T00%3A00%3A00.000Z" });
    expect(pageOf([], 2, "/activity")).toEqual({ rows: [] });
  });
  it("pages the inbox by time, and opens an old row on the page that holds it", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hawks", name: "Atlanta Hawks", sport: "nba", platform: "fantrax" });
    const at = (i: number) => new Date(Date.UTC(2026, 11, 1, 12, i));
    const ids: string[] = [];
    for (let i = 0; i < INBOX_PAGE + 5; i++) ids.push((await deliverNotice(db, { leagueId: "hawks", group: "report", kind: "t", title: `n${i}`, body: "b" }, {}, async () => ({ delivered: [], failed: [] }), { now: at(i) })).id!);
    const first = pageOf(await inboxPage(db, { leagueId: "hawks", limit: INBOX_PAGE + 1 }), INBOX_PAGE, "/inbox/hawks");
    expect(first.rows).toHaveLength(INBOX_PAGE);
    expect(first.rows[0]!.title).toBe(`n${INBOX_PAGE + 4}`);
    const before = parseBefore(new URL(first.older!, "https://x.test").searchParams.get("before")!)!;
    const second = pageOf(await inboxPage(db, { leagueId: "hawks", before, limit: INBOX_PAGE + 1 }), INBOX_PAGE, "/inbox/hawks");
    expect(second.rows.map((r) => r.title)).toEqual(["n4", "n3", "n2", "n1", "n0"]);
    expect(second.older).toBeUndefined();
    // The oldest row is past the first page; the newest is not.
    const oldest = { id: ids[0]!, path: null, leagueId: "hawks", createdAt: at(0) };
    expect(await pastFirstInboxPage(db, oldest)).toBe(true);
    expect(await pastFirstInboxPage(db, { leagueId: "hawks", createdAt: at(INBOX_PAGE + 4) })).toBe(false);
    const target = noticeTarget(oldest, oldest.createdAt);
    expect(target).toBe(`/inbox/hawks?before=${encodeURIComponent(new Date(at(0).getTime() + 1).toISOString())}#n-${ids[0]}`);
    const page = await inboxPage(db, { leagueId: "hawks", before: parseBefore(new URL(target, "https://x.test").searchParams.get("before")!), limit: INBOX_PAGE + 1 });
    expect(page.map((r) => r.id)).toEqual([ids[0]]);
    expect(noticeTarget(oldest)).toBe(`/inbox/hawks#n-${ids[0]}`);
    await close();
  });
});
