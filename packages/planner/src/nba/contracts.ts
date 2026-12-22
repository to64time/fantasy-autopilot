/**
 * The contracts board (Contracts & Development, docs/HAWKS-FRONT-OFFICE.md; Kyle's choices of Oct 28 2026 and every
 * rule's source in docs/CONTRACTS-BOARD.md). Pure: the worker hands it FODS's contracts, the players' values by season
 * (this season's pace, then the dynasty curve) and the league's numbers, and saves what it returns as the
 * `hawks-contracts` snapshot; the site's Cap tab draws it. Nothing here is a move: every extension, option, QO,
 * renouncement and trade is Kyle's to make and post on WordPress.
 * - Each contract's **type** is read from FODS's colours (a QO year with the CBA's 2nd-round salaries = 2nd round, any
 *   other QO = 1st-round rookie scale, no QO = standard) and its **decisions** follow the CBA (Pg. 8, 11).
 * - A **keeper** is projected at or above the league's **starter line** in the compete season (Kyle: 2029-30): the
 *   value of the 180th-best player that season (6 starters × 30 teams), from the nightly league map.
 * - The **going rate** (Kyle: the league's): a least-squares line of this season's salary on this season's value over
 *   every standard contract in the league with a value (FODS's Rosters page + the league map); none below 30 contracts.
 * - The **call**: keeper; extend (a keeper in his final season); sell by the deadline (Kyle's default for an expiring
 *   vet below the line); sell-high (below the line, under contract past this season); develop (a rookie deal below the
 *   line). Rules, not fits: stated on the page.
 */
import { type Cap, capSheet } from "@fa/rules";
import type { HawksCalendar } from "./calendar";
import type { NbaContractNote } from "./contract-news";
import { daysUntil } from "./calendar";
import { nbaNameKey } from "./league";
import type { ResignQuote } from "./resign";

export type ContractKind = "standard" | "rookie-scale" | "second-round" | "two-way";
export type BoardCall = "keeper" | "extend" | "sell-by-deadline" | "let-expire" | "sell-high" | "develop" | "two-way" | "unknown";
export type ExpiringDefault = "sell" | "expire" | "none";

export const CALL_LABEL: Record<BoardCall, string> = {
  keeper: "Keeper",
  extend: "Extend",
  "sell-by-deadline": "Sell by the deadline",
  "let-expire": "Let expire",
  "sell-high": "Sell-high",
  develop: "Develop",
  "two-way": "Two-way",
  unknown: "No call",
};

/** One season of a contract as FODS shows it ("2026-27", dollars, FODS's colour). */
export interface BoardYear {
  season: string;
  salary: number | null;
  kind?: string;
}

/** A contract as FODS's My Team or Rosters page lists it (structurally `@fa/connector-fods` FodsContract). */
export interface BoardContractInput {
  id: string;
  name: string;
  unit: string;
  position?: string;
  nbaTeam?: string;
  tags?: string[];
  years: BoardYear[];
}

/** A player's value by season: expected points on the 82-game scale, index 0 = this season's pace. */
export interface BoardValue {
  name: string;
  /** The Fantrax id, so the trade ideas can find him. */
  id?: string;
  /** Age on June 30 of this season's end year (`ageInSeason`). */
  age?: number;
  seasons: number[];
  flags?: string[];
}

export interface GoingRate {
  /** The season the salaries and values are from ("2026-27"). */
  season: string;
  /** Contracts in the fit. */
  n: number;
  intercept: number;
  /** Dollars per expected point a season. */
  perPoint: number;
  r2: number;
  /** The fit's lowest and highest salary: a price is held inside them. */
  min: number;
  max: number;
  /**
   * What the league actually pays by value (Dec 22 2026, the summer plan's realism check): the same contracts in
   * `PAY_BLOCKS` blocks by value, each block's median value and median salary, the salaries made never to fall as value
   * rises. The straight line above misreads the top: it prices a 2,450-point player at about $35M where this league's
   * top 24 contracts pay a median $43.6M (Dec 22 2026). Absent on rates saved before it.
   */
  pay?: Array<{ value: number; salary: number }>;
}

export interface StarterLine {
  season: string;
  /** The value at `rank` that season. */
  value: number;
  rank: number;
  /** Players valued that season across the league. */
  players: number;
  /** Set when the line came from fewer teams than the league has (audit BUG-131): 6 starters × the teams read. */
  partial?: { read: number; of: number };
}

export type DecisionKind = "extension" | "rookie-extension" | "team-option" | "player-option" | "qualifying-offer";

export interface ContractDecision {
  kind: DecisionKind;
  /** The season it concerns. */
  season: string;
  text: string;
  /** "YYYY-MM-DD" when the CBA dates it. */
  date?: string;
  /** The calendar entry it belongs to (`leagues/hawks/calendar.json`). */
  deadlineId?: string;
  cite: string;
  /** A reading the CBA leaves open (ask the commissioner), never guessed. */
  unclear?: string;
}

export interface ContractCard {
  /** FODS's player uuid. */
  id: string;
  name: string;
  unit: string;
  position?: string;
  nbaTeam?: string;
  tags: string[];
  age?: number;
  /** The Fantrax id from the matched value. */
  fantraxId?: string;
  kind: ContractKind;
  kindNote: string;
  years: BoardYear[];
  /** This season's salary. */
  salary: number | null;
  /** The deal's last season, options included ("2026-27"). */
  through?: string;
  /** What follows the deal, as FODS colours the next season. */
  after?: { season: string; status: "UFA" | "RFA"; hold?: number; qo?: number };
  /** Expected points by season (index 0 = this season's pace); absent when he has no value. */
  values?: number[];
  competeValue?: number;
  keeper?: boolean;
  /** Dollars at the going rate for this season's value and next season's. */
  worth?: { now: number; next?: number };
  call: BoardCall;
  why: string;
  /** "1,700 now → 1,100 in 2029-30 (line 1,450)", for the reminders. */
  brief?: string;
  decisions: ContractDecision[];
  flags: string[];
  /** His real-NBA contract news as Fantrax showed it (`contractNewsFromReads`), newest first, at most three. */
  nbaNews?: NbaContractNote[];
  /** An agent's quote on record for him (front-office.json `quotes`; build C, Dec 3 2026): a re-sign is priced on it. */
  quote?: ResignQuote;
}

export interface BoardDeadline {
  id: string;
  date: string;
  title: string;
  daysLeft: number;
  items: Array<{ cardId: string; name: string; call: BoardCall; text: string }>;
}

export interface OutlookScenario {
  label: string;
  payroll: number;
  /** Room under each of this season's lines (next season's are not announced). */
  lines: Array<{ id: string; label: string; room: number }>;
}

export interface NextSeasonOutlook {
  season: string;
  /** Next season's salaries by kind, main roster (active + IR) and a two-way's third-year cap hold, as FODS lists them. */
  guaranteed: number;
  teamOptions: number;
  holds: number;
  qos: number;
  total: number;
  /** FODS's own total for the active unit that season, when shown (a check on the sum). */
  fodsTotal?: number;
  /** The G-League unit's salaries that season (outside FODS's payroll: ruleset provision g-league-salaries). */
  gLeague: number;
  scenarios: OutlookScenario[];
  note: string;
}

export interface ContractBoard {
  date: string;
  currentSeason: number;
  competeSeason: number;
  expiringDefault: ExpiringDefault;
  cards: ContractCard[];
  rate?: GoingRate;
  rateNote?: string;
  starterLine?: StarterLine;
  starterNote?: string;
  outlook?: NextSeasonOutlook;
  deadlines: BoardDeadline[];
  /** Fantrax ids of the players to sell (the trade ideas lead with them). */
  sell: string[];
  /** FODS names with no value (no Fantrax / ESPN match by name). */
  unmatched: string[];
}

// ---- Seasons ----

/** 2027 → "2026-27". */
export const seasonText = (endYear: number) => `${endYear - 1}-${String(endYear).slice(2)}`;
/** "2026-27" → 2027. */
export const seasonEnd = (label: string) => Number(label.slice(0, 4)) + 1;

const M = (d: number) => `$${(d / 1e6).toFixed(d >= 1e7 ? 1 : 2)}M`;
const pts = (v: number) => `${Math.round(v).toLocaleString("en-US")}`;
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-11-30" → "Nov 30, 2026". */
const longDay = (date: string) => `${MONTH_NAMES[Number(date.slice(5, 7)) - 1]} ${Number(date.slice(8, 10))}, ${date.slice(0, 4)}`;

/**
 * The day a first-round rookie-scale team option for `season` ("2027-28") is due under the ruleset's
 * `cap.rookieOptionsDue` (the commissioner's Nov 16 2026 ruling): it is decided in the fall of the season before (the
 * 2027-28 options in fall 2026), on the rule's first date that first season and on `thereafter` every season after.
 * Undefined without the rule, and for an option decided before the rule's first season.
 */
/**
 * The last day to sign a final-season extension: Dec 31 of the season's first calendar year (Kyle, Dec 6 2026: "dec
 * 31st is when extensions need to be signed by"; CBA Pg. 11 says "to January 1st"). `end` is the season's end year
 * (2027 for 2026-27).
 */
export function extensionLastDay(end: number): string {
  return `${end - 1}-12-31`;
}

export function rookieOptionDue(cap: Pick<Cap, "rookieOptionsDue"> | undefined, season: string): string | undefined {
  const rule = cap?.rookieOptionsDue?.value;
  if (!rule) return undefined;
  const decidedIn = seasonEnd(season) - 2;
  const first = Number(rule.first.slice(0, 4));
  if (decidedIn < first) return undefined;
  return decidedIn === first ? rule.first : `${decidedIn}-${rule.thereafter}`;
}

// ---- Contract types and decisions (CBA Pg. 8, 11) ----

/** The CBA's 2nd-round contract: $2.00M / $2.25M / $2.75M (TO) / $3.50M (RFA) (Pg. 11). */
export const SECOND_ROUND_SCALE = [2_000_000, 2_250_000, 2_750_000, 3_500_000] as const;

const isQo = (k?: string) => k === "qualifying-offer" || k === "qo-extended";
const isHold = (k?: string) => k === "cap-hold" || k === "ufa-year";

export function contractKind(c: Pick<BoardContractInput, "unit" | "years">): { kind: ContractKind; note: string } {
  if (c.unit === "two-way") return { kind: "two-way", note: "FODS's two-way unit" };
  const qoAt = c.years.findIndex((y) => isQo(y.kind));
  if (qoAt < 0) return { kind: "standard", note: "no qualifying-offer year on FODS: a standard contract" };
  const paid = c.years.slice(0, qoAt + 1).filter((y) => y.salary !== null && !isHold(y.kind));
  const tail = SECOND_ROUND_SCALE.slice(SECOND_ROUND_SCALE.length - paid.length);
  // Exact on My Team; on a cap table each cell is cut down to the $0.1M ($2,250,000 shows "$2.2M"), up to $99,999 under.
  const onScale = (salary: number, scale: number) => scale - salary > -1000 && scale - salary < 100_000;
  if (paid.length <= SECOND_ROUND_SCALE.length && paid.every((y, i) => onScale(y.salary ?? 0, tail[i]!))) return { kind: "second-round", note: "the CBA's 2nd-round salaries with a QO year (Pg. 11)" };
  return { kind: "rookie-scale", note: "a QO year off the 2nd-round scale: a 1st-round rookie-scale contract (Pg. 11)" };
}

/**
 * The board's reading of a contract: `contractKind`, except a deal named in `declined` (a first-round rookie-scale deal
 * whose team option was declined, with its source) that FODS's colours read as standard.
 */
export function boardKind(c: Pick<BoardContractInput, "name" | "unit" | "years">, declined?: Readonly<Record<string, string>>): { kind: ContractKind; note: string } {
  const read = contractKind(c);
  if (read.kind !== "standard" || !declined) return read;
  const key = nbaNameKey(c.name);
  const source = Object.entries(declined).find(([name]) => nbaNameKey(name) === key)?.[1];
  return source ? { kind: "rookie-scale", note: `a 1st-round rookie-scale contract with its team option declined (${source}): FODS shows no QO year, and a rookie deal is extended only in the offseason (Pg. 11)` } : read;
}

/** The deal's own seasons (options included; holds and QO years are not the deal). */
const dealYears = (years: readonly BoardYear[]) => years.filter((y) => y.salary !== null && !isHold(y.kind) && !isQo(y.kind));
/** The newest agent's quote on record for a player, by name (a later quote replaces an earlier one). */
export function quoteFor(quotes: readonly ResignQuote[] | undefined, name: string): ResignQuote | undefined {
  const k = nbaNameKey(name);
  return [...(quotes ?? [])].filter((q) => nbaNameKey(q.name) === k).sort((a, b) => b.date.localeCompare(a.date))[0];
}

/** The deal's last season ("2026-27"), options included; undefined when no season of it has a salary. */
export const dealThrough = (years: readonly BoardYear[]): string | undefined => dealYears(years).at(-1)?.season;

function decisionsFor(c: BoardContractInput, kind: ContractKind, currentSeason: number, calendar: HawksCalendar | undefined, cap?: Cap, today?: string): ContractDecision[] {
  const out: ContractDecision[] = [];
  const current = seasonText(currentSeason);
  const ext = calendar?.dates.find((d) => d.id === "final-year-extensions");
  for (const y of c.years) {
    if (seasonEnd(y.season) <= currentSeason) continue;
    // A first-round rookie-scale option is dated by the commissioner's ruling (the ruleset's cap.rookieOptionsDue);
    // the calendar's entry for that day, when it has one, carries the reminders.
    const due = y.kind === "team-option" && kind === "rookie-scale" ? rookieOptionDue(cap, y.season) : undefined;
    if (due) {
      const passed = today !== undefined && daysUntil(today, due) < 0;
      const entry = calendar?.dates.find((d) => d.date === due && d.id.startsWith("rookie-team-options"));
      out.push({
        kind: "team-option",
        season: y.season,
        text: passed
          ? `Team option for ${y.season} (${M(y.salary ?? 0)}): it was due ${longDay(due)}; one left undecided was accepted (FODS shows which)`
          : `Team option for ${y.season} (${M(y.salary ?? 0)}): accept or decline by ${longDay(due)} on FODS (My Team, exercise or decline); left undecided it is accepted. A declined option keeps Bird rights and leaves a cap hold until renounced`,
        date: due,
        ...(entry && !passed ? { deadlineId: entry.id } : {}),
        cite: "the commissioner's ruling (#league-announcements, Nov 16 2026; ruleset provision rookie-option-deadline); CBA Pg. 9-10 (Bird rights after a declined option)",
      });
    } else if (y.kind === "team-option") out.push({ kind: "team-option", season: y.season, text: `Team option for ${y.season} (${M(y.salary ?? 0)}): pick it up or decline it in the ${seasonEnd(y.season) - 1} offseason (the CBA gives no date); a declined option keeps Bird rights and leaves a cap hold until renounced`, cite: "CBA Pg. 9-10 (Bird rights after a declined option)" });
    if (y.kind === "player-option") out.push({ kind: "player-option", season: y.season, text: `Player option for ${y.season} (${M(y.salary ?? 0)}): his agent decides`, cite: "CBA Pg. 9-10" });
    if (isQo(y.kind)) out.push({ kind: "qualifying-offer", season: y.season, text: `Qualifying offer for ${y.season} (${M(y.salary ?? 0)}) by the date the league announces on Slack; it keeps the right to match any offer (48 hours)`, deadlineId: "qualifying-offers", cite: "CBA Pg. 8" });
  }
  const deal = dealYears(c.years);
  const through = deal.at(-1)?.season;
  if (!through || kind === "two-way") return out;
  if (kind === "standard" || kind === "second-round") {
    const end = seasonEnd(through);
    if (end >= currentSeason) {
      const now = through === current;
      // This season's window closes on the calendar's date (the source of truth); a later season's on the same rule.
      const date = now && ext ? ext.date : extensionLastDay(end);
      out.unshift({
        kind: "extension",
        season: through,
        text: now
          ? `Final season: an extension only until ${longDay(date)}; after it he becomes a UFA and Bird rights are kept`
          : `Extension window: the ${end - 1} offseason to ${longDay(date)} (his final season, ${through})`,
        date,
        ...(now && ext?.date === date ? { deadlineId: ext.id } : {}),
        cite: "CBA Pg. 11",
        ...(kind === "second-round" ? { unclear: "whether a 2nd-round deal's final season is its option year or its QO year (CBA Pg. 11): read as the option year; ask the commissioner" } : {}),
      });
    }
  } else {
    // Rookie scale: two guaranteed years, two team options, a 5th-year QO; extended only in the offseason after year
    // 3 (accepting the year-4 option and the QO early) or after year 4 (accepting the QO) (Pg. 11).
    const qo = c.years.find((y) => isQo(y.kind));
    if (qo) {
      const y5 = seasonEnd(qo.season);
      const paths = [y5 - 1, y5].filter((s) => s > currentSeason).map((s) => `the ${s - 1} offseason${s === y5 - 1 ? ` (accept the ${seasonText(s)} option and the ${qo.season} QO early)` : " (accept the QO)"}`);
      if (paths.length) out.unshift({ kind: "rookie-extension", season: qo.season, text: `Rookie-scale extension: ${paths.join(" or ")}, from the offseason's start to the season's`, cite: "CBA Pg. 11" });
    }
  }
  return out;
}

// ---- The going rate and the starter line ----

/** Least squares of salary on value; undefined below `minN` contracts or without a positive slope. */
export function goingRate(samples: ReadonlyArray<{ salary: number; value: number }>, season: string, minN = 30): GoingRate | undefined {
  const n = samples.length;
  if (n < minN) return undefined;
  const mv = samples.reduce((s, x) => s + x.value, 0) / n;
  const ms = samples.reduce((s, x) => s + x.salary, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (const x of samples) {
    sxy += (x.value - mv) * (x.salary - ms);
    sxx += (x.value - mv) ** 2;
    syy += (x.salary - ms) ** 2;
  }
  if (sxx === 0 || sxy <= 0) return undefined;
  const perPoint = sxy / sxx;
  const pay = leaguePay(samples);
  return { season, n, intercept: ms - perPoint * mv, perPoint, r2: syy ? (sxy * sxy) / (sxx * syy) : 0, min: Math.min(...samples.map((x) => x.salary)), max: Math.max(...samples.map((x) => x.salary)), ...(pay.length ? { pay } : {}) };
}

/** Blocks of the league's pay curve (`GoingRate.pay`): 288 contracts on Dec 22 2026, 24 a block. */
export const PAY_BLOCKS = 12;

const median = (xs: readonly number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/**
 * What the league pays by value: the contracts sorted by value in `blocks` blocks of (nearly) equal size, each its
 * median value and median salary; then blocks whose salary would fall as value rises are pooled (their salaries
 * averaged, weighted by size) until it never does. Fewer than two contracts a block: no curve.
 */
export function leaguePay(samples: ReadonlyArray<{ salary: number; value: number }>, blocks = PAY_BLOCKS): Array<{ value: number; salary: number }> {
  if (samples.length < blocks * 2) return [];
  const s = [...samples].sort((a, b) => a.value - b.value);
  const raw = Array.from({ length: blocks }, (_, i) => s.slice(Math.floor((i * s.length) / blocks), Math.floor(((i + 1) * s.length) / blocks))).map((b) => ({ value: median(b.map((x) => x.value)), salary: median(b.map((x) => x.salary)), n: b.length }));
  // Pool adjacent violators: each pooled run keeps its blocks' count and the size-weighted mean salary.
  const runs: Array<{ salary: number; n: number; count: number }> = [];
  for (const b of raw) {
    runs.push({ salary: b.salary, n: b.n, count: 1 });
    while (runs.length > 1 && runs.at(-2)!.salary > runs.at(-1)!.salary) {
      const y = runs.pop()!;
      const x = runs.pop()!;
      runs.push({ salary: (x.salary * x.n + y.salary * y.n) / (x.n + y.n), n: x.n + y.n, count: x.count + y.count });
    }
  }
  const salaries = runs.flatMap((r) => Array.from({ length: r.count }, () => r.salary));
  return raw.map((b, i) => ({ value: Math.round(b.value), salary: Math.round(salaries[i]!) }));
}

/**
 * What the league pays a player of this value (`GoingRate.pay`): between two blocks' medians by a straight line, below
 * the first or above the last that block's salary (never past what the league has paid). Undefined without a curve.
 */
export function payAt(rate: Pick<GoingRate, "pay">, value: number): number | undefined {
  const p = rate.pay;
  if (!p?.length) return undefined;
  if (value <= p[0]!.value) return p[0]!.salary;
  for (let i = 1; i < p.length; i++) {
    const a = p[i - 1]!;
    const b = p[i]!;
    if (value <= b.value) return b.value === a.value ? b.salary : a.salary + ((b.salary - a.salary) * (value - a.value)) / (b.value - a.value);
  }
  return p.at(-1)!.salary;
}

/** The going rate's price for a value, held inside the fit's salaries. */
export function rateWorth(rate: GoingRate, value: number): number {
  return Math.min(rate.max, Math.max(rate.min, rate.intercept + rate.perPoint * value));
}

/**
 * The league's standard contracts with a value this season: each team's contracts matched by name to its players'
 * values (a name matching two players is left out). Rookie, 2nd-round and two-way deals are set by the CBA, not the
 * market, so they are not in it.
 */
export function rateSamples(teams: ReadonlyArray<{ contracts: readonly BoardContractInput[]; values: readonly BoardValue[] }>): Array<{ name: string; salary: number; value: number }> {
  const out: Array<{ name: string; salary: number; value: number }> = [];
  for (const t of teams) {
    const byName = groupByName(t.values);
    for (const c of t.contracts) {
      if (c.unit !== "active" && c.unit !== "ir") continue;
      if (contractKind(c).kind !== "standard") continue;
      const salary = c.years[0]?.salary;
      const hits = byName.get(nbaNameKey(c.name));
      const v = hits?.length === 1 ? hits[0]!.seasons[0] : undefined;
      if (salary == null || salary <= 0 || v === undefined || !(v > 0)) continue;
      out.push({ name: c.name, salary, value: v });
    }
  }
  return out;
}

/** The value of the `rank`-th best player in season index `k` (6 starters × 30 teams = 180). */
export function starterLine(values: readonly BoardValue[], k: number, season: string, rank = 180): StarterLine | undefined {
  const vs = values.map((v) => v.seasons[k]).filter((x): x is number => x !== undefined && Number.isFinite(x)).sort((a, b) => b - a);
  if (vs.length < rank) return undefined;
  return { season, value: vs[rank - 1]!, rank, players: vs.length };
}

function groupByName(values: readonly BoardValue[]): Map<string, BoardValue[]> {
  const m = new Map<string, BoardValue[]>();
  for (const v of values) {
    const k = nbaNameKey(v.name);
    m.set(k, [...(m.get(k) ?? []), v]);
  }
  return m;
}

// ---- The board ----

export interface BoardInput {
  /** Pacific day ("YYYY-MM-DD"). */
  date: string;
  /** 2027 = 2026-27. */
  currentSeason: number;
  /** Kyle: 2030 = 2029-30. */
  competeSeason: number;
  expiringDefault: ExpiringDefault;
  /** Kyle's contracts, every unit (FODS's My Team). */
  contracts: readonly BoardContractInput[];
  /** Kyle's players' values. */
  values: readonly BoardValue[];
  rate?: GoingRate;
  rateNote?: string;
  starterLine?: StarterLine;
  starterNote?: string;
  calendar?: HawksCalendar;
  /** The ruleset's cap block (this season's lines for the outlook). */
  cap?: Cap;
  /** FODS's active-unit totals by season (the check on next season's sum). */
  fodsTotals?: readonly number[];
  /** Real-NBA contract news by Fantrax player id (`contractNewsFromReads` over the archived roster reads). */
  nbaNews?: Readonly<Record<string, readonly NbaContractNote[]>>;
  /** Agents' quotes on record (front-office.json `quotes`), matched to a card by name. */
  quotes?: readonly ResignQuote[];
  /**
   * First-round rookie-scale deals whose team option was declined, by name: the source (front-office.json
   * `offseason.declinedRookieOptions`). FODS then shows the deal ending with a cap hold and no QO year, as a standard
   * one would, but it is still a rookie deal: no extension in season (CBA Pg. 11).
   */
  declinedRookieOptions?: Readonly<Record<string, string>>;
}

function callFor(card: Omit<ContractCard, "call" | "why">, input: BoardInput): { call: BoardCall; why: string } {
  const competeText = seasonText(input.competeSeason);
  if (card.kind === "two-way") return { call: "two-way", why: "a two-way contract: not on the payroll; the Jan 1 declaration rule applies (CBA Pg. 3)" };
  if (!card.values) return { call: "unknown", why: "no value for him: his FODS name matched no player on the Hawks' Fantrax roster" };
  if (card.keeper === undefined || card.competeValue === undefined) return { call: "unknown", why: input.starterNote ?? "no starter line yet: it comes from the nightly league map" };
  const line = input.starterLine!;
  const now = card.values[0] ?? 0;
  const trend = `${pts(now)} points now, ${pts(card.competeValue)} projected in ${competeText}`;
  const end = card.through ? seasonEnd(card.through) : undefined;
  const endsNow = end === input.currentSeason;
  const runsThrough = end !== undefined && end >= input.competeSeason;
  const worthNext = card.worth?.next !== undefined ? `; worth about ${M(card.worth.next)} a season at the league rate` : "";
  // The dates come from the calendar and the CBA, and the words change once they pass (audit BUG-178 / BUG-221): the
  // trade deadline is the calendar's (Jan 15: the commissioner's announcement of Dec 1 2026, as the CBA says), and a
  // final-season extension closes on Dec 31 of that season (Kyle, Dec 6 2026; CBA Pg. 11's "to January 1st").
  const tradeBy = input.calendar?.dates.find((d) => d.id === "trade-deadline")?.date;
  const extendBy = input.calendar?.dates.find((d) => d.id === "final-year-extensions")?.date ?? extensionLastDay(input.currentSeason);
  const passed = (date: string | undefined) => date !== undefined && daysUntil(input.date, date) < 0;
  // A rookie-scale deal ending this season with no QO year: its option was declined, and he is a UFA next summer.
  const declined = card.kind === "rookie-scale" && endsNow && card.after?.status !== "RFA";
  if (card.keeper) {
    const base = `${trend}, above the ${competeText} starter line (${pts(line.value)})`;
    if (runsThrough) return { call: "keeper", why: `${base}; under contract through ${card.through}` };
    if (declined) return { call: "keeper", why: `${base}; his rookie deal ends this season with its option declined: no extension in season (CBA Pg. 11), re-sign him with Bird rights in the offseason${worthNext}` };
    if (endsNow && (card.kind === "standard" || card.kind === "second-round")) {
      const hold = card.after?.hold ? ` (cap hold ${M(card.after.hold)})` : "";
      if (passed(extendBy)) return { call: "keeper", why: `${base}; his deal ends this season and the extension window closed ${longDay(extendBy)}: re-sign him with Bird rights in the offseason${worthNext}${hold}` };
      return { call: "extend", why: `${base}; his deal ends this season: extend by ${shortDay(extendBy)} or re-sign him with Bird rights${worthNext}${hold}` };
    }
    return { call: "keeper", why: `${base}; his deal ends ${card.through}: keep him through the decisions below` };
  }
  const below = `${trend}, below the ${competeText} starter line (${pts(line.value)})`;
  if ((card.kind === "rookie-scale" && !declined) || card.kind === "second-round") return { call: "develop", why: `${below}; a rookie deal: cheap control, the decisions below` };
  if (endsNow) {
    const hold = card.after?.hold ? ` and renounce his ${M(card.after.hold)} cap hold for room` : "";
    if (input.expiringDefault === "sell" && passed(tradeBy)) return { call: "let-expire", why: `${below}; his deal ends this season and the trade deadline passed (${longDay(tradeBy!)}): unsold, let him expire (Bird rights kept)${hold} in the offseason` };
    const sellBy = tradeBy ? ` (${shortDay(tradeBy)})` : "";
    if (input.expiringDefault === "sell") return { call: "sell-by-deadline", why: `${below}; his deal ends this season: sell by the trade deadline${sellBy}; if unsold, let him expire${hold} in the offseason` };
    if (input.expiringDefault === "expire") return { call: "let-expire", why: `${below}; his deal ends this season: let him expire (Bird rights kept), then re-sign or renounce${hold ? " his cap hold" : ""} in the offseason` };
    return { call: "unknown", why: `${below}; his deal ends this season` };
  }
  return { call: "sell-high", why: runsThrough ? `${below}, with ${M(card.salary ?? 0)} this season through ${card.through}` : `${below}, and his deal ends ${card.through}, before ${competeText}` };
}

function outlookFor(input: BoardInput): NextSeasonOutlook | undefined {
  const next = seasonText(input.currentSeason + 1);
  const yearOf = (c: BoardContractInput) => c.years.find((y) => y.season === next);
  const main = input.contracts.filter((c) => c.unit === "active" || c.unit === "ir");
  if (!main.some((c) => yearOf(c))) return undefined;
  let guaranteed = 0;
  let teamOptions = 0;
  let holds = 0;
  let qos = 0;
  for (const c of main) {
    const y = yearOf(c);
    if (!y?.salary) continue;
    if (y.kind === "team-option") teamOptions += y.salary;
    else if (isHold(y.kind)) holds += y.salary;
    else if (isQo(y.kind)) qos += y.salary;
    else guaranteed += y.salary;
  }
  // A two-way contract is off the payroll except its third-year cap hold, which counts (CBA Pg. 3; audit BUG-171).
  for (const c of input.contracts) {
    const y = c.unit === "two-way" ? yearOf(c) : undefined;
    if (y?.salary && isHold(y.kind)) holds += y.salary;
  }
  const gLeague = input.contracts.filter((c) => c.unit === "g-league").reduce((s, c) => s + (yearOf(c)?.salary ?? 0), 0);
  const total = guaranteed + teamOptions + holds + qos;
  const scenario = (label: string, payroll: number): OutlookScenario => ({
    label,
    payroll,
    lines: input.cap ? capSheet(input.cap, payroll).lines.filter((l) => l.id !== "floor").map((l) => ({ id: l.id, label: l.label, room: l.room })) : [],
  });
  const fodsTotal = input.fodsTotals?.[1];
  return {
    season: next,
    guaranteed,
    teamOptions,
    holds,
    qos,
    total,
    ...(fodsTotal !== undefined ? { fodsTotal } : {}),
    gLeague,
    scenarios: [scenario("As FODS counts it (holds, options and QOs on the books)", total), scenario("Every cap hold renounced", total - holds), scenario("Holds renounced, options declined, no QOs", guaranteed)],
    note: `${next}'s cap lines are not announced: the room is against ${input.cap?.season ?? "this season"}'s. A renounced hold gives up Bird rights (CBA Pg. 8).`,
  };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-12-31" → "Dec 31". */
const shortDay = (date: string) => `${MONTHS[Number(date.slice(5, 7)) - 1]} ${Number(date.slice(8, 10))}`;

function deadlinesFor(cards: readonly ContractCard[], input: BoardInput): BoardDeadline[] {
  const out: BoardDeadline[] = [];
  // The trade deadline is the calendar's (Jan 15 since the commissioner's announcement of Dec 1 2026), not a date in the code.
  const tradeDeadline = input.calendar?.dates.find((d) => d.id === "trade-deadline")?.date;
  const sellBy = tradeDeadline ? shortDay(tradeDeadline) : "the trade deadline";
  for (const d of input.calendar?.dates ?? []) {
    const daysLeft = daysUntil(input.date, d.date);
    if (daysLeft < 0) continue;
    let items: BoardDeadline["items"] = [];
    if (d.id === "final-year-extensions") {
      items = cards
        .filter((c) => c.decisions.some((x) => x.deadlineId === d.id))
        .map((c) => {
          const price = [c.worth?.next !== undefined ? `about ${M(c.worth.next)} a season at the league rate` : "no league rate yet", c.after?.hold ? `cap hold ${M(c.after.hold)}` : ""].filter(Boolean).join("; ");
          const text =
            c.call === "extend"
              ? `Extend ${c.name} by ${shortDay(d.date)} (${price})`
              : c.call === "sell-by-deadline"
                ? `${c.name}: no extension; the board says sell by ${sellBy}${c.brief ? ` (${c.brief})` : ""}. After ${shortDay(d.date)} he can only be re-signed in free agency, with Bird rights`
                : c.call === "let-expire"
                  ? `${c.name}: no extension; the board says let him expire${c.brief ? ` (${c.brief})` : ""}, Bird rights kept`
                  : `${c.name}: extend or not by ${shortDay(d.date)} (${c.brief ?? c.why})`;
          return { cardId: c.id, name: c.name, call: c.call, text };
        });
    } else if (d.id.startsWith("rookie-team-options")) {
      // The rookie-scale options due that day (the commissioner's ruling): one item per option, undecided = accepted.
      items = cards.flatMap((c) =>
        c.decisions
          .filter((x) => x.deadlineId === d.id)
          .map((x) => {
            const salary = c.years.find((y) => y.season === x.season)?.salary;
            return { cardId: c.id, name: c.name, call: c.call, text: `Decide ${c.name}'s ${x.season} team option (${M(salary ?? 0)}) by ${shortDay(d.date)} on FODS; left undecided it is accepted${c.brief ? ` (${c.brief})` : ""}` };
          }),
      );
    } else if (d.id === "trade-deadline") {
      items = cards.filter((c) => c.call === "sell-by-deadline" || c.call === "sell-high").map((c) => ({ cardId: c.id, name: c.name, call: c.call, text: `Sell ${c.name} by ${sellBy} (${c.brief ?? c.why})` }));
    }
    if (items.length) out.push({ id: d.id, date: d.date, title: d.title, daysLeft, items });
  }
  return out;
}

export function contractBoard(input: BoardInput): ContractBoard {
  const byName = groupByName(input.values);
  const k = Math.max(0, input.competeSeason - input.currentSeason);
  const unmatched: string[] = [];
  const cards: ContractCard[] = input.contracts.map((c) => {
    const { kind, note } = boardKind(c, input.declinedRookieOptions);
    const deal = dealYears(c.years);
    const through = deal.at(-1)?.season;
    const nextIdx = through ? c.years.findIndex((y) => y.season === through) + 1 : -1;
    const nextYear = nextIdx > 0 ? c.years[nextIdx] : undefined;
    const after = nextYear && nextYear.salary !== null && (isHold(nextYear.kind) || isQo(nextYear.kind)) ? { season: nextYear.season, status: isQo(nextYear.kind) ? ("RFA" as const) : ("UFA" as const), ...(isQo(nextYear.kind) ? { qo: nextYear.salary } : { hold: nextYear.salary }) } : through ? { season: seasonText(seasonEnd(through) + 1), status: "UFA" as const } : undefined;
    const hits = byName.get(nbaNameKey(c.name));
    const v = hits?.length === 1 ? hits[0] : undefined;
    if (!v && kind !== "two-way") unmatched.push(c.name);
    const flags = [...(v?.flags ?? [])];
    if (hits && hits.length > 1) flags.push(`two players named ${c.name}: no value taken`);
    if (c.years.some((y) => y.kind === "delayed")) flags.push("FODS marks a season 'delayed' (meaning not known)");
    const values = v?.seasons.length ? v.seasons : undefined;
    const competeValue = values ? values[Math.min(k, values.length - 1)] : undefined;
    const keeper = competeValue !== undefined && input.starterLine ? competeValue >= input.starterLine.value : undefined;
    const worth = input.rate && values ? { now: rateWorth(input.rate, values[0] ?? 0), ...(values[1] !== undefined ? { next: rateWorth(input.rate, values[1]) } : {}) } : undefined;
    const base = {
      id: c.id,
      name: c.name,
      unit: c.unit,
      ...(c.position ? { position: c.position } : {}),
      ...(c.nbaTeam ? { nbaTeam: c.nbaTeam } : {}),
      tags: c.tags ?? [],
      ...(v?.age !== undefined ? { age: v.age } : {}),
      ...(v?.id ? { fantraxId: v.id } : {}),
      kind,
      kindNote: note,
      years: c.years,
      salary: c.years[0]?.salary ?? null,
      ...(through ? { through } : {}),
      ...(after ? { after } : {}),
      ...(values ? { values } : {}),
      ...(competeValue !== undefined ? { competeValue } : {}),
      ...(keeper !== undefined ? { keeper } : {}),
      ...(worth ? { worth } : {}),
      decisions: decisionsFor(c, kind, input.currentSeason, input.calendar, input.cap, input.date),
      flags,
      ...(v?.id && input.nbaNews?.[v.id]?.length ? { nbaNews: input.nbaNews[v.id]!.slice(0, 3) } : {}),
      ...((q) => (q ? { quote: q } : {}))(quoteFor(input.quotes, c.name)),
    };
    const line = input.starterLine;
    const brief = values && line && competeValue !== undefined ? `${pts(values[0] ?? 0)} now → ${pts(competeValue)} in ${line.season} (line ${pts(line.value)})` : undefined;
    return { ...base, ...callFor(base, input), ...(brief ? { brief } : {}) };
  });
  const order: BoardCall[] = ["extend", "sell-by-deadline", "sell-high", "let-expire", "keeper", "develop", "unknown", "two-way"];
  cards.sort((a, b) => order.indexOf(a.call) - order.indexOf(b.call) || (b.salary ?? 0) - (a.salary ?? 0));
  const outlook = outlookFor(input);
  return {
    date: input.date,
    currentSeason: input.currentSeason,
    competeSeason: input.competeSeason,
    expiringDefault: input.expiringDefault,
    cards,
    ...(input.rate ? { rate: input.rate } : {}),
    ...(input.rateNote ? { rateNote: input.rateNote } : {}),
    ...(input.starterLine ? { starterLine: input.starterLine } : {}),
    ...(input.starterNote ? { starterNote: input.starterNote } : {}),
    ...(outlook ? { outlook } : {}),
    deadlines: deadlinesFor(cards, input),
    sell: cards.filter((c) => (c.call === "sell-by-deadline" || c.call === "sell-high") && c.fantraxId).map((c) => c.fantraxId!),
    unmatched,
  };
}
