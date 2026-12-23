/**
 * The Hawks' last check before a message goes out as Kyle (audit Dec 22 2026, X-12): a named player definitely gone
 * from the side that gives him, or the DM answered after the draft, closes the row expired, unsent; "not known" sends.
 * On PGlite with stored reads only: nothing reaches Slack or Fantrax.
 */
import { describe, expect, it } from "vitest";
import { actions, leagues, snapshots, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import type { SentDm, SlackSender } from "@fa/connector-slack";
import { eq } from "drizzle-orm";
import { LEAGUE_TALK_KIND } from "../src/lib/hawks-slack";
import { hawksMessageCheck, staleMessageReason, type RosterMap } from "../src/lib/pitch-checks";
import { type PitchPayload, recordPitch, sendSubmittedPitches } from "../src/lib/pitch-send";

const ATL = "ey8ec4urmo1jpsti";
const DRAFT = new Date("2026-12-07T18:00:00Z");
const payload: PitchPayload = { channel: "slack-dm", to: "D095YV7KX6U", teamId: "den", team: "Denver", text: "Would you do Kuzma for Collins + your 2030 2nd?", ideaKey: "k1", give: ["Kyle Kuzma"], get: ["Zach Collins", "2030 2nd"] };
const roster = (names: string[], teamName?: string) => ({ ...(teamName ? { teamName } : {}), players: names.map((name) => ({ name })) });
const before: RosterMap = { [ATL]: roster(["Kyle Kuzma", "Jordan Poole"]), den: roster(["Zach Collins", "Jamal Murray"], "Denver") };
const post = (at: string, more: Record<string, unknown> = {}) => ({ id: `D095YV7KX6U:${at}`, at, channel: { id: "D095YV7KX6U", kind: "dm" as const }, kind: "dm", author: "Denver Nuggets (Sam)", mine: false, text: "hey", ...more }) as never;

describe("staleMessageReason", () => {
  const after = (rosters: RosterMap) => ({ rosters, myTeamId: ATL, fetchedAt: new Date("2026-12-07T20:00:00Z") });
  it("sends when nothing changed, and when nothing is known", () => {
    expect(staleMessageReason({ payload, createdAt: DRAFT }, { before: { rosters: before, myTeamId: ATL }, after: after(before) })).toBeUndefined();
    expect(staleMessageReason({ payload, createdAt: DRAFT }, {})).toBeUndefined();
    // No map read since the draft: not known.
    expect(staleMessageReason({ payload, createdAt: DRAFT }, { before: { rosters: before, myTeamId: ATL } })).toBeUndefined();
  });
  it("stops a message naming a player who left the side that gives him", () => {
    const traded = { ...before, den: roster(["Jamal Murray"], "Denver"), bos: roster(["Zach Collins"], "Boston Celtics") };
    expect(staleMessageReason({ payload, createdAt: DRAFT }, { before: { rosters: before, myTeamId: ATL }, after: after(traded) })).toMatch(/^Zach Collins is no longer on Denver's roster \(now Boston Celtics\)/);
    const mineGone = { ...before, [ATL]: roster(["Jordan Poole"]) };
    expect(staleMessageReason({ payload, createdAt: DRAFT }, { before: { rosters: before, myTeamId: ATL }, after: after(mineGone) })).toMatch(/^Kyle Kuzma is no longer on your roster/);
  });
  it("never stops on a pick, a name the older map never had there, or a team the newer map did not read", () => {
    const noPick = { ...payload, get: ["2030 2nd", "2031 1st (MEM)"] };
    expect(staleMessageReason({ payload: noPick, createdAt: DRAFT }, { before: { rosters: before, myTeamId: ATL }, after: after({ [ATL]: before[ATL]!, den: roster([]) }) })).toBeUndefined();
    const typo = { ...payload, get: ["Zack Colins"] };
    expect(staleMessageReason({ payload: typo, createdAt: DRAFT }, { before: { rosters: before, myTeamId: ATL }, after: after({ [ATL]: before[ATL]!, den: roster([]) }) })).toBeUndefined();
    expect(staleMessageReason({ payload, createdAt: DRAFT }, { before: { rosters: before, myTeamId: ATL }, after: after({ [ATL]: before[ATL]! }) })).toBeUndefined();
  });
  it("stops a message once anyone posted in that DM after the draft, Kyle by hand too", () => {
    expect(staleMessageReason({ payload, createdAt: DRAFT }, { talk: { posts: [post("2026-12-07T17:00:00.000Z")] } })).toBeUndefined();
    expect(staleMessageReason({ payload, createdAt: DRAFT }, { talk: { posts: [post("2026-12-07T19:00:00.000Z")] } })).toBe("Denver Nuggets (Sam) posted in that DM at 2026-12-07T19:00:00.000Z after this was drafted");
    expect(staleMessageReason({ payload, createdAt: DRAFT }, { talk: { posts: [post("2026-12-07T19:00:00.000Z", { mine: true, author: "Atlanta Hawks (Kyle)" })] } })).toMatch(/^you posted in that DM/);
    // By the owner's user id when the message goes to him by id.
    const byId = { ...payload, to: "U0SAMSAM1" };
    expect(staleMessageReason({ payload: byId, createdAt: DRAFT }, { talk: { posts: [post("2026-12-07T19:00:00.000Z", { channel: { id: "D0OTHER001", kind: "dm" }, withUserId: "U0SAMSAM1" })] } })).toMatch(/posted in that DM/);
    // Another DM, or a channel, is not this conversation.
    expect(staleMessageReason({ payload, createdAt: DRAFT }, { talk: { posts: [post("2026-12-07T19:00:00.000Z", { channel: { id: "D0OTHER001", kind: "dm" } }), post("2026-12-07T19:00:00.000Z", { channel: { id: "D095YV7KX6U", kind: "channel" } })] } })).toBeUndefined();
  });
});

describe("the Hawks' sender with the last check", () => {
  async function setup() {
    const h = await openMemoryDb();
    await h.db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: { automation: { trade_propose: "approve" } } as never });
    const rec = await recordPitch(h.db, { payload, day: "2026-12-07", outcome: "ask", now: DRAFT, explanation: "test" });
    await transition(h.db, { actionId: rec.action.id, from: "awaiting_approval", to: "submitted", actor: "kyle:site" });
    const [row] = await h.db.select().from(actions).where(eq(actions.id, rec.action.id));
    let n = 0;
    const snap = (kind: string, at: Date, p: Record<string, unknown>) => h.db.insert(snapshots).values({ id: `s${++n}`, leagueId: "hawks", source: "test", kind, periodKey: "x", fetchedAt: at, sha256: `x${n}`, payload: p });
    return { ...h, id: rec.action.id, createdAt: row!.createdAt, snap };
  }
  const sender = () => {
    const sent: string[] = [];
    return { sent, sender: { sendDm: async (to: string) => (sent.push(to), { channel: to, ts: "1765137600.000100", verified: true } as SentDm) } as unknown as SlackSender };
  };
  const NOON = new Date("2026-12-07T20:00:00Z");

  it("closes the row expired, unsent, when the newer league read lacks the player", async () => {
    const { db, close, id, createdAt, snap } = await setup();
    await snap("hawks-league", new Date(createdAt.getTime() - 3_600_000), { myTeamId: ATL, values: before });
    await snap("hawks-league", new Date(createdAt.getTime() + 3_600_000), { myTeamId: ATL, values: { ...before, den: roster(["Jamal Murray"], "Denver") } });
    const s = sender();
    const r = (await sendSubmittedPitches(db, s.sender, NOON, { check: hawksMessageCheck(db) }))[0]!;
    expect(r).toMatchObject({ actionId: id, outcome: "failed" });
    expect(r.note).toMatch(/^not sent: Zach Collins is no longer on Denver's roster/);
    expect(s.sent).toEqual([]);
    expect((await db.select().from(actions).where(eq(actions.id, id)))[0]!.status).toBe("expired");
    await close();
  });
  it("closes it when the stored talk shows a post in the DM after the draft", async () => {
    const { db, close, createdAt, snap } = await setup();
    await snap(LEAGUE_TALK_KIND, NOON, { posts: [post(new Date(createdAt.getTime() + 60_000).toISOString())] });
    const s = sender();
    expect((await sendSubmittedPitches(db, s.sender, NOON, { check: hawksMessageCheck(db) }))[0]!.note).toMatch(/posted in that DM .* after this was drafted/);
    expect(s.sent).toEqual([]);
    await close();
  });
  it("sends when the reads show nothing new, or there are none", async () => {
    const { db, close, createdAt, snap } = await setup();
    await snap("hawks-league", new Date(createdAt.getTime() - 3_600_000), { myTeamId: ATL, values: before });
    await snap(LEAGUE_TALK_KIND, NOON, { posts: [post(new Date(createdAt.getTime() - 60_000).toISOString())] });
    const s = sender();
    expect((await sendSubmittedPitches(db, s.sender, NOON, { check: hawksMessageCheck(db) }))[0]).toMatchObject({ outcome: "confirmed" });
    expect(s.sent).toEqual([payload.to]);
    await close();
  });
});
