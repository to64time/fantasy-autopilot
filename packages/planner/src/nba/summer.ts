/**
 * Summer 2027, the uses of the room (Kyle's build F, Dec 5 2026; docs/OFFSEASON-PLANNER.md → Summer 2027). Kyle's
 * multiple-choice answers: "Graded by window" (every use of next summer's room graded as trades are: values over the
 * window by his trade weights, 0.5 / 0.7 / 0.9 / 1.0 / 1.0, after salary at the league's going rate; best first), "End
 * by 2028-29" (a contract taken for picks may run through 2028-29 at most, so the compete season keeps its room) and
 * "Switch per player" (each cap hold Keep / Renounce; a kept player re-signs at his agent's quote, else the going rate).
 *
 * Three kinds, each graded on next summer's roster (this season counts nothing: every value and salary of this season is
 * set to 0, so a use changes only the seasons after it):
 * - **absorb**: another team's contract ending by `endBy`, overpaid next season at the going rate, taken into room with
 *   up to two of its picks (2028 drafts on: the 2027 picks are players by July); the version kept is the most for me
 *   that leaves them even, their side counting the salary they shed at the same rate across their timeline's window
 *   (the brainstorm's sides otherwise: their players by their timeline, the picks by the league's window). Nothing
 *   comes back from the Hawks: the room absorbs it (CBA Pg. 5: G-League cash may be the only consideration).
 * - **free-agent**: a player whose deal ends this season, signed as the league signs them (`cap.contracts`, the league
 *   office tab and CBA Pg. 9-10): year 1 at his worth at the going rate on next season's value, held to the max and
 *   the minimum for his tenure, then four seasons with 5% raises (two from age 38), so a riser's later seasons come
 *   cheap and a decliner's dear (Dec 8 2026: priced each season at his worth, every free agent graded the same).
 * - **re-sign**: one of Kyle's cap holds kept: his values after his deal against walking, at the agent's quote for a
 *   season when one is on record (front-office.json `quotes`), else a contract priced as a free agent's.
 * - **sign-and-trade** (Kyle, Dec 5 2026: "Checker + summer plan"; CBA Pg. 5-6): one of Kyle's cap holds signed at the
 *   same price and traded, the best partner for each: a team that takes him into its room next summer and ends below
 *   apron #1 (this season's lines, on its committed books), giving the most of its picks that leaves it even (his
 *   value by its timeline less his salary at the going rate); nothing comes back to Kyle's books. Against him walking.
 *
 * My roster next summer has the Hawks' picks in the coming draft on it (the draft board's expected values when the
 * worker has them), so a signing who would sit behind a lottery rookie counts as bench.
 *
 * The salary's charge (`SummerCharge`, front-office.json `summer.charge`): "compete" (the default), nothing before the
 * compete season (room unused then is lost, and under the soft cap it costs no fee), then what the money buys;
 * "surplus", what the money buys at the going rate every season (salary less the rate's base, by its price a point: a
 * deal at the going rate grades 0 before the player it benches); "rate", the whole salary at the price a point, as the
 * trade grades (every signing at the going rate then grades its base below 0: -5.39 a game on Dec 7 2026).
 *
 * The free-agency plan (`fill`): with the room under the soft cap after the holds, the best use first, each re-graded on
 * the roster with the ones before it signed, while it fits.
 *
 * Pure. Nothing here is a move: every renouncement, signing and trade is Kyle's to make and post on WordPress.
 */
import { type Cap, stepienGaps, taxBill } from "@fa/rules";
import { type BrainstormAsset, type BrainstormInput, type BrainstormTeam, DEFAULT_COMPETE_SEASON, marketLine, marketMoves, seasonDeltas } from "./brainstorm";
import { type GoingRate, payAt, rateWorth, seasonText } from "./contracts";
import { nbaNameKey, timelineWeights } from "./league";
import { type ResignQuote, resignView } from "./resign";
import { NBA_TRADE_WEIGHTS } from "./trade";
import { decayWeights } from "./trade-rules";

export type SummerUseKind = "absorb" | "free-agent" | "re-sign" | "sign-and-trade";

/** How a season's salary is charged against the points it buys (the module's note). */
export type SummerCharge = "surplus" | "compete" | "rate";
export const SUMMER_CHARGES: readonly SummerCharge[] = ["surplus", "compete", "rate"];
/**
 * The default until Kyle picks (the Dec 8 2026 card recommends it): under the soft cap salary costs no league fee
 * (CBA Pg. 1, the buy-in covers it) and room does not carry over, so only the compete season's room is a real cost.
 */
export const SUMMER_CHARGE: SummerCharge = "compete";
export const SUMMER_CHARGE_LABEL: Record<SummerCharge, string> = {
  surplus: "what the money buys at the going rate",
  compete: "nothing before the compete season, then what the money buys",
  rate: "the whole salary at the going rate's price a point, as trades",
};

/** A signing's contract as the plan prices it (`cap.contracts`). */
export interface SummerContract {
  /** Year 1 (next season), the raise each season after as a share of year 1, and the seasons. */
  first: number;
  raise: number;
  seasons: number;
  /** Year 1 held to the max, or raised to the minimum, for his tenure. */
  capped?: "max" | "min";
  /** Year 1 set by what the league pays players of his value (`GoingRate.pay`), above the going rate's straight line. */
  leaguePay?: boolean;
  /** NBA seasons played, for the max and the minimum; estimated from his age when not read. */
  tenure?: number;
  tenureEstimated?: boolean;
}

/** Kyle's switch on a cap hold (the Cap tab; `leagues.settings.holdChoices`). */
export type HoldChoice = "keep" | "renounce" | "sign-and-trade";

export interface SummerPick {
  id: string;
  name: string;
  year: number;
  round: 1 | 2;
  from: string;
}

export interface SummerUse {
  /** "absorb:<teamId>:<playerId>", "fa:<teamId>:<playerId>", "resign:<playerId>", "st:<playerId>:<teamId>". */
  key: string;
  kind: SummerUseKind;
  playerId: string;
  name: string;
  /** His team now (absorb, free agent); absent for one of Kyle's own. */
  teamId?: string;
  teamName?: string;
  /** Picks that come with him (absorb). */
  picks: SummerPick[];
  /** Salary on Kyle's books in each season of the window (index 0, this season, is always 0). */
  salaryBySeason: number[];
  /** Next season's salary: the room the use takes. */
  next: number;
  /** The last season with salary ("2028-29"). */
  through: string;
  /** My gain a game across the window: after salary (`me`), by the points alone (`gross`), the salary's cost. */
  me: number;
  gross: number;
  cost: number;
  /** Theirs (absorb): their value change by their timeline plus the salary they shed, at the same rate; 0 or more. */
  them?: number;
  /** The league fee the absorb saves them next season, on their committed salary against this season's lines. */
  feeSaved?: number;
  /** Re-sign and sign-and-trade: his cap hold, and how his new salary was set. */
  hold?: number;
  priced?: "quote" | "rate";
  /** Sign-and-trade: his new contract's first year (the partner's books, and the matching), and the teams that fit. */
  newSalary?: number;
  partners?: number;
  /** Free agent, re-sign, sign-and-trade: the contract priced (absent at an agent's quote). */
  contract?: SummerContract;
  /** Free agent and re-sign: the most year 1 (same raises and length) at which he still gains; absent when he never does. */
  most?: number;
  /** Free agent: an RFA (his team made the QO): its amount; his team may match within 48 hours (CBA Pg. 9). */
  restricted?: { qo: number };
  /** His values over the window (next season on). */
  values: number[];
  notes: string[];
}

/** One step of the free-agency plan: a use taken, its grade with the ones before it signed, the room left after it. */
export interface SummerFillStep {
  key: string;
  me: number;
  next: number;
  left: number;
}

export interface SummerFill {
  /** The room the plan filled: under the soft cap on this season's lines, after the holds by Kyle's switches. */
  room: number;
  steps: SummerFillStep[];
  /** Uses that gained at their turn but did not fit the room left (`left`: the room then), best first. */
  passed: SummerFillStep[];
  /** RFAs that would have gained at their turn: the plan does not count on them (their teams match at his worth). */
  restricted?: string[];
  note: string;
}

/**
 * The realism check (Dec 22 2026; Kyle: "ok lets start getting it all done", the coordinator's "Summer plan fix": the
 * plan still had Houston dumping Jokic and Sacramento Murray, each with two firsts). What it went by, and who it left out.
 */
export interface SummerRealism {
  /** The market's line for a first (`marketLine`): a player at or above it is sold, never paid to move. */
  line?: number;
  /** The players behind the line, weakest first ("Isaiah Joe 1078"). */
  lineFrom: string[];
  /** The league's trades read, and the most firsts and seconds any side has paid to move a player (`paidToMove`). */
  trades: number;
  firsts: number;
  seconds: number;
  /** Contracts overpaid at the going rate that the plan did not take: at or above the line or bought with a first here (stars), or on a team with no fee reason. */
  stars: Array<{ name: string; teamName: string; value: number; next: number }>;
  noReason: Array<{ name: string; teamName: string; value: number; next: number }>;
}

export interface SummerUses {
  /** Next season ("2027-28") and the last season an absorbed contract may run ("2028-29"). */
  season: string;
  endBy: string;
  /** How salary was charged (absent: "rate", the snapshots before Dec 8 2026). */
  charge?: SummerCharge;
  uses: SummerUse[];
  /** The free-agency plan (absent without the room). */
  fill?: SummerFill;
  /** The realism check behind the contracts taken for picks (absent on snapshots before Dec 22 2026). */
  realism?: SummerRealism;
  /** Teams and players looked at, for the page's notes. */
  looked: { teams: number; absorbs: number; freeAgents: number; holds: number; signAndTrades?: number; draftees?: number };
  notes: string[];
}

/** One of Kyle's cap holds, for its re-sign grade. */
export interface SummerHold {
  /** Fantrax id (the brainstorm's asset id). */
  id: string;
  name: string;
  hold: number;
  /** His deal's last season ("2026-27"). */
  through: string;
  quote?: ResignQuote;
}

export interface SummerInput {
  brainstorm: BrainstormInput;
  rate: GoingRate;
  /** The cap block (this season's lines), for the Stepien rule and the fee saved. */
  cap: Cap;
  /** The last season an absorbed contract may run (Kyle: "End by 2028-29"). */
  endBy: string;
  holds: readonly SummerHold[];
  /** Free agents graded (by next season's value; default 25), absorbs kept per team (default 2) and in all (default 25). */
  freeAgents?: number;
  absorbsPerTeam?: number;
  absorbs?: number;
  /** How salary is charged (default `SUMMER_CHARGE`). */
  charge?: SummerCharge;
  /** A player's NBA seasons played (ESPN's experience), for the max and the minimum; else estimated from his age. */
  tenure?: (id: string) => number | undefined;
  /** Next summer's RFAs (their teams made or owe the QO), by name: the QO. */
  restricted?: ReadonlyArray<{ name: string; qo: number }>;
  /** The room the free-agency plan fills, from the graded uses (the summer's steps before the room); none: no plan. */
  room?: (uses: SummerUses) => number | undefined;
  /** The plan's most steps (default 8). */
  fillSteps?: number;
}

/** Kyle's answer, Dec 5 2026. */
export const SUMMER_END_BY = "2028-29";
/** A contract under this next season is not worth a dump (minimum deals, two-ways). */
export const SUMMER_MIN_SALARY = 2_000_000;
/** The most of their firsts an absorb asks for (the brainstorm's expected version takes one). */
export const SUMMER_MAX_FIRSTS = 2;
/**
 * A contract is planned for picks only from a team over this line next season on its committed books, against this
 * season's lines (Dec 22 2026): there the league fee runs $3.30 a $1M and up and the aprons' limits start (CBA Pg. 1,
 * 7-8). Below it, moving a contract saves a few dollars of fee (Houston $27 for Jokic's $57.7M, Dec 22 2026): no reason
 * to pay picks.
 */
export const SUMMER_DUMP_LINE = "luxuryTax" as const;

/** A player's value next summer as the market's line is read: next season and the one after, averaged. */
const summerMarketValue = (p: Pick<BrainstormAsset, "values">) => ((p.values[1] ?? 0) + (p.values[2] ?? p.values[1] ?? 0)) / 2;

const r2 = (x: number) => Math.round(x * 100) / 100 || 0;
const M = (d: number) => `$${(d / 1e6).toFixed(Math.abs(d) >= 1e7 ? 1 : 2)}M`;
const endYear = (season: string) => Number(season.slice(0, 4)) + 1;
const zero0 = (v: readonly number[]) => v.map((x, s) => (s === 0 ? 0 : x));

/** The asset as next summer sees it: nothing this season (my side's `mine` too). */
function summerAsset<T extends BrainstormAsset>(a: T): T {
  return { ...a, values: zero0(a.values), ...(a.mine ? { mine: zero0(a.mine) } : {}) };
}

/** Subsets of up to `max` items, the empty one first. */
function upTo<T>(items: readonly T[], max: number): T[][] {
  const out: T[][] = [[]];
  const walk = (start: number, acc: T[]) => {
    for (let i = start; i < items.length; i++) {
      const next = [...acc, items[i]!];
      out.push(next);
      if (next.length < max) walk(i + 1, next);
    }
  };
  walk(0, []);
  return out;
}

interface Grader {
  S: number;
  games: number[];
  weights: readonly number[];
  den: number;
  share: (s: number) => number;
  perPoint: number;
  intercept: number;
  charge: SummerCharge;
  /** The compete season's index in the window (2029-30: 3). */
  competeIdx: number;
}

function graderOf(input: BrainstormInput, rate: GoingRate, charge: SummerCharge): Grader {
  const weights = input.rules.weights;
  const S = weights.length;
  const games = Array.from({ length: S }, (_, s) => (s === 0 ? input.gamesLeft : 82));
  const competeIdx = (input.competeSeason ?? DEFAULT_COMPETE_SEASON) - endYear(input.currentSeason);
  return { S, games, weights, den: weights.reduce((t, w, s) => t + w * games[s]!, 0), share: (s) => (s === 0 ? Math.min(1, input.gamesLeft / 82) : 1), perPoint: rate.perPoint, intercept: rate.intercept, charge, competeIdx };
}

/**
 * A season's salary in points (the charge): "rate" the whole salary at the price a point; "surplus" the points it buys at
 * the going rate (salary less the rate's base, never below 0); "compete" nothing before the compete season, then as
 * "surplus". The other team's side never waits for Kyle's compete season: "compete" counts as "surplus" there.
 */
function chargePoints(g: Grader, d: number, s: number, side: "mine" | "theirs"): number {
  if (!(d > 0) || !(g.perPoint > 0)) return 0;
  const how = side === "theirs" && g.charge === "compete" ? "surplus" : g.charge;
  if (how === "compete" && s < g.competeIdx) return 0;
  return (how === "rate" ? d : Math.max(0, d - g.intercept)) / g.perPoint;
}

/** Salary in points a game across a window (`w`), by the charge. */
function salaryPoints(g: Grader, salBy: readonly number[], w: readonly number[], side: "mine" | "theirs" = "mine"): number {
  const den = w.reduce((t, x, s) => t + x * g.games[s]!, 0);
  return den ? salBy.reduce((t, d, s) => t + w[s]! * chargePoints(g, d, s, side) * g.share(s), 0) / den : 0;
}

/** My side: my value change a game by my weights, the salary's cost, and the net. */
function mySide(g: Grader, players: readonly BrainstormAsset[], incoming: readonly BrainstormAsset[], salBy: readonly number[], lineup = NBA_TRADE_WEIGHTS): { me: number; gross: number; cost: number } {
  const d = seasonDeltas(players, [], incoming, g.S, lineup, true);
  const gross = g.den ? d.reduce((t, x, s) => t + g.weights[s]! * x, 0) / g.den : 0;
  const cost = salaryPoints(g, salBy, g.weights);
  return { me: gross - cost, gross, cost };
}

/** The league's contract limits with this season's soft cap; undefined when the ruleset has none. */
function termsOf(cap: Cap) {
  const c = cap.contracts?.value;
  return c ? { ...c, softCap: cap.bands.softCap } : undefined;
}

/** The row for a tenure: the last whose `minYears` it reaches. */
function byTenure<T extends { minYears: number }>(rows: readonly T[], years: number): T {
  const sorted = [...rows].sort((a, b) => a.minYears - b.minYears);
  return sorted.filter((r) => r.minYears <= years).pop() ?? sorted[0]!;
}

/** The ages of a player in the brainstorm are this season's (June 30 of its end year): about his age at signing. */
const ageAtSigning = (p: BrainstormAsset) => p.age;

/**
 * A signing as the league writes them (`cap.contracts`): year 1 at his worth at the going rate on next season's value
 * (or `first`), held to the max and raised to the minimum for his tenure, then the raise each season (a share of year 1)
 * for four seasons (two from 38). Tenure is ESPN's when given, else his age less 20 (an estimate: it moves only the
 * max and the minimum). Without the ruleset's limits: four seasons, 5%, the going rate's own bounds.
 */
function contractFor(g: Grader, o: SummerInput, p: BrainstormAsset, first?: number): { salBy: number[]; contract: SummerContract; min: number; max: number } {
  const terms = termsOf(o.cap);
  const age = ageAtSigning(p);
  const known = o.tenure?.(p.id);
  const tenure = known ?? (age !== undefined ? Math.max(0, Math.round(age) - 20) : undefined);
  const max = terms ? Math.round(byTenure(terms.maxShare, tenure ?? 0).share * terms.softCap) : o.rate.max;
  const min = terms ? byTenure(terms.minimum, tenure ?? 0).salary : o.rate.min;
  // Year 1 at the higher of the going rate's straight line and what the league pays players of his value: an agent
  // takes the best offer, and the line prices a star well under what this league pays its stars (Dec 22 2026).
  const line = rateWorth(o.rate, p.values[1] ?? 0);
  const pay = first === undefined ? payAt(o.rate, p.values[1] ?? 0) : undefined;
  const byPay = pay !== undefined && pay > line;
  const want = first ?? (byPay ? pay! : line);
  const price = Math.round(Math.min(max, Math.max(min, want)));
  const capped = want > max ? ("max" as const) : want < min ? ("min" as const) : undefined;
  const raise = terms?.raise ?? 0.05;
  const length = age !== undefined && terms && age >= terms.age38.age ? terms.age38.seasons : (terms?.seasons ?? 4);
  const seasons = Math.max(1, Math.min(g.S - 1, length));
  const salBy = Array.from({ length: g.S }, (_, s) => (s >= 1 && s <= seasons ? Math.round(price * (1 + raise * (s - 1))) : 0));
  return { salBy, min, max, contract: { first: price, raise, seasons, ...(capped ? { capped } : {}), ...(byPay && !capped ? { leaguePay: true } : {}), ...(tenure !== undefined ? { tenure } : {}), ...(known === undefined && tenure !== undefined ? { tenureEstimated: true } : {}) } };
}

/**
 * The most year 1 (between his minimum and his max, the same raises and length) at which a signing still gains, to the
 * $10k below; undefined when it never gains (not even at the minimum). The points do not move with the price: only the
 * charge does.
 */
function mostToOffer(g: Grader, gross: number, priceAt: (first: number) => number[], min: number, max: number): number | undefined {
  const meAt = (f: number) => gross - salaryPoints(g, priceAt(f), g.weights);
  if (meAt(min) < 0) return undefined;
  if (meAt(max) >= 0) return max;
  let lo = min;
  let hi = max;
  for (let i = 0; i < 60 && hi - lo > 5_000; i++) {
    const mid = (lo + hi) / 2;
    if (meAt(mid) >= 0) lo = mid;
    else hi = mid;
  }
  return Math.max(min, Math.floor(lo / 10_000) * 10_000);
}

/** The Hawks' picks in the coming draft: players by next summer (the worker's draft-board values, else the picks'). */
function drafteesOf(input: BrainstormInput): BrainstormAsset[] {
  const currentEnd = endYear(input.currentSeason);
  return input.me.draftees ?? input.me.picks.filter((p) => p.pick?.year === currentEnd);
}

/** My roster next summer: my players and my draftees. */
const rosterOf = (input: BrainstormInput): BrainstormAsset[] => [...input.me.players, ...drafteesOf(input)];

/**
 * Their side of an absorb: the player and the picks they send, the player by their timeline's window, the picks by
 * the league's (the brainstorm's split for currency), plus the salary they shed at the going rate by their window.
 */
function theirSide(g: Grader, input: BrainstormInput, team: BrainstormTeam, players: readonly BrainstormAsset[], player: BrainstormAsset, picks: readonly BrainstormAsset[], salBy: readonly number[], lineup = NBA_TRADE_WEIGHTS): number {
  const timelineW = timelineWeights(team.timeline, g.S);
  const leagueW = decayWeights(input.decay, g.S);
  const den = timelineW.reduce((t, x, s) => t + x * g.games[s]!, 0);
  if (!den) return 0;
  const rest = seasonDeltas(players, [player], [], g.S, lineup);
  const all = picks.length ? seasonDeltas(players, [player, ...picks], [], g.S, lineup) : rest;
  const weighted = (d: readonly number[], w: readonly number[]) => d.reduce((t, x, s) => t + w[s]! * x, 0);
  const value = (weighted(rest, timelineW) + weighted(all.map((x, s) => x - rest[s]!), leagueW)) / den;
  return value + salaryPoints(g, salBy, timelineW, "theirs");
}

const pickOf = (a: BrainstormAsset): SummerPick | undefined => (a.pick ? { id: a.id, name: a.name, year: a.pick.year, round: a.pick.round, from: a.pick.from } : undefined);

/** The salary a player has on the books each season, with this season's set to 0; undefined when not known. */
function summerSalary(input: BrainstormInput, id: string, S: number): number[] | undefined {
  const s = input.salaryCost?.salary(id);
  return s ? Array.from({ length: S }, (_, i) => (i === 0 ? 0 : (s[i] ?? 0))) : undefined;
}

/** The last season with salary, from the window ("2028-29"); the current season when none after it. */
function lastSeason(salBy: readonly number[], currentEnd: number): string {
  let last = 0;
  salBy.forEach((d, s) => {
    if (d > 0) last = s;
  });
  return seasonText(currentEnd + last);
}

/** What each use adds to my roster and books, by its key: the free-agency plan re-grades them as the roster fills. */
type Tracked = Map<string, { incoming: BrainstormAsset[]; salBy: number[] }>;

/** What a contract taken for picks must pass (the realism check), and who it left out. */
interface AbsorbGate {
  /** The market's line for a first; a player at or above it is a trade asset, never paid to move. */
  line: number;
  /** The most firsts any side in the league has paid to move a player (`paidToMove`). */
  firsts: number;
  /** Players a first has bought in this league's trades (`marketLine`'s comps), by name key: never paid to move. */
  bought: ReadonlySet<string>;
  stars: SummerRealism["stars"];
  noReason: SummerRealism["noReason"];
}

function absorbsFor(input: BrainstormInput, g: Grader, o: SummerInput, team: BrainstormTeam, me: readonly BrainstormAsset[], track: Tracked, gate: AbsorbGate): SummerUse[] {
  const currentEnd = endYear(input.currentSeason);
  const endIdx = endYear(o.endBy) - currentEnd;
  const players = team.players.map(summerAsset);
  // The 2027 picks are players by July: only later drafts can come with a contract next summer.
  const picks = team.picks.filter((p) => p.pick && p.pick.year > currentEnd).map(summerAsset);
  const nextCap: Cap = { ...o.cap, season: seasonText(currentEnd + 1) };
  const owned = team.picks.filter((p) => p.pick && p.pick.year > currentEnd).map((p) => ({ year: p.pick!.year, round: p.pick!.round, from: p.pick!.from }));
  const gapsBefore = new Set(stepienGaps(nextCap, owned).map((x) => x.join("-")));
  const stepienOk = (give: readonly BrainstormAsset[]) => {
    if (!give.some((p) => p.pick?.round === 1)) return true;
    const out = new Set(give.map((p) => p.id));
    const left = team.picks.filter((p) => p.pick && p.pick.year > currentEnd && !out.has(p.id)).map((p) => ({ year: p.pick!.year, round: p.pick!.round, from: p.pick!.from }));
    return stepienGaps(nextCap, left).every((x) => gapsBefore.has(x.join("-")));
  };
  // Firsts only as many as a side in this league has ever paid to move a player (none by Dec 22 2026).
  const maxFirsts = Math.min(SUMMER_MAX_FIRSTS, gate.firsts);
  const pickSets = upTo(picks, 2).filter((ps) => ps.filter((p) => p.pick?.round === 1).length <= maxFirsts && stepienOk(ps));
  const committedNext = team.players.reduce((t, p) => t + (summerSalary(input, p.id, g.S)?.[1] ?? 0), 0);
  // A reason to pay: over the luxury tax line next season on its committed books (`SUMMER_DUMP_LINE`).
  const reason = committedNext > o.cap.bands[SUMMER_DUMP_LINE];
  const out: SummerUse[] = [];
  for (const p of players) {
    const salBy = summerSalary(input, p.id, g.S);
    if (!salBy || salBy[1]! < SUMMER_MIN_SALARY) continue;
    if (salBy.some((d, s) => s > endIdx && d > 0)) continue;
    // Overpaid next season at the going rate: the only contracts a team pays to move.
    if (salBy[1]! <= rateWorth(o.rate, p.values[1] ?? 0)) continue;
    // The realism check (Dec 22 2026): a player a first would buy is sold, never paid to move; and a team under the tax
    // line has no fee worth paying picks to save.
    const value = Math.round(summerMarketValue(p));
    const seen = { name: p.name, teamName: team.name, value, next: salBy[1]! };
    if (value >= gate.line || gate.bought.has(nbaNameKey(p.name))) {
      gate.stars.push(seen);
      continue;
    }
    if (!reason) {
      gate.noReason.push(seen);
      continue;
    }
    let best: { ps: BrainstormAsset[]; me: number; gross: number; cost: number; them: number } | undefined;
    for (const ps of pickSets) {
      const them = theirSide(g, input, team, players, p, ps, salBy);
      if (them < 0) continue;
      // His seasons after his deal walk on my side (build C: a player I get walks unless Kyle switches him).
      const mine = mySide(g, me, [p, ...ps], salBy);
      const firsts = ps.filter((x) => x.pick?.round === 1).length;
      const bestFirsts = best ? best.ps.filter((x) => x.pick?.round === 1).length : 0;
      if (!best || Math.round(mine.me * 100) > Math.round(best.me * 100) || (Math.round(mine.me * 100) === Math.round(best.me * 100) && firsts > bestFirsts)) best = { ps, ...mine, them };
    }
    if (!best || best.me <= 0) continue;
    track.set(`absorb:${team.teamId}:${p.id}`, { incoming: [p, ...best.ps], salBy });
    const fee = (pay: number) => taxBill(o.cap, pay).fee;
    const feeSaved = committedNext > 0 ? Math.round((fee(committedNext) - fee(committedNext - salBy[1]!)) * 100) / 100 : undefined;
    out.push({
      key: `absorb:${team.teamId}:${p.id}`,
      kind: "absorb",
      playerId: p.id,
      name: p.name,
      teamId: team.teamId,
      teamName: team.name,
      picks: best.ps.map(pickOf).filter((x): x is SummerPick => !!x),
      salaryBySeason: salBy,
      next: salBy[1]!,
      through: lastSeason(salBy, currentEnd),
      me: r2(best.me),
      gross: r2(best.gross),
      cost: r2(best.cost),
      them: r2(best.them),
      ...(feeSaved !== undefined && feeSaved > 0 ? { feeSaved } : {}),
      values: p.values.slice(1),
      notes: [
        `${team.name} sheds ${M(salBy[1]!)} next season (worth about ${M(rateWorth(o.rate, p.values[1] ?? 0))} at the going rate)${feeSaved ? `, about $${feeSaved.toFixed(2)} in league fees on its committed ${M(committedNext)}` : ""}`,
        best.ps.length ? `the most of its picks that still leaves ${team.name} even after the salary it sheds${maxFirsts ? "" : " (seconds only: no team in this league has paid a first to move a player)"}` : "no pick needed: he is worth his salary to you after it",
        `${team.name} is over the luxury tax line next season on its committed ${M(committedNext)} (this season's lines), and he is worth ${value} points a season next summer, under the ${Math.round(gate.line)} a first has bought here`,
        "the Stepien rule is checked on its picks after the 2027 draft; the apron #2 pick freeze and the band are checked at the trade",
      ],
    });
  }
  return out.sort((a, b) => b.me - a.me).slice(0, o.absorbsPerTeam ?? 2);
}

function freeAgentsOf(input: BrainstormInput, g: Grader, o: SummerInput, me: readonly BrainstormAsset[], track: Tracked): SummerUse[] {
  const currentEnd = endYear(input.currentSeason);
  const qoOf = new Map((o.restricted ?? []).map((r) => [nbaNameKey(r.name), r.qo]));
  const pool: Array<{ team: BrainstormTeam; p: BrainstormAsset }> = [];
  for (const team of input.teams) {
    for (const p of team.players) {
      if (p.through !== input.currentSeason || p.salary === null || !((p.values[1] ?? 0) > 0)) continue;
      pool.push({ team, p });
    }
  }
  pool.sort((a, b) => (b.p.values[1] ?? 0) - (a.p.values[1] ?? 0));
  const out: SummerUse[] = [];
  for (const { team, p } of pool.slice(0, o.freeAgents ?? 25)) {
    // Signed: his values count (not the walk build C gives a player I would get) through his contract, then he walks.
    const { mine: _walks, ...signed } = summerAsset(p);
    const priced = contractFor(g, o, p);
    const { salBy, contract } = priced;
    const asset: BrainstormAsset = { ...signed, values: signed.values.map((x, s) => (s > contract.seasons ? 0 : x)) };
    const side = mySide(g, me, [asset], salBy);
    const most = mostToOffer(g, side.gross, (f) => contractFor(g, o, p, f).salBy, priced.min, priced.max);
    const qo = qoOf.get(nbaNameKey(p.name));
    const key = `fa:${team.teamId}:${p.id}`;
    track.set(key, { incoming: [asset], salBy });
    out.push({
      key,
      kind: "free-agent",
      playerId: p.id,
      name: p.name,
      teamId: team.teamId,
      teamName: team.name,
      picks: [],
      salaryBySeason: salBy,
      next: salBy[1]!,
      through: lastSeason(salBy, currentEnd),
      me: r2(side.me),
      gross: r2(side.gross),
      cost: r2(side.cost),
      contract,
      ...(most !== undefined ? { most } : {}),
      ...(qo !== undefined ? { restricted: { qo } } : {}),
      values: asset.values.slice(1),
      notes: [
        `${contract.seasons} seasons from ${M(contract.first)}${contract.raise ? ` with ${Math.round(contract.raise * 100)}% raises` : ""}: ${contractWhy(contract)}`,
        most !== undefined ? `he still gains at up to ${M(most)} in year 1${most >= priced.max ? " (his max)" : ""}` : "he does not gain even at the minimum",
        ...(qo !== undefined ? [`an RFA (QO ${M(qo)}): ${team.name} may match an offer sheet within 48 hours; an offer sheet runs four seasons at most with up to 5% raises (CBA Pg. 9)`] : []),
        "his agent sets the real price (CBA Pg. 11)",
      ],
    });
  }
  return out;
}

/** How year 1 was set, in words. */
function contractWhy(c: SummerContract): string {
  const tenure = c.tenure !== undefined ? `${c.tenure} season${c.tenure === 1 ? "" : "s"} in the league${c.tenureEstimated ? " (estimated from his age)" : ""}` : "his tenure unknown";
  if (c.capped === "max") return `his worth at the going rate is above his max (${tenure}), so the max`;
  if (c.capped === "min") return `his worth at the going rate is below his minimum (${tenure}), so the minimum`;
  if (c.leaguePay) return "what this league pays players of his value next season, above the going rate's straight line (an agent takes the best offer)";
  return "his worth at the going rate on next season's value";
}

/** A hold re-signed: at the agent's quote when one is on record (build C's `resignView`), else priced as a free agent. */
function resignDeal(g: Grader, o: SummerInput, h: SummerHold, p: BrainstormAsset, seasons: readonly number[]): { values: number[]; walk: number[]; salBy: number[]; priced: "quote" | "rate"; contract?: SummerContract; min?: number; max?: number } | undefined {
  const walk = resignView(p.values, { seasons, through: h.through, choice: "walk" });
  if (!walk.after.length) return undefined;
  if (h.quote || walk.after[0] !== 1) {
    const keep = resignView(p.values, { seasons, through: h.through, choice: "re-sign", rate: o.rate, ...(h.quote ? { quote: h.quote } : {}) });
    return { values: keep.values, walk: walk.values, salBy: keep.salary.map((d, s) => (s === 0 ? 0 : d)), priced: keep.priced && keep.priced.quote > 0 ? "quote" : "rate" };
  }
  const c = contractFor(g, o, p);
  return { values: p.values.map((x, s) => (s > c.contract.seasons ? 0 : x)), walk: walk.values, salBy: c.salBy, priced: "rate", contract: c.contract, min: c.min, max: c.max };
}

function resignsOf(input: BrainstormInput, g: Grader, o: SummerInput): SummerUse[] {
  const currentEnd = endYear(input.currentSeason);
  const seasons = Array.from({ length: g.S }, (_, s) => currentEnd + s);
  const roster = rosterOf(input);
  const out: SummerUse[] = [];
  for (const h of o.holds) {
    const p = input.me.players.find((a) => a.id === h.id);
    if (!p) continue;
    const deal = resignDeal(g, o, h, p, seasons);
    if (!deal) continue;
    // Next summer's roster with him walking, then him re-signed added.
    const players = roster.map((a) => summerAsset(a.id === h.id ? { ...a, mine: deal.walk } : a));
    const again: BrainstormAsset = summerAsset({ ...p, id: `${p.id}:re-signed`, mine: deal.values });
    const salBy = deal.salBy;
    const side = mySide(g, players, [again], salBy);
    const most = deal.contract ? mostToOffer(g, side.gross, (f) => contractFor(g, o, p, f).salBy, deal.min!, deal.max!) : undefined;
    out.push({
      key: `resign:${h.id}`,
      kind: "re-sign",
      playerId: h.id,
      name: h.name,
      picks: [],
      salaryBySeason: salBy,
      next: salBy[1] ?? 0,
      through: lastSeason(salBy, currentEnd),
      me: r2(side.me),
      gross: r2(side.gross),
      cost: r2(side.cost),
      hold: h.hold,
      priced: deal.priced,
      ...(deal.contract ? { contract: deal.contract } : {}),
      ...(most !== undefined ? { most } : {}),
      values: zero0(deal.values).slice(1),
      notes: [
        deal.priced === "quote" ? `at ${h.quote!.from}'s quote of ${h.quote!.date}` : deal.contract ? `${deal.contract.seasons} seasons from ${M(deal.contract.first)} with ${Math.round(deal.contract.raise * 100)}% raises: ${contractWhy(deal.contract)}; his agent sets the real price` : `at his worth at the going rate each season (${M(salBy[1] ?? 0)} next season); his agent sets the real price`,
        ...(deal.contract ? [most !== undefined ? `he still gains at up to ${M(most)} in year 1` : "he does not gain even at the minimum"] : []),
        `his cap hold is ${M(h.hold)} until he signs or is renounced (CBA Pg. 8)`,
      ],
    });
  }
  return out;
}

/**
 * Each hold signed and traded (CBA Pg. 5-6): at the price a re-sign would pay, to the team that gives the most of its
 * picks while still coming out even, among those that take him into their room next summer and end below apron #1.
 * Against him walking; nothing comes back to Kyle's books (a sender above apron #2 could take none back anyway).
 */
function signAndTradesOf(input: BrainstormInput, g: Grader, o: SummerInput): SummerUse[] {
  const currentEnd = endYear(input.currentSeason);
  const seasons = Array.from({ length: g.S }, (_, s) => currentEnd + s);
  const nextCap: Cap = { ...o.cap, season: seasonText(currentEnd + 1) };
  const leagueW = decayWeights(input.decay, g.S);
  const roster = rosterOf(input);
  const out: SummerUse[] = [];
  for (const h of o.holds) {
    const p = input.me.players.find((a) => a.id === h.id);
    if (!p) continue;
    const deal = resignDeal(g, o, h, p, seasons);
    if (!deal) continue;
    const salBy = deal.salBy;
    const first = salBy[1] ?? 0;
    if (first <= 0) continue;
    // My side: him walking against him gone for their picks; nothing on my books.
    const mine = roster.map((a) => summerAsset(a.id === h.id ? { ...a, mine: deal.walk } : a));
    // Their side: him signed through the new deal, by their timeline, less his salary at the same rate.
    const him: BrainstormAsset = summerAsset({ ...p, id: `${p.id}:signed`, values: deal.values });
    const { mine: _m, ...forThem } = him;
    let best: { team: BrainstormTeam; ps: BrainstormAsset[]; me: number; gross: number; them: number } | undefined;
    let partners = 0;
    for (const team of input.teams) {
      const committed = team.players.reduce((t, a) => t + (summerSalary(input, a.id, g.S)?.[1] ?? 0), 0);
      if (!input.salaryCost || committed + first >= o.cap.bands.apron1 || committed + first > o.cap.bands.softCap) continue;
      partners++;
      const players = team.players.map(summerAsset);
      const timelineW = timelineWeights(team.timeline, g.S);
      const den = timelineW.reduce((t, x, s) => t + x * g.games[s]!, 0);
      if (!den) continue;
      const weighted = (d: readonly number[], w: readonly number[]) => d.reduce((t, x, s) => t + w[s]! * x, 0);
      const gain = seasonDeltas(players, [], [forThem], g.S, NBA_TRADE_WEIGHTS);
      const owned = team.picks.filter((x) => x.pick && x.pick.year > currentEnd).map((x) => ({ year: x.pick!.year, round: x.pick!.round, from: x.pick!.from }));
      const gapsBefore = new Set(stepienGaps(nextCap, owned).map((x) => x.join("-")));
      const picks = team.picks.filter((x) => x.pick && x.pick.year > currentEnd).map(summerAsset);
      for (const ps of upTo(picks, 2)) {
        if (ps.filter((x) => x.pick?.round === 1).length > SUMMER_MAX_FIRSTS) continue;
        if (ps.some((x) => x.pick?.round === 1)) {
          const gone = new Set(ps.map((x) => x.id));
          const left = team.picks.filter((x) => x.pick && x.pick.year > currentEnd && !gone.has(x.id)).map((x) => ({ year: x.pick!.year, round: x.pick!.round, from: x.pick!.from }));
          if (!stepienGaps(nextCap, left).every((x) => gapsBefore.has(x.join("-")))) continue;
        }
        const all = ps.length ? seasonDeltas(players, ps, [forThem], g.S, NBA_TRADE_WEIGHTS) : gain;
        const them = (weighted(gain, timelineW) + weighted(all.map((x, s) => x - gain[s]!), leagueW)) / den - salaryPoints(g, salBy, timelineW, "theirs");
        if (them < 0) continue;
        const side = mySide(g, mine, ps, salBy.map(() => 0));
        if (!best || Math.round(side.me * 100) > Math.round(best.me * 100)) best = { team, ps, me: side.me, gross: side.gross, them };
      }
    }
    if (!best || best.me <= 0) continue;
    const priced = deal.priced;
    out.push({
      key: `st:${h.id}:${best.team.teamId}`,
      kind: "sign-and-trade",
      playerId: h.id,
      name: h.name,
      teamId: best.team.teamId,
      teamName: best.team.name,
      picks: best.ps.map(pickOf).filter((x): x is SummerPick => !!x),
      salaryBySeason: salBy.map(() => 0),
      next: 0,
      through: lastSeason(salBy, currentEnd),
      me: r2(best.me),
      gross: r2(best.gross),
      cost: 0,
      them: r2(best.them),
      hold: h.hold,
      priced,
      newSalary: first,
      partners,
      ...(deal.contract ? { contract: deal.contract } : {}),
      values: zero0(deal.values).slice(1),
      notes: [
        `signed at ${priced === "quote" ? `${h.quote!.from}'s quote of ${h.quote!.date}` : "a re-sign's price"} (${M(first)} next season, through ${lastSeason(salBy, currentEnd)}) and traded to ${best.team.name}, which takes him into its room and ends below apron #1 (${partners} team${partners === 1 ? "" : "s"} fit on this season's lines)`,
        `his ${M(h.hold)} hold leaves your books; nothing comes back but the picks (CBA Pg. 5-6: the matching is on the new contract, and it is made through his agent, the partner and a commissioner)`,
      ],
    });
  }
  return out;
}

/**
 * The free-agency plan: the best use first, each re-graded on my roster with the ones before it signed (a second
 * starter at a full position counts less), while it fits the room left; one contract per team taken for picks. An RFA
 * is never counted on (Dec 22 2026): priced at his worth, his team matches within 48 hours (CBA Pg. 9).
 */
function fillRoom(g: Grader, me: readonly BrainstormAsset[], uses: readonly SummerUse[], track: Tracked, room: number, steps: number): SummerFill {
  const cands = uses.filter((u) => (u.kind === "free-agent" || u.kind === "absorb") && !u.restricted && track.has(u.key));
  const restricted = uses.filter((u) => u.kind === "free-agent" && u.restricted && u.me > 0).map((u) => u.name);
  let roster = [...me];
  let left = room;
  const taken = new Set<string>();
  const teams = new Set<string>();
  const out: SummerFillStep[] = [];
  const passed = new Map<string, SummerFillStep>();
  for (let i = 0; i < steps; i++) {
    let best: { u: SummerUse; me: number } | undefined;
    for (const u of cands) {
      if (taken.has(u.key) || (u.kind === "absorb" && u.teamId && teams.has(u.teamId))) continue;
      const t = track.get(u.key)!;
      const m = mySide(g, roster, t.incoming, t.salBy).me;
      if (m <= 0) continue;
      if (u.next > left) {
        if (!passed.has(u.key)) passed.set(u.key, { key: u.key, me: r2(m), next: u.next, left });
        continue;
      }
      if (!best || m > best.me) best = { u, me: m };
    }
    if (!best) break;
    left -= best.u.next;
    out.push({ key: best.u.key, me: r2(best.me), next: best.u.next, left });
    taken.add(best.u.key);
    passed.delete(best.u.key);
    if (best.u.kind === "absorb" && best.u.teamId) teams.add(best.u.teamId);
    roster = [...roster, ...track.get(best.u.key)!.incoming];
  }
  const M0 = (d: number) => M(Math.max(0, d));
  return {
    room,
    steps: out,
    passed: [...passed.values()].filter((x) => !taken.has(x.key)).sort((a, b) => b.me - a.me).slice(0, 5),
    ...(restricted.length ? { restricted } : {}),
    note: out.length
      ? `${out.length} use${out.length === 1 ? "" : "s"} of the ${M0(room)} room, best first, each graded with the ones before it signed; ${M0(left)} left.`
      : `No use of the ${M0(room)} room gains tonight.`,
  };
}

/**
 * Every use of next summer's room, graded on next summer's roster (Kyle: "Graded by window"): absorbs (best per team,
 * then the best overall), free agents and Kyle's holds re-signed, each with my gain a game after salary. Sorted best
 * first; a use that does not gain is left out (absorbs) or kept with its grade (free agents, re-signs: Kyle may want
 * one anyway, and his switch decides a hold). With the room, the free-agency plan (`fill`).
 */
export function summerUses(o: SummerInput): SummerUses {
  const input = o.brainstorm;
  const charge = o.charge ?? SUMMER_CHARGE;
  const g = graderOf(input, o.rate, charge);
  const currentEnd = endYear(input.currentSeason);
  // Next summer's roster: my players as my side counts them (build C, the holds by Kyle's switch) and my draftees,
  // nothing this season.
  const draftees = drafteesOf(input);
  const me = rosterOf(input).map(summerAsset);
  const track: Tracked = new Map();
  // The realism check (Dec 22 2026): the market's line for a first and what teams here have paid to move a player.
  const line = marketLine(input);
  const moves = marketMoves(input);
  const gate: AbsorbGate | undefined = line.line !== undefined ? { line: line.line, firsts: moves.firsts, bought: new Set(line.comps.map((c) => nbaNameKey(c.player))), stars: [], noReason: [] } : undefined;
  let absorbs: SummerUse[] = [];
  if (gate) for (const team of input.teams) absorbs.push(...absorbsFor(input, g, o, team, me, track, gate));
  absorbs = absorbs.sort((a, b) => b.me - a.me).slice(0, o.absorbs ?? 25);
  const byValue = <T extends { value: number }>(xs: readonly T[]) => [...xs].sort((a, b) => b.value - a.value);
  const realism: SummerRealism = {
    ...(line.line !== undefined ? { line: line.line } : {}),
    lineFrom: line.comps.slice(0, 3).map((c) => `${c.player} ${c.pace}`),
    trades: moves.trades,
    firsts: moves.firsts,
    seconds: moves.seconds,
    stars: byValue(gate?.stars ?? []),
    noReason: byValue(gate?.noReason ?? []),
  };
  const freeAgents = freeAgentsOf(input, g, o, me, track);
  const resigns = resignsOf(input, g, o);
  const signAndTrades = signAndTradesOf(input, g, o);
  const uses = [...absorbs, ...freeAgents, ...resigns, ...signAndTrades].sort((a, b) => b.me - a.me);
  const terms = termsOf(o.cap);
  const competeText = seasonText(input.competeSeason ?? DEFAULT_COMPETE_SEASON);
  const chargeNote: Record<SummerCharge, string> = {
    surplus: `Salary is charged at what it buys at the going rate: each season's salary less the rate's $${(o.rate.intercept / 1e6).toFixed(2)}M base, at $${Math.round(o.rate.perPoint).toLocaleString("en-US")} a point (${o.rate.n} contracts, ${o.rate.season}); a deal at the going rate grades 0, a bargain above it.`,
    compete: `Salary costs nothing before ${competeText} (room that would sit unused); from ${competeText} on it is charged at what it buys at the going rate ($${Math.round(o.rate.perPoint).toLocaleString("en-US")} a point past the rate's base).`,
    rate: `Salary is charged whole at $${Math.round(o.rate.perPoint).toLocaleString("en-US")} a point (${o.rate.n} contracts, ${o.rate.season}), as trades are: a signing at the going rate grades the rate's base below 0.`,
  };
  const notes = [
    `Graded as trades are (Kyle, Dec 5 2026: "Graded by window"): each season's lineup value by your weights (${input.rules.weights.join(" / ")}), less the salary; this season counts nothing. ${chargeNote[charge]}`,
    `A contract taken for picks ends by ${o.endBy} (Kyle: "End by ${o.endBy}"), is overpaid next season at the going rate, and comes with the most of its team's picks (2028 drafts on, two at most) that leaves that team even after the salary it sheds.`,
    realismNote(realism, input.market?.length ?? 0),
    `A free agent signs as the league signs them: year 1 at his worth at the going rate on next season's value (or what this league pays players of his value, when more: the straight line prices stars under what they are paid here), ${terms ? `held to his max (${terms.maxShare.map((m) => `${Math.round(m.share * 100)}%`).join(" / ")} of the soft cap by tenure) and his minimum, then ${terms.seasons} seasons with ${Math.round(terms.raise * 100)}% raises (${terms.age38.seasons} from age ${terms.age38.age})` : "four seasons with 5% raises"}; a re-sign at his agent's quote when one is on record, else the same. Agents set the real prices; "up to" is the most year 1 that still gains.`,
    "A sign-and-trade (your Dec 5 answer, \"Checker + summer plan\") signs a hold at the re-sign price and sends him to the team that gives the most picks while coming out even, among teams that take him into their room next summer and end below apron #1 on this season's lines (CBA Pg. 5-6); a team sending salary back is checked on the Trades page.",
  ];
  if (draftees.length) notes.push(`Your ${draftees.length} pick${draftees.length === 1 ? "" : "s"} in the ${currentEnd} draft are on next summer's roster (${draftees.map((d) => d.name).join(", ")}): a signing who would sit behind them counts as bench.`);
  if (!input.salaryCost) notes.push("No salaries tonight: no contract could be taken for picks.");
  const out: SummerUses = {
    season: seasonText(currentEnd + 1),
    endBy: o.endBy,
    charge,
    realism,
    uses,
    looked: { teams: input.teams.length, absorbs: absorbs.length, freeAgents: freeAgents.length, holds: resigns.length, signAndTrades: signAndTrades.length, draftees: draftees.length },
    notes,
  };
  const room = o.room?.(out);
  if (room !== undefined && Number.isFinite(room)) out.fill = fillRoom(g, me, uses, track, Math.max(0, room), o.fillSteps ?? 8);
  if (out.fill?.restricted?.length) out.notes.push(`Not counted on in the free-agency plan: ${out.fill.restricted.join(", ")}, restricted free agent${out.fill.restricted.length === 1 ? "" : "s"}: at the price the plan pays (his worth), his team matches an offer sheet within 48 hours (CBA Pg. 9). Each stays graded below for an offer sheet above it.`);
  return out;
}

/** The realism check in words, for the page's notes. */
function realismNote(r: SummerRealism, trades: number): string {
  if (r.line === undefined) return trades ? `No contract taken for picks tonight: none of the league's ${trades} trade${trades === 1 ? "" : "s"} read sent a first for a better player, so the plan cannot tell a star his team would sell from a contract it would pay to move.` : "No contract taken for picks tonight: no league trades read, so the plan cannot tell a star his team would sell from a contract it would pay to move.";
  const names = (xs: SummerRealism["stars"], n = 6) => xs.slice(0, n).map((x) => `${x.name} (${x.teamName}, ${x.value})`).join(", ") + (xs.length > n ? ` and ${xs.length - n} more` : "");
  const picks = r.firsts ? `up to ${r.firsts} first${r.firsts === 1 ? "" : "s"} (the most a team here has paid to move a player)` : `seconds only: in the league's ${r.trades} trade${r.trades === 1 ? "" : "s"} this season no team has paid a first to move a player (every first bought a better one)${r.seconds ? "" : ", and none has paid any pick without a better player back"}`;
  return [
    `Realism check (Dec 22 2026): a contract is planned for picks only when its team would really pay to move it. Never a player worth at least ${Math.round(r.line)} points a season next summer (next season and the one after), the least a first has bought in this league (${r.lineFrom.join(", ")}), nor one a first has bought here: his team would sell him for a first.`,
    `Only from a team over the luxury tax line next season on its committed books, where the fee and the aprons bite; below it moving him saves a few dollars of fee.`,
    `The picks: ${picks}.`,
    r.stars.length ? `Left out as stars: ${names(r.stars)}.` : "",
    r.noReason.length ? `Left out, no fee reason: ${names(r.noReason, 4)}.` : "",
  ].filter(Boolean).join(" ");
}
