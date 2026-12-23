/**
 * Gwinnett's news watch in the worker (lib/baseball-news.ts) against a database: when a read is due (after today's desk
 * read or from 11 AM; the afternoon's only in MLB's season), who is watched (the desk's roster, the bid list, the trade
 * offers, Kyle's list), every URL in one connection, a name search kept, the snapshot per day and slot, the first read's
 * summary, and the next day's read telling only what is new.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { exceptions, leagues, snapshots } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { saveSnapshot } from "@fa/ingest";
import { eq } from "drizzle-orm";
import { BASEBALL_NEWS_KIND, type FetchJsons, newsSlotDue, runBaseballNews, startBaseballNewsIfDue, watchCandidates } from "../src/lib/baseball-news";
import { GWINNETT } from "../src/lib/gwinnett";
import { parseNewsConfig } from "@fa/planner/mlb-news";

const ROOT = resolve(import.meta.dirname, "../../..");
const fixture = (name: string) => JSON.parse(readFileSync(resolve(ROOT, "fixtures/baseball/mlb", name), "utf8"));
const NOW = new Date("2026-12-16T19:00:00Z"); // Wed Dec 16, 11 AM PST
const at = (iso: string) => new Date(iso);

const player = (id: string, name: string, status: string, positions: string[], mlbTeam?: string) => ({ id, name, milb: status === "minors", positions, status, statusText: status, section: status, contract: {}, ...(mlbTeam ? { mlbTeam } : {}) });
const deskRead = (when: Date) => ({
  readAt: when.toISOString(),
  myTeam: {
    team: "Gwinnett Stripers",
    teamId: "g",
    counts: {},
    financials: {},
    years: [],
    players: [player("f-mclain", "Matt McLain", "active", ["2B"], "CIN"), player("f-teng", "Kai-Wei Teng", "minors", ["RP"], "HOU"), player("f-muncy", "Max Muncy", "minors", ["3B"], "ATH")],
    deadCap: [],
    sections: [],
  },
  activity: [],
  bids: [],
  waivers: [],
  tradeBlock: [],
  calendars: [],
  windows: {},
  missed: [],
});
const FILES: Record<string, string> = {
  "leagues/baseball/news.json": JSON.stringify({ extra: [{ name: "Jack Anderson", mlbam: 681252, note: "bullpen idea" }] }),
  "leagues/baseball/offseason-moves.json": JSON.stringify({ bids: [{ player: "Michael King", fodsId: "f-king", role: "primary", open: "answer" }] }),
  "leagues/baseball/trade-offers.json": JSON.stringify({ asOf: "2026-12-11", maxAgeDays: 21, offers: [{ team: "Durham Bulls", get: [{ name: "Tommy Nance", fodsId: "f-nance" }] }] }),
  "leagues/baseball/lineups.json": readFileSync(resolve(ROOT, "leagues/baseball/lineups.json"), "utf8"),
};
const read = (path: string) => {
  const f = FILES[path];
  if (f === undefined) throw new Error(`no ${path} in the test`);
  return f;
};
const RATES = new Map([
  ["f-mclain", { name: "Matt McLain", mlbam: 680574, role: "H" }],
  ["f-teng", { name: "Kai-Wei Teng", mlbam: 678906, role: "RP" }],
  ["f-king", { name: "Michael King", mlbam: 650633, role: "SP" }],
  ["f-nance", { name: "Tommy Nance", mlbam: 667297, role: "RP" }],
]);
const entry = (team: number, code: string, forty = true) => ({ isActive: true, isActiveFortyMan: forty, team: { id: team }, status: { code } });
const PEOPLE = {
  people: [
    { id: 680574, fullName: "Matt McLain", active: true, rosterEntries: [entry(113, "A")] },
    { id: 678906, fullName: "Kai-Wei Teng", active: true, rosterEntries: [entry(117, "D60")] },
    { id: 650633, fullName: "Michael King", active: true, rosterEntries: [entry(135, "A")] },
    { id: 667297, fullName: "Tommy Nance", active: true, rosterEntries: [entry(142, "A")] },
    { id: 681252, fullName: "Jack Anderson", active: true, rosterEntries: [entry(141, "A")] },
  ],
};

/** A stub of the Browserless read: each URL answered from the recorded answers. */
function stub(log: string[][]): FetchJsons {
  return async (urls) => {
    log.push([...urls]);
    return urls.map((url) => {
      if (url.includes("/transactions?")) return { url, json: fixture("news-transactions-2026-12-01.json") };
      if (url.includes("/teams?")) return { url, json: fixture("news-clubs-2026.json") };
      if (url.includes("/people/search?")) return { url, json: url.includes("Max%20Muncy") ? fixture("news-search-max-muncy.json") : { people: [] } };
      if (url.includes("/people?")) return { url, json: PEOPLE };
      if (url.includes("espn.com")) return { url, json: fixture("news-espn-injuries-2026-12-16.json") };
      return { url, error: "not in the test" };
    });
  };
}

describe("when a read is due", () => {
  it("waits for today's desk read until 11 AM, reads once a slot, and reads in the afternoon only in MLB's season", async () => {
    const h = await openMemoryDb();
    try {
      const db = h.db;
      await saveSnapshot(db, { source: "test", kind: "baseball-desk-read", fetchedAt: at("2026-12-15T17:00:00Z"), payload: deskRead(at("2026-12-15T17:00:00Z")) });
      expect(await newsSlotDue(db, at("2026-12-16T16:00:00Z"), read)).toBeUndefined(); // 8 AM: too early
      expect(await newsSlotDue(db, at("2026-12-16T17:30:00Z"), read)).toBeUndefined(); // 9:30, no desk read today
      expect(await newsSlotDue(db, at("2026-12-16T19:00:00Z"), read)).toBe("morning"); // 11 AM: without it
      await saveSnapshot(db, { source: "test", kind: "baseball-desk-read", fetchedAt: at("2026-12-16T17:10:00Z"), payload: deskRead(at("2026-12-16T17:10:00Z")) });
      const started: string[] = [];
      expect(await startBaseballNewsIfDue(db, at("2026-12-16T17:30:00Z"), async (k, slot) => void started.push(`${k}|${slot}`), read)).toBe("baseball-news-2026-12-16-morning");
      expect(started).toEqual(["baseball-news-2026-12-16-morning|morning"]);
      await saveSnapshot(db, { source: "test", kind: BASEBALL_NEWS_KIND, periodKey: "2026-12-16-morning", fetchedAt: at("2026-12-16T17:40:00Z"), payload: {} });
      expect(await newsSlotDue(db, at("2026-12-16T23:45:00Z"), read)).toBeUndefined(); // the offseason: no afternoon read
      // In the season (lineups.json: 2027-03-24 to 2027-09-26) the afternoon read follows the morning's.
      await saveSnapshot(db, { source: "test", kind: "baseball-desk-read", fetchedAt: at("2027-05-04T15:40:00Z"), payload: deskRead(at("2027-05-04T15:40:00Z")) });
      await saveSnapshot(db, { source: "test", kind: BASEBALL_NEWS_KIND, periodKey: "2027-05-04-morning", fetchedAt: at("2027-05-04T16:00:00Z"), payload: {} });
      expect(await newsSlotDue(db, at("2027-05-04T21:00:00Z"), read)).toBeUndefined(); // 2 PM PDT
      expect(await newsSlotDue(db, at("2027-05-04T22:45:00Z"), read)).toBe("afternoon"); // 3:45 PM PDT
    } finally {
      await h.close();
    }
  });
});

describe("a read", () => {
  it("watches the roster, the bids, the offers and Kyle's list; reads everything in one connection; tells the first read as one summary", async () => {
    const h = await openMemoryDb();
    try {
      const db = h.db;
      await saveSnapshot(db, { source: "test", kind: "baseball-desk-read", fetchedAt: at("2026-12-16T17:10:00Z"), payload: deskRead(at("2026-12-16T17:10:00Z")) });
      const cands = await watchCandidates(db, NOW, parseNewsConfig(JSON.parse(FILES["leagues/baseball/news.json"]!)), read);
      expect(cands.candidates.map((c) => `${c.name}:${c.tag.kind}`)).toEqual(["Matt McLain:gwinnett", "Kai-Wei Teng:gwinnett", "Max Muncy:gwinnett", "Michael King:bid", "Tommy Nance:trade", "Jack Anderson:extra"]);

      const calls: string[][] = [];
      const pushes: Array<{ title: string; body: string; noticeId: string }> = [];
      const notify = async (p: { title: string; body: string; noticeId: string }) => void pushes.push(p);
      const r = await runBaseballNews(db, { now: NOW, fetchJsons: stub(calls), notify, read, rates: { byFods: RATES } });
      // One connection: the transactions, the clubs, where they are, ESPN's list and one name search (the offseason: no games).
      expect(calls).toHaveLength(1);
      expect(calls[0]!.map((u) => new URL(u).pathname)).toEqual(["/api/v1/transactions", "/api/v1/teams", "/api/v1/people", "/apis/site/v2/sports/baseball/mlb/injuries", "/api/v1/people/search"]);
      expect(calls[0]![0]).toContain("startDate=2026-12-09&endDate=2026-12-16");
      const news = r.news!;
      expect(news.first).toBe(true);
      // Max Muncy (no day-rates row) found by name: the Athletics' one, as FODS shows him.
      expect(news.resolved).toEqual({ "fods:f-muncy": 691777 });
      expect(news.watch).toMatchObject({ count: 6, gwinnett: 3, targets: 3 });
      expect(news.where["650633"]).toMatchObject({ level: "mlb", club: "San Diego Padres", org: "San Diego Padres" });
      expect(news.items.find((i) => i.name === "Michael King")).toMatchObject({ kind: "signed", headline: "signed with San Diego Padres" });
      expect(pushes).toEqual([expect.objectContaining({ title: "Gwinnett news watch is on", noticeId: "baseball-news-2026-12-16-morning" })]);
      expect(pushes[0]!.body).toContain("Lately: Michael King signed with San Diego Padres (Dec 1)");
      expect(pushes[0]!.body).toContain("Max Muncy: ESPN: Out, left knee surgery");
      const rows = await db.select().from(snapshots).where(eq(snapshots.kind, BASEBALL_NEWS_KIND));
      expect(rows.map((x) => x.periodKey)).toEqual(["2026-12-16-morning"]);
      expect((await runBaseballNews(db, { now: NOW, fetchJsons: stub(calls), notify, read, rates: { byFods: RATES } })).note).toBe("already read (2026-12-16-morning)");
      expect(calls).toHaveLength(1);

      // The next morning: the clubs kept, Muncy not searched again, nothing new (the same answers), no push.
      const next = await runBaseballNews(db, { now: new Date("2026-12-17T19:00:00Z"), fetchJsons: stub(calls), notify, read, rates: { byFods: RATES } });
      expect(calls[1]!.map((u) => new URL(u).pathname)).toEqual(["/api/v1/transactions", "/api/v1/people", "/apis/site/v2/sports/baseball/mlb/injuries"]);
      expect(next.news!.items).toEqual([]);
      expect(next.pushed).toBe(false);
      expect(pushes).toHaveLength(1);
      expect(next.news!.recent.length).toBeGreaterThan(0);
    } finally {
      await h.close();
    }
  });

  it("says what it could not read, and fails only when nothing was read", async () => {
    const h = await openMemoryDb();
    try {
      const db = h.db;
      const down: FetchJsons = async (urls) => urls.map((url) => ({ url, error: "Browserless: 429" }));
      await expect(runBaseballNews(db, { now: NOW, fetchJsons: down, notify: async () => undefined, read, rates: { byFods: RATES } })).rejects.toThrow(/nothing read: MLB's transactions: Browserless: 429/);
      const espnDown: FetchJsons = async (urls) => (await stub([])(urls)).map((r) => (r.url.includes("espn") ? { url: r.url, error: "403 Forbidden" } : r));
      const r = await runBaseballNews(db, { now: NOW, fetchJsons: espnDown, notify: async () => undefined, read, rates: { byFods: RATES } });
      expect(r.news!.missed).toEqual([{ what: "ESPN's injury list", error: "403 Forbidden" }]);
      expect(r.news!.espnRead).toBe(false);
    } finally {
      await h.close();
    }
  });

  it("takes an empty ESPN list as not read, so nobody is told he is off the list (audit B-58)", async () => {
    const h = await openMemoryDb();
    try {
      const db = h.db;
      const first = await runBaseballNews(db, { now: NOW, fetchJsons: stub([]), notify: async () => undefined, read, rates: { byFods: RATES } });
      expect(first.news!.espnNonEmpty).toBe(true);
      const onList = Object.keys(first.news!.espn);
      // The next day ESPN answers with an empty `injuries` at both addresses: the list is "not read", the state stays.
      const empty: FetchJsons = async (urls) => (await stub([])(urls)).map((r) => (r.url.includes("espn") ? { url: r.url, json: { injuries: [] } } : r));
      const next = await runBaseballNews(db, { now: at("2026-12-18T17:30:00Z"), fetchJsons: empty, notify: async () => undefined, read, rates: { byFods: RATES } });
      expect(next.news!.missed).toEqual([{ what: "ESPN's injury list", error: "an empty list: taken as not read" }]);
      expect(Object.keys(next.news!.espn)).toEqual(onList);
      expect(next.news!.items.filter((i) => i.kind === "hurt-off")).toEqual([]);
    } finally {
      await h.close();
    }
  });
});

describe("the season dates check in the morning read (audit R-23)", () => {
  const withSeason = (answer: (url: string) => unknown, log: string[][] = []): FetchJsons => async (urls) =>
    (await stub(log)(urls)).map((r) => (r.url.includes("/seasons/") ? { url: r.url, json: answer(r.url) } : r));

  it("tells once when the config's season is over and a new one is coming, in the same connection", async () => {
    const h = await openMemoryDb();
    try {
      const db = h.db;
      await db.insert(leagues).values({ id: GWINNETT, name: "Gwinnett Stripers", sport: "mlb", platform: "fods", settings: {} as never });
      const told: Array<{ title: string; body: string }> = [];
      const log: string[][] = [];
      const fetchJsons = withSeason(() => ({ seasons: [{ seasonId: "2028", regularSeasonStartDate: "2028-03-23", regularSeasonEndDate: "2028-09-24" }] }), log);
      const deps = { fetchJsons, notify: async () => undefined, alert: async (p: { title: string; body: string }) => void told.push(p), read, rates: { byFods: RATES } };
      // Jan 31 2028: nothing asked yet.
      await runBaseballNews(db, { ...deps, now: at("2028-01-31T19:00:00Z") });
      expect(log.flat().filter((u) => u.includes("/seasons/"))).toEqual([]);
      expect(told).toEqual([]);
      // Feb 1 2028: MLB's 2028 dates in the read's one connection, and one push.
      await runBaseballNews(db, { ...deps, now: at("2028-02-01T19:00:00Z") });
      expect(log).toHaveLength(2);
      expect(log[1]!.filter((u) => u.includes("/seasons/"))).toEqual(["https://statsapi.mlb.com/api/v1/seasons/2028?sportId=1"]);
      expect(told).toHaveLength(1);
      expect(told[0]!.title).toBe("Gwinnett: the 2028 season is not set up");
      expect(told[0]!.body).toMatch(/MLB's 2028 regular season is 2028-03-23 to 2028-09-24/);
      // The next morning: the exception stands, so no second push.
      await runBaseballNews(db, { ...deps, now: at("2028-02-02T19:00:00Z") });
      expect(told).toHaveLength(1);
      const open = await db.select().from(exceptions).where(eq(exceptions.kind, "gwinnett-season-dates"));
      expect(open.map((e) => [e.status, e.blocks])).toEqual([["open", false]]);
    } finally {
      await h.close();
    }
  });

  it("tells when MLB moved Opening Day, from Feb 1 of the season, even before the spring window", async () => {
    const h = await openMemoryDb();
    try {
      const db = h.db;
      await db.insert(leagues).values({ id: GWINNETT, name: "Gwinnett Stripers", sport: "mlb", platform: "fods", settings: {} as never });
      const told: Array<{ title: string; body: string }> = [];
      const fetchJsons = withSeason(() => ({ seasons: [{ seasonId: "2027", regularSeasonStartDate: "2027-03-25", regularSeasonEndDate: "2027-09-26" }] }));
      await runBaseballNews(db, { now: at("2027-02-10T19:00:00Z"), fetchJsons, notify: async () => undefined, alert: async (p) => void told.push(p), read, rates: { byFods: RATES } });
      expect(told.map((t) => t.title)).toEqual(["Gwinnett: MLB's Opening Day moved"]);
      expect(told[0]!.body).toMatch(/Opening Day is now 2027-03-25 \(the config says 2027-03-24\)/);
      // The day rates made before the player values are told too (audit H-17), once.
      const values = JSON.stringify({ season: 2027, modelDate: "2026-12-17", model: "test", sources: {}, replacement: {}, players: {} });
      const withValues = (path: string) => (path === "fixtures/models/mlb-values-2027.json" ? values : read(path));
      for (const day of ["2027-02-11", "2027-02-12"]) {
        await runBaseballNews(db, { now: at(`${day}T19:00:00Z`), fetchJsons, notify: async () => undefined, alert: async (p) => void told.push(p), read: withValues, rates: { byFods: RATES, madeAt: "2026-12-11" } });
      }
      expect(told.map((t) => t.title)).toEqual(["Gwinnett: MLB's Opening Day moved", "Gwinnett: the day rates are older than the values"]);
    } finally {
      await h.close();
    }
  });
});
