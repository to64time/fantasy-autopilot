/**
 * The Hawks' cap sheet and trade grade, shaped for the pages from the snapshots the worker stores (no live data on
 * Vercel): the latest plan (my roster and rest-of-season values), the trade partner's values (`hawks-team-values`),
 * FODS's My Team (my salaries, picks and the ruleset the read was made with) and FODS's Rosters page (theirs). Pure,
 * so it is tested without a database. Grade only: Kyle posts every trade on WordPress and makes it on Fantrax himself.
 */
import type { FodsCapPage, FodsContract, FodsRostersPage } from "@fa/connector-fods";
import { type NbaTradeGrade, type RosPlayerValue, gradeNbaTrade } from "@fa/planner/nba-trade";
import { type Cap, type CapContract, type CapSheet, type CapTradeSide, type DraftPick, type Ruleset, type TradeCheck, capSheet, checkTradeSalary, stepienGaps } from "@fa/rules";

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

export const pickKey = (p: { year: number; round: 1 | 2; from: string }) => `${p.year}|${p.round}|${p.from}`;

export interface TradeTeamInput {
  name: string;
  /** Everyone on the roster: main roster, IR and the G-League unit (`minors`). */
  players: Array<{ id: string; name: string; status: "active" | "reserve" | "ir" | "minors" }>;
  ros: readonly RosPlayerValue[];
}

export interface HawksTradeInput {
  date: string;
  me: TradeTeamInput & { cap?: FodsCapPage };
  them: TradeTeamInput & { rosters?: FodsRostersPage };
  give: readonly string[];
  get: readonly string[];
  givePicks: readonly string[];
  /** The ruleset of the latest FODS read (its `cap` block); without one the salaries are not checked. */
  ruleset?: Ruleset;
}

export interface HawksTradeResult {
  grade: NbaTradeGrade;
  check?: TradeCheck;
  /** Why the salaries were not checked, or how their side's payroll was taken. */
  salaryNotes: string[];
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
  const salaryNotes: string[] = [];
  if (!input.ruleset?.cap || !me.cap) {
    salaryNotes.push("Salaries are not checked yet: they come from FODS's nightly read, which needs FODS_COOKIE on Trigger.dev (docs/SETUP.md §10).");
    return { grade, salaryNotes };
  }
  const myContracts = me.cap.units.flatMap((u) => u.contracts);
  const block = them.rosters?.teams.find((t) => franchiseKey(t.name) === franchiseKey(them.name));
  let theirPayroll: number | undefined;
  if (!them.rosters) salaryNotes.push(`${them.name}'s salaries are not read yet (FODS's Rosters page).`);
  else if (!block) salaryNotes.push(`${them.name} was not found on FODS's Rosters page (its parser is unverified until a real page has been checked).`);
  else if (block.payroll !== undefined) theirPayroll = block.payroll;
  else {
    const active = block.contracts.filter((c) => c.unit === "active" || c.unit === "ir");
    theirPayroll = active.reduce((s, c) => s + (c.salary ?? 0), 0);
    salaryNotes.push(`${them.name}'s payroll is the sum of this season's salaries in their 15-man unit on FODS's Rosters page (the page shows no total).`);
  }
  const a: CapTradeSide = {
    team: me.name,
    payroll: me.cap.payroll,
    gives: input.give.map((id) => capContract(me, id, myContracts)),
    givesPicks: me.cap.picks.filter((p) => input.givePicks.includes(pickKey(p))).map((p) => ({ year: p.year, round: p.round, from: p.from })),
    ownedPicks: me.cap.picks.map((p) => ({ year: p.year, round: p.round, from: p.from })),
    mainRoster: mainRoster(me),
  };
  const b: CapTradeSide = { team: them.name, payroll: theirPayroll, gives: input.get.map((id) => capContract(them, id, block?.contracts)), mainRoster: mainRoster(them) };
  const check = checkTradeSalary(input.ruleset, { date: input.date, a, b });
  return { grade, check, salaryNotes };
}

/** The verdict word and its tone for the page. */
export function verdictTone(v: TradeCheck["verdict"] | NbaTradeGrade["verdict"]): "good" | "bad" | "warn" {
  return v === "legal" || v === "accept" ? "good" : v === "illegal" || v === "reject" ? "bad" : "warn";
}
