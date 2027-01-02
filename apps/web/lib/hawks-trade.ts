/**
 * The Hawks' cap sheet and trade grade, shaped for the pages from the snapshots the worker stores (no live data on
 * Vercel): the latest plan (my roster, rest-of-season and dynasty values), the trade partner's values
 * (`hawks-team-values`), FODS's My Team (my salaries, picks and the ruleset the read was made with) and FODS's Rosters
 * page (theirs). Pure, so it is tested without a database. Grade only: Kyle posts every trade on WordPress and makes it
 * on Fantrax himself. The verdict is the dynasty one (Kyle, Oct 27 2026: five seasons, docs/NBA-DYNASTY.md; weighted
 * 0.5 / 0.7 / 0.9 / 1.0 / 1.0 since Oct 31, docs/TRADE-BRAINSTORM.md, with today's ×0.9 grade beside) when both sides
 * carry dynasty values; this season's grade stays beside it; contracts and the league fee are facts.
 */
import type { FodsCapPage, FodsContract, FodsRostersPage } from "@fa/connector-fods";
import { DEFAULT_COMPETE_SEASON, isCurrency } from "@fa/planner/nba-brainstorm";
import { type Timeline, mleUnread, myFodsBook, timelineWeights } from "@fa/planner/nba-league";
import { type PickRankRatios, rankedPickValues } from "@fa/planner/nba-pick-ranks";
import { type BoardCall, type GoingRate, dealThrough } from "@fa/planner/nba-contracts";
import { type ResignChoice, type ResignEntry, type ResignFacts, type ResignQuote, planResign, resignView } from "@fa/planner/nba-resign";
import { type DynastyAsset, type NbaDynastyGrade, type NbaTradeGrade, type RosPlayerValue, type TheirWindow, gradeNbaDynastyTrade, gradeNbaTrade } from "@fa/planner/nba-trade";
import type { TradeOffer } from "@fa/planner/nba-trade-offers";
import { fodsPayroll } from "@fa/planner/nba-fee-due";
import { CAP_BAND_LABEL, type Cap, type CapContract, type CapSheet, type CapTradeSide, type DraftPick, type Ruleset, type TradeCheck, capBand, capSheet, checkTradeSalary, money, stepienGaps, stepienHorizon, taxBill } from "@fa/rules";

/** A name as the two sites can both be compared on: accents, punctuation and suffixes dropped, lower case. */
export function normName(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[.'’`-]/g, "")
    .replace(/\b(jr|sr|ii|iii|iv|v)\b/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** "LA Clippers" and "Los Angeles Clippers" are one franchise. */
export const franchiseKey = (s: string) => s.toLowerCase().replace(/^los angeles clippers$/, "la clippers").replace(/[^a-z0-9]/g, "");

/** Each player's contract by name; a name two contracts share maps to nothing (never guessed). */
export function contractFor(contracts: readonly FodsContract[], name: string): FodsContract | undefined {
  const key = normName(name);
  const hits = contracts.filter((c) => normName(c.name) === key);
  return hits.length === 1 ? hits[0] : undefined;
}

export interface CapView {
  /** On FODS's own count of the payroll (its space to the lines, the League Index card's figure: Kyle's "Payroll fix", Dec 3 2026). */
  sheet: CapSheet;
  /** My Team's 15-man unit total, when it differs from FODS's own count by more than a dollar (dead money and the like). */
  unitTotal?: number;
  /** FODS's own space figure beside the CBA's line, where they differ by more than a dollar. */
  disagreements: Array<{ line: string; fods: number; cba: number }>;
  stepienGaps: Array<[number, number]>;
  contracts: FodsContract[];
}

export function capView(page: FodsCapPage, cap: Cap, date?: string): CapView | undefined {
  const payroll = fodsPayroll(page, cap);
  if (payroll === undefined) return undefined;
  const sheet = capSheet(cap, payroll);
  const fods: Record<string, number | undefined> = { softCap: page.space.softCap, luxuryTax: page.space.luxuryTax, apron1: page.space.apron1, apron2: page.space.apron2 };
  const disagreements = sheet.lines.filter((l) => fods[l.id] !== undefined && Math.abs(fods[l.id]! - l.room) > 1).map((l) => ({ line: l.label, fods: fods[l.id]!, cba: l.room }));
  const picks: DraftPick[] = page.picks.map((p) => ({ year: p.year, round: p.round, from: p.from }));
  const unitTotal = page.payroll !== undefined && Math.abs(page.payroll - payroll) > 1 ? page.payroll : undefined;
  return { sheet, ...(unitTotal !== undefined ? { unitTotal } : {}), disagreements, stepienGaps: stepienGaps(cap, picks, date), contracts: page.units.flatMap((u) => u.contracts) };
}

/**
 * The contracts and the Stepien check from the page itself (audit BUG-179): neither needs FODS's payroll total, which
 * `capView` needs for the sheet. `stepien` is left out (not checked) when the ruleset has no cap block or its cap does
 * not apply the rule; `through` is the last draft the check covers. With the day, the horizon is a draft later from
 * June 1 of the next draft's year (audit BUG-058).
 */
export function capFacts(page: FodsCapPage, cap: Cap | undefined, date?: string): { contracts: FodsContract[]; stepien?: { gaps: Array<[number, number]>; through: number } } {
  const contracts = page.units.flatMap((u) => u.contracts);
  if (!cap?.picks.stepien) return { contracts };
  const picks: DraftPick[] = page.picks.map((p) => ({ year: p.year, round: p.round, from: p.from }));
  return { contracts, stepien: { gaps: stepienGaps(cap, picks, date), through: stepienHorizon(cap, date).last } };
}

export const pickKey = (p: { year: number; round: 1 | 2; from: string }) => `${p.year}|${p.round}|${p.from}`;

/** The worker's `HawksDynasty` as stored on a plan or a team-values snapshot. */
export interface DynastyPayload {
  model: string;
  currentSeason: number;
  /** The fit's seasons and ×decay (today's grade), with Kyle's trade weights when the plan carries them (Oct 31 2026). */
  window?: { seasons: number; decay: number; weights?: number[] };
  values: Array<{ id: string; name: string; age?: number; later: number[]; basis: string; note: string; flags: string[] }>;
  picks: Array<{ year: number; round: 1 | 2; values: number[] }>;
  /** Owner-rank ratios for firsts this season and next (B2, nba-dynasty-v1.3; plans since Nov 5 2026). */
  pickRanks?: PickRankRatios;
  note?: string;
}

export interface TradeTeamInput {
  name: string;
  /** Everyone on the roster: main roster, IR and the G-League unit (`minors`). */
  players: Array<{ id: string; name: string; status: "active" | "reserve" | "ir" | "minors" }>;
  ros: readonly RosPlayerValue[];
  /** Later-season values (plans and reads since the dynasty values shipped). */
  dynasty?: DynastyPayload;
  /** The picks the team owns as Fantrax lists them (reads since Oct 28 2026; the other team's side of a pick trade). */
  picks?: ReadonlyArray<{ year: number; round: 1 | 2; from: string }>;
}

export interface HawksTradeInput {
  date: string;
  me: TradeTeamInput & { cap?: FodsCapPage };
  /**
   * `timeline`: theirs on tonight's league map (Kyle, Nov 5 2026, "Trades page matches brainstorm"): their side then
   * counts by their own window, their picks and rising young players at the league's, as the brainstorm counts it.
   * Without it, their side counts by my weights, as before.
   */
  them: TradeTeamInput & { rosters?: FodsRostersPage; timeline?: Timeline; capTable?: CapTableContracts };
  /** Kyle's compete season (2030 = 2029-30), for the "rising young player" rule; the brainstorm's default without it. */
  competeSeason?: number;
  give: readonly string[];
  get: readonly string[];
  givePicks: readonly string[];
  /** Their picks I get (`pickKey`s of `them.picks`; Kyle, Oct 28 2026). */
  getPicks?: readonly string[];
  /** The ruleset of the latest FODS read (its `cap` block); without one the salaries are not checked. */
  ruleset?: Ruleset;
  /**
   * Year-1 salary kept (withheld, CBA Pg. 5: up to half) on a player I give (`keep`, mine) or one I get (`theyKeep`,
   * theirs), in dollars (Kyle's build A, Dec 3 2026): it stays on the sender's payroll this season, the rest moves.
   */
  keep?: KeptSalary;
  theyKeep?: KeptSalary;
  /** G-League cash I send (`cash`) or they send (`theirCash`), in dollars (CBA Pg. 6: at least $1,000; it moves no payroll). */
  cash?: number;
  theirCash?: number;
  /**
   * A sign-and-trade (CBA Pg. 5-6; Kyle, Dec 5 2026: "Checker + summer plan"): the new contract's first-year salary for
   * one player I give (`signAndTrade`) or one I get (`theySignAndTrade`); the matching and the receiver's books use it.
   */
  signAndTrade?: KeptSalary;
  theySignAndTrade?: KeptSalary;
  /** An approved DPE in force (the Cap tab; Kyle, Dec 5 2026: "Flag + use once approved"), until the trade deadline. */
  dpe?: { player: string; amount: number };
  /**
   * A pick's original team's rank on tonight's league map (this season's lineup value, 1 = best): a first this season or
   * next is priced by it (B2, nba-dynasty-v1.3, `pickOwnerRanks`); without it every pick keeps its round's value.
   */
  pickOwnerRank?: (pick: { from: string; fromTeamId?: string }) => number | undefined;
  /**
   * Re-sign or walk (Kyle's build C, Dec 3 2026): on my side a player counts past his deal only if he re-signs. Without
   * it every player counts every season, as before.
   */
  resign?: ResignInput;
}

/** What the re-sign or walk choice reads (`HawksTradeInput.resign`). */
export interface ResignInput {
  /** The contracts board's cards (`hawks-contracts`): my players' calls, deals and agents' quotes. */
  cards?: ReadonlyArray<{ fantraxId?: string; kind: string; through?: string; call: BoardCall; quote?: ResignQuote }>;
  /** The board's going rate: a re-sign with no quote costs it on his value. */
  rate?: GoingRate;
  /** Every player's deal end from tonight's sweep (`hawks-league` `resign.through`), by Fantrax id. */
  through?: Readonly<Record<string, string>>;
  /** Kyle's switches on this page, by Fantrax id. */
  switches?: Readonly<Record<string, ResignChoice>>;
}

/** A traded player whose deal ends inside the window: his choice and why, what a re-sign costs, the grade both ways. */
export interface ResignLine extends ResignEntry {
  side: "give" | "get";
  /** The window's seasons ("2027-28", …), for `view.salary`. */
  seasons: string[];
  /** My per-game grade as shown (this choice), and with his other choice. */
  perGame: number;
  otherPerGame?: number;
  /** What a re-sign costs each season (the agent's quote, else the league rate on his value), whichever is chosen. */
  resignSalary: number[];
  /** A re-sign's seasons by how each is priced. */
  resignPriced?: { quote: number; rate: number; none: number };
}

/**
 * The other team's contracts from its newest FODS cap table (every season; the monthly `fods-cap-tables` read, Kyle's
 * "Contracts + grade", Nov 25 2026), read before the Rosters page (this season only) for their side.
 */
export interface CapTableContracts {
  contracts: readonly FodsContract[];
  /** When the cap table was read. */
  at: string;
}

/** Salary kept by the team that sends a player: his id and the dollars of this season's salary it keeps. */
export interface KeptSalary {
  id: string;
  amount: number;
}

/** One traded player's contract as FODS shows it (facts beside the grade, Kyle Oct 27 2026). */
export interface ContractFact {
  side: "give" | "get";
  id: string;
  name: string;
  found: boolean;
  /** The page it came from: My Team (mine), their cap table (every season) or the Rosters page (this season only). */
  source?: ContractSource;
  /** FODS's unit: "active", "ir", "two-way", "g-league". */
  unit?: string;
  salary?: number | null;
  years: Array<{ season: string; salary: number | null; kind?: string }>;
  /** The last season with a salary. */
  through?: string;
  /** Option, QO and cap-hold years, as FODS colours them. */
  flags: string[];
  /** This season's salary its sender keeps (withheld): off the receiver's books that season, on the sender's. */
  kept?: { season: string; amount: number };
}

/** My league fee by season before and after the trade, at today's tiers (later seasons' lines are not known yet). */
export interface FeeChange {
  season: string;
  payrollBefore: number;
  payrollAfter: number;
  feeBefore: number;
  feeAfter: number;
}

export interface HawksTradeResult {
  /** This season only (the rest-of-season grade, `pnpm hawks:trade`). */
  grade: NbaTradeGrade;
  /** The verdict: the five-season grade (Kyle's trade weights when the plan carries them), when both sides carry dynasty values. */
  dynasty?: NbaDynastyGrade;
  /** The same trade by today's ×decay window, shown beside when the trade weights differ (Kyle, Oct 31 2026). */
  dynastyToday?: NbaDynastyGrade;
  /** Re-sign or walk for each traded player whose deal ends inside the window (build C), when the page passed `resign`. */
  resign?: ResignLine[];
  /** Why the dynasty grade is missing. */
  dynastyNote?: string;
  check?: TradeCheck;
  /** Why the salaries were not checked, or how their side's payroll was taken. */
  salaryNotes: string[];
  contracts: ContractFact[];
  /** Seasons where every traded salary is known. */
  fees: FeeChange[];
  /** Seasons left out of `fees` because a traded salary is unknown (audit BUG-007); `feeNotes` says which and why. */
  feesUnknown?: FeeUnknown[];
  feeNotes: string[];
}

/** Each roster player's values over the window: this season's ROS first, then the dynasty values (0 when missing). */
export function dynastyAssets(team: TradeTeamInput, d: DynastyPayload): DynastyAsset[] {
  const seasons = d.window?.seasons ?? 5;
  return team.players.map((p) => {
    const ros = team.ros.find((r) => r.id === p.id)?.ros ?? 0;
    const v = d.values.find((x) => x.id === p.id);
    return { id: p.id, name: p.name, kind: "player" as const, values: [ros, ...Array.from({ length: seasons - 1 }, (_, i) => v?.later[i] ?? 0)], ...(v ? { note: v.note, flags: v.flags } : {}) };
  });
}

const PICK_ID = "pick:";

const OFF_CAP = new Set(["two-way", "g-league"]);
const flip = (c: ResignChoice): ResignChoice => (c === "walk" ? "re-sign" : "walk");

/**
 * What the choice knows of each player (build C): mine from the board's card (its call, deal and quote), else my FODS
 * contract, else tonight's deal ends; theirs from their cap table, else tonight's deal ends. A two-way or G-League
 * contract (off the cap) and a deal not known are left as they were.
 */
function resignFacts(input: HawksTradeInput, side: "mine" | "theirs"): (a: DynastyAsset) => ResignFacts | undefined {
  const r = input.resign!;
  const cardOf = new Map((r.cards ?? []).filter((c) => c.fantraxId).map((c) => [c.fantraxId!, c]));
  const contracts = side === "mine" ? (input.me.cap?.units.flatMap((u) => u.contracts) ?? []) : (input.them.capTable?.contracts ?? []);
  return (a) => {
    const switched = r.switches?.[a.id];
    const card = side === "mine" ? cardOf.get(a.id) : undefined;
    const c = card ? undefined : contractFor(contracts, a.name);
    const through = card ? (card.kind === "two-way" ? undefined : card.through) : c ? (OFF_CAP.has(c.unit) ? undefined : dealThrough(c.years)) : r.through?.[a.id];
    if (!through) return undefined;
    return { through, ...(card ? { call: card.call, ...(card.quote ? { quote: card.quote } : {}) } : {}), ...(switched ? { switched } : {}) };
  };
}

function dynastyGrade(input: HawksTradeInput, alternatives = true): { grade?: NbaDynastyGrade; today?: NbaDynastyGrade; note?: string; resign?: ResignLine[] } {
  const { me, them } = input;
  if (!me.dynasty?.values.length) return { note: me.dynasty?.note ? `No dynasty values on the Hawks plan: ${me.dynasty.note}.` : "No dynasty values yet: they come with the next Hawks plan run." };
  if (!them.dynasty?.values.length) return { note: them.dynasty?.note ? `No dynasty values for ${them.name}: ${them.dynasty.note}.` : `${them.name} was read before dynasty values existed: read them again for the five-season grade.` };
  const d = me.dynasty;
  const window = d.window ?? { seasons: 5, decay: 0.9 };
  const seasons = Array.from({ length: window.seasons }, (_, i) => d.currentSeason + i);
  const todayWeights = seasons.map((_, i) => window.decay ** i);
  const weights = window.weights?.length === seasons.length ? window.weights : todayWeights;
  const picks: DynastyAsset[] = (me.cap?.picks ?? [])
    .filter((p) => input.givePicks.includes(pickKey(p)))
    .map((p) => {
      const row = d.picks.find((x) => x.year === p.year && x.round === p.round);
      return { id: PICK_ID + pickKey(p), name: `${p.year} ${p.round === 1 ? "1st" : "2nd"} (${p.from})`, kind: "pick" as const, values: row ? rankedPickValues(row.values, d.pickRanks, p, d.currentSeason, input.pickOwnerRank?.(p)) : seasons.map(() => 0) };
    });
  const theirPicks: DynastyAsset[] = (them.picks ?? [])
    .filter((p) => (input.getPicks ?? []).includes(pickKey(p)))
    .map((p) => {
      const row = d.picks.find((x) => x.year === p.year && x.round === p.round);
      return { id: PICK_ID + pickKey(p), name: `${p.year} ${p.round === 1 ? "1st" : "2nd"} (${p.from})`, kind: "pick" as const, values: row ? rankedPickValues(row.values, d.pickRanks, p, d.currentSeason, input.pickOwnerRank?.(p)) : seasons.map(() => 0) };
    });
  const gamesLeft = Math.max(0, ...me.ros.map((r) => r.gamesRemaining));
  // Re-sign or walk (build C): my side counts a player past his deal only if he re-signs; their side as before.
  const plan = (side: "mine" | "theirs", assets: DynastyAsset[]) => (input.resign ? planResign(assets, { side, seasons, ...(input.resign.rate ? { rate: input.resign.rate } : {}), facts: resignFacts(input, side) }) : { assets, entries: [] as ResignEntry[] });
  const myRaw = dynastyAssets(me, d);
  const theirRaw = dynastyAssets(them, them.dynasty);
  const myPlan = plan("mine", myRaw);
  const theirPlan = plan("theirs", theirRaw);
  const mine = { roster: [...myPlan.assets, ...picks], gives: [...input.give, ...picks.map((p) => p.id)] };
  const theirs = { roster: [...theirPlan.assets, ...theirPicks], gives: [...input.get, ...theirPicks.map((p) => p.id)] };
  // Their side as the brainstorm counts it, when tonight's map gives their timeline: their window, and their currency
  // (picks, rising young players: ages from each side's dynasty values) at the league's ×decay.
  const ages = new Map([...d.values, ...them.dynasty.values].filter((v) => v.age !== undefined).map((v) => [v.id, v.age!]));
  const rule = { currentSeason: `${d.currentSeason - 1}-${String(d.currentSeason % 100).padStart(2, "0")}`, competeSeason: input.competeSeason ?? DEFAULT_COMPETE_SEASON, rules: { weights }, gamesLeft };
  const theirWindow: TheirWindow | undefined = them.timeline
    ? { weights: timelineWeights(them.timeline, seasons.length), timeline: them.timeline, currency: { isCurrency: (a) => isCurrency(rule, { kind: a.kind, values: a.values, ...(ages.get(a.id) !== undefined ? { age: ages.get(a.id)! } : {}) }), weights: todayWeights } }
    : undefined;
  const grade = gradeNbaDynastyTrade(mine, theirs, { seasons, weights, gamesLeft, ...(theirWindow ? { theirs: theirWindow } : {}) });
  // Each traded player's choice, with the grade had he gone the other way ("show both numbers").
  const labels = seasons.map((s) => `${s - 1}-${String(s % 100).padStart(2, "0")}`);
  const traded = [...myPlan.entries.filter((e) => input.give.includes(e.id)).map((e) => ({ e, side: "give" as const })), ...theirPlan.entries.filter((e) => (input.get ?? []).includes(e.id)).map((e) => ({ e, side: "get" as const }))];
  const resign = traded.map(({ e, side }): ResignLine => {
    const other = alternatives ? dynastyGrade({ ...input, resign: { ...input.resign!, switches: { ...input.resign!.switches, [e.id]: flip(e.choice) } } }, false).grade : undefined;
    const raw = (side === "give" ? myRaw : theirRaw).find((a) => a.id === e.id)!;
    const re = e.choice === "re-sign" ? e.view : resignView(raw.values, { seasons, through: e.through, choice: "re-sign", ...(input.resign!.rate ? { rate: input.resign!.rate } : {}), ...(e.quote ? { quote: e.quote } : {}) });
    return { ...e, side, seasons: labels, perGame: grade.my.perGame, ...(other ? { otherPerGame: other.my.perGame } : {}), resignSalary: re.salary, ...(re.priced ? { resignPriced: re.priced } : {}) };
  });
  const extra = resign.length ? { resign } : {};
  if (weights === todayWeights) return { grade, ...extra };
  return { grade, today: gradeNbaDynastyTrade(mine, theirs, { seasons, weights: todayWeights, gamesLeft, ...(theirWindow ? { theirs: theirWindow } : {}) }), ...extra };
}

/**
 * The rank lookup for `pickOwnerRank` from tonight's league map: each team's `nowRank` by id, and the pick codes ("LAC")
 * to team ids from every team's Fantrax picks (FODS's picks carry the code only).
 */
export function pickOwnerRanks(map: ReadonlyArray<{ teamId: string; nowRank: number }>, picksByTeam: ReadonlyArray<ReadonlyArray<{ from: string; fromTeamId?: string }>>): (pick: { from: string; fromTeamId?: string }) => number | undefined {
  const rank = new Map(map.map((t) => [t.teamId, t.nowRank]));
  const code = new Map<string, string>();
  for (const picks of picksByTeam) for (const p of picks) if (p.fromTeamId) code.set(p.from, p.fromTeamId);
  return (p) => rank.get(p.fromTeamId ?? code.get(p.from) ?? "");
}

/** Their picks in the trade, as the cap check wants them. */
const theirGivesPicks = (input: HawksTradeInput): DraftPick[] => (input.them.picks ?? []).filter((p) => (input.getPicks ?? []).includes(pickKey(p))).map((p) => ({ year: p.year, round: p.round, from: p.from }));

/**
 * A contract's salary in one season as FODS showed it: the amount; 0 for a season FODS marks ended ("—") after a paid
 * one; undefined when FODS did not show it: no column for that season (the League Index cards carry this season only,
 * audit BUG-007), or no amount where one was due (a row the parser could not read, audit BUG-018). Never guessed as $0.
 */
export function seasonSalary(c: FodsContract, season: string): number | undefined {
  const i = c.years.findIndex((y) => y.season === season);
  if (i < 0) return undefined;
  const y = c.years[i]!;
  if (y.salary !== null) return y.salary;
  return c.years.slice(0, i).some((p) => p.salary !== null) ? 0 : undefined;
}
const onPayroll = (c: FodsContract | undefined) => !!c && (c.unit === "active" || c.unit === "ir");

export type ContractSource = "my-team" | "cap-table" | "rosters";

/** A name's contract: the first pool (in order) where exactly one contract carries it, with that pool's source. */
type ContractLookup = (name: string) => { contract: FodsContract; source: ContractSource } | undefined;
function lookupIn(...pools: Array<{ contracts: readonly FodsContract[] | undefined; source: ContractSource }>): ContractLookup {
  return (name) => {
    for (const p of pools) {
      const c = p.contracts ? contractFor(p.contracts, name) : undefined;
      if (c) return { contract: c, source: p.source };
    }
    return undefined;
  };
}

function contractFacts(side: ContractFact["side"], team: TradeTeamInput, ids: readonly string[], lookup: ContractLookup | undefined): ContractFact[] {
  return ids.map((id) => {
    const name = team.players.find((p) => p.id === id)?.name ?? id;
    const hit = lookup?.(name);
    const c = hit?.contract;
    if (!c) return { side, id, name, found: false, years: [], flags: [] };
    const paid = c.years.filter((y) => y.salary !== null);
    const last = paid.at(-1);
    // "Through" only when FODS shows the end: a season marked ended after the last paid one, or several season columns
    // (My Team). A League Index card shows this season alone, which says nothing about when the deal ends (audit BUG-007).
    const ends = !!last && (c.years.length > 1 || c.years.slice(c.years.indexOf(last) + 1).some((y) => y.salary === null));
    const flags = c.years.filter((y) => y.kind && y.kind !== "ufa-year").map((y) => `${y.season} ${y.kind!.replace(/-/g, " ")}`);
    return { side, id, name, found: true, source: hit!.source, unit: c.unit, salary: c.salary, years: c.years.map((y) => ({ season: y.season, salary: y.salary, ...(y.kind ? { kind: y.kind } : {}) })), ...(ends ? { through: last!.season } : {}), flags };
  });
}

/** A traded player on one side of the fee table: his FODS contract when one matched by name, and whether Fantrax has him in the G-League unit. */
interface FeeEntry {
  name: string;
  contract?: FodsContract;
  minors: boolean;
  /** This season's salary its sender keeps (it stays with the sender). */
  kept?: number;
}

/** What a traded player adds to (or takes off) a season's payroll: an amount, or why it is unknown. */
function payrollShare(e: FeeEntry, season: string, thisSeason: string): { amount: number } | { unknown: string } {
  if (!e.contract) return e.minors ? { amount: 0 } : { unknown: "no FODS contract by that name" };
  if (!onPayroll(e.contract)) return { amount: 0 }; // two-way and G-League contracts are not in FODS's payroll
  const s = seasonSalary(e.contract, season);
  // A kept share of this season's salary stays with the sender: it never leaves my books, or never reaches them.
  if (s !== undefined) return { amount: season === thisSeason ? s - (e.kept ?? 0) : s };
  return e.contract.years.some((y) => y.season === season) ? { unknown: "FODS shows no salary" } : { unknown: "FODS shows this season's salary only" };
}

/**
 * The fee table's rows in season order: every season with both sides' salaries known, and every season left out of
 * `fees` (`feesUnknown`) with what is known before the trade and the after columns empty, so the table shows each
 * season FODS lists and the notes below it say why a row has no "after".
 */
export type FeeTableRow = ({ known: true } & FeeChange) | { known: false; season: string; payrollBefore: number; feeBefore: number };

export function feeTableRows(result: Pick<HawksTradeResult, "fees" | "feesUnknown">): FeeTableRow[] {
  const rows: FeeTableRow[] = [
    ...result.fees.map((f) => ({ known: true as const, ...f })),
    ...(result.feesUnknown ?? []).map((u) => ({ known: false as const, season: u.season, payrollBefore: u.payrollBefore, feeBefore: u.feeBefore })),
  ];
  return rows.sort((a, b) => a.season.localeCompare(b.season));
}

/** A season left out of the fee table: what is known before the trade, and whose salary is not. */
export interface FeeUnknown {
  season: string;
  payrollBefore: number;
  feeBefore: number;
  unknown: Array<{ side: "give" | "get"; name: string; why: string }>;
}

/**
 * My payroll by FODS's season columns (the active unit's totals; this season on FODS's own count, `fodsPayroll`), less
 * what I send, plus what I get, and the fee. A
 * season where a traded player's salary is unknown is left out of the table (`unknown`), never counted at $0: the
 * partner's contracts come from the League Index cards, which show this season only (audit BUG-007).
 */
function feeChanges(cap: Cap, page: FodsCapPage, gives: readonly FeeEntry[], gets: readonly FeeEntry[]): { fees: FeeChange[]; unknown: FeeUnknown[] } {
  const active = page.units.find((u) => u.unit === "active");
  const fees: FeeChange[] = [];
  const unknown: FeeUnknown[] = [];
  const now = fodsPayroll(page, cap);
  page.seasons.forEach((season, i) => {
    const before = i === 0 && now !== undefined ? now : active?.totals?.[i];
    if (before === undefined) return;
    const out = gives.map((e) => ({ e, s: payrollShare(e, season, cap.season) }));
    const inc = gets.map((e) => ({ e, s: payrollShare(e, season, cap.season) }));
    const missing = [...out.map((x) => ({ ...x, side: "give" as const })), ...inc.map((x) => ({ ...x, side: "get" as const }))].flatMap(({ e, s, side }) => ("unknown" in s ? [{ side, name: e.name, why: s.unknown }] : []));
    if (missing.length) {
      unknown.push({ season, payrollBefore: before, feeBefore: taxBill(cap, before).fee, unknown: missing });
      return;
    }
    const sum = (xs: typeof out) => xs.reduce((t, { s }) => t + ("amount" in s ? s.amount : 0), 0);
    const after = before - sum(out) + sum(inc);
    fees.push({ season, payrollBefore: before, payrollAfter: after, feeBefore: taxBill(cap, before).fee, feeAfter: taxBill(cap, after).fee });
  });
  return { fees, unknown };
}

/** One line per set of seasons sharing the same unknown salaries: "2027-28, 2028-29: their salary unknown for ...". */
function unknownFeeNotes(unknown: readonly FeeUnknown[]): string[] {
  const groups = new Map<string, string[]>();
  for (const u of unknown) {
    const theirs = u.unknown.filter((x) => x.side === "get");
    const mine = u.unknown.filter((x) => x.side === "give");
    const list = (xs: typeof u.unknown) => xs.map((x) => `${x.name} (${x.why})`).join(", ");
    const who = [theirs.length ? `their salary unknown for ${list(theirs)}` : "", mine.length ? `my salary unknown for ${list(mine)}` : ""].filter(Boolean).join("; ");
    (groups.get(who) ?? groups.set(who, []).get(who)!).push(u.season);
  }
  return [...groups].map(([who, seasons]) => `${seasons.join(", ")}: ${who}, so payroll and fee after the trade are left out for ${seasons.length > 1 ? "those seasons" : "that season"} rather than counted at $0.`);
}

/** A G-League player has no rest-of-season value; he is added at 0 only when he is in the trade. */
function withMinors(team: TradeTeamInput, ids: readonly string[]): RosPlayerValue[] {
  const extra = ids
    .filter((id) => !team.ros.some((r) => r.id === id))
    .map((id) => team.players.find((p) => p.id === id))
    .filter((p): p is TradeTeamInput["players"][number] => !!p && p.status === "minors")
    .map((p) => ({ id: p.id, name: p.name, gamesRemaining: 0, perGame: 0, pPlay: 0, ros: 0, horizonGames: 0, horizon: 0, note: "G-League unit: no rest-of-season value" }));
  return [...team.ros, ...extra];
}

function capContract(team: TradeTeamInput, id: string, lookup: ContractLookup, kept?: KeptSalary, st?: KeptSalary): CapContract {
  const p = team.players.find((x) => x.id === id);
  const name = p?.name ?? id;
  const hit = lookup(name);
  const c = hit?.contract;
  // The deal's end from a page with every season (My Team, a cap table), for the DPE's expiring-contract rule.
  const through = c && hit.source !== "rosters" ? dealThrough(c.years) : undefined;
  // FODS's unit decides (its payroll counts the active unit only), as the worker's `contractOf` does (audit BUG-051);
  // Fantrax's minors status stands in only when FODS has no contract by that name, as in the fee table.
  const gLeague = c ? c.unit === "g-league" : p?.status === "minors";
  return { id, name, ...(c?.salary != null ? { salary: c.salary } : {}), ...(c?.unit === "two-way" ? { twoWay: true } : {}), ...(gLeague ? { gLeague: true } : {}), ...(p?.status === "ir" ? { ir: true } : {}), ...(kept?.id === id ? { withheld: kept.amount } : {}), ...(through ? { through } : {}), ...(st?.id === id ? { signAndTrade: { salary: st.amount } } : {}) };
}

/** A traded player Fantrax and FODS place in different units: which one the check follows (FODS's, audit BUG-051). */
function unitDisagreements(team: TradeTeamInput, ids: readonly string[], lookup: ContractLookup): string[] {
  const out: string[] = [];
  for (const id of ids) {
    const p = team.players.find((x) => x.id === id);
    const c = p ? lookup(p.name)?.contract : undefined;
    if (!p || !c) continue;
    const fodsG = c.unit === "g-league";
    const fantraxG = p.status === "minors";
    if (fodsG === fantraxG) continue;
    out.push(fodsG ? `${p.name}: FODS has him on the G-League unit but Fantrax shows him on the main roster; the check follows FODS (off the payroll).` : `${p.name}: Fantrax shows him in the minors but FODS has him on the ${c.unit} unit; the check follows FODS, whose payroll counts him.`);
  }
  return out;
}

/** A dollar amount typed on the form: a positive whole number of dollars, else nothing. */
const cashOf = (x: number | undefined) => (x !== undefined && Number.isFinite(x) && x > 0 ? Math.round(x) : undefined);

/** A kept amount only for a player in the trade, a positive number of dollars; anything else is said and left out. */
function keptIn(kept: KeptSalary | undefined, ids: readonly string[], team: TradeTeamInput, who: string, notes: string[]): KeptSalary | undefined {
  if (!kept) return undefined;
  const name = team.players.find((p) => p.id === kept.id)?.name ?? kept.id;
  if (!ids.includes(kept.id)) {
    notes.push(`${name} is not in the trade, so the salary ${who} keep${who === "I" ? "" : "s"} on him is left out.`);
    return undefined;
  }
  if (!(kept.amount > 0) || !Number.isFinite(kept.amount)) return undefined;
  return { id: kept.id, amount: Math.round(kept.amount) };
}

const mainRoster = (team: TradeTeamInput) => team.players.filter((p) => p.status === "active" || p.status === "reserve").length;

export function gradeHawksTrade(input: HawksTradeInput): HawksTradeResult {
  const { me, them } = input;
  const grade = gradeNbaTrade({ roster: withMinors(me, input.give), gives: input.give }, { roster: withMinors(them, input.get), gives: input.get });
  const dyn = dynastyGrade(input);
  const base = { grade, ...(dyn.grade ? { dynasty: dyn.grade } : {}), ...(dyn.today ? { dynastyToday: dyn.today } : {}), ...(dyn.note ? { dynastyNote: dyn.note } : {}), ...(dyn.resign?.length ? { resign: dyn.resign } : {}) };
  const salaryNotes: string[] = [];
  const block = them.rosters?.teams.find((t) => franchiseKey(t.name) === franchiseKey(them.name));
  // Their contracts: the cap table first (every season), then the Rosters page (this season only).
  const theirLookup = lookupIn({ contracts: them.capTable?.contracts, source: "cap-table" }, { contracts: block?.contracts, source: "rosters" });
  if (!input.ruleset?.cap || !me.cap) {
    salaryNotes.push("Salaries are not checked yet: they come from FODS's nightly read, which needs FODS_COOKIE on Trigger.dev (docs/SETUP.md §10).");
    return { ...base, salaryNotes, contracts: [...contractFacts("give", me, input.give, me.cap ? lookupIn({ contracts: me.cap.units.flatMap((u) => u.contracts), source: "my-team" }) : undefined), ...contractFacts("get", them, input.get, theirLookup)], fees: [], feeNotes: [] };
  }
  const myContracts = me.cap.units.flatMap((u) => u.contracts);
  const myLookup = lookupIn({ contracts: myContracts, source: "my-team" });
  let theirPayroll: number | undefined;
  if (!them.rosters) salaryNotes.push(`${them.name}'s salaries are not read yet (FODS's Rosters page).`);
  else if (!block) salaryNotes.push(`${them.name} was not found on FODS's Rosters page${them.rosters.verified ? "" : " (that read did not check out: a team missing or a count that did not match)"}.`);
  else if (block.payroll !== undefined) theirPayroll = block.payroll;
  else {
    const active = block.contracts.filter((c) => c.unit === "active" || c.unit === "ir");
    // A row FODS showed without a readable salary is unknown, not $0: summing it as 0 understated their payroll (audit BUG-018).
    const unread = active.filter((c) => c.salary === null);
    if (unread.length) salaryNotes.push(`${them.name}'s payroll is not known: FODS's Rosters page shows no total, and no salary for ${unread.map((c) => c.name).join(", ")}.`);
    else {
      theirPayroll = active.reduce((s, c) => s + c.salary!, 0);
      salaryNotes.push(`${them.name}'s payroll is the sum of this season's salaries in their 15-man unit on FODS's Rosters page (the page shows no total).`);
    }
  }
  const keep = keptIn(input.keep, input.give, me, "I", salaryNotes);
  const theyKeep = keptIn(input.theyKeep, input.get, them, them.name, salaryNotes);
  const st = keptIn(input.signAndTrade, input.give, me, "I", []);
  const theySt = keptIn(input.theySignAndTrade, input.get, them, them.name, []);
  const payroll = fodsPayroll(me.cap, input.ruleset.cap);
  // My mid-level as FODS shows it (none under the taxpayer MLE) and my G-League budget; theirs never read: their MLE is
  // taken as unused, and a trade that needs it is legal on that named condition (Kyle, Dec 5 2026: "Legal if MLE unused").
  const mine = myFodsBook(me.cap, { team: me.name, payroll: payroll ?? 0 });
  const theirMle = mleUnread(input.ruleset);
  const cash = cashOf(input.cash);
  const theirCash = cashOf(input.theirCash);
  const a: CapTradeSide = {
    team: me.name,
    payroll,
    gives: input.give.map((id) => capContract(me, id, myLookup, keep, st)),
    givesPicks: me.cap.picks.filter((p) => input.givePicks.includes(pickKey(p))).map((p) => ({ year: p.year, round: p.round, from: p.from })),
    ownedPicks: me.cap.picks.map((p) => ({ year: p.year, round: p.round, from: p.from })),
    mainRoster: mainRoster(me),
    ...(mine.mle ? { mle: mine.mle } : {}),
    ...(input.dpe ? { dpe: input.dpe } : {}),
    ...(mine.cashBudget !== undefined ? { cashBudget: mine.cashBudget } : {}),
    ...(cash ? { cash } : {}),
  };
  const b: CapTradeSide = {
    team: them.name,
    payroll: theirPayroll,
    gives: input.get.map((id) => capContract(them, id, theirLookup, theyKeep, theySt)),
    givesPicks: theirGivesPicks(input),
    ...(them.picks ? { ownedPicks: them.picks.map((p) => ({ year: p.year, round: p.round, from: p.from })) } : {}),
    mainRoster: mainRoster(them),
    ...(theirMle ? { mle: theirMle } : {}),
    ...(theirCash ? { cash: theirCash } : {}),
  };
  if (st || theySt) salaryNotes.push("A sign-and-trade is checked on the new contract's first year; the contracts, books and fee below still show the current contract.");
  salaryNotes.push(...unitDisagreements(me, input.give, myLookup), ...unitDisagreements(them, input.get, theirLookup));
  const check = checkTradeSalary(input.ruleset, { date: input.date, a, b });
  const thisSeason = input.ruleset.cap.season;
  // A kept amount the check counts (on the payroll, within the CBA's share) is the one the books and the fee count.
  const counted = (k: KeptSalary | undefined, side: CapTradeSide) => {
    const c = k ? side.gives.find((x) => x.id === k.id) : undefined;
    return c && !c.twoWay && !c.gLeague && c.salary !== undefined && k!.amount <= input.ruleset!.cap!.withholdMaxShare.value * c.salary ? k : undefined;
  };
  const myKeep = counted(keep, a);
  const theirKeep = counted(theyKeep, b);
  const withKept = (facts: ContractFact[], k: KeptSalary | undefined) => facts.map((f) => (k && f.id === k.id && f.found ? { ...f, kept: { season: thisSeason, amount: k.amount } } : f));
  const contracts = [...withKept(contractFacts("give", me, input.give, myLookup), myKeep), ...withKept(contractFacts("get", them, input.get, theirLookup), theirKeep)];
  const entry = (team: TradeTeamInput, id: string, lookup: ContractLookup, k: KeptSalary | undefined): FeeEntry => {
    const p = team.players.find((x) => x.id === id);
    const name = p?.name ?? id;
    const c = lookup(name)?.contract;
    return { name, ...(c ? { contract: c } : {}), minors: p?.status === "minors", ...(k?.id === id ? { kept: k.amount } : {}) };
  };
  const gives = input.give.map((id) => entry(me, id, myLookup, myKeep));
  const gets = input.get.map((id) => entry(them, id, theirLookup, theirKeep));
  const feeNotes: string[] = ["League fee at today's tiers for every season (later seasons' lines are not set yet); payroll by FODS's season totals."];
  const unmatched = gets.filter((e) => !e.contract && !e.minors);
  if (unmatched.length) feeNotes.push(`${them.name}'s contracts for ${unmatched.map((e) => e.name).join(", ")} are not read: what they would add is unknown.`);
  const fee = feeChanges(input.ruleset.cap, me.cap, gives, gets);
  feeNotes.push(...unknownFeeNotes(fee.unknown));
  return { ...base, check, salaryNotes, contracts, fees: fee.fees, ...(fee.unknown.length ? { feesUnknown: fee.unknown } : {}), feeNotes };
}

/** The verdict word and its tone for the page. */
export function verdictTone(v: TradeCheck["verdict"] | NbaTradeGrade["verdict"]): "good" | "bad" | "warn" {
  return v === "legal" || v === "accept" ? "good" : v === "illegal" || v === "reject" ? "bad" : "warn";
}

// ---- The change to Kyle's books, by season (Kyle, Nov 25 2026: "Contracts + grade") ----

/** A year that commits no salary, as FODS colours it: a cap hold, a qualifying offer, a free-agent year. */
const HOLD_KINDS = new Set(["cap-hold", "qualifying-offer", "qo-extended"]);

/** One season of the trade's change to Kyle's books: incoming less outgoing salary, the holds shown apart. */
export interface BooksRow {
  season: string;
  /** Salary leaving (what I give), committed in this season. */
  out: number;
  /** Salary arriving (what I get). */
  in: number;
  /** `in` − `out`: what the trade adds to my payroll that season. */
  net: number;
  /** Every traded salary is known for this season. */
  known: boolean;
  /** Who is unknown for this season, and why. */
  unknown: Array<{ name: string; why: string }>;
  /** Cap holds and qualifying offers in the trade: renounceable, so not counted. */
  holds: Array<{ side: "give" | "get"; name: string; amount: number; kind: string }>;
  /** Option years counted in `in` / `out`: whoever holds the option decides. */
  options: Array<{ side: "give" | "get"; name: string; kind: string }>;
}

/**
 * The trade's change to my books by season, from each traded contract's years: committed salary in minus out; a cap
 * hold or a qualifying offer is listed as renounceable and never counted; a G-League or two-way contract is off the
 * cap; a season a contract's page does not show (the Rosters page shows this season only) is unknown, never $0. Seasons
 * run from the first any contract shows to the last with a salary, a hold or an unknown.
 */
export function booksBySeason(contracts: readonly ContractFact[]): BooksRow[] {
  const found = contracts.filter((c) => c.found);
  const all = [...new Set(found.flatMap((c) => c.years.map((y) => y.season)))].sort();
  // A contract ends at a season shown ended ("—" after a paid one), a free-agent year or a hold: a later season the page
  // does not show is then nothing; before that, one it does not show is unknown (it may hold a salary).
  const ended = (c: ContractFact, season: string) => c.years.some((y, k) => y.season < season && (y.kind === "ufa-year" || (y.kind && HOLD_KINDS.has(y.kind)) || (y.salary === null && c.years.slice(0, k).some((p) => p.salary !== null))));
  const unshown = (c: ContractFact, season: string) => !c.years.some((y) => y.season === season) && !ended(c, season);
  // The last season with a salary or a hold, or one a contract's page leaves unknown: never cut short.
  const lastWith = all.reduce((last, s, i) => (found.some((c) => c.years.some((y) => y.season === s && y.salary !== null) || unshown(c, s)) ? i : last), -1);
  const seasons = all.slice(0, lastWith + 1);
  return seasons.map((season) => {
    const row: BooksRow = { season, out: 0, in: 0, net: 0, known: true, unknown: [], holds: [], options: [] };
    for (const c of contracts) {
      if (!c.found) {
        row.unknown.push({ name: c.name, why: "no FODS contract by that name" });
        continue;
      }
      const i = c.years.findIndex((y) => y.season === season);
      if (i < 0) {
        if (unshown(c, season)) row.unknown.push({ name: c.name, why: c.source === "rosters" ? "FODS's Rosters page shows this season only" : "FODS shows no column for this season" });
        continue;
      }
      const y = c.years[i]!;
      if (y.salary === null) continue;
      if (y.kind && HOLD_KINDS.has(y.kind)) {
        row.holds.push({ side: c.side, name: c.name, amount: y.salary, kind: y.kind });
        continue;
      }
      if (c.unit === "g-league" || c.unit === "two-way") continue;
      if (y.kind === "team-option" || y.kind === "player-option") row.options.push({ side: c.side, name: c.name, kind: y.kind });
      // A kept share stays with the sender that season: it never leaves my books, or never reaches them.
      const amount = c.kept?.season === season ? y.salary - c.kept.amount : y.salary;
      if (c.side === "give") row.out += amount;
      else row.in += amount;
    }
    row.net = row.in - row.out;
    row.known = row.unknown.length === 0;
    return row;
  });
}

// ---- The Red Team's case against (charter Agent 8): templates over the numbers on the page, no model ----

export interface RedTeamInput {
  result: HawksTradeResult;
  books: readonly BooksRow[];
  theirName: string;
  /** Kyle's compete season (2030 = 2029-30, front-office.json). */
  competeSeason?: number;
  /** The cap block of the latest FODS read, for the band each side of my payroll falls in. */
  cap?: Cap;
  /** Ages of the players I would get (their dynasty values), by id. */
  ages?: ReadonlyMap<string, number>;
  /** The offer's timing notes ("after 12/1" on a player) and what it could not match. */
  notes?: ReadonlyArray<{ text: string; about?: string }>;
  unresolved?: ReadonlyArray<{ text: string; why: string }>;
}

const seasonOfYear = (y: number) => `${y - 1}-${String(y % 100).padStart(2, "0")}`;
const signedMoney = (x: number) => `${x >= 0 ? "+" : "−"}${money(Math.abs(x))}`;

/**
 * The strongest plain case against the trade from what the page already shows: the seasons it loses value, the salary
 * it adds in the compete season and the options in it, the league fee and the tax line, the CBA's open points, a player
 * who cannot be traded yet, age by the compete season, the other side gaining more, and what is not known. Facts only;
 * attack, never an alternative (the charter's Red Team).
 */
export function redTeamCase(i: RedTeamInput): string[] {
  const { result, books } = i;
  const out: string[] = [];
  const d = result.dynasty;
  if (d) {
    const losing = d.seasons.map((s, k) => ({ s, delta: d.my.bySeason[k]!.delta })).filter((x) => x.delta < 0);
    if (losing.length) out.push(`It costs you lineup value in ${losing.map((x) => `${seasonOfYear(x.s)} (${x.delta.toFixed(0)})`).join(", ")} by these numbers.`);
    if (d.their.perGame > d.my.perGame && d.their.perGame > 0) out.push(`${i.theirName} gains more than you by these numbers (${d.their.perGame >= 0 ? "+" : ""}${d.their.perGame.toFixed(2)} a game against ${d.my.perGame >= 0 ? "+" : ""}${d.my.perGame.toFixed(2)}): what do they see that the model does not?`);
  } else if (result.grade.my.delta < 0) out.push(`It costs you ${(-result.grade.my.delta).toFixed(0)} lineup points this season by these numbers.`);
  const compete = i.competeSeason !== undefined ? seasonOfYear(i.competeSeason) : undefined;
  const row = compete ? books.find((b) => b.season === compete) : undefined;
  if (row && row.net > 0) {
    const incoming = result.contracts.filter((c) => c.side === "get" && c.years.some((y) => y.season === compete && y.salary && !(y.kind && HOLD_KINDS.has(y.kind))));
    out.push(`It adds ${money(row.net)} to ${compete}, the compete season${incoming.length ? ` (${incoming.map((c) => c.name).join(", ")})` : ""}, when the room counts most.`);
  }
  const lastIn = result.contracts.filter((c) => c.side === "get").flatMap((c) => c.years.filter((y) => y.kind === "player-option").map((y) => `${c.name}'s ${y.season} is a player option: he decides, not you`));
  out.push(...lastIn.map((x) => `${x}.`));
  const fee = result.fees.find((f) => f.feeAfter > f.feeBefore + 0.005);
  if (fee) out.push(`It raises the league fee in ${fee.season}: $${fee.feeBefore.toFixed(2)} → $${fee.feeAfter.toFixed(2)}.`);
  const mine = result.check?.sides[0];
  if (i.cap && mine?.payrollBefore !== undefined && mine.payrollAfter !== undefined) {
    const before = capBand(i.cap, mine.payrollBefore);
    const after = capBand(i.cap, mine.payrollAfter);
    if (before !== after && mine.payrollAfter > mine.payrollBefore) out.push(`It moves you from ${CAP_BAND_LABEL[before]} to ${CAP_BAND_LABEL[after]} this season (${money(mine.payrollBefore)} → ${money(mine.payrollAfter)}).`);
  }
  if (mine?.keeps) out.push(`You keep ${money(mine.keeps)} of the salary you send: dead money on your payroll this season${mine.feeAfter !== undefined && mine.feeBefore !== undefined && mine.feeAfter > mine.feeBefore + 0.005 ? `, and the fee goes $${mine.feeBefore.toFixed(2)} → $${mine.feeAfter.toFixed(2)}` : ""}.`);
  const check = result.check;
  if (check?.verdict === "illegal") out.push(`The Capologist's check says illegal: ${check.findings.filter((f) => f.level === "illegal").map((f) => f.text).join("; ") || check.sides.filter((s) => s.verdict === "illegal").map((s) => s.rule).join("; ")}.`);
  for (const f of check?.findings.filter((x) => x.level === "unclear") ?? []) out.push(`Unclear under the CBA: ${f.text}.`);
  // A timing note on a player in this trade (the offer's "(after 12/1)"): the version cannot be made before it.
  const inTrade = new Set(result.contracts.map((c) => c.name));
  for (const n of (i.notes ?? []).filter((x) => !x.about || inTrade.has(x.about))) out.push(`${n.about ? `${n.about} comes` : "It comes"} "${n.text}": until then this version cannot be made as written.`);
  for (const c of result.contracts.filter((x) => x.side === "get")) {
    const age = i.ages?.get(c.id);
    const d0 = result.dynasty?.seasons[0];
    if (age !== undefined && i.competeSeason !== undefined && d0 !== undefined && age + (i.competeSeason - d0) >= 30) out.push(`${c.name} is ${age} now and ${age + (i.competeSeason - d0)} in ${compete}.`);
  }
  const unknown = books.filter((b) => !b.known);
  if (unknown.length) out.push(`Salaries unknown in ${unknown.map((b) => b.season).join(", ")} (${[...new Set(unknown.flatMap((b) => b.unknown.map((u) => u.name)))].join(", ")}): the books here are partial.`);
  if (i.unresolved?.length) out.push(`Not matched in the post, left out of every version: ${i.unresolved.map((u) => u.text).join(", ")}.`);
  return out;
}

/** A books row's change in words: "+$51.9M". */
export const booksChange = (r: BooksRow) => signedMoney(r.net);

// ---- A Slack offer on the page ----

/** The offer's cap-table contracts (their side), as the grade reads them before the Rosters page. */
export function offerCapTable(offer: Pick<TradeOffer, "contracts">): CapTableContracts | undefined {
  const rows = (offer.contracts ?? []).filter((c) => c.side === "get" && c.source === "cap-table");
  if (!rows.length) return undefined;
  const contracts: FodsContract[] = rows.map((c) => ({ id: c.id, name: c.name, tags: [], unit: (c.unit ?? "active") as FodsContract["unit"], salary: c.salary ?? c.years[0]?.salary ?? null, years: c.years.map((y) => ({ season: y.season, salary: y.salary, ...(y.kind ? { kind: y.kind as NonNullable<FodsContract["years"][number]["kind"]> } : {}) })) }));
  return { contracts, at: rows.map((c) => c.at ?? "").sort()[0]! };
}

/** Which of the offer's versions the page's give / get / picks are (the same sets), or -1. */
export function offerVersionIndex(offer: Pick<TradeOffer, "versions">, q: { give: readonly string[]; get: readonly string[]; givePicks: readonly string[]; getPicks: readonly string[] }): number {
  const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));
  return offer.versions.findIndex((v) => same(v.give, q.give) && same(v.get, q.get) && same(v.givePicks, q.givePicks) && same(v.getPicks, q.getPicks));
}
