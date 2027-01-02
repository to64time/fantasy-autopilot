/**
 * Trade inquiries in League talk (Kyle, Dec 1 2026, multiple choice: "Counters for inquiries", "DMs only", "3 versions +
 * theirs", and "dont post anything until i tell you to" → "Notify me, post nothing"; docs/SLACK-INTEL.md → Trade
 * inquiries). Pure: the worker hands it the parsed talk's posts and the league map's teams; it returns, per DM that asks
 * about one of Kyle's players without offering anything for him, the players asked about and the players of theirs the
 * poster named after it in the same DM. The counters themselves are the Brainstorm's (`inquiryCounters`); the push that
 * carries them is built here. Nothing here is sent anywhere but Kyle's own notification: the drafted reply waits until
 * he tells a chat to send it.
 *
 * - **Which posts**: another owner's DM or group DM with Kyle (never a channel: Kyle's "DMs only"), not an offer (an
 *   offer has both sides: `detectTradeOffers`), that names at least one Hawks player (`readOffer`'s one-sided reading on
 *   the two rosters: a first name alone after "interested in", "Maybe Achiuwa or Poole") in a sentence that asks ("interested",
 *   "lemme know", "what would it take"…; `ASKING`) and does not say no ("not interested in Poole anymore"). Kyle's own
 *   first name is never a player's ("Kyle what would it take…" is not Kyle Kuzma).
 * - **Theirs**: the poster's later posts in the same conversation, up to a day and before their next inquiry or offer
 *   there, that name players of their own and none of Kyle's ("I have bagley on a very similar deal": the Knicks, Dec 1
 *   2026): the version "theirs" is built on them.
 * - **Answered**: Kyle's posts after it in the conversation are its `replies`; an inquiry is notified whether or not he
 *   has answered (a first answer rarely settles the price).
 */
import type { CounterVersion, InquiryCounter } from "./brainstorm";
import type { TalkPost } from "./league-talk";
import { type DetectOffersOptions, MAX_OFFER_VERSIONS, type OfferReply, type OfferTeam, type TradeOffer, offerTime, offerWhere, ownFirstNames, readOffer, repliesTo, sameConversation, teamShortName } from "./trade-offers";

/** Players asked about in one post at most (one set of counters each). */
export const MAX_INQUIRY_PLAYERS = 3;
/** Follow-ups that name their players count for this long after the inquiry. */
export const INQUIRY_FOLLOW_UP_MS = 24 * 3_600_000;
/**
 * Asking words, counted only in the sentence that names the Hawks player ("Interested in Poole", "Maybe Achiuwa or Poole
 * … lemme know", "what would it take to get Poole"). Everyday verbs on their own ("need", "want", "maybe", "thoughts",
 * "deal", "do you") are not asking: "Did you see Poole last night? I need to watch more" is small talk (audit, Dec 1
 * 2026). Asking what of theirs Kyle likes for his player is asking too ("Anyone interest you on my team for Kuzma?":
 * Dallas, Dec 3 2026, missed until "interest you" was added).
 */
const ASKING =
  /\b(interested|interest in|available|asking (?:price|for)|price|lemme know|let me know|lmk|what would it take|what(?:'s|’s| is|s)? it take|what do you want|what would you want|what are you looking for|how much|on the block|shopping|looking at|would you (?:move|trade|deal|sell|part with|consider|take)|wanna (?:move|trade|deal)|trade (?:for|me|you)|make (?:you )?an offer|offer (?:for|on)|how about|what about|(?:i|we|i'd|i’d|id|i would|we'd|we’d) (?:want|need|take)|thoughts on (?:moving|trading)|open to (?:moving|trading)|willing to (?:move|trade)|interests? you|catch(?:es)? your eye|(?:anyone|anybody|anything|who) (?:on my (?:team|roster) )?(?:do )?you like)\b/i;
/** A sentence that says no: "not interested in Poole anymore", "I'll pass on Kuzma". */
const DECLINING = /\b(?:not|no longer|never|isn['’]?t|aren['’]?t|wasn['’]?t|don['’]?t|doesn['’]?t|won['’]?t)\b[^.!?\n]{0,25}\b(?:interested|interest|looking|shopping|want|need)\b|\b(?:pass|passing|out) on\b|\bno (?:interest|thanks)\b/i;
/** A post's sentences: a line break, "!" / "?", or a full stop that is not an initial's or "Jr." ("P.J. Washington"). */
const sentencesOf = (text: string): string[] =>
  text
    .split(/\n+|(?<=[!?])\s+|(?<=(?<!\b[A-Za-z]|\b[JS]r)\.)\s+/)
    .map((x) => x.trim())
    .filter(Boolean);

export interface InquiryPlayer {
  id: string;
  name: string;
}

export interface TradeInquiry {
  /** The post's id (`<channel>:<ts>`): one inquiry per post. */
  id: string;
  at: string;
  channel: { id: string; name?: string; kind: TalkPost["channel"]["kind"] };
  teamId: string;
  teamName: string;
  author: string;
  permalink?: string;
  text: string;
  /** Kyle's players asked about, in the post's order (at most `MAX_INQUIRY_PLAYERS`). */
  players: InquiryPlayer[];
  /** The poster's own players named after it in the same conversation (a day at most), with the post that named each. */
  theirs: Array<InquiryPlayer & { postId: string; at: string }>;
  /** Names read through a one-letter slip, shown so Kyle can check. */
  typos: Array<{ written: string; name: string }>;
  replies?: OfferReply[];
  /** The counters, per player asked about, when the worker built them (at the push). */
  counters?: InquiryCounter[];
  /** Why there are no counters, when the worker could not build them. */
  countersNote?: string;
}

/**
 * The inquiries among the posts, newest first as the posts are. `offers` are the posts already read as offers (never an
 * inquiry too).
 */
export function detectInquiries(posts: readonly TalkPost[], o: DetectOffersOptions & { offers?: ReadonlyArray<Pick<TradeOffer, "id">> }): TradeInquiry[] {
  const mine = o.teams.find((t) => t.teamId === o.myTeamId);
  if (!mine) return [];
  const offerIds = new Set((o.offers ?? []).map((x) => x.id));
  const notFirstNames = ownFirstNames(posts, o.teams);
  const readText = (text: string, poster: OfferTeam) => readOffer(text, poster, mine, { teams: o.teams, ...(o.nicknames ? { nicknames: o.nicknames } : {}), notFirstNames, maxVersions: o.maxVersions ?? MAX_OFFER_VERSIONS });
  const read = (p: TalkPost, poster: OfferTeam) => readText(p.text, poster);
  const fromOwner = (p: TalkPost) => !p.mine && !!p.teamId && p.teamId !== o.myTeamId && (p.channel.kind === "dm" || p.channel.kind === "group-dm");
  const out: TradeInquiry[] = [];
  for (const p of posts) {
    if (!fromOwner(p) || offerIds.has(p.id)) continue;
    const poster = o.teams.find((t) => t.teamId === p.teamId);
    if (!poster) continue;
    const r = read(p, poster);
    if (r.versions.length) continue; // an offer, which the offer reader has
    if (!r.oneSided?.mine.length) continue;
    // Only a sentence that both asks and names his player counts, and never one that says no.
    const players: InquiryPlayer[] = [];
    const typos: typeof r.typos = [];
    for (const sentence of sentencesOf(p.text)) {
      if (!ASKING.test(sentence) || DECLINING.test(sentence)) continue;
      const rs = readText(sentence, poster);
      for (const v of rs.oneSided?.mine ?? []) v.give.forEach((id, k) => (players.some((x) => x.id === id) ? undefined : players.push({ id, name: v.giveNames[k]! })));
      for (const t of rs.typos) if (!typos.some((x) => x.written === t.written)) typos.push(t);
    }
    if (!players.length) continue;
    out.push({ id: p.id, at: p.at, channel: p.channel, teamId: poster.teamId, teamName: poster.name, author: p.author, ...(p.permalink ? { permalink: p.permalink } : {}), text: p.text, players: players.slice(0, MAX_INQUIRY_PLAYERS), theirs: [], typos });
  }
  // Theirs: the poster's later posts in the conversation naming players of their own only, up to a day, before their next
  // inquiry or offer there; Kyle's answers after it.
  for (const q of out) {
    const start = Date.parse(q.at);
    const nextAsk = [...out.filter((x) => x.id !== q.id && x.teamId === q.teamId), ...posts.filter((x) => offerIds.has(x.id))]
      .filter((x) => Date.parse(x.at) > start && sameConversation(q as Pick<TalkPost, "id" | "channel">, x as Pick<TalkPost, "id" | "channel">))
      .map((x) => Date.parse(x.at))
      .sort((a, b) => a - b)[0];
    const end = Math.min(start + INQUIRY_FOLLOW_UP_MS, nextAsk ?? Number.POSITIVE_INFINITY);
    const poster = o.teams.find((t) => t.teamId === q.teamId)!;
    const later = posts.filter((x) => fromOwner(x) && x.teamId === q.teamId && x.id !== q.id && Date.parse(x.at) > start && Date.parse(x.at) < end && !offerIds.has(x.id) && sameConversation(q as Pick<TalkPost, "id" | "channel">, x)).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    for (const x of later) {
      const r = read(x, poster);
      if (r.versions.length || r.oneSided?.mine.length) continue;
      for (const v of r.oneSided?.theirs ?? []) v.get.forEach((id, k) => (q.theirs.some((t) => t.id === id) ? undefined : q.theirs.push({ id, name: v.getNames[k]!, postId: x.id, at: x.at })));
    }
    const replies = repliesTo(q as Pick<TalkPost, "id" | "at" | "channel">, posts, nextAsk !== undefined ? new Date(nextAsk).toISOString() : undefined);
    if (replies.length) q.replies = replies;
  }
  return out;
}

// ---- The push (Kyle's notification; nothing is posted anywhere) ----

const surname = (name: string) => name.trim().split(/\s+/).slice(1).join(" ") || name;
const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;
const signed = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(1)}`;
const excerpt = (s: string, n = 200) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};
const LABEL: Record<CounterVersion["label"], string> = { ask: "Ask", expected: "Expected", "walk-away": "Walk-away", "best-for-you": "Best for you", theirs: "Theirs, as named" };

/** The Trades page with a counter loaded: his player out, their players and picks in (pick ids "pick:<year>|<round>|<from>"). */
export function counterPath(teamId: string, v: Pick<CounterVersion, "give" | "get" | "withheld">, league = "hawks"): string {
  const enc = (xs: readonly string[]) => xs.map(encodeURIComponent).join(",");
  const players = (xs: readonly string[]) => xs.filter((x) => !x.startsWith("pick:"));
  // A protected pick or a swap is not on the Trades page: the link loads the rest (the card names the term).
  const picks = (xs: readonly string[]) => xs.filter((x) => x.startsWith("pick:") && !x.includes("~")).map((x) => x.slice(5));
  // The salary the version keeps on a player Kyle sends, as the Trades page's "I keep" takes it ($M): the link grades the
  // trade the row describes (Dec 5 2026: Chicago's "you keep $1.819M of Precious Achiuwa's salary" opened an illegal grade
  // with nothing kept).
  const kept = v.withheld && v.give.includes(v.withheld.id) ? [`keep=${encodeURIComponent(v.withheld.id)}`, `keepm=${v.withheld.amount / 1e6}`] : [];
  const params = [`team=${encodeURIComponent(teamId)}`, ...(players(v.give).length ? [`give=${enc(players(v.give))}`] : []), ...(players(v.get).length ? [`get=${enc(players(v.get))}`] : []), ...(picks(v.give).length ? [`picks=${enc(picks(v.give))}`] : []), ...(picks(v.get).length ? [`tpicks=${enc(picks(v.get))}`] : []), ...kept];
  return `/l/${league}/trades?${params.join("&")}`;
}

/** One counter as a line: what comes back, both sides' change a game, the salary check. */
export function counterLine(v: CounterVersion): string {
  const back = v.getNames.join(" + ") || "nothing";
  const salary = v.salary.verdict === "legal" ? "salaries match" : v.salary.verdict === "illegal" ? `illegal: ${v.salary.note ?? "salaries do not match"}` : v.salary.verdict === "unchecked" ? "salaries not checked" : `salaries ${v.salary.verdict}${v.salary.note ? ` (${v.salary.note})` : ""}`;
  return `${LABEL[v.label]}: ${back} · you ${signed(v.mePerGame)}/g, them ${signed(v.themPerGame)}/g · ${salary}`;
}

/** The counter Kyle would lead with: the expected version, else the best one for him, else the one they named. */
export function leadCounter(c: InquiryCounter): CounterVersion | undefined {
  return c.versions.find((v) => v.label === "expected") ?? c.bestForYou ?? c.theirs;
}

/** The Slack reply for Kyle to send himself (never sent from here): the lead counter, in his words' register. */
export function draftInquiryReply(q: Pick<TradeInquiry, "teamName">, c: InquiryCounter, v: CounterVersion): string {
  const keep = v.withheld ? `, with me keeping $${(v.withheld.amount / 1e6).toFixed(1)}M of his salary this season` : "";
  return `Thanks for asking about ${firstName(c.focus.name)}. Would you do ${v.getNames.join(" + ")} for him${keep}? Open to tweaks.`;
}

export interface InquiryPush {
  postId: string;
  teamId: string;
  title: string;
  body: string;
  path: string;
}

/**
 * One push per inquiry (and one per later post that names their players: `followUp`): the post, then per player asked
 * about each counter as a line, the lottery effect of the lead one (`lottery`, from the worker), a note per player, the
 * drafted reply (not sent), and the Trades page with the lead counter loaded.
 */
export function inquiryPush(q: TradeInquiry, ctx: { teams?: ReadonlyArray<{ name: string }>; league?: string; lottery?: readonly string[]; followUp?: { postId: string; at: string; text: string }; notes?: Record<string, readonly string[]> } = {}): InquiryPush {
  const who = teamShortName(q.teamName, ctx.teams);
  const asked = q.players.map((p) => surname(p.name)).join(" or ");
  const counters = q.counters ?? [];
  const lines: string[] = [];
  if (ctx.followUp) lines.push(`${q.teamName} ${offerWhere(q)}, ${offerTime(ctx.followUp.at)}: "${excerpt(ctx.followUp.text)}" (after asking about ${asked}, ${offerTime(q.at)})`);
  else lines.push(`${q.teamName} ${offerWhere(q)}, ${offerTime(q.at)}: "${excerpt(q.text)}"`);
  if (q.typos.length) lines.push(`Read as: ${q.typos.map((t) => `"${t.written}" = ${t.name}`).join(", ")}.`);
  if (q.theirs.length) lines.push(`They named: ${q.theirs.map((t) => t.name).join(", ")}.`);
  for (const c of counters) {
    lines.push(`${c.focus.name}:`);
    if (c.untouchable) {
      lines.push(...c.notes);
      continue;
    }
    const shown = ctx.followUp ? [c.theirs].filter((v): v is CounterVersion => !!v) : [...c.versions, ...(c.bestForYou ? [c.bestForYou] : []), ...(c.theirs ? [c.theirs] : [])];
    lines.push(...shown.map((v) => `· ${counterLine(v)}`));
    lines.push(...c.notes.filter((n) => !ctx.followUp || !/no version leaves|no counter with/.test(n)));
    lines.push(...(ctx.notes?.[c.focus.id] ?? []));
  }
  if (!counters.length) lines.push(q.countersNote ?? "No counters: the league map or the values were not there.");
  const lead = counters.map((c) => ({ c, v: ctx.followUp ? c.theirs : leadCounter(c) })).find((x) => x.v);
  lines.push(...(ctx.lottery ?? []));
  if (lead?.v) lines.push(`Draft reply, not sent (tell a chat to send it): "${draftInquiryReply(q, lead.c, lead.v)}"`);
  lines.push("On the Trades page: the lead counter, with every contract, the grade and the case against; change the players there to grade the others.");
  const title = ctx.followUp ? `${who} named ${q.theirs.filter((t) => t.postId === ctx.followUp!.postId).map((t) => surname(t.name)).join(" + ") || "their players"} for ${asked}` : `${who} asks about ${asked}: your counters`;
  return { postId: ctx.followUp?.postId ?? q.id, teamId: q.teamId, title, body: lines.join("\n"), path: lead?.v ? counterPath(q.teamId, lead.v, ctx.league) : `/l/${ctx.league ?? "hawks"}/league#talk` };
}
