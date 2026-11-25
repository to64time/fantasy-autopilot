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
import { type Timeline, timelineWeights } from "@fa/planner/nba-league";
import { type PickRankRatios, rankedPickValues } from "@fa/planner/nba-pick-ranks";
import { type DynastyAsset, type NbaDynastyGrade, type NbaTradeGrade, type RosPlayerValue, type TheirWindow, gradeNbaDynastyTrade, gradeNbaTrade } from "@fa/planner/nba-trade";
import { type Cap, type CapContract, type CapSheet, type CapTradeSide, type DraftPick, type Ruleset, type TradeCheck, capSheet, checkTradeSalary, stepienGaps, taxBill } from "@fa/rules";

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
  sheet: CapSheet;
  /** FODS's own space figure beside the CBA's line, where they differ by more than a dollar. */
  disagreements: Array<{ line: string; fods: number; cba: number }>;
  stepienGaps: Array<[number, number]>;
  contracts: FodsContract[];
}

export function capView(page: FodsCapPage, cap: Cap): CapView | undefined {
  if (page.payroll === undefined) return undefined;
  const sheet = capSheet(cap, page.payroll);
  const fods: Record<string, number | undefined> = { softCap: page.space.softCap, luxuryTax: page.space.luxuryTax, apron1: page.space.apron1, apron2: page.space.apron2 };
  const disagreements = sheet.lines.filter((l) => fods[l.id] !== undefined && Math.abs(fods[l.id]! - l.room) > 1).map((l) => ({ line: l.label, fods: fods[l.id]!, cba: l.room }));
  const picks: DraftPick[] = page.picks.map((p) => ({ year: p.year, round: p.round, from: p.from }));
  return { sheet, disagreements, stepienGaps: stepienGaps(cap, picks), contracts: page.units.flatMap((u) => u.contracts) };
}

/**
 * The contracts and the Stepien check from the page itself (audit BUG-179): neither needs FODS's payroll total, which
 * `capView` needs for the sheet. `stepien` is left out (not checked) when the ruleset has no cap block or its cap does
 * not apply the rule; `through` is the last draft the check covers.
 */
export function capFacts(page: FodsCapPage, cap: Cap | undefined): { contracts: FodsContract[]; stepien?: { gaps: Array<[number, number]>; through: number } } {
  const contracts = page.units.flatMap((u) => u.contracts);
  if (!cap?.picks.stepien) return { contracts };
  const picks: DraftPick[] = page.picks.map((p) => ({ year: p.year, round: p.round, from: p.from }));
  return { contracts, stepien: { gaps: stepienGaps(cap, picks), through: Number(cap.season.slice(0, 4)) + cap.picks.yearsOut } };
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
  them: TradeTeamInput & { rosters?: FodsRostersPage; timeline?: Timeline };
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
   * A pick's original team's rank on tonight's league map (this season's lineup value, 1 = best): a first this season or
   * next is priced by it (B2, nba-dynasty-v1.3, `pickOwnerRanks`); without it every pick keeps its round's value.
   */
  pickOwnerRank?: (pick: { from: string; fromTeamId?: string }) => number | undefined;
}

/** One traded player's contract as FODS shows it (facts beside the grade, Kyle Oct 27 2026). */
export interface ContractFact {
  side: "give" | "get";
  id: string;
  name: string;
  found: boolean;
  salary?: number | null;
  years: Array<{ season: string; salary: number | null; kind?: string }>;
  /** The last season with a salary. */
  through?: string;
  /** Option, QO and cap-hold years, as FODS colours them. */
  flags: string[];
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

function dynastyGrade(input: HawksTradeInput): { grade?: NbaDynastyGrade; today?: NbaDynastyGrade; note?: string } {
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
  const mine = { roster: [...dynastyAssets(me, d), ...picks], gives: [...input.give, ...picks.map((p) => p.id)] };
  const theirs = { roster: [...dynastyAssets(them, them.dynasty), ...theirPicks], gives: [...input.get, ...theirPicks.map((p) => p.id)] };
  // Their side as the brainstorm counts it, when tonight's map gives their timeline: their window, and their currency
  // (picks, rising young players: ages from each side's dynasty values) at the league's ×decay.
  const ages = new Map([...d.values, ...them.dynasty.values].filter((v) => v.age !== undefined).map((v) => [v.id, v.age!]));
  const rule = { currentSeason: `${d.currentSeason - 1}-${String(d.currentSeason % 100).padStart(2, "0")}`, competeSeason: input.competeSeason ?? DEFAULT_COMPETE_SEASON, rules: { weights }, gamesLeft };
  const theirWindow: TheirWindow | undefined = them.timeline
    ? { weights: timelineWeights(them.timeline, seasons.length), timeline: them.timeline, currency: { isCurrency: (a) => isCurrency(rule, { kind: a.kind, values: a.values, ...(ages.get(a.id) !== undefined ? { age: ages.get(a.id)! } : {}) }), weights: todayWeights } }
    : undefined;
  const grade = gradeNbaDynastyTrade(mine, theirs, { seasons, weights, gamesLeft, ...(theirWindow ? { theirs: theirWindow } : {}) });
  if (weights === todayWeights) return { grade };
  return { grade, today: gradeNbaDynastyTrade(mine, theirs, { seasons, weights: todayWeights, gamesLeft, ...(theirWindow ? { theirs: theirWindow } : {}) }) };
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

function contractFacts(side: ContractFact["side"], team: TradeTeamInput, ids: readonly string[], contracts: readonly FodsContract[] | undefined): ContractFact[] {
  return ids.map((id) => {
    const name = team.players.find((p) => p.id === id)?.name ?? id;
    const c = contracts ? contractFor(contracts, name) : undefined;
    if (!c) return { side, id, name, found: false, years: [], flags: [] };
    const paid = c.years.filter((y) => y.salary !== null);
    const last = paid.at(-1);
    // "Through" only when FODS shows the end: a season marked ended after the last paid one, or several season columns
    // (My Team). A League Index card shows this season alone, which says nothing about when the deal ends (audit BUG-007).
    const ends = !!last && (c.years.length > 1 || c.years.slice(c.years.indexOf(last) + 1).some((y) => y.salary === null));
    const flags = c.years.filter((y) => y.kind && y.kind !== "ufa-year").map((y) => `${y.season} ${y.kind!.replace(/-/g, " ")}`);
    return { side, id, name, found: true, salary: c.salary, years: c.years.map((y) => ({ season: y.season, salary: y.salary, ...(y.kind ? { kind: y.kind } : {}) })), ...(ends ? { through: last!.season } : {}), flags };
  });
}

/** A traded player on one side of the fee table: his FODS contract when one matched by name, and whether Fantrax has him in the G-League unit. */
interface FeeEntry {
  name: string;
  contract?: FodsContract;
  minors: boolean;
}

/** What a traded player adds to (or takes off) a season's payroll: an amount, or why it is unknown. */
function payrollShare(e: FeeEntry, season: string): { amount: number } | { unknown: string } {
  if (!e.contract) return e.minors ? { amount: 0 } : { unknown: "no FODS contract by that name" };
  if (!onPayroll(e.contract)) return { amount: 0 }; // two-way and G-League contracts are not in FODS's payroll
  const s = seasonSalary(e.contract, season);
  if (s !== undefined) return { amount: s };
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
 * My payroll by FODS's season columns (the active unit's totals), less what I send, plus what I get, and the fee. A
 * season where a traded player's salary is unknown is left out of the table (`unknown`), never counted at $0: the
 * partner's contracts come from the League Index cards, which show this season only (audit BUG-007).
 */
function feeChanges(cap: Cap, page: FodsCapPage, gives: readonly FeeEntry[], gets: readonly FeeEntry[]): { fees: FeeChange[]; unknown: FeeUnknown[] } {
  const active = page.units.find((u) => u.unit === "active");
  const fees: FeeChange[] = [];
  const unknown: FeeUnknown[] = [];
  page.seasons.forEach((season, i) => {
    const before = i === 0 && page.payroll !== undefined ? page.payroll : active?.totals?.[i];
    if (before === undefined) return;
    const out = gives.map((e) => ({ e, s: payrollShare(e, season) }));
    const inc = gets.map((e) => ({ e, s: payrollShare(e, season) }));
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

function capContract(team: TradeTeamInput, id: string, contracts: readonly FodsContract[] | undefined): CapContract {
  const p = team.players.find((x) => x.id === id);
  const name = p?.name ?? id;
  const c = contracts ? contractFor(contracts, name) : undefined;
  return { id, name, ...(c?.salary != null ? { salary: c.salary } : {}), ...(c?.unit === "two-way" ? { twoWay: true } : {}), ...(c?.unit === "g-league" || p?.status === "minors" ? { gLeague: true } : {}), ...(p?.status === "ir" ? { ir: true } : {}) };
}

const mainRoster = (team: TradeTeamInput) => team.players.filter((p) => p.status === "active" || p.status === "reserve").length;

export function gradeHawksTrade(input: HawksTradeInput): HawksTradeResult {
  const { me, them } = input;
  const grade = gradeNbaTrade({ roster: withMinors(me, input.give), gives: input.give }, { roster: withMinors(them, input.get), gives: input.get });
  const dyn = dynastyGrade(input);
  const base = { grade, ...(dyn.grade ? { dynasty: dyn.grade } : {}), ...(dyn.today ? { dynastyToday: dyn.today } : {}), ...(dyn.note ? { dynastyNote: dyn.note } : {}) };
  const salaryNotes: string[] = [];
  if (!input.ruleset?.cap || !me.cap) {
    salaryNotes.push("Salaries are not checked yet: they come from FODS's nightly read, which needs FODS_COOKIE on Trigger.dev (docs/SETUP.md §10).");
    return { ...base, salaryNotes, contracts: [...contractFacts("give", me, input.give, undefined), ...contractFacts("get", them, input.get, undefined)], fees: [], feeNotes: [] };
  }
  const myContracts = me.cap.units.flatMap((u) => u.contracts);
  const block = them.rosters?.teams.find((t) => franchiseKey(t.name) === franchiseKey(them.name));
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
  const a: CapTradeSide = {
    team: me.name,
    payroll: me.cap.payroll,
    gives: input.give.map((id) => capContract(me, id, myContracts)),
    givesPicks: me.cap.picks.filter((p) => input.givePicks.includes(pickKey(p))).map((p) => ({ year: p.year, round: p.round, from: p.from })),
    ownedPicks: me.cap.picks.map((p) => ({ year: p.year, round: p.round, from: p.from })),
    mainRoster: mainRoster(me),
  };
  const b: CapTradeSide = {
    team: them.name,
    payroll: theirPayroll,
    gives: input.get.map((id) => capContract(them, id, block?.contracts)),
    givesPicks: theirGivesPicks(input),
    ...(them.picks ? { ownedPicks: them.picks.map((p) => ({ year: p.year, round: p.round, from: p.from })) } : {}),
    mainRoster: mainRoster(them),
  };
  const check = checkTradeSalary(input.ruleset, { date: input.date, a, b });
  const contracts = [...contractFacts("give", me, input.give, myContracts), ...contractFacts("get", them, input.get, block?.contracts)];
  const entry = (team: TradeTeamInput, id: string, pool: readonly FodsContract[] | undefined): FeeEntry => {
    const p = team.players.find((x) => x.id === id);
    const name = p?.name ?? id;
    const c = pool ? contractFor(pool, name) : undefined;
    return { name, ...(c ? { contract: c } : {}), minors: p?.status === "minors" };
  };
  const gives = input.give.map((id) => entry(me, id, myContracts));
  const gets = input.get.map((id) => entry(them, id, block?.contracts));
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
