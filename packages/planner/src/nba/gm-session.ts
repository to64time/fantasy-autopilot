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
import { nbaNameKey } from "./league";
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
}

/**
 * The checks a reply passes before anything is graded: it answers another owner's post in Kyle's one-to-one DM with
 * him (an owner the talk matched, never guessed), posted within `GM_REPLY_MAX_AGE_MS`, that Kyle has not answered
 * since; its words speak as Kyle (no AI, no pings, no links) and fit its kind. `posts` is the newest talk's.
 */
export function checkGmReply(conv: Pick<GmConversation, "conv">, reply: GmReply, posts: readonly TalkPost[], now: Date): GmReplyCheck {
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
  }
  if (NOT_KYLE.test(reply.text)) reasons.push("the message must speak as Kyle (no mention of Claude, an assistant, a bot or the autopilot)");
  if (PINGS.test(reply.text)) reasons.push("no mentions, channel pings or links in a reply");
  const trade = reply.kind === "trade_counter" || reply.kind === "trade_accept";
  if (trade && (!reply.give.length || !reply.get.length)) reasons.push(`${reply.kind} names both sides (give and get), so the grade can check it`);
  if (!trade && (reply.give.length || reply.get.length)) reasons.push(`${reply.kind} names no trade: a trade goes as trade_counter or trade_accept`);
  if (reply.kind === "dm_reply" && TRADE_WORDS.test(reply.text)) reasons.push("its words read as a trade: send it as trade_counter or trade_accept with give and get, so the grade checks it");
  if (trade) {
    const named = (names: readonly string[]) => names.filter((n) => !/\b(1st|2nd)\b/i.test(n)).map((n) => n.split(" ").at(-1)!.toLowerCase());
    const text = reply.text.toLowerCase();
    const missing = [...named(reply.give), ...named(reply.get)].filter((last) => !text.includes(last));
    if (missing.length) reasons.push(`the message does not name every player in the trade (${missing.join(", ")}): what Approve sends must be the trade graded`);
  }
  return { ok: !reasons.length, reasons, ...(post ? { post } : {}), ...(post?.withTeamId ? { to: conv.conv, teamId: post.withTeamId, team: post.withTeamName ?? post.teamName ?? "" } : {}) };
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
  /** The grade of a trade reply: Kyle's gain a game by his weights, theirs, and the CBA's salary check. */
  grade?: { mePerGame: number; themPerGame: number; salary: string };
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
}

const clip = (t: string, n: number) => {
  const s = t.replace(/\s+/g, " ").trim();
  return s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s;
};
const PT = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", weekday: "short", hour: "numeric", minute: "2-digit" });
const ptTime = (iso: string) => PT.format(new Date(iso)).replace(",", "");
const sign = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(2)}`;
const KIND_WORD: Record<GmReplyKind, string> = { dm_reply: "reply", trade_counter: "counter", trade_accept: "accept", offer_decline: "decline" };

/** The push for one drafted reply: their words, the GM's read, the grade, and the exact message Approve sends. */
export function gmReplyPush(p: { team: string; post: Pick<TalkPost, "at" | "text">; conversation: Pick<GmConversation, "read">; reply: GmReply; grade?: GmReplyResult["grade"] }): { title: string; body: string } {
  const lines = [`${p.team} (${ptTime(p.post.at)}): "${clip(p.post.text, 240)}"`, "", `GM's read: ${clip(p.conversation.read, 420)}`];
  if (p.reply.why) lines.push(clip(p.reply.why, 240));
  if (p.grade) lines.push(`Grade: ${sign(p.grade.mePerGame)}/g for you, ${sign(p.grade.themPerGame)}/g for them; salary ${p.grade.salary}.`);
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
