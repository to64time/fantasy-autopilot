/** Approve → executor now, the site's half: the stored token starts the task once; no token or an error is a quiet fallback. */
import { describe, expect, it } from "vitest";
import { executorLeases, leagues, recordIntent, saveWakeup } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { staleExecutorLine, wakeExecutors, wakeLine } from "../lib/wake";

describe("wakeExecutors", () => {
  it("triggers each approved move's task with its own token, once; moves without a token and failed calls fall back", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" });
    const ids: string[] = [];
    for (const n of [1, 2, 3]) ids.push((await recordIntent(db, { leagueId: "hawks", period: { season: 2027, date: "2026-10-24" }, type: "set_lineup", payload: { n }, actor: "planner:hawks" })).action.id);
    const [a, b, c] = ids as [string, string, string];
    const later = new Date(Date.now() + 3_600_000);
    await saveWakeup(db, { actionId: a, taskId: "hawks-execute-now", token: "jwt-a", expiresAt: later });
    await saveWakeup(db, { actionId: b, taskId: "hawks-execute-now", token: "jwt-b", expiresAt: later });
    const calls: Array<{ url: string; auth: string | null; body: unknown }> = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      const headers = new Headers(init.headers);
      calls.push({ url, auth: headers.get("authorization"), body: JSON.parse(String(init.body)) });
      return new Response("{}", { status: headers.get("authorization") === "Bearer jwt-b" ? 401 : 200 });
    }) as unknown as typeof fetch;
    const r = await wakeExecutors(db, [a, b, c], { fetch: fakeFetch, apiUrl: "https://api.example/" });
    expect(r).toEqual({ woken: [a], failed: [b] });
    expect(calls.map((x) => x.url)).toEqual(["https://api.example/api/v1/tasks/hawks-execute-now/trigger", "https://api.example/api/v1/tasks/hawks-execute-now/trigger"]);
    expect(calls[0]).toMatchObject({ auth: "Bearer jwt-a", body: { payload: JSON.stringify({ actionIds: [a] }), options: { payloadType: "application/json", idempotencyKey: `wake-${a}`, priority: 3_600 } } });
    // Taken: a second tap (Slack after ntfy) triggers nothing.
    expect(await wakeExecutors(db, [a], { fetch: fakeFetch })).toEqual({ woken: [], failed: [] });
    expect(calls).toHaveLength(2);
    await close();
  });

  it("sends the wakes together: six slow ones take one wait, not six (audit R-20)", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" });
    const ids: string[] = [];
    for (const n of [1, 2, 3, 4, 5, 6]) {
      const id = (await recordIntent(db, { leagueId: "hawks", period: { season: 2027, date: "2026-10-24" }, type: "set_lineup", payload: { n }, actor: "planner:hawks" })).action.id;
      await saveWakeup(db, { actionId: id, taskId: "hawks-execute-now", token: `jwt-${n}`, expiresAt: new Date(Date.now() + 3_600_000) });
      ids.push(id);
    }
    let open = 0;
    let most = 0;
    const slowFetch = (async () => {
      most = Math.max(most, ++open);
      await new Promise((r) => setTimeout(r, 20));
      open--;
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    const r = await wakeExecutors(db, ids, { fetch: slowFetch, apiUrl: "https://api.example/" });
    expect(r.woken.sort()).toEqual([...ids].sort());
    expect(most).toBe(6);
    await close();
  });

  it("says what happens next", () => {
    expect(wakeLine(0, 0)).toBe("");
    expect(wakeLine(1, 1)).toBe(" Saving it now; a push follows when the platform confirms it.");
    expect(wakeLine(1, 0)).toBe(" It runs at the executor's next pass.");
  });
});

describe("staleExecutorLine (Kyle, Nov 22 2026: \"Warn me right away\")", () => {
  // Sun Nov 22, 9:30:25 AM PST: Kyle's Approve; the PC loop's last pass Sat Nov 21, 7:40 PM PST.
  const approveAt = new Date("2026-11-22T17:30:25Z");
  const lastNight = new Date("2026-11-22T03:40:00Z");

  async function setup(lease?: { holder: string; lastPassAt: Date }) {
    const h = await openMemoryDb();
    await h.db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo" });
    const id = (await recordIntent(h.db, { leagueId: "hypeseason", period: { season: 2026, week: 11 }, type: "set_lineup", payload: { n: 1 }, actor: "planner" })).action.id;
    if (lease) await h.db.insert(executorLeases).values({ leagueId: "hypeseason", holder: lease.holder, acquiredAt: lease.lastPassAt, expiresAt: new Date(0), lastPassAt: lease.lastPassAt });
    return { ...h, id };
  }

  it("this morning: the loop off since last night, so the Approve answer says so", async () => {
    const { db, close, id } = await setup({ holder: "pc:DESKTOP-L652VNE:43452", lastPassAt: lastNight });
    expect(await staleExecutorLine(db, [id], [], approveAt)).toBe(" But your PC loop last ran 14 hours ago (Nov 21, 7:40 PM PST): nothing saves it until the loop runs again. Start it on your PC, or make the move yourself.");
    await close();
  });

  it("a loop that ran in the last 20 minutes, a woken move, or a cloud executor: nothing added", async () => {
    const running = await setup({ holder: "pc:DESKTOP-L652VNE:45208", lastPassAt: new Date(approveAt.getTime() - 4 * 60_000) });
    expect(await staleExecutorLine(running.db, [running.id], [], approveAt)).toBe("");
    expect(await staleExecutorLine(running.db, [running.id], [running.id], approveAt)).toBe("");
    await running.close();
    const cloud = await setup({ holder: "cloud:yahoo-cloud:run_abc", lastPassAt: lastNight });
    expect(await staleExecutorLine(cloud.db, [cloud.id], [], approveAt)).toBe("");
    await cloud.close();
  });

  it("a Hawks move (Fantrax: its executor runs on Trigger.dev, no lease) never gets the PC loop's line (audit BUG-199)", async () => {
    const { db, close, id } = await setup();
    await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" });
    const hawks = (await recordIntent(db, { leagueId: "hawks", period: { season: 2027, date: "2026-11-22" }, type: "set_lineup", payload: { n: 1 }, actor: "planner:hawks" })).action.id;
    // Its wake failed (no token, or Trigger.dev refused it): it waits for the quarter-hour hawks-execute pass.
    expect(await staleExecutorLine(db, [hawks], [], approveAt)).toBe("");
    // A tap that approved both: only HypeSeason's half is about the PC loop.
    expect(await staleExecutorLine(db, [hawks, id], [], approveAt)).toBe(" No executor pass is on record: nothing saves it until the PC loop runs. Start it, or make the move yourself.");
    await close();
  });

  it("no executor ever ran: says so", async () => {
    const { db, close, id } = await setup();
    expect(await staleExecutorLine(db, [id], [], approveAt)).toBe(" No executor pass is on record: nothing saves it until the PC loop runs. Start it, or make the move yourself.");
    expect(await staleExecutorLine(db, [], [], approveAt)).toBe("");
    await close();
  });
});
