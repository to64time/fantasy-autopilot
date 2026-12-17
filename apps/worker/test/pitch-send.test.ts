/**
 * Trade pitches as moves (Kyle, Dec 6 2026: "i want you to send them but not say sent using claude"; "One tap per
 * pitch"): who a pitch goes to, the row behind his Approve, the push once, and the send: once, re-read, quiet hours,
 * and never twice after a pass that died mid-send.
 */
import { describe, expect, it } from "vitest";
import { actions, leagues, recordIntent, recordNote, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import type { SentDm, SlackSender } from "@fa/connector-slack";
import { eq } from "drizzle-orm";
import { type PitchPayload, pitchRecipient, pushWaitingPitches, recordPitch, sendSubmittedPitches } from "../src/lib/pitch-send";

const payload: PitchPayload = { channel: "slack-dm", to: "D095YV7KX6U", teamId: "den", team: "Denver", text: "Would you do Kuzma for Collins + your 2030 2nd?", ideaKey: "k1", give: ["Kyle Kuzma"], get: ["Zach Collins", "2030 2nd"] };
const NOON = new Date("2026-12-07T20:00:00Z"); // 12 PM PST
const MIDNIGHT = new Date("2026-12-08T08:30:00Z"); // 12:30 AM PST

function fakeSender(result: Partial<SentDm> | Error) {
  const sent: Array<{ to: string; text: string }> = [];
  const sender = {
    sendDm: async (to: string, text: string) => {
      sent.push({ to, text });
      if (result instanceof Error) throw result;
      return { channel: to, ts: "1765137600.000100", verified: true, note: "", ...result } as SentDm;
    },
  } as unknown as SlackSender;
  return { sender, sent };
}

async function setup() {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: { automation: { trade_propose: "approve" } } as never });
  return h;
}

async function approved(db: Awaited<ReturnType<typeof setup>>["db"], now = NOON) {
  const rec = await recordPitch(db, { payload, day: "2026-12-07", outcome: "ask", now: new Date(now.getTime() - 3_600_000), explanation: "tonight's best idea with Denver" });
  await transition(db, { actionId: rec.action.id, from: "awaiting_approval", to: "submitted", actor: "kyle:site" });
  return rec.action.id;
}

const status = async (db: Awaited<ReturnType<typeof setup>>["db"], id: string) => (await db.select().from(actions).where(eq(actions.id, id)))[0]!;

describe("pitchRecipient", () => {
  const post = (id: string, at: string, teamId = "den") => ({ channel: { id, kind: "dm" as const }, withTeamId: teamId, at });
  it("uses Kyle's DM with the owner, the newest of two", () => {
    expect(pitchRecipient("den", { posts: [post("D111111A", "2026-12-01T00:00:00Z"), post("D222222B", "2026-12-05T00:00:00Z")] as never })).toBe("D222222B");
  });
  it("falls back to the owner's user id from slack.json, and never guesses", () => {
    expect(pitchRecipient("den", { posts: [] }, { U0775H13VJ4: "den" })).toBe("U0775H13VJ4");
    expect(pitchRecipient("den", { posts: [] }, { U0775H13VJ4: "den", U0999999XX: "den" })).toBeUndefined();
    expect(pitchRecipient("den", undefined, {})).toBeUndefined();
  });
});

describe("a pitch behind Kyle's Approve", () => {
  it("is one row per message per day, waiting for his tap", async () => {
    const { db, close } = await setup();
    const a = await recordPitch(db, { payload, day: "2026-12-07", outcome: "ask", now: NOON, explanation: "x" });
    const b = await recordPitch(db, { payload, day: "2026-12-07", outcome: "ask", now: NOON, explanation: "x" });
    expect(a.created).toBe(true);
    expect(b.created).toBe(false);
    expect((await status(db, a.action.id)).status).toBe("awaiting_approval");
    await close();
  });
  it("a row an earlier run left proposed is put behind his Approve by the next one, and pushed (audit R-01)", async () => {
    const { db, close } = await setup();
    // The strand: the row recorded, the run dead before its first step (two transactions before the fix).
    const stranded = await recordIntent(db, { leagueId: "hawks", period: { season: 2026, date: "2026-12-07" }, type: "trade_propose", payload, actor: "trade-agent" });
    expect(stranded.action.status).toBe("proposed");
    const rec = await recordPitch(db, { payload, day: "2026-12-07", outcome: "ask", now: NOON, explanation: "x" });
    expect(rec).toMatchObject({ created: false, placed: true });
    expect(rec.action.id).toBe(stranded.action.id);
    expect((await status(db, rec.action.id)).status).toBe("awaiting_approval");
    const pushes: string[] = [];
    const r = await pushWaitingPitches(db, { now: NOON, notify: async (p: { title: string }) => void pushes.push(p.title) });
    expect(r.pushed).toEqual([rec.action.id]);
    await close();
  });
  it("is pushed once, with the exact message, and armed so his tap sends it", async () => {
    const { db, close } = await setup();
    const rec = await recordPitch(db, { payload, day: "2026-12-07", outcome: "ask", now: NOON, explanation: "x" });
    const pushes: Array<{ title: string; body: string }> = [];
    const armed: string[] = [];
    const deps = { now: NOON, notify: async (p: { title: string; body: string }) => void pushes.push(p), arm: async (id: string) => void armed.push(id) };
    expect((await pushWaitingPitches(db, deps)).pushed).toEqual([rec.action.id]);
    expect((await pushWaitingPitches(db, deps)).pushed).toEqual([]);
    expect(pushes).toHaveLength(1);
    expect(pushes[0]!.body).toContain(payload.text);
    expect(armed).toEqual([rec.action.id]);
    await close();
  });
  it("expires unsent when he never taps", async () => {
    const { db, close } = await setup();
    const rec = await recordPitch(db, { payload, day: "2026-12-07", outcome: "ask", now: NOON, explanation: "x" });
    await pushWaitingPitches(db, { now: new Date(NOON.getTime() + 25 * 3_600_000), notify: async () => undefined });
    expect((await status(db, rec.action.id)).status).toBe("expired");
    await close();
  });
});

describe("sendSubmittedPitches", () => {
  it("sends an approved pitch once and confirms it from the re-read", async () => {
    const { db, close } = await setup();
    const id = await approved(db);
    const { sender, sent } = fakeSender({});
    expect((await sendSubmittedPitches(db, sender, NOON))[0]).toMatchObject({ outcome: "confirmed" });
    expect(sent).toEqual([{ to: payload.to, text: payload.text }]);
    expect(await status(db, id)).toMatchObject({ status: "confirmed", platformRef: `${payload.to}:1765137600.000100` });
    expect(await sendSubmittedPitches(db, sender, NOON)).toEqual([]);
    expect(sent).toHaveLength(1);
    await close();
  });
  it("waits without a send token, and inside quiet hours", async () => {
    const { db, close } = await setup();
    const id = await approved(db, MIDNIGHT);
    expect((await sendSubmittedPitches(db, undefined, NOON))[0]).toMatchObject({ outcome: "skipped" });
    const { sender, sent } = fakeSender({});
    expect((await sendSubmittedPitches(db, sender, MIDNIGHT, { quietHoursPT: [23, 8] }))[0]).toMatchObject({ outcome: "skipped", note: expect.stringMatching(/quiet/) });
    expect(sent).toHaveLength(0);
    expect((await status(db, id)).status).toBe("submitted");
    await close();
  });
  it("never sends twice after a pass that died mid-send", async () => {
    const { db, close } = await setup();
    const id = await approved(db);
    await recordNote(db, { actionId: id, status: "submitted", actor: "executor:slack", note: "sending to Slack" });
    const { sender, sent } = fakeSender({});
    expect((await sendSubmittedPitches(db, sender, NOON))[0]).toMatchObject({ outcome: "failed" });
    expect(sent).toHaveLength(0);
    expect((await status(db, id)).status).toBe("failed");
    await close();
  });
  it("closes failed when Slack refuses it or the re-read does not show it", async () => {
    const { db, close } = await setup();
    const a = await approved(db);
    expect((await sendSubmittedPitches(db, fakeSender(new Error("channel_not_found")).sender, NOON))[0]).toMatchObject({ outcome: "failed", note: expect.stringMatching(/nothing sent/) });
    expect((await status(db, a)).status).toBe("failed");
    await close();
    const h = await setup();
    const b = await approved(h.db);
    expect((await sendSubmittedPitches(h.db, fakeSender({ verified: false, note: "not found" }).sender, NOON))[0]).toMatchObject({ outcome: "failed", note: expect.stringMatching(/check the DM/) });
    expect((await status(h.db, b)).status).toBe("failed");
    await h.close();
  });
});
