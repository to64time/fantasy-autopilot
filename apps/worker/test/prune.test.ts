/** The nightly prune (Kyle, Dec 2 2026: "Rebuilt copies only"): only the listed kinds, only past their days, never the newest. */
import { describe, expect, it } from "vitest";
import { leagues, snapshots } from "@fa/db";
import { insertActions, openMemoryDb } from "@fa/db/testing";
import { executorWakeups, readRequests } from "@fa/db";
import { DEFAULT_KEEP_DAYS, PRUNE_KEEP_DAYS, SNAPSHOT_KEEP, pruneKinds, pruneSnapshots } from "../src/lib/prune";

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
    // The list is the decision: nothing raw is on it (the schedule's and rosters' copies are the lineup run's stand-ins,
    // audit R-08: read only when a download fails, and then the newest, which always stays).
    expect(Object.keys(PRUNE_KEEP_DAYS).sort()).toEqual(["hawks-brainstorm", "hawks-contracts", "hawks-free-agents", "hawks-gleague-plan", "hawks-gleague-pushed", "hawks-league-contracts", "hawks-league-talk", "hawks-offseason", "hawks-pickups-plan", "hawks-refresh", "hawks-scouting", "hawks-tank", "nba-rosters-copy", "nba-schedule-copy"]);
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

  it("one table for every kind: the baseball copies, the heartbeats and the hourly plans go, the archives and raw reads never (audit P-03, P-04, P-05)", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values([{ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" }, { id: "gwinnett", name: "Gwinnett", sport: "mlb", platform: "fods" }]);
    const row = (id: string, kind: string, age: number, leagueId: string | null = "hawks", source = "test") => ({ id, leagueId, source, kind, fetchedAt: daysAgo(age), sha256: id, payload: {} });
    await db.insert(snapshots).values([
      // Hourly Hawks copies.
      row("gl-old", "hawks-gleague-plan", 15), row("gl-new", "hawks-gleague-plan", 0), row("glp-old", "hawks-gleague-pushed", 20), row("glp-new", "hawks-gleague-pushed", 1),
      row("pick-old", "hawks-pickups-plan", 46), row("pick-mid", "hawks-pickups-plan", 44), row("pick-new", "hawks-pickups-plan", 0),
      row("held-old", "held-pushed", 15), row("held-new", "held-pushed", 0), row("held-nfl-only", "held-pushed", 40, "gwinnett"),
      row("page-old", "fods-page", 46, "hawks", "fods"), row("page-new", "fods-page", 2, "hawks", "fods"),
      // Heartbeats: the newest of each task stays, whatever its age.
      row("hb-desk-old", "job-heartbeat", 20, null, "worker:baseball-desk"), row("hb-desk-new", "job-heartbeat", 1, null, "worker:baseball-desk"),
      row("hb-moves-last", "job-heartbeat", 60, null, "worker:baseball-moves"), row("hb-daily-old", "job-heartbeat", 15, "hawks", "worker:hawks-daily"), row("hb-daily-new", "job-heartbeat", 0, "hawks", "worker:hawks-daily"),
      // The baseball copies: no league, or Gwinnett's.
      row("dig-old", "baseball-slack-digest", 8, null), row("dig-new", "baseball-slack-digest", 0, null),
      row("win-old", "baseball-slack-window", 3, null), row("win-new", "baseball-slack-window", 1, null),
      row("news-old", "baseball-news", 46, null), row("news-new", "baseball-news", 0, null),
      row("riv-old", "baseball-rivals", 46, null), row("riv-new", "baseball-rivals", 0, null),
      row("dl-old", "baseball-deadline", 46, null), row("dl-new", "baseball-deadline", 0, null),
      row("mv-old", "baseball-moves-plan", 46, "gwinnett"), row("mv-new", "baseball-moves-plan", 0, "gwinnett"),
      row("pit-old", "gwinnett-pitching", 46, "gwinnett"), row("pit-new", "gwinnett-pitching", 0, "gwinnett"),
      row("desk-old", "baseball-desk-read", 46, null), row("desk-new", "baseball-desk-read", 0, null),
      // Never: the archives, the raw reads, the league map, the plans and grades, the finish odds' history.
      row("bslack-old", "baseball-slack-messages", 300, null), row("slack-old", "slack-messages", 300), row("roster-old", "fantrax-roster", 300), row("map-old", "hawks-league", 300),
      row("lineup-old", "gwinnett-lineup", 300, "gwinnett"), row("plan-old", "hawks-plan", 300), row("grade-old", "hawks-grade", 300), row("odds-old", "hawks-finish-odds", 300),
      row("rosters-old", "baseball-league-rosters", 10, null),
    ]);
    const gone = await pruneSnapshots(db, "hawks", now);
    expect(gone).toEqual({ "hawks-gleague-plan": 1, "hawks-gleague-pushed": 1, "hawks-pickups-plan": 1, "held-pushed": 1, "fods-page": 1, "job-heartbeat": 2, "baseball-slack-digest": 1, "baseball-slack-window": 1, "baseball-news": 1, "baseball-rivals": 1, "baseball-deadline": 1, "baseball-moves-plan": 1, "gwinnett-pitching": 1, "baseball-desk-read": 1 });
    const left = new Set((await db.select({ id: snapshots.id }).from(snapshots)).map((r) => r.id));
    for (const id of ["gl-old", "glp-old", "pick-old", "held-old", "page-old", "hb-desk-old", "hb-daily-old", "dig-old", "win-old", "news-old", "riv-old", "dl-old", "mv-old", "pit-old", "desk-old"]) expect(left.has(id), id).toBe(false);
    for (const id of ["pick-mid", "held-nfl-only", "hb-moves-last", "hb-desk-new", "win-new", "bslack-old", "slack-old", "roster-old", "map-old", "lineup-old", "plan-old", "grade-old", "odds-old", "rosters-old"]) expect(left.has(id), id).toBe(true);
    expect(await pruneSnapshots(db, "hawks", now)).toEqual({});
    // The desk's own prune is the same table.
    await db.insert(snapshots).values([row("desk2-old", "baseball-desk", 50, null), row("desk2-new", "baseball-desk", 0, null)]);
    expect(await pruneKinds(db, ["baseball-desk", "baseball-desk-read", "baseball-league-rosters"], now)).toEqual({ "baseball-desk": 1 });
    // The decision in one place: nothing raw, no archive, no map, no graded plan is on the table; the default is the desk's 45.
    const kinds = SNAPSHOT_KEEP.map((r) => r.kind);
    for (const never of ["slack-messages", "baseball-slack-messages", "fantrax-roster", "hawks-league", "hawks-plan", "plan", "hawks-grade", "grade", "gwinnett-lineup", "hawks-finish-odds", "nba-injuries-live", "fods-my-team"]) expect(kinds, never).not.toContain(never);
    expect(new Set(kinds).size).toBe(kinds.length);
    expect(DEFAULT_KEEP_DAYS).toBe(45);
    await close();
  });

  it("clears used and expired wake-up tokens and finished read requests after 30 days, never the newest read of a kind", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values([{ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" }]);
    const act = (id: string) => ({ id, leagueId: "hawks", type: "set_lineup" as const, status: "confirmed" as const, periodKey: `2026-${id}`, idempotencyKey: id, payload: {} });
    await insertActions(db, [act("a1"), act("a2"), act("a3")] as never);
    await db.insert(executorWakeups).values([
      { actionId: "a1", taskId: "t", token: "x", expiresAt: daysAgo(39), usedAt: daysAgo(40), createdAt: daysAgo(41) },
      { actionId: "a2", taskId: "t", token: "x", expiresAt: daysAgo(35), usedAt: null, createdAt: daysAgo(36) },
      { actionId: "a3", taskId: "t", token: "x", expiresAt: new Date(now.getTime() + 3_600_000), usedAt: null, createdAt: daysAgo(1) },
    ]);
    const req = (id: string, kind: string, age: number, status = "done", target: string | null = null) => ({ id, leagueId: "hawks", kind, target, status, requestedBy: "kyle", requestedAt: daysAgo(age), finishedAt: status === "pending" ? null : daysAgo(age) });
    await db.insert(readRequests).values([req("r-old", "fods-cap", 60), req("r-mid", "fods-cap", 40), req("r-new", "fods-cap", 2), req("r-only", "fantrax-team", 90, "failed", "team1"), req("r-pending", "fods-page", 90, "pending", "/x")]);
    expect(await pruneSnapshots(db, "hawks", now)).toEqual({ executor_wakeups: 2, read_requests: 2 });
    expect((await db.select({ id: executorWakeups.actionId }).from(executorWakeups)).map((r) => r.id)).toEqual(["a3"]);
    expect((await db.select({ id: readRequests.id }).from(readRequests)).map((r) => r.id).sort()).toEqual(["r-new", "r-only", "r-pending"]);
    await close();
  });
});
