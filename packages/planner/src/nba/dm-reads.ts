/**
 * Every DM to Kyle read (Kyle, Dec 3 2026: "any dm that is sent to me should be read and analyzed"; multiple choice:
 * "Push + chat", "All but acks", "Hourly, as now"). The hourly Slack read already parses every DM into League talk; an
 * offer, an inquiry and an answer in a trade conversation with a conflict each have their own push. Every other new DM
 * from another owner, an agent or the commissioner is one push per conversation per read (`dmPushes`), with the system's
 * read of it: what it is (a question to Kyle, an answer in an open trade talk, an agent's or the commissioner's word),
 * the players named with the contracts board's call on his own, League talk's news (a target shopped, a need a sell
 * fills), the open offer with that team and its conflicts, and the open commissioner questions its words touch. A DM
 * that only acknowledges ("Ok", "Thanks", an emoji) is read and listed, never pushed, unless it answers Kyle's question
 * or offer ("Yup" to "Would you do…?" is a yes). The full analysis, in the GM's format, is a Claude chat's: each one
 * starts with the DMs since the last (docs/SLACK-INTEL.md → Every DM). Templates over the parsed talk, no model; reads
 * only: nothing is posted.
 */
import { type TalkPost, type TalkPushContext, talkNewsLines } from "./league-talk";
import { type OfferRow, conflictLines, conversationKey, offerSummary } from "./open-offers";
import { type OfferPush, offerTime, teamShortName } from "./trade-offers";

/** DM pushes per read at most, beside the offers', inquiries', answers' and League talk's; the rest wait for the next. */
export const MAX_DM_PUSHES = 5;

/**
 * Whole messages that only acknowledge. A message is an ack when its words, emoji and punctuation left out, are one or
 * more of these in a row ("Ok thanks", "Sure thing", "Gotcha."); "No" and anything naming a player never are.
 */
const ACK_PHRASES = [
  "ok", "okay", "k", "kk", "cool", "yup", "yep", "yes", "yeah", "ya", "sure", "sure thing", "thanks", "thank you", "thx", "ty",
  "np", "no problem", "no worries", "got it", "gotcha", "sounds good", "sounds like a plan", "will do", "perfect", "great",
  "nice", "bet", "for sure", "appreciate it", "all good", "lol", "haha", "awesome", "word", "alright", "all right", "you too",
  "good luck", "hey", "hi", "hello", "hey there", "man", "bro", "sir",
].map((p) => p.split(" "));

const emojiFree = (text: string) =>
  text
    .replace(/:[a-z0-9_+'-]+:/gi, " ")
    .replace(/[\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}\u{FE0F}\u{200D}]/gu, " ")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

/** "Ok", "Thanks ", ":handshake:", "Sounds like a plan": nothing to read beyond the acknowledgement. */
export function isAck(text: string): boolean {
  const words = emojiFree(text).split(" ").filter(Boolean);
  if (!words.length) return true;
  // Can the words be covered by ack phrases, one after another?
  const ok: boolean[] = Array(words.length + 1).fill(false);
  ok[0] = true;
  for (let i = 0; i < words.length; i++) {
    if (!ok[i]) continue;
    for (const ph of ACK_PHRASES) if (ph.every((w, k) => words[i + k] === w)) ok[i + ph.length] = true;
  }
  return ok[words.length]!;
}

/** A post that asks Kyle something: a question mark, or the everyday asking words at its start. */
export const asksKyle = (text: string) => /\?/.test(text) || /^\s*(?:any|anyone|anybody|would you|could you|can you|do you|did you|are you|have you|what|how|when|where|why|which|who|let me know|lmk|lemme know)\b/i.test(text);

/** An open commissioner question (a ruleset provision `disputed` or `ask-commissioner`) and the words that touch it. */
export interface DmQuestion {
  id: string;
  /** The provision's summary, its first sentence used. */
  summary: string;
}

/**
 * The words that touch each open question, by provision id. A provision not listed is never matched (no guessing at its
 * words); add one here when a question is added to the ruleset.
 */
export const QUESTION_WORDS: Record<string, RegExp> = {
  buyouts: /\bbuy[ -]?outs?\b|\bstretch(?:ed|ing)?\b/i,
  "withheld-salary": /\bwith(?:held|hold(?:ing)?)\b|\bretain(?:ed|ing)?\b|\b(?:hold|holding|eat|eating|keep|keeping)\b[^.?!\n]{0,20}\bsalary\b|\bdead (?:money|cap|salary)\b|\b50 ?%/i,
  "two-ways-main-roster": /\btwo[- ]?ways?\b/i,
  "g-league-salaries": /\bg[- ]?league\b/i,
  "ir-eligibility": /\binjured reserve\b|\bIR\b|\bIL\b/,
  "tax-method": /\b(?:luxury )?tax\b|\bfees?\b/i,
  "lottery-draw": /\blottery\b|\bping ?pong\b/i,
  "apron2-one-for-many": /\bapron\b|\baggregat/i,
  "trade-band-basis": /\bapron\b|\b110 ?%|\b125 ?%/i,
  "tpmle-length": /\bTPMLE\b|\bmid[- ]?level\b|\bMLE\b/i,
  "pick-protection-open-points": /\bprotect(?:ed|ion|ions)\b|\btop[- ]?\d{1,2}\b[^.?!\n]{0,20}\bprotect/i,
};

/** The open questions a text touches, in the ruleset's order. */
export function questionsTouched(text: string, questions: readonly DmQuestion[]): DmQuestion[] {
  return questions.filter((q) => QUESTION_WORDS[q.id]?.test(text));
}

export interface DmPushContext {
  myTeamId: string;
  teams?: ReadonlyArray<{ name: string }>;
  /** Every post of the talk (the conversation's earlier posts tell whether an ack answers Kyle). */
  allPosts?: readonly TalkPost[];
  /** The contracts board's call on one of Kyle's players, as a phrase ("sell by Jan 15, $35.0M expiring"); none without a card. */
  boardCall?: (id: string) => string | undefined;
  /** The open offers list's rows (build E): the trade talk with the poster's team, its conflicts. */
  rows?: readonly OfferRow[];
  /** An agent account (slack.json `notTeams` that are agents), by the poster's Slack name. */
  isAgent?: (author: string) => boolean;
  /** The commissioner's team (Memphis); a Slack name with "Commish" or "Commissioner" counts too. */
  commissionerTeamId?: string;
  /** The open commissioner questions (the ruleset's `disputed` and `ask-commissioner` provisions). */
  questions?: readonly DmQuestion[];
  /** League talk's targets and sells, for its lines (a target shopped, a need a sell fills). */
  news?: Pick<TalkPushContext, "targets" | "sells">;
  league?: string;
}

export interface DmPush extends Omit<OfferPush, "teamId"> {
  teamId?: string;
  /** Every new post the push covers, acks included (all of them count as pushed once it is sent). */
  postIds: string[];
}

/** A conversation's new posts from one poster, oldest first. */
export interface DmGroup {
  key: string;
  posts: TalkPost[];
}

/** Kyle's new incoming DMs (a DM or group DM, never his own) grouped per conversation and poster, oldest first. */
export function dmGroups(posts: readonly TalkPost[]): DmGroup[] {
  const by = new Map<string, TalkPost[]>();
  for (const p of posts) {
    if (p.mine || p.kind !== "dm") continue;
    const key = `${conversationKey(p)}|${p.teamId ?? p.author}`;
    by.set(key, [...(by.get(key) ?? []), p]);
  }
  return [...by].map(([key, ps]) => ({ key, posts: ps.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)) })).sort((a, b) => Date.parse(a.posts[0]!.at) - Date.parse(b.posts[0]!.at));
}

const clip = (text: string, n: number) => {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};
const list = (xs: readonly string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const surname = (name: string) => name.trim().split(/\s+/).slice(1).join(" ") || name;

/** Does this ack answer Kyle: his post just before it in the conversation asked something or offered a trade? */
function answersKyle(p: TalkPost, all: readonly TalkPost[]): boolean {
  const key = conversationKey(p);
  const before = all.filter((x) => conversationKey(x) === key && Date.parse(x.at) < Date.parse(p.at)).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  return !!before?.mine && (asksKyle(before.text) || (/\bfor\b/i.test(before.text) && before.mentions.length > 0));
}

/** The messages of a group worth a push: not acks, or acks that answer Kyle's question or offer. */
export function substantive(g: DmGroup, all: readonly TalkPost[] = []): TalkPost[] {
  return g.posts.filter((p) => !isAck(p.text) || answersKyle(p, all));
}

/**
 * One push per conversation and poster with something to read (Kyle, Dec 3 2026: "All but acks"): the messages quoted
 * (Pacific time), what they read as, the players named, the trade talk with that team, the open questions it touches.
 * None for a group of acks only (its posts are still read and listed on the League tab).
 */
export function dmPush(g: DmGroup, ctx: DmPushContext): DmPush | undefined {
  const posts = substantive(g, ctx.allPosts ?? g.posts);
  if (!posts.length) return undefined;
  const first = posts[0]!;
  const newest = posts[posts.length - 1]!;
  const league = ctx.league ?? "hawks";
  const teamId = first.teamId;
  const agent = !teamId && !!ctx.isAgent?.(first.author);
  const commish = (!!teamId && teamId === ctx.commissionerTeamId) || /\bcommish\b|\bcommissioner\b/i.test(first.author);
  const team = teamId ? teamShortName(first.teamName ?? first.author, ctx.teams) : undefined;
  const owner = first.author.match(/\(([^)]+)\)/)?.[1]?.trim();
  const who = team ? `${team}${owner && !/^commish$/i.test(owner) ? ` (${owner})` : ""}${commish ? " (the commissioner)" : ""}` : first.author;
  const where = first.channel.kind === "group-dm" ? "group DM" : "DM";
  const text = posts.map((p) => p.text).join("\n");

  const lines: string[] = [];
  lines.push(`${who}, ${where}, ${offerTime(first.at)}${posts.length > 1 ? ` (${posts.length} messages)` : ""}:`);
  for (const p of posts.slice(0, 4)) lines.push(`"${clip(p.text, 280)}"`);
  if (posts.length > 4) lines.push(`…and ${posts.length - 4} more on the League tab.`);

  // What it reads as.
  const row = teamId ? ctx.rows?.find((r) => r.thread.teamId === teamId && r.status === "open") : undefined;
  if (agent) lines.push(`From an agent (${first.author}).`);
  if (posts.some((p) => asksKyle(p.text))) lines.push(`${team ?? first.author} is asking you something.`);
  if (row) {
    const o = row.offer;
    lines.push(`In your open trade talk with ${team}: ${row.by === "me" ? "your" : "their"} newest offer, ${o ? offerSummary(o) : "no longer in League talk"} (${offerTime(row.thread.offers[row.thread.offers.length - 1]!.at)}).`);
    lines.push(...conflictLines(row, ctx.teams));
  }

  // The players named: Kyle's with the board's call, the others with their team.
  const named = new Map<string, { name: string; teamId: string; teamName: string }>();
  for (const p of posts) for (const m of p.mentions) named.set(m.id, m);
  const mine = [...named].filter(([, m]) => m.teamId === ctx.myTeamId);
  const theirs = [...named].filter(([, m]) => m.teamId !== ctx.myTeamId);
  for (const [id, m] of mine) {
    const call = ctx.boardCall?.(id);
    lines.push(`${m.name} (yours)${call ? `: your contracts board says ${call}` : ""}.`);
  }
  if (theirs.length) lines.push(`Also named: ${list(theirs.map(([, m]) => `${m.name} (${teamShortName(m.teamName, ctx.teams)})`))}.`);
  const unmatched = [...new Set(posts.flatMap((p) => p.unmatched))];
  if (unmatched.length) lines.push(`Not matched to a player, never guessed: ${unmatched.join(", ")}.`);

  // An agent naming one of Kyle's players with money or years in it: Billy's quotes feed the grades.
  if (agent && mine.length && /\$\s?\d|\b\d+(?:\.\d+)?\s?(?:m|mil|million)\b|\b\d+\s?(?:years?|yrs?)\b/i.test(text)) {
    lines.push(`If these are ${list(mine.map(([, m]) => surname(m.name)))}'s extension numbers, they go in front-office.json quotes and the deals with ${mine.length === 1 ? "him" : "them"} are re-graded (a chat does it).`);
  }

  // League talk's news in a DM (a target shopped, a need a sell fills), which League talk no longer pushes on its own.
  if (ctx.news) for (const p of posts) lines.push(...talkNewsLines(p, ctx.news));

  // The open commissioner questions its words touch (an agent's or the commissioner's DM, or any that names one).
  const touched = questionsTouched(text, ctx.questions ?? []);
  if (touched.length) {
    lines.push(`${agent || commish ? "It may answer" : "It touches"} your open question${touched.length > 1 ? "s" : ""}: ${touched.map((q) => `${q.id} (${clip(q.summary.split(/(?<=\.)\s+(?=[A-Z"])/)[0] ?? q.summary, 140)})`).join("; ")}.`);
  }

  lines.push("Your next Claude chat gives every DM since the last one the full GM read.");
  const title = `DM from ${who}: "${clip(first.text, 70)}"`;
  const path = row ? `/l/${league}/trades#offers` : teamId ? `/l/${league}/league?fteam=${encodeURIComponent(teamId)}#talk` : `/l/${league}/league#talk`;
  return { postId: newest.id, ...(teamId ? { teamId } : {}), title, body: lines.join("\n"), path, postIds: g.posts.map((p) => p.id) };
}

/** The pushes for a read's new DMs, oldest conversation first; a group of acks only gets none. */
export function dmPushes(posts: readonly TalkPost[], ctx: DmPushContext): DmPush[] {
  return dmGroups(posts)
    .map((g) => dmPush(g, ctx))
    .filter((p): p is DmPush => !!p);
}
