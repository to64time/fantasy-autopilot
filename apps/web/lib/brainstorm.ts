/**
 * The Hawks' Brainstorm page (Kyle, Oct 31 2026; docs/TRADE-BRAINSTORM.md): the nightly `hawks-brainstorm` snapshot
 * and the two buttons on a version. A thumbs-up is Operations' draft (a by-hand `trade_propose` row, Done / Skip on the
 * to-do, carrying the WordPress post and the Slack message Kyle sends and posts himself) and a "up" reaction; a
 * thumbs-down is one reason (`leagues.settings.tradeReactions`) the next night's ideas follow. Nothing is sent from here.
 */
import { SITE_ACTOR } from "@fa/core";
import { type Db, type FirstStep, recordIntent, recordTradeReaction } from "@fa/db";
import { type Brainstorm, type BrainstormIdea, type BrainstormVersion, type ReactionReason, REACTION_REASONS, draftBrainstormPost, draftBrainstormSlack } from "@fa/planner/nba-brainstorm";
import type { HawksTradeRules } from "@fa/planner/nba-trade-rules";
import type { LeagueMoveResult } from "./hawks-league";
import { alreadyDraftedText, finishDraft, liveDraft, redraftAfter, redraftNote } from "./drafts";

/** The worker's snapshot (`apps/worker/src/lib/hawks-brainstorm.ts` `BrainstormSnapshot`). */
export interface BrainstormSnapshot extends Brainstorm {
  date: string;
  generatedAt: string;
  myTeamId: string;
  myName: string;
  rules: Pick<HawksTradeRules, "weights" | "untouchable" | "sell" | "withhold" | "maxPerSide"> & { perGroup: number };
  salaries: string;
}

export const REASON_LABEL: Record<ReactionReason, string> = { "gives-too-much": "Gives too much", "wrong-player": "Wrong player", "wrong-team": "Wrong team", "not-now": "Not now" };
export const isReason = (x: string): x is ReactionReason => (REACTION_REASONS as readonly string[]).includes(x);

/** The idea and version a button names, found again in the latest snapshot (the form is never trusted for players). */
export function findVersion(snap: BrainstormSnapshot, key: string, label: string): { idea: BrainstormIdea; version: BrainstormVersion } | undefined {
  const idea = snap.ideas.find((i) => i.key === key);
  const version = idea?.versions.find((v) => v.label === label);
  return idea && version ? { idea, version } : undefined;
}

const list = (xs: readonly string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : (xs[0] ?? ""));

/** 👍: the drafts on the to-do (by hand); the same version twice the same day is one row. */
export async function likeBrainstormVersion(db: Db, input: { leagueId: string; snap: BrainstormSnapshot; idea: BrainstormIdea; version: BrainstormVersion; season: number; now?: Date }): Promise<LeagueMoveResult> {
  const { idea, version: v, snap } = input;
  const summary = `Post on WordPress: ${snap.myName} give ${list(v.giveNames)} to ${idea.teamName} for ${list(v.getNames)} (the ${v.label} version)`;
  const draft = draftBrainstormPost(idea, v, snap.myName);
  const slack = draftBrainstormSlack(idea, v);
  const payload = { teamId: idea.teamId, give: [...v.give], get: [...v.get], ...(v.withheld ? { withheld: v.withheld } : {}) };
  const reaction = { key: idea.key, kind: idea.kind, teamId: idea.teamId, teamName: idea.teamName, focus: idea.focus.name, reason: "up", date: snap.date } as const;
  // The same version liked on an earlier night, still open or made: that row answers, no second draft (audit BUG-151).
  const live = await liveDraft(db, input.leagueId, "trade_propose", payload, snap.date);
  // The row and its step to the to-do are one transaction; a row found still `proposed` takes the step now (B-31).
  const step: FirstStep = { to: "alerted", actor: SITE_ACTOR, note: "Operations drafted the WordPress post and the Slack message; Kyle sends, posts and makes the trade himself" };
  const drafted = `${summary}: the drafts are on your to-do. Send the Slack message, then post on WordPress and make the trade on Fantrax, then tap Done.`;
  if (live) {
    await recordTradeReaction(db, input.leagueId, reaction, SITE_ACTOR, input.now);
    const f = await finishDraft(db, live, step);
    return { ok: true, text: f.placed ? drafted : alreadyDraftedText(f.status, live), actionId: live.id };
  }
  const recorded = await recordIntent(db, {
    leagueId: input.leagueId,
    period: { season: input.season, date: snap.date },
    type: "trade_propose",
    payload,
    actor: SITE_ACTOR,
    reopenTerminal: redraftAfter,
    firstStep: step,
    note: `liked on the Brainstorm page (${idea.kind}, ${v.label})`,
    explanation: { summary, draft, slackDraft: slack, trade: { mePerGame: v.mePerGame, mePerGameToday: v.mePerGameToday, themPerGame: v.themPerGame, timeline: idea.timeline, salary: v.salary, version: v.label, kind: idea.kind } },
  });
  await recordTradeReaction(db, input.leagueId, reaction, SITE_ACTOR, input.now);
  if (!recorded.placed) return { ok: true, text: alreadyDraftedText(recorded.action.status), actionId: recorded.action.id };
  return { ok: true, text: `${drafted}${await redraftNote(db, recorded)}`, actionId: recorded.action.id };
}

const REASON_TEXT: Record<ReactionReason, string> = {
  "gives-too-much": "the price goes up next time",
  "wrong-player": "that player stays out of it next time",
  "wrong-team": "that team ranks lower next time",
  "not-now": "hidden for 14 days",
};

/** 👎 with one reason; tomorrow's ideas follow it. */
export async function reactToBrainstorm(db: Db, input: { leagueId: string; snap: BrainstormSnapshot; idea: BrainstormIdea; reason: ReactionReason; player?: string; now?: Date }): Promise<LeagueMoveResult> {
  const { idea } = input;
  if (input.reason === "wrong-player" && !input.player) return { ok: false, text: "Pick the player who is wrong for this one." };
  const r = await recordTradeReaction(db, input.leagueId, { key: idea.key, kind: idea.kind, teamId: idea.teamId, teamName: idea.teamName, focus: idea.focus.name, reason: input.reason, ...(input.player ? { player: input.player } : {}), date: input.snap.date }, SITE_ACTOR, input.now);
  if (!r.created) return { ok: true, text: "Already noted." };
  return { ok: true, text: `${REASON_LABEL[input.reason]} (${idea.teamName}, ${idea.focus.name}): ${REASON_TEXT[input.reason]}, from tonight's brainstorm on.` };
}
