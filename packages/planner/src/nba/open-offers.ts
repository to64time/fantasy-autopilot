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
 * worker pushes once, naming the other open offers (`conflictLines`, `offerReplyPush`). Reads only: nothing is sent.
 */
import type { TalkPost } from "./league-talk";
import { type DetectOffersOptions, type OfferPush, type OfferReply, type TradeOffer, offerPath, offerTime, ownFirstNames, readOffer, sameConversation, teamShortName } from "./trade-offers";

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
 * Kyle's offers in his DMs (build E): his own post in a one-to-one DM with a matched owner, read by `readOffer` from his
 * side, kept when it reads as an offer with at least one version. "Hey Sam, would you do…" never reads Sam as a player:
 * the owners' first names, and Kyle's, are never first names here. Each with the other team's answers after it.
 */
export function detectSentOffers(posts: readonly TalkPost[], o: DetectOffersOptions): SentOffer[] {
  const mine = o.teams.find((t) => t.teamId === o.myTeamId);
  if (!mine) return [];
  const notFirstNames = [...ownFirstNames(posts, o.teams), ...ownerFirstNames(posts)];
  const out: SentOffer[] = [];
  for (const p of posts) {
    if (!p.mine || p.channel.kind !== "dm" || !p.withTeamId || p.withTeamId === o.myTeamId) continue;
    const partner = o.teams.find((t) => t.teamId === p.withTeamId);
    if (!partner) continue;
    const r = readOffer(p.text, partner, mine, { teams: o.teams, ...(o.nicknames ? { nicknames: o.nicknames } : {}), notFirstNames, writer: "hawks", ...(o.maxVersions ? { maxVersions: o.maxVersions } : {}) });
    if (!r.cue || !r.versions.length) continue;
    const { cue: _cue, oneSided: _oneSided, ...reading } = r;
    const ts = p.id.includes(":") ? p.id.slice(p.id.indexOf(":") + 1) : undefined;
    out.push({ sent: true, id: p.id, ...(ts ? { ts } : {}), at: p.at, channel: p.channel, kind: p.kind, teamId: partner.teamId, teamName: partner.name, author: p.author, ...(p.permalink ? { permalink: p.permalink } : {}), ...(p.threadTs ? { threadTs: p.threadTs } : {}), text: p.text, ...reading });
  }
  for (const s of out) {
    const next = out.filter((x) => x.id !== s.id && Date.parse(x.at) > Date.parse(s.at) && sameConversation(s, x)).map((x) => Date.parse(x.at)).sort((a, b) => a - b)[0] ?? Number.POSITIVE_INFINITY;
    const answers = posts
      .filter((q) => !q.mine && q.teamId === s.teamId && Date.parse(q.at) > Date.parse(s.at) && Date.parse(q.at) < next && sameConversation(s, q))
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
      .map((q) => ({ id: q.id, at: q.at, text: q.text, ...(q.permalink ? { permalink: q.permalink } : {}) }));
    if (answers.length) s.answers = answers;
  }
  return out;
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
    // A conversation is one team's: an offer from another team in the same group DM or thread is its own row.
    const base = conversationKey(o);
    const key = !byKey.has(base) || byKey.get(base)!.teamId === o.teamId ? base : `${base}|${o.teamId}`;
    const t = byKey.get(key);
    const entry = { id: o.id, at: o.at, by };
    const last = { id: o.id, at: o.at, by, text: o.text, ...(o.permalink ? { permalink: o.permalink } : {}) };
    if (t) {
      t.offers.push(entry);
      t.last = last;
    } else byKey.set(key, { key, teamId: o.teamId, teamName: o.teamName, channel: o.channel, offers: [entry], last });
  }
  const threads = [...byKey.values()];
  for (const t of threads) {
    const newest = Date.parse(t.offers[t.offers.length - 1]!.at);
    const after = posts
      .filter((p) => (p.mine || p.teamId === t.teamId) && Date.parse(p.at) >= newest && conversationKey(p) === t.key.split("|")[0])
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
    const closed = [...(input.closes ?? [])].filter((c) => c.key === thread.key).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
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
