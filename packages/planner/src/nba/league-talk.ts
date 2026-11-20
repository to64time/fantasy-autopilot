/**
 * League talk: what the other 29 owners say on the league's Slack, read as data (Kyle, Oct 28 2026; League Intelligence
 * in docs/HAWKS-FRONT-OFFICE.md; docs/SLACK-INTEL.md has every rule and its reason). Pure: the worker hands it the
 * messages the Slack reader found (every channel and Kyle's chats with the other owners), the conversation and user
 * directories, and the league map's teams with their rosters; it returns:
 * - each post classified by its channel (trade block, agents, finalized deals, G-League moves, announcements, DMs),
 *   its poster matched to a team **only by a unique match** of the owner's Slack name to a franchise (or by Kyle's own
 *   list in leagues/hawks/slack.json), and the players it names matched to the 30 rosters by full name, by a unique
 *   last name (not a common word), or by a nickname Kyle listed ("Wemby");
 * - per team: who they are shopping, the positions they say they need, what they offer (picks, expiring money, young
 *   players), "will listen on everyone", their completed deals, their last post;
 * - the trade ideas re-ranked so a team shopping a player we would get comes first (`rankIdeasByTalk`);
 * - the pushes (`talkPushes`): a new post that names a player on our target list, or states a need one of our players
 *   to sell fills; once per post (the worker keeps the record);
 * - the drafted Slack reply (`draftSlackReply`), which Kyle sends himself: nothing here posts anywhere.
 * Nothing is inferred beyond these rules: a name that matches two players, or an owner whose name matches no team or
 * two, is left unmatched and listed, never guessed (CLAUDE.md hard rule 2 in spirit: data with its source).
 */
import type { LeagueIdea } from "./league";
import { nbaNameKey } from "./league";

export type PostKind = "trade-block" | "agent" | "deal" | "g-league-move" | "announcement" | "general" | "dm" | "other";
export type Need = "G" | "F" | "C";
export type TalkConversationKind = "channel" | "private" | "group-dm" | "dm";

/** A message as the Slack reader returns it (`@fa/connector-slack` `SlackMessage`). */
export interface TalkMessage {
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

export interface TalkConversation {
  id: string;
  name?: string;
  kind: TalkConversationKind;
  userId?: string;
}

export interface TalkUser {
  id: string;
  handle: string;
  displayName: string;
  realName?: string;
  isBot?: boolean;
}

export interface TalkTeam {
  teamId: string;
  name: string;
  shortName?: string;
  players: ReadonlyArray<{ id: string; name: string; positions: readonly string[] }>;
}

export interface NamedPlayer {
  id: string;
  name: string;
  teamId: string;
  teamName: string;
}

export interface TalkPost {
  id: string;
  at: string;
  channel: { id: string; name?: string; kind: TalkConversationKind };
  kind: PostKind;
  /** The poster: his Slack name, and his team when the match was unique. */
  author: string;
  teamId?: string;
  teamName?: string;
  /** Kyle's own post. */
  mine: boolean;
  /** For a DM: who Kyle is talking to (the other owner's team when matched). */
  withTeamId?: string;
  withTeamName?: string;
  text: string;
  permalink?: string;
  threadTs?: string;
  /** Players named who are on the poster's team (a trade-block post: he is shopping them). */
  shopping: NamedPlayer[];
  /** Players named who are on other teams. */
  wants: NamedPlayer[];
  /** Every player the post names. */
  mentions: NamedPlayer[];
  /** Positions the post asks for, in a sentence that asks ("looking for an upgrade at guard"). */
  needs: Need[];
  /** What the post offers, in a sentence that offers ("expiring money and picks available"). */
  offers: Array<"picks" | "expiring" | "young">;
  /** "Willing to listen on everyone." */
  openToAll: boolean;
  /** Names in the text that look like players but matched nothing or two players (shown, never guessed). */
  unmatched: string[];
}

export interface TeamTalk {
  teamId: string;
  name: string;
  /** The Slack names seen posting for this team. */
  owners: string[];
  posts: number;
  lastAt?: string;
  /** Players shopped in the window, newest post first, with the post's date. */
  shopping: Array<NamedPlayer & { at: string; postId: string }>;
  needs: Need[];
  offers: Array<"picks" | "expiring" | "young">;
  openToAll: boolean;
  /** Finalized deals and G-League moves naming the team (the post's text, newest first). */
  deals: Array<{ at: string; text: string; players: string[]; postId: string }>;
  /** DMs with this owner in the window. */
  dms: number;
}

export interface LeagueTalk {
  generatedAt: string;
  /** The window's first day (Pacific) and its length. */
  since: string;
  days: number;
  /** Posts in the window, newest first. */
  posts: TalkPost[];
  teams: TeamTalk[];
  /** Posters whose name matched no franchise (or two), with how often they posted; `notTeams` accounts left out. */
  unmatchedOwners: Array<{ author: string; posts: number }>;
  channels: Array<{ id: string; name?: string; kind: TalkConversationKind; posts: number }>;
  /** Agents' posts (free agents being marketed), newest first. */
  agentPosts: Array<{ at: string; text: string; players: string[]; postId: string; permalink?: string }>;
  /** Players named in agents' posts who are on a roster (an agent naming a rostered player is a tell, not a free agent). */
  notes: string[];
}

export interface TalkOptions {
  messages: readonly TalkMessage[];
  conversations?: readonly TalkConversation[];
  users?: readonly TalkUser[];
  teams: readonly TalkTeam[];
  myTeamId?: string;
  /** Slack user id, handle or display name → team id (leagues/hawks/slack.json `owners`; Kyle's word, never guessed). */
  owners?: Record<string, string>;
  /**
   * Slack user ids, handles or display names that are no franchise (the league's news feed, agent accounts; slack.json
   * `notTeams`, Kyle's word, Nov 5 2026): their posts are kept, never matched to a team, and not listed as unmatched.
   */
  notTeams?: readonly string[];
  /** A nickname or short name → the player's full name as the rosters spell it ("Wemby" → "Victor Wembanyama"). */
  nicknames?: Record<string, string>;
  /**
   * NBA players on no roster (Fantrax's free-agent pool), by full name. A post naming one in full is about him, so his
   * last name never matches a rostered namesake ("Seth Curry" is not Stephen), and his first name tells a first name
   * before a last name (audit BUG-027). Optional: without it the rosters' own first names and capitals decide.
   */
  otherPlayers?: readonly string[];
  now: Date;
  /** The window in days (Kyle: 30). */
  days?: number;
}

export const TALK_DAYS = 30;

/**
 * Surnames that are everyday words: matched by full name only (a "ball" in a sentence is not Lonzo). Extended on the
 * Nov 2 2026 audit (BUG-027: "looking for a small forward" read as shopping Javon Small) with the current players'
 * surnames that are everyday words: Small, Queen (Derik, Trevelin), Wade, Coward, Fears, Council, Monk, Towns, Post,
 * Hardy, Harden, Huff, Wolf, Dick, Gill, Temple, Mills.
 */
export const COMMON_WORD_SURNAMES = new Set(["ball", "young", "green", "white", "brown", "black", "rose", "love", "hill", "grant", "little", "best", "early", "strong", "long", "bell", "fox", "may", "king", "prince", "bishop", "ward", "wood", "wall", "banks", "fields", "rivers", "stone", "house", "price", "day", "west", "east", "north", "south", "bridges", "waters", "church", "hunter", "mason", "parker", "porter", "carter", "cook", "smart", "lively", "noel", "powell", "reed", "reid", "bates", "moody", "christie", "sharpe", "flagg", "castle", "miller", "walker", "baker", "butler", "fisher", "gordon", "hart", "jackson", "johnson", "james", "thomas", "williams", "brooks", "payne", "paul", "george", "martin", "lee", "allen", "hunt", "burns", "ford", "lane", "wells", "beal", "booker", "holiday", "bane", "wiggins", "wagner", "bey", "vassell", "braun", "small", "queen", "wade", "coward", "fears", "council", "monk", "towns", "post", "hardy", "harden", "huff", "wolf", "dick", "gill", "temple", "mills"]);

/** First names that are everyday words: never read as "a different first name" before a last name ("Will Curry play?"). */
const COMMON_WORD_FIRST_NAMES = new Set(["will", "max", "mark", "chance", "ace", "bill", "rich", "ray", "art", "june", "sky"]);

/** The text as words: lower case, no diacritics, no punctuation, one space between words, a space at each end. */
export const wordsOf = (s: string) => ` ${nbaNameKey(s.replace(/[^\p{L}\p{N}\s]/gu, " ")).replace(/\s+/g, " ").trim()} `;

/**
 * Words for franchise matching: lower case, no diacritics, split at anything not a letter or digit; a standalone "LA"
 * reads as "Los Angeles". Matching runs on whole words (audit BUG-026: on the space-stripped text "the Atlanta Hawks"
 * held "heat", "Heather" held "heat" and "Hornets" held "nets").
 */
function franchiseWords(s: string): string[] {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .flatMap((w) => (w === "la" ? ["los", "angeles"] : [w]));
}

/**
 * A franchise's keys, spaces dropped: the whole name, and its nickname: the last word, and for a name of three or more
 * words also the last two run together ("Portland Trail Blazers" → "blazers", "trailblazers"). Nicknames under four
 * letters are not used.
 */
function teamKeys(t: TalkTeam): { full: string; nicks: string[] } {
  const w = franchiseWords(t.name);
  const nicks = [w[w.length - 1] ?? "", ...(w.length >= 3 ? [w.slice(-2).join("")] : [])].filter((n) => n.length >= 4);
  return { full: w.join(""), nicks };
}

/** Does a run of whole words, run together, spell `key`? ("Portland Trailblazers" spells "portlandtrailblazers".) */
function spells(words: readonly string[], key: string): boolean {
  if (!key) return false;
  for (let i = 0; i < words.length; i++) {
    let run = "";
    for (let j = i; j < words.length && run.length < key.length; j++) {
      run += words[j];
      if (run === key) return true;
      if (!key.startsWith(run)) break;
    }
  }
  return false;
}

/** The franchises a text names on whole words: the whole name, or (with `nicknames`) a nickname. */
function teamsNamed(words: readonly string[], teams: readonly TalkTeam[], nicknames: boolean): TalkTeam[] {
  return teams.filter((t) => {
    const k = teamKeys(t);
    return spells(words, k.full) || (nicknames && k.nicks.some((n) => spells(words, n)));
  });
}

/**
 * The team an owner's Slack name points to: Kyle's own list first (id, handle or display name), then a unique franchise
 * match on whole words: the whole franchise name inside the Slack name (parenthetical dropped), or exactly one
 * franchise's nickname.
 */
export function matchOwner(candidates: readonly string[], teams: readonly TalkTeam[], owners: Record<string, string> = {}): TalkTeam | undefined {
  for (const c of candidates) {
    const listed = owners[c] ?? owners[c.toLowerCase()];
    if (listed) return teams.find((t) => t.teamId === listed);
  }
  for (const raw of candidates) {
    const w = franchiseWords(raw.replace(/\(.*?\)/g, ""));
    if (!w.length) continue;
    const full = teamsNamed(w, teams, false);
    if (full.length === 1) return full[0]!;
    const nick = teams.filter((t) => teamKeys(t).nicks.some((n) => spells(w, n)));
    if (nick.length === 1) return nick[0]!;
  }
  return undefined;
}

interface PlayerIndex {
  byFull: Map<string, NamedPlayer[]>;
  byLast: Map<string, NamedPlayer[]>;
  nicknames: Map<string, NamedPlayer[]>;
  positions: Map<string, string[]>;
  /** Each rostered player's first name (his full name's first word). */
  firstOf: Map<string, string>;
  /** First names known to be first names: every rostered player's and every `otherPlayers` one's, less everyday words. */
  firstNames: Set<string>;
  /** Full names of NBA players on no roster: named in full, they are about him, not a rostered namesake. */
  others: Set<string>;
}

function indexPlayers(teams: readonly TalkTeam[], nicknames: Record<string, string> = {}, otherPlayers: readonly string[] = []): PlayerIndex {
  const byFull = new Map<string, NamedPlayer[]>();
  const byLast = new Map<string, NamedPlayer[]>();
  const positions = new Map<string, string[]>();
  const firstOf = new Map<string, string>();
  const firstNames = new Set<string>();
  const push = (m: Map<string, NamedPlayer[]>, k: string, p: NamedPlayer) => m.set(k, [...(m.get(k) ?? []), p]);
  const addFirst = (first: string) => {
    if (first.length >= 3 && !COMMON_WORD_FIRST_NAMES.has(first) && !COMMON_WORD_SURNAMES.has(first)) firstNames.add(first);
  };
  for (const t of teams) {
    for (const p of t.players) {
      const np: NamedPlayer = { id: p.id, name: p.name, teamId: t.teamId, teamName: t.name };
      const full = nbaNameKey(p.name);
      if (!full) continue;
      push(byFull, full, np);
      positions.set(p.id, [...p.positions]);
      const parts = full.split(" ");
      firstOf.set(p.id, parts[0]!);
      if (parts.length >= 2) {
        push(byLast, parts.slice(1).join(" "), np);
        addFirst(parts[0]!);
      }
    }
  }
  const others = new Set<string>();
  for (const name of otherPlayers) {
    const full = nbaNameKey(name);
    const parts = full.split(" ");
    if (parts.length < 2 || byFull.has(full)) continue;
    others.add(full);
    addFirst(parts[0]!);
  }
  const nicks = new Map<string, NamedPlayer[]>();
  for (const [nick, fullName] of Object.entries(nicknames)) {
    const hits = byFull.get(nbaNameKey(fullName));
    if (hits && nbaNameKey(nick)) nicks.set(nbaNameKey(nick), hits);
  }
  return { byFull, byLast, nicknames: nicks, positions, firstOf, firstNames, others };
}

const has = (words: string, key: string) => key.length > 0 && words.includes(` ${key} `);

interface Token {
  key: string;
  /** Written with a capital and then lower case ("Seth", not "seth" or "OTB"). */
  capital: boolean;
  /** The sentence's first word (a capital there says nothing). */
  initial: boolean;
}

/** The text's phrases: split at sentence ends and list punctuation, each a list of words keyed as `nbaNameKey` keys them. */
function phrasesOf(text: string): Token[][] {
  const out: Token[][] = [];
  for (const sentence of text.split(/[.!?\n]+/)) {
    let initial = true;
    for (const phrase of sentence.split(/[,;:()[\]{}/|&+"“”]+|\s[-–—]+\s/)) {
      const tokens: Token[] = [];
      for (const raw of phrase.split(/[^\p{L}\p{N}]+/u)) {
        const key = raw ? nbaNameKey(raw) : "";
        if (!key) continue;
        tokens.push({ key, capital: /^\p{Lu}\p{Ll}/u.test(raw), initial });
        initial = false;
      }
      if (tokens.length) out.push(tokens);
    }
  }
  return out;
}

/** "Steph" and "Stephen", "Cam" and "Cameron": the same first name written short. */
const sameFirstName = (a: string, b: string) => a === b || (Math.min(a.length, b.length) >= 3 && (a.startsWith(b) || b.startsWith(a)));

/**
 * When a bare last name names someone else: every place the text writes it, the word before it (in the same phrase) is a
 * first name other than this player's ("Seth Curry" is not Stephen Curry; "Thanasis Antetokounmpo" is not Giannis).
 * A word before it is read as a first name when it is a known first name (`firstNames`) or, past a sentence's first
 * word, written with a capital; it is not when it is his own first name written short, another rostered player's last
 * name or a nickname (a list: "Kuzma Poole"). Returns the words as written ("seth curry"), or undefined when at least
 * one place names him (audit BUG-027).
 */
function otherFirstName(phrases: readonly Token[][], key: string, first: string | undefined, idx: PlayerIndex): string | undefined {
  const n = key.split(" ").length;
  let named: string | undefined;
  for (const tokens of phrases) {
    for (let i = 0; i + n <= tokens.length; i++) {
      if (tokens.slice(i, i + n).map((t) => t.key).join(" ") !== key) continue;
      const prev = tokens[i - 1];
      const firstName = !!prev && !(first && sameFirstName(prev.key, first)) && !idx.byLast.has(prev.key) && !idx.nicknames.has(prev.key) && (idx.firstNames.has(prev.key) || (prev.capital && !prev.initial));
      if (!firstName) return undefined;
      named ??= `${prev!.key} ${key}`;
    }
  }
  return named;
}

/** The players a text names: full names, Kyle's nicknames, then unique last names that are not everyday words. */
export function matchPlayers(text: string, idx: PlayerIndex): { players: NamedPlayer[]; unmatched: string[] } {
  const words = wordsOf(text);
  const found = new Map<string, NamedPlayer>();
  const unmatched: string[] = [];
  let rest = words;
  const take = (key: string, hits: NamedPlayer[]) => {
    if (hits.length === 1) {
      found.set(hits[0]!.id, hits[0]!);
      rest = rest.split(` ${key} `).join(" ");
    } else if (hits.length > 1 && !unmatched.includes(key)) unmatched.push(key);
  };
  for (const [key, hits] of idx.byFull) if (has(rest, key)) take(key, hits);
  for (const [key, hits] of idx.nicknames) if (has(rest, key)) take(key, hits);
  // A player on no roster named in full is about him: his last name is not left for a rostered namesake.
  for (const key of idx.others) if (has(rest, key)) rest = rest.split(` ${key} `).join(" ");
  let phrases: Token[][] | undefined;
  for (const [key, hits] of idx.byLast) {
    if (key.length < 4 || COMMON_WORD_SURNAMES.has(key) || !has(rest, key)) continue;
    if (hits.length === 1 && !found.has(hits[0]!.id)) {
      const other = otherFirstName((phrases ??= phrasesOf(text)), key, idx.firstOf.get(hits[0]!.id), idx);
      if (other) {
        if (!unmatched.includes(other)) unmatched.push(other);
        continue;
      }
      take(key, hits);
    } else if (hits.length > 1 && !hits.some((h) => found.has(h.id)) && !unmatched.includes(key)) unmatched.push(key);
  }
  return { players: [...found.values()], unmatched };
}

const WANT = /\b(looking for|look for|need|needs|needing|upgrade at|upgrade for|hoping for|in the market for|want|wants|wanting|seeking|searching for|interested in|wtb|buying|buyer for|could use|in need of|targeting)\b/;
const OFFER = /\b(available|otb|on the block|listen|listening|cut deals|cut a deal|moving|shopping|selling|for sale|up for grabs|willing|open to|taking offers|offers on|wts)\b/;
const GUARD = /\b(guard|guards|pg|sg|point guard|combo guard|backcourt|ball handler|playmaker)\b/;
const FORWARD = /\b(forward|forwards|wing|wings|sf|pf|3 and d|three and d)\b/;
const CENTER = /\b(center|centers|centre|big|bigs|big man|rim protector)\b/;
const OPEN_ALL = /\b(listen|listening|open|offers) (on|to|for) (everyone|anyone|anything|all|the whole roster)\b|\beveryone( is| s)? available\b|\bwhole roster\b/;

/**
 * The clauses of one sentence (split at commas, semicolons, colons, dashes, brackets and "but") that state a want:
 * a clause with a want and no offer, and the verbless clauses right after it. A clause with both is left out, as a
 * whole sentence with both was.
 */
function wantClauses(sentence: string): string[] {
  const out: string[] = [];
  let mode: "want" | "offer" | undefined;
  for (const c of sentence.split(/[,;:()\u2013\u2014]|\s-\s|\bbut\b/i).map((x) => wordsOf(x))) {
    if (!c.trim()) continue;
    const w = WANT.test(c);
    const o = OFFER.test(c);
    if (w || o) mode = w && o ? undefined : w ? "want" : "offer";
    if (mode === "want") out.push(c);
  }
  return out;
}

export function classifyChannel(name: string | undefined, kind: TalkConversationKind): PostKind {
  if (kind === "dm" || kind === "group-dm") return "dm";
  const n = (name ?? "").toLowerCase();
  if (/finaliz|official.?deal/.test(n)) return "deal";
  if (/trade/.test(n)) return "trade-block";
  if (/agent/.test(n)) return "agent";
  if (/callup|senddown|send.?down|g.?league|minors/.test(n)) return "g-league-move";
  if (/announce/.test(n)) return "announcement";
  if (n === "general") return "general";
  return "other";
}

const dayKey = (iso: string) => iso.slice(0, 10);

/** The messages → the league talk. */
export function parseLeagueTalk(o: TalkOptions): LeagueTalk {
  const days = o.days ?? TALK_DAYS;
  const sinceMs = o.now.getTime() - days * 86_400_000;
  const since = new Date(sinceMs).toISOString().slice(0, 10);
  const convs = new Map((o.conversations ?? []).map((c) => [c.id, c]));
  const users = new Map((o.users ?? []).map((u) => [u.id, u]));
  const idx = indexPlayers(o.teams, o.nicknames, o.otherPlayers);
  const teamOf = new Map<string, TalkTeam | undefined>();
  const notTeams = new Set((o.notTeams ?? []).map((n) => n.toLowerCase()));
  /** Authors who are no franchise, by the name their posts carry. */
  const notTeamAuthors = new Set<string>();
  const ownerTeam = (userId: string | undefined, userName: string | undefined): { author: string; team?: TalkTeam } => {
    const u = userId ? users.get(userId) : undefined;
    const author = u?.displayName || u?.realName || userName || userId || "someone";
    const key = userId ?? `name:${author}`;
    const candidates = [...(userId ? [userId] : []), ...(u ? [u.displayName, u.realName ?? "", u.handle] : []), ...(userName ? [userName] : [])].filter(Boolean);
    if (!teamOf.has(key)) {
      const none = candidates.some((c) => notTeams.has(c.toLowerCase()));
      if (none) notTeamAuthors.add(author);
      teamOf.set(key, none ? undefined : matchOwner(candidates, o.teams, o.owners));
    }
    return { author, team: teamOf.get(key) };
  };
  const posts: TalkPost[] = [];
  for (const m of o.messages) {
    const atMs = Date.parse(m.at);
    if (!Number.isFinite(atMs) || atMs < sinceMs || atMs > o.now.getTime() + 60_000) continue;
    const conv = convs.get(m.channelId);
    const kind: TalkConversationKind = conv?.kind ?? (m.channelId.startsWith("D") ? "dm" : m.channelId.startsWith("G") ? "private" : "channel");
    const channelName = conv?.name ?? (kind === "dm" ? undefined : m.channelName);
    const postKind = classifyChannel(channelName, kind);
    const { author, team } = ownerTeam(m.userId, m.userName);
    const mine = !!o.myTeamId && team?.teamId === o.myTeamId;
    const withTeam = kind === "dm" && conv?.userId ? ownerTeam(conv.userId, undefined).team : undefined;
    const { players, unmatched } = matchPlayers(m.text, idx);
    const own = team ? players.filter((p) => p.teamId === team.teamId) : [];
    const others = team ? players.filter((p) => p.teamId !== team.teamId) : players;
    const needs = new Set<Need>();
    const offers = new Set<"picks" | "expiring" | "young">();
    for (const raw of m.text.split(/[.!?\n]+/)) {
      const s = wordsOf(raw);
      if (!s.trim()) continue;
      const wants = WANT.test(s);
      const offersIn = OFFER.test(s);
      // A sentence that both wants and offers is read clause by clause (audit BUG-124: "Looking for a center, willing
      // to move picks." gave no need): a position counts in a wanting clause, and a clause with neither verb follows
      // the one before it ("looking for a guard, a wing or a big, willing to move picks").
      for (const c of wants && offersIn ? wantClauses(raw) : wants ? [s] : []) {
        if (GUARD.test(c)) needs.add("G");
        if (FORWARD.test(c)) needs.add("F");
        if (CENTER.test(c)) needs.add("C");
      }
      if (offersIn || (!wants && /\b(picks?|expiring|young)\b/.test(s) && OFFER.test(wordsOf(m.text)))) {
        if (/\bpicks?\b/.test(s)) offers.add("picks");
        if (/\bexpiring\b/.test(s)) offers.add("expiring");
        if (/\byoung\b/.test(s)) offers.add("young");
      }
    }
    posts.push({
      id: m.id,
      at: m.at,
      channel: { id: m.channelId, ...(channelName ? { name: channelName } : {}), kind },
      kind: postKind,
      author,
      ...(team ? { teamId: team.teamId, teamName: team.name } : {}),
      mine,
      ...(withTeam ? { withTeamId: withTeam.teamId, withTeamName: withTeam.name } : {}),
      text: m.text,
      ...(m.permalink ? { permalink: m.permalink } : {}),
      ...(m.threadTs ? { threadTs: m.threadTs } : {}),
      shopping: postKind === "trade-block" || postKind === "dm" || postKind === "general" ? own : [],
      wants: postKind === "trade-block" || postKind === "dm" ? others : [],
      mentions: players,
      needs: [...needs],
      offers: [...offers],
      openToAll: OPEN_ALL.test(wordsOf(m.text)),
      unmatched,
    });
  }
  posts.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

  const teams: TeamTalk[] = o.teams.map((t) => ({ teamId: t.teamId, name: t.name, owners: [], posts: 0, shopping: [], needs: [], offers: [], openToAll: false, deals: [], dms: 0 }));
  const byTeam = new Map(teams.map((t) => [t.teamId, t]));
  const unmatchedOwners = new Map<string, number>();
  const channels = new Map<string, LeagueTalk["channels"][number]>();
  const agentPosts: LeagueTalk["agentPosts"] = [];
  const notes: string[] = [];
  // A deal post's teams: franchise names and nicknames on whole words (audit BUG-026).
  const teamNamesIn = (text: string): TalkTeam[] => teamsNamed(franchiseWords(text), o.teams, true);
  for (const p of posts) {
    const ch = channels.get(p.channel.id) ?? { id: p.channel.id, ...(p.channel.name ? { name: p.channel.name } : {}), kind: p.channel.kind, posts: 0 };
    ch.posts++;
    channels.set(p.channel.id, ch);
    if (!p.teamId && p.kind !== "agent" && p.kind !== "deal" && !notTeamAuthors.has(p.author)) unmatchedOwners.set(p.author, (unmatchedOwners.get(p.author) ?? 0) + 1);
    const t = p.teamId ? byTeam.get(p.teamId) : undefined;
    if (t && !p.mine) {
      t.posts++;
      if (!t.lastAt) t.lastAt = p.at;
      if (!t.owners.includes(p.author)) t.owners.push(p.author);
      for (const s of p.shopping) if (!t.shopping.some((x) => x.id === s.id)) t.shopping.push({ ...s, at: p.at, postId: p.id });
      for (const n of p.needs) if (!t.needs.includes(n)) t.needs.push(n);
      for (const x of p.offers) if (!t.offers.includes(x)) t.offers.push(x);
      if (p.openToAll) t.openToAll = true;
    }
    if (p.kind === "dm") {
      const other = p.mine ? (p.withTeamId ? byTeam.get(p.withTeamId) : undefined) : t;
      if (other) other.dms++;
    }
    if (p.kind === "deal" || p.kind === "g-league-move") {
      const named = p.teamId && p.kind === "g-league-move" ? [byTeam.get(p.teamId)!] : teamNamesIn(p.text).map((x) => byTeam.get(x.teamId)!);
      for (const team of named) team.deals.push({ at: p.at, text: p.text, players: p.mentions.map((x) => x.name), postId: p.id });
    }
    if (p.kind === "agent") {
      agentPosts.push({ at: p.at, text: p.text, players: p.mentions.map((x) => x.name), postId: p.id, ...(p.permalink ? { permalink: p.permalink } : {}) });
      for (const x of p.mentions) notes.push(`${dayKey(p.at)}: an agent's post names ${x.name}, who is on ${x.teamName}'s roster`);
    }
  }
  return {
    generatedAt: o.now.toISOString(),
    since,
    days,
    posts,
    teams,
    unmatchedOwners: [...unmatchedOwners].map(([author, n]) => ({ author, posts: n })).sort((a, b) => b.posts - a.posts),
    channels: [...channels.values()].sort((a, b) => b.posts - a.posts),
    agentPosts,
    notes,
  };
}

// ---- The ideas and the talk ----

export interface IdeaTalk {
  /** Names of the players we would get that the team is shopping. */
  shopping: string[];
  /** Their stated needs that a player we would give fills. */
  needs: Need[];
  /** Their latest post's date. */
  lastAt?: string;
}

/** Ideas with the team's talk on each, a team shopping a player we would get first (stable otherwise). */
export function rankIdeasByTalk<T extends Pick<LeagueIdea, "teamId" | "get" | "give" | "getNames">>(ideas: readonly T[], talk: LeagueTalk | undefined, givePositions: (id: string) => readonly string[]): Array<T & { talk?: IdeaTalk }> {
  if (!talk) return [...ideas];
  const byTeam = new Map(talk.teams.map((t) => [t.teamId, t]));
  const tagged = ideas.map((i) => {
    const t = byTeam.get(i.teamId);
    if (!t || (!t.shopping.length && !t.needs.length)) return i as T & { talk?: IdeaTalk };
    const shopping = i.get.filter((id) => t.shopping.some((s) => s.id === id)).map((id) => i.getNames[i.get.indexOf(id)] ?? id);
    const needs = t.needs.filter((n) => i.give.some((id) => givePositions(id).includes(n)));
    if (!shopping.length && !needs.length) return i as T & { talk?: IdeaTalk };
    return { ...i, talk: { shopping, needs, ...(t.lastAt ? { lastAt: t.lastAt } : {}) } };
  });
  return [...tagged.filter((i) => i.talk?.shopping.length), ...tagged.filter((i) => !i.talk?.shopping.length)];
}

// ---- The pushes (once per post; the worker keeps which were sent) ----

export interface TalkPush {
  postId: string;
  teamId?: string;
  title: string;
  body: string;
  path: string;
}

export interface TalkPushContext {
  /** Players we want: those in tonight's ideas' "get" and on the free-agent lists. */
  targets: ReadonlyArray<{ id: string; name: string }>;
  /** Our players the contracts board marks to sell, with their positions. */
  sells: ReadonlyArray<{ id: string; name: string; positions: readonly string[] }>;
  /** Open ideas with a team tonight. */
  ideasWith?: (teamId: string) => number;
  path?: string;
}

const NEED_WORD: Record<Need, string> = { G: "a guard", F: "a forward", C: "a center" };
const excerpt = (s: string, n = 220) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** A push per new post that names one of our targets or states a need one of our sells fills (never for our own posts). */
export function talkPushes(posts: readonly TalkPost[], ctx: TalkPushContext): TalkPush[] {
  const out: TalkPush[] = [];
  const targets = new Map(ctx.targets.map((t) => [t.id, t.name]));
  for (const p of posts) {
    if (p.mine || !(p.kind === "trade-block" || p.kind === "dm" || p.kind === "general")) continue;
    const shopped = p.shopping.filter((s) => targets.has(s.id)).map((s) => s.name);
    const fills = p.needs.flatMap((n) => ctx.sells.filter((s) => s.positions.includes(n)).map((s) => ({ need: n, name: s.name })));
    if (!shopped.length && !fills.length) continue;
    const who = p.teamName ?? p.author;
    const where = p.channel.kind === "dm" ? "in a DM to you" : `in #${p.channel.name ?? "a channel"}`;
    const n = p.teamId ? ctx.ideasWith?.(p.teamId) : undefined;
    const lines = [
      shopped.length ? `${who} is shopping ${shopped.join(" and ")}, on your target list.` : "",
      fills.length ? `${who} wants ${[...new Set(fills.map((f) => NEED_WORD[f.need]))].join(" and ")}; you have ${[...new Set(fills.map((f) => f.name))].join(", ")} to sell.` : "",
      `"${excerpt(p.text)}" (${where})`,
      n ? `${n} idea${n === 1 ? "" : "s"} with them on the League tab; 👍 drafts your reply.` : "No idea with them clears the bar tonight; the League tab has their post.",
    ].filter(Boolean);
    out.push({ postId: p.id, ...(p.teamId ? { teamId: p.teamId } : {}), title: shopped.length ? `League talk: ${who} is shopping ${shopped[0]}${shopped.length > 1 ? ` + ${shopped.length - 1}` : ""}` : `League talk: ${who} needs ${NEED_WORD[fills[0]!.need]}`, body: lines.join("\n"), path: ctx.path ?? "/l/hawks/league#talk" });
  }
  return out;
}

// ---- The drafted Slack reply (Operations; Kyle sends it himself) ----

const r1 = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(1)}`;
const firstName = (author: string) => {
  const m = author.match(/\(([^)]+)\)/);
  return m?.[1]?.trim().split(/\s+/)[0];
};

/** A plain Slack message answering a post with an idea: the ask, the trade, our reasoning in their terms. */
export function draftSlackReply(idea: Pick<LeagueIdea, "teamName" | "timeline" | "giveNames" | "getNames" | "mePerGame" | "themPerGame">, post: Pick<TalkPost, "author" | "channel" | "at" | "shopping" | "needs"> | undefined, myName: string, opts: { salaries?: string } = {}): string {
  const name = post ? firstName(post.author) : undefined;
  const hello = name ? `Hey ${name},` : "Hey,";
  const saw = post ? ` saw your post${post.channel.kind === "dm" ? "" : ` in #${post.channel.name ?? "the trade block"}`}${post.shopping.length ? ` about ${post.shopping.map((s) => s.name).join(" and ")}` : post.needs.length ? ` looking for ${post.needs.map((n) => NEED_WORD[n]).join(" and ")}` : ""}.` : "";
  const fit = idea.timeline === "contender" ? "it helps you now" : idea.timeline === "rebuilder" ? "it adds long-term value for your rebuild" : "it fits your lineup";
  const lines = [
    `${hello}${saw} Would you do ${idea.getNames.join(" + ")} for ${idea.giveNames.join(" + ")}?`,
    `From your side ${fit}: ${r1(idea.themPerGame)} lineup points a game across your window by our numbers${idea.themPerGame >= 0 ? ", nothing lost" : ""}. For us it is a longer-window move (${r1(idea.mePerGame)} a game over five seasons).`,
    ...(opts.salaries ? [`Salaries: ${opts.salaries}.`] : []),
    "Happy to talk numbers or a different shape.",
    "",
    `(Draft by the ${myName} front office: edit it, then send it yourself in Slack. Once agreed, the WordPress post is drafted on the same to-do item.)`,
  ];
  return lines.join("\n");
}

/** One line for a page or a push: the window's posts, teams heard from, channels. */
export function talkSummary(talk: LeagueTalk): string {
  const heard = talk.teams.filter((t) => t.posts > 0).length;
  const shopping = talk.teams.reduce((s, t) => s + t.shopping.length, 0);
  const dms = talk.posts.filter((p) => p.kind === "dm").length;
  return `${talk.posts.length} posts in ${talk.days} days from ${heard} teams in ${talk.channels.length} conversations; ${shopping} players named as shopped${dms ? `; ${dms} DMs` : ""}${talk.unmatchedOwners.length ? `; ${talk.unmatchedOwners.length} poster${talk.unmatchedOwners.length === 1 ? "" : "s"} not matched to a team` : ""}`;
}
