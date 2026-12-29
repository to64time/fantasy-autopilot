/**
 * Trade offers in League talk (Kyle, Nov 25 2026, his multiple-choice answers "Push + trade page", "Contracts + grade",
 * "DMs + public posts": "When this happens I would like to see the trade and all the player contracts and/or draft
 * picks"; docs/SLACK-INTEL.md → Trade offers). Pure: the worker hands it the parsed talk's posts and the league map's
 * teams (rosters and picks); it returns, per post that offers Kyle a trade, the versions of the trade, the timing notes
 * and whatever it could not match.
 *
 * - **Which posts**: another owner's DM or group DM with Kyle, or his trade-block / general post that names a Hawks
 *   player; never Kyle's own. An offer has something on both sides (a Hawks player or pick, and one of the poster's): a
 *   post naming only Hawks players is a want, not an offer.
 * - **Names, on the two rosters only** (the poster's and the Hawks'): the full name or a nickname Kyle listed, then a
 *   last name unique on the two rosters (an everyday-word surname too, "Fox", written with a capital), then a first
 *   name unique on them ("Zion"), then a one-letter slip in a word of six letters or more that fits one player only
 *   ("Prescious" → Precious Achiuwa). A name two players share, or a capitalised name on neither roster, is listed as
 *   unresolved, never guessed.
 * - **Sides by roster**, never by word order: the poster's players are what Kyle gets, the Hawks' what he gives. A pick
 *   ("my 2027 1st", "the 2028 2nd (LAC)", "your 2027 1st", "a first") goes to the side the "for" puts it on, or the one
 *   "my" / "your" names, and is resolved on that team's pick list when exactly one pick fits; else it stays as written,
 *   flagged.
 * - **Versions**: lines of dashes or a line "Or" split the post into alternatives; "X (or Y)" and "X or Y" on one side are
 *   one version per choice; at most `MAX_OFFER_VERSIONS`, and a post with more says how many.
 * - **Notes**: a parenthesis that is neither an alternative nor a pick's team ("(after 12/1)") is a timing note on the
 *   name before it.
 * - **Answered**: Kyle's later posts in the same DM (or the offer's thread), up to the poster's next offer there, are
 *   kept as its `replies` (`reply`, the first): an answered offer is never pushed and is listed after the open ones
 *   (Kyle, Nov 25 2026).
 * The push (`offerPush`) and the Trades page link (`offerPath`) are built here too; the worker stores the offers on the
 * `hawks-league-talk` snapshot with each player's contract (`offerContracts`), and pushes once per post.
 */
import { nbaNameKey } from "./league";
import { COMMON_WORD_FIRST_NAMES, COMMON_WORD_SURNAMES, type PostKind, type TalkConversationKind, type TalkPost } from "./league-talk";

/** At most this many versions per post (Kyle's ask: the trade, not every combination); a post with more says so. */
export const MAX_OFFER_VERSIONS = 6;
/** The versions counted past the cap stop here (a post of many alternatives is not expanded without end). */
const COUNT_LIMIT = 200;

export interface OfferPickRef {
  year: number;
  round: 1 | 2;
  /** The original team's code as Fantrax and FODS write it ("LAC"). */
  from: string;
  fromTeamId?: string;
}

/** A team as the offer reader wants it: the league map's roster (Fantrax ids) and its Fantrax picks. */
export interface OfferTeam {
  teamId: string;
  name: string;
  shortName?: string;
  players: ReadonlyArray<{ id: string; name: string }>;
  picks?: readonly OfferPickRef[];
}

export type OfferSide = "give" | "get";

/** One version of the offer, from Kyle's side: `give` is the Hawks' players and picks, `get` the poster's. */
export interface OfferVersion {
  give: string[];
  get: string[];
  /** Pick keys (`<year>|<round>|<from>`, the Trades page's): the Hawks' picks Kyle would send. */
  givePicks: string[];
  /** The poster's picks Kyle would get. */
  getPicks: string[];
  /** For display: the players' full names, then the picks ("2027 1st (POR)"). */
  giveNames: string[];
  getNames: string[];
  /** Picks the post names that no single pick on the side's list fits: kept as written, never guessed. */
  unresolvedPicks: Array<{ text: string; side?: OfferSide; why: string }>;
}

export interface OfferReading {
  versions: OfferVersion[];
  /** More versions than `MAX_OFFER_VERSIONS`: how many there were (counted up to a limit). */
  capped?: { of: number };
  /** Parentheses that are neither an alternative nor a pick's team ("after 12/1"), with the name before each. */
  notes: Array<{ text: string; about?: string }>;
  /** Names it could not match: two players share it, or neither roster has it. */
  unresolved: Array<{ text: string; why: string }>;
  /** Words read as a player through a one-letter slip ("Prescious" → Precious Achiuwa), shown so Kyle can check. */
  typos: Array<{ written: string; name: string }>;
  /** It reads as an offer: a "for" between the two sides, or an asking phrase ("would you", "offer", "trade"…). */
  cue: boolean;
  /**
   * Readings with something on one side only, never an offer (Kyle, Dec 1 2026: "Counters for inquiries"): `mine`, the
   * Hawks' players or picks alone (the Knicks' Dec 1 2026 ask about Achiuwa: a want); `theirs`, the poster's alone (the
   * Bagley they put up next). Each as a version with the other side empty; at most `MAX_OFFER_VERSIONS` each.
   */
  oneSided?: { mine: OfferVersion[]; theirs: OfferVersion[] };
}

/** A traded player's contract as the worker found it for the offer (FODS: the cap tables, the Rosters page, My Team). */
export interface OfferContract {
  side: OfferSide;
  /** Fantrax id. */
  id: string;
  name: string;
  /** Where the years come from; missing when no FODS contract matched the name (never guessed). */
  source?: "my-team" | "cap-table" | "rosters";
  /** When that page was read. */
  at?: string;
  /** FODS's unit: "active", "ir", "two-way", "g-league". */
  unit?: string;
  /** This season's salary (the page's first season). */
  salary?: number | null;
  /** Every season the page shows (the Rosters page: this season only), with FODS's kind (option, cap hold, UFA). */
  years: Array<{ season: string; salary: number | null; kind?: string }>;
}

export interface OfferReply {
  id: string;
  at: string;
  text: string;
  permalink?: string;
}

export interface TradeOffer extends Omit<OfferReading, "cue" | "oneSided"> {
  /** The post's id (`<channel>:<ts>`): one offer per post. */
  id: string;
  ts?: string;
  at: string;
  channel: { id: string; name?: string; kind: TalkConversationKind };
  kind: PostKind;
  /** The poster's team (the other side). */
  teamId: string;
  teamName: string;
  author: string;
  permalink?: string;
  threadTs?: string;
  text: string;
  /**
   * Kyle's first post after the offer in the same DM (or, in a channel, in the offer's thread): he has answered it, so
   * the Trades page lists it after the open ones (Kyle, Nov 25 2026, on the Memphis DM he had declined: "no thanks im not
   * looking for that long term contract"). A public post he answered is never pushed; a DM is, his answer quoted (Kyle,
   * Dec 3 2026: every DM read).
   */
  reply?: OfferReply;
  /**
   * Every post of Kyle's answering it, oldest first: his posts after it in the same DM or thread, up to the poster's next
   * offer there ("I'll look into it", then the next day "no thanks…": Nov 24-25 2026). `reply` is the first.
   */
  replies?: OfferReply[];
  /** Every player in any version, both sides, with his contract (the worker's `offerContracts`). */
  contracts?: OfferContract[];
  /** Where the contracts come from and when they were read. */
  contractsNote?: string;
}

// ---- Words ----

/** Words that are never a name here: the asking, the joining, the filler of a DM. */
const FILLER = new Set(
  (
    "a an the and or n nor plus with w for to of on in at by from via into onto off up down out over under " +
    "i im me my mine we us our ours you u ya your yours ur he him his she her they them their theirs it its this that these those " +
    "is are am be been being was were do does did doing done have has had having can could would will shall should may might must " +
    "would wood wanna want wants wanted gonna gotta let lets know think thinking thought thoughts consider considering interested interest " +
    "take taking took give giving gave get getting got send sending sent move moving moved trade trades trading traded deal deals offer offers offering " +
    "swap package accept accepting counter straight just only also too maybe perhaps probably still really very much more less than then now later " +
    "if so but not no nah yes yeah yep ok okay sure cool fine good great nice hmm hey hi hello yo sup thanks thank thx ty lmk please pls " +
    "what whats how about who whom which where when why any anything anyone anybody some someone something all both either each every " +
    "one two three four five other another else same different like see look looking need needs needed help guys guy man bro dude buddy " +
    "pick picks round rounder rounders rd first second 1st 2nd firsts seconds year years season seasons deadline cap space salary money cash " +
    "after before until till since next last week weeks day days today tomorrow tonight am pm pt pst pdt et est edt " +
    "monday tuesday wednesday thursday friday saturday sunday mon tue tues wed thu thur thurs fri sat sun " +
    "january february march april may june july august september october november december jan feb mar apr jun jul aug sep sept oct nov dec " +
    "lol haha lmao idk imo tbh fwiw btw rn otb fyi asap " +
    // Contractions, their apostrophe dropped as the key drops it ("I'd want the 1st…" in Kyle's own offer, Dec 3 2026).
    "id ill ive youd youll youre youve hed theyd theyll theyre weve dont doesnt didnt cant couldnt wont wouldnt shouldnt isnt arent wasnt werent thats"
  ).split(/\s+/),
);
const GREETINGS = new Set(["hey", "hi", "hello", "yo", "sup", "thanks", "thank", "thx", "ty", "dear", "morning", "evening"]);
const OFFER_PHRASE = /\b(would you|wanna|want to|interested in|interest in|offer|trade|deal|swap|do you|how about|what about|thoughts on|consider|accept|take|give you|send you|package|straight up|for your|for my)\b/i;

interface Tok {
  raw: string;
  key: string;
  start: number;
  end: number;
  line: number;
  capital: boolean;
  /** The first word of its line or of a sentence (a capital there says little). */
  initial: boolean;
}

const TOKEN = /[\p{L}\p{N}][\p{L}\p{N}'’.]*/gu;

/** The block's words: lower-case keys as `nbaNameKey` keys a roster name ("De'Aaron" → "deaaron", "Fox's" → "fox"). */
function tokenize(text: string): Tok[] {
  const out: Tok[] = [];
  for (const m of text.matchAll(TOKEN)) {
    const raw = m[0].replace(/[.'’]+$/u, "");
    if (!raw) continue;
    const start = m.index!;
    const key = nbaNameKey(raw.replace(/['’]s$/iu, "").replace(/[.'’]/g, ""));
    if (!key || key.includes(" ")) continue;
    const before = text.slice(0, start);
    const line = (before.match(/\n/g) ?? []).length;
    const prevChar = before.replace(/[\s(["“]+$/u, "").slice(-1);
    const initial = !out.length || out[out.length - 1]!.line !== line || /[.!?]/.test(prevChar);
    out.push({ raw, key, start, end: start + raw.length, line, capital: /^\p{Lu}/u.test(raw), initial });
  }
  return out;
}

/** One letter wrong, missing or extra (not a swap of two). */
function oneEdit(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

// ---- The two rosters ----

interface Cand {
  id: string;
  name: string;
  teamId: string;
  teamName: string;
}

interface RosterIndex {
  /** Full names and Kyle's nicknames, by their words. */
  full: Map<string, Cand[]>;
  fullMax: number;
  /** Last names (the whole surname, and a long surname's last word) and first names. */
  short: Map<string, { cands: Cand[]; first: boolean; last: boolean }>;
  /** Every word of every name: a capitalised word that is one is never "not on either roster". */
  nameWords: Set<string>;
}

function indexRosters(teams: readonly OfferTeam[], nicknames: Record<string, string>): RosterIndex {
  const full = new Map<string, Cand[]>();
  const short = new Map<string, { cands: Cand[]; first: boolean; last: boolean }>();
  const nameWords = new Set<string>();
  const add = (m: Map<string, Cand[]>, k: string, c: Cand) => {
    const list = m.get(k) ?? [];
    if (!list.some((x) => x.id === c.id)) list.push(c);
    m.set(k, list);
  };
  const addShort = (k: string, c: Cand, first: boolean) => {
    const e = short.get(k) ?? { cands: [], first: false, last: false };
    if (!e.cands.some((x) => x.id === c.id)) e.cands.push(c);
    if (first) e.first = true;
    else e.last = true;
    short.set(k, e);
  };
  for (const t of teams) {
    for (const p of t.players) {
      const key = nbaNameKey(p.name);
      if (!key) continue;
      const c: Cand = { id: p.id, name: p.name, teamId: t.teamId, teamName: t.name };
      const parts = key.split(" ");
      parts.forEach((w) => nameWords.add(w));
      add(full, key, c);
      if (parts.length >= 2) {
        addShort(parts.slice(1).join(" "), c, false);
        if (parts.length >= 3) addShort(parts[parts.length - 1]!, c, false);
        addShort(parts[0]!, c, true);
      }
    }
  }
  const byFull = new Map(full);
  for (const [nick, fullName] of Object.entries(nicknames)) {
    const hits = byFull.get(nbaNameKey(fullName));
    const k = nbaNameKey(nick);
    if (hits && k) for (const c of hits) add(full, k, c);
  }
  const fullMax = Math.max(1, ...[...full.keys()].map((k) => k.split(" ").length));
  return { full, fullMax, short, nameWords };
}

/** A franchise's words and code → its team id, when only one team has them (a pick's original team). */
function originIndex(teams: readonly OfferTeam[]): { codes: Map<string, { code: string; teamId?: string }>; words: Map<string, string | null> } {
  const codes = new Map<string, { code: string; teamId?: string }>();
  const words = new Map<string, string | null>();
  for (const t of teams) {
    if (t.shortName) codes.set(t.shortName.toLowerCase(), { code: t.shortName, teamId: t.teamId });
    for (const p of t.picks ?? []) if (!codes.has(p.from.toLowerCase())) codes.set(p.from.toLowerCase(), { code: p.from, ...(p.fromTeamId ? { teamId: p.fromTeamId } : {}) });
    const w = nbaNameKey(t.name).split(" ");
    const nick = /trail blazers$/i.test(t.name) ? ["blazers", "trailblazers"] : [w[w.length - 1]!];
    for (const k of [...nick, ...(w.length > 1 ? [w[0]!] : [])]) words.set(k, words.has(k) && words.get(k) !== t.teamId ? null : t.teamId);
  }
  return { codes, words };
}

// ---- Reading one post ----

type Item = {
  tokStart: number;
  tokEnd: number;
  group: number;
} & (
  | { kind: "player"; cand: Cand; side: OfferSide }
  | { kind: "pick"; mention: PickMention; side?: OfferSide; resolved?: { key: string; label: string }; why?: string }
);

interface PickMention {
  text: string;
  round: 1 | 2;
  year?: number;
  origin?: { code?: string; teamId?: string };
  owner?: "poster" | "hawks";
  plural: boolean;
  /** A protection or a swap is written beside it ("top 5 protected", "swap"): never priced as the plain pick. */
  terms?: true;
}

const ROUND_WORDS: Record<string, { round: 1 | 2; plural: boolean; word: boolean }> = {
  "1st": { round: 1, plural: false, word: false },
  "1sts": { round: 1, plural: true, word: false },
  first: { round: 1, plural: false, word: true },
  firsts: { round: 1, plural: true, word: true },
  "2nd": { round: 2, plural: false, word: false },
  "2nds": { round: 2, plural: true, word: false },
  second: { round: 2, plural: false, word: true },
  seconds: { round: 2, plural: true, word: true },
};
const OWNER_WORDS: Record<string, "poster" | "hawks" | "none"> = { my: "poster", our: "poster", your: "hawks", ur: "hawks", their: "none", his: "none", her: "none" };
/** The same words in Kyle's own post (build E, Dec 3 2026): "my" is the Hawks', "your" the other team's. */
const OWNER_WORDS_HAWKS: Record<string, "poster" | "hawks" | "none"> = { ...OWNER_WORDS, my: "hawks", our: "hawks", your: "poster", ur: "poster" };
const COUNT_WORDS: Record<string, number> = { a: 1, an: 1, one: 1, the: 1, two: 2, three: 3, both: 2, "2": 2, "3": 3 };
const RELATIVE_WORDS = new Set(["next", "this", "year", "years", "future", "unprotected", "protected"]);
/** Words that put terms on a pick (the commissioner's post of Dec 20 2026: protections and swaps). "unprotected" is a plain pick. */
const TERM_WORDS = new Set(["protected", "protection", "protections", "protect", "swap", "swaps", "lottery"]);
const isTopWord = (t: Tok | undefined, next: Tok | undefined) => !!t && (/^top-?\d{1,2}$/.test(t.key) || (t.key === "top" && !!next && /^\d{1,2}$/.test(next.key)));
/** Why a pick with terms is left unpriced. */
export const PICK_TERMS_WHY = "a protected pick or a swap: its terms are yours to read, not priced from a DM";

const pickKeyOf = (p: OfferPickRef) => `${p.year}|${p.round}|${p.from}`;
const pickLabelOf = (p: OfferPickRef) => `${p.year} ${p.round === 1 ? "1st" : "2nd"} (${p.from})`;
const yearOf = (t: Tok): number | undefined => (/^20\d\d$/.test(t.key) ? Number(t.key) : /^\d\d$/.test(t.key) && Number(t.key) >= 24 && Number(t.key) <= 45 ? 2000 + Number(t.key) : undefined);

export interface ReadOfferOptions {
  /** Every team in the league (a pick's original team by its code or nickname; franchise words are never names). */
  teams?: readonly OfferTeam[];
  /** Kyle's nicknames (`leagues/hawks/slack.json`): "Wemby" → "Victor Wembanyama". */
  nicknames?: Record<string, string>;
  /** Words never read as a first name (Kyle's own: "Kyle, would you…" is not Kyle Kuzma). */
  notFirstNames?: readonly string[];
  maxVersions?: number;
  /**
   * Who wrote it: the other team (the default) or Kyle (`"hawks"`, his own offer in a DM: build E, Dec 3 2026). Only the
   * owner words turn round ("one of your 2nd rounders" is then the other team's pick); `poster` stays the other team.
   */
  writer?: "poster" | "hawks";
}

/** Splits a post into its alternatives: a line of dashes, or a line that says only "Or" (or starts with "Or"). */
function blocksOf(text: string): string[] {
  const blocks: string[][] = [[]];
  for (const line of text.split(/\r?\n/)) {
    const sep = /^\s*(?:[-–—_=~*•]{2,}\s*)?(?:or\b[\s:,.!?]*)?(?:[-–—_=~*•]{2,})?\s*$/i.test(line) && /[-–—_=~*•]{2,}|\bor\b/i.test(line);
    const orStart = line.match(/^\s*or\b[\s:,]+(\S.*)$/i);
    if (sep || orStart) {
      if (blocks[blocks.length - 1]!.some((l) => l.trim())) blocks.push([]);
      if (orStart) blocks[blocks.length - 1]!.push(orStart[1]!);
      continue;
    }
    blocks[blocks.length - 1]!.push(line);
  }
  return blocks.map((b) => b.join("\n")).filter((b) => b.trim());
}

/**
 * Reads one post as an offer between the poster's team and the Hawks: its versions, notes and what it could not match.
 * A post that is no offer comes back with no versions (or no `cue`).
 */
export function readOffer(text: string, poster: OfferTeam, mine: OfferTeam, o: ReadOfferOptions = {}): OfferReading {
  const clean = text.replace(/@[^\n@()]{0,40}\([^)\n]*\)|@\S+/g, " ");
  const idx = indexRosters([poster, mine], o.nicknames ?? {});
  const origins = originIndex(o.teams?.length ? o.teams : [poster, mine]);
  const franchiseWords = new Set<string>([...origins.words.keys(), ...origins.codes.keys(), ...(o.teams ?? [poster, mine]).flatMap((t) => nbaNameKey(t.name).split(" "))]);
  const notFirst = new Set((o.notFirstNames ?? []).map((n) => nbaNameKey(n)));
  const ownerWords = o.writer === "hawks" ? OWNER_WORDS_HAWKS : OWNER_WORDS;
  const caseSignal = /\p{Lu}/u.test(clean);
  const sideOf = (teamId: string): OfferSide => (teamId === mine.teamId ? "give" : "get");
  const notes: OfferReading["notes"] = [];
  const unresolved: OfferReading["unresolved"] = [];
  const typos: OfferReading["typos"] = [];
  const addUnresolved = (u: { text: string; why: string }) => {
    if (!unresolved.some((x) => x.text.toLowerCase() === u.text.toLowerCase())) unresolved.push(u);
  };
  let cue = OFFER_PHRASE.test(clean);
  const all: OfferVersion[] = [];
  const seen = new Set<string>();
  let counted = 0;
  const oneSided: { mine: OfferVersion[]; theirs: OfferVersion[] } = { mine: [], theirs: [] };
  const seenOneSided = new Set<string>();

  for (const block of blocksOf(clean)) {
    const toks = tokenize(block);
    const used = new Array<boolean>(toks.length).fill(false);
    const items: Item[] = [];
    let group = 0;
    // Parentheses, with the tokens inside each.
    const parens = [...block.matchAll(/\(([^()]*)\)/g)].map((m) => {
      const start = m.index!;
      const end = start + m[0].length;
      const inside = toks.map((t, i) => (t.start > start && t.end < end ? i : -1)).filter((i) => i >= 0);
      return { start, end, inner: m[1]!.trim(), inside, pick: false };
    });
    const parenOf = (i: number) => parens.find((p) => p.inside.includes(i));
    const sameLine = (a: number, b: number) => toks[a] && toks[b] && toks[a]!.line === toks[b]!.line;

    // 1. Picks: a round word with its year, owner, count and original team around it.
    for (let i = 0; i < toks.length; i++) {
      const r = ROUND_WORDS[toks[i]!.key];
      if (!r || used[i]) continue;
      let first = i;
      let year: number | undefined;
      let owner: PickMention["owner"] | "none" | undefined;
      let origin: PickMention["origin"];
      let count: number | undefined;
      let context = false;
      const originAt = (t: Tok | undefined): PickMention["origin"] | undefined => {
        if (!t) return undefined;
        const code = origins.codes.get(t.key);
        if (code && (t.raw === t.raw.toUpperCase() || !caseSignal)) return { code: code.code, ...(code.teamId ? { teamId: code.teamId } : {}) };
        const word = origins.words.get(t.key);
        return word ? { teamId: word } : undefined;
      };
      for (let j = i - 1; j >= 0 && j >= i - 5 && sameLine(j, i) && !used[j]; j--) {
        const t = toks[j]!;
        if (year === undefined && yearOf(t) !== undefined) year = yearOf(t);
        else if (!origin && originAt(t)) origin = originAt(t);
        else if (owner === undefined && ownerWords[t.key]) owner = ownerWords[t.key];
        else if (count === undefined && COUNT_WORDS[t.key] !== undefined) count = COUNT_WORDS[t.key];
        else if (!RELATIVE_WORDS.has(t.key)) break;
        context = true;
        first = j;
      }
      let last = i;
      let k = i + 1;
      if (toks[k] && sameLine(k, i) && ["round", "rounder", "rounders", "rd"].includes(toks[k]!.key)) (context = true), (last = k++);
      if (toks[k] && sameLine(k, i) && ["pick", "picks"].includes(toks[k]!.key)) (context = true), (last = k++);
      let endChar = toks[last]!.end;
      const fromWord = toks[k] && sameLine(k, i) && ["from", "via"].includes(toks[k]!.key) ? (toks[k + 1]?.key === "the" ? k + 2 : k + 1) : -1;
      // "(LAC)" right after the pick: its original team.
      const p = parens.find((x) => x.start >= endChar && !block.slice(endChar, x.start).trim());
      if (!origin && p) {
        const found = p.inside.length === 1 ? originAt(toks[p.inside[0]!]) : undefined;
        if (found) {
          origin = found;
          p.pick = true;
          for (const x of p.inside) used[x] = true;
          endChar = p.end;
          context = true;
        }
      }
      if (!origin && fromWord > 0) {
        const found = originAt(toks[fromWord]);
        if (found) {
          origin = found;
          last = fromWord;
          endChar = toks[fromWord]!.end;
          context = true;
        }
      }
      if (r.word && !context) continue;
      for (let x = first; x <= last; x++) used[x] = true;
      // Terms beside it: a protection or swap word among its own words, just before it, or in the few words after it on
      // its line (up to the next "for" or the next pick).
      let terms = false;
      for (let j = Math.max(0, first - 2); j <= last; j++) if (TERM_WORDS.has(toks[j]!.key) && sameLine(j, i)) terms = true;
      for (let j = last + 1; j <= last + 6 && j < toks.length && sameLine(j, i); j++) {
        const t = toks[j]!;
        if (t.key === "for" || ROUND_WORDS[t.key]) break;
        if (TERM_WORDS.has(t.key) || isTopWord(t, toks[j + 1])) terms = true;
      }
      const mention: PickMention = { text: block.slice(toks[first]!.start, endChar), round: r.round, plural: r.plural || (count ?? 1) > 1, ...(year !== undefined ? { year } : {}), ...(origin ? { origin } : {}), ...(owner && owner !== "none" ? { owner } : {}), ...(terms ? { terms: true as const } : {}) };
      items.push({ kind: "pick", mention, tokStart: first, tokEnd: last, group: group++ });
    }

    // 2. Names: full names and nicknames, then last and first names, then one-letter slips.
    const take = (i: number, n: number) => {
      for (let x = i; x < i + n; x++) used[x] = true;
    };
    const free = (i: number, n: number) => Array.from({ length: n }, (_, x) => i + x).every((x) => x < toks.length && !used[x] && sameLine(x, i));
    const written = (i: number, n: number) => block.slice(toks[i]!.start, toks[i + n - 1]!.end);
    const ambiguous = (written: string, cands: readonly Cand[]) =>
      addUnresolved({ text: written, why: `two players by that name on the two rosters: ${[...cands].sort((a, b) => a.name.localeCompare(b.name)).map((c) => `${c.name} (${c.teamName})`).join(", ")}` });
    const player = (i: number, n: number, c: Cand) => {
      take(i, n);
      items.push({ kind: "player", cand: c, side: sideOf(c.teamId), tokStart: i, tokEnd: i + n - 1, group: group++ });
    };
    for (let i = 0; i < toks.length; i++) {
      for (let n = Math.min(idx.fullMax, toks.length - i); n >= 1; n--) {
        if (!free(i, n)) continue;
        const key = toks.slice(i, i + n).map((t) => t.key).join(" ");
        const hits = idx.full.get(key);
        if (!hits || (n === 1 && !Object.keys(o.nicknames ?? {}).some((k) => nbaNameKey(k) === key))) continue;
        if (hits.length === 1) player(i, n, hits[0]!);
        else {
          ambiguous(written(i, n), hits);
          take(i, n);
        }
        break;
      }
    }
    /** An unmatched capitalised word that is no filler and no name word: someone else's first or last name. */
    const stranger = (t: Tok | undefined, i: number) => !!t && i >= 0 && !used[i] && t.capital && !FILLER.has(t.key) && !franchiseWords.has(t.key) && !idx.short.has(t.key) && !/^\d/.test(t.key);
    for (let i = 0; i < toks.length; i++) {
      for (const n of [2, 1]) {
        if (!free(i, n)) continue;
        const key = toks.slice(i, i + n).map((t) => t.key).join(" ");
        const e = idx.short.get(key);
        if (!e || (n === 1 && FILLER.has(key))) continue;
        const t = toks[i]!;
        const firstOnly = e.first && !e.last;
        if (firstOnly) {
          if (COMMON_WORD_FIRST_NAMES.has(key) || COMMON_WORD_SURNAMES.has(key) || notFirst.has(key)) continue;
          // Lower case in a post with capitals: only right after an asking phrase (the Knicks' DM of Dec 1 2026 named
          // Achiuwa that way), where an everyday word is not what is asked about.
          if (caseSignal && !t.capital && !afterAsk(toks, i)) continue;
          if (GREETINGS.has(toks[i - 1]?.key ?? "") && sameLine(i - 1, i)) continue;
          if (i === 0 && /^\s*,/.test(block.slice(t.end))) continue; // "Kyle, would you…": he is talking to someone
          if (sameLine(i + n, i) && stranger(toks[i + n], i + n)) continue; // another player's first name ("Zion Harrison")
        } else {
          if (key.length < 3) continue;
          if (COMMON_WORD_SURNAMES.has(key) && caseSignal && !t.capital) continue;
          if (sameLine(i - 1, i) && stranger(toks[i - 1], i - 1)) continue; // "Seth Curry" is not Stephen
        }
        if (e.cands.length === 1) player(i, n, e.cands[0]!);
        else {
          ambiguous(written(i, n), e.cands);
          take(i, n);
        }
        break;
      }
    }
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i]!;
      if (used[i] || t.key.length < 6 || !/^\p{L}+$/u.test(t.key) || FILLER.has(t.key)) continue;
      const fits = new Map<string, Cand>();
      for (const [k, e] of idx.short) {
        if (k.includes(" ") || k.length < 5 || !oneEdit(t.key, k)) continue;
        if (e.first && !e.last && (COMMON_WORD_FIRST_NAMES.has(k) || notFirst.has(k))) continue;
        if (COMMON_WORD_SURNAMES.has(k) && caseSignal && !t.capital) continue;
        for (const c of e.cands) fits.set(c.id, c);
      }
      if (fits.size === 1) {
        const c = [...fits.values()][0]!;
        player(i, 1, c);
        typos.push({ written: t.raw, name: c.name });
      } else if (fits.size > 1) {
        addUnresolved({ text: t.raw, why: `one letter off several players on the two rosters: ${[...fits.values()].map((c) => c.name).sort().join(", ")}` });
        take(i, 1);
      }
    }
    items.sort((a, b) => a.tokStart - b.tokStart);

    // 3. Parentheses: "(or X)" makes X an alternative to the name before it; one with no name in it is a note.
    const before = (start: number) => [...items].reverse().find((it) => toks[it.tokEnd]!.end <= start);
    const labelOf = (it: Item) => (it.kind === "player" ? it.cand.name : it.resolved?.label ?? it.mention.text);
    const altParens: Array<{ anchor: Item; inside: Item[] }> = [];
    for (const p of parens) {
      if (p.pick) continue;
      const inside = items.filter((it) => p.inside.includes(it.tokStart));
      const firstWord = p.inside.length ? toks[p.inside[0]!]!.key : "";
      const anchor = before(p.start);
      if (firstWord === "or" && inside.length && anchor) {
        altParens.push({ anchor, inside });
        for (const x of p.inside) used[x] = true;
      } else if (!inside.length && p.inner) {
        notes.push({ text: p.inner, ...(anchor ? { about: labelOf(anchor) } : {}) });
        for (const x of p.inside) used[x] = true;
      }
    }
    for (const { anchor, inside } of altParens) for (const it of inside) it.group = anchor.group;
    // "X or Y" on one side: one version each.
    for (let a = 0; a + 1 < items.length; a++) {
      const x = items[a]!;
      const y = items[a + 1]!;
      const between = toks.slice(x.tokEnd + 1, y.tokStart);
      const sameSide = x.kind === "player" && y.kind === "player" ? x.side === y.side : x.kind === y.kind;
      if (between.length === 1 && between[0]!.key === "or" && sameSide && !parenOf(y.tokStart)) {
        const g = y.group;
        for (const it of items) if (it.group === g) it.group = x.group;
        used[x.tokEnd + 1] = true;
      }
    }

    // 4. The sides of a "for": each stretch of the block between "for"s takes its players' side.
    const fors = toks.map((t, i) => (t.key === "for" && !used[i] && !parenOf(i) ? t.start : -1)).filter((s) => s >= 0);
    const segOf = (it: Item) => fors.filter((s) => s < toks[it.tokStart]!.start).length;
    const segSide = new Map<number, OfferSide | null>();
    for (const it of items) {
      if (it.kind !== "player") continue;
      const s = segOf(it);
      const prev = segSide.get(s);
      segSide.set(s, prev === undefined ? it.side : prev === it.side ? prev : null);
    }
    for (const it of items) {
      if (it.kind !== "pick") continue;
      const own = segSide.get(segOf(it));
      const others = [...segSide.entries()].filter(([s, v]) => s !== segOf(it) && v).map(([, v]) => v!);
      const bySeg: OfferSide | undefined = own ?? (new Set(others).size === 1 ? (others[0] === "give" ? "get" : "give") : undefined);
      const m = it.mention;
      const byOwner: OfferSide | undefined = m.owner === "poster" ? "get" : m.owner === "hawks" ? "give" : undefined;
      const side = byOwner ?? bySeg;
      const teamsFor = side ? [side === "give" ? mine : poster] : [poster, mine];
      const fits = teamsFor.flatMap((t) => (t.picks ?? []).filter((p) => p.round === m.round && (m.year === undefined || p.year === m.year) && (!m.origin || (m.origin.teamId ? p.fromTeamId === m.origin.teamId || (!p.fromTeamId && m.origin.code === p.from) : m.origin.code === p.from))).map((p) => ({ p, t })));
      let pickFits = fits;
      if (pickFits.length > 1 && m.owner) pickFits = pickFits.filter(({ p, t }) => p.fromTeamId === t.teamId || p.from === t.shortName);
      const round = m.round === 1 ? "1st" : "2nd";
      if (m.terms) {
        // Its side when known; the terms stay Kyle's to read (a protected pick is worth less than the plain one, a swap far less).
        Object.assign(it, { ...(side ? { side } : pickFits.length === 1 ? { side: sideOf(pickFits[0]!.t.teamId) } : {}), why: PICK_TERMS_WHY });
      } else if (!m.plural && pickFits.length === 1) {
        const { p, t } = pickFits[0]!;
        Object.assign(it, { side: sideOf(t.teamId), resolved: { key: pickKeyOf(p), label: pickLabelOf(p) } });
      } else {
        const where = side ? (side === "give" ? mine.name : poster.name) : "either team";
        const why = m.plural
          ? `more than one pick: say which`
          : fits.length
            ? `${where} has ${fits.length} ${round}s that fit: ${fits.map(({ p }) => pickLabelOf(p)).join(", ")}`
            : `no ${m.year ? `${m.year} ` : ""}${round}${m.origin ? ` from ${m.origin.code ?? (o.teams ?? []).find((t) => t.teamId === m.origin!.teamId)?.name ?? "that team"}` : ""} on ${side ? `${where}'s list` : "either team's list"}`;
        Object.assign(it, { ...(side ? { side } : {}), why });
      }
    }

    // A "for" with Kyle's side on one hand and the poster's on the other reads as an offer.
    const sidesBySeg = new Map<number, Set<OfferSide>>();
    for (const it of items) if (it.side) sidesBySeg.set(segOf(it), (sidesBySeg.get(segOf(it)) ?? new Set()).add(it.side));
    if (fors.length && [...sidesBySeg.entries()].some(([a, x]) => [...sidesBySeg.entries()].some(([b, y]) => a !== b && [...x].some((s) => !y.has(s)) && [...y].some((s) => !x.has(s))))) cue = true;

    // 5. What is left: a capitalised word on neither roster (two in a row are one name).
    if (caseSignal) {
      const lineCount = new Map<number, number>();
      toks.forEach((t, i) => (parenOf(i) ? undefined : lineCount.set(t.line, (lineCount.get(t.line) ?? 0) + 1)));
      let run: number[] = [];
      const flush = () => {
        if (run.length && run.some((i) => !toks[i]!.initial || (lineCount.get(toks[i]!.line) ?? 0) <= 3)) addUnresolved({ text: block.slice(toks[run[0]!]!.start, toks[run[run.length - 1]!]!.end), why: "not on either roster" });
        run = [];
      };
      toks.forEach((t, i) => {
        const odd = !used[i] && t.capital && !FILLER.has(t.key) && !franchiseWords.has(t.key) && !notFirst.has(t.key) && !(GREETINGS.has(toks[i - 1]?.key ?? "") && sameLine(i - 1, i)) && !/^\d/.test(t.key) && t.key.length >= 2;
        if (odd && (!run.length || (run[run.length - 1] === i - 1 && sameLine(i - 1, i)))) run.push(i);
        else {
          flush();
          if (odd) run.push(i);
        }
      });
      flush();
    }

    // 6. The versions: one choice from each group, in the order written.
    const groups: Item[][] = [];
    for (const it of items) {
      const g = groups.find((x) => x[0]!.group === it.group);
      if (g) g.push(it);
      else groups.push([it]);
    }
    const combos = function* (k: number, acc: Item[]): Generator<Item[]> {
      if (k === groups.length) {
        yield acc;
        return;
      }
      for (const it of groups[k]!) yield* combos(k + 1, [...acc, it]);
    };
    for (const pickd of combos(0, [])) {
      if (counted >= COUNT_LIMIT) break;
      const v: OfferVersion = { give: [], get: [], givePicks: [], getPicks: [], giveNames: [], getNames: [], unresolvedPicks: [] };
      const pickNames: Record<OfferSide, string[]> = { give: [], get: [] };
      for (const it of pickd) {
        if (it.kind === "player") {
          const ids = it.side === "give" ? v.give : v.get;
          if (!ids.includes(it.cand.id)) {
            ids.push(it.cand.id);
            (it.side === "give" ? v.giveNames : v.getNames).push(it.cand.name);
          }
        } else if (it.resolved && it.side) {
          const keys = it.side === "give" ? v.givePicks : v.getPicks;
          if (!keys.includes(it.resolved.key)) {
            keys.push(it.resolved.key);
            pickNames[it.side].push(it.resolved.label);
          }
        } else v.unresolvedPicks.push({ text: it.mention.text, ...(it.side ? { side: it.side } : {}), why: it.why ?? "not pinned down" });
      }
      v.giveNames.push(...pickNames.give);
      v.getNames.push(...pickNames.get);
      const mineSide = v.give.length + v.givePicks.length + v.unresolvedPicks.filter((u) => u.side === "give").length;
      const theirSide = v.get.length + v.getPicks.length + v.unresolvedPicks.filter((u) => u.side === "get").length;
      if (!mineSide || !theirSide) {
        // A one-sided reading is no offer; kept apart for the inquiries (players or picks resolved on one side only).
        const side = mineSide ? oneSided.mine : theirSide ? oneSided.theirs : undefined;
        const sig1 = JSON.stringify([mineSide ? "mine" : "theirs", [...v.give].sort(), [...v.get].sort(), [...v.givePicks].sort(), [...v.getPicks].sort()]);
        if (side && !seenOneSided.has(sig1) && side.length < (o.maxVersions ?? MAX_OFFER_VERSIONS) && (v.give.length + v.get.length + v.givePicks.length + v.getPicks.length > 0)) {
          seenOneSided.add(sig1);
          side.push(v);
        }
        continue;
      }
      const sig = JSON.stringify([[...v.give].sort(), [...v.get].sort(), [...v.givePicks].sort(), [...v.getPicks].sort(), v.unresolvedPicks.map((u) => u.text)]);
      if (seen.has(sig)) continue;
      seen.add(sig);
      counted++;
      if (all.length < (o.maxVersions ?? MAX_OFFER_VERSIONS)) all.push(v);
    }
  }
  return { versions: all, ...(counted > all.length ? { capped: { of: counted } } : {}), notes, unresolved, typos, cue, ...(oneSided.mine.length || oneSided.theirs.length ? { oneSided } : {}) };
}

/** Asking phrases a lower-case first name may follow: "interested in", "what about", "would you move"… */
const ASK_BEFORE: ReadonlyArray<readonly string[]> = [["interested", "in"], ["interest", "in"], ["what", "about"], ["how", "about"], ["thoughts", "on"], ["move"], ["trade"], ["sell"], ["available"]];
function afterAsk(toks: readonly Tok[], i: number): boolean {
  return ASK_BEFORE.some((ph) => ph.length <= i && ph.every((w, k) => toks[i - ph.length + k]?.key === w && toks[i - ph.length + k]!.line === toks[i]!.line));
}

/** Kyle's first name from his Slack name ("Atlanta Hawks (Kyle)" → "Kyle"). */
const parenFirstName = (author: string) => author.match(/\(([^)]+)\)/)?.[1]?.trim().split(/\s+/)[0];

/**
 * Kyle's own first names as the league addresses him, from his own posts' author: the name in brackets ("Atlanta Hawks
 * (Kyle)") or, for a plain Slack name ("Kyle C"), its first word unless it is a franchise word. "Kyle what would it
 * take…" is then never Kyle Kuzma (audit, Dec 1 2026: his Slack name has no brackets, so the bracket rule alone found
 * nothing).
 */
export function ownFirstNames(posts: ReadonlyArray<Pick<TalkPost, "mine" | "author">>, teams: readonly OfferTeam[]): string[] {
  const franchise = new Set(teams.flatMap((t) => nbaNameKey(t.name).split(" ")));
  const out = new Set<string>();
  for (const p of posts) {
    if (!p.mine) continue;
    const paren = parenFirstName(p.author);
    const first = paren ?? p.author.trim().split(/\s+/)[0];
    if (first && (paren || !franchise.has(nbaNameKey(first)))) out.add(first);
  }
  return [...out];
}

export interface DetectOffersOptions {
  myTeamId: string;
  /** Every team in the league with its roster and picks (the league map); the Hawks too. */
  teams: readonly OfferTeam[];
  nicknames?: Record<string, string>;
  maxVersions?: number;
}

/** A post's Slack ts, from its id (`<channel>:<ts>`). */
const tsOf = (id: string) => (id.includes(":") ? id.slice(id.indexOf(":") + 1) : undefined);

/** Do two posts sit in the same conversation: the same DM, or in a channel the same thread? */
export const sameConversation = (a: Pick<TalkPost, "id" | "channel" | "threadTs">, b: Pick<TalkPost, "id" | "channel" | "threadTs">) => {
  if (a.channel.id !== b.channel.id) return false;
  if (a.channel.kind === "dm" || a.channel.kind === "group-dm") return true;
  const thread = a.threadTs ?? tsOf(a.id);
  return !!thread && (b.threadTs ?? tsOf(b.id)) === thread;
};

/**
 * Kyle's answers to a post, oldest first: his posts after it in the same DM or group DM, or, in a channel, in the
 * post's thread (a later post of his elsewhere in the channel answers nothing in particular), before `until` (the
 * poster's next offer in the same conversation, which they answer instead).
 */
export function repliesTo(post: Pick<TalkPost, "id" | "at" | "channel" | "threadTs">, posts: readonly TalkPost[], until?: string): OfferReply[] {
  const end = until ? Date.parse(until) : Number.POSITIVE_INFINITY;
  return posts
    .filter((q) => q.mine && q.id !== post.id && Date.parse(q.at) > Date.parse(post.at) && Date.parse(q.at) < end && sameConversation(post, q))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .map((q) => ({ id: q.id, at: q.at, text: q.text, ...(q.permalink ? { permalink: q.permalink } : {}) }));
}

/** Kyle's first answer to a post (`repliesTo`), if any. */
export const replyTo = (post: Pick<TalkPost, "id" | "at" | "channel" | "threadTs">, posts: readonly TalkPost[], until?: string): OfferReply | undefined => repliesTo(post, posts, until)[0];

/** Open offers first, then the ones Kyle has answered; newest first within each (the Trades page's order). */
export function offersInOrder<T extends Pick<TradeOffer, "at" | "reply">>(offers: readonly T[]): T[] {
  const newest = (a: T, b: T) => Date.parse(b.at) - Date.parse(a.at);
  return [...offers.filter((o) => !o.reply).sort(newest), ...offers.filter((o) => o.reply).sort(newest)];
}

/**
 * The offers in the talk, newest first as the posts are: another owner's DM (or group DM) with Kyle, or his trade-block
 * or general post naming a Hawks player, read by `readOffer`, kept when it reads as an offer with at least one version;
 * each with Kyle's reply when he has posted after it in the same conversation or thread (`replyTo`).
 */
export function detectTradeOffers(posts: readonly TalkPost[], o: DetectOffersOptions): TradeOffer[] {
  const mine = o.teams.find((t) => t.teamId === o.myTeamId);
  if (!mine) return [];
  const notFirstNames = ownFirstNames(posts, o.teams);
  const out: TradeOffer[] = [];
  for (const p of posts) {
    if (p.mine || !p.teamId || p.teamId === o.myTeamId) continue;
    const dm = p.kind === "dm";
    if (!dm && p.kind !== "trade-block" && p.kind !== "general") continue;
    // A #general post about the real NBA (or not clearly this league) is no offer (Kyle, Dec 6 2026).
    if (p.topic && p.topic !== "league") continue;
    const poster = o.teams.find((t) => t.teamId === p.teamId);
    if (!poster) continue;
    const r = readOffer(p.text, poster, mine, { teams: o.teams, ...(o.nicknames ? { nicknames: o.nicknames } : {}), notFirstNames, ...(o.maxVersions ? { maxVersions: o.maxVersions } : {}) });
    if (!r.cue || !r.versions.length) continue;
    // A public post is an offer to Kyle only when it asks for one of his players (Kyle's "DMs + public posts").
    if (!dm && !r.versions.some((v) => v.give.length)) continue;
    const { cue: _cue, oneSided: _oneSided, ...reading } = r;
    const ts = tsOf(p.id);
    out.push({ id: p.id, ...(ts ? { ts } : {}), at: p.at, channel: p.channel, kind: p.kind, teamId: poster.teamId, teamName: poster.name, author: p.author, ...(p.permalink ? { permalink: p.permalink } : {}), ...(p.threadTs ? { threadTs: p.threadTs } : {}), text: p.text, ...reading });
  }
  // Kyle's answers: his posts after each offer in its conversation, up to the next offer there.
  for (const o of out) {
    const next = out.filter((x) => x.id !== o.id && Date.parse(x.at) > Date.parse(o.at) && sameConversation(o, x)).map((x) => x.at).sort()[0];
    const replies = repliesTo(o, posts, next);
    if (replies.length) Object.assign(o, { reply: replies[0], replies });
  }
  return out;
}

// ---- The contracts of an offer (the worker gathers the pages; the matching is here) ----

/** One FODS page's contracts: My Team (the Hawks), a team's cap table (every season), the Rosters page (this season). */
export interface OfferContractSource {
  source: NonNullable<OfferContract["source"]>;
  at: string;
  contracts: ReadonlyArray<{ name: string; unit: string; salary: number | null; years: ReadonlyArray<{ season: string; salary: number | null; kind?: string }> }>;
}

/**
 * Every player in any version, both sides, with his contract: the first source (in the order given) where exactly one
 * contract carries his name. The Hawks' from `mine` (My Team, then their cap table), theirs from `theirs` (their cap
 * table, then the Rosters page). A name no source carries is listed without years (never guessed).
 */
export function offerContracts(offer: Pick<TradeOffer, "versions" | "teamName">, players: { mine: ReadonlyArray<{ id: string; name: string }>; theirs: ReadonlyArray<{ id: string; name: string }> }, sources: { mine: readonly OfferContractSource[]; theirs: readonly OfferContractSource[] }): { contracts: OfferContract[]; note: string } {
  const out: OfferContract[] = [];
  const find = (name: string, list: readonly OfferContractSource[]) => {
    for (const s of list) {
      const hits = s.contracts.filter((c) => nbaNameKey(c.name) === nbaNameKey(name));
      if (hits.length === 1) return { s, c: hits[0]! };
    }
    return undefined;
  };
  for (const side of ["give", "get"] as const) {
    const ids = [...new Set(offer.versions.flatMap((v) => (side === "give" ? v.give : v.get)))];
    for (const id of ids) {
      const name = (side === "give" ? players.mine : players.theirs).find((p) => p.id === id)?.name ?? id;
      const hit = find(name, side === "give" ? sources.mine : sources.theirs);
      out.push(hit ? { side, id, name, source: hit.s.source, at: hit.s.at, unit: hit.c.unit, salary: hit.c.salary, years: hit.c.years.map((y) => ({ season: y.season, salary: y.salary, ...(y.kind ? { kind: y.kind } : {}) })) } : { side, id, name, years: [] });
    }
  }
  const LABEL: Record<OfferContractSource["source"], string> = { "my-team": "My Team", "cap-table": "the cap table (every season)", rosters: "the Rosters page (this season only)" };
  const used = (side: OfferSide) => [...new Set(out.filter((c) => c.side === side && c.source).map((c) => `${LABEL[c.source!]}, read ${pacificDay(c.at!)}`))];
  const missing = out.filter((c) => !c.source).map((c) => c.name);
  const note = [
    `The Hawks' contracts: ${used("give").join("; ") || "not read"}`,
    `${offer.teamName}${offer.teamName.endsWith("s") ? "'" : "'s"}: ${used("get").join("; ") || "not read"}`,
    ...(missing.length ? [`No FODS contract by that name for ${missing.join(", ")}`] : []),
  ].join(". ");
  return { contracts: out, note: `${note}.` };
}

// ---- The push and the Trades page link ----

export interface OfferPush {
  postId: string;
  teamId: string;
  title: string;
  body: string;
  path: string;
}

/** "Memphis" for the Memphis Grizzlies; the nickname where two teams share a city ("Clippers", "Lakers"). */
export function teamShortName(name: string, teams: ReadonlyArray<{ name: string }> = []): string {
  const cityOf = (n: string) => {
    const w = n.trim().split(/\s+/);
    return w.slice(0, -(/trail blazers$/i.test(n) ? 2 : 1)).join(" ");
  };
  const city = cityOf(name);
  if (!city) return name;
  const norm = (c: string) => c.toLowerCase().replace(/^la$/, "los angeles");
  const shared = teams.some((t) => t.name !== name && norm(cityOf(t.name)) === norm(city));
  return shared ? name.trim().split(/\s+/).slice(city.split(" ").length).join(" ") : city;
}

/** A player's last name for a one-line title ("De'Aaron Fox" → "Fox"). */
const surname = (name: string) => name.trim().split(/\s+/).slice(1).join(" ") || name;

const PT = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
const money = (x: number) => `$${(Math.abs(x) / 1e6).toFixed(3).replace(/\.?0+$/, "")}M`;

/** The Trades page with one version loaded and the offer named, so it shows the others as links. */
export function offerPath(offer: Pick<TradeOffer, "id" | "teamId" | "versions">, version = 0, league = "hawks"): string {
  const v = offer.versions[version] ?? offer.versions[0];
  const enc = (xs: readonly string[] | undefined) => (xs ?? []).map(encodeURIComponent).join(",");
  const params = [`team=${encodeURIComponent(offer.teamId)}`, ...(v?.give.length ? [`give=${enc(v.give)}`] : []), ...(v?.get.length ? [`get=${enc(v.get)}`] : []), ...(v?.givePicks.length ? [`picks=${enc(v.givePicks)}`] : []), ...(v?.getPicks.length ? [`tpicks=${enc(v.getPicks)}`] : []), `offer=${encodeURIComponent(offer.id)}`];
  return `/l/${league}/trades?${params.join("&")}#offer`;
}

/** Where the post was made, for Kyle. */
export function offerWhere(o: Pick<TradeOffer, "channel">): string {
  return o.channel.kind === "dm" ? "in a DM to you" : o.channel.kind === "group-dm" ? "in a group DM with you" : `in #${o.channel.name ?? "a channel"}`;
}

/** The post's time in Pacific ("Tue, Nov 24, 9:16 AM PST"). */
export const offerTime = (iso: string) => PT.format(new Date(iso));
/** The Pacific calendar day of an instant, as YYYY-MM-DD (never the UTC day: a 5 PM PT read is not "tomorrow"). */
const pacificDay = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date(iso));

/**
 * One push per offer post: the trade in the title ("Memphis offers Fox for Kuzma + Poole (3 versions)"), every version
 * with this season's salaries of the players named (`salaryOf`, from the offer's contracts) and its picks, the timing
 * notes and what was not matched, and the Trades page with version 1 loaded.
 */
export function offerPush(o: TradeOffer, ctx: { salaryOf?: (id: string) => number | null | undefined; teams?: ReadonlyArray<{ name: string }>; league?: string; lottery?: readonly string[] } = {}): OfferPush {
  const v1 = o.versions[0]!;
  const noteOf = (name: string) => o.notes.filter((n) => n.about === name).map((n) => n.text);
  const titleSide = (v: OfferVersion, side: OfferSide) => {
    const players = (side === "give" ? v.giveNames : v.getNames).slice(0, (side === "give" ? v.give : v.get).length).map(surname);
    const picks = (side === "give" ? v.giveNames : v.getNames).slice((side === "give" ? v.give : v.get).length);
    const loose = v.unresolvedPicks.filter((u) => u.side === side).map((u) => `"${u.text}"`);
    return [...players, ...picks, ...loose].join(" + ");
  };
  let shown = false;
  const lineSide = (v: OfferVersion, side: OfferSide) => {
    const ids = side === "give" ? v.give : v.get;
    const names = side === "give" ? v.giveNames : v.getNames;
    const players = ids.map((id, k) => {
      const s = ctx.salaryOf?.(id);
      if (typeof s === "number") shown = true;
      const extra = [typeof s === "number" ? money(s) : "salary not read", ...noteOf(names[k]!)];
      return `${surname(names[k]!)} (${extra.join("; ")})`;
    });
    const picks = names.slice(ids.length);
    const loose = v.unresolvedPicks.filter((u) => u.side === side).map((u) => `"${u.text}" (not pinned down)`);
    return [...players, ...picks, ...loose].join(" + ");
  };
  const who = teamShortName(o.teamName, ctx.teams);
  const n = o.capped?.of ?? o.versions.length;
  const lines = [
    `${o.teamName} ${offerWhere(o)}, ${offerTime(o.at)}:`,
    ...o.versions.map((v, i) => `${i + 1}. You get ${lineSide(v, "get")} for ${lineSide(v, "give")}`),
    ...(o.capped ? [`The post has ${o.capped.of} versions; the first ${o.versions.length} are here.`] : []),
    ...(o.unresolved.length ? [`Not matched, left out: ${o.unresolved.map((u) => u.text).join(", ")}.`] : []),
  ];
  // A DM offer Kyle answered before the read still pushes (every DM read, Dec 3 2026), with his latest answer.
  const answer = o.replies?.[o.replies.length - 1] ?? o.reply;
  if (answer) {
    const t = answer.text.replace(/\s+/g, " ").trim();
    lines.push(`You answered ${offerTime(answer.at)}: "${t.length > 160 ? `${t.slice(0, 159).trimEnd()}…` : t}"`);
  }
  // The lottery effect of version 1 (Kyle, Nov 30 2026), when the worker could play it out.
  lines.push(...(ctx.lottery ?? []));
  lines.push(`${shown ? "This season's salaries from FODS. " : ""}On the Trades page: every contract and pick, your books by season, the grade${ctx.lottery?.length ? ", the lottery effect of each version" : ""} and the case against.`);
  return { postId: o.id, teamId: o.teamId, title: `${who} offers ${titleSide(v1, "get")} for ${titleSide(v1, "give")}${n > 1 ? ` (${n} versions)` : ""}`, body: lines.join("\n"), path: offerPath(o, 0, ctx.league) };
}
