/**
 * The league's Slack talk on the League tab (Kyle, Oct 28 2026; docs/SLACK-INTEL.md): the hourly `hawks-league-talk`
 * snapshot shaped for the page, and the thumbs-up on a post: Operations drafts the Slack reply (and the WordPress post)
 * for the best open idea with that team, as one by-hand `trade_propose` row (Done / Skip on the to-do) that Kyle sends
 * and posts himself. Nothing is sent to Slack from here or anywhere else.
 */
import { SITE_ACTOR } from "@fa/core";
import { type Db, type FirstStep, recordIntent } from "@fa/db";
import { type LeagueIdea, draftTradePost } from "@fa/planner/nba-league";
import { type IdeaTalk, type LeagueTalk, type TalkPost, type TeamTalk, draftSlackReply } from "@fa/planner/nba-league-talk";
import { alreadyDraftedText, finishDraft, liveDraft, redraftAfter, redraftNote } from "./drafts";

export type { IdeaTalk, LeagueTalk, TalkPost, TeamTalk };

export const KIND_LABEL: Record<TalkPost["kind"], string> = { "trade-block": "Trade block", agent: "Agents", deal: "Finalized deal", "g-league-move": "G-League move", news: "League news", transaction: "Roster move", announcement: "Announcement", general: "General", dm: "DM", other: "Other" };
export const NEED_LABEL: Record<"G" | "F" | "C", string> = { G: "a guard", F: "a forward", C: "a center" };

/**
 * The posts to show: the window's, newest first, a team filter when one is set (its owners' posts, its DMs and the posts
 * that record a deal of its: the site's feed, the agents' signings), the quiet channels folded away.
 */
export function talkPosts(talk: LeagueTalk, f: { team?: string; kinds?: ReadonlyArray<TalkPost["kind"]> }, limit = 40): TalkPost[] {
  return talk.posts.filter((p) => (f.team ? p.teamId === f.team || p.withTeamId === f.team || (p.aboutTeamIds ?? []).includes(f.team) : true) && (f.kinds ? f.kinds.includes(p.kind) : true)).slice(0, limit);
}

/** A team's last sign of life in the window: its owners' last post or its newest deal. */
const lastActive = (t: TeamTalk) => Math.max(Date.parse(t.lastAt ?? "0") || 0, Date.parse(t.deals[0]?.at ?? "0") || 0);

/** Teams heard from (a post or a deal) in the window, the most recent first; the rest after, alphabetical. */
export function talkTeamsOrdered(talk: LeagueTalk, myTeamId: string | undefined): TeamTalk[] {
  const active = (t: TeamTalk) => t.posts > 0 || t.deals.length > 0;
  const heard = talk.teams.filter((t) => active(t) && t.teamId !== myTeamId).sort((a, b) => lastActive(b) - lastActive(a));
  const quiet = talk.teams.filter((t) => !active(t) && t.teamId !== myTeamId).sort((a, b) => a.name.localeCompare(b.name));
  return [...heard, ...quiet];
}

/** One deal for the team table: the feed's line from the team's side, else the players, else the post's start. */
export function dealText(d: TeamTalk["deals"][number]): string {
  return d.summary ?? (d.players.join(", ") || d.text.slice(0, 60));
}

/** One phrase of what a team says, for the map's "Says" column. */
export function saysText(t: TeamTalk | undefined): string {
  if (!t || (!t.shopping.length && !t.needs.length && !t.openToAll && !t.offers.length)) return "";
  const parts: string[] = [];
  if (t.openToAll) parts.push("listens on everyone");
  if (t.shopping.length) parts.push(`shopping ${t.shopping.map((s) => s.name).join(", ")}`);
  if (t.needs.length) parts.push(`wants ${t.needs.map((n) => NEED_LABEL[n]).join(" and ")}`);
  if (t.offers.length) parts.push(`offers ${t.offers.join(", ")}`);
  return parts.join("; ");
}

/** The best open idea with a post's team: one shopping a player it names first, then the best gain. */
export function ideaForPost(post: TalkPost, openIdeas: ReadonlyArray<LeagueIdea & { talk?: IdeaTalk }>): (LeagueIdea & { talk?: IdeaTalk }) | undefined {
  const teamId = post.teamId ?? post.withTeamId;
  if (!teamId) return undefined;
  const withTeam = openIdeas.filter((i) => i.teamId === teamId);
  const shopped = new Set(post.shopping.map((s) => s.id));
  return withTeam.find((i) => i.get.some((id) => shopped.has(id))) ?? withTeam[0];
}

const list = (xs: readonly string[]) => xs.join(" + ");

/**
 * 👍 on a post: Operations drafts the Slack reply with the idea and the WordPress post for when it is agreed; "send it"
 * goes on Kyle's to-do (a by-hand `trade_propose` row, Done / Skip). The same idea on the same day is one row.
 */
export async function likeTalkPost(db: Db, input: { leagueId: string; post: TalkPost; idea: LeagueIdea; myName: string; season: number; date: string }): Promise<{ ok: boolean; text: string; actionId?: string }> {
  const { idea, post } = input;
  const who = post.teamName ?? post.withTeamName ?? idea.teamName;
  const summary = `Reply to ${who} on Slack: ${list(idea.giveNames)} for ${list(idea.getNames)}`;
  const slackDraft = draftSlackReply(idea, post, input.myName);
  const draft = draftTradePost(idea, input.myName);
  const payload = { teamId: idea.teamId, give: [...idea.give], get: [...idea.get] };
  // The same idea liked on an earlier night, still open or made: that row answers, no second draft (audit BUG-151).
  const live = await liveDraft(db, input.leagueId, "trade_propose", payload, input.date);
  // The row and its step to the to-do are one transaction; a row found still `proposed` takes the step now (B-31).
  const step: FirstStep = { to: "alerted", actor: SITE_ACTOR, note: "Operations drafted the Slack reply and the WordPress post; Kyle sends and posts them himself" };
  const drafted = `${summary}: the reply is drafted on your to-do and on this page. Edit it, send it in Slack, then tap Done once the trade is made.`;
  if (live) {
    const f = await finishDraft(db, live, step);
    return { ok: true, text: f.placed ? drafted : alreadyDraftedText(f.status, live), actionId: live.id };
  }
  const recorded = await recordIntent(db, {
    leagueId: input.leagueId,
    period: { season: input.season, date: input.date },
    type: "trade_propose",
    payload,
    actor: SITE_ACTOR,
    reopenTerminal: redraftAfter,
    firstStep: step,
    note: "liked on the League tab (league talk)",
    explanation: {
      summary,
      slackDraft,
      draft,
      post: { id: post.id, at: post.at, author: post.author, channel: post.channel.name ?? post.channel.kind, text: post.text, ...(post.permalink ? { permalink: post.permalink } : {}) },
      todo: "Send the Slack reply yourself (edit it first); once agreed, post the WordPress draft and make the trade on Fantrax, then tap Done.",
      trade: { mePerGame: idea.mePerGame, themPerGame: idea.themPerGame, timeline: idea.timeline, salary: idea.salary },
    },
  });
  if (!recorded.placed) return { ok: true, text: alreadyDraftedText(recorded.action.status), actionId: recorded.action.id };
  return { ok: true, text: `${drafted}${await redraftNote(db, recorded)}`, actionId: recorded.action.id };
}
