/**
 * The League tab's league talk: the thumbs-up on a post drafts the Slack reply and the WordPress post as one by-hand
 * `trade_propose` row (Done / Skip), once; the idea picked for a post; the map's "says" phrase; a team heard from only
 * through its deals (the site's feed) listed with them, and its filter showing those posts.
 */
import { describe, expect, it } from "vitest";
import { actions, leagues, recordIntent } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import type { LeagueIdea } from "@fa/planner/nba-league";
import type { TalkPost, TeamTalk } from "@fa/planner/nba-league-talk";
import { eq } from "drizzle-orm";
import { dealText, ideaForPost, likeTalkPost, saysText, talkPosts, talkTeamsOrdered } from "../lib/league-talk";

const POR = "por0000000000001";
const idea = (get: string, getName: string, me: number): LeagueIdea => ({ teamId: POR, teamName: "Portland Trail Blazers", timeline: "middle", give: ["poole"], get: [get], giveNames: ["Jordan Poole"], getNames: [getName], shape: "1-for-1", mePerGame: me, themPerGame: 0.2, meBySeason: [], themBySeason: [], salary: { verdict: "unchecked" } });
const post: TalkPost = {
  id: "C1:1793194269.000100",
  at: "2026-10-28T13:31:09.000Z",
  channel: { id: "C1", name: "tradeblock", kind: "channel" },
  kind: "trade-block",
  author: "Portland Trailblazers (Logan)",
  teamId: POR,
  teamName: "Portland Trail Blazers",
  mine: false,
  text: "Really looking to cut deals on Keegan Murray",
  permalink: "https://x.slack.com/archives/C1/p1761658269000100",
  shopping: [{ id: "murray", name: "Keegan Murray", teamId: POR, teamName: "Portland Trail Blazers" }],
  wants: [],
  mentions: [{ id: "murray", name: "Keegan Murray", teamId: POR, teamName: "Portland Trail Blazers" }],
  needs: [],
  offers: [],
  openToAll: false,
  unmatched: [],
};

describe("league talk on the site", () => {
  it("picks the idea getting a player the post shops, else the best with that team", () => {
    const best = idea("simons", "Anfernee Simons", 1.4);
    const shopped = idea("murray", "Keegan Murray", 0.9);
    expect(ideaForPost(post, [best, shopped])).toBe(shopped);
    expect(ideaForPost({ ...post, shopping: [] }, [best, shopped])).toBe(best);
    expect(ideaForPost({ ...post, teamId: undefined, teamName: undefined }, [best])).toBeUndefined();
    expect(ideaForPost({ ...post, kind: "dm", teamId: undefined, withTeamId: POR }, [best])).toBe(best);
  });

  it("a thumbs-up drafts the Slack reply and the WordPress post on the to-do, once", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values([{ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" }]);
    const r = await likeTalkPost(db, { leagueId: "hawks", post, idea: idea("murray", "Keegan Murray", 0.9), myName: "Atlanta Hawks", season: 2027, date: "2026-10-28" });
    expect(r.ok).toBe(true);
    expect(r.text).toBe("Reply to Portland Trail Blazers on Slack: Jordan Poole for Keegan Murray: the reply is drafted on your to-do and on this page. Edit it, send it in Slack, then tap Done once the trade is made.");
    const rows = await db.select().from(actions).where(eq(actions.leagueId, "hawks"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ type: "trade_propose", status: "alerted", payload: { teamId: POR, give: ["poole"], get: ["murray"] } });
    const x = rows[0]!.explanation as { summary: string; slackDraft: string; draft: string; todo: string; post: { id: string; permalink?: string } };
    expect(x.slackDraft.startsWith("Hey Logan, saw your post in #tradeblock about Keegan Murray. Would you do Keegan Murray for Jordan Poole?")).toBe(true);
    expect(x.draft).toContain("Trade: Atlanta Hawks / Portland Trail Blazers");
    expect(x.todo).toContain("Send the Slack reply yourself");
    expect(x.post).toMatchObject({ id: post.id, permalink: post.permalink });
    const again = await likeTalkPost(db, { leagueId: "hawks", post, idea: idea("murray", "Keegan Murray", 0.9), myName: "Atlanta Hawks", season: 2027, date: "2026-10-28" });
    expect(again).toMatchObject({ ok: true, text: "Already on your to-do.", actionId: rows[0]!.id });
    expect(await db.select().from(actions)).toHaveLength(1);
    await close();
  });

  it("says what a team says in one phrase", () => {
    const t: TeamTalk = { teamId: POR, name: "Portland Trail Blazers", owners: [], posts: 2, shopping: [{ id: "murray", name: "Keegan Murray", teamId: POR, teamName: "Portland Trail Blazers", at: "2026-10-28T13:31:09.000Z", postId: "x" }], needs: ["G"], offers: ["picks"], openToAll: true, deals: [], dms: 0 };
    expect(saysText(t)).toBe("listens on everyone; shopping Keegan Murray; wants a guard; offers picks");
    expect(saysText({ ...t, shopping: [], needs: [], offers: [], openToAll: false })).toBe("");
    expect(saysText(undefined)).toBe("");
  });

  it("lists a team heard from only through its deals, and its filter shows the posts that record them", () => {
    const GSW = "gsw0000000000001";
    const team = (teamId: string, name: string, over: Partial<TeamTalk> = {}): TeamTalk => ({ teamId, name, owners: [], posts: 0, shopping: [], needs: [], offers: [], openToAll: false, deals: [], dms: 0, ...over });
    const trade = { at: "2026-11-19T22:24:01.000Z", text: ":left_right_arrow: *Trade* — …", players: ["Ja Morant"], postId: "w1", type: "trade" as const, summary: "Traded Spencer Jones to Portland Trail Blazers for Ja Morant" };
    const feedPost: TalkPost = { ...post, id: "w1", at: trade.at, channel: { id: "CW", name: "woj-bombs", kind: "channel" }, kind: "news", author: "WOJ Bombs", teamId: undefined, teamName: undefined, shopping: [], mentions: [], aboutTeamIds: [GSW, POR] };
    const talk = {
      generatedAt: "2026-11-22T19:00:00.000Z", since: "2026-10-23", days: 30, unmatchedOwners: [], channels: [], agentPosts: [], notes: [],
      posts: [feedPost, post],
      teams: [team("bos", "Boston Celtics"), team(GSW, "Golden State Warriors", { deals: [trade] }), team(POR, "Portland Trail Blazers", { posts: 1, lastAt: post.at, deals: [trade] })],
    };
    // Golden State never posted, but traded on Nov 19: listed first (its newest sign of life), Boston last (quiet).
    expect(talkTeamsOrdered(talk, undefined).map((t) => t.teamId)).toEqual([GSW, POR, "bos"]);
    expect(talkPosts(talk, { team: GSW }).map((p) => p.id)).toEqual(["w1"]);
    expect(talkPosts(talk, { team: POR }).map((p) => p.id)).toEqual(["w1", post.id]);
    expect(dealText(trade)).toBe("Traded Spencer Jones to Portland Trail Blazers for Ja Morant");
    expect(dealText({ at: trade.at, text: "Call up Javon Small", players: ["Javon Small"], postId: "c1" })).toBe("Javon Small");
    expect(dealText({ at: trade.at, text: "Call up Pierre", players: [], postId: "c2" })).toBe("Call up Pierre");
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

describe("a thumbs-up on a post whose step to the to-do never happened (audit B-31)", () => {
  it("puts the stranded row on the to-do, the same night or a later one", async () => {
    for (const date of ["2026-10-28", "2026-10-29"]) {
      const like = (db: Awaited<ReturnType<typeof openMemoryDb>>["db"], on = "2026-10-28") => likeTalkPost(db, { leagueId: "hawks", post, idea: idea("murray", "Keegan Murray", 0.9), myName: "Atlanta Hawks", season: 2027, date: on });
      const { db, close, strandedId } = await stranded(like, { id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" });
      const r = await like(db, date);
      expect(r).toMatchObject({ ok: true, actionId: strandedId, text: expect.stringContaining("the reply is drafted on your to-do") });
      expect(await db.select({ id: actions.id, status: actions.status }).from(actions)).toEqual([{ id: strandedId, status: "alerted" }]);
      expect((await like(db, date)).text).toBe("Already on your to-do.");
      await close();
    }
  });
});
