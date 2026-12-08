/**
 * The Hawks' 2027 offseason plan (Contracts & Development and the Capologist, docs/HAWKS-FRONT-OFFICE.md; Kyle's
 * picks of Nov 23 2026 and every rule's source in docs/OFFSEASON-PLANNER.md). Pure: the worker hands it the contracts
 * board's cards (FODS's contracts with their values, keeper flags and worth at the league's going rate), the cap block,
 * FODS's exceptions, the Hawks' picks with their original teams' ranks, and every team's cap table with its values; it
 * returns next season's books under three scenarios, against this season's lines and lines grown 7%, the picks' rookie
 * salaries, and the league's free-agent class. Nothing here is a move: every option, QO, renouncement, re-signing,
 * signing and trade is Kyle's to make and post on WordPress.
 */
import { type Cap, type CapBand, CAP_BAND_LABEL, capSheet } from "@fa/rules";
import { daysUntil } from "./calendar";
import { type BoardContractInput, type BoardValue, type ContractCard, type ContractKind, type GoingRate, contractKind, rateWorth, rookieOptionDue, seasonEnd, seasonText } from "./contracts";
import { nbaNameKey } from "./league";

/** The CBA's 2nd-round first-year salary (Pg. 11). */
export const SECOND_ROUND_FIRST_YEAR = 2_000_000;
/** Kyle's two cases for next season's lines (Nov 23 2026: "Both, side by side"). */
export const OFFSEASON_GROWTH = [0, 0.07] as const;

export type NextStatus = "contract" | "team-option" | "player-option" | "cap-hold" | "qualifying-offer" | "none";
export type OffseasonAction = "keep" | "exercise" | "decline" | "player-choice" | "re-sign" | "renounce" | "qualify" | "no-qo" | "none";

export const ACTION_LABEL: Record<OffseasonAction, string> = {
  keep: "Keep",
  exercise: "Exercise the option",
  decline: "Decline the option",
  "player-choice": "His option",
  "re-sign": "Re-sign (Bird rights)",
  renounce: "Renounce the hold",
  qualify: "Make the QO",
  "no-qo": "No QO",
  none: "Gone",
};

export interface OffseasonRow {
  id: string;
  name: string;
  unit: string;
  kind: ContractKind;
  /** His 2027-28 status on FODS, and the amount FODS lists for it (hold, option, QO or salary). */
  status: NextStatus;
  listed: number;
  action: OffseasonAction;
  /** What he costs next season under the plan (0 when let go). */
  cost: number;
  /** The plan's price is his worth at the going rate (a re-signing, an RFA's new deal), not a listed amount. */
  priced?: boolean;
  /** Kyle already decided it (`offseason.decided`). */
  decided?: boolean;
  /** A first-round rookie option past this day (`rookieOptionDue`): left undecided it was accepted, so every scenario counts it. */
  pastDue?: string;
  /** Bird rights after the plan: kept (re-signed, held, qualified) or given up (renounced). */
  bird?: "kept" | "given-up";
  keeper?: boolean;
  /** Next season's value and the compete season's (82-game points). */
  next?: number;
  compete?: number;
  worth?: number;
  why: string;
}

export interface OffseasonPick {
  year: number;
  round: 1 | 2;
  /** The original owner's code. */
  from: string;
  /** The original team's place in today's standings (1 = best), when known. */
  fromRank?: number;
  /** The slot: the draft board's expected slot when it has the pick (finish odds and the lottery), else by today's standings (worst first; no lottery). */
  slot?: number;
  /** From the draft board: the expected slot (1-60, a decimal) and the 10th to 90th percentile. */
  expectedSlot?: number;
  range?: [number, number];
  /** First-year salary in each growth case (index as `OFFSEASON_GROWTH`). */
  salary: number[];
  note: string;
}

export interface RookieScale {
  /** The class's season ("2026-27"): its first-year salaries. */
  season: string;
  /** First-year salary by slot, highest first (index 0 = slot 1). */
  bySlot: number[];
  note: string;
}

export interface ScenarioCase {
  growth: number;
  /** The lines in this case (this season's, or grown). */
  lines: Array<{ id: string; label: string; at: number; room: number }>;
  band: CapBand;
  bandLabel: string;
  /** Room under the soft cap before the picks are signed (the free-agent window, if the league lets picks wait). */
  capRoomBeforePicks: number;
  picks: number;
  payroll: number;
  exceptions: string[];
}

export interface OffseasonScenario {
  id: "books" | "plan" | "most-room";
  label: string;
  /** Main-roster payroll before the picks. */
  beforePicks: number;
  cases: ScenarioCase[];
  note: string;
}

export interface OffseasonFreeAgent {
  name: string;
  team: string;
  status: "UFA" | "RFA";
  /** This season's salary, and FODS's 2027-28 listing (his hold or QO). */
  salary: number;
  listed: number;
  age?: number;
  next: number;
  compete?: number;
  worth?: number;
  fits: "room" | "mle" | "no" | "unknown";
  note: string;
}

/** A qualifying offer on one of the Hawks' deals, in any season of the window (the QO calendar). */
export interface OffseasonQo {
  id: string;
  name: string;
  unit: string;
  /** The season the QO is for ("2029-30"), FODS's amount for it, and the summer it is due in (2029). */
  season: string;
  amount: number;
  summer: number;
  /** His value that season (82-game points) and his worth at the going rate on it. */
  value?: number;
  worth?: number;
  keeper?: boolean;
  call: "qualify" | "no-qo";
  /** Kyle already decided it (`offseason.decided`). */
  decided?: boolean;
  /** The most to match an offer sheet: his worth at the going rate, at most the max an RFA can get (the lowest tier). */
  matchUpTo?: number;
  why: string;
}

/** The draft board's read of one pick (`@fa/planner` draft-board.ts), as the plan takes it. */
export interface OffseasonBoardPick {
  year: number;
  round: 1 | 2;
  from: string;
  expectedSlot: number;
  likelySlot?: number;
  range?: [number, number];
  salary?: number;
}

export interface OffseasonPlan {
  date: string;
  /** Next season ("2027-28"). */
  season: string;
  currentSeason: string;
  competeSeason: string;
  growth: number[];
  rows: OffseasonRow[];
  gLeague: OffseasonRow[];
  picks: OffseasonPick[];
  rookieScale?: RookieScale;
  scenarios: OffseasonScenario[];
  freeAgents: OffseasonFreeAgent[];
  /** Every RFA in next summer's class (his team made or owes the QO), past the top-N cut too: the summer plan marks them. */
  restricted?: Array<{ name: string; team: string; qo: number }>;
  /** Every QO on the Hawks' deals in the window, soonest first (the QO calendar). */
  qualifyingOffers?: OffseasonQo[];
  /** The free-agent class's size before the top-N cut, and teams read. */
  freeAgentCount: number;
  teamsRead: number;
  rate?: Pick<GoingRate, "season" | "n" | "perPoint">;
  /** One line for the app's front office. */
  summary: string;
  notes: string[];
}

export interface OffseasonInput {
  date: string;
  /** 2027 = 2026-27. */
  currentSeason: number;
  competeSeason: number;
  cap: Cap;
  /** The contracts board's cards (every unit). */
  cards: readonly ContractCard[];
  rate?: GoingRate;
  /** FODS's MLE and BAE this season (My Team: used + remaining), and whether the BAE was used. */
  exceptions?: { mle?: number; bae?: number; baeUsed?: boolean };
  /** Choices Kyle already made, by player name (front-office.json `offseason.decided`). */
  decided?: Readonly<Record<string, OffseasonAction>>;
  /** The Hawks' picks (every year: next year's draft is kept). */
  picks: ReadonlyArray<{ year: number; round: 1 | 2; from: string; fromRank?: number }>;
  /** Teams in the league (30): the slot by rank. */
  teams: number;
  rookieScale?: RookieScale;
  /** The draft board's picks (expected slot and first-year salary, from the finish odds and the lottery). */
  board?: readonly OffseasonBoardPick[];
  /** Every other team's contracts and values (cap tables + the league map), for the free-agent class. */
  league?: ReadonlyArray<{ team: string; contracts: readonly BoardContractInput[]; values: readonly BoardValue[] }>;
  /** Free agents listed (by next season's value). */
  freeAgentsShown?: number;
  growth?: readonly number[];
  /**
   * Set when the cards come from FODS's cap table standing in for My Team: every amount is cut down to the $0.1M (up to
   * $99,999 under). `fodsTotal`: FODS's own exact total for next season's active unit, which the books then take.
   */
  cut?: { fodsTotal?: number };
}

const M = (d: number) => `$${(d / 1e6).toFixed(Math.abs(d) >= 1e7 ? 1 : 2)}M`;
const isQo = (k?: string) => k === "qualifying-offer" || k === "qo-extended";
const isHold = (k?: string) => k === "cap-hold" || k === "ufa-year";
const r0 = (x: number) => Math.round(x);
/** "2026-11-30" → "Nov 30, 2026". */
const longDay = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

/** This season's lines grown by `g` (bands and tax tiers; the floor too), rounded to the dollar. */
export function grownCap(cap: Cap, g: number): Cap {
  if (!g) return cap;
  const up = (x: number) => Math.round(x * (1 + g));
  return {
    ...cap,
    season: `${cap.season} +${Math.round(g * 100)}%`,
    bands: { ...cap.bands, floor: up(cap.bands.floor), softCap: up(cap.bands.softCap), luxuryTax: up(cap.bands.luxuryTax), apron1: up(cap.bands.apron1), apron2: up(cap.bands.apron2) },
    tax: { ...cap.tax, tiers: cap.tax.tiers.map((t) => ({ ...t, above: up(t.above) })) },
  };
}

/**
 * The league's rookie scale by slot from every team's cap table: the newest first-round class (rookie-scale deals whose
 * QO is in `currentSeason + 4`), each one's salary this season, highest first (CBA Pg. 11: the real scale at 120%).
 * Undefined under 10 contracts.
 */
export function rookieScale(teams: ReadonlyArray<{ contracts: readonly BoardContractInput[] }>, currentSeason: number): RookieScale | undefined {
  const qoSeason = seasonText(currentSeason + 4);
  const now = seasonText(currentSeason);
  const firstYear: number[] = [];
  for (const t of teams) {
    for (const c of t.contracts) {
      if (contractKind(c).kind !== "rookie-scale") continue;
      if (!c.years.some((y) => y.season === qoSeason && isQo(y.kind))) continue;
      const s = c.years.find((y) => y.season === now)?.salary;
      if (s && s > 0) firstYear.push(s);
    }
  }
  if (firstYear.length < 10) return undefined;
  const bySlot = firstYear.sort((a, b) => b - a);
  return { season: now, bySlot, note: `${bySlot.length} first-round rookie deals of the ${now} class on the league's cap tables, highest first (${M(bySlot[0]!)} to ${M(bySlot[bySlot.length - 1]!)}); a slot past the last read takes the last` };
}

function nextOf(c: ContractCard, season: string): { status: NextStatus; listed: number } {
  const y = c.years.find((x) => x.season === season);
  if (!y || y.salary === null) return { status: "none", listed: 0 };
  if (y.kind === "team-option") return { status: "team-option", listed: y.salary };
  if (y.kind === "player-option") return { status: "player-option", listed: y.salary };
  if (isHold(y.kind)) return { status: "cap-hold", listed: y.salary };
  if (isQo(y.kind)) return { status: "qualifying-offer", listed: y.salary };
  return { status: "contract", listed: y.salary };
}

function rowFor(c: ContractCard, input: OffseasonInput, season: string, k: number): OffseasonRow {
  const { status, listed } = nextOf(c, season);
  const next = c.values?.[1];
  // A compete season past his last value takes his last, as the board does (audit BUG-221).
  const compete = c.values?.length ? c.values[Math.min(k, c.values.length - 1)] : undefined;
  const worth = c.worth?.next;
  const keeper = c.keeper;
  const base = { id: c.id, name: c.name, unit: c.unit, kind: c.kind, status, listed, ...(keeper !== undefined ? { keeper } : {}), ...(next !== undefined ? { next } : {}), ...(compete !== undefined ? { compete } : {}), ...(worth !== undefined ? { worth } : {}) };
  const competeText = seasonText(input.competeSeason);
  const line = keeper === undefined ? "no keeper call yet (no values or no starter line)" : keeper ? `a keeper (at or above the ${competeText} starter line)` : `below the ${competeText} starter line`;
  const decided = input.decided?.[c.name];
  // A two-way contract is off the payroll; only its third-year cap hold counts (CBA Pg. 3; provision g-league-salaries).
  const offPayroll = !countsOnPayroll({ unit: c.unit, status });
  if (decided) {
    const cost = offPayroll || decided === "decline" || decided === "renounce" || decided === "no-qo" ? 0 : decided === "re-sign" && worth !== undefined ? worth : listed;
    return { ...base, action: decided, cost: r0(cost), decided: true, ...(decided === "renounce" ? { bird: "given-up" as const } : {}), why: `your call (front-office.json offseason.decided); ${line}` };
  }
  if (offPayroll && status !== "none") return { ...base, action: "keep", cost: 0, why: `a two-way contract (${M(listed)} listed for ${season}): off the payroll; only a two-way's third-year cap hold counts (CBA Pg. 3)` };
  switch (status) {
    case "none":
      return { ...base, action: "none", cost: 0, why: `nothing listed for ${season}: his deal ends this season with no hold` };
    case "contract":
      return { ...base, action: "keep", cost: listed, why: `under contract (${M(listed)})${c.call === "sell-high" ? "; the board marks him to sell: a trade, not an offseason call" : ""}` };
    case "player-option":
      return { ...base, action: "player-choice", cost: listed, why: `his option (${M(listed)}): the player's and his agent's call; counted on the books` };
    case "team-option": {
      // A first-round rookie option past its due date (the commissioner's ruling) was accepted if left undecided: it
      // is a contract now, in every scenario (audit BUG-180), until FODS or Kyle's decided choice says otherwise.
      const due = c.kind === "rookie-scale" ? rookieOptionDue(input.cap, season) : undefined;
      if (due && daysUntil(input.date, due) < 0) return { ...base, action: "exercise", cost: listed, pastDue: due, why: `${line}; the ${M(listed)} option was due ${longDay(due)} (the commissioner's ruling): left undecided it was accepted (FODS shows which)` };
      const worthIt = worth !== undefined && worth >= listed;
      if (keeper || worthIt) return { ...base, action: "exercise", cost: listed, why: `${line}; ${worth !== undefined ? `worth about ${M(worth)} at the league rate against the ${M(listed)} option` : `the ${M(listed)} option`}` };
      if (worth === undefined && (c.kind === "rookie-scale" || c.kind === "second-round")) return { ...base, action: "exercise", cost: listed, why: `${line}; no league rate yet: a rookie deal's option is cheap control` };
      return { ...base, action: "decline", cost: 0, why: `${line}; worth ${worth !== undefined ? `about ${M(worth)}` : "unknown"} against the ${M(listed)} option` };
    }
    case "cap-hold":
      if (keeper) return { ...base, action: "re-sign", cost: r0(worth ?? listed), priced: worth !== undefined, bird: "kept", why: `${line}; re-sign with Bird rights${worth !== undefined ? ` at about ${M(worth)} (his worth at the league rate; the agent sets the price)` : ` (cap hold ${M(listed)} until he signs)`}` };
      return { ...base, action: "renounce", cost: 0, bird: "given-up", why: `${line}; renounce his ${M(listed)} cap hold for room (ends his Bird rights, CBA Pg. 8)` };
    case "qualifying-offer":
      if (keeper) return { ...base, action: "qualify", cost: listed, bird: "kept", why: `${line}; make the ${M(listed)} QO by the league's date (Slack) to keep the right to match${worth !== undefined ? `; a new deal at about ${M(worth)}` : ""}` };
      return { ...base, action: "no-qo", cost: 0, why: `${line}; no QO: he becomes a UFA` };
  }
}

/**
 * Whether a row's next-season amount is on the payroll: a two-way contract's is not, except its third-year cap hold
 * (CBA Pg. 3, "the cap hold year does count towards the cap"; as the board's outlook and `committedSalaries`).
 */
function countsOnPayroll(r: { unit: string; status: NextStatus }): boolean {
  return r.unit !== "two-way" || r.status === "cap-hold";
}

/** Cost of the main roster under a scenario. */
function scenarioPayroll(rows: readonly OffseasonRow[], id: OffseasonScenario["id"]): number {
  let t = 0;
  for (const r of rows) {
    if (!countsOnPayroll(r)) continue;
    if (id === "books") t += r.listed;
    else if (id === "plan") t += r.cost;
    // "Most room" lets go of everything that can be let go: a team option Kyle already exercised cannot (audit, Dec 1
    // 2026: while FODS still coloured Essengue's year as an option, his salary dropped out and the room was overstated).
    else if (r.status === "contract" || r.status === "player-option" || r.pastDue || (r.decided && r.action === "exercise")) t += r.listed;
  }
  return r0(t);
}

/**
 * The cap table cuts each amount down to the $0.1M (audit BUG-221): how far the active rows are under FODS's own exact
 * total (taken only when the cut explains it: $0 to $99,999 a row), and the most any scenario can be under.
 */
function cutGap(rows: readonly OffseasonRow[], fodsTotal: number | undefined): { gap?: number; bound: number; amounts: number } {
  const counted = rows.filter((r) => countsOnPayroll(r) && r.listed > 0);
  const active = counted.filter((r) => r.unit === "active");
  const gap = fodsTotal !== undefined ? fodsTotal - active.reduce((s, r) => s + r.listed, 0) : undefined;
  const others = (counted.length - active.length) * 99_999;
  if (gap !== undefined && gap >= 0 && gap < 100_000 * active.length) return { gap, bound: gap + others, amounts: counted.length };
  return { bound: counted.length * 99_999, amounts: counted.length };
}

function exceptionsFor(band: CapBand, input: OffseasonInput, g: number): string[] {
  const out: string[] = [];
  const mle = input.exceptions?.mle;
  if (band === "apron2") out.push("no MLE within apron #2 (CBA Pg. 8)");
  else if (band === "tax" || band === "apron1") out.push("the taxpayer MLE (less, 2 years; its amount is not on FODS)");
  else out.push(mle ? `the full MLE, about ${M(Math.round(mle * (1 + g)))} (this season's ${M(mle)}${g ? ` grown ${Math.round(g * 100)}%` : ""})` : "the full MLE (amount not read)");
  if (band === "under-cap" || band === "below-floor") out.unshift("cap room");
  const bae = input.exceptions?.bae;
  if (input.exceptions?.baeUsed) out.push("no BAE (used this season: every other season)");
  else if (band !== "apron1" && band !== "apron2") out.push(bae ? `the BAE, about ${M(Math.round(bae * (1 + g)))}` : "the BAE");
  return out;
}

function pickFor(p: OffseasonInput["picks"][number], input: OffseasonInput, growth: readonly number[]): OffseasonPick {
  // The draft board's read (Dec 6 2026, the finish odds and the lottery) beats today's standings when it has the pick.
  const b = input.board?.find((x) => x.year === p.year && x.round === p.round && x.from === p.from);
  if (b) {
    const slot = Math.round(b.expectedSlot);
    const extra = { slot, expectedSlot: b.expectedSlot, ...(b.range ? { range: b.range } : {}) };
    const span = b.range ? `, ${b.range[0]} to ${b.range[1]} in 8 of 10` : "";
    if (p.round === 2) return { ...p, ...extra, salary: growth.map(() => SECOND_ROUND_FIRST_YEAR), note: `expected slot ${b.expectedSlot.toFixed(1)} on the draft board${span}; a 2nd-rounder: ${M(SECOND_ROUND_FIRST_YEAR)} (CBA Pg. 11)` };
    const scale = input.rookieScale?.bySlot;
    const at = b.salary ?? (scale?.length ? scale[Math.min(slot, scale.length) - 1] : undefined);
    if (at === undefined) return { ...p, ...extra, salary: growth.map(() => 0), note: `expected slot ${b.expectedSlot.toFixed(1)} on the draft board${span}; no rookie scale read: salary unknown` };
    return { ...p, ...extra, salary: growth.map((g) => r0(at * (1 + g))), note: `expected slot ${b.expectedSlot.toFixed(1)} on the draft board (finish odds and the lottery${span}); ${M(r0(at))} expected on the ${input.rookieScale?.season ?? "current"} scale` };
  }
  const slotIn = p.fromRank !== undefined ? input.teams + 1 - p.fromRank : undefined;
  const slot = slotIn !== undefined ? (p.round === 1 ? slotIn : input.teams + slotIn) : undefined;
  if (p.round === 2) return { ...p, ...(slot !== undefined ? { slot } : {}), salary: growth.map(() => SECOND_ROUND_FIRST_YEAR), note: `a 2nd-rounder: ${M(SECOND_ROUND_FIRST_YEAR)} (CBA Pg. 11)` };
  const scale = input.rookieScale?.bySlot;
  if (!scale?.length) return { ...p, ...(slot !== undefined ? { slot } : {}), salary: growth.map(() => 0), note: "no rookie scale read (the cap tables): salary unknown" };
  const at = slot !== undefined ? scale[Math.min(slot, scale.length) - 1]! : scale.reduce((a, b) => a + b, 0) / scale.length;
  const how = slot !== undefined ? `slot ${slot} by today's standings (${p.from} ${p.fromRank} of ${input.teams}; no lottery)` : `${p.from}'s place unknown: the class's average`;
  return { ...p, ...(slot !== undefined ? { slot } : {}), salary: growth.map((g) => r0(at * (1 + g))), note: `${how}; ${M(r0(at))} on the ${input.rookieScale!.season} scale` };
}

function freeAgentClass(input: OffseasonInput, season: string, k: number, room: number): { list: OffseasonFreeAgent[]; count: number; restricted: Array<{ name: string; team: string; qo: number }> } {
  const out: OffseasonFreeAgent[] = [];
  const restricted: Array<{ name: string; team: string; qo: number }> = [];
  const now = seasonText(input.currentSeason);
  const mle = input.exceptions?.mle;
  for (const t of input.league ?? []) {
    const byName = new Map<string, BoardValue[]>();
    for (const v of t.values) byName.set(nbaNameKey(v.name), [...(byName.get(nbaNameKey(v.name)) ?? []), v]);
    for (const c of t.contracts) {
      if (c.unit !== "active" && c.unit !== "ir") continue;
      const salary = c.years.find((y) => y.season === now)?.salary;
      const y = c.years.find((x) => x.season === season);
      if (!salary || !y || !(isHold(y.kind) || isQo(y.kind))) continue;
      if (isQo(y.kind) && (y.salary ?? 0) > 0) restricted.push({ name: c.name, team: t.team, qo: y.salary! });
      const hits = byName.get(nbaNameKey(c.name));
      const v = hits?.length === 1 ? hits[0]! : undefined;
      const next = v?.seasons[1];
      if (next === undefined || !(next > 0)) continue;
      const status = isQo(y.kind) ? "RFA" : "UFA";
      const worth = input.rate ? rateWorth(input.rate, next) : undefined;
      const fits = worth === undefined ? "unknown" : worth <= room ? "room" : mle !== undefined && worth <= mle ? "mle" : "no";
      out.push({
        name: c.name,
        team: t.team,
        status,
        salary,
        listed: y.salary ?? 0,
        ...(v?.age !== undefined ? { age: v.age + 1 } : {}),
        next,
        ...(v?.seasons.length ? { compete: v.seasons[Math.min(k, v.seasons.length - 1)]! } : {}),
        ...(worth !== undefined ? { worth: r0(worth) } : {}),
        fits,
        note: status === "RFA" ? `an RFA: ${t.team} may match within 48 hours (CBA Pg. 8-9)` : `a UFA: ${t.team} holds his Bird rights`,
      });
    }
  }
  out.sort((a, b) => b.next - a.next);
  return { list: out.slice(0, input.freeAgentsShown ?? 25), count: out.length, restricted };
}

/**
 * The QO calendar: every qualifying offer on the Hawks' deals (main roster, two-way and G League) in the window. The
 * amount is FODS's (the rookie scale's QO, CBA Pg. 11); the call is to make it when he is a keeper or worth it at the
 * going rate that season (a QO the agent may take for one season, CBA Pg. 8), else let him go to unrestricted free
 * agency. Making it keeps the right to match an offer sheet within 48 hours (Pg. 9): worth matching up to his worth at
 * the going rate, at most the lowest max (an RFA comes off a rookie or short deal: 0-6 seasons).
 */
export function qualifyingOfferCalendar(input: Pick<OffseasonInput, "cards" | "currentSeason" | "competeSeason" | "rate" | "decided" | "cap">): OffseasonQo[] {
  const out: OffseasonQo[] = [];
  const max = input.cap.contracts ? Math.round(Math.min(...input.cap.contracts.value.maxShare.map((m) => m.share)) * input.cap.bands.softCap) : undefined;
  const competeText = seasonText(input.competeSeason);
  for (const c of input.cards) {
    for (const y of c.years) {
      if (!isQo(y.kind) || !(y.salary && y.salary > 0)) continue;
      const end = seasonEnd(y.season);
      if (!Number.isFinite(end) || end <= input.currentSeason) continue;
      const idx = end - input.currentSeason;
      const value = c.values?.length ? c.values[Math.min(idx, c.values.length - 1)] : undefined;
      const worth = input.rate && value !== undefined ? r0(rateWorth(input.rate, value)) : undefined;
      const decided = input.decided?.[c.name];
      const base = { id: c.id, name: c.name, unit: c.unit, season: y.season, amount: y.salary, summer: end - 1, ...(value !== undefined ? { value } : {}), ...(worth !== undefined ? { worth } : {}), ...(c.keeper !== undefined ? { keeper: c.keeper } : {}) };
      const matchUpTo = worth !== undefined ? (max !== undefined ? Math.min(worth, max) : worth) : undefined;
      if (decided === "qualify" || decided === "no-qo") {
        out.push({ ...base, call: decided, decided: true, ...(decided === "qualify" && matchUpTo !== undefined ? { matchUpTo } : {}), why: "your call (front-office.json offseason.decided)" });
        continue;
      }
      // A player with no value is worth nothing, whatever the going rate's base says ($5.5M at 0 points on Dec 7 2026).
      const worthIt = worth !== undefined && (value ?? 0) > 0 && worth >= y.salary;
      if (c.keeper || worthIt) {
        const reason = c.keeper ? `a keeper (at or above the ${competeText} starter line)` : `worth about ${M(worth!)} at the going rate against the ${M(y.salary)} QO`;
        out.push({ ...base, call: "qualify", ...(matchUpTo !== undefined ? { matchUpTo } : {}), why: `${reason}; make the ${M(y.salary)} QO by the league's date in summer ${end - 1} (Slack) to keep the right to match${matchUpTo !== undefined ? `, worth matching an offer sheet up to about ${M(matchUpTo)} a year` : ""}` });
      } else {
        out.push({ ...base, call: "no-qo", why: `${worth !== undefined ? `worth about ${M(worth)} at the going rate` : "no value read"} against the ${M(y.salary)} QO: no QO, he becomes a UFA (his cap hold goes with it)` });
      }
    }
  }
  return out.sort((a, b) => a.summer - b.summer || b.amount - a.amount);
}

export function offseasonPlan(input: OffseasonInput): OffseasonPlan {
  const growth = [...(input.growth ?? OFFSEASON_GROWTH)];
  const season = seasonText(input.currentSeason + 1);
  const k = Math.max(0, input.competeSeason - input.currentSeason);
  const main = input.cards.filter((c) => c.unit === "active" || c.unit === "ir" || c.unit === "two-way");
  const rows = main.map((c) => rowFor(c, input, season, k)).sort((a, b) => b.listed - a.listed);
  const gLeague = input.cards.filter((c) => c.unit === "g-league").map((c) => rowFor(c, input, season, k));
  const nextYear = input.currentSeason;
  const picks = input.picks.filter((p) => p.year === nextYear).map((p) => pickFor(p, input, growth)).sort((a, b) => a.round - b.round || (a.slot ?? 99) - (b.slot ?? 99));
  const caps = growth.map((g) => grownCap(input.cap, g));
  const scenarioDefs: Array<{ id: OffseasonScenario["id"]; label: string; note: string }> = [
    { id: "books", label: "FODS's books as listed", note: "every team option, cap hold and QO as FODS lists it for next season" },
    { id: "plan", label: "The plan", note: "the calls below: re-signings priced at the league rate, holds of the players let go renounced" },
    { id: "most-room", label: "Most room", note: "every team option still open declined, every cap hold renounced, no QOs: gives up every Bird right" },
  ];
  const cut = input.cut ? cutGap(rows, input.cut.fodsTotal) : undefined;
  const scenarios: OffseasonScenario[] = scenarioDefs.map((d) => {
    const beforePicks = scenarioPayroll(rows, d.id) + (d.id === "books" ? (cut?.gap ?? 0) : 0);
    return {
      ...d,
      beforePicks,
      cases: growth.map((g, i) => {
        const pickTotal = picks.reduce((s, p) => s + (p.salary[i] ?? 0), 0);
        const payroll = beforePicks + pickTotal;
        const sheet = capSheet(caps[i]!, payroll);
        return {
          growth: g,
          lines: sheet.lines.filter((l) => l.id !== "floor").map((l) => ({ id: l.id, label: l.label, at: l.at, room: l.room })),
          band: sheet.band,
          bandLabel: CAP_BAND_LABEL[sheet.band],
          capRoomBeforePicks: caps[i]!.bands.softCap - beforePicks,
          picks: pickTotal,
          payroll,
          exceptions: exceptionsFor(sheet.band, input, g),
        };
      }),
    };
  });
  const plan = scenarios.find((s) => s.id === "plan")!;
  const fa = freeAgentClass(input, season, k, Math.max(0, plan.cases[0]!.capRoomBeforePicks));
  const qos = qualifyingOfferCalendar(input);
  const notes = [
    `${season}'s cap lines are not announced: room is shown against ${input.cap.season}'s lines and against them grown ${growth.filter((g) => g).map((g) => `${Math.round(g * 100)}%`).join(", ")} (assumptions; the league's lines are the NBA's).`,
    "Whether an unsigned draft pick holds cap room is unclear (draftees may be signed over the cap, CBA Pg. 7): room is shown before the picks, the payroll after them.",
    input.rate ? `Prices are worth at the league's going rate (${input.rate.n} standard contracts, ${input.rate.season}); the agents set real prices (CBA Pg. 11).` : "No league going rate yet: re-signings are counted at their cap holds and free agents are not priced.",
  ];
  if (!input.rookieScale) notes.push("No rookie scale read from the cap tables: first-round picks' salaries are unknown (counted as none).");
  if (cut) {
    const head = "The contracts are FODS's cap table's (My Team did not check out), each amount cut down to the $0.1M";
    notes.push(cut.gap !== undefined ? `${head}: the books take FODS's own ${season} total (${M(cut.gap)} above the amounts' sum); the plan and most room may be up to ${M(cut.bound)} low.` : `${head}: the payroll may be up to ${M(cut.bound)} low (${cut.amounts} amounts).`);
  }
  const flat = plan.cases[0]!;
  const summary = `${input.currentSeason} offseason (the plan): ${M(flat.payroll)} with ${picks.length} picks, ${flat.capRoomBeforePicks >= 0 ? `${M(flat.capRoomBeforePicks)} cap room before the picks` : `${M(-flat.capRoomBeforePicks)} over the cap before the picks`} on this season's lines; ${flat.bandLabel} after them`;
  return {
    date: input.date,
    season,
    currentSeason: seasonText(input.currentSeason),
    competeSeason: seasonText(input.competeSeason),
    growth,
    rows,
    gLeague,
    picks,
    ...(input.rookieScale ? { rookieScale: input.rookieScale } : {}),
    scenarios,
    freeAgents: fa.list,
    ...(fa.restricted.length ? { restricted: fa.restricted } : {}),
    ...(qos.length ? { qualifyingOffers: qos } : {}),
    freeAgentCount: fa.count,
    teamsRead: input.league?.length ?? 0,
    ...(input.rate ? { rate: { season: input.rate.season, n: input.rate.n, perPoint: input.rate.perPoint } } : {}),
    summary,
    notes,
  };
}

/**
 * A trade's effect on next summer: the plan's payroll and room after it adds `added` dollars to next season's
 * committed salary (an idea's `salaryBySeason[1]`), in each growth case.
 */
export function roomAfterTrade(plan: Pick<OffseasonPlan, "scenarios">, added: number): Array<{ growth: number; payroll: number; capRoomBeforePicks: number; capRoomAfter: number }> {
  const p = plan.scenarios.find((s) => s.id === "plan");
  if (!p) return [];
  return p.cases.map((c) => ({ growth: c.growth, payroll: c.payroll + added, capRoomBeforePicks: c.capRoomBeforePicks, capRoomAfter: c.capRoomBeforePicks - added }));
}
