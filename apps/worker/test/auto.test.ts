import { describe, expect, it } from "vitest";
import { actions, executorLeases, history, leagues, recordIntent, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { eq } from "drizzle-orm";
import { autoMoves, splitByPolicy } from "../src/lib/alerts";
import { AUTO_ACTOR, autoSaveLine, executorLastPass, submitAutoMoves } from "../src/lib/auto";

async function setup() {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values({ id: "hypeseason", name: "H", sport: "nfl", platform: "yahoo" });
  return h;
}

const period = { season: 2026, week: 8 };
async function intent(db: Awaited<ReturnType<typeof setup>>["db"], type: "set_lineup" | "add_drop", n: number, steps: Array<[string, string]> = []) {
  const r = await recordIntent(db, { leagueId: "hypeseason", period, type, payload: { n }, actor: "planner" });
  for (const [from, to] of steps) expect((await transition(db, { actionId: r.action.id, from: from as never, to: to as never, actor: "test" })).ok).toBe(true);
  return { id: r.action.id, type };
}
async function status(db: Awaited<ReturnType<typeof setup>>["db"], id: string) {
  return (await db.select({ status: actions.status }).from(actions).where(eq(actions.id, id)))[0]?.status;
}

describe("NFL moves at level auto", () => {
  it("auto moves are pulled out before the Approve / by-hand split", () => {
    const moves = [{ id: "l", type: "set_lineup" }, { id: "p", type: "add_drop" }, { id: "t", type: "trade_propose" }];
    const settings = { automation: { set_lineup: "auto", add_drop: "recommend" } } as const;
    const auto = autoMoves(moves, settings);
    expect(auto.map((a) => a.id)).toEqual(["l"]);
    expect(splitByPolicy(moves.filter((m) => !auto.includes(m)), settings).map((g) => [g.mode, g.actions.map((a) => a.id)])).toEqual([["approve", ["p"]], ["manual", ["t"]]]);
    expect(autoMoves(moves, { automation: { set_lineup: "recommend" } })).toEqual([]);
  });

  it("submits the new lineup as policy:auto and closes the week's older lineups still waiting on Kyle; approved ones are the executor's", async () => {
    const { db, close } = await setup();
    const waiting = await intent(db, "set_lineup", 1, [["proposed", "awaiting_approval"]]);
    const byHand = await intent(db, "set_lineup", 2, [["proposed", "alerted"]]);
    const approved = await intent(db, "set_lineup", 3, [["proposed", "awaiting_approval"], ["awaiting_approval", "submitted"]]);
    const pickup = await intent(db, "add_drop", 4, [["proposed", "awaiting_approval"]]);
    const fresh = await intent(db, "set_lineup", 5);
    const submitted = await submitAutoMoves(db, [fresh], { leagueId: "hypeseason", periodKey: "2026-w08", reason: "T-90 BUF@KC" });
    expect(submitted).toEqual([fresh]);
    expect(await status(db, fresh.id)).toBe("submitted");
    const events = await history(db, fresh.id);
    expect(events.at(-1)).toMatchObject({ fromStatus: "proposed", toStatus: "submitted", actor: AUTO_ACTOR, note: "T-90 BUF@KC" });
    expect(await status(db, waiting.id)).toBe("cancelled");
    expect(await status(db, byHand.id)).toBe("cancelled");
    expect((await history(db, waiting.id)).at(-1)?.note).toMatch(new RegExp(`superseded by ${fresh.id}`));
    expect(await status(db, approved.id)).toBe("submitted"); // the executor runs only the newest approved lineup
    expect(await status(db, pickup.id)).toBe("awaiting_approval"); // pickups are not lineups
    // Run again with the same row (the plan found the same lineup): nothing more is submitted or pushed.
    expect(await submitAutoMoves(db, [fresh], { leagueId: "hypeseason", periodKey: "2026-w08", reason: "Sunday 8:30 plan" })).toEqual([]);
    await close();
  });

  it("a lineup alerted for Approve before the level became auto is submitted by the policy; a decided one is left alone", async () => {
    const { db, close } = await setup();
    const earlier = await intent(db, "set_lineup", 1, [["proposed", "awaiting_approval"]]);
    expect(await submitAutoMoves(db, [earlier], { leagueId: "hypeseason", periodKey: "2026-w08", reason: "Sunday 8:30 plan" })).toEqual([earlier]);
    expect((await history(db, earlier.id)).at(-1)).toMatchObject({ fromStatus: "awaiting_approval", toStatus: "submitted", actor: AUTO_ACTOR });
    const rejected = await intent(db, "set_lineup", 2, [["proposed", "awaiting_approval"], ["awaiting_approval", "cancelled"]]);
    expect(await submitAutoMoves(db, [rejected], { leagueId: "hypeseason", periodKey: "2026-w08", reason: "T-90" })).toEqual([]);
    expect(await status(db, rejected.id)).toBe("cancelled");
    await close();
  });

  it("the push says who saves it and warns when the PC loop has not run lately", async () => {
    const { db, close } = await setup();
    const now = new Date("2026-11-01T17:00:00Z");
    expect(await executorLastPass(db, "hypeseason")).toBeUndefined();
    expect(autoSaveLine(undefined, now)).toMatch(/No executor pass is on record: start the PC loop/);
    await db.insert(executorLeases).values({ leagueId: "hypeseason", holder: "pc:DESKTOP:1", acquiredAt: now, expiresAt: now, lastPassAt: new Date("2026-11-01T16:55:00Z") });
    const last = await executorLastPass(db, "hypeseason");
    expect(autoSaveLine(last, now)).toBe("Your PC's executor saves it and confirms it from Yahoo's re-read; the site's Activity page shows the result.");
    expect(autoSaveLine(new Date("2026-11-01T15:30:00Z"), now)).toMatch(/last pass was 90 minutes ago: start the PC loop/);
    expect(autoSaveLine(new Date("2026-10-24T20:16:00Z"), now)).toMatch(/last pass was 8 days ago/);
    expect(autoSaveLine(undefined, now, { cloud: true })).toBe("The cloud browser saves it and confirms it from Yahoo's re-read; the site's Activity page shows the result.");
    await close();
  });
});
