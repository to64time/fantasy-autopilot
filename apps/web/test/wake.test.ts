/** Approve → executor now, the site's half: the stored token starts the task once; no token or an error is a quiet fallback. */
import { describe, expect, it } from "vitest";
import { leagues, recordIntent, saveWakeup } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { wakeExecutors, wakeLine } from "../lib/wake";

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
    expect(calls[0]).toMatchObject({ auth: "Bearer jwt-a", body: { payload: JSON.stringify({ actionIds: [a] }), options: { payloadType: "application/json", idempotencyKey: `wake-${a}` } } });
    // Taken: a second tap (Slack after ntfy) triggers nothing.
    expect(await wakeExecutors(db, [a], { fetch: fakeFetch })).toEqual({ woken: [], failed: [] });
    expect(calls).toHaveLength(2);
    await close();
  });

  it("says what happens next", () => {
    expect(wakeLine(0, 0)).toBe("");
    expect(wakeLine(1, 1)).toBe(" Saving it now; a push follows when the platform confirms it.");
    expect(wakeLine(1, 0)).toBe(" It runs at the executor's next pass.");
  });
});
