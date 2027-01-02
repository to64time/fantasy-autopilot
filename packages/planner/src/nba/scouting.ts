/**
 * Scouting reports on the other GMs (Kyle, Dec 27 2026: his pick "Hawks GM scouting reports" on "What should I build
 * next?": "One page per owner: what they buy, what they turn down and what they need, used to aim your trade
 * pitches"; docs/GM-SCOUTING.md). Facts and templates over reads the system already stores, no model and no new fit:
 *
 * - **What they buy**: every trade of theirs in the site's feed (#woj-bombs, all stored reads), each read from their
 *   side by what moved: a first sent for a better player is a buy, a first taken for their best player a sale, picks
 *   paid to move a contract a dump. The players' market value (`marketValueOf`, the Brainstorm's) decides "better".
 * - **What they turn down**: Kyle's own offers in his DM with them and what became of each (their pass, a counter, an
 *   answer, no answer, Done or Dead on the open offers list), their offers to him, the Hawks players they asked about,
 *   and the passes the price rules count for them (`passKey`). Kept from night to night (`mergeScoutHistory`), so a
 *   talk older than the Slack window still counts.
 * - **What they need**: the league map (timeline, the lineup slots where they rank in the league's bottom 8, the age of
 *   their best players), FODS's payroll and band and the picks they can trade alone (the buyer screen's), and what they
 *   say on Slack (positions asked for, players shopped, what they offer).
 * - **The aim**: the Hawks players who fill a need of theirs, the deadline plan's target with them, the buyer screen's
 *   deal with them, a warmth score from the facts above and one line to lead a pitch with. The trade agent ranks its
 *   ideas a little by the score and puts the line in each pitch's push (`trade-agent.ts`); the price rules are
 *   unchanged (the market-value study failed its gates, `docs/NBA-MARKET-VALUES.md`).
 *
 * Nothing here is sent anywhere. The reports hold owners' words from Slack, so they live only in the database
 * (`hawks-scouting` snapshots) and behind the site's sign-in, never in the repository.
 */
import type { CapBand } from "@fa/rules";
import type { BuyerSlot, Buyers } from "./brainstorm";
import type { DeadlineBoard } from "./deadline";
import { isAck } from "./dm-reads";
import { type LeagueTeamView, type Timeline, nbaNameKey } from "./league";
import { type LeagueTalk, type Need, type TalkPost, teamNamed } from "./league-talk";
import { type MarketTrade, isPass } from "./market";
import { type OfferRow, type SentOffer, hawksSide, offerSummary } from "./open-offers";
import type { TradeInquiry } from "./trade-inquiries";
import type { TradeOffer } from "./trade-offers";

/** The snapshot kind the nightly sweep saves the reports as. */
export const SCOUTING_KIND = "hawks-scouting";

/** An offer with no answer for this long counts as unanswered (the deadline plan's wait for an answer). */
export const SCOUT_ANSWER_DAYS = 3;
/** Talks with Kyle are kept this long from night to night. */
export const SCOUT_HISTORY_DAYS = 365;
/** A pass or an unanswered offer this recent cools the aim. */
export const SCOUT_RECENT_DAYS = 30;
/** A Hawks player asked about this recently warms it. */
export const SCOUT_ASKED_DAYS = 45;
/** A buy this recent counts as buying now. */
export const SCOUT_BUYING_DAYS = 90;
/** Two players' values within this share of the larger are an even swap. */
export const SWAP_MARGIN = 0.1;
/** A team this high among a seller's buyers on the buyer screen (deals that cost them nothing) warms the aim. */
export const TOP_BUYER_RANK = 3;
/** Deals listed in a report's aim. */
export const MAX_AIM_DEALS = 4;

export type TradeRole = "bought" | "sold" | "swap" | "dumped" | "absorbed";

export interface ScoutPlayer {
  name: string;
  /** Market value: points a season, this season's pace and next season's averaged (`marketValueOf`). */
  value: number;
  age?: number;
}

/** One trade of theirs, from their side. */
export interface ScoutTrade {
  at: string;
  partner: string;
  partnerId?: string;
  got: string[];
  gave: string[];
  role: TradeRole;
  firstsGot: number;
  firstsSent: number;
  secondsGot: number;
  secondsSent: number;
  /** The best player each way by market value, when known. */
  bestGot?: ScoutPlayer;
  bestSent?: ScoutPlayer;
  /** False when a player in it has no value tonight (left the league's rosters): the role is read from the picks alone. */
  valued: boolean;
  withHawks: boolean;
  /** The feed's line, as posted. */
  line: string;
}

export interface ScoutBuys {
  /** Newest first. */
  trades: ScoutTrade[];
  firstsSent: number;
  firstsGot: number;
  secondsSent: number;
  secondsGot: number;
  roles: Record<TradeRole, number>;
  /** The trade where they sent the most firsts for a better player (then the cheapest such player): their price for a first. */
  paidFirst?: { firsts: number; player: string; value: number; at: string };
  /** The least valued player they bought with a first: below him, they have not paid one. */
  firstFloor?: { player: string; value: number; at: string };
  /** The best player they sold for a first. */
  soldForFirst?: { player: string; value: number; at: string };
  /** Average age of the best player they got in each trade (known ages). */
  ageGot?: number;
  headline: string;
}

export type OfferOutcome = "passed" | "countered" | "answered" | "no-answer" | "waiting" | "done" | "dead";

/** One of Kyle's offers to them and what became of it. */
export interface ScoutOffer {
  id: string;
  at: string;
  /** From Kyle's side: "Kuzma for Grant + a 2nd". */
  summary: string;
  /** The Hawks players in it (picks left out). */
  players: string[];
  outcome: OfferOutcome;
  /** Their first answer that is not an acknowledgement, clipped. */
  answer?: { at: string; text: string };
  /** Hours from the offer to their first answer. */
  hours?: number;
}

/** One of their offers to Kyle. */
export interface ScoutTheirOffer {
  id: string;
  at: string;
  summary: string;
  /** The Hawks players they asked for. */
  wanted: string[];
  reply?: { at: string; text: string };
}

export interface ScoutInquiry {
  id: string;
  at: string;
  players: string[];
}

export interface ScoutWithYou {
  /** DMs with them in the Slack window. */
  dms: number;
  lastDm?: string;
  /** Newest first, kept from night to night. */
  sent: ScoutOffer[];
  theirs: ScoutTheirOffer[];
  inquiries: ScoutInquiry[];
  /** The passes the price rules count for them, per Hawks player (one lowers the price a step, two stop the pitches). */
  passes: Array<{ player: string; n: number }>;
  /** Kyle's offers they answered in any way, and the median hours to the first answer. */
  answered: number;
  medianHours?: number;
  /** Pitches to them waiting for Kyle's Approve. */
  pending: Array<{ at: string; line: string }>;
  lines: string[];
}

export interface ScoutNeeds {
  timeline?: Timeline;
  nowRank?: number;
  laterRank?: number;
  standing?: { rank: number; wins: number; losses: number };
  ageTop8?: number;
  /** Lineup slots where their best players rank in the league's bottom 8 (the map's needs). */
  slots: Need[];
  /** Positions asked for on Slack in the window, with the newest ask's day. */
  asks: Array<{ need: Need; at: string }>;
  payroll?: number;
  band?: CapBand;
  /** Picks they can trade alone, and firsts the Stepien rule locks alone. */
  firsts: number;
  seconds: number;
  lockedFirsts: number;
  shopping: Array<{ name: string; at: string }>;
  offers: Array<"picks" | "expiring" | "young">;
  openToAll: boolean;
  lines: string[];
}

export interface ScoutDeal {
  player: string;
  deal: string;
  source: "deadline" | "buyers";
  /** The deadline board's state ("due", "later", "pitched"…). */
  state?: string;
  /** The buyer screen's: picks back, Kyle's gain a game, and where this team ranks among the player's buyers. */
  firsts?: number;
  seconds?: number;
  me?: number;
  rank?: number;
  /** "expected": costs them nothing by our model; "best-for-you": the best one for Kyle when none does. */
  kind?: "expected" | "best-for-you";
}

export interface ScoutAim {
  score: number;
  tone: "warm" | "maybe" | "cold" | "unknown";
  reasons: string[];
  askedAbout: Array<{ name: string; at: string; how: "inquiry" | "offer" | "post" }>;
  fits: Array<{ player: string; slots: BuyerSlot[] }>;
  deals: ScoutDeal[];
  priceNote: string;
  angle: string;
}

export interface ScoutReport {
  teamId: string;
  name: string;
  /** Their Slack names (posted in the window, else the members named for the team). */
  owners: string[];
  /** A DM with them is on record or a Slack member is named for the team: a pitch can reach them. */
  reachable: boolean;
  buys: ScoutBuys;
  withYou: ScoutWithYou;
  needs: ScoutNeeds;
  aim: ScoutAim;
}

export interface Scouting {
  generatedAt: string;
  /** League trades read, and the oldest one's time. */
  trades: number;
  tradesSince?: string;
  /** The Slack window's first day, when talk was read. */
  talkSince?: string;
  /** Best aim first. */
  reports: ScoutReport[];
  notes: string[];
}

/** What a report keeps from the night before: the talks with Kyle. */
export type ScoutHistory = Pick<ScoutWithYou, "sent" | "theirs" | "inquiries">;

export interface ScoutingInput {
  now: Date;
  myTeamId: string;
  /** Tonight's league map: every team. */
  map: ReadonlyArray<Pick<LeagueTeamView, "teamId" | "name" | "shortName" | "timeline" | "nowRank" | "laterRank" | "standing" | "ageTop8" | "needs">>;
  /** The league's trades (the site's feed). */
  trades: readonly MarketTrade[];
  /** A player's market value and age, by name; undefined when no roster has him tonight. */
  playerValue: (name: string) => { value: number; age?: number } | undefined;
  /** The buyer screen (payroll, band, picks, shopping; each Hawks seller's deal with each team). */
  buyers?: Buyers;
  talk?: Partial<Pick<LeagueTalk, "posts" | "teams" | "offers" | "sent" | "inquiries" | "since">>;
  /** The open offers list's rows (Done and Dead). */
  rows?: readonly OfferRow[];
  /** The price rules' passes (`passKey` → count). */
  passes?: Readonly<Record<string, number>>;
  deadline?: Pick<DeadlineBoard, "players">;
  /** Pitches waiting for Kyle's Approve, from the ledger. */
  pending?: ReadonlyArray<{ teamId: string; at: string; line: string }>;
  /** The Hawks' players by name (to show the passes by name). */
  hawksPlayers?: readonly string[];
  /** Untouchable Hawks players: never an angle to lead with. */
  untouchable?: readonly string[];
  /** Last night's reports: their talks with Kyle carry over. */
  previous?: Pick<Scouting, "reports">;
  /** Whether a pitch can reach the team (the trade agent's own route: a DM on record or one owner named); else a DM in the window or a Slack member named for the team. */
  reachable?: (teamId: string) => boolean;
}

const DAY = 86_400_000;
const PT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "America/Los_Angeles" });
/** "Dec 6", Pacific. */
export const scoutDay = (iso: string) => PT.format(new Date(iso));
const ageDays = (now: Date, iso: string) => (now.getTime() - Date.parse(iso)) / DAY;
const r1 = (x: number) => Math.round(x * 10) / 10;
const money = (x: number) => `$${(x / 1e6).toFixed(1)}M`;
const clip = (text: string, n = 160) => {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const list = (xs: readonly string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const isPickItem = (s: string) => /^\d{4}\s+(?:1st|2nd|first|second)\b/i.test(s) || /\bcash\b/i.test(s);
const isFirst = (s: string) => /^\d{4}\s+(?:1st|first)\b/i.test(s);
const isSecond = (s: string) => /^\d{4}\s+(?:2nd|second)\b/i.test(s);

/** One side of a league trade read from `side`'s point of view. */
export function readTrade(t: MarketTrade, side: "a" | "b", playerValue: ScoutingInput["playerValue"]): Omit<ScoutTrade, "partnerId" | "withHawks"> {
  const mine = side === "a" ? t.a : t.b;
  const other = side === "a" ? t.b : t.a;
  const people = (xs: readonly string[]) => xs.filter((x) => !isPickItem(x)).map((n) => ({ n, v: playerValue(n) }));
  const got = people(other.sent);
  const gave = people(mine.sent);
  const valued = [...got, ...gave].every((p) => p.v !== undefined);
  const best = (xs: ReturnType<typeof people>): ScoutPlayer | undefined => {
    const k = xs.filter((p): p is { n: string; v: { value: number; age?: number } } => !!p.v).sort((x, y) => y.v.value - x.v.value)[0];
    return k ? { name: k.n, value: Math.round(k.v.value), ...(k.v.age !== undefined ? { age: k.v.age } : {}) } : undefined;
  };
  const bestGot = best(got);
  const bestSent = best(gave);
  const firstsGot = other.sent.filter(isFirst).length;
  const firstsSent = mine.sent.filter(isFirst).length;
  const secondsGot = other.sent.filter(isSecond).length;
  const secondsSent = mine.sent.filter(isSecond).length;
  const picksGot = firstsGot + secondsGot;
  const picksSent = firstsSent + secondsSent;
  const diff = (bestGot?.value ?? 0) - (bestSent?.value ?? 0);
  const margin = SWAP_MARGIN * Math.max(bestGot?.value ?? 0, bestSent?.value ?? 0);
  let role: TradeRole;
  if (!valued) role = firstsSent > firstsGot ? "bought" : firstsGot > firstsSent ? "sold" : "swap";
  else if (picksSent && !picksGot) role = diff > 0 ? "bought" : "dumped";
  else if (picksGot && !picksSent) role = diff < 0 ? "sold" : "absorbed";
  else role = diff > margin ? "bought" : diff < -margin ? "sold" : "swap";
  return { at: t.at, partner: other.team, got: [...other.sent], gave: [...mine.sent], role, firstsGot, firstsSent, secondsGot, secondsSent, ...(bestGot ? { bestGot } : {}), ...(bestSent ? { bestSent } : {}), valued, line: t.line };
}

const ROLE_WORD: Record<TradeRole, string> = { bought: "bought", sold: "sold", swap: "swapped", dumped: "paid to move", absorbed: "took on" };

/** A trade in a few words from their side: "Bought LeBron James for Aaron Nesmith, 2029 1st (OKC)". */
export function tradeLine(t: Pick<ScoutTrade, "role" | "got" | "gave" | "partner">): string {
  const got = t.got.join(", ") || "nothing";
  const gave = t.gave.join(", ") || "nothing";
  if (t.role === "dumped") return `Paid ${gave} to ${t.partner} for ${got}`;
  if (t.role === "absorbed") return `Took on ${got} from ${t.partner} for ${gave}`;
  return `${ROLE_WORD[t.role][0]!.toUpperCase()}${ROLE_WORD[t.role].slice(1)}: ${got} from ${t.partner} for ${gave}`;
}

/** What their trades say they buy. */
export function scoutBuys(trades: readonly ScoutTrade[], now: Date): ScoutBuys {
  const sorted = [...trades].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const roles: Record<TradeRole, number> = { bought: 0, sold: 0, swap: 0, dumped: 0, absorbed: 0 };
  for (const t of sorted) roles[t.role]++;
  const sum = (k: "firstsSent" | "firstsGot" | "secondsSent" | "secondsGot") => sorted.reduce((s, t) => s + t[k], 0);
  const buysWithFirst = sorted.filter((t) => t.role === "bought" && t.firstsSent > 0 && t.bestGot);
  const paid = [...buysWithFirst].sort((a, b) => b.firstsSent - a.firstsSent || a.bestGot!.value - b.bestGot!.value)[0];
  const floor = [...buysWithFirst].sort((a, b) => a.bestGot!.value - b.bestGot!.value)[0];
  const sold = sorted.filter((t) => t.role === "sold" && t.firstsGot > 0 && t.bestSent).sort((a, b) => b.bestSent!.value - a.bestSent!.value)[0];
  const ages = sorted.map((t) => t.bestGot?.age).filter((a): a is number => a !== undefined);
  const firstsSent = sum("firstsSent");
  const firstsGot = sum("firstsGot");
  let headline: string;
  if (!sorted.length) headline = "No trades in the feed since it was first read.";
  else {
    const recentBuys = sorted.filter((t) => t.role === "bought" && ageDays(now, t.at) <= SCOUT_BUYING_DAYS).length;
    const parts: string[] = [];
    if (roles.bought > roles.sold) parts.push(`A buyer: ${roles.bought} of ${sorted.length} trade${sorted.length === 1 ? "" : "s"} brought in the better player${recentBuys ? ` (${recentBuys} in the last ${SCOUT_BUYING_DAYS} days)` : ""}`);
    else if (roles.sold > roles.bought) parts.push(`A seller: ${roles.sold} of ${sorted.length} trade${sorted.length === 1 ? "" : "s"} sent out the better player`);
    else parts.push(`${sorted.length} trade${sorted.length === 1 ? "" : "s"}, as many buys as sales`);
    if (paid) parts.push(`paid ${paid.firstsSent === 1 ? "a 1st" : `${paid.firstsSent} 1sts`} for ${paid.bestGot!.name}`);
    else if (firstsSent === 0) parts.push("never sent a 1st");
    if (sold) parts.push(`sold ${sold.bestSent!.name} for ${sold.firstsGot === 1 ? "a 1st" : `${sold.firstsGot} 1sts`}`);
    if (roles.dumped) parts.push(`paid picks to move salary ${roles.dumped === 1 ? "once" : `${roles.dumped} times`}`);
    headline = `${parts.join("; ")}.`;
  }
  return {
    trades: sorted,
    firstsSent,
    firstsGot,
    secondsSent: sum("secondsSent"),
    secondsGot: sum("secondsGot"),
    roles,
    ...(paid ? { paidFirst: { firsts: paid.firstsSent, player: paid.bestGot!.name, value: paid.bestGot!.value, at: paid.at } } : {}),
    ...(floor ? { firstFloor: { player: floor.bestGot!.name, value: floor.bestGot!.value, at: floor.at } } : {}),
    ...(sold ? { soldForFirst: { player: sold.bestSent!.name, value: sold.bestSent!.value, at: sold.at } } : {}),
    ...(ages.length ? { ageGot: r1(ages.reduce((s, a) => s + a, 0) / ages.length) } : {}),
    headline,
  };
}

/** Their first post after `at` in Kyle's DM with them that is not an acknowledgement. */
function firstAnswer(o: Pick<SentOffer, "answers">): { at: string; text: string } | undefined {
  const a = (o.answers ?? []).find((x) => !isAck(x.text));
  return a ? { at: a.at, text: clip(a.text) } : undefined;
}

/** What became of one of Kyle's offers. */
export function offerOutcome(o: SentOffer, ctx: { now: Date; theirOffers: readonly Pick<TradeOffer, "at" | "teamId" | "channel">[]; rows?: readonly OfferRow[] }): Pick<ScoutOffer, "outcome" | "answer" | "hours"> {
  const answer = firstAnswer(o);
  const hours = answer ? r1((Date.parse(answer.at) - Date.parse(o.at)) / 3_600_000) : undefined;
  const timing = { ...(answer ? { answer } : {}), ...(hours !== undefined ? { hours } : {}) };
  const row = ctx.rows?.find((r) => r.thread.offers.at(-1)?.id === o.id);
  if (row && (row.status === "done" || row.status === "dead")) return { outcome: row.status, ...timing };
  const passed = (o.answers ?? []).find((x) => isPass(x.text));
  if (passed) return { outcome: "passed", answer: { at: passed.at, text: clip(passed.text) }, hours: r1((Date.parse(passed.at) - Date.parse(o.at)) / 3_600_000) };
  const lastAnswer = o.answers?.at(-1)?.at;
  const countered = ctx.theirOffers.some((x) => x.teamId === o.teamId && x.channel.id === o.channel.id && Date.parse(x.at) > Date.parse(o.at) && (!lastAnswer || Date.parse(x.at) <= Date.parse(lastAnswer)));
  if (countered) return { outcome: "countered", ...timing };
  if (answer) return { outcome: "answered", ...timing };
  return { outcome: ageDays(ctx.now, o.at) > SCOUT_ANSWER_DAYS ? "no-answer" : "waiting" };
}

const OUTCOME_WORD: Record<OfferOutcome, string> = { passed: "passed", countered: "countered", answered: "answered", "no-answer": "no answer", waiting: "waiting for an answer", done: "done", dead: "dead" };

/** Items from tonight win over last night's; last night's past the history's days go; an old wait is no answer. */
function mergeById<T extends { id: string; at: string }>(fresh: readonly T[], old: readonly T[] | undefined, now: Date, age?: (x: T) => T): T[] {
  const byId = new Map<string, T>();
  for (const x of old ?? []) if (ageDays(now, x.at) <= SCOUT_HISTORY_DAYS) byId.set(x.id, age ? age(x) : x);
  for (const x of fresh) byId.set(x.id, x);
  return [...byId.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

/** Kyle's talks with them: tonight's from the talk, merged with last night's report. */
export function mergeScoutHistory(fresh: ScoutHistory, old: Partial<ScoutHistory> | undefined, now: Date): ScoutHistory {
  return {
    sent: mergeById(fresh.sent, old?.sent, now, (x) => (x.outcome === "waiting" && ageDays(now, x.at) > SCOUT_ANSWER_DAYS ? { ...x, outcome: "no-answer" } : x)),
    theirs: mergeById(fresh.theirs, old?.theirs, now),
    inquiries: mergeById(fresh.inquiries, old?.inquiries, now),
  };
}

const median = (xs: readonly number[]) => {
  if (!xs.length) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

const NEED_WORD: Record<Need, string> = { G: "guard", F: "forward", C: "center" };
const BAND_LINE: Partial<Record<CapBand, string>> = {
  "below-floor": "under the salary floor: they need to add salary",
  "under-cap": "under the cap: room to take salary without sending any back",
  "over-cap": "over the cap, under the tax",
  tax: "in the tax: salary that ends this season costs them less than a longer deal",
  apron1: "over the first apron",
  apron2: "over the second apron: the most limited in what they can take back",
};
const TIMELINE_LINE: Record<Timeline, string> = { contender: "Contender", middle: "In the middle", rebuilder: "Rebuilding" };

/** The report for one team. */
function report(teamId: string, input: ScoutingInput, all: readonly MarketTrade[]): ScoutReport | undefined {
  const map = input.map.find((t) => t.teamId === teamId);
  if (!map) return undefined;
  const now = input.now;
  const teams = input.map.map((t) => ({ teamId: t.teamId, name: t.name, ...(t.shortName ? { shortName: t.shortName } : {}) }));
  const talkTeam = input.talk?.teams?.find((t) => t.teamId === teamId);
  const buyerTeam = input.buyers?.teams.find((t) => t.teamId === teamId);
  const hawksKey = new Map((input.hawksPlayers ?? []).map((n) => [nbaNameKey(n), n]));
  const untouchable = new Set((input.untouchable ?? []).map(nbaNameKey));

  // What they buy.
  const trades: ScoutTrade[] = [];
  for (const t of all) {
    const a = teamNamed(t.a.team, teams);
    const b = teamNamed(t.b.team, teams);
    if (!a || !b || a.teamId === b.teamId) continue;
    const side = a.teamId === teamId ? "a" : b.teamId === teamId ? "b" : undefined;
    if (!side) continue;
    const partner = side === "a" ? b : a;
    trades.push({ ...readTrade(t, side, input.playerValue), partner: partner.name, partnerId: partner.teamId, withHawks: partner.teamId === input.myTeamId });
  }
  const buys = scoutBuys(trades, now);

  // Their talks with Kyle.
  const theirOffers = (input.talk?.offers ?? []).filter((o) => o.teamId === teamId);
  const fresh: ScoutHistory = {
    sent: (input.talk?.sent ?? [])
      .filter((o) => o.teamId === teamId)
      .map((o) => ({ id: o.id, at: o.at, summary: offerSummary(o), players: hawksSide(o).filter((x) => !x.id.includes("|")).map((x) => x.name), ...offerOutcome(o, { now, theirOffers: input.talk?.offers ?? [], ...(input.rows ? { rows: input.rows } : {}) }) })),
    theirs: theirOffers.map((o) => ({ id: o.id, at: o.at, summary: offerSummary(o), wanted: hawksSide(o).filter((x) => !x.id.includes("|")).map((x) => x.name), ...(o.reply ? { reply: { at: o.reply.at, text: clip(o.reply.text) } } : {}) })),
    inquiries: (input.talk?.inquiries ?? []).filter((q: TradeInquiry) => q.teamId === teamId).map((q) => ({ id: q.id, at: q.at, players: q.players.map((p) => p.name) })),
  };
  const prev = input.previous?.reports.find((r) => r.teamId === teamId)?.withYou;
  const history = mergeScoutHistory(fresh, prev, now);
  const dmPosts = (input.talk?.posts ?? []).filter((p: TalkPost) => p.channel.kind === "dm" && (p.withTeamId === teamId || (!p.mine && p.teamId === teamId)));
  const lastDm = dmPosts.map((p) => p.at).sort().at(-1);
  const answeredOffers = history.sent.filter((o) => o.answer);
  const medianHours = median(answeredOffers.map((o) => o.hours).filter((h): h is number => h !== undefined));
  const passes = Object.entries(input.passes ?? {})
    .filter(([k]) => k.startsWith(`${teamId}|`))
    .map(([k, n]) => ({ player: hawksKey.get(k.slice(teamId.length + 1)) ?? k.slice(teamId.length + 1), n }))
    .sort((a, b) => b.n - a.n || a.player.localeCompare(b.player));
  const pending = (input.pending ?? []).filter((p) => p.teamId === teamId).map((p) => ({ at: p.at, line: p.line }));
  const youLines: string[] = [];
  if (history.sent.length) youLines.push(`You offered them ${history.sent.length} trade${history.sent.length === 1 ? "" : "s"}: ${answeredOffers.length} answered${medianHours !== undefined ? ` (median ${medianHours < 24 ? `${Math.round(medianHours)} hours` : `${r1(medianHours / 24)} days`} to answer)` : ""}.`);
  for (const o of history.sent.slice(0, 4)) youLines.push(`${scoutDay(o.at)}: ${o.summary}: ${OUTCOME_WORD[o.outcome]}${o.answer ? ` ("${clip(o.answer.text, 90)}")` : ""}.`);
  for (const o of history.theirs.slice(0, 3)) youLines.push(`${scoutDay(o.at)}: they offered ${o.summary}${o.reply ? `; you answered "${clip(o.reply.text, 60)}"` : ""}.`);
  for (const q of history.inquiries.slice(0, 3)) youLines.push(`${scoutDay(q.at)}: they asked about ${list(q.players)}.`);
  if (!history.sent.length && !history.theirs.length && !history.inquiries.length) youLines.push(dmPosts.length ? `${dmPosts.length} DM${dmPosts.length === 1 ? "" : "s"} with them in the Slack window, no trade talk read.` : "No trade talk with you on record.");
  const withYou: ScoutWithYou = { dms: talkTeam?.dms ?? dmPosts.length, ...(lastDm ? { lastDm } : {}), ...history, passes, answered: answeredOffers.length, ...(medianHours !== undefined ? { medianHours: r1(medianHours) } : {}), pending, lines: youLines };

  // What they need.
  const asks = new Map<Need, string>();
  for (const p of input.talk?.posts ?? []) if (!p.mine && p.teamId === teamId) for (const n of p.needs) if (!asks.has(n) || p.at > asks.get(n)!) asks.set(n, p.at);
  const freePicks = (buyerTeam?.picks ?? []).filter((p) => !p.locked);
  const needs: ScoutNeeds = {
    timeline: map.timeline,
    nowRank: map.nowRank,
    laterRank: map.laterRank,
    ...(map.standing ? { standing: { rank: map.standing.rank, wins: map.standing.wins, losses: map.standing.losses } } : {}),
    ...(map.ageTop8 !== undefined ? { ageTop8: r1(map.ageTop8) } : {}),
    slots: [...map.needs],
    asks: [...asks].map(([need, at]) => ({ need, at })).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)),
    ...(buyerTeam?.payroll !== undefined ? { payroll: buyerTeam.payroll } : {}),
    ...(buyerTeam?.band ? { band: buyerTeam.band } : {}),
    firsts: freePicks.filter((p) => p.round === 1).length,
    seconds: freePicks.filter((p) => p.round === 2).length,
    lockedFirsts: (buyerTeam?.picks ?? []).filter((p) => p.round === 1 && p.locked === "stepien").length,
    shopping: (talkTeam?.shopping ?? []).filter((s, k, xs) => xs.findIndex((y) => y.id === s.id) === k).map((s) => ({ name: s.name, at: s.at })),
    offers: [...(talkTeam?.offers ?? [])],
    openToAll: talkTeam?.openToAll ?? false,
    lines: [],
  };
  needs.lines.push(`${TIMELINE_LINE[map.timeline]}: ${ordinal(map.nowRank)} in the league now, ${ordinal(map.laterRank)} later${map.standing ? `; ${map.standing.wins}-${map.standing.losses}, ${ordinal(map.standing.rank)} in the standings` : ""}${needs.ageTop8 !== undefined ? `; best 8 average ${needs.ageTop8}` : ""}.`);
  if (needs.slots.length) needs.lines.push(`Thin at ${list(needs.slots.map((n) => NEED_WORD[n]))} (their best there rank in the league's bottom 8).`);
  if (needs.asks.length) needs.lines.push(`Asked on Slack for ${list(needs.asks.map((a) => `a ${NEED_WORD[a.need]} (${scoutDay(a.at)})`))}.`);
  if (needs.payroll !== undefined) needs.lines.push(`Payroll ${money(needs.payroll)}${needs.band && BAND_LINE[needs.band] ? `, ${BAND_LINE[needs.band]}` : ""}.`);
  if (buyerTeam) needs.lines.push(`${needs.firsts} 1st${needs.firsts === 1 ? "" : "s"} and ${needs.seconds} 2nd${needs.seconds === 1 ? "" : "s"} they can trade alone${needs.lockedFirsts ? `; ${needs.lockedFirsts} more 1st${needs.lockedFirsts === 1 ? "" : "s"} locked by the Stepien rule` : ""}.`);
  if (needs.shopping.length) needs.lines.push(`Shopping: ${list(needs.shopping.slice(0, 4).map((s) => `${s.name} (${scoutDay(s.at)})`))}.`);
  if (needs.offers.length || needs.openToAll) needs.lines.push(`Says on Slack: ${list([...needs.offers.map((o) => (o === "picks" ? "picks to offer" : o === "expiring" ? "expiring money to offer" : "young players to offer")), ...(needs.openToAll ? ["listens on everyone"] : [])])}.`);

  // The aim.
  const askedAbout: ScoutAim["askedAbout"] = [];
  const asked = (name: string, at: string, how: ScoutAim["askedAbout"][number]["how"]) => {
    if (ageDays(now, at) > SCOUT_ASKED_DAYS || untouchable.has(nbaNameKey(name))) return;
    const k = askedAbout.findIndex((x) => nbaNameKey(x.name) === nbaNameKey(name));
    if (k === -1) askedAbout.push({ name, at, how });
    else if (at > askedAbout[k]!.at) askedAbout[k] = { name, at, how };
  };
  for (const q of history.inquiries) for (const n of q.players) asked(n, q.at, "inquiry");
  for (const o of history.theirs) for (const n of o.wanted) asked(n, o.at, "offer");
  for (const p of input.talk?.posts ?? []) if (!p.mine && p.teamId === teamId) for (const w of p.wants) if (w.teamId === input.myTeamId) asked(w.name, p.at, "post");
  askedAbout.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

  const fits: ScoutAim["fits"] = [];
  const deals: ScoutDeal[] = [];
  for (const p of input.deadline?.players ?? []) {
    if (p.status === "sold") continue;
    for (const t of p.targets) if (t.teamId === teamId) deals.push({ player: p.name, deal: `${t.give.join(" + ")} for ${t.get.join(" + ")}${t.keep ? `, keeping ${money(t.keep.amount)}` : ""}`, source: "deadline", state: t.state });
  }
  for (const s of input.buyers?.screens ?? []) {
    const ranked = s.rows.filter((r) => r.deal !== "none");
    const row = s.rows.find((r) => r.teamId === teamId);
    if (!row) continue;
    if (row.fits.length) fits.push({ player: s.focus.name, slots: [...row.fits] });
    if (row.deal === "none" || !row.version) continue;
    const v = row.version;
    deals.push({ player: s.focus.name, deal: `${(v.giveNames.length ? v.giveNames : [s.focus.name]).join(" + ")} for ${v.getNames.join(" + ") || "nothing"}`, source: "buyers", kind: row.deal, firsts: row.firsts, seconds: row.seconds, ...(row.me !== undefined ? { me: row.me } : {}), rank: ranked.indexOf(row) + 1 });
  }
  deals.sort((a, b) => (a.source === b.source ? 0 : a.source === "deadline" ? -1 : 1) || (a.kind === b.kind ? 0 : a.kind === "expected" ? -1 : 1) || (a.rank ?? 99) - (b.rank ?? 99));

  const recentPasses = history.sent.filter((o) => o.outcome === "passed" && ageDays(now, o.at) <= SCOUT_RECENT_DAYS);
  const recentSilent = history.sent.filter((o) => o.outcome === "no-answer" && ageDays(now, o.at) <= SCOUT_RECENT_DAYS);
  const recentAnswered = history.sent.filter((o) => ["answered", "countered", "passed"].includes(o.outcome) && ageDays(now, o.at) <= SCOUT_RECENT_DAYS);
  const buyingNow = buys.trades.some((t) => t.role === "bought" && ageDays(now, t.at) <= SCOUT_BUYING_DAYS);
  let score = 0;
  const reasons: string[] = [];
  const add = (n: number, why: string) => {
    score += n;
    reasons.push(`${n > 0 ? "+" : ""}${n} ${why}`);
  };
  if (askedAbout.length) add(2, `asked about ${list(askedAbout.map((a) => a.name))}`);
  if (buyingNow || buys.paidFirst) add(1, buys.paidFirst ? `has paid a 1st for a player (${buys.paidFirst.player})` : "bought a better player in the last 90 days");
  if (fits.length && map.timeline !== "rebuilder") add(1, `${list(fits.map((f) => f.player))} fill${fits.length === 1 ? "s" : ""} a need`);
  const topBuyer = deals.filter((d) => d.kind === "expected" && (d.rank ?? 99) <= TOP_BUYER_RANK);
  if (topBuyer.length) add(0.5, `one of the ${TOP_BUYER_RANK} best buyers for ${list(topBuyer.map((d) => d.player))} by the buyer screen`);
  if (recentAnswered.length) add(0.5, "answers your offers");
  if (needs.offers.length || needs.openToAll) add(0.5, "says on Slack they have something to offer");
  if (recentPasses.length) add(-Math.min(2, recentPasses.length), `passed on ${list(recentPasses.flatMap((o) => o.players).filter((x, k, xs) => xs.indexOf(x) === k)) || "your offer"} in the last ${SCOUT_RECENT_DAYS} days`);
  if (recentSilent.length >= 2 && !recentAnswered.length) add(-1, `did not answer your last ${recentSilent.length} offers`);
  const known = buys.trades.length > 0 || !!talkTeam?.posts || history.sent.length + history.theirs.length + history.inquiries.length > 0 || deals.length > 0;
  const tone: ScoutAim["tone"] = !known ? "unknown" : score >= 2 ? "warm" : score < 0 ? "cold" : "maybe";

  const priceNote = buys.firstFloor
    ? `Has paid a 1st for a player of about ${buys.firstFloor.value.toLocaleString("en-US")} points a season (${buys.firstFloor.player}, ${scoutDay(buys.firstFloor.at)})${buys.paidFirst && buys.paidFirst.firsts > 1 ? `, ${buys.paidFirst.firsts} 1sts for ${buys.paidFirst.player}` : ""}; below that, no 1st from them.`
    : buys.trades.length
      ? `No 1st paid for a player in ${buys.trades.length} trade${buys.trades.length === 1 ? "" : "s"}: ask for 2nds, young players or expiring money.`
      : "No trades to price them by: the league's going rate applies.";
  const lead = askedAbout[0]
    ? `They asked about ${list(askedAbout.slice(0, 2).map((a) => a.name))} (${scoutDay(askedAbout[0].at)}): lead there.`
    : deals.find((d) => d.source === "deadline" && d.state !== "dead" && d.state !== "blocked" && d.state !== "stale")
      ? `Deadline plan: ${deals.find((d) => d.source === "deadline" && d.state !== "dead" && d.state !== "blocked" && d.state !== "stale")!.deal}.`
      : deals.find((d) => d.kind === "expected")
        ? `Best fit by the buyer screen: ${deals.find((d) => d.kind === "expected")!.deal}.`
        : fits[0]
          ? `${fits[0].player} fills their ${list(fits[0].slots.map((s) => NEED_WORD[s]))} need.`
          : "No clear fit tonight.";
  const caution = recentPasses[0]
    ? ` Passed on ${recentPasses[0].summary} (${scoutDay(recentPasses[0].at)}).`
    : recentSilent.length >= 2 && !recentAnswered.length
      ? ` No answer to your last ${recentSilent.length} offers.`
      : "";
  const price = buys.firstFloor ? ` Has paid a 1st for ~${buys.firstFloor.value.toLocaleString("en-US")} pts.` : buys.trades.length ? " Never paid a 1st here." : "";
  const angle = `${lead}${caution}${price}`;

  const owners = talkTeam?.owners.length ? [...talkTeam.owners] : Object.values(talkTeam?.ownerNames ?? {});
  const reachable = input.reachable ? input.reachable(teamId) : dmPosts.length > 0 || (talkTeam?.ownerIds?.length ?? 0) > 0;
  return { teamId, name: map.name, owners, reachable, buys, withYou, needs, aim: { score, tone, reasons, askedAbout, fits, deals: deals.slice(0, MAX_AIM_DEALS), priceNote, angle } };
}

/** 1st, 2nd, 3rd, 4th, 11th, 21st. */
export function ordinal(n: number): string {
  const v = n % 100;
  const s = v >= 11 && v <= 13 ? "th" : n % 10 === 1 ? "st" : n % 10 === 2 ? "nd" : n % 10 === 3 ? "rd" : "th";
  return `${n}${s}`;
}

/** Every other team's report, best aim first (then by name). */
export function scoutingReports(input: ScoutingInput): Scouting {
  const trades = [...input.trades].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const reports = input.map
    .filter((t) => t.teamId !== input.myTeamId)
    .map((t) => report(t.teamId, input, trades))
    .filter((r): r is ScoutReport => !!r)
    .sort((a, b) => b.aim.score - a.aim.score || a.name.localeCompare(b.name));
  const notes: string[] = [];
  const named = new Set(input.map.map((t) => t.teamId));
  const unread = trades.filter((t) => {
    const teams = input.map.map((m) => ({ teamId: m.teamId, name: m.name }));
    const a = teamNamed(t.a.team, teams);
    const b = teamNamed(t.b.team, teams);
    return !a || !b || !named.has(a.teamId) || !named.has(b.teamId);
  });
  if (unread.length) notes.push(`${unread.length} feed trade${unread.length === 1 ? "" : "s"} named a team tonight's map does not have: left out.`);
  if (!input.talk?.posts) notes.push("No Slack talk read: their talks with you and their asks are missing.");
  if (!input.buyers) notes.push("No buyer screen tonight: payrolls, picks and deals are missing.");
  return { generatedAt: input.now.toISOString(), trades: trades.length, ...(trades[0] ? { tradesSince: trades[0].at } : {}), ...(input.talk?.since ? { talkSince: input.talk.since } : {}), reports, notes };
}

/** The most the scouting moves an idea's ranking score, per point of aim (the trade agent, `pickPitches`). */
export const SCOUT_WEIGHT = 0.25;
/** The aim's score is clamped to this either way before it moves a ranking. */
export const SCOUT_CLAMP = 2;

/** Each team's ranking nudge for the trade agent: its aim score, clamped, times `SCOUT_WEIGHT`. */
export function scoutingBonus(s: Pick<Scouting, "reports"> | undefined): Map<string, number> {
  return new Map((s?.reports ?? []).map((r) => [r.teamId, Math.max(-SCOUT_CLAMP, Math.min(SCOUT_CLAMP, r.aim.score)) * SCOUT_WEIGHT]));
}

/** The line a pitch's push carries about the team it goes to. */
export function scoutingLine(s: Pick<Scouting, "reports"> | undefined, teamId: string): string | undefined {
  const r = s?.reports.find((x) => x.teamId === teamId);
  return r ? `Scouting (${r.aim.tone}): ${r.aim.angle}` : undefined;
}

