/** The nightly prune (Kyle, Dec 2 2026: "Rebuilt copies only"): only the listed kinds, only past their days, never the newest. */
import { describe, expect, it } from "vitest";
import { leagues, snapshots } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { PRUNE_KEEP_DAYS, pruneSnapshots } from "../src/lib/prune";

const now = new Date("2026-12-02T08:00:00Z");
const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000);

describe("pruneSnapshots", () => {
  it("deletes old copies of the rebuilt kinds, keeps the newest of each and every other kind", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values([{ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" }, { id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo" }]);
    const row = (id: string, kind: string, age: number, leagueId = "hawks") => ({ id, leagueId, source: "test", kind, fetchedAt: daysAgo(age), sha256: id, payload: {} });
    await db.insert(snapshots).values([
      row("talk-old", "hawks-league-talk", 8), row("talk-edge", "hawks-league-talk", 6), row("talk-new", "hawks-league-talk", 0),
      row("board-old", "hawks-contracts", 31), row("board-new", "hawks-contracts", 1),
      // The only copy of a kind stays, however old.
      row("fa-only", "hawks-free-agents", 90),
      // Never pruned: raw reads, plans, the league map, another league's rows.
      row("roster-old", "fantrax-roster", 200), row("map-old", "hawks-league", 200), row("plan-old", "hawks-plan", 200), row("inj-old", "nba-injuries-live", 200), row("slack-old", "slack-messages", 200),
      row("other-league", "hawks-league-talk", 50, "hypeseason"),
    ]);
    expect(await pruneSnapshots(db, "hawks", now)).toEqual({ "hawks-league-talk": 1, "hawks-contracts": 1 });
    const left = (await db.select({ id: snapshots.id }).from(snapshots)).map((r) => r.id).sort();
    expect(left).toEqual(["board-new", "fa-only", "inj-old", "map-old", "other-league", "plan-old", "roster-old", "slack-old", "talk-edge", "talk-new"].sort());
    // A second pass has nothing to do.
    expect(await pruneSnapshots(db, "hawks", now)).toEqual({});
    // The list is the decision: nothing raw is on it.
    expect(Object.keys(PRUNE_KEEP_DAYS).sort()).toEqual(["hawks-brainstorm", "hawks-contracts", "hawks-free-agents", "hawks-league-contracts", "hawks-league-talk", "hawks-offseason", "hawks-refresh", "hawks-tank"]);
    await close();
  });

  it("deletes the site's tap trail after 30 days (no league)", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values([{ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" }]);
    const tap = (id: string, age: number) => ({ id, leagueId: null, source: "web", kind: "site-tap", fetchedAt: daysAgo(age), sha256: id, payload: {} });
    await db.insert(snapshots).values([tap("tap-old", 31), tap("tap-new", 29)]);
    expect(await pruneSnapshots(db, "hawks", now)).toEqual({ "site-tap": 1 });
    expect((await db.select({ id: snapshots.id }).from(snapshots)).map((r) => r.id)).toEqual(["tap-new"]);
    await close();
  });
});
