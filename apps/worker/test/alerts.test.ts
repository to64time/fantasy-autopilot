import { describe, expect, it } from "vitest";
import { exceptions, leagues, openExceptions, recordIntent } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { checkFreshness } from "@fa/ingest";
import { clearStale, holdOnStale, secondTapFor, splitByPolicy, stalePush, yahooLinks } from "../src/lib/alerts";
import { inputAge } from "../src/lib/context";

describe("a run on stale inputs (audit BUG-023)", () => {
  const now = new Date("2026-11-03T02:00:00Z"); // Mon Nov 2, 6:00 PM PST
  // The injury file has not changed upstream since Saturday morning; downloaded a minute ago.
  const injuries = inputAge("nflverseInjuries", { fetchedAt: new Date("2026-11-03T01:59:00Z"), lastModified: new Date("2026-10-31T15:00:00Z") });
  const schedule = inputAge("nflverseSchedule", { fetchedAt: new Date("2026-11-03T01:59:00Z") });
  const fp = inputAge("fantasyprosWeekly", { fetchedAt: new Date("2026-11-03T01:59:00Z"), lastModified: new Date("2026-11-03T01:00:00Z") }, new Date("2026-11-02T23:59:59.999Z"));

  it("ages each input by its data: Last-Modified, else a scrape date first; never later than the download", () => {
    expect(injuries).toEqual({ source: "nflverseInjuries", fetchedAt: new Date("2026-11-03T01:59:00Z"), asOf: new Date("2026-10-31T15:00:00Z"), basis: "last-modified" });
    expect(schedule).toEqual({ source: "nflverseSchedule", fetchedAt: new Date("2026-11-03T01:59:00Z") });
    expect(fp).toMatchObject({ basis: "scrape-date", asOf: new Date("2026-11-02T23:59:59.999Z") });
    expect(inputAge("fantasyprosWeekly", { fetchedAt: new Date("2026-11-02T10:00:00Z") }, new Date("2026-11-02T23:59:59.999Z")).asOf).toEqual(new Date("2026-11-02T10:00:00Z"));
    const fresh = checkFreshness([injuries, schedule, fp], now);
    expect(fresh.stale.map((s) => s.source)).toEqual(["nflverseInjuries"]);
  });

  it("an old roster read holds the plan and says no executor has run since (audit BUG-083)", () => {
    const roster = { source: "yahooRosterImport" as const, fetchedAt: new Date("2026-11-02T22:28:00Z") };
    const fresh = checkFreshness([roster], new Date("2026-11-10T23:45:00Z"));
    expect(fresh.stale.map((s) => s.source)).toEqual(["yahooRosterImport"]);
    const p = stalePush("hypeseason", "T-90 BAL@CIN", fresh, "America/Los_Angeles");
    expect(p.message).toBe("yahooRosterImport: data from Nov 2, 2:28 PM PT, older than its 36h limit");
    expect(p.body).toMatch(/no executor has run since\. Start the PC loop \(or the cloud browser\)/);
    // A new season whose newest read is last season's (audit BUG-067): no read this season yet, not "start the PC loop".
    const first = stalePush("hypeseason", "Sunday 8:30 plan", fresh, "America/Los_Angeles", { periodKey: "2026-w16", season: 2027 });
    expect(first.body).toMatch(/The newest roster read is last season's \(2026-w16\): no roster read this season yet\./);
    expect(first.body).not.toMatch(/Start the PC loop/);
    expect(stalePush("hypeseason", "x", fresh, "America/Los_Angeles", { periodKey: "2026-w12", season: 2026 }).body).toMatch(/Start the PC loop/);
  });

  it("holds the run with a push in Pacific time and an informational exception, which a fresh run resolves", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hypeseason", name: "H", sport: "nfl", platform: "yahoo" });
    const fresh = checkFreshness([injuries, schedule, fp], now);
    const p = stalePush("hypeseason", "T-90 KC@BUF", fresh, "America/Los_Angeles");
    expect(p.title).toBe("hypeseason: T-90 KC@BUF held, data stale");
    expect(p.message).toBe("nflverseInjuries: data from Oct 31, 8:00 AM PT (last update upstream), older than its 48h limit");
    expect(p.body).toMatch(/set the lineup on Yahoo yourself/);
    const sent: string[] = [];
    const r = await holdOnStale(db, { leagueId: "hypeseason", reason: "T-90 KC@BUF", mode: "recommend", fresh, tz: "America/Los_Angeles", send: async (m) => void sent.push(m.title) });
    expect(r).toEqual({ message: p.message, pushed: true });
    expect(sent).toEqual(["hypeseason: T-90 KC@BUF held, data stale"]);
    // Informational: on the site, never holding the league's later runs or approved moves.
    const open = await db.select().from(exceptions);
    expect(open.map((e) => [e.kind, e.blocks, e.status])).toEqual([["stale-data", false, "open"]]);
    expect(await openExceptions(db, "hypeseason")).toEqual([]);
    // The next held run: pushed again, the same open exception (its message is stable while the file stays put).
    await holdOnStale(db, { leagueId: "hypeseason", reason: "Sunday 8:30 plan", mode: "recommend", fresh, tz: "America/Los_Angeles", send: async (m) => void sent.push(m.title) });
    expect(sent).toHaveLength(2);
    expect(await db.select().from(exceptions)).toHaveLength(1);
    // Observe mode records only; a push that fails is logged, never thrown.
    expect((await holdOnStale(db, { leagueId: "hypeseason", reason: "x", mode: "observe", fresh, tz: "America/Los_Angeles", send: async () => sent.push("no") })).pushed).toBe(false);
    const warned: string[] = [];
    expect((await holdOnStale(db, { leagueId: "hypeseason", reason: "x", mode: "recommend", fresh, tz: "America/Los_Angeles", send: async () => { throw new Error("down"); }, warn: (m) => void warned.push(m) })).pushed).toBe(false);
    expect(warned).toEqual(["stale-data push failed"]);
    expect(await clearStale(db, "hypeseason", now)).toBe(1);
    expect((await db.select().from(exceptions))[0]!.status).toBe("resolved");
    await close();
  });
});

describe("splitByPolicy", () => {
  const moves = [{ id: "l", type: "set_lineup" }, { id: "w", type: "waiver_claim" }, { id: "t", type: "trade_propose" }];
  it("Approve/Reject for the types the ladder lets the executor run, Done/Skip for the rest, in that order", () => {
    const g = splitByPolicy(moves, { automation: { set_lineup: "recommend", waiver_claim: "approve" } });
    expect(g.map((x) => [x.mode, x.actions.map((a) => a.id)])).toEqual([["approve", ["l", "w"]], ["manual", ["t"]]]);
  });
  it("observe or unset = everything by hand; auto counts as executable", () => {
    expect(splitByPolicy(moves, { automation: { set_lineup: "observe" } })).toEqual([{ mode: "manual", actions: moves }]);
    expect(splitByPolicy(moves, {})).toEqual([{ mode: "manual", actions: moves }]);
    expect(splitByPolicy([moves[0]!], { automation: { set_lineup: "auto" } })).toEqual([{ mode: "approve", actions: [moves[0]] }]);
    expect(splitByPolicy([], { automation: { set_lineup: "recommend" } })).toEqual([]);
  });
});

describe("secondTapFor (audit U-09; Kyle's card Dec 24 2026, \"Add a second tap\")", () => {
  it("asks \"Yes, send it\" when any move is one that cannot be taken back; a lineup stays one tap", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" });
    const rec = async (type: "set_lineup" | "trade_propose" | "gleague_bid" | "fa_offer" | "gleague_drop" | "league_message" | "two_way", n: number) =>
      (await recordIntent(db, { leagueId: "hawks", period: { season: 2027, date: "2026-12-24" }, type, payload: { n }, actor: "planner" })).action.id;
    const lineup = await rec("set_lineup", 1);
    expect(await secondTapFor(db, [lineup])).toBe(false);
    expect(await secondTapFor(db, [])).toBe(false);
    expect(await secondTapFor(db, [undefined])).toBe(false);
    for (const [type, n] of [["trade_propose", 2], ["gleague_bid", 3], ["fa_offer", 4], ["gleague_drop", 5], ["league_message", 6]] as const) {
      expect(await secondTapFor(db, [await rec(type, n)]), type).toBe(true);
    }
    // Not among the kinds Kyle's card named: one tap.
    expect(await secondTapFor(db, [await rec("two_way", 7)])).toBe(false);
    // One of several is enough, and a move the ledger does not have asks twice (the safe side).
    expect(await secondTapFor(db, [lineup, await rec("trade_propose", 8)])).toBe(true);
    expect(await secondTapFor(db, ["00000000-0000-4000-8000-000000000000"])).toBe(true);
    await close();
  });
});

describe("the Yahoo links on a push (audit BUG-049)", () => {
  it("come from the league's own row, so a new season's league id moves them; no Yahoo id, no link", async () => {
    const { db, close } = await openMemoryDb();
    try {
      await db.insert(leagues).values({ id: "hypeseason", name: "H", sport: "nfl", platform: "yahoo", platformLeagueId: "123456" });
      await db.insert(leagues).values({ id: "old", name: "O", sport: "nfl", platform: "yahoo" });
      await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", platformLeagueId: "42tulb4qmo1jpsta" });
      expect(await yahooLinks(db, "hypeseason", 6)).toEqual({ team: "https://football.fantasysports.yahoo.com/f1/123456/6", players: "https://football.fantasysports.yahoo.com/f1/123456/players?status=A" });
      expect(await yahooLinks(db, "old", 6)).toBeUndefined();
      expect(await yahooLinks(db, "hawks", 6)).toBeUndefined();
      expect(await yahooLinks(db, "missing", 6)).toBeUndefined();
    } finally {
      await close();
    }
  });
});
