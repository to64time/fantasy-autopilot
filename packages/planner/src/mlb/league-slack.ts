/**
 * The baseball league's Slack, read for Kyle before he has his team (Kyle, Dec 9 2026: "im in the slack for the baseball
 * league just dont have my team yet", then "yes" to setting up its read now; docs/SLACK-INTEL.md → The baseball league's
 * workspace). The worker's hourly read (`apps/worker/src/lib/baseball-slack.ts`) stores every message his own token can
 * see in that workspace; this module reads them by fixed rules (no model, no guess) into:
 * - **the digest**: each channel with its topic and purpose, the commissioner(s), every link to the league's sites
 *   (Fantrax, with its league id; FODS) and to its documents (Google Docs and Sheets, Drive, PDFs), and the posts worth
 *   Kyle's eye, each with the tags below. It is what a Claude session reads to fill the rules intake
 *   (docs/LEAGUE-INTAKE.md).
 * - **the pushes**: one per new tagged post, in this order of what it is about: a DM to Kyle; Kyle himself or his team
 *   (a tag of him, his team's words once he has one); a commissioner's ruling or announcement; a dated deadline; talk of a
 *   new owner or a team changing hands; anyone's announcement to the channel; a rules document; a Fantrax or FODS link.
 * Kyle's own posts and the bots' are read, never pushed. Reads only: nothing here posts, reacts or joins anything.
 */
import { isAck } from "../nba/dm-reads";

/** A stored Slack message (the connector's `SlackMessage`, structurally). */
export interface BaseballSlackMessage {
  id: string;
  channelId: string;
  channelName?: string;
  userId?: string;
  userName?: string;
  ts: string;
  at: string;
  text: string;
  permalink?: string;
  threadTs?: string;
}

/** A conversation as `conversations.list` names it (the connector's `SlackConversation`). */
export interface BaseballSlackConversation {
  id: string;
  name?: string;
  kind: "channel" | "private" | "group-dm" | "dm";
  userId?: string;
  archived?: boolean;
  topic?: string;
  purpose?: string;
}

/** A member as `users.list` names them (the connector's `SlackUser`). */
export interface BaseballSlackUser {
  id: string;
  handle: string;
  displayName: string;
  realName?: string;
  isBot: boolean;
  deleted: boolean;
  isAdmin?: boolean;
  isOwner?: boolean;
}

/** `leagues/baseball/slack.json`: what Kyle has said about the workspace. */
export interface BaseballSlackConfig {
  /** The workspace's team id once the first read has seen it (a token for another workspace is then refused). */
  workspace?: string;
  /** Workspaces the baseball token must never be (The Dynasty Association's: its read is the Hawks'). */
  notWorkspaces?: string[];
  /** The commissioner(s) by Slack user id, on Kyle's word; until then the workspace's admins and owners. */
  commissioners?: string[];
  /** Words that name Kyle's team once he has one (its name, its nickname); none yet (Dec 9 2026). */
  myTeam?: string[];
  /** Slack accounts that are no owner (a site's feed, a bot): their posts are read, never pushed. */
  notOwners?: string[];
}

export type BaseballTag = "dm" | "about-me" | "ruling" | "deadline" | "new-owner" | "announcement" | "rules-doc" | "platform-link";

/** The order a post's push is titled by (its first tag in this order), and the order pushes go out in. */
export const TAG_ORDER: readonly BaseballTag[] = ["dm", "about-me", "ruling", "deadline", "new-owner", "announcement", "rules-doc", "platform-link"];

export type LinkKind = "fantrax" | "fods" | "doc" | "sheet" | "drive" | "pdf" | "other-doc";

export interface BaseballLink {
  kind: LinkKind;
  url: string;
  /** A Fantrax league's id from its address (`/fantasy/league/<id>/…`, `leagueId=<id>`). */
  fantraxLeagueId?: string;
  /** The link's text as posted (`<url|label>`), when it had one. */
  label?: string;
}

export interface BaseballPost {
  id: string;
  channelId: string;
  /** The channel's name; a DM has none. */
  channel?: string;
  conversation: BaseballSlackConversation["kind"];
  author: string;
  authorId?: string;
  commissioner: boolean;
  mine: boolean;
  bot: boolean;
  at: string;
  /** The text as Slack shows it: tags as @names, channel links as #names, links as "label (url)". */
  text: string;
  permalink?: string;
  threadTs?: string;
  tags: BaseballTag[];
  /** The dates in it, as written ("Jan 15", "3/1"). */
  dates: string[];
  links: BaseballLink[];
}

export interface BaseballSlackDigest {
  readAt: string;
  workspace?: { id: string; name?: string; url?: string };
  /** Kyle's own Slack user id there (`auth.test`). */
  me?: string;
  messages: number;
  /** The oldest and newest message read. */
  from?: string;
  to?: string;
  channels: Array<{ id: string; name?: string; kind: BaseballSlackConversation["kind"]; posts: number; lastAt?: string; topic?: string; purpose?: string; archived?: boolean }>;
  commissioners: Array<{ id: string; name: string; why: "kyle" | "owner" | "admin" | "name" }>;
  /** Every link to the league's sites and documents, once each (the first post that had it), in channel topics too. */
  links: Array<BaseballLink & { where: string; at?: string; postId?: string; by?: string }>;
  /** The Fantrax league ids in those links, in the order first seen. */
  fantraxLeagueIds: string[];
  /** The tagged posts, newest first (Kyle's own included, for the record; they never push). */
  posts: BaseballPost[];
  /** The messages pinned in the channels (a league's rules usually live there), newest first; read, never pushed. */
  pins: Array<{ id: string; channel?: string; author: string; at: string; text: string; permalink?: string; links: BaseballLink[] }>;
}

const MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
/** "Jan 15", "January 15th", "1/15", "01/15/2027" (a month 1-12 and a day 1-31; "50/50" and "1/2 of" are no dates). */
const DATES = new RegExp(`\\b${MONTH}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?\\b|\\b(?:0?[1-9]|1[0-2])/(?:0?[1-9]|[12]\\d|3[01])(?:/(?:\\d{4}|\\d{2}))?\\b(?!\\s*(?:of|cup)\\b)`, "gi");

/** Words that make a dated post a deadline (with a date in it; a date alone, or one of these alone, is no deadline). */
const DEADLINE = new RegExp(
  [
    "\\bdeadlines?\\b", "\\bdue\\b", "\\bcut-?offs?\\b", "\\bno later than\\b", "\\blast day\\b",
    `\\bby\\s+(?:the\\s+)?(?:end of\\s+)?(?:\\d|mon|tue|wed|thu|fri|sat|sun|noon|midnight|${MONTH})`,
    "\\bdrafts?\\b", "\\bauctions?\\b", "\\bkeepers?\\b", "\\bdues\\b", "\\bfees?\\b", "\\bpay(?:ment|ments)?\\b", "\\bopening day\\b",
    "\\blocks?\\b", "\\bwaivers?\\b", "\\bfree agency\\b", "\\barbitration\\b", "\\bextensions?\\b", "\\btenders?\\b", "\\bsubmit(?:ted)?\\b",
    "\\bsign-?ups?\\b", "\\bopt(?:s|ions?)?\\s+(?:in|out)\\b", "\\bfranchise tags?\\b",
  ].join("|"),
  "i",
);

/** A commissioner's words that make a channel post a ruling or a rules announcement. */
const RULING = /\brul(?:e|es|ed|ing|ings)\b|\bcba\b|\bconstitution\b|\bby-?laws?\b|\bvot(?:e|ed|es|ing)\b|\bapproved\b|\bvetoe?d?\b|\beffective\b|\bpenalt(?:y|ies)\b|\bfined?\b|\bpolicy\b|\bdecision\b|\bdecided\b|\bamend(?:ed|ment|ments)?\b|\bgoing forward\b|\bfrom now on\b|\bofficial(?:ly)?\b|\breminder\b|\bannounce(?:ment|ments|d)?\b|\bdeadlines?\b|\bscoring\b|\broster (?:size|limits?|spots?)\b|\bsalary cap\b|\bluxury tax\b|\bcap space\b/i;

/** A new owner or a team changing hands. */
const NEW_OWNER = /\bnew (?:[\w.'-]+ ){0,2}(?:owners?|managers?|gms?)\b|\bnew (?:members?|guys?)\b|\bvacanc(?:y|ies)\b|\bopenings?\b|\b(?:need|needs|needed|looking|trying) to fill\b|\bfill(?:ed|ing)? (?:the |a |that |this )?(?:vacanc\w*|spots?|openings?|teams?)\b|\btak(?:e|es|ing) over\b|\btook over\b|\borphan(?:ed|s)?\b|\bwelcome\b|\bassign(?:ed|ment|ments|ing)?\b|\bopen (?:teams?|spots?|franchises?)\b|\bavailable (?:teams?|franchises?)\b|\bdispersal\b|\bexpansion\b|\bowner(?:ship)? change\b|\bleaving the league\b|\breplac(?:e|ed|ing) (?:an? )?owner\b/i;

/** Words that make a document link a rules document even outside a rules channel. */
const RULES_WORDS = /\brul(?:e|es|ebook)\b|\bcba\b|\bconstitution\b|\bby-?laws?\b|\bscoring\b|\bsettings\b|\bcontracts?\b|\bsalar(?:y|ies)\b|\bcap\b|\bhandbook\b|\bfaq\b/i;

/** A channel whose posts are announcements by their place. */
const ANNOUNCE_CHANNEL = /announce|rule|bylaw|constitution|cba|commish|commissioner|league-?office|important|official|info\b|notices?/i;

const BROADCAST = /<!(?:channel|here|everyone)(?:\|[^>]*)?>/;

/** The links in a post: Slack's `<url|label>` and `<url>`, then bare addresses. */
export function linksIn(text: string): BaseballLink[] {
  const out: BaseballLink[] = [];
  const seen = new Set<string>();
  const add = (raw: string, label?: string) => {
    const url = raw.replace(/[).,;]+$/, "");
    if (seen.has(url)) return;
    const kind = linkKind(url);
    if (!kind) return;
    seen.add(url);
    const fantraxLeagueId = kind === "fantrax" ? fantraxLeagueIdOf(url) : undefined;
    out.push({ kind, url, ...(fantraxLeagueId ? { fantraxLeagueId } : {}), ...(label && label !== url ? { label } : {}) });
  };
  for (const m of text.matchAll(/<(https?:\/\/[^|>\s]+)(?:\|([^>]*))?>/g)) add(m[1]!, m[2]?.trim());
  const bare = text.replace(/<https?:\/\/[^>]*>/g, " ");
  for (const m of bare.matchAll(/\bhttps?:\/\/[^\s<>"]+/g)) add(m[0]);
  return out;
}

/** What a link points at; undefined for any address that is not the league's site or a document. */
export function linkKind(url: string): LinkKind | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  if (host === "fantrax.com" || host.endsWith(".fantrax.com")) return "fantrax";
  if (host === "frontofficedynastysports.com" || host.endsWith(".frontofficedynastysports.com")) return "fods";
  if (host === "docs.google.com") return /\/spreadsheets\//.test(u.pathname) ? "sheet" : "doc";
  if (host === "drive.google.com") return "drive";
  if (/\.pdf$/i.test(u.pathname)) return "pdf";
  if (/(^|\.)dropbox\.com$|(^|\.)onedrive\.live\.com$|^1drv\.ms$|(^|\.)sharepoint\.com$|(^|\.)notion\.(?:so|site)$|(^|\.)quip\.com$/.test(host)) return "other-doc";
  return undefined;
}

/**
 * One key per thing linked, so a link pushes and lists once: a Fantrax league by its id (every page of it is the same
 * league), a FODS sport by its first path part, a document by its address.
 */
export function linkKey(l: BaseballLink): string {
  if (l.kind === "fantrax") return l.fantraxLeagueId ? `fantrax:${l.fantraxLeagueId}` : l.url;
  if (l.kind === "fods") {
    try {
      return `fods:${new URL(l.url).pathname.split("/").filter(Boolean)[0] ?? ""}`;
    } catch {
      return l.url;
    }
  }
  return l.url;
}

/** A Fantrax league's id from its address. */
export function fantraxLeagueIdOf(url: string): string | undefined {
  return url.match(/\/league\/([a-z0-9]{8,})(?:[/?#]|$)/i)?.[1] ?? url.match(/[?&]leagueId=([a-z0-9]{8,})/i)?.[1];
}

/** The text as Slack shows it: `<@U1>` → "@Name", `<#C1|rules>` → "#rules", `<url|label>` → "label (url)", `<!channel>` → "@channel". */
export function slackText(text: string, nameOf: (id: string) => string | undefined): string {
  return text
    .replace(/<@([UW][A-Z0-9]+)(?:\|([^>]*))?>/g, (all, id: string, label: string | undefined) => `@${nameOf(id) ?? label ?? id}`)
    .replace(/<#([CG][A-Z0-9]+)(?:\|([^>]*))?>/g, (all, id: string, label: string | undefined) => `#${label || id}`)
    .replace(/<!(channel|here|everyone)(?:\|[^>]*)?>/g, "@$1")
    .replace(/<!subteam\^[A-Z0-9]+(?:\|([^>]*))?>/g, (all, label: string | undefined) => label ?? "@group")
    .replace(/<(https?:\/\/[^|>\s]+)\|([^>]*)>/g, (all, url: string, label: string) => (label.trim() && label.trim() !== url ? `${label.trim()} (${url})` : url))
    .replace(/<(https?:\/\/[^>\s]+)>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The commissioner(s): Kyle's list first; else the workspace's owners and admins; else a name that says so. */
export function commissionersOf(users: readonly BaseballSlackUser[], config: BaseballSlackConfig): BaseballSlackDigest["commissioners"] {
  const live = users.filter((u) => !u.deleted && !u.isBot);
  const named = (u: BaseballSlackUser) => u.displayName || u.realName || u.handle;
  if (config.commissioners?.length) return config.commissioners.map((id) => ({ id, name: named(live.find((u) => u.id === id) ?? { id, handle: id, displayName: id, isBot: false, deleted: false }), why: "kyle" as const }));
  const out: BaseballSlackDigest["commissioners"] = [];
  for (const u of live) {
    if (u.isOwner) out.push({ id: u.id, name: named(u), why: "owner" });
    else if (u.isAdmin) out.push({ id: u.id, name: named(u), why: "admin" });
    else if (/\bcomm?ish\b|\bcommissioner\b/i.test(`${u.displayName} ${u.realName ?? ""}`)) out.push({ id: u.id, name: named(u), why: "name" });
  }
  return out;
}

export interface DigestInput {
  now: Date;
  messages: readonly BaseballSlackMessage[];
  conversations: readonly BaseballSlackConversation[];
  users: readonly BaseballSlackUser[];
  config: BaseballSlackConfig;
  me?: string;
  workspace?: BaseballSlackDigest["workspace"];
  /** The pinned messages (`pins.list` per channel), when read. */
  pins?: readonly BaseballSlackMessage[];
}

/** The tags of one post, by the rules in this module's header. */
export function tagsOf(p: Pick<BaseballPost, "conversation" | "channel" | "commissioner" | "mine" | "bot" | "dates" | "links">, raw: string, shown: string, ctx: { me?: string; myTeam?: readonly string[] }): BaseballTag[] {
  if (p.mine) return [];
  const tags = new Set<BaseballTag>();
  const inChannel = p.conversation === "channel" || p.conversation === "private";
  if (!inChannel && !p.bot && !isAck(shown)) tags.add("dm");
  const team = (ctx.myTeam ?? []).filter((w) => w.trim().length >= 3);
  if ((ctx.me && new RegExp(`<@${escapeRe(ctx.me)}(?:\\|[^>]*)?>`).test(raw)) || team.some((w) => new RegExp(`\\b${escapeRe(w.trim())}\\b`, "i").test(shown))) tags.add("about-me");
  if (inChannel) {
    const announceChannel = !!p.channel && ANNOUNCE_CHANNEL.test(p.channel);
    if (p.commissioner && (announceChannel || BROADCAST.test(raw) || RULING.test(shown))) tags.add("ruling");
    if (NEW_OWNER.test(shown) && !p.bot) tags.add("new-owner");
    if (!p.commissioner && (BROADCAST.test(raw) || announceChannel) && !p.bot) tags.add("announcement");
  }
  if (p.dates.length && DEADLINE.test(shown)) tags.add("deadline");
  const docs = p.links.filter((l) => l.kind !== "fantrax" && l.kind !== "fods");
  if (docs.length && (RULES_WORDS.test(shown) || (!!p.channel && ANNOUNCE_CHANNEL.test(p.channel)) || p.commissioner)) tags.add("rules-doc");
  if (p.links.some((l) => l.kind === "fantrax" || l.kind === "fods")) tags.add("platform-link");
  return TAG_ORDER.filter((t) => tags.has(t));
}

/** The digest of every message read (newest first), by fixed rules. */
export function digestBaseballSlack(input: DigestInput): BaseballSlackDigest {
  const { config } = input;
  const userOf = new Map(input.users.map((u) => [u.id, u]));
  const convOf = new Map(input.conversations.map((c) => [c.id, c]));
  const nameOf = (id: string) => {
    const u = userOf.get(id);
    return u ? u.displayName || u.realName || u.handle : undefined;
  };
  const commissioners = commissionersOf(input.users, config);
  const commish = new Set(commissioners.map((c) => c.id));
  const notOwners = new Set(config.notOwners ?? []);
  const byId = new Map<string, BaseballSlackMessage>();
  for (const m of input.messages) if (!byId.has(m.id)) byId.set(m.id, m);
  const messages = [...byId.values()].sort((a, b) => Number(a.ts) - Number(b.ts));

  const channelStats = new Map<string, { posts: number; lastAt?: string }>();
  const links = new Map<string, BaseballSlackDigest["links"][number]>();
  const posts: BaseballPost[] = [];
  for (const m of messages) {
    const conv = convOf.get(m.channelId);
    const conversation: BaseballPost["conversation"] = conv?.kind ?? (m.channelId.startsWith("D") ? "dm" : m.channelId.startsWith("G") ? "private" : "channel");
    const channel = conv?.name ?? (conversation === "channel" || conversation === "private" ? m.channelName : undefined);
    const s = channelStats.get(m.channelId) ?? { posts: 0 };
    s.posts++;
    s.lastAt = m.at;
    channelStats.set(m.channelId, s);
    const user = m.userId ? userOf.get(m.userId) : undefined;
    const author = (m.userId ? nameOf(m.userId) : undefined) ?? m.userName ?? m.userId ?? "someone";
    const shown = slackText(m.text, nameOf);
    const postLinks = linksIn(m.text);
    const where = channel ? `#${channel}` : conversation === "dm" ? `DM with ${conv?.userId ? (nameOf(conv.userId) ?? "someone") : author}` : "a group DM";
    for (const l of postLinks) if (!links.has(linkKey(l))) links.set(linkKey(l), { ...l, where, at: m.at, postId: m.id, by: author });
    const post: BaseballPost = {
      id: m.id,
      channelId: m.channelId,
      ...(channel ? { channel } : {}),
      conversation,
      author,
      ...(m.userId ? { authorId: m.userId } : {}),
      commissioner: !!m.userId && commish.has(m.userId),
      mine: !!input.me && m.userId === input.me,
      bot: !!user?.isBot || (!!m.userId && notOwners.has(m.userId)) || !m.userId,
      at: m.at,
      text: shown,
      ...(m.permalink ? { permalink: m.permalink } : {}),
      ...(m.threadTs ? { threadTs: m.threadTs } : {}),
      tags: [],
      dates: [...shown.matchAll(DATES)].map((d) => d[0]),
      links: postLinks,
    };
    // A link is news once: the post that first had it keeps its link tags, later ones lose them.
    const first = (l: BaseballLink) => links.get(linkKey(l))?.postId === m.id;
    post.tags = tagsOf(post, m.text, shown, { ...(input.me ? { me: input.me } : {}), ...(config.myTeam ? { myTeam: config.myTeam } : {}) }).filter(
      (t) => (t !== "platform-link" || postLinks.some((l) => (l.kind === "fantrax" || l.kind === "fods") && first(l))) && (t !== "rules-doc" || postLinks.some((l) => l.kind !== "fantrax" && l.kind !== "fods" && first(l))),
    );
    if (post.tags.length || (post.mine && (post.links.length || post.dates.length))) posts.push(post);
  }
  // The pinned messages, after the posts so a link posted and pinned is the post's news: their links are listed too.
  const pins: BaseballSlackDigest["pins"] = [];
  const pinSeen = new Set<string>();
  for (const m of [...(input.pins ?? [])].sort((a, b) => Number(b.ts) - Number(a.ts))) {
    if (pinSeen.has(m.id)) continue;
    pinSeen.add(m.id);
    const channel = convOf.get(m.channelId)?.name ?? m.channelName;
    const author = (m.userId ? nameOf(m.userId) : undefined) ?? m.userName ?? "someone";
    const pinLinks = linksIn(m.text);
    for (const l of pinLinks) if (!links.has(linkKey(l))) links.set(linkKey(l), { ...l, where: `pinned in #${channel ?? m.channelId}`, at: m.at, postId: m.id, by: author });
    pins.push({ id: m.id, ...(channel ? { channel } : {}), author, at: m.at, text: slackText(m.text, nameOf), ...(m.permalink ? { permalink: m.permalink } : {}), links: pinLinks });
  }
  // Links kept in a channel's topic or purpose (a rules document pinned there is the usual place).
  for (const c of input.conversations) {
    for (const text of [c.topic, c.purpose]) {
      if (!text) continue;
      for (const l of linksIn(text)) if (!links.has(linkKey(l))) links.set(linkKey(l), { ...l, where: `#${c.name ?? c.id}'s ${text === c.topic ? "topic" : "purpose"}` });
    }
  }
  const channels = input.conversations
    .filter((c) => c.kind === "channel" || c.kind === "private")
    .map((c) => {
      const st = channelStats.get(c.id);
      const topic = c.topic ? slackText(c.topic, nameOf) : undefined;
      const purpose = c.purpose ? slackText(c.purpose, nameOf) : undefined;
      return { id: c.id, ...(c.name ? { name: c.name } : {}), kind: c.kind, posts: st?.posts ?? 0, ...(st?.lastAt ? { lastAt: st.lastAt } : {}), ...(topic ? { topic } : {}), ...(purpose ? { purpose } : {}), ...(c.archived ? { archived: true } : {}) };
    })
    .sort((a, b) => b.posts - a.posts || (a.name ?? "").localeCompare(b.name ?? ""));
  const linkList = [...links.values()];
  return {
    readAt: input.now.toISOString(),
    ...(input.workspace ? { workspace: input.workspace } : {}),
    ...(input.me ? { me: input.me } : {}),
    messages: messages.length,
    ...(messages.length ? { from: messages[0]!.at, to: messages[messages.length - 1]!.at } : {}),
    channels,
    commissioners,
    links: linkList,
    fantraxLeagueIds: [...new Set(linkList.map((l) => l.fantraxLeagueId).filter((x): x is string => !!x))],
    posts: posts.reverse(),
    pins,
  };
}

export interface BaseballPush {
  /** The post it is about (one push a post); the first read's summary has none. */
  postId?: string;
  title: string;
  body: string;
  /** The Slack message itself, to open from the push. */
  link?: string;
}

/** Pushes per read at most; the rest go out at the next read (posts under a day old). */
export const MAX_BASEBALL_PUSHES = 4;

const TAG_TITLES: Readonly<Record<BaseballTag, string>> = {
  dm: "DM",
  "about-me": "About you",
  ruling: "Commissioner",
  deadline: "Deadline",
  "new-owner": "Team changing hands",
  announcement: "Announcement",
  "rules-doc": "Rules document",
  "platform-link": "League site link",
};

const clip = (s: string, n = 320) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};

/** "Wed, Dec 9, 12:34 PM PST". */
export function pacificTime(iso: string): string {
  return new Date(iso).toLocaleString("en-US", { timeZone: "America/Los_Angeles", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
}

const where = (p: BaseballPost) => (p.channel ? `#${p.channel}` : p.conversation === "dm" ? "a DM to you" : "a group DM");

/** One push for a tagged post, titled by its first tag. */
export function baseballPushFor(p: BaseballPost): BaseballPush {
  const first = p.tags[0]!;
  const lines = [`"${clip(p.text)}"`, `${p.author}${p.commissioner ? " (the commissioner)" : ""} in ${where(p)}, ${pacificTime(p.at)}.`];
  if (p.tags.includes("deadline") && p.dates.length) lines.push(`Date${p.dates.length > 1 ? "s" : ""} in it: ${[...new Set(p.dates)].join(", ")}.`);
  for (const l of p.links.slice(0, 3)) lines.push(`${l.kind === "fantrax" ? `Fantrax${l.fantraxLeagueId ? ` league ${l.fantraxLeagueId}` : ""}` : l.kind === "fods" ? "FODS" : "Document"}: ${l.url}`);
  const more = p.tags.slice(1).map((t) => (t === "dm" ? "a DM" : TAG_TITLES[t].toLowerCase()));
  if (more.length) lines.push(`Also: ${more.join(", ")}.`);
  lines.push("Read only: nothing was posted in the baseball Slack.");
  return { postId: p.id, title: `Baseball: ${TAG_TITLES[first]} (${p.author}${p.channel ? ` in #${p.channel}` : ""})`, body: lines.join("\n"), ...(p.permalink ? { link: p.permalink } : {}) };
}

/** A post that pushes: tagged, not Kyle's, not a bot's or a site feed's (read for the digest only). */
export const pushable = (p: BaseballPost) => p.tags.length > 0 && !p.mine && !p.bot;

/** The pushes for the posts owed, most important first, at most `max`. */
export function baseballPushes(posts: readonly BaseballPost[], max = MAX_BASEBALL_PUSHES): BaseballPush[] {
  const rank = (p: BaseballPost) => TAG_ORDER.indexOf(p.tags[0]!);
  return posts
    .filter(pushable)
    .slice()
    .sort((a, b) => rank(a) - rank(b) || a.at.localeCompare(b.at))
    .slice(0, max)
    .map(baseballPushFor);
}

/** The first read's one push: what the workspace holds, in a few lines (the backfill never pushes post by post). */
export function firstReadPush(d: BaseballSlackDigest, since: string): BaseballPush {
  const lines: string[] = [];
  const active = d.channels.filter((c) => c.posts > 0);
  lines.push(`${d.workspace?.name ?? "The workspace"}: ${d.messages} message${d.messages === 1 ? "" : "s"} since ${since} in ${active.length} channel${active.length === 1 ? "" : "s"} (${active.slice(0, 6).map((c) => `#${c.name ?? c.id} ${c.posts}`).join(", ") || "none"}).`);
  if (d.commissioners.length) lines.push(`Commissioner: ${d.commissioners.map((c) => c.name).join(", ")} (${d.commissioners[0]!.why === "kyle" ? "your word" : "the workspace's admins and owners"}).`);
  if (d.fantraxLeagueIds.length) lines.push(`Fantrax league: ${d.fantraxLeagueIds.join(", ")}.`);
  if (d.pins.length) lines.push(`Pinned: ${d.pins.slice(0, 3).map((p) => `"${clip(p.text, 90)}" (#${p.channel ?? "?"})`).join("; ")}${d.pins.length > 3 ? `; ${d.pins.length - 3} more` : ""}.`);
  const docs = d.links.filter((l) => l.kind !== "fantrax");
  if (docs.length) lines.push(`Documents and sites linked: ${docs.slice(0, 4).map((l) => `${l.label ?? l.kind} (${l.where}): ${l.url}`).join("; ")}${docs.length > 4 ? `; ${docs.length - 4} more` : ""}.`);
  const count = (t: BaseballTag) => d.posts.filter((p) => !p.mine && p.tags.includes(t)).length;
  const counts = TAG_ORDER.filter((t) => t !== "platform-link" && t !== "rules-doc").map((t) => [t, count(t)] as const).filter(([, n]) => n > 0);
  const plural: Partial<Record<BaseballTag, string>> = { dm: "DMs", "about-me": "about you", ruling: "commissioner posts", deadline: "deadlines", "new-owner": "teams changing hands", announcement: "announcements" };
  const single: Partial<Record<BaseballTag, string>> = { dm: "DM", "about-me": "about you", ruling: "commissioner post", deadline: "deadline", "new-owner": "team changing hands", announcement: "announcement" };
  if (counts.length) lines.push(`Worth a look: ${counts.map(([t, n]) => `${n} ${(n === 1 ? single : plural)[t]}`).join(", ")}.`);
  const deadlines = d.posts.filter((p) => !p.mine && p.tags.includes("deadline")).slice(0, 3);
  for (const p of deadlines) lines.push(`• ${[...new Set(p.dates)].join(", ")}: "${clip(p.text, 140)}" (${p.author})`);
  lines.push("From now on each new DM, post about you, ruling, deadline or team change is its own push. Read only: nothing is posted.");
  return { title: "Baseball Slack: first read done", body: lines.join("\n") };
}
