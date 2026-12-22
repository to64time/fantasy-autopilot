/**
 * What this league's market actually pays (Kyle, Dec 8 2026: "the trades you keep asking for are way to much"; "lets
 * first see why you are doing that and learn from it"; his card "Apply all five fixes"). Two things the asks learn from:
 *
 * - **The league's real trades** (the site's feed in #woj-bombs: `*Trade* — A send X, 2027 1st (MIN) to B for Y.`):
 *   which players brought back a first. The weakest of them by his value (this season's 82-game pace and next season's,
 *   averaged: `marketValueOf`) sets the line: a player of
 *   ours under it is sold for players and seconds, never a first (`firstsLine`). With no trade read, there is no line.
 * - **Passes**: an owner who turned a pitch down in his DM, a conversation Kyle closed as dead, and every pitch Kyle
 *   rejected himself, counted per team and player (`passKey`). One pass lowers the next price a step; two and that
 *   team is not pitched that player again (`PASSES_TO_STOP`).
 *
 * Facts and counts only; the Brainstorm and the deadline board apply them.
 */
import { nbaNameKey } from "./league";

/** One side of a league trade: the team and what it sent (players by name, picks as "2027 1st (MIN)"). */
export interface MarketSide {
  team: string;
  sent: string[];
}

export interface MarketTrade {
  at: string;
  a: MarketSide;
  b: MarketSide;
  /** The feed line, for the notes. */
  line: string;
}

const isPickItem = (s: string) => /^\d{4}\s+(?:1st|2nd|first|second)\b/i.test(s) || /\bcash\b/i.test(s);
const isFirst = (s: string) => /^\d{4}\s+(?:1st|first)\b/i.test(s);

/** A feed line as a trade; undefined for anything else (a signing, a call-up, the commissioner's news). */
export function parseMarketTrade(text: string, at: string): MarketTrade | undefined {
  const line = text
    .replace(/^\s*(?::[a-z0-9_+'-]+:\s*)+/i, "")
    .replace(/\s+(?:<[^>]*>|\/[^\s]*)\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
  const m = line.match(/^\*Trade\*\s*[—–-]+\s*(.+?) send (.+) to (.+?) for (.+?)\.?$/i);
  if (!m) return undefined;
  const items = (s: string) =>
    s
      .split(/,\s*/)
      .map((x) => x.trim())
      .filter(Boolean);
  return { at, a: { team: m[1]!.trim(), sent: items(m[2]!) }, b: { team: m[3]!.trim(), sent: items(m[4]!) }, line };
}

/** The feed's trades, once each (the same line read on several nights), oldest first. */
export function marketTrades(posts: ReadonlyArray<{ at: string; text: string }>): MarketTrade[] {
  const seen = new Set<string>();
  const out: MarketTrade[] = [];
  for (const p of [...posts].sort((x, y) => Date.parse(x.at) - Date.parse(y.at))) {
    const t = parseMarketTrade(p.text, p.at);
    if (!t || seen.has(t.line)) continue;
    seen.add(t.line);
    out.push(t);
  }
  return out;
}

/** A trade where a first went for a player: who it bought, his pace, the firsts paid. */
export interface FirstComp {
  player: string;
  pace: number;
  firsts: number;
  line: string;
}

export interface FirstsLine {
  /** The least value (fantasy points a season, now and next) that brought back a first; undefined when no trade shows one. */
  line?: number;
  comps: FirstComp[];
}

/**
 * The market's price of a first. For each side that sent a first, the best player it got back by `paceOf` (the
 * Brainstorm's value now and next), when he is better than any player it sent (it bought production: a swap of a young player and a first for a vet is
 * not counted as the vet's price). Players no longer in the league's values (pace unknown) are left out, never guessed.
 */
export function firstsLine(trades: readonly MarketTrade[], paceOf: (name: string) => number | undefined): FirstsLine {
  const comps: FirstComp[] = [];
  for (const t of trades) {
    for (const [buyer, seller] of [
      [t.a, t.b],
      [t.b, t.a],
    ] as const) {
      const firsts = buyer.sent.filter(isFirst).length;
      if (!firsts) continue;
      const got = seller.sent.filter((x) => !isPickItem(x)).map((n) => ({ n, pace: paceOf(n) }));
      const best = got.filter((g): g is { n: string; pace: number } => g.pace !== undefined).sort((x, y) => y.pace - x.pace)[0];
      if (!best) continue;
      const sentBest = Math.max(0, ...buyer.sent.filter((x) => !isPickItem(x)).map((n) => paceOf(n) ?? 0));
      if (best.pace <= sentBest) continue;
      comps.push({ player: best.n, pace: Math.round(best.pace), firsts, line: t.line });
    }
  }
  const line = comps.length ? Math.min(...comps.map((c) => c.pace)) : undefined;
  return { ...(line !== undefined ? { line } : {}), comps: comps.sort((x, y) => x.pace - y.pace) };
}

/** A side that sent picks with a player and got no better player back (and no pick): what it paid to move him. */
export interface MoveComp {
  team: string;
  /** The best player it sent (by `paceOf`). */
  player: string;
  firsts: number;
  seconds: number;
  line: string;
}

export interface PaidToMove {
  /** Trades read. */
  trades: number;
  /** The most firsts and seconds any one side paid to move a player; 0 when none did. */
  firsts: number;
  seconds: number;
  comps: MoveComp[];
}

/**
 * What a team has paid in this league to move a player off its books (Dec 22 2026, the summer plan's realism check): a
 * side that sent a player and picks, got no pick back, and got back no player better than the best it sent (by
 * `paceOf`, the Brainstorm's value now and next) paid those picks to move him; a side that got a better player bought
 * him (`firstsLine`). A trade with a player whose value is unknown is left out, never guessed.
 */
export function paidToMove(trades: readonly MarketTrade[], paceOf: (name: string) => number | undefined): PaidToMove {
  const comps: MoveComp[] = [];
  for (const t of trades) {
    for (const [payer, other] of [
      [t.a, t.b],
      [t.b, t.a],
    ] as const) {
      const firsts = payer.sent.filter(isFirst).length;
      const seconds = payer.sent.filter((x) => isPickItem(x) && !isFirst(x) && !/\bcash\b/i.test(x)).length;
      if (!firsts && !seconds) continue;
      if (other.sent.some((x) => isPickItem(x) && !/\bcash\b/i.test(x))) continue;
      const sent = payer.sent.filter((x) => !isPickItem(x)).map((n) => ({ n, pace: paceOf(n) }));
      const got = other.sent.filter((x) => !isPickItem(x)).map((n) => ({ n, pace: paceOf(n) }));
      if (!sent.length || [...sent, ...got].some((x) => x.pace === undefined)) continue;
      const best = (xs: ReadonlyArray<{ n: string; pace?: number }>) => [...xs].sort((x, y) => y.pace! - x.pace!)[0];
      const sentBest = best(sent)!;
      const gotBest = best(got);
      if (gotBest && gotBest.pace! > sentBest.pace!) continue;
      comps.push({ team: payer.team, player: sentBest.n, firsts, seconds, line: t.line });
    }
  }
  return { trades: trades.length, firsts: Math.max(0, ...comps.map((c) => c.firsts)), seconds: Math.max(0, ...comps.map((c) => c.seconds)), comps };
}

/** Two passes on the same player by the same team and that team is not pitched him again. */
export const PASSES_TO_STOP = 2;

/** The count's key: the team, and the player pitched (ours for a sell, theirs for a buy). */
export const passKey = (teamId: string, player: string) => `${teamId}|${nbaNameKey(player)}`;

/**
 * An owner's answer that turns a pitch down: "pass", "no thanks", "not interested", "meh", "doesn't do much for me",
 * "I'm good", "not for me", "hard pass", "no". A counter ("would you do…") is no pass: the counter autopilot answers it.
 */
const PASS =
  /\b(pass(?:ing)?|no thanks?|no thx|nah|not interested|not super interested|not really interested|meh|doesn['’]?t do (?:much|anything) for me|does nothing for me|i['’]?m good|im good|not for me|i['’]?ll pass|gonna pass|going to pass|no deal|not happening|can['’]?t do that|i['’]?ll hold|hold(?:ing)? for now)\b|^\s*no\.?\s*$/i;
const COUNTER = /\b(would you do|would u do|what about|how about|counter|i['’]?d do|id do|if you add|if you throw in)\b/i;

/** Their words turn the offer down, with no counter of their own in them. */
export function isPass(text: string): boolean {
  return PASS.test(text) && !COUNTER.test(text);
}

/** Passes per `passKey`, from any number of sources: each entry is one pass. */
export function countPasses(entries: ReadonlyArray<{ teamId: string; player: string }>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const e of entries) {
    const k = passKey(e.teamId, e.player);
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}

/**
 * The passes the open offers list shows: a conversation whose newest offer is Kyle's and whose newest post is theirs,
 * turning it down; and a conversation closed as dead. One pass per conversation, for each Hawks player in the offer.
 */
export function offerPasses(rows: ReadonlyArray<{ thread: { teamId: string; last: { by: "me" | "them"; text: string } }; by: "me" | "them"; status: string; players: ReadonlyArray<string> }>): Array<{ teamId: string; player: string }> {
  const out: Array<{ teamId: string; player: string }> = [];
  for (const r of rows) {
    const passed = r.status === "dead" || (r.by === "me" && r.thread.last.by === "them" && isPass(r.thread.last.text));
    if (passed) for (const p of r.players) out.push({ teamId: r.thread.teamId, player: p });
  }
  return out;
}
