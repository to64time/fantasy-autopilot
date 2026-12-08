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
});
