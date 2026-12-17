import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Db, WROTE_AFTER_END, applyDecision, claimNote, exceptions, history, leagues, openExceptions, recordIntent, recordWriteAfterEnd, reportWriteAfterEnd, transition } from "../src/index";
import { openMemoryDb } from "../src/testing";

let db: Db;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ db, close } = await openMemoryDb());
  await db.insert(leagues).values({ id: "hawks", name: "Atlanta Hawks", sport: "nba", platform: "fantrax", platformLeagueId: "l", platformTeamId: "t" });
});
afterAll(async () => close());

let n = 0;
async function submitted(): Promise<string> {
  const r = await recordIntent(db, { leagueId: "hawks", period: { season: 2026, date: "2026-12-17" }, type: "trade_propose", payload: { n: n++ }, actor: "trade-agent", firstStep: { to: "awaiting_approval", actor: "notifier" } });
  await applyDecision(db, { actionIds: [r.action.id], decision: "approve", actor: "kyle:site" });
  return r.action.id;
}

describe("claimNote (audit R-10)", () => {
  it("gives two passes one winner, and the loser the time of the claim", async () => {
    const id = await submitted();
    // Both passes read the history before either wrote: with `recordNote` both would write and both would send.
    const [a, b] = await Promise.all([
      claimNote(db, { actionId: id, status: "submitted", actor: "executor:a", note: "sending to Slack" }),
      claimNote(db, { actionId: id, status: "submitted", actor: "executor:b", note: "sending to Slack" }),
    ]);
    expect([a.claimed, b.claimed].sort()).toEqual([false, true]);
    const loser = a.claimed ? b : a;
    expect(loser).toMatchObject({ claimed: false, reason: "claimed" });
    if (!loser.claimed && loser.reason === "claimed") expect(loser.at).toBeInstanceOf(Date);
    expect((await history(db, id)).filter((e) => e.note === "sending to Slack")).toHaveLength(1);
    // A third pass later still finds it held; another note is its own claim.
    expect((await claimNote(db, { actionId: id, status: "submitted", actor: "executor:c", note: "sending to Slack" })).claimed).toBe(false);
    expect((await claimNote(db, { actionId: id, status: "submitted", actor: "executor:c", note: "something else" })).claimed).toBe(true);
  });

  it("claims nothing on a row that moved on", async () => {
    const id = await submitted();
    await applyDecision(db, { actionIds: [id], decision: "reject", actor: "kyle:site" });
    expect(await claimNote(db, { actionId: id, status: "submitted", actor: "executor:a", note: "sending to Slack" })).toEqual({ claimed: false, reason: "status-mismatch", current: "cancelled" });
    expect(await claimNote(db, { actionId: "missing", status: "submitted", actor: "executor:a", note: "x" })).toEqual({ claimed: false, reason: "status-mismatch", current: null });
  });
});

describe("recordWriteAfterEnd (audit B-06)", () => {
  it("keeps the ended status and records what the platform shows", async () => {
    const id = await submitted();
    expect((await claimNote(db, { actionId: id, status: "submitted", actor: "executor:slack", note: "sending to Slack" })).claimed).toBe(true);
    // Kyle's Reject lands while the executor is mid-send; the send goes through; the confirm is refused.
    await applyDecision(db, { actionIds: [id], decision: "reject", actor: "kyle:site" });
    const confirm = await transition(db, { actionId: id, from: "submitted", to: "confirmed", actor: "executor:slack", platformRef: "D1:1.2" });
    expect(confirm).toMatchObject({ ok: false, reason: "status-mismatch", current: "cancelled" });
    expect(await recordWriteAfterEnd(db, { actionId: id, actor: "executor:slack", note: "sent although the row was cancelled", platformRef: "D1:1.2" })).toEqual({ recorded: true, status: "cancelled" });
    const last = (await history(db, id)).at(-1)!;
    expect(last).toMatchObject({ fromStatus: "cancelled", toStatus: "cancelled", note: "sent although the row was cancelled", data: { wroteAfterEnd: true, platformRef: "D1:1.2" } });
  });

  it("writes nothing on a row still open (the caller confirms it the usual way) or missing", async () => {
    const id = await submitted();
    expect(await recordWriteAfterEnd(db, { actionId: id, actor: "executor:slack", note: "x", platformRef: "D1:1.2" })).toEqual({ recorded: false, status: "submitted" });
    expect(await recordWriteAfterEnd(db, { actionId: "missing", actor: "executor:slack", note: "x", platformRef: "D1:1.2" })).toEqual({ recorded: false, status: null });
  });

  it("reportWriteAfterEnd adds an exception that holds nothing, once, and only for an ended row", async () => {
    const id = await submitted();
    expect(await reportWriteAfterEnd(db, { leagueId: "hawks", actionId: id, actor: "executor:hawks", note: "saved although open", platformRef: "p" })).toEqual({ recorded: false, status: "submitted" });
    await transition(db, { actionId: id, from: "submitted", to: "expired", actor: "policy" });
    const r = await reportWriteAfterEnd(db, { leagueId: "hawks", actionId: id, actor: "executor:hawks", note: "A lineup was saved although its row had expired", platformRef: "fantrax period 2" });
    expect(r).toMatchObject({ recorded: true, status: "expired", created: true });
    const rows = (await db.select().from(exceptions)).filter((e) => e.actionId === id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: WROTE_AFTER_END, blocks: false, status: "open" });
    expect((await openExceptions(db, "hawks")).filter((e) => e.actionId === id)).toEqual([]);
  });
});
