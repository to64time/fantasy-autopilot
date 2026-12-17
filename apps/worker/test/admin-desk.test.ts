/**
 * The league admin desk in the worker (Kyle, Dec 8 2026; docs/ADMIN-DESK.md): Possible rulings found in the hourly
 * Slack read, stored once, pushed once (recent ones only), and an approved "Ask Memphis" DM sent like a pitch.
 */
import { describe, expect, it } from "vitest";
import { actions, leagues, recordIntent, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import type { SentDm, SlackSender } from "@fa/connector-slack";
import { type AdminDesk, type TalkPost, parseAdminDesk } from "@fa/planner";
import { eq } from "drizzle-orm";
import { adminDesk, latestCandidates, scanRulings } from "../src/lib/admin-desk";
import { pushWaitingPitches, sendSubmittedPitches } from "../src/lib/pitch-send";

const source = { source: "cba-2026-27", locator: "Pg. 3" };
const desk: AdminDesk = parseAdminDesk({
  season: "2026-27",
  commissioner: { team: "Memphis Grizzlies", author: "\\bcommish\\b", channels: ["questions-or-commish-help"] },
  rulings: [],
  questions: [{ id: "jan1", question: "What time on Jan 1 does G-League FA close?", why: "Last bid day.", status: "open", words: "\\bjan 1\\b", source }],
});
const NOW = new Date("2026-12-08T20:00:00Z");
const post = (id: string, at: string, text: string): TalkPost => ({ id, at, channel: { id: "C02DX2HGKBK", name: "questions-or-commish-help", kind: "channel" }, kind: "general", author: "Memphis Grizzlies (Commish)", mine: false, text, shopping: [], wants: [], mentions: [], needs: [], offers: [], openToAll: false, unmatched: [] });

async function setup() {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: { automation: { league_message: "approve" } } as never });
  return h;
}

describe("Possible rulings from the hourly read", () => {
  it("loads the real desk", () => {
    expect(adminDesk().commissioner.team).toBe("Memphis Grizzlies");
  });

  it("stores each once and pushes only recent ones, once", async () => {
    const { db, close } = await setup();
    const pushes: string[] = [];
    const notify = async (p: { title: string; body: string }) => void pushes.push(p.body);
    const talk = { posts: [post("C:1", "2026-12-08T18:00:00Z", "FA closes Jan 1 at noon"), post("C:2", "2026-11-20T18:00:00Z", "Jan 1 is the cutoff"), post("C:3", "2026-12-08T18:00:00Z", "great game")] };
    const a = await scanRulings(db, { talk, now: NOW, notify, desk });
    expect(a.found.sort()).toEqual(["C:1", "C:2"]);
    expect(a.pushed).toEqual(["C:1"]);
    expect(pushes[0]).toContain("What time on Jan 1 does G-League FA close?");
    const b = await scanRulings(db, { talk, now: new Date(NOW.getTime() + 3_600_000), notify, desk });
    expect(b.found).toEqual([]);
    expect(b.pushed).toEqual([]);
    expect((await latestCandidates(db)).candidates).toHaveLength(2);
    await close();
  });

  it("tries a push no channel took again at the next read", async () => {
    const { db, close } = await setup();
    const talk = { posts: [post("C:1", "2026-12-08T18:00:00Z", "Jan 1 noon")] };
    const a = await scanRulings(db, { talk, now: NOW, notify: async () => { throw new Error("down"); }, desk });
    expect(a.note).toContain("push failed");
    const b = await scanRulings(db, { talk, now: NOW, notify: async () => undefined, desk });
    expect(b.pushed).toEqual(["C:1"]);
    await close();
  });
});

describe("an approved Ask Memphis DM", () => {
  it("is pushed for Approve and sent once, re-read, like a pitch", async () => {
    const { db, close } = await setup();
    const payload = { channel: "slack-dm", to: "D0MEMPHIS1", teamId: "commissioner", team: "Memphis Grizzlies", text: "Quick rules question: What time on Jan 1?", ideaKey: "ask:jan1", give: [], get: [], ask: ["jan1"] };
    const rec = await recordIntent(db, { leagueId: "hawks", period: { season: 2026, date: "2026-12-08" }, type: "league_message", payload, actor: "kyle:site", approvalExpiresAt: new Date(NOW.getTime() + 86_400_000) });
    await transition(db, { actionId: rec.action.id, from: "proposed", to: "awaiting_approval", actor: "kyle:site" });
    const titles: string[] = [];
    const p = await pushWaitingPitches(db, { now: NOW, notify: async (n) => void titles.push(`${n.title}|${n.body}`) });
    expect(p.pushed).toEqual([rec.action.id]);
    expect(titles[0]).toContain("Questions to the commissioner: approve to send");
    expect(titles[0]).toContain("to the commissioner:");
    // Not among the 9 AM pitches-only push.
    await transition(db, { actionId: rec.action.id, from: "awaiting_approval", to: "submitted", actor: "kyle:site" });
    const sent: string[] = [];
    const sender = { sendDm: async (to: string, text: string) => { sent.push(`${to}|${text}`); return { channel: to, ts: "1.2", verified: true, note: "" } as SentDm; } } as unknown as SlackSender;
    const r = await sendSubmittedPitches(db, sender, NOW);
    expect(r).toEqual([{ actionId: rec.action.id, outcome: "confirmed", note: "sent to Memphis Grizzlies", ask: true, sent: "yes" }]);
    expect(sent).toEqual(["D0MEMPHIS1|Quick rules question: What time on Jan 1?"]);
    expect((await db.select().from(actions).where(eq(actions.id, rec.action.id)))[0]!.status).toBe("confirmed");
    expect(await sendSubmittedPitches(db, sender, NOW)).toEqual([]);
    await close();
  });
});
