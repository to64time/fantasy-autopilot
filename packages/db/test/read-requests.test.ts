import { describe, expect, it } from "vitest";
import { claimReadRequest, failStuckReads, finishReadRequest, leagues, recentReadRequests, requestRead, saveTaskToken, stalePendingReads, validTaskToken } from "../src/index";
import { openMemoryDb } from "../src/testing";

async function setup() {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values([{ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" }]);
  return h;
}

const t0 = new Date("2026-10-27T20:00:00Z");
const at = (min: number) => new Date(t0.getTime() + min * 60_000);

describe("read requests", () => {
  it("dedupes an open request for the same read, claims once, and closes with the outcome", async () => {
    const { db, close } = await setup();
    const a = await requestRead(db, { leagueId: "hawks", kind: "fantrax-team", target: "n506h542mo1jpstj", by: "kyle:site", now: t0 });
    expect(a.created).toBe(true);
    const again = await requestRead(db, { leagueId: "hawks", kind: "fantrax-team", target: "n506h542mo1jpstj", by: "kyle:site", now: at(1) });
    expect(again).toMatchObject({ created: false, request: { id: a.request.id } });
    // another team, or the salaries, are separate reads
    expect((await requestRead(db, { leagueId: "hawks", kind: "fantrax-team", target: "swa0oyyamo1jpsti", by: "kyle:site", now: at(1) })).created).toBe(true);
    expect((await requestRead(db, { leagueId: "hawks", kind: "fods-cap", by: "kyle:site", now: at(1) })).created).toBe(true);

    expect(await claimReadRequest(db, a.request.id, at(2))).toMatchObject({ status: "running" });
    expect(await claimReadRequest(db, a.request.id, at(2))).toBeUndefined();
    await finishReadRequest(db, a.request.id, { ok: true, note: "Boston Celtics: 15 players", now: at(3) });
    const [latest] = await recentReadRequests(db, "hawks", { kind: "fantrax-team", limit: 1 });
    expect(latest).toMatchObject({ target: "swa0oyyamo1jpsti", status: "pending" });
    const done = (await recentReadRequests(db, "hawks")).find((r) => r.id === a.request.id)!;
    expect(done).toMatchObject({ status: "done", note: "Boston Celtics: 15 players" });
    // once closed, the same read can be asked again
    expect((await requestRead(db, { leagueId: "hawks", kind: "fantrax-team", target: "n506h542mo1jpstj", by: "kyle:site", now: at(4) })).created).toBe(true);
    await close();
  });

  it("taps racing for the same read open one request (audit BUG-053)", async () => {
    const { db, close } = await setup();
    const results = await Promise.all(Array.from({ length: 6 }, () => requestRead(db, { leagueId: "hawks", kind: "fantrax-team", target: "n506h542mo1jpstj", by: "kyle:site", now: t0 })));
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(new Set(results.map((r) => r.request.id)).size).toBe(1);
    expect(await recentReadRequests(db, "hawks")).toHaveLength(1);
    await close();
  });

  it("dedupes for the request's whole life, not ten minutes; a dead one never blocks a new tap (audit BUG-205)", async () => {
    const { db, close } = await setup();
    const a = await requestRead(db, { leagueId: "hawks", kind: "fods-cap", by: "kyle:site", now: t0 });
    // Still waiting for the quarter-hour pass after 11 minutes: the same request, not a second read.
    expect(await requestRead(db, { leagueId: "hawks", kind: "fods-cap", by: "kyle:site", now: at(11) })).toMatchObject({ created: false, request: { id: a.request.id } });
    await claimReadRequest(db, a.request.id, at(12));
    expect(await requestRead(db, { leagueId: "hawks", kind: "fods-cap", by: "kyle:site", now: at(26) })).toMatchObject({ created: false, request: { id: a.request.id, status: "running" } });
    // Running for more than 15 minutes, its task died (failStuckReads' rule): closed, and the tap asks again.
    const b = await requestRead(db, { leagueId: "hawks", kind: "fods-cap", by: "kyle:site", now: at(28) });
    expect(b.created).toBe(true);
    expect((await recentReadRequests(db, "hawks")).find((r) => r.id === a.request.id)).toMatchObject({ status: "failed", note: "the read did not finish (the task stopped); ask again" });
    // A request nobody started in a day is closed too.
    const c = await requestRead(db, { leagueId: "hawks", kind: "fods-cap", by: "kyle:site", now: at(28 + 24 * 60 + 1) });
    expect(c.created).toBe(true);
    expect((await recentReadRequests(db, "hawks")).find((r) => r.id === b.request.id)).toMatchObject({ status: "failed" });
    expect((await recentReadRequests(db, "hawks")).filter((r) => r.status === "pending" || r.status === "running")).toHaveLength(1);
    await close();
  });

  it("an empty target is no target, on the check and on the row (audit BUG-205)", async () => {
    const { db, close } = await setup();
    const a = await requestRead(db, { leagueId: "hawks", kind: "fods-cap", target: "", by: "kyle:site", now: t0 });
    expect(a.request.target).toBeNull();
    expect(await requestRead(db, { leagueId: "hawks", kind: "fods-cap", by: "schedule:hawks-cap", now: at(1) })).toMatchObject({ created: false, request: { id: a.request.id } });
    expect(await requestRead(db, { leagueId: "hawks", kind: "fods-cap", target: "", by: "kyle:site", now: at(2) })).toMatchObject({ created: false, request: { id: a.request.id } });
    await close();
  });

  it("finds requests nobody started and fails ones whose task died", async () => {
    const { db, close } = await setup();
    const a = await requestRead(db, { leagueId: "hawks", kind: "fods-cap", by: "kyle:site", now: t0 });
    expect(await stalePendingReads(db, { now: at(1) })).toEqual([]);
    expect((await stalePendingReads(db, { now: at(3) })).map((r) => r.id)).toEqual([a.request.id]);
    await claimReadRequest(db, a.request.id, at(3));
    expect(await failStuckReads(db, { now: at(10) })).toBe(0);
    expect(await failStuckReads(db, { now: at(20) })).toBe(1);
    expect((await recentReadRequests(db, "hawks"))[0]).toMatchObject({ status: "failed" });
    await close();
  });
});

describe("task tokens", () => {
  it("hands out the newest token while it has time left", async () => {
    const { db, close } = await setup();
    expect(await validTaskToken(db, "hawks-read", { now: t0 })).toBeUndefined();
    await saveTaskToken(db, { taskId: "hawks-read", token: "tok-1", expiresAt: at(30) });
    expect(await validTaskToken(db, "hawks-read", { now: t0 })).toBe("tok-1");
    expect(await validTaskToken(db, "hawks-read", { now: at(29.5) })).toBeUndefined();
    await saveTaskToken(db, { taskId: "hawks-read", token: "tok-2", expiresAt: at(24 * 60) });
    expect(await validTaskToken(db, "hawks-read", { now: at(29.5) })).toBe("tok-2");
    await close();
  });
});
