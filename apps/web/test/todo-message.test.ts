/**
 * A message sent as Kyle shows in full beside its Approve (audit Dec 22 2026, U-02): the to-do card and the History
 * page take every word and who gets it from the row's payload, the words the sender posts.
 */
import { describe, expect, it } from "vitest";
import { buildTodo, slackMessageOf } from "../lib/todo";

const now = new Date("2026-12-23T18:00:00Z");
const long = "Would you do Kuzma for Collins + your 2030 2nd? I can add a 2031 2nd if you want to talk it over this week; no rush.";
const pitch = {
  id: "p1",
  leagueId: "hawks",
  type: "trade_propose",
  status: "awaiting_approval",
  periodKey: "2026-2026-12-23",
  payload: { channel: "slack-dm", to: "D095YV7KX6U", teamId: "den", team: "Denver", text: long, ideaKey: "k1", give: ["Kyle Kuzma"], get: ["Zach Collins", "2030 2nd"] },
  explanation: { summary: "Trade pitch to Denver: Kyle Kuzma for Zach Collins + 2030 2nd", text: "tonight's best idea with Denver", message: long },
  createdAt: now,
  updatedAt: now,
  approvalExpiresAt: null,
};

describe("slackMessageOf", () => {
  it("gives every word and who gets it", () => {
    expect(slackMessageOf(pitch)).toEqual({ to: "Denver", text: long });
    expect(slackMessageOf({ payload: { ...pitch.payload, toName: "Joe Henderson", team: "Sacramento" } })).toEqual({ to: "Joe Henderson (Sacramento)", text: long });
    expect(slackMessageOf({ payload: { ...pitch.payload, team: "Memphis", ask: ["q1"] } })!.to).toBe("Memphis, the commissioner");
    // The explanation's copy when the payload has none; nothing for a move that sends no message.
    expect(slackMessageOf({ payload: { channel: "slack-dm", team: "Denver" }, explanation: { message: "Hi" } })).toEqual({ to: "Denver", text: "Hi" });
    expect(slackMessageOf({ payload: { lineup: [] }, explanation: { message: "not a DM" } })).toBeUndefined();
    expect(slackMessageOf({ payload: { channel: "slack-dm", team: "Denver", text: "  " } })).toBeUndefined();
  });
  it("puts the whole message on the to-do card of a move waiting for Approve, and of one waiting to run", () => {
    const t = buildTodo({ leagues: [{ id: "hawks", name: "Atlanta Hawks" }], actions: [pitch, { ...pitch, id: "p2", status: "submitted" }], notes: new Map(), exceptions: [], now });
    expect(t.needsYou[0]).toMatchObject({ kind: "approve", message: { to: "Denver", text: long } });
    expect(t.fyi[0]).toMatchObject({ kind: "waiting", message: { to: "Denver", text: long } });
    // The title stays the short summary; the message is not cut.
    expect(t.needsYou[0]!.title).toBe("Trade pitch to Denver: Kyle Kuzma for Zach Collins + 2030 2nd");
    const lineup = buildTodo({ leagues: [{ id: "hawks", name: "Atlanta Hawks" }], actions: [{ ...pitch, id: "l1", type: "set_lineup", payload: { lineup: [] }, explanation: { summary: "Lineup" } }], notes: new Map(), exceptions: [], now });
    expect(lineup.needsYou[0]!.message).toBeUndefined();
  });
});
