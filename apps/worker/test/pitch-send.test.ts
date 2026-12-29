/**
 * Trade pitches as moves (Kyle, Dec 6 2026: "i want you to send them but not say sent using claude"; "One tap per
 * pitch"): who a pitch goes to, the row behind his Approve, the push once, and the send: once, re-read, quiet hours,
 * and never twice after a pass that died mid-send.
 */
import { describe, expect, it } from "vitest";
import { actions, applyDecision, claimNote, exceptions, history, leagues, mayHaveReachedPlatform, openExceptions, recordIntent, recordNote, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { SlackApiError, SlackNoAnswerError, type SentDm, type SlackSender } from "@fa/connector-slack";
import { eq } from "drizzle-orm";
import { type PitchPayload, SENT_AFTER_END, approvedByKyle, checkedHawksSender, greetTeam, pitchOutcomeWords, pitchRecipient, pitchRoute, pushWaitingPitches, recordPitch, sendSubmittedPitches } from "../src/lib/pitch-send";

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

describe("pitchRoute (audit Dec 22 2026, X-11)", () => {
  const dm = (id: string, at: string, user?: string, teamId = "den") => ({ channel: { id, kind: "dm" as const }, withTeamId: teamId, ...(user ? { withUserId: user } : {}), at });
  const teams = (ownerIds: string[], ownerNames: Record<string, string> = {}) => [{ teamId: "den", ownerIds, ownerNames }] as never;
  it("goes to the owner Kyle listed, through his DM with that owner, ahead of a newer DM with someone else", () => {
    const talk = { posts: [dm("D0OLDOWNER", "2026-12-20T00:00:00Z", "U0OLDOWNR"), dm("D0SAMSAM01", "2026-12-01T00:00:00Z", "U0SAMSAM1")] as never, teams: teams(["U0SAMSAM1", "U0OLDOWNR"], { U0SAMSAM1: "Denver Nuggets (Sam)" }) };
    expect(pitchRoute("den", talk, { U0SAMSAM1: "den" })).toEqual({ to: "D0SAMSAM01", toUser: "U0SAMSAM1", toName: "Denver Nuggets (Sam)" });
    // No DM with him: his user id (Slack opens the DM), still named.
    expect(pitchRoute("den", { posts: [dm("D0OLDOWNER", "2026-12-20T00:00:00Z", "U0OLDOWNR")] as never, teams: teams(["U0SAMSAM1"], { U0SAMSAM1: "Sam" }) }, { U0SAMSAM1: "den" })).toEqual({ to: "U0SAMSAM1", toUser: "U0SAMSAM1", toName: "Sam" });
  });
  it("skips a DM with a member who is no longer among the team's owners (left, deactivated)", () => {
    // The old owner's DM is newer, but only Sam is still matched to Denver (a deleted member is never in ownerIds).
    const talk = { posts: [dm("D0OLDOWNER", "2026-12-20T00:00:00Z", "U0OLDOWNR"), dm("D0SAMSAM01", "2026-12-01T00:00:00Z", "U0SAMSAM1")] as never, teams: teams(["U0SAMSAM1"], { U0SAMSAM1: "Sam" }) };
    expect(pitchRoute("den", talk)).toEqual({ to: "D0SAMSAM01", toUser: "U0SAMSAM1", toName: "Sam" });
    // With no current owner in a DM, the one member named for the team.
    expect(pitchRoute("den", { posts: [dm("D0OLDOWNER", "2026-12-20T00:00:00Z", "U0OLDOWNR")] as never, teams: teams(["U0SAMSAM1"]) })).toEqual({ to: "U0SAMSAM1", toUser: "U0SAMSAM1" });
  });
  it("never a deactivated member's DM, even when the team lists no current member (audit BUG-054)", () => {
    const gone = { posts: [dm("D0OLDOWNER", "2026-12-20T00:00:00Z", "U0OLDOWNR")] as never, teams: [{ teamId: "den", goneIds: ["U0OLDOWNR"] }] as never };
    expect(pitchRoute("den", gone)).toBeUndefined();
  });
  it("co-owners: the one Kyle DMed last, else either one, marked shared (Kyle, Dec 28 2026: \"say hi and team name\")", () => {
    const two = teams(["U0BOS0001", "U0BOS0002"], { U0BOS0001: "Celtics (Al)", U0BOS0002: "Celtics (Bo)" });
    const talk = { posts: [dm("D0BOSAL001", "2026-12-01T00:00:00Z", "U0BOS0001"), dm("D0BOSBO001", "2026-12-05T00:00:00Z", "U0BOS0002")] as never, teams: two };
    expect(pitchRoute("den", talk)).toEqual({ to: "D0BOSBO001", toUser: "U0BOS0002", toName: "Celtics (Bo)", shared: true });
    expect(pitchRoute("den", { posts: [], teams: two })).toEqual({ to: "U0BOS0001", toUser: "U0BOS0001", toName: "Celtics (Al)", shared: true });
    expect(greetTeam("Would you do Kyle Kuzma for Sam Hauser + 2028 2nd?", "Boston Celtics")).toBe("Hi Boston Celtics, would you do Kyle Kuzma for Sam Hauser + 2028 2nd?");
  });
});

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
  it("then the one Slack member named for the team; of two co-owners, either (Kyle, Dec 28 2026)", () => {
    const team = (ownerIds: string[]) => ({ posts: [], teams: [{ teamId: "sas", ownerIds }] as never });
    expect(pitchRecipient("sas", team(["U0SPURS01"]))).toBe("U0SPURS01");
    expect(pitchRecipient("sas", team(["U0SPURS01", "U0SPURS02"]))).toBe("U0SPURS01");
    // Kyle's own list wins over a name match.
    expect(pitchRecipient("sas", team(["U0SPURS01"]), { U0SPURS09: "sas" })).toBe("U0SPURS09");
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
  it("says a legal that rests on their unread mid-level above Approve, on the push and the row (audit D-16)", async () => {
    const { db, close } = await setup();
    const condition = "Denver: legal if its mid-level has at least $12M unused, used as a trade exception for Kyle Kuzma. Confirm with Denver before sending";
    const rec = await recordPitch(db, { payload, day: "2026-12-07", outcome: "ask", now: NOON, explanation: "tonight's best idea with Denver", condition });
    expect((rec.action.explanation as { condition?: string; text: string }).condition).toBe(condition);
    expect((rec.action.explanation as { text: string }).text).toBe(`tonight's best idea with Denver Before you approve: this is legal only on a condition the system cannot see. ${condition}`);
    const pushes: Array<{ title: string; body: string }> = [];
    await pushWaitingPitches(db, { now: NOON, notify: async (p: { title: string; body: string }) => void pushes.push(p) });
    expect(pushes[0]!.body).toBe(`Approve sends this from your Slack, as you, to Denver's owner:\n\n${payload.text}\n\nBefore you approve: this is legal only on a condition the system cannot see. ${condition}`);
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
    // A claim made a moment ago is another pass sending right now: left alone (audit R-10).
    expect((await sendSubmittedPitches(db, sender, NOON))[0]).toMatchObject({ outcome: "skipped", note: expect.stringMatching(/another pass is sending/) });
    expect((await status(db, id)).status).toBe("submitted");
    // Older than a send can take: that pass died, the message may have gone out, and Kyle is not told "not sent".
    const r = (await sendSubmittedPitches(db, sender, NOON, { claimStaleMs: 0 }))[0]!;
    expect(r).toMatchObject({ outcome: "failed", sent: "maybe", note: expect.stringMatching(/^posted\b.*check the DM/) });
    expect(pitchOutcomeWords(r)).toBe("may have been sent: check the DM");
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

describe("a send Slack never answered (audit B-08)", () => {
  it("is closed as may-have-been-sent, never as nothing sent, and never sent again", async () => {
    const { db, close } = await setup();
    const id = await approved(db);
    const { sender, sent } = fakeSender({ verified: false, uncertain: true, ts: "", note: "Slack did not answer the post (no answer (20 s passed)) and the DM does not show it yet" });
    const r = (await sendSubmittedPitches(db, sender, NOON))[0]!;
    expect(r).toMatchObject({ outcome: "failed", sent: "maybe" });
    expect(r.note).toMatch(/^posted, maybe: .*may have been sent.*check the DM/);
    expect(r.note).not.toMatch(/nothing sent/);
    expect(pitchOutcomeWords(r)).toBe("may have been sent: check the DM");
    const row = await status(db, id);
    expect(row.status).toBe("failed");
    // The ledger reads the row as one that may have reached the platform.
    const ending = (await history(db, id)).filter((e) => e.fromStatus !== e.toStatus).at(-1);
    expect(mayHaveReachedPlatform(row, ending)).toBe(true);
    expect(await sendSubmittedPitches(db, sender, NOON)).toEqual([]);
    expect(sent).toHaveLength(1);
    await close();
  });
  it("words a definite refusal as not sent, and a confirmed one as sent", () => {
    expect(pitchOutcomeWords({ outcome: "failed", sent: "no" })).toBe("not sent");
    expect(pitchOutcomeWords({ outcome: "confirmed", sent: "yes" })).toBe("sent");
    expect(pitchOutcomeWords({ outcome: "failed", sent: "yes", afterEnd: "cancelled" })).toBe("sent although you cancelled it");
    expect(pitchOutcomeWords({ outcome: "failed", sent: "yes", afterEnd: "expired" })).toBe("sent although it had expired");
  });
});

describe("the sending claim (audit R-10)", () => {
  it("lets one of two passes send", async () => {
    const { db, close } = await setup();
    const id = await approved(db);
    const sent: string[] = [];
    const sender = {
      sendDm: async (to: string) => {
        sent.push(to);
        return { channel: to, ts: "1765137600.000100", verified: true } as SentDm;
      },
    } as unknown as SlackSender;
    const first = sendSubmittedPitches(db, sender, NOON);
    const second = sendSubmittedPitches(db, sender, NOON);
    const results = [...(await first), ...(await second)];
    expect(sent).toHaveLength(1);
    expect(results.filter((r) => r.outcome === "confirmed")).toHaveLength(1);
    expect((await history(db, id)).filter((e) => e.note === "sending to Slack")).toHaveLength(1);
    await close();
  });
  it("skips a row whose claim another pass wrote between this pass's read and its own claim", async () => {
    const { db, close } = await setup();
    const id = await approved(db);
    expect((await claimNote(db, { actionId: id, status: "submitted", actor: "executor:slack", note: "sending to Slack" })).claimed).toBe(true);
    const { sender, sent } = fakeSender({});
    expect((await sendSubmittedPitches(db, sender, NOON))[0]).toMatchObject({ outcome: "skipped" });
    expect(sent).toHaveLength(0);
    await close();
  });
});

describe("opening the DM before the claim (audit Dec 22 2026, R-22)", () => {
  async function byUserId(db: Awaited<ReturnType<typeof setup>>["db"]) {
    const rec = await recordPitch(db, { payload: { ...payload, to: "U0775H13VJ4" }, day: "2026-12-07", outcome: "ask", now: new Date(NOON.getTime() - 3_600_000), explanation: "by his user id" });
    await transition(db, { actionId: rec.action.id, from: "awaiting_approval", to: "submitted", actor: "kyle:site" });
    return rec.action.id;
  }
  const opener = (open: (to: string) => Promise<string>) => {
    const sent: string[] = [];
    const sender = { openDm: open, sendDm: async (to: string) => (sent.push(to), { channel: to, ts: "1765137600.000100", verified: true } as SentDm) } as unknown as SlackSender;
    return { sender, sent };
  };
  it("leaves the row approved when Slack gives no answer or says to slow down, and sends it at the next pass", async () => {
    const { db, close } = await setup();
    const id = await byUserId(db);
    for (const e of [new SlackNoAnswerError("conversations.open", "no answer (20 s passed)"), new SlackApiError("conversations.open", "ratelimited"), new SlackApiError("conversations.open", "HTTP 429")]) {
      const { sender, sent } = opener(async () => {
        throw e;
      });
      const r = (await sendSubmittedPitches(db, sender, NOON))[0]!;
      expect(r).toMatchObject({ actionId: id, outcome: "skipped" });
      expect(r.note).toMatch(/Slack did not open the DM .*nothing sent, tried again at the next pass/);
      expect(sent).toEqual([]);
      expect((await status(db, id)).status).toBe("submitted");
    }
    // No claim was written, so the next pass sends it, once, to the DM Slack opened.
    expect((await history(db, id)).filter((e) => e.note === "sending to Slack")).toHaveLength(0);
    const ok = opener(async () => "D0NEWDM001");
    expect((await sendSubmittedPitches(db, ok.sender, NOON))[0]).toMatchObject({ outcome: "confirmed" });
    expect(ok.sent).toEqual(["D0NEWDM001"]);
    await close();
  });
  it("closes the row, nothing sent, when Slack refuses to open the DM", async () => {
    const { db, close } = await setup();
    const id = await byUserId(db);
    const { sender, sent } = opener(async () => {
      throw new SlackApiError("conversations.open", "user_not_found");
    });
    expect((await sendSubmittedPitches(db, sender, NOON))[0]).toMatchObject({ actionId: id, outcome: "failed", sent: "no" });
    expect(sent).toEqual([]);
    expect((await status(db, id)).status).toBe("failed");
    await close();
  });
  it("opens nothing for a DM id", async () => {
    const { db, close } = await setup();
    await approved(db);
    const { sender, sent } = opener(async () => {
      throw new Error("no open expected");
    });
    expect((await sendSubmittedPitches(db, sender, NOON))[0]).toMatchObject({ outcome: "confirmed" });
    expect(sent).toEqual([payload.to]);
    await close();
  });
});

describe("a row that ended while its send was under way (audit B-06)", () => {
  it("keeps its status, records what Slack shows, raises an exception that holds nothing and tells Kyle", async () => {
    const { db, close } = await setup();
    const id = await approved(db);
    // Kyle's Reject lands inside the send: the post goes through, the confirm is refused.
    const sender = {
      sendDm: async (to: string) => {
        await applyDecision(db, { actionIds: [id], decision: "reject", actor: "kyle:site" });
        return { channel: to, ts: "1765137600.000100", verified: true } as SentDm;
      },
    } as unknown as SlackSender;
    const r = (await sendSubmittedPitches(db, sender, NOON))[0]!;
    expect(r).toMatchObject({ outcome: "failed", sent: "yes", afterEnd: "cancelled" });
    expect(r.note).toMatch(/sent to Denver although the row was cancelled/);
    expect(pitchOutcomeWords(r)).toBe("sent although you cancelled it");
    expect((await status(db, id)).status).toBe("cancelled");
    const last = (await history(db, id)).at(-1)!;
    expect(last).toMatchObject({ fromStatus: "cancelled", toStatus: "cancelled", data: { wroteAfterEnd: true, platformRef: `${payload.to}:1765137600.000100` } });
    const raised = await db.select().from(exceptions);
    expect(raised).toHaveLength(1);
    expect(raised[0]).toMatchObject({ kind: SENT_AFTER_END, actionId: id, blocks: false, status: "open" });
    expect(await openExceptions(db, "hawks")).toEqual([]);
    await close();
  });
});

describe("the Approve floor (audit S-03)", () => {
  it("records every pitch as an ask, whatever the tier's outcome", async () => {
    const { db, close } = await setup();
    for (const [i, outcome] of (["act", "veto"] as const).entries()) {
      const rec = await recordPitch(db, { payload: { ...payload, ideaKey: `floor-${i}` }, day: "2026-12-07", outcome, now: NOON, dueAt: NOON, explanation: "x" });
      expect(rec.action.status).toBe("awaiting_approval");
    }
    await close();
  });
  it("never sends a row that was submitted by anyone but Kyle", async () => {
    const { db, close } = await setup();
    const rec = await recordPitch(db, { payload, day: "2026-12-07", outcome: "ask", now: new Date(NOON.getTime() - 3_600_000), explanation: "x" });
    await transition(db, { actionId: rec.action.id, from: "awaiting_approval", to: "submitted", actor: "policy:auto" });
    const { sender, sent } = fakeSender({});
    const r = (await sendSubmittedPitches(db, sender, NOON))[0]!;
    expect(r).toMatchObject({ outcome: "failed", sent: "no", note: expect.stringMatching(/no Approve from Kyle/) });
    expect(sent).toHaveLength(0);
    expect((await status(db, rec.action.id)).status).toBe("failed");
    await close();
  });
  it("reads only his own step to submitted as an Approve", () => {
    expect(approvedByKyle([{ fromStatus: "awaiting_approval", toStatus: "submitted", actor: "kyle:site" }])).toBe(true);
    expect(approvedByKyle([{ fromStatus: "awaiting_approval", toStatus: "submitted", actor: "kyle:slack" }])).toBe(true);
    expect(approvedByKyle([{ fromStatus: "proposed", toStatus: "submitted", actor: "policy:auto" }])).toBe(false);
    expect(approvedByKyle([{ fromStatus: "submitted", toStatus: "submitted", actor: "kyle:site" }])).toBe(false);
    expect(approvedByKyle([{ fromStatus: null, toStatus: "proposed", actor: "kyle:site" }])).toBe(false);
  });
});

describe("checkedHawksSender (audit Dec 22 2026, H-06)", () => {
  const ws = { workspaceId: "T022S1CA466", notWorkspaces: ["T04N19DPL3U"] };
  const maker = (who: { userId: string; teamId: string; team?: string } | Error) => {
    const calls = { whoami: 0 };
    const make = () => ({ whoami: async () => { calls.whoami++; if (who instanceof Error) throw who; return who; } }) as unknown as SlackSender;
    return { make, calls };
  };
  it("asks Slack nothing when no Hawks message is waiting or no token is set", async () => {
    const h = await setup();
    const m = maker({ userId: "UK", teamId: "T022S1CA466" });
    expect(await checkedHawksSender(h.db, "xoxp-test", { ...ws, make: m.make })).toEqual({});
    expect(await checkedHawksSender(h.db, undefined, { ...ws, make: m.make })).toEqual({});
    expect(m.calls.whoami).toBe(0);
  });
  it("gives a sender only for The Dynasty Association's token; another workspace's sends nothing and says why", async () => {
    const h = await setup();
    const id = await approved(h.db);
    const good = await checkedHawksSender(h.db, "xoxp-test", { ...ws, make: maker({ userId: "UK", teamId: "T022S1CA466" }).make });
    expect(good.sender).toBeDefined();
    expect(good.workspace).toBe("T022S1CA466");
    for (const who of [{ userId: "UK", teamId: "T04N19DPL3U", team: "AAA" }, { userId: "UK", teamId: "TOTHER" }, new Error("invalid_auth")]) {
      const bad = await checkedHawksSender(h.db, "xoxp-test", { ...ws, make: maker(who).make });
      expect(bad.sender).toBeUndefined();
      expect(bad.noSender).toMatch(/nothing sent/);
      const r = await sendSubmittedPitches(h.db, bad.sender, NOON, { noSender: bad.noSender! });
      expect(r[0]).toMatchObject({ actionId: id, outcome: "skipped", note: bad.noSender });
      expect((await status(h.db, id)).status).toBe("submitted");
    }
  });
});

