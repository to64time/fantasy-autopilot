/**
 * Gwinnett's offseason autopilot: which of the plan's moves are due this morning (Kyle, Dec 11 2026: "Offseason
 * autopilot", each bid and the restructure placed on FODS only after his Approve; docs/BASEBALL-OFFSEASON-AUTOPILOT.md).
 * Pure: the plan (`leagues/baseball/offseason-moves.json`), FODS as the morning's reads showed it, and the ledger's rows
 * in; the moves to propose, the budget and why each target waits out. The worker records each proposal as a ledger row
 * on Kyle's to-do; nothing here decides for him.
 *
 * The bids, in the plan's order: a primary holds its place in the 2027 budget (its price, or its open bid's) until it is
 * lost (signed elsewhere, or outbid past the walk-away); a backup is proposed only into the room left. Kyle's Reject means
 * "not at this price" (his card of Dec 24 2026, audit U-07): the player stays on the list, holding his place, and is
 * asked again only at another price (`turnedDownAt`).
 * A bid opens at the plan's price, or a point over the high bid (the CBA's step) when that is higher, never over the
 * walk-away. A bid is proposed only when FODS's 2027 Total Payroll, the tenders not yet on it, every bid of Gwinnett's
 * already out (an open or approved row, a high bid FODS shows as Gwinnett's: on any target, wherever it sits in the
 * list, and on players outside the list), the places the targets ahead of it hold and itself stay under the tax line
 * plus the overage Kyle allowed (his card of Dec 10 2026: "Up to $20M over if needed"). Audit B-04.
 * The restructure is proposed once Kyle has picked it, while the team has one left and the contract allows it.
 *
 * When (the free-agent bid strategy, Kyle Dec 16 2026: "lets start all of these"; `fa-mlb bids`, docs/BASEBALL-FA-BIDS.md):
 * a target marked `open: "now"` is bid on as soon as he is in AAA's pool; one marked `open: "answer"` waits until another
 * team bids on him (then a point over, up to the walk-away) or until the plan's `lateFrom` day, whichever comes first.
 *
 * The rival bid watch (Kyle Dec 16 2026: "lets do all of them"; `mlb/bid-watch.ts`, docs/BASEBALL-BID-WATCH.md) runs this
 * again between the mornings while one of the targets is in a live auction, so an outbid comes back as a raise the same
 * day. An ask still waiting for Kyle's Approve that another team's bid has since passed is superseded (cancelled, with
 * the new raise in its place), never left to fail at the send. Against a division rival Kyle allowed it (`stretch`), a
 * raise may pass the walk-away by his share. When AAA's auctions close at one fixed time, an "answer" target nobody has
 * bid on opens before it (`closeAt`, `lastCallHours`), not after.
 */
import { aavForPoints, bidPoints, pointsToBeat } from "@fa/rules";
import { pacificDay } from "../nba/calendar";
import { calendarDay } from "./desk";

export interface OffseasonBidPlan {
  player: string;
  fodsId?: string;
  years: number;
  aav: number;
  walkAwayAav: number;
  role: "primary" | "backup";
  /**
   * When to bid (the bid strategy's call): "now" (the default) as soon as he is in AAA's pool; "answer" only once another
   * team has bid on him, or from the plan's `lateFrom` day if nobody has.
   */
  open?: "now" | "answer";
  why?: string;
}

export interface OffseasonRestructurePlan {
  decided: boolean;
  player: string;
  fodsId: string;
  fromYear: number;
  toYear: number;
  amount: number;
  /** The commissioner said an earlier restructure on the contract does not count. */
  allowAfterEarlier?: boolean;
  note?: string;
}

export interface OffseasonMovesPlan {
  leagueId: string;
  fodsLeagueId: string;
  team: { id: string; name: string };
  season: number;
  /**
   * The last Pacific day of the offseason (YYYY-MM-DD): the morning run stops after it (the CBA: restructures only in the
   * offseason; in-season free agency, from the first pitch of opening day, is one-year deals, the pickups' job).
   */
  activeUntil?: string;
  /** The Pacific day (YYYY-MM-DD) from which an "answer" target nobody has bid on is opened anyway. */
  lateFrom?: string;
  budget: { taxLine: number; overMax: number };
  bids: OffseasonBidPlan[];
  restructure?: OffseasonRestructurePlan;
  tenders: {
    season: number;
    tender: Array<{ player: string; expected: number }>;
    nonTender: string[];
    decline: string[];
    matchOrDecline: string[];
    /**
     * The Pacific day (YYYY-MM-DD) of the non-tender deadline for team control, when FODS's calendar does not show it
     * (the calendar's "Non-Tender Deadline for Team Control" wins).
     */
    deadline?: string;
    /** How many days before the deadline the reminder goes out while FODS still lists undecided players (default 3). */
    remindDays?: number;
  };
}

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The plan file, checked: a wrong number stops the run with what is wrong, never a guess. */
export function validateOffseasonMovesPlan(raw: unknown): OffseasonMovesPlan {
  const p = raw as Partial<OffseasonMovesPlan> | null;
  const bad = (m: string): never => {
    throw new Error(`leagues/baseball/offseason-moves.json: ${m}`);
  };
  if (!p || typeof p !== "object") bad("not an object");
  if (!p!.leagueId || !UUID.test(p!.fodsLeagueId ?? "") || !UUID.test(p!.team?.id ?? "") || !p!.team?.name) bad("leagueId, fodsLeagueId, team.id and team.name are needed");
  if (!Number.isInteger(p!.season)) bad("season must be a year");
  if (p!.activeUntil !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(p!.activeUntil)) bad("activeUntil must be a day, YYYY-MM-DD");
  if (p!.lateFrom !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(p!.lateFrom)) bad("lateFrom must be a day, YYYY-MM-DD");
  if (!isNum(p!.budget?.taxLine) || !isNum(p!.budget?.overMax) || p!.budget!.overMax < 0) bad("budget.taxLine and budget.overMax must be dollars");
  if (!Array.isArray(p!.bids)) bad("bids must be a list");
  const seen = new Set<string>();
  for (const b of p!.bids!) {
    if (!b.player) bad("every bid names a player");
    if (seen.has(nameKey(b.player))) bad(`${b.player} is listed twice`);
    seen.add(nameKey(b.player));
    if (!Number.isInteger(b.years) || b.years < 1 || b.years > 5) bad(`${b.player}: years must be 1-5 (FODS's form)`);
    if (!Number.isInteger(b.aav) || b.aav < 760_000) bad(`${b.player}: aav must be whole dollars, at least the minimum`);
    if (!Number.isInteger(b.walkAwayAav) || b.walkAwayAav < b.aav) bad(`${b.player}: walkAwayAav must be at least the opening aav`);
    if (b.role !== "primary" && b.role !== "backup") bad(`${b.player}: role is primary or backup`);
    if (b.fodsId !== undefined && !UUID.test(b.fodsId)) bad(`${b.player}: fodsId is not a FODS uuid`);
    if (b.open !== undefined && b.open !== "now" && b.open !== "answer") bad(`${b.player}: open is now or answer`);
  }
  const r = p!.restructure;
  if (r) {
    if (typeof r.decided !== "boolean" || !r.player || !UUID.test(r.fodsId ?? "")) bad("restructure needs decided, player and fodsId");
    if (!Number.isInteger(r.fromYear) || !Number.isInteger(r.toYear) || r.fromYear === r.toYear) bad("restructure.fromYear and toYear must be two different years");
    if (!Number.isInteger(r.amount) || r.amount <= 0 || r.amount % 10_000 !== 0) bad("restructure.amount must be dollars in $10,000 steps");
  }
  const t = p!.tenders;
  if (!t || !Array.isArray(t.tender) || !Array.isArray(t.nonTender) || !Array.isArray(t.decline) || !Array.isArray(t.matchOrDecline)) bad("tenders needs tender, nonTender, decline and matchOrDecline lists");
  for (const x of t!.tender) if (!x.player || !isNum(x.expected)) bad("each tender needs player and expected dollars");
  if (t!.deadline !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(t!.deadline)) bad("tenders.deadline must be a day, YYYY-MM-DD");
  if (t!.remindDays !== undefined && (!Number.isInteger(t!.remindDays) || t!.remindDays < 0)) bad("tenders.remindDays must be a whole number of days");
  return p as OffseasonMovesPlan;
}

/** Whether the plan's offseason is over on this Pacific day (YYYY-MM-DD). */
export function offseasonOver(plan: Pick<OffseasonMovesPlan, "activeUntil">, day: string): boolean {
  return plan.activeUntil !== undefined && day > plan.activeUntil;
}

/** A name as the plan and FODS compare it. */
export function nameKey(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\b(jr|sr|ii|iii|iv)\b\.?/g, "")
    .replace(/[^a-z]/g, "");
}

/** One bid target as the morning's reads found it on FODS. */
export interface MarketEntry {
  player: string;
  /** In the league's own free-agent pool or pending bids. */
  found: boolean;
  fodsId?: string;
  /** The fantasy team he is on: signed. */
  fantasyTeam?: string;
  /**
   * The high bid (exact from the Bid History when shown), with its terms and time when the history gave them; `exact:
   * false` when only the page's rounded header gave it (audit X-16: `pointsToBeat`).
   */
  high?: { team: string; points: number; exact?: boolean; years?: number; aav?: number; at?: string };
  /** When his auction ends (FODS's clock), when shown. */
  endsAt?: string;
  /**
   * The watch saw his auction leave the pending list: over, but the signing is not read yet (the morning's read of his
   * page says who has him). Never counted as lost on this alone.
   */
  ended?: boolean;
  /** The read failed: nothing is proposed for him today. */
  readError?: string;
}

/** A free-agent bid row of the ledger (any source: the pickups' bids count against the budget too). */
export interface LedgerBid {
  /** The ledger row's id (an ask that another bid has passed is superseded by it). */
  id?: string;
  player: string;
  status: string;
  aav: number;
  years: number;
  points: number;
  source?: string;
  /** Kyle cancelled it (turned it down): "not at this price" (Dec 24 2026, audit U-07). */
  byKyle?: boolean;
  /** The reason a failed row gave (an outbid shows the points a raise needs). */
  note?: string;
  /** The end of his auction when the ask was made: its Approve ran out with it (audit U-07). */
  endsAt?: string;
  updatedAt: Date;
}

export interface OffseasonState {
  now: Date;
  /** FODS's Total Payroll for the plan's season (Gwinnett's roster page); undefined when not read. */
  payroll?: number;
  /** Gwinnett's players' contracts (name → year → dollars or FODS's word), for the tenders and the restructure. */
  contracts: Record<string, Record<string, number | string | null>>;
  /** The roster page's "Restructures n/max" as how many are left. */
  restructuresLeft?: number;
  /** The ledger's restructure rows this season. */
  restructureRows: Array<{ status: string; player: string; updatedAt?: Date }>;
  market: MarketEntry[];
  bids: LedgerBid[];
  /** The team-control page's words (the desk's read), when read. */
  teamControlText?: string;
  /** The players FODS's team-control page lists (its table), when read: the TC players still to tender or non-tender. */
  teamControlPlayers?: string[];
  /** The non-tender deadline from FODS's calendar (YYYY-MM-DD, Pacific), when the desk read it. */
  tenderDeadline?: string;
  /**
   * Walk-aways Kyle allowed past against one rival (the bid watch's `stretch`, by `nameKey` of the player): used only
   * while that rival holds the high bid on him.
   */
  stretch?: Record<string, { rival: string; aav: number; why: string }>;
  /** AAA's auctions close at one fixed time (the bid watch's reading of FODS's clock): an "answer" target opens before it. */
  closeAt?: string;
  /** How long before `closeAt` an "answer" target nobody has bid on is opened. */
  lastCallHours?: number;
}

export interface ProposedBid {
  player: string;
  fodsId: string;
  years: number;
  aav: number;
  points: number;
  maxAav: number;
  kind: "open" | "raise";
  why: string;
  payrollAfter: number;
  /** The bid it answers. */
  vs?: { team: string; points: number };
  /** Past the plan's walk-away against this rival, as Kyle allowed (`state.stretch`). */
  stretch?: { rival: string; walkAwayAav: number };
  /** When his auction ends, when FODS shows it and it is ahead: the ask's Approve runs out no later (audit U-07). */
  endsAt?: string;
}

export interface ProposedRestructure {
  player: string;
  fodsId: string;
  fromYear: number;
  toYear: number;
  amount: number;
  allowAfterEarlier: boolean;
  why: string;
  payrollAfter?: number;
}

export interface OffseasonMovesOutcome {
  season: number;
  ceiling: number;
  payroll: { fods?: number; tenders: number; held: number; after?: number };
  bids: ProposedBid[];
  restructure?: ProposedRestructure;
  /** Each target with nothing proposed today, and why (on the site and in the snapshot). */
  waiting: Array<{ player: string; why: string; holds: number }>;
  /** Asks still waiting for Kyle's Approve that can no longer win (another team's bid passed them, or he signed): cancel them. */
  supersede: Array<{ id: string; player: string; why: string }>;
  tenders: TenderNotice;
}

/** The tenders as FODS shows them this morning, for Kyle's push (he sends them on FODS's Team Control page himself). */
export interface TenderNotice {
  /** FODS's team-control page shows the season's TC salary and lists his players: the window is really open. */
  open: boolean;
  /** The page lists players of his (the Dec 12 2026 rollover did this before the TC salary was set). */
  listed: boolean;
  /** The season's TC salary as the page shows it. */
  salary?: number;
  /** The non-tender deadline (FODS's calendar, else the plan's), YYYY-MM-DD. */
  deadline?: string;
  /** The reminder is due: within `remindDays` of the deadline, the deadline not passed, and players still on the page. */
  remind: boolean;
  /** The plan's team-control calls FODS still lists (undecided on FODS), in the plan's words. */
  pending: string[];
  text: string;
  lines: string[];
}

const OPEN = new Set(["proposed", "awaiting_approval", "alerted", "submitted"]);
/** Open asks a newer one may replace: not yet approved (an approved one is read first at the send and fails clean). */
const REPLACEABLE = new Set(["proposed", "awaiting_approval"]);
const money = (n: number) => `$${(n / 1e6).toFixed(2)}M`;
/** A time for Kyle, in Pacific time ("Mon, Jan 4, 11:59 PM PT"). */
export const ptTime = (iso: string) => `${new Date(iso).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/Los_Angeles" })} PT`;
/**
 * What Reject on a bid means, said on the ask (audit U-07): Kyle's card of Dec 24 2026, "Not at this price" ("The
 * player stays on the list, and I ask again only if the price changes").
 */
export const REJECT_MEANS = "Reject means not at this price: he stays on the list, and you are asked again only if the price changes";

/**
 * The ask Kyle turned down at this price, if any (audit U-07, his card of Dec 24 2026): the same years and the same AAV
 * as the ask shows it (to the $10,000 of `$14.74M`). A price that differs in either is a new price and is asked.
 */
export function turnedDownAt(rows: readonly LedgerBid[], years: number, aav: number): LedgerBid | undefined {
  return rows.find((r) => r.status === "cancelled" && r.byKyle && r.years === years && money(r.aav) === money(aav));
}
/**
 * A bid's whole commitment, every year at its AAV (audit D-28): "$10.15M in all". Shown beside the AAV wherever a bid
 * asks for Kyle's Approve, since the walk-away prices 2027 at his worth to Gwinnett and the later years at his league
 * value, so a long deal's total can sit well above the 2027 worth the reason names.
 */
export const commitmentText = (years: number, aav: number) => `${money(years * aav)} in all`;
/** An approval Kyle let lapse is asked again after this long. */
const EXPIRED_QUIET_MS = 2 * 86_400_000;
/** A failed send (not an outbid) is tried again after this long. */
const FAILED_QUIET_MS = 86_400_000;

/**
 * The tender list in Kyle's words, and whether FODS's team-control page shows the window open. Open means FODS shows
 * the season's TC salary ("2027 TC salary: $780,000"): on Dec 12 2026 its rollover listed his TC players while the
 * page still said the commissioner had not set it, and the once-a-season push spent on that morning kept the real
 * opening (Dec 30) quiet. The calls are split by what FODS holds: a player in a TC year is on the Team Control page
 * (tender = Accept, non-tender); a player in an arbitration year is not, and is accepted or declined when his real-life
 * figure comes in (the CBA's Arbitration). The reminder goes out `remindDays` before the deadline while the page still
 * lists players the plan has a call on.
 */
export function tenderNotice(plan: OffseasonMovesPlan, text: string | undefined, opts: { day?: string; players?: string[]; contracts?: OffseasonState["contracts"]; deadline?: string } = {}): TenderNotice {
  const t = plan.tenders;
  const season = String(t.season);
  const words = (text ?? "").toLowerCase();
  const onPage = opts.players ? new Set(opts.players.map(nameKey)) : undefined;
  const all = [...t.tender.map((x) => x.player), ...t.nonTender, ...t.decline, ...t.matchOrDecline];
  const listed = onPage ? onPage.size > 0 : !!text && all.some((n) => words.includes(n.toLowerCase()));
  const m = (text ?? "").match(new RegExp(`${season}\\s+TC salary:?\\s*\\$\\s*([\\d,]+)`, "i"));
  const salary = m ? Number(m[1]!.replace(/,/g, "")) : undefined;
  const open = listed && isNum(salary) && salary > 0;
  // A player in an arbitration year (ARB1-3 on FODS) is decided when his real-life figure comes in, off the Team
  // Control page. Any other call is a Team Control one: still to make while the page lists him, made once it does not.
  const word = (n: string) => {
    const w = opts.contracts?.[nameKey(n)]?.[season];
    return typeof w === "string" ? w.toUpperCase() : undefined;
  };
  const isArb = (n: string) => /^ARB/.test(word(n) ?? "");
  const stillOn = (n: string) => !onPage || onPage.has(nameKey(n));
  const tc = [...t.tender.map((x) => x.player), ...t.nonTender].filter((n) => !isArb(n));
  const tender = t.tender.map((x) => x.player).filter((n) => !isArb(n) && stillOn(n));
  const nonTender = t.nonTender.filter((n) => !isArb(n) && stillOn(n));
  const done = onPage && open ? tc.filter((n) => !onPage.has(nameKey(n))) : [];
  const accept = t.tender.map((x) => x.player).filter(isArb);
  const known = new Set(all.map(nameKey));
  const unplanned = (opts.players ?? []).filter((n) => !known.has(nameKey(n)));
  const pending = open ? [...tender, ...nonTender] : [];
  const deadline = opts.deadline ?? t.deadline;
  const remindDays = t.remindDays ?? 3;
  const day = opts.day;
  const remind = open && !!deadline && !!day && day <= deadline && daysUntil(day, deadline) <= remindDays && (pending.length > 0 || unplanned.length > 0);
  const lines = [
    `Tender (${tender.length}): ${tender.join(", ")}`,
    `Non-tender (${nonTender.length}): ${nonTender.join(", ")}`,
    ...(unplanned.length ? [`On FODS's Team Control page but not in the plan, your call (${unplanned.length}): ${unplanned.join(", ")}`] : []),
    ...(done.length ? [`Already off FODS's Team Control page (${done.length}): ${done.join(", ")}`] : []),
    ...(accept.length ? [`Accept arbitration when the real-life figure comes in, not on the Team Control page (${accept.length}): ${accept.join(", ")}`] : []),
    `Decline arbitration (${t.decline.length}): ${t.decline.join(", ")}`,
    `Match his real-life deal or decline (${t.matchOrDecline.length}): ${t.matchOrDecline.join(", ")}`,
  ];
  return { open, listed, ...(isNum(salary) ? { salary } : {}), ...(deadline ? { deadline } : {}), remind, pending, text: (text ?? "").slice(0, 300), lines };
}

/** "2027-01-12" → "Tue Jan 12". */
function dayLabel(day: string): string {
  const d = new Date(`${day}T12:00:00Z`);
  return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getUTCDay()]} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()]} ${d.getUTCDate()}`;
}

/**
 * Kyle's push for the tenders: `open` the morning FODS opens the window (the whole list, split as FODS holds it),
 * `remind` a few days before the deadline with the calls FODS still lists. He sends them on FODS's Team Control page
 * himself (Accept or Non-tender); the system has not seen that form's answer yet.
 */
export function tenderPush(t: TenderNotice, kind: "open" | "remind"): { title: string; body: string } {
  const due = t.deadline ? `, deadline ${dayLabel(t.deadline)}` : "";
  const salary = t.salary !== undefined ? ` (TC salary $${t.salary.toLocaleString("en-US")})` : "";
  const how = "Send them on FODS's Team Control page yourself: Accept for a tender, Non-tender for the rest. The arbitration calls are not on that page.";
  if (kind === "open") return { title: `Gwinnett: tenders are open on FODS${salary}${due}`, body: `${t.lines.join("\n")}\n${how}` };
  const n = t.pending.length;
  const still = t.lines.filter((l) => /^(Tender|Non-tender|On FODS's Team Control page)/.test(l) && !/\(0\):/.test(l));
  return { title: `Gwinnett: ${n} tender ${n === 1 ? "call" : "calls"} still open on FODS${due}`, body: `FODS still lists them on the Team Control page:\n${still.join("\n")}\n${how}` };
}

/** Whole days from one Pacific day (YYYY-MM-DD) to another. */
function daysUntil(fromDay: string, toDay: string): number {
  return Math.round((Date.parse(`${toDay}T12:00:00Z`) - Date.parse(`${fromDay}T12:00:00Z`)) / 86_400_000);
}

/** The non-tender deadline on FODS's calendar for the season (the desk's read), YYYY-MM-DD. */
export function tenderDeadlineFrom(calendars: ReadonlyArray<{ year?: number; dates: ReadonlyArray<{ date: string; event: string }> }> | undefined, season: number): string | undefined {
  for (const c of calendars ?? []) {
    if (c.year !== season) continue;
    const row = c.dates.find((d) => /non-?tender deadline/i.test(d.event));
    const day = row ? calendarDay(row.date, c.year) : undefined;
    if (day) return day;
  }
  return undefined;
}

/**
 * A confirmed bid on a player outside the plan's list (a pickup's) counts against the budget for this long: its auction
 * ends 48 hours after the last legal bid (CBA), and nothing reads his page to see how it ended. After that he is either
 * on FODS's payroll already or lost. A bookkeeping window, not one of Kyle's numbers.
 */
export const OTHER_BID_OUT_MS = 14 * 86_400_000;

/** The tenders FODS does not carry as dollars yet (a "TC" or "ARB" year): the plan's expected salaries, summed. */
export function tendersNotOnPayroll(plan: Pick<OffseasonMovesPlan, "season" | "tenders">, contracts: OffseasonState["contracts"]): number {
  const season = String(plan.season);
  return plan.tenders.tender.reduce((t, x) => (isNum(contracts[nameKey(x.player)]?.[season]) ? t : t + x.expected), 0);
}

/**
 * Every bid of Gwinnett's that is out, by player key, in dollars a year (audit B-04): an open or approved ledger row,
 * a high bid FODS shows as Gwinnett's, a confirmed bid FODS does not show as beaten. The targets of the plan by the
 * morning's market read; players outside the plan by the ledger alone (the pickups' bids). Whatever their order.
 */
/**
 * What a target Gwinnett won costs a year until FODS's roster page carries his salary: his confirmed bid's AAV, else
 * (a bid made by hand on FODS) the plan's price.
 */
function wonAav(rows: readonly LedgerBid[], planAav: number): number {
  return rows.find((r) => r.status === "confirmed")?.aav ?? planAav;
}

export function bidsOut(plan: Pick<OffseasonMovesPlan, "bids" | "team" | "season">, state: Pick<OffseasonState, "now" | "bids" | "market" | "contracts">): Map<string, number> {
  const out = new Map<string, number>();
  const now = state.now.getTime();
  const season = String(plan.season);
  const newestFirst = (key: string) => state.bids.filter((r) => nameKey(r.player) === key).sort((x, y) => y.updatedAt.getTime() - x.updatedAt.getTime());
  // On Gwinnett's roster page with a salary for the season: his contract is inside FODS's payroll already.
  const signed = (key: string) => isNum(state.contracts[key]?.[season]);
  const planned = new Set<string>();
  for (const b of plan.bids) {
    const key = nameKey(b.player);
    planned.add(key);
    const rows = newestFirst(key);
    const last = rows[0];
    const m = state.market.find((x) => nameKey(x.player) === key);
    // On Gwinnett's roster page with his salary: his contract is on FODS's payroll (audit D-05). Signed with anyone
    // else: the bid is over.
    if (signed(key)) continue;
    if (m?.fantasyTeam) {
      // His page shows Gwinnett, but the desk read's roster (and so its Total Payroll) is from before he signed (audit
      // Dec 27 2026, BUG-001): his price counts here until a desk read lists him with a salary.
      if (nameKey(m.fantasyTeam) === nameKey(plan.team.name)) out.set(key, wonAav(rows, b.aav));
      continue;
    }
    if (last && OPEN.has(last.status)) {
      out.set(key, last.aav);
      continue;
    }
    // A Reject is "not at this price" (audit U-07): it holds nothing, and a bid of his that is out still counts below.
    const confirmed = rows.find((r) => r.status === "confirmed");
    const mineHigh = !!m?.high && nameKey(m.high.team) === nameKey(plan.team.name);
    if (mineHigh) out.set(key, confirmed?.aav ?? b.aav);
    else if (!confirmed || signed(key)) continue;
    // A confirmed bid counts until FODS shows another team over it (a failed read shows nothing). With no read of
    // him at all (the morning's market is not on hand: a send, the season's pickups) it counts while it is recent.
    else if (m ? !(m.found && !m.readError && m.high) : now - confirmed.updatedAt.getTime() < OTHER_BID_OUT_MS) out.set(key, confirmed.aav);
  }
  for (const key of new Set(state.bids.map((r) => nameKey(r.player)))) {
    if (planned.has(key) || !key) continue;
    const last = newestFirst(key)[0]!;
    if (OPEN.has(last.status)) out.set(key, last.aav);
    // Confirmed and not yet on Gwinnett's roster page with a salary: still an auction, for a while.
    else if (last.status === "confirmed" && !signed(key) && now - last.updatedAt.getTime() < OTHER_BID_OUT_MS) out.set(key, last.aav);
  }
  return out;
}

/**
 * The ceiling check for one bid about to be made or sent (audits B-04, S-04): FODS's Total Payroll, the tenders not on
 * it, every other bid of Gwinnett's that is out, and this bid. `payroll` undefined: not read, so no answer.
 */
export function payrollWithBid(
  plan: Pick<OffseasonMovesPlan, "bids" | "team" | "season" | "tenders" | "budget">,
  state: Pick<OffseasonState, "now" | "bids" | "market" | "contracts"> & { payroll?: number },
  bid: { player: string; aav: number },
): { after: number; ceiling: number; over: boolean; out: number } | undefined {
  if (state.payroll === undefined || !Number.isFinite(state.payroll) || state.payroll <= 0) return undefined;
  const ceiling = plan.budget.taxLine + plan.budget.overMax;
  const mine = nameKey(bid.player);
  let out = 0;
  for (const [key, aav] of bidsOut(plan, state)) if (key !== mine) out += aav;
  const after = state.payroll + tendersNotOnPayroll(plan, state.contracts) + out + bid.aav;
  return { after, ceiling, over: after > ceiling, out };
}

export function planOffseasonMoves(plan: OffseasonMovesPlan, state: OffseasonState): OffseasonMovesOutcome {
  const now = state.now.getTime();
  const day = pacificDay(state.now);
  // Only while the close is still ahead (audit D-15): a close already past opens nothing.
  const lastCall = state.closeAt !== undefined && Number.isFinite(Date.parse(state.closeAt)) && now < Date.parse(state.closeAt) && now >= Date.parse(state.closeAt) - (state.lastCallHours ?? 36) * 3_600_000;
  const late = (plan.lateFrom !== undefined && day >= plan.lateFrom) || lastCall;
  const ceiling = plan.budget.taxLine + plan.budget.overMax;
  const contractOf = (name: string) => state.contracts[nameKey(name)];
  // Tenders FODS does not carry as dollars yet (a "TC" or "ARB" year): the plan's expected salary.
  const tenders = tendersNotOnPayroll(plan, state.contracts);
  const base = state.payroll !== undefined ? state.payroll + tenders : undefined;
  const out: OffseasonMovesOutcome = { season: plan.season, ceiling, payroll: { ...(state.payroll !== undefined ? { fods: state.payroll } : {}), tenders, held: 0 }, bids: [], waiting: [], tenders: tenderNotice(plan, state.teamControlText, { day, contracts: state.contracts, ...(state.teamControlPlayers ? { players: state.teamControlPlayers } : {}), ...(state.tenderDeadline ? { deadline: state.tenderDeadline } : {}) }), supersede: [] };

  // Every bid already out, on any target and on players outside the list, counts whatever the order (audit B-04).
  const outBids = bidsOut(plan, state);
  let allOut = 0;
  for (const aav of outBids.values()) allOut += aav;
  // Bids, in the plan's order. `held` is what the targets ahead hold in the budget beyond the bids already out: a
  // primary's place, a bid proposed in this run.
  let held = 0;
  // Primaries lost so far (signed elsewhere, let go past the walk-away): the k-th backup needs k of them. One Kyle turned
  // down at a price is not lost: he stays on the list (audit U-07).
  let lost = 0;
  let backups = 0;
  for (const b of plan.bids) {
    const key = nameKey(b.player);
    const rows = state.bids.filter((r) => nameKey(r.player) === key).sort((x, y) => y.updatedAt.getTime() - x.updatedAt.getTime());
    const last = rows[0];
    const m = state.market.find((x) => nameKey(x.player) === key);
    const own = outBids.get(key) ?? 0;
    const wait = (why: string, holds: number) => {
      out.waiting.push({ player: b.player, why, holds: own || holds });
      // A bid that is out is in `allOut` already.
      if (!own) held += holds;
    };
    const gone = (why: string) => {
      if (b.role === "primary") lost++;
      wait(why, 0);
    };
    if (b.role === "backup") backups++;
    if (b.role === "backup" && !rows.length && backups > lost) {
      wait(`a backup: asked only when ${backups === 1 ? "a signing" : `${backups} signings`} above ${backups === 1 ? "is" : "are"} lost`, 0);
      continue;
    }
    const replaceable = last && REPLACEABLE.has(last.status) && last.id ? last : undefined;
    // On Gwinnett's roster page with a salary for the season: won, his contract is on FODS's payroll (audit D-05).
    const signedHere = isNum(contractOf(b.player)?.[String(plan.season)]);
    if (m?.fantasyTeam || signedHere) {
      // Signed: with Gwinnett, his contract is on FODS's payroll already once the roster page carries his salary, and
      // held here until then (audit BUG-001; `bidsOut` counts it); with anyone else, he is gone.
      if (signedHere) wait(`signed with ${plan.team.name}`, 0);
      else if (nameKey(m!.fantasyTeam!) === nameKey(plan.team.name)) wait(`signed with ${plan.team.name}; held at ${money(own || wonAav(rows, b.aav))} a year until FODS's roster page carries his salary`, wonAav(rows, b.aav));
      else {
        if (replaceable) out.supersede.push({ id: replaceable.id!, player: b.player, why: `${m!.fantasyTeam} signed him: the ask is moot` });
        gone(`signed with ${m!.fantasyTeam}: lost`);
      }
      continue;
    }
    if (m?.ended && !m.readError) {
      // The watch saw his auction close; the morning's read of his page says who signed him. Never lost on this alone.
      const mine = m.high && nameKey(m.high.team) === nameKey(plan.team.name);
      if (replaceable && !mine) out.supersede.push({ id: replaceable.id!, player: b.player, why: `his auction closed${m.high ? ` with ${m.high.team} high at ${m.high.points.toFixed(2)} points` : ""}: the ask is moot` });
      const confirmedRow = rows.find((r) => r.status === "confirmed");
      wait(`his auction has closed${m.high ? ` (${m.high.team} high at ${m.high.points.toFixed(2)} points)` : ""}; the morning's read of his page confirms who signed him`, mine ? (confirmedRow?.aav ?? b.aav) : 0);
      continue;
    }
    // An ask still waiting for Kyle's tap that another team's bid has passed since: it could only fail at the send, so a
    // new one (a point over the new high, if the walk-away allows) replaces it.
    const passed =
      replaceable && m?.found && !m.readError && m.high && nameKey(m.high.team) !== nameKey(plan.team.name) && replaceable.points < pointsToBeat(m.high) - 0.005;
    if (passed) out.supersede.push({ id: replaceable!.id!, player: b.player, why: `${m!.high!.team} bid ${m!.high!.points.toFixed(2)} points since: your ${replaceable!.years}y ${money(replaceable!.aav)} (${replaceable!.points.toFixed(2)}) can no longer win` });
    else if (last && OPEN.has(last.status)) {
      wait(last.status === "submitted" ? `your Approve is in: ${money(last.aav)} x ${last.years} is being sent` : `waiting on your Approve: ${last.years}y ${money(last.aav)} (${last.points.toFixed(1)} points)`, last.aav);
      continue;
    }
    if (m?.readError) {
      wait(`FODS could not be read for him today (${m.readError.slice(0, 80)})`, b.role === "primary" ? b.aav : 0);
      continue;
    }
    if (!m?.found) {
      wait("not a free agent in AAA on FODS yet", b.role === "primary" ? b.aav : 0);
      continue;
    }
    const mineHigh = m.high && nameKey(m.high.team) === nameKey(plan.team.name);
    const confirmed = rows.find((r) => r.status === "confirmed");
    if (mineHigh) {
      const aav = confirmed?.aav ?? b.aav;
      wait(`${plan.team.name} holds the high bid (${m.high!.points.toFixed(2)} points)`, aav);
      continue;
    }
    if (confirmed && !m.high) {
      // His page shows no bid at all after one of Kyle's was confirmed: never a second bid on a guess.
      wait(`your bid (${confirmed.years}y ${money(confirmed.aav)}) was confirmed, but FODS shows no bid on him now: check his page`, confirmed.aav);
      continue;
    }
    // An ask whose Approve ran out with his auction's end (audit U-07) did not lapse on Kyle: if the auction goes on (a
    // bid moved its end), it is asked again now.
    const endedWithAuction = !!last?.endsAt && Date.parse(last.endsAt) <= last.updatedAt.getTime() + 60_000;
    if (last?.status === "expired" && !endedWithAuction && now - last.updatedAt.getTime() < EXPIRED_QUIET_MS) {
      wait("the last ask lapsed without your tap: asked again in two days", b.role === "primary" ? b.aav : 0);
      continue;
    }
    if (last?.status === "failed" && !/outbid|holds [\d.]+ points/.test(last.note ?? "") && now - last.updatedAt.getTime() < FAILED_QUIET_MS) {
      wait(`the last send failed (${(last.note ?? "").slice(0, 80)}): tried again tomorrow`, b.role === "primary" ? b.aav : 0);
      continue;
    }
    if (b.open === "answer" && !m.high && !confirmed && !late) {
      // The bid strategy's call: rivals that sign one of his kind first fill their own holes and bid less for him.
      const opens = [plan.lateFrom ? `from ${plan.lateFrom}` : "", state.closeAt ? `${state.lastCallHours ?? 36} hours before AAA's close` : ""].filter(Boolean).join(" or ");
      wait(`waiting for another team to bid first: answered a point over it, up to ${b.years}y ${money(b.walkAwayAav)}${opens ? `; opened ${opens} if nobody bids` : ""}`, b.role === "primary" ? b.aav : 0);
      continue;
    }
    const planPoints = bidPoints(b.years, b.aav);
    const needed = m.high ? pointsToBeat(m.high) : planPoints;
    const aav = planPoints >= needed ? b.aav : aavForPoints(b.years, needed);
    // Kyle's allowance past the walk-away, against the one rival it names and only while that rival is the high bidder.
    const st = state.stretch?.[key];
    const stretched = st && m.high && nameKey(m.high.team) === nameKey(st.rival) && st.aav > b.walkAwayAav ? st : undefined;
    const walk = stretched ? stretched.aav : b.walkAwayAav;
    if (aav > walk) {
      gone(`${m.high!.team} is at ${m.high!.points.toFixed(2)} points; beating it takes ${b.years}y ${money(aav)}, over your walk-away ${money(b.walkAwayAav)}${stretched ? ` and the ${money(stretched.aav)} you allowed against ${stretched.rival}` : ""}: let go`);
      continue;
    }
    // Kyle's Reject is "not at this price" (his card of Dec 24 2026, audit U-07): the same years and AAV are not asked
    // again; a new high bid, the walk-away or a changed plan moves the price, and then he is.
    const declined = turnedDownAt(rows, b.years, aav);
    if (declined) {
      wait(`you turned down ${b.years}y ${money(aav)} (${ptTime(declined.updatedAt.toISOString())}): asked again only if the price changes`, b.role === "primary" ? aav : 0);
      continue;
    }
    if (base === undefined) {
      wait("Gwinnett's 2027 payroll was not read today: no bid without the budget check", b.role === "primary" ? aav : 0);
      continue;
    }
    // His own bid that is out (none can be, this far down) is replaced by this one, never added to it.
    const after = base + allOut - own + held + aav;
    if (after > ceiling) {
      wait(`${money(aav)} would take 2027 payroll to ${money(after)}, over the ${money(ceiling)} ceiling`, 0);
      continue;
    }
    const kind: ProposedBid["kind"] = confirmed || rows.some((r) => r.status === "failed" && /outbid|holds [\d.]+ points/.test(r.note ?? "")) ? "raise" : "open";
    const points = bidPoints(b.years, aav);
    const terms = m.high?.years && m.high.aav ? ` (${m.high.years}y ${money(m.high.aav)})` : "";
    const over = m.high
      ? m.high.exact === false
        ? `${m.high.team} holds about ${m.high.points.toFixed(0)} points (FODS's rounded figure; his Bid History did not read)${terms}; this is a point over the next whole number`
        : `${m.high.team} holds ${m.high.points.toFixed(2)} points${terms}; this is a point over`
      : b.open === "answer"
        ? lastCall && !(plan.lateFrom !== undefined && day >= plan.lateFrom)
          ? `no bid on him yet, and AAA's auctions close within ${state.lastCallHours ?? 36} hours: opened at the plan's price`
          : `no bid on him yet, and ${plan.lateFrom} has come: opened at the plan's price`
        : "no bid on him yet";
    const past = stretched && aav > b.walkAwayAav ? stretched : undefined;
    out.bids.push({
      player: b.player,
      fodsId: m.fodsId!,
      years: b.years,
      aav,
      points,
      maxAav: walk,
      kind,
      why: `${b.why ?? b.role}. ${over}. Walk-away ${b.years}y ${money(b.walkAwayAav)} (${commitmentText(b.years, b.walkAwayAav)})${past ? `; this is ${money(aav - b.walkAwayAav)} past it, inside the ${money(past.aav)} you allowed against ${past.rival} (${past.why})` : ""}; 2027 payroll after ${money(after)} of ${money(ceiling)}`,
      payrollAfter: after,
      ...(m.high ? { vs: { team: m.high.team, points: m.high.points } } : {}),
      ...(past ? { stretch: { rival: past.rival, walkAwayAav: b.walkAwayAav } } : {}),
      ...(m.endsAt && Date.parse(m.endsAt) > now ? { endsAt: m.endsAt } : {}),
    });
    held += aav;
  }
  out.payroll.held = allOut + held;
  if (base !== undefined) out.payroll.after = base + allOut + held;

  // The restructure: once Kyle picked it, while one is left and the contract allows it.
  const r = plan.restructure;
  if (r) {
    const rows = state.restructureRows.filter((x) => OPEN.has(x.status) || x.status === "confirmed");
    const c = contractOf(r.player);
    const from = c?.[String(r.fromYear)];
    const earlier = Object.entries(c ?? {}).filter(([, v]) => isNum(v) && v < 0);
    const skip = (why: string) => out.waiting.push({ player: `${r.player} (restructure)`, why, holds: 0 });
    if (!r.decided) skip("waiting on your pick of the contract to restructure");
    else if (rows.length) skip(rows.some((x) => x.status === "confirmed") ? "done this offseason" : "waiting on your Approve");
    else if (state.restructureRows.some((x) => x.status === "expired" && x.updatedAt && now - x.updatedAt.getTime() < EXPIRED_QUIET_MS)) skip("the last ask lapsed without your tap: asked again in two days");
    else if (state.restructuresLeft === undefined) skip("the roster page's restructure count was not read today");
    else if (state.restructuresLeft <= 0) skip("the team's restructure is used this season");
    else if (!c) skip(`${r.player} is not on Gwinnett's roster page`);
    else if (!isNum(from) || from <= 0) skip(`${r.player} has no ${r.fromYear} salary on FODS`);
    else if (r.amount > from / 2) skip(`${money(r.amount)} is over half his ${r.fromYear} salary (${money(from)})`);
    else if (earlier.length && !r.allowAfterEarlier) skip(`his contract shows ${earlier.map(([y, v]) => `${money(v as number)} in ${y}`).join(", ")}, an earlier restructure; the CBA allows one per contract`);
    else
      out.restructure = {
        player: r.player,
        fodsId: r.fodsId,
        fromYear: r.fromYear,
        toYear: r.toYear,
        amount: r.amount,
        allowAfterEarlier: !!r.allowAfterEarlier,
        why: `Moves ${money(r.amount)} of ${r.player}'s ${r.fromYear} salary (${money(from)}) to ${r.toYear}: ${money(r.amount)} more ${r.fromYear} room for the bids. The team's one restructure this season; the contract's only one (CBA)`,
        ...(base !== undefined && r.fromYear === plan.season ? { payrollAfter: base - r.amount } : {}),
      };
  }
  return out;
}

/** The morning's push: what waits for Kyle's Approve, in a few lines; undefined when nothing does. */
export function offseasonMovesPush(o: OffseasonMovesOutcome): { title: string; body: string } | undefined {
  const lines = [
    ...o.bids.map((b) => `• ${b.kind === "raise" ? "Raise" : "Bid"}: ${b.player} ${b.years}y ${money(b.aav)}, ${commitmentText(b.years, b.aav)} (${b.points.toFixed(1)} pts${b.vs ? `, over ${b.vs.team} at ${b.vs.points.toFixed(1)}` : ""}; walk-away ${money(b.maxAav)}, ${commitmentText(b.years, b.maxAav)}${b.stretch ? ", stretched" : ""})${b.endsAt ? `, auction ends ${ptTime(b.endsAt)}` : ""}`),
    ...(o.restructure ? [`• Restructure: ${o.restructure.player} ${money(o.restructure.amount)} from ${o.restructure.fromYear} to ${o.restructure.toYear}`] : []),
  ];
  if (!lines.length) return undefined;
  const n = lines.length;
  return {
    title: `Gwinnett: ${n} offseason move${n > 1 ? "s" : ""} for your Approve`,
    body: `${lines.slice(0, 5).join("\n")}${n > 5 ? `\n…and ${n - 5} more` : ""}\nEach goes on FODS only after your Approve.${o.payroll.after !== undefined ? ` 2027 payroll with them: ${money(o.payroll.after)} of ${money(o.ceiling)}.` : ""}${o.bids.length ? ` ${REJECT_MEANS.replace(/^Reject /, "Reject on a bid ")}.` : ""}`,
  };
}
