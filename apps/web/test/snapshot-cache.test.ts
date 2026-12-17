/**
 * The site's snapshot payload cache (audit O-01): the newest-snapshot reads ask which row is newest every time and
 * download a payload only when this server process does not hold that row; a newer snapshot is seen at once; each
 * caller gets its own object; the cache keeps to its size rules.
 */
import { describe, expect, it, vi } from "vitest";
import { leagues, snapshots } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { PayloadCache, payloadCacheFor } from "../lib/snapshot-cache";

const holder = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({ db: () => holder.db }));
const { latestSnapshot, latestSnapshotWithList, latestTeamSnapshot } = await import("../lib/data");
const { latestHawksPlan } = await import("../lib/hawks");

const snap = (id: string, kind: string, at: string, payload: unknown) => ({ id, leagueId: "hawks", source: "test", kind, periodKey: at.slice(0, 10), fetchedAt: new Date(at), sha256: id, payload });

describe("the payload cache", () => {
  it("keeps a group's newest two rows and the whole cache under its size, least recently used first out", () => {
    const c = new PayloadCache({ maxChars: 10, maxEntryChars: 6, perGroup: 2 });
    c.set("a1", "aaa", "a");
    c.set("a2", "aaa", "a");
    c.set("a3", "aaa", "a");
    expect([c.get("a1"), c.get("a2"), c.get("a3")]).toEqual([undefined, "aaa", "aaa"]);
    // Over one payload's limit: not kept, and nothing else is pushed out for it.
    c.set("big", "1234567", "b");
    expect(c.get("big")).toBeUndefined();
    expect(c.size).toEqual({ entries: 2, chars: 6 });
    // a2 was used before a3, so it goes first when the whole cache is over its size.
    c.set("b1", "bbbbb", "b");
    expect([c.get("a2"), c.get("a3"), c.get("b1")]).toEqual([undefined, "aaa", "bbbbb"]);
    expect(c.size).toEqual({ entries: 2, chars: 8 });
    // The same id again replaces its text and its size.
    c.set("b1", "bb", "b");
    expect(c.size).toEqual({ entries: 2, chars: 5 });
    expect(c.hits).toBe(4);
    expect(c.misses).toBe(3);
  });
});

describe("the newest snapshot through the cache", () => {
  it("downloads a payload once, sees a newer snapshot at once, and hands each caller its own object", async () => {
    const queries: string[] = [];
    const h = await openMemoryDb({ onQuery: (q) => void queries.push(q) });
    holder.db = h.db;
    const payloadReads = () => queries.filter((q) => /"payload"::text/.test(q)).length;
    try {
      await h.db.insert(leagues).values({ id: "hawks", name: "Atlanta Hawks", sport: "nba", platform: "fantrax", platformLeagueId: "L", platformTeamId: "T", settings: {} });
      expect(await latestSnapshot("hawks", "hawks-league")).toBeUndefined();
      await h.db.insert(snapshots).values(snap("map-1", "hawks-league", "2026-12-16T10:00:00Z", { generatedAt: "one", teams: [3, 1, 2] }));
      const first = await latestSnapshot<{ generatedAt: string; teams: number[] }>("hawks", "hawks-league");
      expect(first).toEqual({ payload: { generatedAt: "one", teams: [3, 1, 2] }, fetchedAt: new Date("2026-12-16T10:00:00Z"), periodKey: "2026-12-16" });
      expect(payloadReads()).toBe(1);
      // A page that sorts what it was given does not change what the next request reads.
      first!.payload.teams.sort();
      first!.payload.generatedAt = "edited";
      const again = await latestSnapshot<{ generatedAt: string; teams: number[] }>("hawks", "hawks-league");
      expect(again!.payload).toEqual({ generatedAt: "one", teams: [3, 1, 2] });
      expect(payloadReads()).toBe(1);
      expect(payloadCacheFor(h.db as object).hits).toBe(1);
      // The newest row is asked for every time, by id and times only: a new snapshot is shown on the next read.
      await h.db.insert(snapshots).values(snap("map-2", "hawks-league", "2026-12-17T10:00:00Z", { generatedAt: "two", teams: [] }));
      expect((await latestSnapshot<{ generatedAt: string }>("hawks", "hawks-league"))!.payload.generatedAt).toBe("two");
      expect(payloadReads()).toBe(2);
      // Another kind or league never reads this kind's rows.
      expect(await latestSnapshot("hawks", "hawks-plan")).toBeUndefined();
      expect(await latestSnapshot("other", "hawks-league")).toBeUndefined();
      // Strings, numbers and nested values come back as the database holds them.
      await h.db.insert(snapshots).values(snap("odd", "odd", "2026-12-17T11:00:00Z", { text: "é \"quoted\" \\ back", n: 1.5, deep: { list: [null, true] } }));
      expect((await latestSnapshot("hawks", "odd"))!.payload).toEqual({ text: "é \"quoted\" \\ back", n: 1.5, deep: { list: [null, true] } });
    } finally {
      await h.close();
    }
  });

  it("the list, team and Hawks plan reads go through it too", async () => {
    const queries: string[] = [];
    const h = await openMemoryDb({ onQuery: (q) => void queries.push(q) });
    holder.db = h.db;
    const payloadReads = () => queries.filter((q) => /"payload"::text/.test(q)).length;
    try {
      await h.db.insert(leagues).values({ id: "hawks", name: "Atlanta Hawks", sport: "nba", platform: "fantrax", platformLeagueId: "L", platformTeamId: "T", settings: {} });
      await h.db.insert(snapshots).values([
        snap("good", "nba-injuries-live", "2026-12-16T17:00:00Z", { rows: [{ name: "Achiuwa" }] }),
        snap("bad", "nba-injuries-live", "2026-12-17T17:00:00Z", { error: "HTTP 403" }),
        snap("tv-a", "hawks-team-values", "2026-12-16T17:00:00Z", { teamId: "a", v: 1 }),
        snap("tv-b", "hawks-team-values", "2026-12-17T17:00:00Z", { teamId: "b", v: 2 }),
        snap("plan", "hawks-plan", "2026-12-17T17:00:00Z", { date: "2026-12-17", model: "m" }),
      ]);
      for (let i = 0; i < 2; i++) {
        expect((await latestSnapshotWithList<{ rows: unknown[] }>("hawks", "nba-injuries-live", "rows"))!.payload.rows).toHaveLength(1);
        expect((await latestTeamSnapshot<{ v: number }>("hawks", "hawks-team-values", "a"))!.payload.v).toBe(1);
        expect((await latestTeamSnapshot<{ v: number }>("hawks", "hawks-team-values", "b"))!.payload.v).toBe(2);
        expect((await latestHawksPlan("hawks"))!.plan).toMatchObject({ date: "2026-12-17", model: "m" });
      }
      expect(payloadReads()).toBe(4);
      expect(await latestTeamSnapshot("hawks", "hawks-team-values", "c")).toBeUndefined();
    } finally {
      await h.close();
    }
  });
});
