/**
 * The site's snapshot reads when the newest snapshot is a failed read (audit BUG-162): the Hawks' page falls back to the
 * newest ESPN live list that has rows, and says the newest read failed.
 */
import { describe, expect, it, vi } from "vitest";
import { leagues, snapshots } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";

const holder = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({ db: () => holder.db }));
const { freshness, latestSnapshot, latestSnapshotField, latestSnapshotFields, latestSnapshotWithList, todo } = await import("../lib/data");
const { liveInjuryList } = await import("../lib/today");

describe("the newest snapshot with a list", () => {
  it("skips failed reads that stored an error and no rows", async () => {
    const h = await openMemoryDb();
    holder.db = h.db;
    try {
      await h.db.insert(leagues).values({ id: "hawks", name: "Atlanta Hawks", sport: "nba", platform: "fantrax", platformLeagueId: "L", platformTeamId: "T", settings: {} });
      const snap = (id: string, at: string, payload: unknown) => ({ id, leagueId: "hawks", source: "espn", kind: "nba-injuries-live", periodKey: at.slice(0, 10), fetchedAt: new Date(at), sha256: id, payload });
      await h.db.insert(snapshots).values([
        snap("good", "2026-11-18T17:00:00Z", { fetchedAt: "2026-11-18T17:00:00Z", players: 1, rows: [{ name: "Achiuwa", athleteId: "1", status: "Out" }] }),
        snap("bad", "2026-11-19T17:00:00Z", { fetchedAt: "2026-11-19T17:00:00Z", error: "HTTP 403" }),
        snap("odd", "2026-11-19T23:00:00Z", { fetchedAt: "2026-11-19T23:00:00Z", error: "unrecognized answer", raw: "{\"rows\":1}" }),
      ]);
      const newest = await latestSnapshot<unknown>("hawks", "nba-injuries-live");
      expect(liveInjuryList(newest!.payload).error).toBe("unrecognized answer");
      const lastGood = await latestSnapshotWithList<unknown>("hawks", "nba-injuries-live", "rows");
      expect(lastGood?.fetchedAt.toISOString()).toBe("2026-11-18T17:00:00.000Z");
      expect(liveInjuryList(lastGood!.payload).rows.map((r) => r.name)).toEqual(["Achiuwa"]);
      expect(await latestSnapshotWithList("hawks", "nba-injuries-live", "nothing")).toBeUndefined();
    } finally {
      await h.close();
    }
  });
});

describe("one field of the newest snapshot", () => {
  it("reads the talk's offers without its posts, and nothing for a field it does not have", async () => {
    const h = await openMemoryDb();
    holder.db = h.db;
    try {
      await h.db.insert(leagues).values({ id: "hawks", name: "Atlanta Hawks", sport: "nba", platform: "fantrax", platformLeagueId: "L", platformTeamId: "T", settings: {} });
      const talk = (id: string, at: string, payload: unknown) => ({ id, leagueId: "hawks", source: "slack", kind: "hawks-league-talk", periodKey: at.slice(0, 10), fetchedAt: new Date(at), sha256: id, payload });
      await h.db.insert(snapshots).values([talk("old", "2026-11-24T18:00:00Z", { posts: [{ id: "a" }], offers: [{ id: "x" }] }), talk("new", "2026-11-25T18:00:00Z", { posts: [{ id: "a" }, { id: "b" }], offers: [{ id: "y" }] })]);
      const r = await latestSnapshotField<Array<{ id: string }>>("hawks", "hawks-league-talk", "offers");
      expect(r?.value).toEqual([{ id: "y" }]);
      expect(r?.fetchedAt.toISOString()).toBe("2026-11-25T18:00:00.000Z");
      expect((await latestSnapshotField("hawks", "hawks-league-talk", "missing"))?.value).toBeUndefined();
      expect(await latestSnapshotField("hawks", "nothing-here", "offers")).toBeUndefined();
      await expect(latestSnapshotField("hawks", "hawks-league-talk", "x'; drop")).rejects.toThrow(/not a field name/);
    } finally {
      await h.close();
    }
  });
});

describe("several fields of the newest snapshot, and the to-do read once (audit, Dec 1 2026)", () => {
  it("picks the fields in the database, leaves nested nulls alone, and leaves out a field the snapshot lacks", async () => {
    const h = await openMemoryDb();
    holder.db = h.db;
    try {
      await h.db.insert(leagues).values({ id: "hawks", name: "Atlanta Hawks", sport: "nba", platform: "fantrax", platformLeagueId: "L", platformTeamId: "T", settings: {} });
      const payload = { map: [{ teamId: "a", timeline: "contender", note: null }], standings: [{ name: "A", wins: 3, losses: 1 }], values: { a: { players: new Array(50).fill({ id: "p" }) } } };
      await h.db.insert(snapshots).values({ id: "m1", leagueId: "hawks", source: "fantrax", kind: "hawks-league", periodKey: "2026-12-01", fetchedAt: new Date("2026-12-01T07:39:00Z"), sha256: "m1", payload });
      const r = await latestSnapshotFields<typeof payload & { picksCheck?: unknown }, "map" | "standings" | "picksCheck">("hawks", "hawks-league", ["map", "standings", "picksCheck"]);
      expect(r?.fetchedAt.toISOString()).toBe("2026-12-01T07:39:00.000Z");
      expect(r?.payload).toEqual({ map: payload.map, standings: payload.standings });
      expect("values" in (r!.payload as object)).toBe(false);
      expect(await latestSnapshotFields("hawks", "nothing", ["map"] as never)).toBeUndefined();
      await expect(latestSnapshotFields("hawks", "hawks-league", ["map'; drop table snapshots; --"] as never)).rejects.toThrow(/not a field name/);
    } finally {
      await h.close();
    }
  });

  it("a league's to-do is its own items and the all-league exceptions, from the one read", async () => {
    const h = await openMemoryDb();
    holder.db = h.db;
    try {
      const { exceptions } = await import("@fa/db");
      await h.db.insert(leagues).values([
        { id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo", settings: {} },
        { id: "hawks", name: "Atlanta Hawks", sport: "nba", platform: "fantrax", settings: {} },
      ]);
      await h.db.insert(exceptions).values([
        { id: "e1", leagueId: "hawks", kind: "unverified-write", message: "hawks one", status: "open" },
        { id: "e2", leagueId: "hypeseason", kind: "login-challenge", message: "yahoo one", status: "open" },
        { id: "e3", leagueId: null, kind: "job-missed", message: "everyone's", status: "open", blocks: false },
      ]);
      const titles = (t: Awaited<ReturnType<typeof todo>>) => [...t.needsYou, ...t.fyi].map((i) => i.leagueId).sort();
      expect(titles(await todo())).toEqual(["hawks", "hypeseason", null].sort());
      expect(titles(await todo("hawks"))).toEqual(["hawks", null].sort());
      expect(titles(await todo("hypeseason"))).toEqual(["hypeseason", null].sort());
    } finally {
      await h.close();
    }
  });
});

describe("the freshness strip's reads (audit P-09, B-33)", () => {
  it("takes the newest row of each league's kinds, the baseball desk's read (stored with no league) for an mlb league", async () => {
    const h = await openMemoryDb();
    holder.db = h.db;
    try {
      await h.db.insert(leagues).values([
        { id: "hawks", name: "Atlanta Hawks", sport: "nba", platform: "fantrax", platformLeagueId: "L", platformTeamId: "T", settings: {} },
        { id: "gwinnett", name: "Gwinnett Stripers", sport: "mlb", platform: "fods", platformLeagueId: "A", platformTeamId: "G", settings: {} },
      ]);
      const snap = (id: string, leagueId: string | null, kind: string, at: string) => ({ id, leagueId, source: "worker", kind, periodKey: at.slice(0, 10), fetchedAt: new Date(at), sha256: id, payload: {} });
      await h.db.insert(snapshots).values([
        snap("p1", "hawks", "hawks-plan", "2026-12-16T17:00:00Z"),
        snap("p2", "hawks", "hawks-plan", "2026-12-17T17:00:00Z"),
        snap("r1", "hawks", "fantrax-roster", "2026-12-17T16:55:00Z"),
        snap("d1", null, "baseball-desk-read", "2026-12-16T16:20:00Z"),
        snap("d2", null, "baseball-desk-read", "2026-12-17T16:20:00Z"),
      ]);
      const now = new Date("2026-12-17T18:00:00Z");
      const chips = await freshness(undefined, now);
      expect(chips.map((c) => [c.key, c.tone, c.text])).toEqual([
        ["plan:hawks", "ok", "Atlanta Hawks plan Thu 9:00 AM"],
        ["desk:gwinnett", "ok", "Gwinnett Stripers desk read Thu 8:20 AM"],
      ]);
      expect(chips[0]!.title).toMatch(/^Roster last read from fantrax 1 h ago/);
      // One league's strip reads only that league.
      expect((await freshness("gwinnett", now)).map((c) => c.key)).toEqual(["desk:gwinnett"]);
    } finally {
      await h.close();
    }
  });
});
