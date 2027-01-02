/**
 * The Hawks' G-League roster, run by the system (Kyle, Dec 6 2026: "i dont want you to call anybody up i just want you to
 * pick up players and have a roaster", then "so lets build it out where you can do it"). Pure: the worker hands it the
 * league's bid feed, the Hawks' G-League unit and budget from FODS, the free agents with their values, and Kyle's
 * G-League policy (`front-office.json` `gLeague`); it returns the bids to place and the two-way switches to make.
 *
 * The feed: FODS's bot ("WOJ Bombs") posts every bid in #gleaguebidding ("*Team* bid $33,000 on *Player* (G-League FA)
 * — high bid until Fri 11:56 PM CT", with "*Team* you've been outbid on *Player*") and every result in
 * #rostertransactions ("*Team* signed *Player* to a G-League contract ($33,000)", "converted *Player* to a two-way
 * contract", "released two-way *Player* to free agency", "called up from the G-League"). A bid needs 24 hours with no
 * higher bid and every bid restarts the clock (the commissioner, Dec 3 2026; the bot's "high bid until" is the bid's
 * time plus 24 hours).
 *
 * What the plan never does: call anyone up (Kyle, Dec 6 2026: no call-ups), bid on a player with 82 or more NBA games or
 * games it cannot count (two-way and G-League eligibility, CBA Pg. 4 (C)), bid past the per-player cap or the season's spending limit (the
 * budget is for bids only: Kyle, Dec 6 2026, "you cant use cash as an assest"), or switch a league-drafted player to
 * two-way (only G-League free agents won with a bid fill a two-way slot: the commissioner, Nov 5 2026).
 */
import { isProtectedPlayer } from "@fa/core";
import { pacificDay } from "./calendar";

/** The bid window: 24 hours with no higher bid; each bid restarts it. */
export const GLEAGUE_BID_WINDOW_MS = 24 * 3_600_000;
export const GLEAGUE_MIN_BID = 1_000;
/** NBA games at which a player stops being G-League / two-way eligible (CBA Pg. 4 (C)). */
export const GLEAGUE_MAX_NBA_GAMES = 82;
export const HAWKS_FRANCHISE = "Atlanta Hawks";

export type GleagueEvent =
  | { kind: "bid"; team: string; player: string; amount: number; at: string; closesAt: string; id: string }
  | { kind: "signed"; team: string; player: string; amount: number; at: string; id: string }
  | { kind: "converted"; team: string; player: string; at: string; id: string }
  | { kind: "released"; team: string; player: string; twoWay: boolean; at: string; id: string }
  | { kind: "called-up"; team: string; player: string; at: string; id: string };

export interface FeedMessage {
  id: string;
  /** ISO instant. */
  at: string;
  text: string;
  channelName?: string;
}

/** Slack's markup off a name: bold, links (`<url|label>`), entities. */
function clean(s: string): string {
  return s
    .replace(/<[^|>]*\|([^>]*)>/g, "$1")
    .replace(/[*_]/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

const money = (s: string) => Number(s.replace(/[$,]/g, ""));

/** The G-League events in one bot post (a bid post carries the outbid line too; only the bid is kept: it says it all). */
export function parseGleagueMessage(m: FeedMessage): GleagueEvent[] {
  const out: GleagueEvent[] = [];
  const at = new Date(m.at);
  if (Number.isNaN(at.getTime())) return out;
  for (const raw of m.text.split("\n")) {
    const line = clean(raw.replace(/:[a-z0-9_+-]+:/g, ""));
    let x: RegExpMatchArray | null;
    if ((x = line.match(/^(.+?) bid (\$[\d,]+) on (.+?) \(G-League FA\)/i))) {
      out.push({ kind: "bid", team: x[1]!.trim(), amount: money(x[2]!), player: x[3]!.trim(), at: at.toISOString(), closesAt: new Date(at.getTime() + GLEAGUE_BID_WINDOW_MS).toISOString(), id: m.id });
    } else if ((x = line.match(/^(.+?) signed (.+?) to a G-League contract \((\$[\d,]+)\)/i))) {
      out.push({ kind: "signed", team: x[1]!.trim(), player: x[2]!.trim(), amount: money(x[3]!), at: at.toISOString(), id: m.id });
    } else if ((x = line.match(/^(.+?) converted (.+?) to a two-way contract/i))) {
      out.push({ kind: "converted", team: x[1]!.trim(), player: x[2]!.trim(), at: at.toISOString(), id: m.id });
    } else if ((x = line.match(/^(.+?) released (two-way )?(.+?) to free agency/i))) {
      out.push({ kind: "released", team: x[1]!.trim(), twoWay: !!x[2], player: x[3]!.trim(), at: at.toISOString(), id: m.id });
    } else if ((x = line.match(/^(?:Approved: )?(.+?) called up from the G-League \((.+?)\)/i))) {
      out.push({ kind: "called-up", player: x[1]!.trim(), team: x[2]!.trim(), at: at.toISOString(), id: m.id });
    }
  }
  return out;
}

/** Every G-League event in the stored Slack messages, oldest first, each post once. */
export function gleagueFeed(messages: readonly FeedMessage[]): GleagueEvent[] {
  const seen = new Set<string>();
  const out: GleagueEvent[] = [];
  for (const m of messages) {
    if (m.channelName && !/^(gleaguebidding|rostertransactions)$/i.test(m.channelName)) continue;
    if (seen.has(m.id)) continue;
    seen.add(m.id);
    out.push(...parseGleagueMessage(m));
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

/** A name as the feed and the lists compare it: lower case, no accents, no suffix, letters only. */
export function nameKey(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\b(jr|sr|ii|iii|iv)\b\.?/g, "")
    .replace(/[^a-z]/g, "");
}

export interface Auction {
  player: string;
  key: string;
  high: { team: string; amount: number; at: string };
  closesAt: string;
  bids: Array<{ team: string; amount: number; at: string }>;
  /** open: inside the 24 hours; closing: the 24 hours passed, no result posted yet; won: a signing was posted. */
  status: "open" | "closing" | "won";
  winner?: { team: string; amount: number; at: string };
  /** The Hawks bid in it at some point. */
  hawksIn: boolean;
  /** FODS's player uuid, when FODS's live table listed him. */
  fodsId?: string;
  /**
   * A later round for the same player began after this one's window passed with no signing posted (audit B-11): this
   * round is over, whoever took it. It holds no money and no spot, and no bid answers it.
   */
  superseded?: boolean;
}

/** Where a player under contract sits after the feed: signed to the G League, converted to two-way, called up. */
export type GleagueUnit = "g-league" | "two-way" | "nba";

export interface GleagueBoard {
  auctions: Auction[];
  /** Players under contract with a team after the feed (signed, converted, called up), and players released back to free agency since. */
  signedBy: Map<string, { team: string; at: string; amount?: number; unit?: GleagueUnit }>;
  released: Map<string, { team: string; at: string }>;
}

/** The auctions as the feed shows them at `now`: one per player and bidding round (a signing ends the round). */
export function gleagueBoard(events: readonly GleagueEvent[], now: Date, myTeam = HAWKS_FRANCHISE): GleagueBoard {
  const open = new Map<string, Auction>();
  const done: Auction[] = [];
  const signedBy = new Map<string, { team: string; at: string; amount?: number; unit?: GleagueUnit }>();
  const released = new Map<string, { team: string; at: string }>();
  for (const e of events) {
    const key = nameKey(e.player);
    if (e.kind === "bid") {
      const a = open.get(key);
      const bid = { team: e.team, amount: e.amount, at: e.at };
      if (a && Date.parse(a.closesAt) > Date.parse(e.at)) {
        a.bids.push(bid);
        if (e.amount > a.high.amount) {
          a.high = bid;
          a.closesAt = e.closesAt;
        }
        a.hawksIn ||= e.team === myTeam;
      } else {
        // The earlier round's window passed with no signing in the feed: it is over, and this bid opens a new one.
        if (a) done.push({ ...a, status: "closing", superseded: true });
        open.set(key, { player: e.player, key, high: bid, closesAt: e.closesAt, bids: [bid], status: "open", hawksIn: e.team === myTeam });
      }
      released.delete(key);
    } else if (e.kind === "signed") {
      const a = open.get(key);
      if (a) {
        a.status = "won";
        a.winner = { team: e.team, amount: e.amount, at: e.at };
        done.push(a);
        open.delete(key);
      }
      signedBy.set(key, { team: e.team, at: e.at, amount: e.amount, unit: "g-league" });
      released.delete(key);
    } else if (e.kind === "converted") {
      signedBy.set(key, { team: e.team, at: e.at, ...(signedBy.get(key)?.amount !== undefined ? { amount: signedBy.get(key)!.amount } : {}), unit: "two-way" });
    } else if (e.kind === "called-up") {
      signedBy.set(key, { team: e.team, at: e.at, ...(signedBy.get(key)?.amount !== undefined ? { amount: signedBy.get(key)!.amount } : {}), unit: "nba" });
    } else if (e.kind === "released") {
      signedBy.delete(key);
      released.set(key, { team: e.team, at: e.at });
    }
  }
  for (const a of open.values()) {
    a.status = Date.parse(a.closesAt) <= now.getTime() ? "closing" : "open";
    done.push(a);
  }
  return { auctions: done.sort((a, b) => a.closesAt.localeCompare(b.closesAt)), signedBy, released };
}

/**
 * FODS's own Live Auctions table laid over the feed's board (the page is the source; the feed only fills in what the
 * page does not show: other teams' bid history). A page row replaces the feed's open auction for that player; an auction
 * the feed has open but the page no longer lists has settled (its signing post may still be on its way): `closing`.
 *
 * The page is read once a night and the feed every hour, so with `readAt` (when the page was read) whatever the feed saw
 * after it wins: a bid posted since keeps the feed's auction (high bid and clock; Juan Nunez, Dec 7 2026: the Lakers'
 * $3,000 came twelve hours after the read), and a signing posted since ends the page's row for that round (Dec 7 2026:
 * the five Hawks wins stayed "leading" beside their own "won" until the next read). With `now`, a page row whose clock
 * ran out is `closing`, as the feed's own would be.
 */
export function withFodsAuctions(
  board: GleagueBoard,
  live: ReadonlyArray<{ id?: string; name: string; high: number; leader?: string; mine?: boolean; expires?: string }>,
  myTeam = HAWKS_FRANCHISE,
  opts: { readAt?: string; now?: Date } = {},
): GleagueBoard {
  const readAt = opts.readAt ? Date.parse(opts.readAt) : undefined;
  const byKey = new Map(live.map((r) => [nameKey(r.name), r]));
  const lastBidAt = (a: Auction) => Math.max(...a.bids.map((b) => Date.parse(b.at)));
  const withId = (a: Auction, id?: string): Auction => (id ? { ...a, fodsId: id } : a);
  const auctions: Auction[] = [];
  // The page's row belongs to the newest round of a player that is not settled, never to an earlier one (audit B-11).
  const newest = new Map<string, Auction>();
  for (const a of board.auctions) {
    if (a.status === "won" || a.superseded) continue;
    const seen = newest.get(a.key);
    if (!seen || lastBidAt(a) >= lastBidAt(seen)) newest.set(a.key, a);
  }
  for (const a of board.auctions) {
    if (a.status !== "won" && newest.get(a.key) !== a) {
      auctions.push({ ...a, status: "closing", superseded: true });
      continue;
    }
    const r = byKey.get(a.key);
    if (a.status === "won") {
      // The page's row is this round's when the page was read before the signing, or its clock ran out by then.
      const winAt = Date.parse(a.winner!.at);
      if (r && ((readAt !== undefined && readAt < winAt) || (r.expires !== undefined && Date.parse(r.expires) <= winAt + 3_600_000))) {
        byKey.delete(a.key);
        auctions.push(withId(a, r.id));
      } else auctions.push(a);
      continue;
    }
    if (r) byKey.delete(a.key);
    // A bid the feed saw after the page was read: the feed is the newer word on this round.
    if (readAt !== undefined && lastBidAt(a) > readAt) {
      auctions.push(withId(a, r?.id));
      continue;
    }
    if (!r) {
      auctions.push({ ...a, status: "closing" });
      continue;
    }
    const team = r.mine ? myTeam : (r.leader ?? a.high.team);
    const high = team === a.high.team && r.high === a.high.amount ? a.high : { team, amount: r.high, at: a.high.at };
    const closesAt = r.expires ? new Date(r.expires).toISOString() : a.closesAt;
    const status = opts.now && Date.parse(closesAt) <= opts.now.getTime() ? "closing" : "open";
    auctions.push(withId({ ...a, high, closesAt, status, hawksIn: a.hawksIn || team === myTeam }, r.id));
  }
  for (const r of byKey.values()) {
    const key = nameKey(r.name);
    // Signed, converted or released after the page was read: the row is from before that.
    const s = board.signedBy.get(key) ?? board.released.get(key);
    if (readAt !== undefined && s && Date.parse(s.at) > readAt) continue;
    const team = r.mine ? myTeam : (r.leader ?? "unknown");
    const closesAt = r.expires ? new Date(r.expires).toISOString() : new Date(0).toISOString();
    const at = new Date(Date.parse(closesAt) - GLEAGUE_BID_WINDOW_MS).toISOString();
    const bid = { team, amount: r.high, at };
    const status = opts.now && Date.parse(closesAt) <= opts.now.getTime() ? "closing" : "open";
    auctions.push({ player: r.name, key, high: bid, closesAt, bids: [bid], status, hawksIn: team === myTeam, ...(r.id ? { fodsId: r.id } : {}) });
  }
  return { ...board, auctions: auctions.sort((a, b) => a.closesAt.localeCompare(b.closesAt)) };
}

/** Kyle's G-League rules (`front-office.json` `gLeague`): the plan stays inside them. */
export interface GleaguePolicy {
  /** G-League spots to fill (the CBA's 10). */
  fillTo: number;
  /** Two-way slots to fill before the deadline (the CBA's 3). */
  twoWays: number;
  /** The first bid on a player nobody has bid on. */
  openingBid: number;
  /** The raise over the high bid (when entering or answering an outbid). */
  raiseStep: number;
  /** Never more than this on one player... */
  maxBid: number;
  /** ...unless he is a must-have: then up to this (Kyle, Dec 6 2026: "dont go to 25k just for no reason", "only if they are must have"). */
  mustHaveMaxBid: number;
  /** The must-haves by name (Kyle's own, or the rating model's top tier once it ships). */
  mustHave: string[];
  /** Spent this season at most (won bids and leading bids together): Kyle's season limit. */
  seasonSpend: number;
  /** The budget each team starts the season with (CBA Pg. 4: $100k "prior to the season"). */
  seasonBudget: number;
  /** Answer an outbid by itself, inside the cap, once Kyle approved the first bid on the player (Kyle, Dec 6 2026). */
  autoRaise: boolean;
  /** Ranking weight for youth: a target's 2029-30 value × (1 + youthWeight × years under 25) (Kyle: "the main thing is finding young players"). */
  youthWeight: number;
  /** Age on June 30 of the season's end year, at most. */
  maxAge: number;
  /** Hawks bids open at once, at most (each one holds budget and a spot until it settles). */
  maxOpenBids: number;
  /** A free agent's 2029-30 value below this is no target. */
  minCompeteValue: number;
  /** Players Kyle ruled out (names). */
  exclude: string[];
  /**
   * When the unit is full, bid on a clearly better player and, once he is won, drop the weakest G-League bid signing by
   * itself (Kyle, Dec 7 2026: "if you find better players and win the bid auto drop the worst player"; never a rookie or
   * a player on a rookie deal: "or people on rookie deals", his card "Yes, never drop them").
   */
  autoSwap: boolean;
  /** How much better: a target's score over the signing he would replace, at least (0.1 = 10%). */
  swapMargin: number;
}

/**
 * The planner's own values, for its tests. They are not Kyle's (his are 10 spots, no two-ways, $15,000, swaps on:
 * front-office.json `gLeague`), and the worker never falls back to them: every key must be in his file (audit H-09).
 */
export const DEFAULT_GLEAGUE_POLICY: GleaguePolicy = {
  fillTo: 8,
  twoWays: 3,
  openingBid: 1_000,
  raiseStep: 1_000,
  maxBid: 5_000,
  mustHaveMaxBid: 25_000,
  mustHave: [],
  seasonSpend: 100_000,
  seasonBudget: 100_000,
  autoRaise: true,
  youthWeight: 0.05,
  maxAge: 25,
  maxOpenBids: 3,
  minCompeteValue: 0,
  exclude: [],
  autoSwap: false,
  swapMargin: 0.1,
};

/** The Hawks' G-League unit as FODS's My Team shows it. */
export interface GleagueRoster {
  /** When My Team was read: the feed's wins, conversions, call-ups and releases after it are laid over it (`gleagueUnitNow`). */
  readAt?: string;
  /** Spots used and the cap (FODS's G-LEAGUE capacity) and two-way slots used and the cap. */
  gLeague: { used: number; max: number };
  twoWay: { used: number; max: number };
  /** Budget left (FODS's gLeagueBudget). */
  budget: number;
  /**
   * When `budget` was read, when that was not with My Team (FODS's G-League page is read on its own): wins after it come
   * off the budget, those before it are in it already (audit BUG-009). Absent: `readAt`.
   */
  budgetReadAt?: string;
  players: Array<{
    /** FODS player uuid. */
    id: string;
    name: string;
    /** FODS's tags ("UP/DOWN ELIG": a league-drafted rookie deal). */
    tags: string[];
    /**
     * False when My Team was read only from the cap table and no full read shows his tags (audit X-03): a rookie deal
     * cannot be ruled out, so the plan never drops or switches him.
     */
    tagsKnown?: false;
    /**
     * His FODS contract carries an NBA salary in some year (true: a rookie deal from the league's draft, whatever the
     * badge says), or none in any (false: a G-League bid contract). Absent when the read shows no contract years. FODS
     * shows UP/DOWN ELIG only inside the 2-year rookie window, so the salary is what protects a rookie deal after it
     * (audit BUG-040).
     */
    salaried?: boolean;
    unit: "g-league" | "two-way";
  }>;
}

export interface GleagueCandidate {
  name: string;
  /** FODS player uuid, when the G-League free-agent page listed him. */
  fodsId?: string;
  age?: number;
  nbaTeam?: string;
  /** Projected 2029-30 value (the stash list's). */
  competeValue: number;
  perGame?: number;
  /** NBA regular-season games and whether that is his whole career. */
  nbaGames?: { games: number; complete: boolean };
  /** On FODS's G-League free-agent list (the site's own eligibility). */
  onFodsList?: boolean;
  /** When FODS's G-League page was searched for him (`onFodsList`'s read, ISO). */
  fodsSearchedAt?: string;
}

/**
 * A search of FODS's G-League page that did not find a player is believed this long (audit BUG-003): another team's
 * signing leaves him in Fantrax's pool, and once its post ages out of the 21-day feed nothing else rules him out.
 */
export const FODS_NOT_LISTED_FRESH_MS = 26 * 3_600_000;

export interface PlannedBid {
  player: string;
  key: string;
  fodsId?: string;
  amount: number;
  /** open: nobody has bid; enter: another team holds the high bid; raise: the Hawks were outbid. */
  kind: "open" | "enter" | "raise";
  /** When the window would close if this bid stands. */
  closesAt: string;
  competeValue: number;
  why: string;
  /** A swap: the unit is full, and the signing his win would drop (the weakest now). */
  swapFor?: string;
}

/** A G-League signing to let go by itself after a win filled the unit past FODS's cap (`autoSwap`). */
export interface PlannedDrop {
  player: string;
  fodsId: string;
  competeValue?: number;
  why: string;
}

export interface PlannedTwoWay {
  player: string;
  fodsId: string;
  competeValue?: number;
  why: string;
}

export interface GleaguePlan {
  date: string;
  bids: PlannedBid[];
  twoWays: PlannedTwoWay[];
  /** Drops the plan makes by itself after a win (`autoSwap`); Kyle's named drops are lib/hawks-gleague-drops.ts's. */
  drops?: PlannedDrop[];
  /**
   * Spots: used (My Team's count with the feed's moves since), held by the Hawks' leading bids, open for new bids (to
   * Kyle's fill target), the cap; `switching`: G-League players on their way to two-way (planned now or waiting on Kyle),
   * whose spots the count already frees.
   */
  spots: { used: number; leading: number; open: number; max: number; switching?: number; waiting?: number };
  /** Budget: FODS's figure, spent this season, held by leading bids, the season limit, and what bids may still use. */
  money: { budget: number; spent: number; leading: number; limit: number; spendable: number; waiting?: number };
  /** The Hawks' auctions: leading, outbid and let go, won. */
  standing: Array<{
    player: string;
    status: "leading" | "outbid" | "won" | "lost";
    high: number;
    mine?: number;
    closesAt: string;
    note?: string;
    /** The round's first bid still in the feed (the push id before Dec 28 2026: it moves as old posts leave the feed). */
    firstBidAt?: string;
    /** A settled round's signing post: who won him, for how much, and when (audit Dec 27 2026, BUG-002/BUG-008). */
    winner?: { team: string; amount: number; at: string };
  }>;
  notes: string[];
}

export interface GleaguePlanInput {
  roster: GleagueRoster;
  board: GleagueBoard;
  candidates: readonly GleagueCandidate[];
  policy: GleaguePolicy;
  now: Date;
  /** The two-way deadline (the season's Jan 1, Pacific day, inclusive). */
  twoWayDeadline: string;
  myTeam?: string;
  /** Players whose bid or switch is already waiting on Kyle or approved (name keys): not planned again. */
  pending?: ReadonlySet<string>;
  /** Of those, the two-way switches still open (proposed, waiting on Kyle, approved): each holds a two-way slot and frees a G-League spot. */
  pendingTwoWays?: ReadonlySet<string>;
  /**
   * 2029-30 values (name keys) from earlier free-agent lists, for players the current list no longer carries because the
   * Hawks signed them: ranks the two-way switches. Never makes anyone a bid target.
   */
  knownValues?: ReadonlyMap<string, { value: number; age?: number }>;
  /**
   * G-League drops in flight (name keys: a row open, or made since My Team was read): off the unit already, so a drop on
   * its way is never followed by a second one.
   */
  dropping?: ReadonlySet<string>;
  /**
   * Bids planned earlier and not on FODS yet (waiting on Kyle's Approve, or approved and not yet placed), name key to
   * amount: each holds a spot (or, with the unit full, a swap) and its money like a leading bid, so the next hour never
   * plans past them (Dec 8 2026: three swap bids were planned against the same weakest signing, one an hour).
   */
  pendingBids?: ReadonlyMap<string, number>;
  /**
   * G-League drops that failed lately (name key to when the row failed), the plan's own or one Kyle named (audit D-03).
   * The player stays on the list of signings the plan may let go (his failed row keeps him out of new bids only), so the
   * next hour never turns to the second weakest; and while a failure is newer than My Team's read, no drop goes by
   * itself and no swap is bid: the unit is not known until FODS is read again.
   */
  dropFailed?: ReadonlyMap<string, string>;
  /**
   * Why each player in `pending` is left alone (name key to a line Kyle reads), so a "let go" says what is true (audit
   * D-04: it said a bid "already waits for Kyle" when none did).
   */
  pendingWhy?: ReadonlyMap<string, string>;
  /**
   * High bids FODS showed the executor when a raise was refused because another team bid again first (name key; audit
   * D-04): newer than the feed's, the next raise answers that price, not the feed's stale one.
   */
  seenHighs?: ReadonlyMap<string, { amount: number; team?: string; at: string }>;
  /**
   * Set when FODS's My Team was last read too long ago to plan the unit on (audit R-09): when it was read, for Kyle.
   * No new bid, swap, drop or two-way switch is planned; a raise on a bid Kyle approved still answers its outbid.
   */
  myTeamStale?: string;
  /** The autopilot's untouchable names (`leagues/autopilot.json` limits): never in the swap pool (audit BUG-040). */
  untouchable?: readonly string[];
}

/**
 * Never dropped by the plan: league-drafted players and rookie deals (FODS's UP/DOWN ELIG, or a contract with an NBA
 * salary: audit BUG-040, the badge ends with the rookie window while the deal runs on), Peterson, and the autopilot's
 * untouchable names (`leagues/autopilot.json`).
 */
export function neverDropped(p: { name: string; tags: string[]; salaried?: boolean }, untouchable: readonly string[] = []): boolean {
  const key = nameKey(p.name);
  return p.tags.some((t) => /UP\/?DOWN|ROOKIE/i.test(t)) || p.salaried === true || key === nameKey("Darryn Peterson") || isProtectedPlayer(p.name, untouchable);
}

/**
 * The Hawks' unit now: My Team's read with what the feed posted since (a G-League win joins the unit, a conversion moves
 * a player to two-way, a call-up or a release frees his spot). FODS's My Team is read once a night; the five wins of Dec 7
 * 2026 waited a night for their two-way switches without this.
 */
export function gleagueUnitNow(roster: GleagueRoster, board: GleagueBoard, myTeam = HAWKS_FRANCHISE): GleagueRoster & { joined: Array<{ player: string; amount: number }>; wonSinceBudget: number } {
  const since = roster.readAt ? Date.parse(roster.readAt) : undefined;
  const after = (at: string) => since === undefined || Date.parse(at) > since;
  const players = new Map(roster.players.map((p) => [nameKey(p.name), { ...p }]));
  let g = roster.gLeague.used;
  let t = roster.twoWay.used;
  const joined: Array<{ player: string; amount: number }> = [];
  const count = (unit: GleagueUnit | undefined, d: number) => {
    if (unit === "g-league") g += d;
    else if (unit === "two-way") t += d;
  };
  // Players on the unit who moved since the read.
  for (const [key, p] of players) {
    const r = board.released.get(key);
    const s = board.signedBy.get(key);
    if (r && r.team === myTeam && after(r.at)) {
      count(p.unit, -1);
      players.delete(key);
    } else if (s && s.team === myTeam && after(s.at) && s.unit && s.unit !== p.unit) {
      count(p.unit, -1);
      if (s.unit === "nba") players.delete(key);
      else {
        count(s.unit, 1);
        p.unit = s.unit;
      }
    }
  }
  // Wins posted since the read, still the Hawks' (not released or called up since).
  for (const a of board.auctions) {
    if (a.status !== "won" || a.winner?.team !== myTeam || !after(a.winner.at) || players.has(a.key)) continue;
    const s = board.signedBy.get(a.key);
    if (!s || s.team !== myTeam || s.unit === "nba") continue;
    const unit = s.unit === "two-way" ? "two-way" : "g-league";
    count(unit, 1);
    players.set(a.key, { id: a.fodsId ?? "", name: a.player, tags: [], unit });
    joined.push({ player: a.player, amount: a.winner.amount });
  }
  // The money won since the budget's own read (audit BUG-009): FODS's G-League page and My Team are read apart, so a win
  // between the two was counted twice (page read after it) or not at all (page read before it, My Team after).
  const budgetSince = roster.budgetReadAt ? Date.parse(roster.budgetReadAt) : since;
  let wonSinceBudget = 0;
  for (const a of board.auctions) {
    if (a.status !== "won" || a.winner?.team !== myTeam || (budgetSince !== undefined && Date.parse(a.winner.at) <= budgetSince)) continue;
    const s = board.signedBy.get(a.key);
    if (!s || s.team !== myTeam || s.unit === "nba") continue;
    wonSinceBudget += a.winner.amount;
  }
  return { ...roster, gLeague: { ...roster.gLeague, used: Math.max(0, g) }, twoWay: { ...roster.twoWay, used: Math.max(0, t) }, players: [...players.values()], joined, wonSinceBudget };
}

const usd = (n: number) => `$${n.toLocaleString("en-US")}`;

/** The most the plan bids on one player: the must-have cap for a must-have, else the normal cap. */
export function bidCap(name: string, policy: Pick<GleaguePolicy, "maxBid" | "mustHaveMaxBid" | "mustHave">): number {
  return policy.mustHave.some((m) => nameKey(m) === nameKey(name)) ? Math.max(policy.maxBid, policy.mustHaveMaxBid) : policy.maxBid;
}

/** Why a candidate is no target, or nothing. `now` dates FODS's search (`FODS_NOT_LISTED_FRESH_MS`). */
export function targetRefusal(c: GleagueCandidate, policy: GleaguePolicy, now?: Date): string | undefined {
  if (policy.exclude.some((x) => nameKey(x) === nameKey(c.name))) return "ruled out by Kyle";
  if (c.age === undefined) return "age not known";
  if (c.age > policy.maxAge) return `age ${c.age} (over ${policy.maxAge})`;
  if (c.competeValue < policy.minCompeteValue || c.competeValue <= 0) return "no 2029-30 value";
  const g = c.nbaGames;
  if (c.onFodsList) {
    if (g && g.games >= GLEAGUE_MAX_NBA_GAMES) return `${g.games} NBA games`;
    return undefined;
  }
  // A fresh search that did not find him: FODS's own page says he is not a G-League free agent (signed elsewhere).
  const searched = c.fodsSearchedAt ? Date.parse(c.fodsSearchedAt) : NaN;
  if (c.onFodsList === false && now && Number.isFinite(searched) && now.getTime() - searched < FODS_NOT_LISTED_FRESH_MS) return `not on FODS's G-League free-agent page when searched (${c.fodsSearchedAt}): signed elsewhere, or not eligible`;
  if (!g) return "NBA games not known, and not on FODS's G-League list";
  if (g.games >= GLEAGUE_MAX_NBA_GAMES) return `${g.games} NBA games`;
  if (!g.complete) return `only ${g.games} NBA games counted, career total not known`;
  return undefined;
}

export function planGleague(input: GleaguePlanInput): GleaguePlan {
  const { board, policy, now } = input;
  const me = input.myTeam ?? HAWKS_FRANCHISE;
  const pending = input.pending ?? new Set<string>();
  const notes: string[] = [];
  const mine = (a: Auction) => a.bids.filter((b) => b.team === me).sort((x, y) => y.amount - x.amount)[0];
  const byKey = new Map(input.candidates.map((c) => [nameKey(c.name), c]));
  const valueOf = (key: string) => byKey.get(key)?.competeValue ?? input.knownValues?.get(key)?.value;
  const ageOf = (key: string) => byKey.get(key)?.age ?? input.knownValues?.get(key)?.age;
  const scoreOf = (key: string) => {
    const v = valueOf(key);
    return v === undefined ? undefined : v * (1 + policy.youthWeight * Math.max(0, 25 - (ageOf(key) ?? 25)));
  };
  // The unit as of now (My Team's read and the feed since); a player who joined without a FODS id gets the lists' one.
  const now0 = gleagueUnitNow(input.roster, board, me);
  const leaving = now0.players.filter((p) => input.dropping?.has(nameKey(p.name)));
  const unit = leaving.length
    ? { ...now0, players: now0.players.filter((p) => !leaving.includes(p)), gLeague: { ...now0.gLeague, used: now0.gLeague.used - leaving.filter((p) => p.unit === "g-league").length }, twoWay: { ...now0.twoWay, used: now0.twoWay.used - leaving.filter((p) => p.unit === "two-way").length } }
    : now0;
  if (leaving.length) notes.push(`On the way out (a drop made or waiting): ${leaving.map((p) => p.name).join(", ")}; not counted on the unit.`);
  for (const p of unit.players) if (!p.id) p.id = byKey.get(nameKey(p.name))?.fodsId ?? "";
  const onRoster = new Set(unit.players.map((p) => nameKey(p.name)));
  // A round a later one replaced is over: out of the live list (its money and spot) and out of the standing.
  const live = board.auctions.filter((a) => a.status !== "won" && !a.superseded);
  const standing: GleaguePlan["standing"] = [];
  // Each round's own entry (audit BUG-008: a later round for the same name is another entry, never this one).
  const standingOf = new Map<Auction, GleaguePlan["standing"][number]>();
  for (const a of board.auctions) {
    if (!a.hawksIn || a.superseded) continue;
    const m = mine(a)!;
    const round = { closesAt: a.closesAt, ...(a.bids[0] ? { firstBidAt: a.bids[0].at } : {}), ...(a.winner ? { winner: { ...a.winner } } : {}) };
    const entry: GleaguePlan["standing"][number] =
      a.status === "won" ? { player: a.player, status: a.winner?.team === me ? "won" : "lost", high: a.winner?.amount ?? a.high.amount, mine: m.amount, ...round } : { player: a.player, status: a.high.team === me ? "leading" : "outbid", high: a.high.amount, mine: m.amount, ...round };
    standing.push(entry);
    standingOf.set(a, entry);
  }

  // 1. Two-way switches before the deadline: G-League free agents the Hawks won (never a league-drafted UP/DOWN player),
  // best 2029-30 value first, one per two-way slot not already used or held by a switch waiting on Kyle.
  const date = pacificDay(now);
  const twoWays: PlannedTwoWay[] = [];
  const isSwitchable = (p: GleagueRoster["players"][number]) => p.unit === "g-league" && p.tagsKnown !== false && !p.tags.some((t) => /UP\/?DOWN/i.test(t));
  const waitingSwitches = unit.players.filter((p) => isSwitchable(p) && input.pendingTwoWays?.has(nameKey(p.name))).length;
  const free = Math.max(0, Math.min(unit.twoWay.max, policy.twoWays) - unit.twoWay.used - waitingSwitches);
  if (date > input.twoWayDeadline) {
    if (free) notes.push(`The two-way deadline (${input.twoWayDeadline}) has passed: ${free} two-way slot${free > 1 ? "s" : ""} stay empty this season.`);
  } else if (free && input.myTeamStale) {
    // No switch on an old roster (audit R-09): the note below says why.
  } else if (free) {
    const eligible = unit.players
      .filter((p) => isSwitchable(p) && !pending.has(nameKey(p.name)))
      .map((p) => ({ p, c: byKey.get(nameKey(p.name)), value: valueOf(nameKey(p.name)) }))
      .filter(({ c }) => !c?.nbaGames || c.nbaGames.games < GLEAGUE_MAX_NBA_GAMES)
      .sort((x, y) => (y.value ?? 0) - (x.value ?? 0));
    const noId = eligible.filter(({ p }) => !p.id);
    const fits = eligible.filter(({ p }) => p.id).slice(0, free);
    for (const { p, value } of fits) twoWays.push({ player: p.name, fodsId: p.id, ...(value !== undefined ? { competeValue: value } : {}), why: `won in G-League free agency, so two-way eligible; off the cap this season and next, his cap hold in 2028-29 brings his Bird rights into 2029-30; switch by ${input.twoWayDeadline}` });
    if (fits.length < free && noId.length) notes.push(`Two-way waits for FODS's id of ${noId.map(({ p }) => p.name).join(", ")} (the next read of My Team has it).`);
    else if (fits.length < free) notes.push(`${free - fits.length} two-way slot${free - fits.length > 1 ? "s" : ""} wait for G-League free agents the Hawks win (only those can be two-way); bid by about ${lastBidDay(input.twoWayDeadline)} to switch them in time.`);
  }

  // 2. Spots. A switch to two-way frees its G-League spot. Leading bids hold a spot and their money until FODS settles
  // them (a closing one too: the signing is not posted yet). New targets fill to Kyle's target (`fillTo`: "at least 8");
  // a raise on a player Kyle already approved a bid on needs only a real spot (FODS's cap).
  const switching = twoWays.length + waitingSwitches;
  const usedAfter = unit.gLeague.used - switching;
  const leadingAuctions = live.filter((a) => a.high.team === me && !onRoster.has(a.key));
  const leadingMoney = leadingAuctions.reduce((s, a) => s + a.high.amount, 0);
  const waiting = [...(input.pendingBids ?? new Map<string, number>()).entries()].filter(([k]) => !onRoster.has(k) && !leadingAuctions.some((a) => a.key === k));
  const waitingMoney = waiting.reduce((s, [, amount]) => s + amount, 0);
  const held = leadingAuctions.length + waiting.length;
  const spotsOpen = Math.max(0, Math.min(unit.gLeague.max, policy.fillTo) - usedAfter - held);
  let hardSpots = Math.max(0, unit.gLeague.max - usedAfter - held);
  let spots = spotsOpen;
  // FODS's budget is as of its read: the wins posted since come off it.
  const wonSince = unit.wonSinceBudget;
  const spent = Math.max(0, policy.seasonBudget - unit.budget) + wonSince;
  let spendable = Math.max(0, Math.min(unit.budget - wonSince, policy.seasonSpend - spent) - leadingMoney - waitingMoney);
  const money = { budget: unit.budget, spent, leading: leadingMoney, limit: policy.seasonSpend, spendable, ...(waitingMoney ? { waiting: waitingMoney } : {}) };
  let openBids = live.filter((a) => a.status === "open" && a.high.team === me).length + waiting.length;
  const bids: PlannedBid[] = [];
  const closes = new Date(now.getTime() + GLEAGUE_BID_WINDOW_MS).toISOString();

  // Swaps: the G-League bid signings the plan may let go, weakest first (never a rookie deal, a two-way, Peterson, a
  // player with a row open, or one just won). Off while any of them has no value to rank by.
  const joinedKeys = new Set(unit.joined.map((j) => nameKey(j.player)));
  // A failed drop keeps its player on this list (audit D-03): only an open row, or a row of another kind, takes him off.
  const failed = input.dropFailed ?? new Map<string, string>();
  const signings = unit.players.filter((p) => {
    const k = nameKey(p.name);
    // Only a contract known to carry no NBA salary (a G-League bid signing) is ever in the pool (audit BUG-040).
    return p.unit === "g-league" && p.tagsKnown !== false && p.salaried === false && !neverDropped(p, input.untouchable) && (!pending.has(k) || (failed.has(k) && !input.pendingTwoWays?.has(k)));
  });
  const untagged = unit.players.filter((p) => p.unit === "g-league" && p.tagsKnown === false).map((p) => p.name);
  if (untagged.length && (policy.autoSwap || policy.twoWays > 0)) notes.push(`My Team was last read from the cap table, which does not show a rookie deal: ${untagged.join(", ")} ${untagged.length > 1 ? "are" : "is"} never dropped or switched by the plan until a full My Team read shows ${untagged.length > 1 ? "their contracts" : "his contract"}.`);
  const swappable = signings.filter((p) => !joinedKeys.has(nameKey(p.name)));
  const unranked = swappable.filter((p) => scoreOf(nameKey(p.name)) === undefined).map((p) => p.name);
  // A drop that failed after My Team's read: the unit is not known, so nothing is dropped or swapped by itself until
  // FODS is read again (audit D-03: an hour later the second weakest used to go, with no Approve).
  const readAtMs = input.roster.readAt ? Date.parse(input.roster.readAt) : undefined;
  const dropHeld = unit.players
    .filter((p) => {
      const at = failed.get(nameKey(p.name));
      return at !== undefined && (readAtMs === undefined || Date.parse(at) > readAtMs);
    })
    .map((p) => p.name);
  const stale = input.myTeamStale;
  if (stale) notes.push(`FODS's My Team was last read ${stale}: no new bid, swap, drop or two-way switch is planned on a roster that old; raises on bids you approved still answer their outbids. The nightly read tries again.`);
  const swapPool = policy.autoSwap && !unranked.length && !dropHeld.length && !stale ? swappable.sort((x, y) => scoreOf(nameKey(x.name))! - scoreOf(nameKey(y.name))!) : [];
  if (policy.autoSwap && unranked.length) notes.push(`Swaps wait for a value on ${unranked.join(", ")} (the next free-agent list has it).`);
  if (policy.autoSwap && dropHeld.length) notes.push(`The drop of ${dropHeld.join(", ")} did not go through: no G-League drop goes by itself and no swap is bid until FODS's My Team is read again (each night); to choose the drop yourself, name a drop (front-office.json gLeague.drop).`);
  // Spots past FODS's cap the unit already owes (a win posted, a Hawks bid leading while full) come first.
  let swapsUsed = Math.max(0, usedAfter + held - unit.gLeague.max);
  const swapTarget = (key: string): { against: GleagueRoster["players"][number]; need: number } | { refuse: string } => {
    if (policy.autoSwap && dropHeld.length) return { refuse: `no G-League spot left, and no swap until My Team is read again after the failed drop of ${dropHeld.join(", ")}` };
    if (stale) return { refuse: `no G-League spot left, and no swap while My Team's last read is ${stale}` };
    const against = swapPool[swapsUsed];
    if (!against) return { refuse: policy.autoSwap ? "no G-League spot left, and no bid signing left to swap out" : "no G-League spot left" };
    const mine = scoreOf(key);
    const theirs = scoreOf(nameKey(against.name))!;
    const need = theirs * (1 + policy.swapMargin);
    if (mine === undefined) return { refuse: `no G-League spot left, and no value to weigh him against ${against.name}` };
    if (mine <= need) return { refuse: `no G-League spot left, and not ${Math.round(policy.swapMargin * 100)}% better than ${against.name}, the weakest signing` };
    return { against, need };
  };

  // 3. Outbid in an open window: answer once with the step, inside the cap and the money; otherwise let him go. Kyle
  // chose the player when he approved the first bid, so only his own rule-outs and the 82-game line stop a raise.
  for (const a of live) {
    if (a.status !== "open" || !a.hawksIn || a.high.team === me) continue;
    // Never into a window that has passed, whatever its status says, and one answer a player (audit B-11).
    if (Date.parse(a.closesAt) <= now.getTime() || bids.some((b) => b.key === a.key)) continue;
    const c = byKey.get(a.key);
    // The executor saw a higher bid than the feed has yet (a raise it refused, nothing posted): answer that one.
    const seen = input.seenHighs?.get(a.key);
    const high = seen && seen.amount > a.high.amount && Date.parse(seen.at) > Date.parse(a.high.at) ? { team: seen.team ?? "another team", amount: seen.amount } : a.high;
    const amount = high.amount + policy.raiseStep;
    const s = standingOf.get(a);
    const cap = bidCap(a.player, policy);
    const games = c?.nbaGames?.games;
    const swap = hardSpots <= 0 ? swapTarget(a.key) : undefined;
    const refuse = policy.exclude.some((x) => nameKey(x) === a.key) ? "ruled out by Kyle" : games !== undefined && games >= GLEAGUE_MAX_NBA_GAMES ? `${games} NBA games` : amount > cap ? `the next bid (${usd(amount)}) is over the ${usd(cap)} cap` : amount > spendable ? `the next bid (${usd(amount)}) would pass the ${usd(policy.seasonSpend)} season limit` : swap && "refuse" in swap ? swap.refuse : openBids >= policy.maxOpenBids ? `${policy.maxOpenBids} bids already open` : pending.has(a.key) ? (input.pendingWhy?.get(a.key) ?? "a G-League row for him is open or ended lately") : undefined;
    if (s && high !== a.high) s.high = high.amount;
    if (refuse) {
      if (s) s.note = `let go: ${refuse}`;
      continue;
    }
    const fodsId = a.fodsId ?? c?.fodsId;
    const swapFor = swap && "against" in swap ? swap.against.name : undefined;
    if (swapFor) swapsUsed++;
    bids.push({ player: a.player, key: a.key, ...(fodsId ? { fodsId } : {}), amount, kind: "raise", closesAt: closes, competeValue: valueOf(a.key) ?? 0, why: `outbid by ${high.team} (${usd(high.amount)}${high !== a.high ? ", as FODS showed it" : ""}); ${usd(amount)} is inside the ${usd(cap)} cap${cap > policy.maxBid ? " (a must-have)" : ""}${swapFor ? `; if he is won, ${swapFor} (the weakest signing) is dropped by itself` : ""}`, ...(swapFor ? { swapFor } : {}) });
    spendable -= amount;
    spots--;
    hardSpots--;
    openBids++;
  }

  // 4. New targets, best 2029-30 value first: a player nobody holds opens at the opening bid; one another team leads is
  // entered one step over, inside the cap.
  const taken = (key: string) => onRoster.has(key) || (board.signedBy.has(key) && !board.released.has(key));
  const score = (x: GleagueCandidate) => x.competeValue * (1 + policy.youthWeight * Math.max(0, 25 - (x.age ?? 25)));
  const ranked = [...input.candidates].sort((a, b) => score(b) - score(a));
  const skipped: string[] = [];
  for (const c of stale ? [] : ranked) {
    if (openBids >= policy.maxOpenBids) break;
    const full = spots <= 0 || hardSpots <= 0;
    if (full && (!policy.autoSwap || !swapPool[swapsUsed])) break;
    const key = nameKey(c.name);
    if (taken(key) || pending.has(key) || bids.some((b) => b.key === key)) continue;
    const refuse = targetRefusal(c, policy, now);
    if (refuse) {
      skipped.push(`${c.name}: ${refuse}`);
      continue;
    }
    // The unit is full: only a clearly better player, each against the next weakest signing.
    const swap = full ? swapTarget(key) : undefined;
    if (swap && "refuse" in swap) continue;
    const swapFor = swap && "against" in swap ? swap.against.name : undefined;
    const a = live.find((x) => x.key === key);
    if (a && a.high.team === me) continue;
    // A window that closed with someone else on top is theirs (only the signing post is missing).
    if (a && a.status === "closing") continue;
    const amount = a ? a.high.amount + policy.raiseStep : policy.openingBid;
    if (amount > bidCap(c.name, policy)) {
      skipped.push(`${c.name}: ${a!.high.team} leads at ${usd(a!.high.amount)}, over the cap`);
      continue;
    }
    if (amount > spendable) {
      notes.push(`Out of bid money under the ${usd(policy.seasonSpend)} season limit: ${usd(spendable)} left.`);
      break;
    }
    bids.push({
      player: c.name,
      key,
      ...(c.fodsId ? { fodsId: c.fodsId } : {}),
      amount,
      kind: a ? "enter" : "open",
      closesAt: closes,
      competeValue: c.competeValue,
      why: `${a ? `${a.high.team} leads at ${usd(a.high.amount)}; ` : ""}${c.age !== undefined ? `age ${c.age}, ` : ""}about ${Math.round(c.competeValue).toLocaleString("en-US")} points projected in 2029-30${c.nbaGames ? `, ${c.nbaGames.games} NBA games` : ""}${c.nbaTeam ? ` (${c.nbaTeam})` : ""}${swapFor ? `; the unit is full: if he is won, ${swapFor} (the weakest signing, about ${Math.round(valueOf(nameKey(swapFor)) ?? 0).toLocaleString("en-US")}) is dropped by itself` : ""}`,
      ...(swapFor ? { swapFor } : {}),
    });
    spendable -= amount;
    if (swapFor) swapsUsed++;
    else {
      spots--;
      hardSpots--;
    }
    openBids++;
  }

  // 5. A win took the unit past FODS's cap: the weakest bid signings go by themselves (never the one just won).
  const drops: PlannedDrop[] = [];
  const overNow = usedAfter - unit.gLeague.max;
  if (overNow > 0) {
    if (!policy.autoSwap) notes.push(`The G-League unit is ${usedAfter} of ${unit.gLeague.max}: name a drop (front-office.json gLeague.drop).`);
    else if (dropHeld.length) notes.push(`The G-League unit is ${usedAfter} of ${unit.gLeague.max}: no drop by itself while the failed drop of ${dropHeld.join(", ")} waits for My Team's next read.`);
    else if (stale) notes.push(`The G-League unit is ${usedAfter} of ${unit.gLeague.max}: no drop by itself until My Team is read again.`);
    else {
      const out = swapPool.filter((p) => p.id).slice(0, overNow);
      for (const p of out) drops.push({ player: p.name, fodsId: p.id, ...(valueOf(nameKey(p.name)) !== undefined ? { competeValue: valueOf(nameKey(p.name))! } : {}), why: `the unit is ${usedAfter} of ${unit.gLeague.max} after ${unit.joined.length ? unit.joined.map((j) => j.player).join(", ") : "a win"}; he is the weakest G-League bid signing (about ${Math.round(valueOf(nameKey(p.name)) ?? 0).toLocaleString("en-US")} points projected in 2029-30), no salary and no dead money (Kyle, Dec 7: "auto drop the worst player")` });
      if (out.length < overNow) notes.push(`The G-League unit is ${usedAfter} of ${unit.gLeague.max} and ${overNow - out.length} more drop${overNow - out.length > 1 ? "s" : ""} cannot be chosen by itself${unranked.length ? ` (no value yet for ${unranked.join(", ")})` : ""}: name one (front-office.json gLeague.drop).`);
    }
  }
  if (skipped.length) notes.push(`Not targets: ${skipped.slice(0, 6).join("; ")}${skipped.length > 6 ? `; ${skipped.length - 6} more` : ""}.`);
  if (unit.joined.length) notes.push(`Won since FODS's My Team was read: ${unit.joined.map((j) => `${j.player} (${usd(j.amount)})`).join(", ")}; counted in the unit and the money.`);
  if (usedAfter > unit.gLeague.max && !drops.length) notes.push(`The G-League unit is over FODS's ${unit.gLeague.max} (${usedAfter}${switching ? " after the two-way switches" : ""}): no new bids until it is back under.`);
  else if (spotsOpen === 0 && usedAfter >= Math.min(unit.gLeague.max, policy.fillTo)) notes.push(`The G-League unit is full (${usedAfter} of ${unit.gLeague.max}${switching ? `, after ${switching} two-way switch${switching > 1 ? "es" : ""}` : ""}).`);
  return {
    date,
    bids,
    twoWays,
    ...(drops.length ? { drops } : {}),
    spots: { used: unit.gLeague.used, leading: leadingAuctions.length, open: spotsOpen, max: unit.gLeague.max, ...(switching ? { switching } : {}), ...(waiting.length ? { waiting: waiting.length } : {}) },
    money,
    standing,
    notes,
  };
}

/** The last day a bid placed then still settles by the deadline: the window plus a day for FODS to post the signing. */
export function lastBidDay(deadline: string): string {
  const d = new Date(`${deadline}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 3);
  // Dec 31 deadline -> Dec 28: the window (24 h), a day for FODS to post the win, a day's margin.
  return d.toISOString().slice(0, 10);
}

/**
 * Kyle's push for the plan's moves: the ones waiting on him counted "to approve", the ones that go by themselves (a
 * drop after a win; a raise in `opts.auto`, by name key: the worker's, which knows the level) said as such (audit U-06:
 * an auto raise was counted "to approve ... nothing is placed without it" while it was already on its way).
 */
export function gleaguePlanPush(plan: GleaguePlan, opts: { auto?: ReadonlySet<string> } = {}): { title: string; body: string } | undefined {
  const drops = plan.drops ?? [];
  if (!plan.bids.length && !plan.twoWays.length && !drops.length) return undefined;
  const alone = plan.bids.filter((b) => opts.auto?.has(b.key));
  const toApprove = plan.bids.filter((b) => !opts.auto?.has(b.key));
  const parts: string[] = [];
  if (toApprove.length) parts.push(`${toApprove.length} bid${toApprove.length > 1 ? "s" : ""}`);
  if (plan.twoWays.length) parts.push(`${plan.twoWays.length} two-way switch${plan.twoWays.length > 1 ? "es" : ""}`);
  const lines = [
    ...drops.map((d) => `• Dropping ${d.player} by itself: ${d.why}.`),
    ...alone.map((b) => `• Raising to ${usd(b.amount)} on ${b.player} by itself (your rule): ${b.why}.`),
    ...toApprove.map((b) => `• Bid ${usd(b.amount)} on ${b.player}: ${b.why}.`),
    ...plan.twoWays.map((t) => `• Two-way: ${t.player}: ${t.why}.`),
    `G League: ${plan.spots.used} of ${plan.spots.max} spots${plan.spots.switching ? ` (${plan.spots.used - plan.spots.switching} after the two-way switches)` : ""}, ${plan.spots.leading} leading bid${plan.spots.leading === 1 ? "" : "s"}; ${usd(plan.money.spendable)} left to bid under the ${usd(plan.money.limit)} season limit.`,
    ...(toApprove.length || plan.twoWays.length ? [alone.length || drops.length ? "Approve the others on the to-do; nothing else is placed on FODS without it." : "Approve each on the to-do; nothing is placed on FODS without it."] : []),
    ...(alone.length ? [`The raise${alone.length > 1 ? "s go" : " goes"} to FODS by itself (your rule: an outbid on a bid you approved is answered, up to the cap).`] : []),
    ...(drops.length ? ["The drop goes to FODS by itself (your rule: a win past 10 drops the weakest bid signing, never a rookie deal)."] : []),
  ];
  const byItself = [...alone.map((b) => `raising ${b.player} to ${usd(b.amount)}`), ...drops.map((d) => `dropping ${d.player}`)];
  const title = parts.length
    ? `Hawks G League: ${parts.join(" and ")} to approve${byItself.length ? `; ${byItself.join(", ")} by itself` : ""}`
    : alone.length
      ? `Hawks G League: ${byItself.join(", ")} by itself`
      : `Hawks G League: dropping ${drops.map((d) => d.player).join(", ")} after a win`;
  return { title, body: lines.join("\n") };
}
