/**
 * The league admin desk on the site (Kyle, Dec 8 2026; docs/ADMIN-DESK.md): the board from the deployed desk, the
 * Possible rulings and Kyle's decisions, the fee rows; Ask Memphis behind Kyle's Approve (the `approve` tier, his card of Dec 8).
 */
import { describe, expect, it } from "vitest";
import { actions, leagues, recordDeskDecision, recordIntent, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { saveSnapshot } from "@fa/ingest";
import { eq } from "drizzle-orm";
import { adminView, askMemphis, askTier, deployedDesk } from "../lib/admin-desk";

async function setup() {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: {} as never });
  return h;
}

describe("the Admin tab", () => {
  it("sends Ask Memphis on Kyle's Approve (his card \"Send on my Approve\")", () => {
    expect(askTier()).toBe("approve");
    expect(deployedDesk().questions.some((q) => q.status === "open")).toBe(true);
  });

  it("shows the Possible rulings not yet decided, the confirmed ones apart, and the open fee rows", async () => {
    const { db, close } = await setup();
    const open = deployedDesk().questions.find((q) => q.status === "open")!;
    const cand = (postId: string) => ({ postId, at: "2026-12-08T18:00:00Z", author: "Memphis Grizzlies (Commish)", where: "#questions-or-commish-help", text: "ruling", questionIds: [open.id] });
    await saveSnapshot(db, { leagueId: "hawks", source: "worker", kind: "admin-desk-candidates", periodKey: "2026-12-08", fetchedAt: new Date("2026-12-08T19:00:00Z"), payload: { candidates: [cand("a"), cand("b"), cand("c")], pushed: [] } });
    await recordDeskDecision(db, "hawks", { postId: "b", status: "confirmed" }, "kyle:site");
    await recordDeskDecision(db, "hawks", { postId: "c", status: "rejected" }, "kyle:site");
    const fee = await recordIntent(db, { leagueId: "hawks", period: { season: 2026, date: "2026-12-08" }, type: "contract", payload: { fee: "trade:x" }, actor: "fees", explanation: { summary: "Pay about $12.00 in league fees", fee: { deadline: "2026-12-10T18:00:00Z" } } });
    await transition(db, { actionId: fee.action.id, from: "proposed", to: "alerted", actor: "fees" });
    const v = await adminView(db, "hawks", "2026-12-08");
    expect(v.board.possible.map((c) => c.postId)).toEqual(["a"]);
    expect(v.board.confirmed.map((c) => c.postId)).toEqual(["b"]);
    expect(v.board.fees).toEqual([{ id: fee.action.id, summary: "Pay about $12.00 in league fees", status: "alerted", due: "2026-12-10T18:00:00Z", at: expect.any(String) }]);
    expect(v.board.deadlines.map((d) => d.id)).toContain("final-year-extensions");
    expect(v.board.rulings.length).toBeGreaterThan(5);
    await close();
  });

  it("waits for Kyle's Approve, to his DM with the commissioner, once; nowhere to send = nothing drafted", async () => {
    const { db, close } = await setup();
    const ids = deployedDesk().questions.filter((q) => q.status === "open").map((q) => q.id);
    const posts = [{ channel: { id: "D08V4LPSQM7", kind: "dm" as const }, withTeamName: "Memphis Grizzlies", at: "2026-12-05T01:49:22Z" }];
    expect((await askMemphis(db, { leagueId: "hawks", ids, date: "2026-12-08", season: 2026, posts: [] })).ok).toBe(false);
    const a = await askMemphis(db, { leagueId: "hawks", ids, date: "2026-12-08", season: 2026, posts });
    expect(a.ok).toBe(true);
    expect(a.text).toContain("Approve it on your to-do");
    const [row] = await db.select().from(actions).where(eq(actions.id, a.actionId!));
    expect(row!.type).toBe("league_message");
    expect(row!.status).toBe("awaiting_approval");
    expect((row!.payload as { to: string; text: string }).to).toBe("D08V4LPSQM7");
    expect((row!.payload as { text: string }).text).toContain("1) ");
    expect((await askMemphis(db, { leagueId: "hawks", ids: [...ids].reverse(), date: "2026-12-08", season: 2026, posts })).text).toBe("Already on your to-do.");
    expect((await askMemphis(db, { leagueId: "hawks", ids: [], date: "2026-12-08", season: 2026, posts })).ok).toBe(false);
    await close();
  });

  it("goes to the commissioner's current DM, by name, never a deactivated member's (audit BUG-054)", async () => {
    const { db, close } = await setup();
    const ids = deployedDesk().questions.filter((q) => q.status === "open").map((q) => q.id);
    const posts = [
      { channel: { id: "D0OLDMEMPH", kind: "dm" as const }, withTeamName: "Memphis Grizzlies", withUserId: "U0OLDMEM01", at: "2026-12-06T01:00:00Z" },
      { channel: { id: "D08V4LPSQM7", kind: "dm" as const }, withTeamName: "Memphis Grizzlies", withUserId: "U0MEMPHIS1", at: "2026-12-05T01:49:22Z" },
    ];
    const teams = [{ name: "Memphis Grizzlies", goneIds: ["U0OLDMEM01"], ownerNames: { U0MEMPHIS1: "Memphis Grizzlies (Commish)" } }];
    const a = await askMemphis(db, { leagueId: "hawks", ids, date: "2026-12-08", season: 2026, posts, teams });
    expect(a.ok).toBe(true);
    const [row] = await db.select().from(actions).where(eq(actions.id, a.actionId!));
    expect(row!.payload).toMatchObject({ to: "D08V4LPSQM7", toUser: "U0MEMPHIS1", toName: "Memphis Grizzlies (Commish)" });
    await close();
  });
});

/**
 * A database holding the move `like` drafts as a row stranded in `proposed` (audit B-31: recorded, and the step to the
 * to-do never made). The row is copied from a scratch database where `like` ran, with no first step.
 */
async function stranded(like: (db: Awaited<ReturnType<typeof openMemoryDb>>["db"]) => Promise<{ actionId?: string }>, league: typeof leagues.$inferInsert) {
  const scratch = await openMemoryDb();
  await scratch.db.insert(leagues).values(league);
  const made = await like(scratch.db);
  const [row] = await scratch.db.select().from(actions).where(eq(actions.id, made.actionId!));
  await scratch.close();
  const h = await openMemoryDb();
  await h.db.insert(leagues).values(league);
  const r = await recordIntent(h.db, { leagueId: row!.leagueId, period: { season: Number(row!.periodKey.slice(0, 4)), date: row!.periodKey.slice(5) }, type: row!.type, payload: row!.payload, explanation: row!.explanation, actor: "kyle:site" });
  return { ...h, strandedId: r.action.id };
}

describe("Ask Memphis whose step to the to-do never happened (audit B-31)", () => {
  it("puts the stranded row on the to-do, the same day or a later one", async () => {
    const ids = deployedDesk().questions.filter((q) => q.status === "open").map((q) => q.id);
    // The `approve` tier (Kyle's card "Send on my Approve"): the step is to his Approve, with his DM with the commissioner.
    const posts = [{ channel: { id: "D08V4LPSQM7", kind: "dm" as const }, withTeamName: "Memphis Grizzlies", at: "2026-12-05T01:49:22Z" }];
    for (const date of ["2026-12-08", "2026-12-09"]) {
      const ask = (db: Awaited<ReturnType<typeof openMemoryDb>>["db"], on = "2026-12-08") => askMemphis(db, { leagueId: "hawks", ids, date: on, season: 2026, posts });
      const { db, close, strandedId } = await stranded(ask, { id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: {} as never });
      const r = await ask(db, date);
      expect(r).toMatchObject({ ok: true, actionId: strandedId, text: expect.stringContaining("Approve it on your to-do") });
      expect(await db.select({ id: actions.id, status: actions.status }).from(actions)).toEqual([{ id: strandedId, status: "awaiting_approval" }]);
      expect((await ask(db, date)).text).toBe("Already on your to-do.");
      await close();
    }
  });
});
