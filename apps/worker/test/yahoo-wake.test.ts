/** Approve → the Yahoo cloud run now, and the lock check's words about who can save it (audit X-02). */
import { describe, expect, it } from "vitest";
import { leagues, recordIntent, recordSessionCheck, saveExportedSession, takeWakeups, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { cloudCannotAct } from "../src/lib/dispatch";
import { executorOffLine, lockCheckPush } from "../src/lib/lock-check";
import { armYahooWake } from "../src/lib/yahoo-wake";
import { wakeDispatch } from "../src/trigger/yahoo-cloud";

const TZ = "America/Los_Angeles";
const lockAt = new Date("2026-12-27T18:00:00Z"); // Sunday 10:00 AM PST
const t10 = new Date(lockAt.getTime() - 10 * 60_000);
const lastNight = new Date("2026-12-27T03:40:00Z");

async function seed() {
  const { db, close } = await openMemoryDb();
  await db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo" });
  const a = await recordIntent(db, { leagueId: "hypeseason", period: { season: 2026, week: 16 }, type: "set_lineup", payload: { n: 1 }, actor: "planner" });
  return { db, close, id: a.action.id };
}

describe("cloudCannotAct", () => {
  it("names the states only Kyle can clear, and nothing for a usable session or a back-off", () => {
    expect(cloudCannotAct(undefined)).toContain("no Yahoo session is stored");
    expect(cloudCannotAct({ lastCheck: "login-page", lastCheckedAt: lastNight })).toContain("Yahoo asked the cloud browser to sign in");
    expect(cloudCannotAct({ lastCheck: "bad-key", lastCheckedAt: lastNight })).toContain("YAHOO_SESSION_KEY");
    expect(cloudCannotAct({ lastCheck: "ok", lastCheckedAt: lastNight })).toBeUndefined();
    expect(cloudCannotAct({ lastCheck: "browser-unavailable", lastCheckedAt: lastNight })).toBeUndefined();
    expect(cloudCannotAct({ lastCheck: null, lastCheckedAt: null })).toBeUndefined();
  });
});

describe("the lock check with the cloud on (audit X-02)", () => {
  it("says when nothing can save an Approve: the PC off and the cloud's session unusable", () => {
    const cannot = cloudCannotAct({ lastCheck: "login-page", lastCheckedAt: lastNight });
    expect(executorOffLine(lastNight, t10, TZ, { cloud: true, cloudCannot: cannot })).toBe(
      "Nothing can save an Approve right now: your PC loop is off and Yahoo asked the cloud browser to sign in (run export-session on your PC). Set the lineup on Yahoo yourself.",
    );
    // A running PC loop saves it whatever the cloud's state.
    expect(executorOffLine(new Date(t10.getTime() - 4 * 60_000), t10, TZ, { cloud: true, cloudCannot: cannot })).toBe("");
  });

  it("the final check says the cloud's save takes minutes when the PC is off; the earlier check stays quiet", () => {
    expect(executorOffLine(lastNight, t10, TZ, { cloud: true, final: true })).toContain("the cloud browser saves an Approve, which takes a few minutes");
    expect(executorOffLine(lastNight, t10, TZ, { cloud: true })).toBe("");
    const push = lockCheckPush({ kind: "awaiting", actionId: "a1", summary: "Set lineup: A BN→WR", lastPass: lastNight }, { week: 16, lockAt, slot: "BUF@NE", now: t10, tz: TZ, final: true, cloud: true })!;
    expect(push.title).toBe("10 minutes to lock: Still waiting for your Approve: Week 16 lineup");
    expect(push.body).toContain("Your PC loop is off, so the cloud browser saves an Approve");
  });
});

describe("armYahooWake", () => {
  const mint = async () => "jwt";
  const expiresAt = new Date(Date.now() + 3_600_000);

  it("arms the cloud task only when the cloud saves moves and its session is usable", async () => {
    const { db, close, id } = await seed();
    expect(await armYahooWake(db, { actionIds: [id], expiresAt, setting: "read", mint })).toEqual([]);
    expect(await armYahooWake(db, { actionIds: [id], expiresAt, setting: "run", mint })).toEqual([]); // no session stored
    await saveExportedSession(db, { platform: "yahoo", sealed: "sealed" });
    expect(await armYahooWake(db, { actionIds: [id], expiresAt, setting: "run", mint })).toEqual([id]);
    expect(await takeWakeups(db, [id])).toEqual([{ actionId: id, taskId: "yahoo-execute-now", token: "jwt" }]);
    await close();
  });

  it("arms nothing once Yahoo has asked the cloud browser to sign in", async () => {
    const { db, close, id } = await seed();
    const now = new Date();
    await saveExportedSession(db, { platform: "yahoo", sealed: "sealed", now });
    await recordSessionCheck(db, { platform: "yahoo", check: "login-page", exportedAt: now });
    expect(await armYahooWake(db, { actionIds: [id], expiresAt, setting: "run", mint })).toEqual([]);
    expect(await takeWakeups(db, [id])).toEqual([]);
    await close();
  });
});

describe("wakeDispatch", () => {
  it("starts a run for the league of an approved move, under the dispatcher's rule", async () => {
    const { db, close, id } = await seed();
    await saveExportedSession(db, { platform: "yahoo", sealed: "sealed" });
    // Not approved yet: nothing waits on Yahoo.
    expect((await wakeDispatch(db, [id], { setting: "run" })).start).toEqual([]);
    await transition(db, { actionId: id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
    await transition(db, { actionId: id, from: "awaiting_approval", to: "submitted", actor: "kyle" });
    expect(await wakeDispatch(db, [id], { setting: "run" })).toEqual({ start: ["hypeseason"], skipped: {} });
    expect((await wakeDispatch(db, [id], { setting: "read" })).start).toEqual([]);
    expect((await wakeDispatch(db, [], { setting: "run" })).start).toEqual([]);
    await close();
  });
});
