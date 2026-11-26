/**
 * The site's snapshot reads when the newest snapshot is a failed read (audit BUG-162): the Hawks' page falls back to the
 * newest ESPN live list that has rows, and says the newest read failed.
 */
import { describe, expect, it, vi } from "vitest";
import { leagues, snapshots } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";

const holder = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({ db: () => holder.db }));
const { latestSnapshot, latestSnapshotField, latestSnapshotWithList } = await import("../lib/data");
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
