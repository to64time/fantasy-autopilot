/**
 * The open offers list (build E; Kyle, Dec 3 2026: "E: open offers list"): every trade conversation on Slack in one place,
 * the offers both ways. Kyle's own offers in his DMs are read as the other owners' are (`detectSentOffers`: `readOffer`
 * with the owner words turned round, "one of your 2nd rounders" being the other team's), so each conversation with an
 * offer in it is one row (`offerThreads`): the newest offer, who made it, the newest post, whose move it is.
 *
 * A row is open until Kyle closes it with Done or Dead on the Trades page (`LeagueSettings.offerCloses`; a newer offer in
 * the conversation opens it again) or nobody has posted in it for seven days ("Button + 7 days quiet"): a closed row stays
 * in the history below the open ones. A Hawks player or pick in the newest offer of two open rows with different teams is
 * a conflict ("Page + push on reply"): the page warns on both rows, and when the other team answers in one of them the
 * worker pushes once, naming the other open offers (`conflictLines`, `offerReplyPush`). A trade in the site's feed closes
 * the rows it settles (`feedCloses`; Kyle, Dec 3 2026: "Offers close themselves", "Mine + others' trades", "Push if not my
 * trade"): Done for the partner of Kyle's own trade, Dead for any other row naming a player who moved, one push when
 * another team's trade did it (`feedClosePush`). Reads only: nothing is sent.
 */
import type { TalkPost } from "./league-talk";
import { type DetectOffersOptions, type OfferPush, type OfferReply, type OfferTeam, type TradeOffer, offerPath, offerTime, ownFirstNames, readOffer, sameConversation, teamShortName } from "./trade-offers";

/** Kyle's own offer in a DM with another owner, read from his side as theirs are (`give` is still the Hawks'). */
export interface SentOffer extends Omit<TradeOffer, "reply" | "replies"> {
  sent: true;
  /** The other team's posts after it in the DM, oldest first, up to Kyle's next offer there. */
  answers?: OfferReply[];
}

export type AnyOffer = TradeOffer | SentOffer;
export const isSent = (o: AnyOffer): o is SentOffer => (o as SentOffer).sent === true;

/** A conversation's key: the DM (or group DM) itself; in a channel, the offer's thread. */
export function conversationKey(p: Pick<TalkPost, "id" | "channel" | "threadTs">): string {
  if (p.channel.kind === "dm" || p.channel.kind === "group-dm") return p.channel.id;
  const ts = p.threadTs ?? (p.id.includes(":") ? p.id.slice(p.id.indexOf(":") + 1) : p.id);
  return `${p.channel.id}:${ts}`;
}

/** The first names the other owners go by in their own Slack names ("Denver Nuggets (Sam)" → "Sam"). */
function ownerFirstNames(posts: readonly TalkPost[]): string[] {
  const out = new Set<string>();
  for (const p of posts) {
    if (p.mine) continue;
    const m = p.author.match(/\(([^)]+)\)/)?.[1]?.trim().split(/\s+/)[0];
    if (m) out.add(m);
  }
  return [...out];
}

/**
 * The other teams in a group DM: its members from Slack (`TalkPost.withTeamIds`) and anyone who has posted in it, Kyle's
 * team left out.
 */
export function groupDmTeams(p: Pick<TalkPost, "channel" | "withTeamIds">, posts: readonly TalkPost[], myTeamId: string): string[] {
  const ids = new Set(p.withTeamIds ?? []);
  for (const q of posts) if (!q.mine && q.teamId && q.channel.id === p.channel.id) ids.add(q.teamId);
  ids.delete(myTeamId);
  return [...ids];
}

const wordIn = (text: string, word: string) => new RegExp(`(^|[^\\p{L}])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}])`, "iu").test(text);

/**
 * Is a team named or addressed in Kyle's post: tagged ("@Denver Nuggets (Sam)"), its owner's first name as his posts
 * carry it ("Sam,"), or its franchise name, city or nickname?
 */
function addresses(text: string, team: { teamId: string; name: string; shortName?: string }, posts: readonly TalkPost[]): boolean {
  const names = new Set<string>([team.name, ...(team.shortName ? [team.shortName] : [])]);
  const w = team.name.trim().split(/\s+/);
  names.add(w[w.length - 1]!);
  names.add(w.slice(0, -1).join(" "));
  for (const q of posts) {
    if (q.mine || q.teamId !== team.teamId) continue;
    const first = q.author.match(/\(([^)]+)\)/)?.[1]?.trim().split(/\s+/)[0];
    if (first) names.add(first);
  }
  return [...names].filter((n) => n.length >= 3).some((n) => wordIn(text, n));
}

/**
 * Kyle's offers in his DMs (build E): his own post in a DM with a matched owner, read by `readOffer` from his side, kept
 * when it reads as an offer with at least one version. "Hey Sam, would you do…" never reads Sam as a player: the owners'
 * first names, and Kyle's, are never first names here. Each with the other team's answers after it.
 *
 * In a group DM (Kyle and several owners) the offer is the team's whose side it reads on: read against each team in the
 * chat, kept for the one team whose reading has an offer; when several do, the one whose players it names, then the one
 * it addresses (a tag, the owner's first name, the franchise). A post still fitting two teams after that is left out,
 * never guessed.
 */
export function detectSentOffers(posts: readonly TalkPost[], o: DetectOffersOptions): SentOffer[] {
  const mine = o.teams.find((t) => t.teamId === o.myTeamId);
  if (!mine) return [];
  const notFirstNames = [...ownFirstNames(posts, o.teams), ...ownerFirstNames(posts)];
  const read = (text: string, partner: OfferTeam) => readOffer(text, partner, mine, { teams: o.teams, ...(o.nicknames ? { nicknames: o.nicknames } : {}), notFirstNames, writer: "hawks", ...(o.maxVersions ? { maxVersions: o.maxVersions } : {}) });
  const out: SentOffer[] = [];
  for (const p of posts) {
    if (!p.mine) continue;
    let partner: OfferTeam | undefined;
    let r: ReturnType<typeof read> | undefined;
    if (p.channel.kind === "dm") {
      if (!p.withTeamId || p.withTeamId === o.myTeamId) continue;
      partner = o.teams.find((t) => t.teamId === p.withTeamId);
      if (!partner) continue;
      r = read(p.text, partner);
    } else if (p.channel.kind === "group-dm") {
      let fits = groupDmTeams(p, posts, o.myTeamId)
        .map((id) => o.teams.find((t) => t.teamId === id))
        .filter((t): t is OfferTeam => !!t)
        .map((t) => ({ t, r: read(p.text, t) }))
        .filter((x) => x.r.cue && x.r.versions.length);
      const narrow = (keep: (x: (typeof fits)[number]) => boolean) => {
        const k = fits.filter(keep);
        if (k.length) fits = k;
      };
      if (fits.length > 1) narrow((x) => x.r.versions.some((v) => v.get.length > 0));
      if (fits.length > 1) narrow((x) => addresses(p.text, x.t, posts));
      if (fits.length !== 1) continue;
      partner = fits[0]!.t;
      r = fits[0]!.r;
    } else continue;
    if (!r.cue || !r.versions.length) continue;
    const { cue: _cue, oneSided: _oneSided, ...reading } = r;
    const ts = p.id.includes(":") ? p.id.slice(p.id.indexOf(":") + 1) : undefined;
    out.push({ sent: true, id: p.id, ...(ts ? { ts } : {}), at: p.at, channel: p.channel, kind: p.kind, teamId: partner.teamId, teamName: partner.name, author: p.author, ...(p.permalink ? { permalink: p.permalink } : {}), ...(p.threadTs ? { threadTs: p.threadTs } : {}), text: p.text, ...reading });
  }
  for (const s of out) {
    const next = out.filter((x) => x.id !== s.id && x.teamId === s.teamId && Date.parse(x.at) > Date.parse(s.at) && sameConversation(s, x)).map((x) => Date.parse(x.at)).sort((a, b) => a - b)[0] ?? Number.POSITIVE_INFINITY;
    const answers = posts
      .filter((q) => !q.mine && q.teamId === s.teamId && Date.parse(q.at) > Date.parse(s.at) && Date.parse(q.at) < next && sameConversation(s, q))
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
      .map((q) => ({ id: q.id, at: q.at, text: q.text, ...(q.permalink ? { permalink: q.permalink } : {}) }));
    if (answers.length) s.answers = answers;
  }
  return out;
}

/** A row's key: the conversation, and for a group DM or a channel thread (which can hold several teams' offers) the team. */
export function offerRowKey(conversation: string, kind: TalkPost["channel"]["kind"], teamId: string): string {
  return kind === "dm" ? conversation : `${conversation}|${teamId}`;
}

/** The conversation part of a row's key. */
export const offerRowConversation = (key: string): string => key.split("|")[0]!;

/**
 * Whether a stored close belongs to a row: the same conversation and the same team. Keys written before audit B-48
 * carried the team only sometimes, so the key's conversation and the close's own `teamId` decide, in either form.
 */
export function closeIsFor(close: Pick<OfferClose, "key" | "teamId">, thread: Pick<OfferThread, "key" | "teamId">): boolean {
  return close.teamId === thread.teamId && offerRowConversation(close.key) === offerRowConversation(thread.key);
}

/** One trade conversation: a DM (or a channel thread) with an offer in it, either way. Stored on the talk snapshot. */
export interface OfferThread {
  key: string;
  teamId: string;
  teamName: string;
  channel: TradeOffer["channel"];
  /** Every offer in it, oldest first: `me` is Kyle's, `them` the other team's. */
  offers: Array<{ id: string; at: string; by: "me" | "them" }>;
  /** The newest post in it by Kyle or the other team, at or after its newest offer. */
  last: { id: string; at: string; by: "me" | "them"; text: string; permalink?: string };
}

/**
 * The trade conversations in the talk (build E): one per DM, group DM or channel thread with an offer in it, the offers
 * both ways oldest first, and its newest post by Kyle or that team. Newest activity first.
 */
export function offerThreads(posts: readonly TalkPost[], received: readonly TradeOffer[], sent: readonly SentOffer[]): OfferThread[] {
  const byKey = new Map<string, OfferThread>();
  const all: Array<{ o: AnyOffer; by: "me" | "them" }> = [...received.map((o) => ({ o, by: "them" as const })), ...sent.map((o) => ({ o, by: "me" as const }))].sort((a, b) => Date.parse(a.o.at) - Date.parse(b.o.at));
  for (const { o, by } of all) {
    // A conversation is one team's: an offer from another team in the same group DM or thread is its own row. The key
    // never depends on which other offers are still in the talk (audit B-48: the team suffix came and went as another
    // team's older offer aged out, and a Done or Dead stored under the old key stopped matching): a one-to-one DM is
    // its conversation, a group DM or a channel thread is its conversation and the team.
    const key = offerRowKey(conversationKey(o), o.channel.kind, o.teamId);
    const t = byKey.get(key);
    const entry = { id: o.id, at: o.at, by };
    const last = { id: o.id, at: o.at, by, text: o.text, ...(o.permalink ? { permalink: o.permalink } : {}) };
    if (t) {
      t.offers.push(entry);
      t.last = last;
    } else byKey.set(key, { key, teamId: o.teamId, teamName: o.teamName, channel: o.channel, offers: [entry], last });
  }
  const threads = [...byKey.values()];
  // In a group DM, Kyle's offer to one team is no post in another team's row.
  const sentTo = new Map(sent.map((o) => [o.id, o.teamId]));
  for (const t of threads) {
    const newest = Date.parse(t.offers[t.offers.length - 1]!.at);
    const after = posts
      .filter((p) => (p.mine ? (sentTo.get(p.id) ?? t.teamId) === t.teamId : p.teamId === t.teamId) && Date.parse(p.at) >= newest && conversationKey(p) === offerRowConversation(t.key))
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const p = after[after.length - 1];
    if (p && Date.parse(p.at) >= Date.parse(t.last.at)) t.last = { id: p.id, at: p.at, by: p.mine ? "me" : "them", text: p.text, ...(p.permalink ? { permalink: p.permalink } : {}) };
  }
  return threads.sort((a, b) => Date.parse(b.last.at) - Date.parse(a.last.at));
}

/** Kyle's Done or Dead on a row (`LeagueSettings.offerCloses`): it holds while the row's newest offer is `offerId`. */
export interface OfferClose {
  key: string;
  offerId: string;
  teamId: string;
  teamName: string;
  how: "done" | "dead";
  at: string;
  by: string;
  /** Why, when the system closed it (a feed trade: "the trade of Thu, Dec 3, 7:05 PM PST: Atlanta Hawks send …"). */
  note?: string;
}

/** A row with no post from either side for this long closes on its own (Kyle, Dec 3 2026: "Button + 7 days quiet"). */
export const OFFER_QUIET_DAYS = 7;

export type OfferRowStatus = "open" | "quiet" | "done" | "dead";

export interface OfferConflict {
  /** A Hawks player's Fantrax id, or a pick's key (`<year>|<round>|<from>`). */
  id: string;
  name: string;
  /** The other open rows with it in their newest offer. */
  with: Array<{ key: string; teamId: string; teamName: string; by: "me" | "them"; at: string }>;
}

export interface OfferRow {
  thread: OfferThread;
  /** The newest offer in the conversation; undefined only when it is no longer among the talk's offers. */
  offer?: AnyOffer;
  by: "me" | "them";
  status: OfferRowStatus;
  /** Whose move: the other team's when Kyle posted last, his when they did. */
  move: "me" | "them";
  closed?: OfferClose;
  conflicts: OfferConflict[];
}

/** What the Hawks would send in an offer, every version: the players by id, the picks by key, each with its name. */
export function hawksSide(o: Pick<TradeOffer, "versions">): Array<{ id: string; name: string }> {
  const out = new Map<string, string>();
  for (const v of o.versions) {
    v.give.forEach((id, k) => out.set(id, v.giveNames[k] ?? id));
    v.givePicks.forEach((key, k) => out.set(key, v.giveNames[v.give.length + k] ?? key));
  }
  return [...out].map(([id, name]) => ({ id, name }));
}

/**
 * The rows of the open offers list: each conversation with its status, whose move it is and its conflicts. Open rows
 * first, the newest activity first; then the closed ones (Done, Dead, quiet), newest first.
 */
export function offerRows(input: { threads: readonly OfferThread[]; offers: readonly TradeOffer[]; sent: readonly SentOffer[]; closes?: readonly OfferClose[]; now: Date; quietDays?: number }): OfferRow[] {
  const byId = new Map<string, AnyOffer>([...input.offers, ...input.sent].map((o) => [o.id, o]));
  const quietMs = (input.quietDays ?? OFFER_QUIET_DAYS) * 86_400_000;
  const rows: OfferRow[] = input.threads.map((thread) => {
    const newest = thread.offers[thread.offers.length - 1]!;
    const offer = byId.get(newest.id);
    // The newest close for this conversation, if it was made on its newest offer (a newer offer opens the row again).
    const closed = [...(input.closes ?? [])].filter((c) => closeIsFor(c, thread)).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
    const holds = closed && closed.offerId === newest.id ? closed : undefined;
    const quiet = input.now.getTime() - Date.parse(thread.last.at) > quietMs;
    const status: OfferRowStatus = holds ? holds.how : quiet ? "quiet" : "open";
    return { thread, ...(offer ? { offer } : {}), by: newest.by, status, move: thread.last.by === "me" ? "them" : "me", ...(holds ? { closed: holds } : {}), conflicts: [] };
  });
  const open = rows.filter((r) => r.status === "open");
  for (const r of open) {
    if (!r.offer) continue;
    for (const item of hawksSide(r.offer)) {
      const others = open.filter((x) => x !== r && x.thread.teamId !== r.thread.teamId && x.offer && hawksSide(x.offer).some((i) => i.id === item.id));
      if (others.length) r.conflicts.push({ id: item.id, name: item.name, with: others.map((x) => ({ key: x.thread.key, teamId: x.thread.teamId, teamName: x.thread.teamName, by: x.by, at: x.offer!.at })) });
    }
  }
  const newestFirst = (a: OfferRow, b: OfferRow) => Date.parse(b.thread.last.at) - Date.parse(a.thread.last.at);
  return [...open.sort(newestFirst), ...rows.filter((r) => r.status !== "open").sort(newestFirst)];
}

/** "Thybulle is also in your open offers with Charlotte (yours, Thu, Dec 3, 11:28 AM PST) and Boston (theirs, …)." */
export function conflictLines(row: Pick<OfferRow, "conflicts">, teams: ReadonlyArray<{ name: string }> = []): string[] {
  const list = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
  return row.conflicts.map((c) => `${c.name} is also in your open offers with ${list(c.with.map((w) => `${teamShortName(w.teamName, teams)} (${w.by === "me" ? "yours" : "theirs"}, ${offerTime(w.at)})`))}.`);
}

/** The offer in a few words from Kyle's side: "Thybulle for Lonzo Ball + a 2nd (their pick)". */
export function offerSummary(o: Pick<TradeOffer, "versions">): string {
  const v = o.versions[0];
  if (!v) return "no version read";
  const side = (names: readonly string[], loose: readonly string[]) => [...names, ...loose.map((t) => `"${t}"`)].join(" + ") || "nothing";
  const give = side(v.giveNames, v.unresolvedPicks.filter((u) => u.side === "give").map((u) => u.text));
  const get = side(v.getNames, v.unresolvedPicks.filter((u) => u.side === "get").map((u) => u.text));
  return `${give} for ${get}${o.versions.length > 1 ? ` (${o.versions.length} versions)` : ""}`;
}

const clip = (text: string, n = 220) => {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/**
 * The push when another team answers in an open row with a conflict (Kyle, Dec 3 2026: "Page + push on reply"): their
 * words, the offer it answers, and every other open offer with the same Hawks player or pick in it. One per row per read.
 */
export function offerReplyPush(row: OfferRow, answers: ReadonlyArray<{ id: string; at: string; text: string }>, ctx: { teams?: ReadonlyArray<{ name: string }>; league?: string } = {}): OfferPush {
  const who = teamShortName(row.thread.teamName, ctx.teams);
  const newest = answers[answers.length - 1]!;
  const what = row.offer ? offerSummary(row.offer) : "an offer no longer in League talk";
  const lines = [
    `${row.thread.teamName}, ${offerTime(newest.at)}: ${answers.map((a) => `"${clip(a.text)}"`).join(" ")}`,
    `${row.by === "me" ? "Your" : "Their"} newest offer there: ${what}.`,
    ...conflictLines(row, ctx.teams),
    "Every open offer is at the top of the Trades page; Done or Dead closes one.",
  ];
  const names = row.conflicts.map((c) => c.name.split(/\s+/).slice(1).join(" ") || c.name);
  return { postId: newest.id, teamId: row.thread.teamId, title: `${who} answered: ${names.join(" + ")} also offered elsewhere`, body: lines.join("\n"), path: row.offer ? offerPath(row.offer, 0, ctx.league) : `/l/${ctx.league ?? "hawks"}/trades#offers` };
}

// ---- Offers that close themselves (Kyle, Dec 3 2026: "Offers close themselves", "Mine + others' trades", "Push if not
// my trade") ----

/** A trade of the site's feed (#woj-bombs), one per post: what each team sent, players only (picks are not checked). */
export interface FeedTrade {
  postId: string;
  at: string;
  /** The post in plain words ("Atlanta Hawks send Matisse Thybulle to Boston Celtics for Lonzo Ball, 2030 2nd (BOS)"). */
  line: string;
  teams: ReadonlyArray<{ teamId: string; name: string; sent: readonly string[] }>;
}

/** One row a feed trade closes. */
export interface FeedClose {
  key: string;
  offerId: string;
  teamId: string;
  teamName: string;
  how: "done" | "dead";
  /** The players of the row's newest offer the trade moved. */
  moved: string[];
  postId: string;
  /** Kyle's own trade. */
  mine: boolean;
  /** For the row's history: "the trade of <time>: <line>". */
  note: string;
}

/** Lower case, letters only, suffixes gone ("Kelly Oubre Jr." and "Kelly Oubre" are one; "Nikola Jokić" and "Jokic" too). */
export const playerNameKey = (name: string) =>
  name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z\s]/g, "")
    .replace(/\b(?:jr|sr|ii|iii|iv)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** Words that make a post in an offer's conversation about a trade (offer, counter, a pick, an answer to one). */
const TRADE_TALK = /\b(?:trades?|traded|trading|deals?|offers?|offered|counter(?:ed|s)?|accept(?:ed|s)?|declined?|pass(?:ing)?|interested|swap|picks?|1sts?|2nds?|firsts?|seconds?|for (?:him|them|that)|no thanks|works for me|send it)\b/i;

/** How long after the newest offer any post in its conversation counts as an answer to it. */
export const ANSWER_WINDOW_MS = 3 * 86_400_000;

/**
 * Whether another team's post in an offer's conversation answers that offer: posted within three days of the newest
 * offer there ("Let me think about it"), or later and talking trade or naming a player of the offer (any version). A
 * DM about something else long after (Memphis, the commissioner, on the league fee on Dec 4 2026 in the DM of his
 * Nov 24 Kuzma-for-Fox offer) is no answer, and draws no "answered" push; the DM read still pushes it on its own.
 */
export function aboutTheOffer(post: Pick<TalkPost, "at" | "text" | "mentions">, offer: Pick<TradeOffer, "versions"> | undefined, newestOfferAt: string): boolean {
  if (Date.parse(post.at) - Date.parse(newestOfferAt) <= ANSWER_WINDOW_MS) return true;
  if (TRADE_TALK.test(post.text)) return true;
  if (!offer) return false;
  const names = new Set(offerPlayers(offer).map(playerNameKey));
  return post.mentions.some((m) => names.has(playerNameKey(m.name)));
}

/** The players one version of an offer names, either side (picks left out). */
function versionPlayers(v: TradeOffer["versions"][number]): string[] {
  return [...v.giveNames.slice(0, v.give?.length ?? 0), ...v.getNames.slice(0, v.get?.length ?? 0)];
}

/** Every player named in an offer, either side, every version (picks left out). */
export function offerPlayers(o: Pick<TradeOffer, "versions">): string[] {
  return [...new Set(o.versions.flatMap(versionPlayers))];
}

/**
 * The rows the feed's trades close, oldest trade first, each row at most once: an open row whose newest offer came
 * before the trade and names, in every version, a player the trade moved from one of the row's two teams. Kyle's own trade marks its partner's row Done when the offer
 * there names a player who moved (the deal that went through) and every other such row Dead (Thybulle sold to Boston
 * kills the Charlotte, Denver and New Orleans offers); another team's trade marks such a row Dead (the player Kyle asked
 * for went elsewhere). A trade with the partner that moved nobody in the offer leaves the row open. Picks are not checked.
 */
export function feedCloses(input: { rows: readonly OfferRow[]; trades: readonly FeedTrade[]; myTeamId: string }): FeedClose[] {
  const out: FeedClose[] = [];
  const done = new Set<string>();
  const trades = [...input.trades].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  for (const t of trades) {
    // Each moved player with the team that sent him: a name alone is not the player (audit B-50: suffixes are
    // stripped, and 30 teams share names), so he counts for a row only when one of the row's two teams sent him.
    const moved = new Map<string, Set<string>>();
    for (const side of t.teams) for (const n of side.sent) moved.set(playerNameKey(n), (moved.get(playerNameKey(n)) ?? new Set<string>()).add(side.teamId));
    if (!moved.size) continue;
    const mine = t.teams.some((x) => x.teamId === input.myTeamId);
    for (const r of input.rows) {
      if (r.status !== "open" || !r.offer || done.has(r.thread.key)) continue;
      const newest = r.thread.offers[r.thread.offers.length - 1]!;
      if (Date.parse(newest.at) >= Date.parse(t.at)) continue;
      const went = (n: string) => {
        const from = moved.get(playerNameKey(n));
        return !!from && (from.has(input.myTeamId) || from.has(r.thread.teamId));
      };
      const hit = offerPlayers(r.offer).filter(went);
      if (!hit.length) continue;
      const partner = mine && t.teams.some((x) => x.teamId === r.thread.teamId);
      // An offer written as alternatives ("Thybulle for Miller, or Kuzma for Miller") is dead only when every version
      // names a player who moved; a version nobody touched is still a live offer, so the row stays open. The deal with
      // the partner itself went through in whichever version it took, so that row is Done on any.
      if (!partner && !r.offer.versions.every((v) => versionPlayers(v).some(went))) continue;
      done.add(r.thread.key);
      out.push({ key: r.thread.key, offerId: newest.id, teamId: r.thread.teamId, teamName: r.thread.teamName, how: partner ? "done" : "dead", moved: hit, postId: t.postId, mine, note: `the trade of ${offerTime(t.at)}: ${t.line}` });
    }
  }
  return out;
}

const listNames = (xs: readonly string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/**
 * The push for another team's trade that closed Kyle's offers ("Push if not my trade"): the trade, each row it closed
 * with the player who moved, and any other open offer with a team in the trade. None for his own trades.
 */
export function feedClosePush(t: FeedTrade, closes: readonly FeedClose[], rows: readonly OfferRow[], ctx: { teams?: ReadonlyArray<{ name: string }>; league?: string } = {}): OfferPush | undefined {
  const mineClosed = closes.filter((c) => c.postId === t.postId);
  if (!mineClosed.length || mineClosed.some((c) => c.mine)) return undefined;
  const byKey = new Map(rows.map((r) => [r.thread.key, r]));
  const closedKeys = new Set(mineClosed.map((c) => c.key));
  const lines = [`${t.line} (${offerTime(t.at)}).`];
  for (const c of mineClosed) {
    const r = byKey.get(c.key);
    const what = r?.offer ? `${r.by === "me" ? "you offered" : "they offered"} ${offerSummary(r.offer)}` : "an offer";
    lines.push(`Your offer with ${c.teamName} (${what}) is marked Dead: ${listNames(c.moved)} moved.`);
  }
  for (const r of rows) {
    if (r.status !== "open" || closedKeys.has(r.thread.key) || !t.teams.some((x) => x.teamId === r.thread.teamId)) continue;
    lines.push(`Still open with ${r.thread.teamName}: ${r.offer ? offerSummary(r.offer) : "an offer no longer in League talk"}.`);
  }
  lines.push("Reopen on the Trades page undoes it.");
  const teams = [...new Set(mineClosed.map((c) => teamShortName(c.teamName, ctx.teams)))];
  const movers = listNames([...new Set(mineClosed.flatMap((c) => c.moved))]);
  return { postId: t.postId, teamId: mineClosed[0]!.teamId, title: `${movers} traded: your offer${mineClosed.length > 1 ? "s" : ""} with ${listNames(teams)} marked Dead`, body: lines.join("\n"), path: `/l/${ctx.league ?? "hawks"}/trades#offers` };
}
