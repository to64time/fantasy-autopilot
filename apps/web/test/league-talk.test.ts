/**
 * The League tab's league talk: the thumbs-up on a post drafts the Slack reply and the WordPress post as one by-hand
 * `trade_propose` row (Done / Skip), once; the idea picked for a post; the map's "says" phrase.
 */
import { describe, expect, it } from "vitest";
import { actions, leagues } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import type { LeagueIdea } from "@fa/planner/nba-league";
import type { TalkPost, TeamTalk } from "@fa/planner/nba-league-talk";
import { eq } from "drizzle-orm";
import { ideaForPost, likeTalkPost, saysText } from "../lib/league-talk";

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
});
