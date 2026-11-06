/** Approve → executor now: the alert's wake token (lib/wake.ts) and the push after a run (hawks-execute.ts). */
import { describe, expect, it } from "vitest";
import { leagues, recordIntent, takeWakeups } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { armWakeup } from "../src/lib/wake";
import { HAWKS_EXECUTE_NOW } from "../src/trigger/hawks-daily";
import { outcomePushes } from "../src/trigger/hawks-execute";

describe("armWakeup", () => {
  it("stores a token for the executor task until the approval expires; a mint that fails stores nothing and does not throw", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" });
    const a = await recordIntent(db, { leagueId: "hawks", period: { season: 2027, date: "2026-10-24" }, type: "set_lineup", payload: { n: 1 }, actor: "planner:hawks" });
    const b = await recordIntent(db, { leagueId: "hawks", period: { season: 2027, date: "2026-10-24" }, type: "set_lineup", payload: { n: 2 }, actor: "planner:hawks" });
    const expiresAt = new Date("2026-10-24T23:00:00Z");
    const minted: Array<[string, Date]> = [];
    expect(await armWakeup(db, { actionId: a.action.id, taskId: HAWKS_EXECUTE_NOW, expiresAt, mint: async (task, exp) => (minted.push([task, exp]), "jwt-a") })).toBe(true);
    expect(minted).toEqual([["hawks-execute-now", expiresAt]]);
    const warnings: string[] = [];
    const failed = await armWakeup(db, { actionId: b.action.id, taskId: HAWKS_EXECUTE_NOW, expiresAt, mint: async () => { throw new Error("no api key"); }, warn: (m) => warnings.push(m) });
    expect(failed).toBe(false);
    expect(warnings).toHaveLength(1);
    expect(await takeWakeups(db, [a.action.id, b.action.id], { now: new Date("2026-10-24T16:00:00Z") })).toEqual([{ actionId: a.action.id, taskId: "hawks-execute-now", token: "jwt-a" }]);
    await close();
  });
});

describe("outcomePushes", () => {
  it("one push per confirmed or failed move, none for a skipped one", () => {
    const pushes = outcomePushes({
      considered: 4,
      results: [
        { actionId: "1", outcome: "confirmed", note: "confirmed from the re-read: Jordan Poole G→FLX, Matisse Thybulle BN→G" },
        { actionId: "2", outcome: "confirmed", note: "already in place on Fantrax (nothing posted)" },
        { actionId: "3", outcome: "failed", note: "game already started for Jordan Poole: the lineup is locked by the schedule; the next plan proposes afresh" },
        { actionId: "4", outcome: "failed", note: "not-confirmed", posted: true },
        { actionId: "5", outcome: "skipped", note: "paused" },
      ],
    });
    expect(pushes).toEqual([
      { title: "Hawks: lineup saved", body: "Fantrax confirmed it on a re-read: Jordan Poole G→FLX, Matisse Thybulle BN→G.", actionId: "1" },
      { title: "Hawks: lineup saved", body: "Fantrax already had it: already in place on Fantrax (nothing posted).", actionId: "2" },
      { title: "Hawks: lineup not saved", body: "Nothing was changed on Fantrax: game already started for Jordan Poole: the lineup is locked by the schedule; the next plan proposes afresh.", actionId: "3" },
      { title: "Hawks: lineup not confirmed", body: "It was sent to Fantrax, but the re-read did not show it (not-confirmed). Check the roster page; nothing else runs until the exception on the site is resolved.", actionId: "4" },
    ]);
  });
});
