/**
 * The daily GM session (Kyle, Dec 8 2026: "lets do 1 and 3", 1 being "a scheduled Claude run each day that reads your
 * DMs, handles replies and negotiations, and writes up rulings"; his cards: "One tap each, sent as you", "Morning, about 9:15 AM
 * PT"; docs/GM-SESSION.md). A Claude session on this repo, started by a claude.ai scheduled task on Kyle's own plan
 * ($0), reads the stored league talk and the boards, gives each conversation the GM's read, and writes ONE output: the
 * JSON below, stored as a `gm-session-draft` snapshot with a `gm-session` read request. It sends nothing itself and has
 * no Slack connector. The worker's intake (apps/worker/src/lib/gm-session.ts) checks every reply here and in
 * `@fa/autopilot` decide, grades every trade with the Brainstorm's own `gradeTrade` and the CBA's salary check, and only
 * then records each reply as a `trade_propose` row behind Kyle's Approve; his tap sends it from his Slack as him.
 *
 * This module is pure: the output's schema, the checks a reply must pass against the talk, the pushes, the SQL the
 * session submits with, and the weekly report's lines. Nothing here decides a trade's worth: that is the grade's.
 */
import { z } from "zod";
import { protectedLastName, protectedNamedIn, protectedNameWords } from "@fa/core";
import { conditionLine, nbaNameKey } from "./league";
import type { TalkPost } from "./league-talk";
import type { TradeOffer } from "./trade-offers";

/** The snapshot the session writes (source `claude`): its output, untouched. */
export const GM_DRAFT_KIND = "gm-session-draft";
/** The read request that hands it to the worker (target = the draft snapshot's id), and the record the intake stores. */
export const GM_REQUEST_KIND = "gm-session";
export const GM_RECORD_KIND = "gm-session";
/** Replies a session may draft at most; the rest are refused with this reason (Kyle sees them on the site). */
export const MAX_GM_REPLIES = 5;
/** A reply is short and to the point (Kyle, Dec 6 2026: "short and to the point"). */
export const GM_REPLY_MAX_CHARS = 300;
/** A post older than this gets no drafted reply: Kyle answers it himself if it still matters. */
export const GM_REPLY_MAX_AGE_MS = 72 * 3_600_000;
/** The most a counter may cost the other team a game by our numbers (the Brainstorm's `BEST_FOR_YOU_SLACK`): asks stay realistic (Kyle, Dec 8 2026: "way too much"). */
export const GM_REALISTIC_SLACK = 1;

/**
 * What a reply is. `dm_reply`: words only (an answer, a "not right now", a question back), never a trade; `trade_counter`:
 * proposes a trade (give / get named); `trade_accept`: accepts one of their offer's versions as written; `offer_decline`:
 * turns an offer down, naming no trade.
 */
export const GM_REPLY_KINDS = ["dm_reply", "trade_counter", "trade_accept", "offer_decline"] as const;
export type GmReplyKind = (typeof GM_REPLY_KINDS)[number];
export const GM_ACTIONS = ["reply", "wait", "none", "kyle"] as const;
export type GmAction = (typeof GM_ACTIONS)[number];

const POST_ID = /^[CDG][A-Z0-9]{6,12}:\d+\.\d+$/;
const CONV_ID = /^[CDG][A-Z0-9]{6,12}$/;
const DM_ID = /^D[A-Z0-9]{6,12}$/;

const replySchema = z
  .object({
    /** The other owner's post it answers (`<conversation>:<ts>`, as the talk ids it). */
    replyTo: z.string().regex(POST_ID, "a post id from the talk (<conversation>:<ts>)"),
    kind: z.enum(GM_REPLY_KINDS),
    /** The exact message Approve sends, as Kyle. */
    text: z.string().trim().min(2).max(GM_REPLY_MAX_CHARS),
    /** Kyle's side, then theirs: player names and picks ("2030 1st (MEM)") exactly as the boards name them. */
    give: z.array(z.string().trim().min(1)).max(6).default([]),
    get: z.array(z.string().trim().min(1)).max(6).default([]),
    /** One or two lines for Kyle's push: why this reply. */
    why: z.string().trim().max(600).optional(),
  })
  .strict();

const conversationSchema = z
  .object({
    /** The Slack conversation (a DM is D…). */
    conv: z.string().regex(CONV_ID, "a Slack conversation id"),
    team: z.string().trim().max(80).optional(),
    /** The GM's full read: decision, why, the downside, what would change it. */
    read: z.string().trim().min(1).max(1500),
    /** reply = a drafted reply below; wait = nothing yet (say why in the read); none = nothing to answer; kyle = his to answer himself. */
    action: z.enum(GM_ACTIONS),
    reply: replySchema.optional(),
  })
  .strict()
  .refine((c) => (c.action === "reply") === !!c.reply, { message: "a reply goes with action \"reply\", and only with it" });

const rulingSchema = z
  .object({
    /** The commissioner's post (`<conversation>:<ts>`). */
    postId: z.string().regex(POST_ID, "a post id from the talk (<conversation>:<ts>)"),
    /** The open questions it may answer (`leagues/hawks/admin-desk.json` ids). */
    questionIds: z.array(z.string().trim().min(1)).min(1).max(5),
    /** What it settles, in a sentence or two. Never a ruling by itself: Kyle confirms on the Admin tab. */
    read: z.string().trim().min(1).max(800),
  })
  .strict();

export const gmSessionSchema = z
  .object({
    version: z.literal(1),
    ranAt: z.iso.datetime({ offset: true }),
    /** The newest post the session read: the next session (and every chat) starts after it. */
    readThrough: z.iso.datetime({ offset: true }),
    /** The day in a few sentences, for Kyle's push and the site. */
    summary: z.string().trim().min(1).max(800),
    conversations: z.array(conversationSchema).max(30),
    rulings: z.array(rulingSchema).max(10).default([]),
    /** Draft PRs the session opened for rulings Kyle confirmed (never merged by it). */
    rulingPrs: z.array(z.object({ url: z.url(), postIds: z.array(z.string().regex(POST_ID)).max(10) }).strict()).max(5).default([]),
    /** Anything else for the week's report (a deadline, a pattern in an owner's answers). */
    notes: z.array(z.string().trim().min(1).max(300)).max(10).default([]),
  })
  .strict();

export type GmSession = z.infer<typeof gmSessionSchema>;
export type GmConversation = GmSession["conversations"][number];
export type GmReply = NonNullable<GmConversation["reply"]>;
export type GmRuling = GmSession["rulings"][number];

/** Parse the session's output; every problem is named, so a bad output is refused whole, never half-taken. */
export function parseGmSession(raw: unknown): { session?: GmSession; errors: string[] } {
  const r = gmSessionSchema.safeParse(raw);
  if (r.success) {
    const convs = r.data.conversations.map((c) => c.conv);
    const twice = convs.filter((c, i) => convs.indexOf(c) !== i);
    if (twice.length) return { errors: [`conversations listed twice: ${[...new Set(twice)].join(", ")}`] };
    return { session: r.data, errors: [] };
  }
  return { errors: r.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`) };
}

/** Words a message as Kyle never carries: it speaks as him (Kyle, Dec 6 2026: "not say sent using claude"). */
const NOT_KYLE = /\b(claude|chatgpt|anthropic|a\.?i\.? assistant|my assistant|autopilot|bot)\b/i;
/** Mentions, channel pings and links: a DM reply names nobody else and links nothing. */
const PINGS = /<[@!#]|@here|@channel|@everyone|https?:\/\/|www\./i;
/** A `dm_reply` that reads as a trade: it must go as a trade kind, so the grade and the salary check see it. */
const TRADE_WORDS = /\bwould you (do|take|consider)\b|\bhow about\b|\bdeal[:!.]|\bi'?ll accept\b|\bfor (your|my) (20\d\d|1st|2nd|first|second)\b|\b(1st|2nd)[- ]round(er)?\b|\b20\d\d (1st|2nd)\b/i;

export interface GmReplyCheck {
  ok: boolean;
  reasons: string[];
  /** Where it goes (Kyle's DM with that owner), and who. */
  to?: string;
  teamId?: string;
  team?: string;
  /** The post it answers. */
  post?: TalkPost;
  /** The offer open in that DM, if one is (`offerInDm`): the push says so, whatever the reply's kind (audit X-17). */
  offer?: GmReplyOffer;
}

/** A post in the DM read as a trade offer to Kyle, as the reply's push and the agreement check see it (audit X-17). */
export interface GmReplyOffer {
  postId: string;
  at: string;
  /** It is the post the reply answers (else an earlier one in the same DM, within `GM_REPLY_MAX_AGE_MS`). */
  answered: boolean;
  /** What it asks of Kyle (his players, then his picks) and what he would get, across its versions. */
  asks: string[];
  gets: string[];
  /** Read by its words alone (`namesATrade`): the offer reader did not take it, so what it asks is not known. */
  byWords?: boolean;
}

/** What the worker knows that the words are checked against (audit S-02). */
export interface GmReplyContext {
  /** Kyle's protected players (`autopilot.json` `limits.untouchable`): no drafted message names one, whatever its kind. */
  untouchable?: readonly string[];
  /**
   * The players on the two rosters (Kyle's and that owner's), by name. Without it (no league map stored) a word with a
   * capital inside a sentence stands for a player, which refuses more.
   */
  rosterNames?: readonly string[];
  /**
   * The offer reader's offers (the stored talk's `offers`): a plain reply that agrees while one of them is open in that
   * DM is refused, since an accept goes as `trade_accept`, graded (audit X-17). Without them, a post whose words propose
   * a trade (`namesATrade`) stands for one.
   */
  offers?: ReadonlyArray<Pick<TradeOffer, "id" | "at" | "channel" | "versions">>;
}

const isPickName = (n: string) => /\b(1st|2nd)\b/i.test(n);
/** A pick in a message's words: a year, "1st", "first-round", "a first", "pick", "swap". */
const PICK_WORDS = /\b20[2-4]\d\b|\b(1st|2nd)s?\b|\b(first|second)[- ]round(er)?s?\b|\b(firsts|seconds|picks?|swaps?)\b|\b(a|an|my|your|the|two|three|2|3|another|future) (first|second)\b/i;
/** An offer in a message's words: someone sends, gives, trades or takes something. */
const OFFER_WORDS = /\b(i'?d|i would|i'?ll|i will|i can|i could|we could|we can|would you|could you|will you|can you|you could|you can|let'?s|lets)\s+(also\s+|just\s+|still\s+|happily\s+|gladly\s+)?(send|give|trade|swap|move|deal|offer|do|take|include|add|throw in|part with)\b|\bstraight up\b|\bin exchange\b|\bin return\b|\band it'?s done\b|\bcounter\b/i;

/**
 * Words that agree to something ("sounds good, send it over", "I'm in", "we have an agreement"): from a plain reply to
 * an offer they are an accept in all but name (audit X-17). Negated forms ("can't accept", "not a deal") are set aside
 * first (`NOT_AGREE`).
 */
const AGREE_WORDS = /\b(sounds? (good|great|fair|right|fine)|let'?s (do|make) (it|this|that|a deal)|lets (do|make) (it|this|that)|i'?m in\b|count me in|works for me|(that|this|it) works|(we have|we'?ve got|it'?s|that'?s|you have|you'?ve got) (a deal|an agreement|a trade)|agreed?\b|deal\b|send (it|that|the trade|the offer)|hit accept|accept(ed|ing)?\b|you got it|i'?m good with|fine by me|happy to (do|make)|yes\b|yeah\b|yep\b|yup\b|sure\b|ok(ay)?\b|absolutely\b|i'?ll take (it|that|this)|go ahead)/i;
const NOT_AGREE = /\b(can'?t|cannot|won'?t|wouldn'?t|couldn'?t|don'?t|not|no|never)\s+(really\s+|quite\s+)?(accept|agree|do (it|this|that)|a deal|deal|make (it|this|that) work)\b|\bno deal\b/gi;

/** Whether a message agrees to something, its negated forms set aside (audit X-17). */
export function readsAsAgreement(text: string): boolean {
  return AGREE_WORDS.test(text.replace(/[’‘`]/g, "'").replace(NOT_AGREE, " "));
}

/**
 * Words that plainly turn an offer down ("no thanks", "I'll pass", "not interested", "can't do that one") or put it off
 * ("not right now", "let me think about it", "I'll get back to you", "after the weekend").
 */
const DECLINE_OR_DEFER = /\b(no,? thanks?|no thank you|nope|i'?ll pass|i'?m (going to|gonna) pass|(going to|gonna|have to|will|i) pass\b|pass on (it|this|that)|not (right )?now|not (at|for) (this time|the moment|now)|not (really |too |that )?interested|not for me|not looking to|not (quite )?there|no deal|(can'?t|cannot|won'?t|wouldn'?t|couldn'?t) (accept|agree|do (it|this|that|one)|make (it|this|that) work)|hold(ing)? off|let me (think|look|sleep|check|mull|get back|circle back|talk)|i'?ll (think|get back|circle back|look|let you know|check|mull)|get back to you|circle back|need (some )?(time|a (day|few days))|think (about|on|it over)|after the (weekend|game|games|holidays?|deadline)|not yet|not ready|i'?m good,? thanks|(have to|got to|gotta|i'?ll|i will|going to|gonna) decline|turn(ing)? (it|this|that) down)\b/i;

/**
 * Whether a plain reply only turns an offer down or puts it off (audit BUG-005): it has words that do (`DECLINE_OR_DEFER`)
 * and none that agree. While an offer is open in the DM, any other plain reply is refused: a yes in other words ("I'm
 * down", "Bet", "Lock it in") is not on any list, so the rule is inverted rather than the list grown.
 */
export function onlyDeclinesOrDefers(text: string): boolean {
  const t = text.replace(/[’‘`]/g, "'");
  return DECLINE_OR_DEFER.test(t) && !readsAsAgreement(t);
}

/**
 * The offer open in the DM a reply goes to (audit X-17): the offer reader's offer from the post it answers, else its
 * newest one in that DM within `GM_REPLY_MAX_AGE_MS`; without one, another owner's post there whose words propose a
 * trade (`namesATrade`). Undefined = no offer is open there.
 */
export function offerInDm(conv: Pick<GmConversation, "conv">, reply: Pick<GmReply, "replyTo">, posts: readonly TalkPost[], now: Date, ctx: GmReplyContext = {}): GmReplyOffer | undefined {
  const recent = (at: string) => now.getTime() - Date.parse(at) <= GM_REPLY_MAX_AGE_MS;
  const newest = <T extends { at: string }>(xs: T[]) => [...xs].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  const read = (ctx.offers ?? []).filter((o) => o.channel.id === conv.conv && recent(o.at));
  const offer = read.find((o) => o.id === reply.replyTo) ?? newest(read);
  if (offer) {
    const all = (side: "giveNames" | "getNames") => [...new Set(offer.versions.flatMap((v) => v[side]))];
    return { postId: offer.id, at: offer.at, answered: offer.id === reply.replyTo, asks: all("giveNames"), gets: all("getNames") };
  }
  const worded = posts.filter((p) => !p.mine && p.channel.id === conv.conv && recent(p.at) && namesATrade(p.text, ctx.rosterNames));
  const post = worded.find((p) => p.id === reply.replyTo) ?? newest(worded);
  return post ? { postId: post.id, at: post.at, answered: post.id === reply.replyTo, asks: [], gets: [], byWords: true } : undefined;
}

/** The words of a message, a possessive set aside ("Poeltl's" is "poeltl"). */
const messageWords = (text: string) => protectedNameWords(text.replace(/['’‘`]s?(?![a-z])/gi, " "));

/** Words that start with a capital inside a sentence: what stands for a player when no roster is at hand. */
function capitalWords(text: string): string[] {
  const out: string[] = [];
  for (const sentence of text.split(/[.!?\n]+/)) {
    const words = sentence.trim().split(/\s+/).slice(1);
    for (const w of words) if (/^[A-Z][a-z]/.test(w)) out.push(...protectedNameWords(w));
  }
  return out.filter((w) => w !== "i" && w.length > 1);
}

/**
 * Whether a message's words propose a trade (audit S-02): it names an asset (a player on either roster, or a pick) and
 * either offers something ("I'd send you", "straight up") or sets an asset against another with "for" ("Smith for
 * Jones", "a first for Banchero"). Thanks "for" something, or a player named with no exchange, is not a trade.
 */
export function namesATrade(text: string, rosterNames?: readonly string[]): boolean {
  const words = messageWords(text);
  const players = new Set(rosterNames ? rosterNames.filter((n) => !isPickName(n)).map(protectedLastName).filter((l) => l.length > 1) : capitalWords(text));
  const pickAt = (i: number) => PICK_WORDS.test(words.slice(Math.max(0, i - 1), i + 1).join(" ")) || PICK_WORDS.test(words[i]!);
  const asset = words.map((w, i) => players.has(w) || pickAt(i));
  if (!asset.some(Boolean)) return false;
  if (OFFER_WORDS.test(text.replace(/[’‘`]/g, "'"))) return true;
  for (let i = 0; i < words.length; i++) {
    if (words[i] !== "for") continue;
    const before = asset.slice(Math.max(0, i - 4), i).some(Boolean);
    const after = asset.slice(i + 1, i + 6).some(Boolean);
    if (before && after) return true;
  }
  return false;
}

/**
 * The checks a reply passes before anything is graded: it answers another owner's post in Kyle's one-to-one DM with
 * him (an owner the talk matched, never guessed), posted within `GM_REPLY_MAX_AGE_MS`, that Kyle has not answered
 * since; its words speak as Kyle (no AI, no pings, no links) and fit its kind. `posts` is the newest talk's.
 *
 * The words are checked as well as the fields (audit S-02, B-45): no message names a protected player; a reply or a
 * decline proposes no trade; a counter or an accept names every graded player (by last name, a suffix set aside) and
 * pick (its year and round), and no other player of the two rosters and no other pick, so what Approve sends is the
 * trade that was graded.
 */
export function checkGmReply(conv: Pick<GmConversation, "conv">, reply: GmReply, posts: readonly TalkPost[], now: Date, ctx: GmReplyContext = {}): GmReplyCheck {
  const reasons: string[] = [];
  if (!DM_ID.test(conv.conv)) reasons.push("only a one-to-one DM gets a drafted reply (the send token posts to one owner's DM)");
  if (!reply.replyTo.startsWith(`${conv.conv}:`)) reasons.push(`its post ${reply.replyTo} is not in ${conv.conv}`);
  const post = posts.find((p) => p.id === reply.replyTo);
  if (!post) reasons.push(`post ${reply.replyTo} is not in the stored talk (the hourly Slack read): never guessed`);
  else {
    if (post.mine) reasons.push("that post is Kyle's own");
    if (!post.withTeamId) reasons.push("the owner of that DM is not matched to a team: never guessed");
    const age = now.getTime() - Date.parse(post.at);
    if (age > GM_REPLY_MAX_AGE_MS) reasons.push(`the post is ${Math.round(age / 3_600_000)} hours old (a drafted reply only within ${GM_REPLY_MAX_AGE_MS / 3_600_000})`);
    const answered = posts.find((p) => p.mine && p.channel.id === post.channel.id && Date.parse(p.at) > Date.parse(post.at));
    if (answered) reasons.push(`Kyle answered after it (${answered.at}): "${answered.text.slice(0, 80)}"`);
    // They wrote again after it (audit BUG-016): a reply to the older post would ignore the newer one ("never mind").
    const again = posts.filter((p) => !p.mine && p.id !== post.id && p.channel.id === post.channel.id && Date.parse(p.at) > Date.parse(post.at)).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
    if (again) reasons.push(`they posted again after it (${again.at}): "${again.text.slice(0, 80)}"; a reply answers their newest post`);
  }
  if (NOT_KYLE.test(reply.text)) reasons.push("the message must speak as Kyle (no mention of Claude, an assistant, a bot or the autopilot)");
  if (PINGS.test(reply.text)) reasons.push("no mentions, channel pings or links in a reply");
  const kept = protectedNamedIn(reply.text, ctx.untouchable ?? []);
  if (kept) reasons.push(`the message names ${kept}, who is untouchable: Kyle writes any message about him himself`);
  const trade = reply.kind === "trade_counter" || reply.kind === "trade_accept";
  if (trade && (!reply.give.length || !reply.get.length)) reasons.push(`${reply.kind} names both sides (give and get), so the grade can check it`);
  if (!trade && (reply.give.length || reply.get.length)) reasons.push(`${reply.kind} names no trade: a trade goes as trade_counter or trade_accept`);
  if (reply.kind === "dm_reply" && TRADE_WORDS.test(reply.text)) reasons.push("its words read as a trade: send it as trade_counter or trade_accept with give and get, so the grade checks it");
  else if (!trade && namesATrade(reply.text, ctx.rosterNames)) reasons.push("its words propose a trade (players or picks one for another): send it as trade_counter or trade_accept with give and get, so the grade checks it");
  // A plain reply that agrees while an offer is open there accepts it in all but name (audit X-17). The rule is the
  // other way round (audit BUG-005, Kyle's option a): while an offer is open, a plain reply only declines or defers.
  const offer = offerInDm(conv, reply, posts, now, ctx);
  if (reply.kind === "dm_reply" && offer) {
    const which = offer.answered ? "their offer" : `the offer they made in this DM at ${ptTime(offer.at)} PT`;
    const asks = offer.asks.length ? ` (it asks for ${offer.asks.join(", ")})` : "";
    if (readsAsAgreement(reply.text)) reasons.push(`its words agree to ${which}${asks}: an accept goes as trade_accept with give and get, so the grade and the untouchable check see it; otherwise Kyle answers it himself`);
    else if (!onlyDeclinesOrDefers(reply.text)) reasons.push(`while ${which}${asks} is open, a plain reply only turns it down or puts it off ("not right now", "I'll pass", "let me think about it"): a yes in other words would accept it unchecked, so an accept goes as trade_accept and anything else is Kyle's to answer`);
  }
  if (trade) {
    const words = new Set(messageWords(reply.text));
    const graded = [...reply.give, ...reply.get];
    const lasts = graded.filter((n) => !isPickName(n)).map(protectedLastName);
    const missing = lasts.filter((last) => !words.has(last));
    if (missing.length) reasons.push(`the message does not name every player in the trade (${missing.join(", ")}): what Approve sends must be the trade graded`);
    // Every graded pick by its year and round; no year or pick the grade did not see.
    const picks = graded.filter(isPickName).map((n) => ({ name: n, year: n.match(/\b20\d\d\b/)?.[0], round: /\b1st\b/i.test(n) ? "1st" : "2nd" }));
    const says = (round: string) => (round === "1st" ? /\b(1sts?|firsts?)\b/i : /\b(2nds?|seconds?)\b/i).test(reply.text);
    const unsaid = picks.filter((p) => (p.year && !words.has(p.year)) || !says(p.round)).map((p) => p.name);
    if (unsaid.length) reasons.push(`the message does not name every pick in the trade by its year and round (${unsaid.join(", ")})`);
    const years = new Set(picks.map((p) => p.year));
    const otherYears = [...new Set(reply.text.match(/\b20[2-4]\d\b/g) ?? [])].filter((y) => !years.has(y));
    if (picks.length && otherYears.length) reasons.push(`the message names a year the graded picks do not have (${otherYears.join(", ")})`);
    if (!picks.length && PICK_WORDS.test(reply.text)) reasons.push("the message names a pick, and the trade graded has none");
    const others = [...new Set((ctx.rosterNames ?? []).filter((n) => !isPickName(n)))].filter((n) => {
      const last = protectedLastName(n);
      return last.length > 1 && words.has(last) && !lasts.includes(last);
    });
    if (others.length) reasons.push(`the message names a player the graded trade does not have (${others.slice(0, 4).join(", ")}): what Approve sends must be the trade graded`);
  }
  return { ok: !reasons.length, reasons, ...(post ? { post } : {}), ...(offer ? { offer } : {}), ...(post?.withTeamId ? { to: conv.conv, teamId: post.withTeamId, team: post.withTeamName ?? post.teamName ?? "" } : {}) };
}

/** A hand-off's clock may run this far ahead of the worker's. */
export const GM_CLOCK_SLACK_MS = 15 * 60_000;
/** A hand-off older than this is not taken: its replies were drafted on an old talk. */
export const GM_DRAFT_MAX_AGE_MS = 48 * 3_600_000;

/**
 * The hand-off's two times held to the clock (audit B-46). `ranAt` in the future or older than
 * `GM_DRAFT_MAX_AGE_MS` refuses the output whole. `readThrough` is never later than now, than `ranAt` or than the
 * newest post in the stored talk (when one is given): a later one is brought down to that with a note, so the next
 * session and every chat re-read rather than skip DMs.
 */
export function boundGmTimes(session: GmSession, now: Date, posts?: ReadonlyArray<Pick<TalkPost, "at">>): { session: GmSession; refuse: string[]; notes: string[] } {
  const refuse: string[] = [];
  const notes: string[] = [];
  const ran = Date.parse(session.ranAt);
  if (ran > now.getTime() + GM_CLOCK_SLACK_MS) refuse.push(`ranAt ${session.ranAt} is in the future`);
  else if (now.getTime() - ran > GM_DRAFT_MAX_AGE_MS) refuse.push(`ranAt ${session.ranAt} is more than ${GM_DRAFT_MAX_AGE_MS / 3_600_000} hours old`);
  const newest = posts?.length ? Math.max(...posts.map((p) => Date.parse(p.at)).filter(Number.isFinite)) : Number.POSITIVE_INFINITY;
  const limits: Array<[number, string]> = [
    [now.getTime(), "now"],
    [Math.min(ran, now.getTime()), "the session's own run time"],
    [newest, "the newest post in the stored talk"],
  ];
  let through = Date.parse(session.readThrough);
  for (const [limit, what] of limits) {
    if (Number.isFinite(limit) && through > limit) {
      notes.push(`readThrough ${session.readThrough} is later than ${what}: taken as ${new Date(limit).toISOString()}`);
      through = limit;
    }
  }
  const bounded = through === Date.parse(session.readThrough) ? session : { ...session, readThrough: new Date(through).toISOString() };
  return { session: bounded, refuse, notes };
}

/**
 * An accept must take one of their offer's versions as written: the offer read from that very post, a version whose
 * two sides are the reply's names (case, accents and order ignored). Undefined = it matches; else the reason.
 */
export function acceptMismatch(reply: Pick<GmReply, "replyTo" | "give" | "get">, offers: ReadonlyArray<Pick<TradeOffer, "id" | "versions" | "unresolved">>): string | undefined {
  const offer = offers.find((o) => o.id === reply.replyTo);
  if (!offer) return "an accept answers a post the offer reader read as an offer; this one is not";
  if (offer.unresolved.length || offer.versions.some((v) => v.unresolvedPicks.length)) return "their offer was read only in part (a name or a pick not pinned down): Kyle reads it himself";
  const key = (xs: readonly string[]) => xs.map(nbaNameKey).sort().join("|");
  const want = `${key(reply.give)}>${key(reply.get)}`;
  // `giveNames` / `getNames` hold the players, then the picks ("2027 1st (POR)").
  const fits = offer.versions.some((v) => `${key(v.giveNames)}>${key(v.getNames)}` === want);
  return fits ? undefined : "it is not one of their offer's versions as written: a different trade goes as trade_counter";
}

/** A trade named in a reply, matched to the grade's assets by name (`nbaNameKey`; picks by "2030 1st (MEM)"). */
export function resolveAssets<A extends { id: string; name: string }>(names: readonly string[], pool: readonly A[]): { ids: string[]; missing: string[]; ambiguous: string[] } {
  const ids: string[] = [];
  const missing: string[] = [];
  const ambiguous: string[] = [];
  for (const n of names) {
    const hits = pool.filter((a) => nbaNameKey(a.name) === nbaNameKey(n));
    if (hits.length === 1) ids.push(hits[0]!.id);
    else if (hits.length > 1) ambiguous.push(n);
    else missing.push(n);
  }
  return { ids, missing, ambiguous };
}

/** What the intake did with one reply. */
export interface GmReplyResult {
  conv: string;
  team?: string;
  replyTo: string;
  kind: GmReplyKind;
  text: string;
  status: "drafted" | "refused" | "duplicate";
  /** The ledger row waiting for Kyle's Approve (drafted), or the one already there (duplicate). */
  actionId?: string;
  reasons: string[];
  /**
   * The grade of a trade reply: Kyle's gain a game by his weights, theirs, and the CBA's salary check; `condition` when
   * its legal holds only if their mid-level is unused (audit D-16).
   */
  grade?: { mePerGame: number; themPerGame: number; salary: string; condition?: string };
}

export interface GmRulingResult {
  postId: string;
  status: "added" | "known" | "refused";
  reasons: string[];
}

/** The `gm-session` record: the session's output and what the intake made of it (the site and the weekly report read it). */
export interface GmSessionRecord {
  draftId: string;
  requestId?: string;
  intakeAt: string;
  session: GmSession;
  replies: GmReplyResult[];
  rulings: GmRulingResult[];
  /** Did Kyle's summary push go out. */
  pushed: boolean;
  /** What the intake changed in the hand-off's times, and why (`boundGmTimes`). */
  timeNotes?: string[];
}

const clip = (t: string, n: number) => {
  const s = t.replace(/\s+/g, " ").trim();
  return s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s;
};
const PT = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", weekday: "short", hour: "numeric", minute: "2-digit" });
const ptTime = (iso: string) => PT.format(new Date(iso)).replace(",", "");
const sign = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(2)}`;
const KIND_WORD: Record<GmReplyKind, string> = { dm_reply: "reply", trade_counter: "counter", trade_accept: "accept", offer_decline: "decline" };

/** Whether the post answered (or an earlier one in that DM) was read as an offer, and what it asks of Kyle (audit X-17). */
export function offerLine(offer?: GmReplyOffer): string {
  if (!offer) return "Their post was not read as an offer, and no offer of theirs is open in this DM.";
  const which = offer.answered ? "Their post" : `Their earlier post (${ptTime(offer.at)} PT)`;
  if (offer.byWords || !offer.asks.length) return `${which} reads as a trade offer that was not read in full: check what it asks of you before you approve.`;
  return `${which} was read as an offer: it asks for ${clip(offer.asks.join(", "), 160)}${offer.gets.length ? ` for ${clip(offer.gets.join(", "), 160)}` : ""}.`;
}

/** The push for one drafted reply: their words, the GM's read, the grade, and the exact message Approve sends. */
export function gmReplyPush(p: { team: string; post: Pick<TalkPost, "at" | "text">; conversation: Pick<GmConversation, "read">; reply: GmReply; grade?: GmReplyResult["grade"]; offer?: GmReplyOffer }): { title: string; body: string } {
  const lines = [`${p.team} (${ptTime(p.post.at)}): "${clip(p.post.text, 240)}"`, offerLine(p.offer), "", `GM's read: ${clip(p.conversation.read, 420)}`];
  if (p.reply.why) lines.push(clip(p.reply.why, 240));
  if (p.grade) lines.push(`Grade: ${sign(p.grade.mePerGame)}/g for you, ${sign(p.grade.themPerGame)}/g for them; salary ${p.grade.salary}.`);
  if (p.grade?.condition) lines.push(conditionLine(p.grade.condition));
  lines.push("", "Approve sends this from your Slack, as you:", `"${p.reply.text}"`, "", "Reject sends nothing; you can answer yourself any time.");
  return { title: `${p.team}: ${KIND_WORD[p.reply.kind]}? Approve to send`, body: lines.join("\n") };
}

/** The one push a session ends with: the summary and what waits on Kyle. */
export function gmSummaryPush(r: Pick<GmSessionRecord, "session" | "replies" | "rulings">, now: Date): { title: string; body: string; path: string } {
  const day = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", weekday: "short", month: "short", day: "numeric" }).format(now);
  const drafted = r.replies.filter((x) => x.status === "drafted").length;
  const refused = r.replies.filter((x) => x.status === "refused").length;
  const added = r.rulings.filter((x) => x.status === "added").length;
  const kyle = r.session.conversations.filter((c) => c.action === "kyle").map((c) => c.team ?? c.conv);
  const lines = [clip(r.session.summary, 360)];
  lines.push(drafted ? `${drafted} repl${drafted === 1 ? "y" : "ies"} waiting for your tap.` : "No reply to approve today.");
  if (kyle.length) lines.push(`Yours to answer yourself: ${kyle.join(", ")}.`);
  if (refused) lines.push(`${refused} draft${refused === 1 ? "" : "s"} stopped by the checks (on the Autopilot page).`);
  if (added) lines.push(`${added} possible ruling${added === 1 ? "" : "s"} for the Admin tab.`);
  for (const pr of r.session.rulingPrs) lines.push(`Ruling PR (draft): ${pr.url}`);
  lines.push(`DMs read through ${ptTime(r.session.readThrough)} PT.`);
  return { title: `GM desk, ${day}`, body: lines.join("\n"), path: "/autopilot#gm" };
}

/**
 * The SQL the session submits with (Supabase's `execute_sql`, which the repo allows without asking): the draft
 * snapshot and its read request in one statement, the JSON in a dollar-quoted literal. Refuses a JSON that holds the
 * quote's own tag.
 */
export function gmSubmitSql(session: GmSession, day: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error(`not a day: ${day}`);
  const json = JSON.stringify(session);
  if (json.includes("$gm$")) throw new Error("the output holds \"$gm$\": take it out of the text");
  return [
    "with p as (select $gm$" + json + "$gm$::jsonb as payload),",
    "s as (",
    "  insert into snapshots (id, league_id, source, kind, period_key, fetched_at, sha256, payload)",
    `  select gen_random_uuid()::text, 'hawks', 'claude', '${GM_DRAFT_KIND}', '${day}', now(), encode(sha256(convert_to(p.payload::text, 'UTF8')), 'hex'), p.payload from p`,
    "  returning id",
    ")",
    "insert into read_requests (id, league_id, kind, target, requested_by)",
    `select gen_random_uuid()::text, 'hawks', '${GM_REQUEST_KIND}', s.id, 'claude:gm-session' from s`,
    "returning id as request_id, target as draft_id;",
  ].join("\n");
}

/** The week of GM sessions for the Sunday report (`buildWeeklyReport` → "GM desk"). */
export interface GmWeek {
  /** Pacific days in the 7 that had a session. */
  days: string[];
  drafted: number;
  refused: number;
  rulings: number;
  /** The drafted replies' rows now: sent (confirmed), rejected, expired or still waiting. */
  sent: number;
  rejected: number;
  expired: number;
  waiting: number;
  latest?: { day: string; summary: string };
  notes: string[];
}

export function gmWeek(records: ReadonlyArray<{ day: string; record: Pick<GmSessionRecord, "session" | "replies" | "rulings"> }>, rows: ReadonlyArray<{ id: string; status: string }>): GmWeek {
  const byId = new Map(rows.map((r) => [r.id, r.status]));
  const replies = records.flatMap((r) => r.record.replies);
  const drafted = replies.filter((r) => r.status === "drafted");
  const status = (s: string) => drafted.filter((r) => r.actionId && byId.get(r.actionId) === s).length;
  const newest = [...records].sort((a, b) => b.day.localeCompare(a.day))[0];
  return {
    days: [...new Set(records.map((r) => r.day))].sort(),
    drafted: drafted.length,
    refused: replies.filter((r) => r.status === "refused").length,
    rulings: records.reduce((n, r) => n + r.record.rulings.filter((x) => x.status === "added").length, 0),
    sent: status("confirmed"),
    rejected: status("cancelled") + status("rejected"),
    expired: status("expired"),
    waiting: status("awaiting_approval"),
    ...(newest ? { latest: { day: newest.day, summary: newest.record.session.summary } } : {}),
    notes: records.flatMap((r) => r.record.session.notes).slice(-6),
  };
}
