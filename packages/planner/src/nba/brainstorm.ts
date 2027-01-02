/**
 * The Hawks' trade brainstorm (Kyle, Oct 31 2026; docs/TRADE-BRAINSTORM.md): ideas built the way Kyle wants trades
 * thought about, each in three versions (ask / expected / walk-away), from every team's values, picks, timeline,
 * payroll and Slack talk. Three kinds:
 * - **sell**: an expiring vet or a contract Kyle wants gone, for picks (preferred) or young players back;
 * - **buy**: a player a team is shopping who fits 2029-30, for our picks (spent freely) and expiring salary;
 * - **absorb**: a bad contract a team over apron 2 wants to dump, taken with picks or a young player attached.
 * My side is judged by Kyle's trade weights (today's ×decay beside), theirs by their timeline's window, as the League
 * tab's ideas are, except their currency (Kyle, Nov 5 2026: "picks at going rate"): picks and young rising players, on
 * either side of the trade, count at the league's ×decay window whatever their timeline, since a contender can flip
 * them; a contender's ×0.5 window had made its picks nearly free, and the asks two firsts for a role player.
 * Picks keep their round's value (nba-dynasty-v1.2: the round's outcome spread); a rebuilder's first breaks ties. Withholding
 * (up to `rules.withhold.maxShare` of the year-1 salary) is tried only when a version fails on salary, and is always
 * flagged. Nothing here is sent anywhere: Kyle posts and makes every trade himself.
 */
import type { TradeLotteryView } from "./finish-odds";
import { isProtectedPlayer } from "@fa/core";
import { type Cap, type CapBand, type PickTerm, capBand, pickTermPicks, stepienGaps, taxBill } from "@fa/rules";
import { type SalaryVerdict, type Timeline, nbaNameKey, timelineWeights } from "./league";
import { type FirstComp, type FirstsLine, type MarketTrade, type PaidToMove, PASSES_TO_STOP, firstsLine, paidToMove, passKey } from "./market";
import { type DynastyAsset, NBA_TRADE_WEIGHTS, type NbaTradeWeights, teamValue } from "./trade";
import { type HawksTradeRules, decayWeights } from "./trade-rules";

export type BrainstormKind = "sell" | "buy" | "absorb";
/**
 * "sells-for-picks" (Kyle, Nov 5 2026): every sell idea, whatever the buyer's timeline, so the vets' sales reach the
 * Monday digest now that their buyers are mostly rebuilders (no other tag). It is on every sell, so it adds nothing to
 * the ranking's tag bonus.
 */
export type BrainstormTag = "trade-block" | "apron-2" | "contender" | "sells-for-picks";
export const BRAINSTORM_TAGS: readonly BrainstormTag[] = ["trade-block", "apron-2", "contender", "sells-for-picks"];
export type ReactionReason = "gives-too-much" | "wrong-player" | "wrong-team" | "not-now";
export const REACTION_REASONS: readonly ReactionReason[] = ["gives-too-much", "wrong-player", "wrong-team", "not-now"];

/** How much the other side may lose in the "ask" version (points a game across their window). */
export const ASK_SLACK = 0.5;
/**
 * The most firsts we ask of the other team (Kyle, Nov 5 2026, "going rate + cap"): one in the expected version and the
 * walk-away, two in the ask. Every pick counts at its round's value whatever its slot, so two firsts look cheap
 * to almost any roster; the cap keeps the asks to what a team would answer. Our own firsts are never capped.
 */
export const MAX_FIRSTS_EXPECTED = 1;
export const MAX_FIRSTS_ASK = 2;
/** Each "gives too much" on an idea raises the least we take (or lowers the most we pay) by this much a game. */
export const PRICE_STEP = 0.25;
/**
 * The other team's cost of salary it takes on past this season, as a share of the going rate (Kyle, Dec 8 2026: "Apply
 * all five fixes", fix 3: a dump is priced as the cap room it costs them; contenders over the aprons value expiring
 * money). Counted on their side whenever the salaries are known (`salaryCost`), whatever my side's salary mode.
 */
export const THEIR_SALARY_WEIGHT = 1;
/** Kyle's compete season (Oct 28 2026; front-office.json `competeSeason`, 2030 = 2029-30) when the caller passes none. */
export const DEFAULT_COMPETE_SEASON = 2030;
/** A "wrong team" lowers that team's ideas by this much a game in the ranking. */
export const WRONG_TEAM_PENALTY = 0.5;
/** "Not now" hides an idea this many days. */
export const SNOOZE_DAYS = 14;

export interface BrainstormAsset extends DynastyAsset {
  age?: number;
  /** This season's salary (FODS); null for a G-League contract, undefined when not matched. */
  salary?: number | null;
  /** The last season with salary, when FODS's contract years are known ("2026-27"). */
  through?: string;
  pick?: { year: number; round: 1 | 2; from: string; fromTimeline?: Timeline };
  /**
   * A protected pick or a swap (`pick-terms.ts`; Kyle, Dec 21 2026): `pick` is its base pick, `values` the term's own.
   * A protected 1st counts as a first; a swap never does (no pick changes hands unless it is the better one).
   */
  terms?: PickTerm;
  /** Fantrax's positions (G, F, C), for my players: the buyer screen's "fits their need". */
  positions?: readonly string[];
}

/** A lineup slot (the league map's needs: where a team's best players for it rank in the league's bottom 8). */
export type BuyerSlot = "G" | "F" | "C";

export interface BrainstormTeam {
  teamId: string;
  name: string;
  timeline: Timeline;
  /** FODS's payroll (the League Index card's total), when read. */
  payroll?: number;
  players: BrainstormAsset[];
  picks: BrainstormAsset[];
  /**
   * Protected versions of its 1sts and swaps it could give us (`protectedTerms`, `swapTerms`): offered in a sell beside
   * its plain picks, never two on one pick.
   */
  pickTerms?: BrainstormAsset[];
  /** Players the team is shopping (Slack), by name. */
  shopping: string[];
  /** The team posted that it listens on everyone. */
  openToAll?: boolean;
  /** The slots tonight's league map says it needs. */
  needs?: BuyerSlot[];
}

/** Kyle's reaction to an idea (the Brainstorm page): a thumbs-up, or a thumbs-down with one reason. */
export interface TradeReaction {
  key: string;
  kind: BrainstormKind;
  teamId: string;
  teamName: string;
  /** The player sold, bought or absorbed. */
  focus: string;
  reason: ReactionReason | "up";
  /** For "wrong player": the player not to use for this focus (in the trade's other side for a sell, ours for a buy). */
  player?: string;
  /** YYYY-MM-DD. */
  date: string;
}

export interface BrainstormInput {
  /**
   * `draftees`: every one of my picks in the coming draft, tradeable or not, valued as the draft board expects (the
   * summer plan's roster next summer; `summerUses` falls back to the coming draft's `picks`).
   */
  me: { name: string; players: BrainstormAsset[]; picks: BrainstormAsset[]; draftees?: BrainstormAsset[]; pickTerms?: BrainstormAsset[] };
  teams: BrainstormTeam[];
  rules: HawksTradeRules;
  /** Today's window (×decay a season), shown beside. */
  decay: number;
  /** Games left this season; later seasons count 82. */
  gamesLeft: number;
  /** "2026-27": a contract through it is expiring. */
  currentSeason: string;
  /**
   * The compete season by its ending year (front-office.json `competeSeason`: 2030 = 2029-30; default
   * `DEFAULT_COMPETE_SEASON`). Its index in the window is counted from `currentSeason`, never fixed (audit BUG-061).
   */
  competeSeason?: number;
  /** The apron #2 line (the ruleset's cap bands): a team above it is tagged. */
  apron2?: number;
  /**
   * The ruleset's cap block (bands and fee tiers): with it, each sell idea says what keeping the CBA's share of the
   * sold player's salary does for the buyer (`keepHalf`; Kyle, Nov 30 2026: "Facts only"). Nothing is priced on it.
   */
  cap?: Cap;
  lineup?: NbaTradeWeights;
  /** The CBA's check for a version; `excess` is the incoming salary over the allowance when it fails on matching. */
  salary?: (teamId: string, give: readonly BrainstormAsset[], get: readonly BrainstormAsset[], withheld?: { id: string; amount: number }) => SalaryVerdict & { excess?: number; keep?: { id: string; amount: number } };
  reactions?: readonly TradeReaction[];
  /**
   * The Hawks' approved, unused Disabled Player Exception (CBA Pg. 10; Kyle, Dec 5 2026: "Flag + use once approved"),
   * as `dpeInForce` gives it: with it, the DPE pickup list (Kyle, Dec 6 2026: "Add a DPE pickup list").
   */
  dpe?: { player: string; amount: number };
  /**
   * YYYY-MM-DD, the Pacific day of the run: a "not now" reaction hides its idea while `reaction.date + SNOOZE_DAYS` is
   * after it. The nightly run's Eastern day is already tomorrow and brought the idea back a day early (audit BUG-125).
   */
  date: string;
  /** Ideas kept per player sold or bought, each with a different team (default 3). */
  perFocus?: number;
  /**
   * Salary as a cost on my side (Kyle, Nov 22 2026: "add salary to the brainstorm too"; the League tab's rule,
   * `IdeaOptions.salaryCost`): a player's committed salary by season, the going rate, and whether it ranks (the
   * versions picked and the ideas ordered by my gain less it) or only rides on each version (shadow).
   */
  salaryCost?: { salary: (id: string) => ReadonlyArray<number> | undefined; perPoint: number; rank: boolean };
  /**
   * The league's real trades (#woj-bombs; `marketTrades`): the weakest player a first bought sets the line under which
   * a sell asks for no first (Kyle, Dec 8 2026, fix 5).
   */
  market?: readonly MarketTrade[];
  /**
   * Passes per `passKey(teamId, player)` (an owner's "pass" in his DM, a conversation closed as dead, Kyle's Reject of a
   * pitch): one lowers the least we take by `PRICE_STEP`, `PASSES_TO_STOP` and that team gets no idea for him (fix 4).
   */
  passes?: Readonly<Record<string, number>>;
}

export interface BrainstormVersion {
  label: "ask" | "expected" | "walk-away";
  give: string[];
  get: string[];
  giveNames: string[];
  getNames: string[];
  /** Salary we keep paying for a player we send (year 1), flagged: ask the commissioner how it counts. */
  withheld?: { id: string; name: string; amount: number };
  /** My change per game across my window by Kyle's trade weights, and by today's ×decay. */
  mePerGame: number;
  mePerGameToday: number;
  /** Theirs across their timeline's window. */
  themPerGame: number;
  salary: SalaryVerdict;
  /**
   * Salary weighed (Kyle, Nov 22 2026; `BrainstormInput.salaryCost`): the salary it adds to my books per game across my
   * window at the going rate (negative: it takes salary off), my gain less it, the dollars by season, and the players
   * whose salary is not known (counted as none).
   */
  salaryPerGame?: number;
  mePerGameNet?: number;
  salaryBySeason?: number[];
  salaryUnknown?: string[];
}

export interface KeepHalf {
  /** The dollars we keep this season, and his salary on their books with it. */
  amount: number;
  theirSalary: number;
  /** Their payroll after the expected version, taking him in full and with the share kept. */
  payrollFull: number;
  payrollHalf: number;
  bandFull: CapBand;
  bandHalf: CapBand;
  /** League-fee dollars the kept share saves them this season (the fee tiers on each payroll). */
  feeSaved: number;
}

export interface BrainstormIdea {
  key: string;
  kind: BrainstormKind;
  teamId: string;
  teamName: string;
  timeline: Timeline;
  tags: BrainstormTag[];
  focus: { id: string; name: string };
  versions: BrainstormVersion[];
  /**
   * A sell only: what keeping `rules.withhold.maxShare` of his year-1 salary does for the buyer, on the expected
   * version (their payroll less the salary it sends back, plus his): facts for the pitch, never a price. By the
   * league's books the kept share stays with us as dead money this season and later seasons go to them in full.
   */
  keepHalf?: KeepHalf;
  /** The Red Team's case against (charter Agent 8), and the GM's answer. */
  redTeam: string[];
  rebuttal: string;
  notes: string[];
  /** The ranking key: the expected version's gain for me, plus tag and reaction adjustments. */
  score: number;
  /**
   * The lottery effect of the expected version (Kyle, Nov 30 2026: "build the lottery effect into the trade ideas"):
   * the season with and without it, beside the grade, never in it.
   */
  lottery?: TradeLotteryView;
}

/**
 * The buyer screen (Kyle's build D, Dec 3 2026: "Trades page section", "Picks first", "Sell list, nightly", "Page
 * only"): for each player on the sell list, every team, not only the best three the ideas keep. Each row is the
 * Brainstorm's expected version with that team (else the best one for Kyle, as an inquiry's counter finds it, else why
 * there is none), the picks and the grade after salary for both sides, the team's needs and timeline, the picks it can
 * trade, and its players whose salary alone makes a legal take-back (expiring first). Facts for Kyle; nothing is sent.
 */
export interface BuyerTeam {
  teamId: string;
  name: string;
  timeline: Timeline;
  needs: BuyerSlot[];
  payroll?: number;
  band?: CapBand;
  /**
   * Its picks, each sent alone: `locked` "stepien" when it would leave the team with no first in two drafts in a row
   * (CBA Pg. 5), "too-far" past the drafts that can be traded. Two firsts together can break the rule where one does not.
   */
  picks: Array<{ id: string; name: string; year: number; round: 1 | 2; locked?: "stepien" | "too-far" }>;
  /** Players it is shopping on Slack. */
  shopping: string[];
}

/** One of their players whose salary, sent alone for the player I sell, passes the CBA's check. */
export interface BuyerTakeBack {
  id: string;
  name: string;
  salary: number;
  /** His deal's last season, when the cap tables are read. */
  through?: string;
  expiring: boolean;
  verdict: SalaryVerdict["verdict"];
}

export interface BuyerRow {
  teamId: string;
  /** "expected": the Brainstorm's version that costs them nothing; "best-for-you": none does; "none": no deal. */
  deal: "expected" | "best-for-you" | "none";
  version?: CounterVersion;
  /** The picks back in it, and their value across my window by Kyle's trade weights (the ranking's second key). */
  firsts: number;
  seconds: number;
  pickValue: number;
  /** My gain a game: after salary when it is weighed (`mePerGameNet`), else by the points. */
  me?: number;
  /** Their needs the player I sell plays. */
  fits: BuyerSlot[];
  /** Their payroll after the version (his salary in, less any kept, theirs out), and its band. */
  payrollAfter?: number;
  bandAfter?: CapBand;
  takeBack: BuyerTakeBack[];
  /** Why there is no deal, or why the row is only the best one for Kyle. */
  reason?: string;
  notes: string[];
}

export interface BuyerScreen {
  focus: { id: string; name: string; salary?: number; through?: string; positions?: string[] };
  /** Every team: deals that cost them nothing first, then the best for Kyle, then none; within each, picks first. */
  rows: BuyerRow[];
}

export interface Buyers {
  teams: BuyerTeam[];
  screens: BuyerScreen[];
}

/** One player the approved DPE can take alone: an expiring contract below it, nothing sent back (CBA Pg. 10). */
export interface DpePickup {
  teamId: string;
  teamName: string;
  id: string;
  name: string;
  salary: number;
  /** His deal's last season, when the cap tables have it; without it the check is `unclear`. */
  through?: string;
  /** My lineup's gain this season, points a game (rest of season, lineup-weighted): a rental counts this season only. */
  mePerGame: number;
  /** What losing him costs them a game, their window's way (the Brainstorm's `them`, negative = a loss). */
  themPerGame: number;
  verdict: "legal" | "unclear";
  note?: string;
}

export interface DpePickups {
  dpe: { player: string; amount: number };
  rows: DpePickup[];
  /** Expiring contracts below the DPE that gain me under `MIN_DPE_GAIN` a game or fail the check, not listed. */
  skipped: number;
}

/** Pickups listed (Kyle, Dec 6 2026). */
export const MAX_DPE_PICKUPS = 10;
/** The least a pickup must add to my lineup this season, points a game: below it he is a bench body, not listed. */
export const MIN_DPE_GAIN = 0.1;

/**
 * The DPE pickup list (Kyle, Dec 6 2026: "Add a DPE pickup list"): every other team's player on a contract below the
 * approved DPE that ends this season (or whose end is not read: `unclear`), that the CBA's check passes taken alone with
 * nothing sent, and that gains my lineup this season (at least `MIN_DPE_GAIN` a game). Known expiring deals first, then my gain. Page only.
 */
export function dpePickups(input: BrainstormInput): DpePickups | undefined {
  return withBeforeValues(() => dpePickupsUncached(input));
}
function dpePickupsUncached(input: BrainstormInput): DpePickups | undefined {
  const dpe = input.dpe;
  if (!dpe) return undefined;
  const currentEnd = seasonEnd(input.currentSeason);
  const lineup = input.lineup ?? NBA_TRADE_WEIGHTS;
  const rows: DpePickup[] = [];
  let skipped = 0;
  for (const team of input.teams) {
    for (const p of team.players) {
      const salary = p.salary ?? 0;
      if (!(salary > 0 && salary < dpe.amount)) continue;
      if (p.through && seasonEnd(p.through) > currentEnd) continue;
      const gain = input.gamesLeft > 0 ? (seasonDeltas(input.me.players, [], [p], 1, lineup, true)[0] ?? 0) / input.gamesLeft : 0;
      const check = input.salary?.(team.teamId, [], [p]);
      const verdict = check?.verdict;
      if (gain < MIN_DPE_GAIN || (verdict !== "legal" && verdict !== "unclear")) {
        skipped++;
        continue;
      }
      const them = evaluate(input, team, [], [p]).them;
      rows.push({ teamId: team.teamId, teamName: team.name, id: p.id, name: p.name, salary, ...(p.through ? { through: p.through } : {}), mePerGame: r2(gain), themPerGame: r2(them), verdict, ...(check?.note ? { note: check.note } : {}) });
    }
  }
  rows.sort((a, b) => Number(!!b.through) - Number(!!a.through) || b.mePerGame - a.mePerGame || a.salary - b.salary || a.name.localeCompare(b.name));
  return { dpe: { ...dpe }, rows: rows.slice(0, MAX_DPE_PICKUPS), skipped: skipped + Math.max(0, rows.length - MAX_DPE_PICKUPS) };
}

/** Take-backs listed per row. */
export const MAX_TAKE_BACK = 5;

export interface Brainstorm {
  ideas: BrainstormIdea[];
  /** Per tag, the best ideas' keys (the Monday digest: `rules.delivery.digest.perGroup` each). */
  groups: Record<BrainstormTag, string[]>;
  /** Ideas hidden by a "not now" until a date, by key. */
  snoozed: Array<{ key: string; until: string }>;
  notes: string[];
  /** The buyer screen (build D); absent from snapshots before Dec 2026. */
  buyers?: Buyers;
  /** The DPE pickup list, only while an approved DPE is in force (Kyle, Dec 6 2026). */
  dpePickups?: DpePickups;
}

const r2 = (x: number) => Math.round(x * 100) / 100 || 0;
const money = (x: number) => `$${(x / 1e6).toFixed(1)}M`;
const nameKey = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\b(jr|sr|ii|iii|iv)\b\.?/g, "").replace(/[^a-z0-9]/g, "");
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const seasonEnd = (season: string) => Number(season.slice(0, 4)) + 1;

/** The compete season: its index in the window (this season = 0, clamped to the window) and its label ("2029-30"). */
/** What the currency rule needs: the seasons (this one and the compete one), the window's length and the games left. */
export interface CurrencyInput {
  currentSeason: string;
  competeSeason?: number;
  rules: { weights: readonly number[] };
  gamesLeft: number;
}

function competeOf(input: Pick<CurrencyInput, "currentSeason" | "competeSeason" | "rules">): { k: number; label: string } {
  const end = input.competeSeason ?? DEFAULT_COMPETE_SEASON;
  const k = Math.min(Math.max(0, end - seasonEnd(input.currentSeason)), Math.max(0, input.rules.weights.length - 1));
  return { k, label: `${end - 1}-${String(end % 100).padStart(2, "0")}` };
}

/** Every non-empty subset up to `max` items, in the items' order. */
function subsets<T>(items: readonly T[], max: number): T[][] {
  const out: T[][] = [];
  const walk = (start: number, acc: T[]) => {
    if (acc.length) out.push([...acc]);
    if (acc.length === max) return;
    for (let i = start; i < items.length; i++) walk(i + 1, [...acc, items[i]!]);
  };
  walk(0, []);
  return out;
}

/** One team's lineup-weighted value change in each season of the window. */
export function seasonDeltas(players: readonly BrainstormAsset[], gives: readonly BrainstormAsset[], incoming: readonly BrainstormAsset[], seasons: number, lineup: NbaTradeWeights, own = false): number[] {
  const out = new Set(gives.map((a) => a.id));
  const before = [...players, ...gives.filter((a) => a.kind === "pick")];
  const after = [...players.filter((a) => !out.has(a.id)), ...incoming];
  // My side (`own`) counts each asset as I would (`mine`: past his deal only if he re-signs, build C); theirs by `values`.
  const v = (a: BrainstormAsset, s: number) => ((own ? a.mine : undefined) ?? a.values)[s] ?? 0;
  const beforeValue = (s: number) => cachedBefore(players, lineup, `${own ? 1 : 0}|${s}|${before.slice(players.length).map((a) => a.id).join(",")}`, () => teamValue(before, lineup, (a) => v(a, s)));
  return Array.from({ length: seasons }, (_, s) => teamValue(after, lineup, (a) => v(a, s)) - beforeValue(s));
}

/**
 * A roster's value before a trade is the same for every candidate of one search (it changes only with the picks sent,
 * which join the "before" side), so within one brainstorm call it is worked out once per roster, weights, side, season
 * and picks sent (audit O-08). The cache lives only while a call of `brainstormTrades`, `inquiryCounters`, `gradeTrade`
 * or `dpePickups` runs, so nothing is remembered between inputs; the numbers are the same with it off.
 */
export const beforeValueCache = { enabled: true };
let beforeValues: Map<readonly BrainstormAsset[], Map<NbaTradeWeights, Map<string, number>>> | undefined;
function cachedBefore(players: readonly BrainstormAsset[], lineup: NbaTradeWeights, key: string, compute: () => number): number {
  if (!beforeValues) return compute();
  let byLineup = beforeValues.get(players);
  if (!byLineup) beforeValues.set(players, (byLineup = new Map()));
  let byKey = byLineup.get(lineup);
  if (!byKey) byLineup.set(lineup, (byKey = new Map()));
  let value = byKey.get(key);
  if (value === undefined) byKey.set(key, (value = compute()));
  return value;
}
function withBeforeValues<T>(run: () => T): T {
  if (beforeValues || !beforeValueCache.enabled) return run();
  beforeValues = new Map();
  try {
    return run();
  } finally {
    beforeValues = undefined;
  }
}

export interface Sides {
  /** My gain per game: by the points alone, or less the salary's cost when salary ranks (`salaryCost.rank`). */
  me: number;
  /** My gain by the points alone. */
  gross: number;
  today: number;
  them: number;
  /** Salary weighed (Kyle, Nov 22 2026): its cost per game across my window, and the dollars it adds each season. */
  cost?: number;
  salBy?: number[];
  unknown?: string[];
}

/** The salary a trade adds to my books each season (taken on less sent; picks none), and its cost per game. */
function salaryCostOf(input: BrainstormInput, give: readonly BrainstormAsset[], get: readonly BrainstormAsset[], keep = 0): Pick<Sides, "cost" | "salBy" | "unknown"> {
  const sc = input.salaryCost && input.salaryCost.perPoint > 0 ? input.salaryCost : undefined;
  if (!sc) return {};
  const S = input.rules.weights.length;
  const of = (a: BrainstormAsset) => (a.kind === "player" ? sc.salary(a.id) : []);
  const unknown = [...give, ...get].filter((a) => a.kind === "player" && sc.salary(a.id) === undefined).map((a) => a.name);
  // A withheld share of a player we send stays on my books this season (`keep`).
  const salBy = Array.from({ length: S }, (_, s) => get.reduce((t, a) => t + (of(a)?.[s] ?? 0), 0) - give.reduce((t, a) => t + (of(a)?.[s] ?? 0), 0) + (s === 0 ? keep : 0));
  const w = input.rules.weights;
  const games = (s: number) => (s === 0 ? input.gamesLeft : 82);
  const den = w.reduce((t, x, s) => t + x * games(s), 0);
  const share = (s: number) => (s === 0 ? Math.min(1, input.gamesLeft / 82) : 1);
  const cost = den ? salBy.reduce((t, d, s) => t + (w[s]! * d * share(s)) / sc.perPoint, 0) / den : 0;
  return { cost, salBy, ...(unknown.length ? { unknown } : {}) };
}

/**
 * A rising young player (25 or under, worth at least his current 82-game pace in the compete season): the brainstorm's
 * "young" (audit BUG-061's reading of `values`).
 */
function isRising(input: CurrencyInput, a: Pick<BrainstormAsset, "kind" | "age" | "values">): boolean {
  if (a.kind !== "player" || (a.age ?? 99) > 25) return false;
  const k = competeOf(input).k;
  const pace82 = input.gamesLeft > 0 ? ((a.values[0] ?? 0) / input.gamesLeft) * 82 : (a.values[1] ?? 0);
  // A player with no value at all (a G-League stash, a name nothing matched) is not "at his pace": 0 ≥ 0 counted him
  // as currency at the league's rate (audit BUG-128).
  const compete = a.values[k] ?? 0;
  return compete > 0 && compete >= pace82;
}

/** Trade currency (Kyle, Nov 5 2026): picks and rising young players, worth the league's going rate to any team. */
export function isCurrency(input: CurrencyInput, a: Pick<BrainstormAsset, "kind" | "age" | "values">): boolean {
  return a.kind === "pick" || isRising(input, a);
}

function evaluate(input: BrainstormInput, team: BrainstormTeam, give: readonly BrainstormAsset[], get: readonly BrainstormAsset[]): Sides {
  const S = input.rules.weights.length;
  const lineup = input.lineup ?? NBA_TRADE_WEIGHTS;
  const games = Array.from({ length: S }, (_, s) => (s === 0 ? input.gamesLeft : 82));
  const weighted = (deltas: readonly number[], w: readonly number[]) => deltas.reduce((t, d, s) => t + w[s]! * d, 0);
  const per = (deltas: number[], w: readonly number[]) => {
    const den = w.reduce((t, x, s) => t + x * games[s]!, 0);
    return den ? weighted(deltas, w) / den : 0;
  };
  const mine = seasonDeltas(input.me.players, give, get, S, lineup, true);
  // Their side: the rest of the trade by their timeline's window; what the currency adds to it (its lineup effect on
  // their roster, given the rest) by the league's ×decay window, whatever their timeline; in their window's points a
  // game. A rebuilder's window is the league's but for this season at half (Kyle, Nov 5 2026).
  const timelineW = timelineWeights(team.timeline, S);
  const leagueW = decayWeights(input.decay, S);
  const cur = (a: BrainstormAsset) => isCurrency(input, a);
  const theirs = seasonDeltas(team.players, get, give, S, lineup);
  const rest = seasonDeltas(team.players, get.filter((a) => !cur(a)), give.filter((a) => !cur(a)), S, lineup);
  const currency = theirs.map((d, s) => d - rest[s]!);
  const den = timelineW.reduce((t, x, s) => t + x * games[s]!, 0);
  const sal = salaryCostOf(input, give, get);
  // Fix 3 (Dec 8 2026): the salary they take on past this season costs them its cap room at the going rate, by their
  // timeline; salary they send us past this season is room they gain. This season's money is the CBA check's business.
  const perPoint = input.salaryCost?.perPoint ?? 0;
  const theirSalary = sal.salBy && perPoint > 0 ? sal.salBy.reduce((t, d, s) => (s === 0 ? t : t + (timelineW[s]! * -d) / perPoint), 0) * THEIR_SALARY_WEIGHT : 0;
  const them = den ? (weighted(rest, timelineW) + weighted(currency, leagueW) - theirSalary) / den : 0;
  const gross = per(mine, input.rules.weights);
  const me = input.salaryCost?.rank && sal.cost !== undefined ? gross - sal.cost : gross;
  return { me, gross, today: per(mine, leagueW), them, ...sal };
}

export interface Candidate {
  give: BrainstormAsset[];
  get: BrainstormAsset[];
  v: Sides;
  firsts: number;
  rebuilderFirsts: number;
}

/** Picks back preferred (Kyle): at an equal gain to 0.1 a game, more firsts, then rebuilders' firsts, then fewer pieces. */
function better(a: Candidate, b: Candidate, key: (c: Candidate) => number): number {
  const d = Math.round(key(b) * 10) - Math.round(key(a) * 10);
  return d || b.firsts - a.firsts || b.rebuilderFirsts - a.rebuilderFirsts || a.give.length + a.get.length - (b.give.length + b.get.length);
}

function countFirsts(picks: readonly BrainstormAsset[], protectedFree = false): { firsts: number; rebuilderFirsts: number } {
  // A swap moves no first; a protected 1st is one, unless Kyle's rule lets one back for an expiring vet (`protectedFree`).
  const firsts = picks.filter((p) => p.pick?.round === 1 && p.terms?.kind !== "swap" && !(protectedFree && p.terms?.kind === "protected"));
  return { firsts: firsts.length, rebuilderFirsts: firsts.filter((p) => p.pick?.fromTimeline === "rebuilder").length };
}

/** Every pick an asset stands on: a plain pick's own, each pick of a protected pick's chain, both picks of a swap. */
function picksUnder(a: BrainstormAsset): string[] {
  const key = (p: { year: number; round: number; from: string }) => `${p.year}|${p.round}|${p.from}`;
  if (a.terms?.kind === "swap") return [key(a.terms.pick), key(a.terms.with)];
  if (a.terms) return pickTermPicks(a.terms).map(key);
  return a.pick ? [key(a.pick)] : [];
}

/** Two assets of one trade on the same pick (a pick plain and protected, a swap on a pick that also goes): never offered. */
export function picksClash(assets: readonly BrainstormAsset[]): boolean {
  const seen = new Set<string>();
  for (const k of assets.flatMap(picksUnder)) {
    if (seen.has(k)) return true;
    seen.add(k);
  }
  return false;
}

function version<L extends CounterVersion["label"]>(input: BrainstormInput, team: BrainstormTeam, label: L, c: Candidate, keepIllegal = false): (Omit<BrainstormVersion, "label"> & { label: L }) | undefined {
  let salary: SalaryVerdict & { excess?: number; keep?: { id: string; amount: number } } = input.salary ? input.salary(team.teamId, c.give, c.get) : { verdict: "unchecked" };
  let withheld: BrainstormVersion["withheld"];
  // Withholding (Kyle: "i dont mind keeping half the players salary"): only when the version fails on salary, on a
  // player we send, at most the CBA's share of his year-1 salary; always flagged. The check's least to keep first (it
  // knows a band change can need far less than the excess: build A, Dec 3 2026), then the excess on each player.
  if (salary.verdict === "illegal" && input.salary && (salary.excess !== undefined || salary.keep)) {
    const sent = c.give.filter((a) => a.kind === "player" && (a.salary ?? 0) > 0);
    const tries = [
      ...(salary.keep ? sent.filter((p) => p.id === salary.keep!.id).map((p) => ({ p, amount: salary.keep!.amount })) : []),
      ...(salary.excess !== undefined ? sent.map((p) => ({ p, amount: Math.ceil(salary.excess! / 1000) * 1000 })) : []),
    ];
    for (const { p, amount } of tries) {
      if (amount > input.rules.withhold.maxShare * p.salary!) continue;
      const again = input.salary(team.teamId, c.give, c.get, { id: p.id, amount });
      if (again.verdict !== "illegal") {
        withheld = { id: p.id, name: p.name, amount };
        salary = { verdict: again.verdict === "legal" ? "unclear" : again.verdict, note: `${again.note ? `${again.note}; ` : ""}withholds ${money(amount)} of ${p.name}'s year-1 salary: ask the commissioner how withheld salary counts (provision withheld-salary)` };
        break;
      }
    }
  }
  if (salary.verdict === "illegal" && !keepIllegal) return undefined;
  const { excess: _excess, keep: _keep, ...verdict } = salary;
  // Salary weighed: a withheld share stays on my books this season, so it is counted again with it.
  const sal = withheld && c.v.cost !== undefined ? salaryCostOf(input, c.give, c.get, withheld.amount) : c.v;
  return {
    label,
    give: c.give.map((a) => a.id),
    get: c.get.map((a) => a.id),
    giveNames: c.give.map((a) => a.name),
    getNames: c.get.map((a) => a.name),
    ...(withheld ? { withheld } : {}),
    mePerGame: r2(c.v.gross),
    mePerGameToday: r2(c.v.today),
    themPerGame: r2(c.v.them),
    salary: verdict,
    ...(sal.cost !== undefined ? { salaryPerGame: r2(sal.cost), mePerGameNet: r2(c.v.gross - sal.cost), salaryBySeason: sal.salBy!.map((d) => Math.round(d)) } : {}),
    ...(sal.unknown?.length ? { salaryUnknown: sal.unknown } : {}),
  };
}

/**
 * The first legal version along an ordering of candidates, however far down it is (audit, Nov 24: only the first 40 were
 * tried, so a trade whose 40 best shapes all failed salary matching had no version though a legal one followed). The
 * candidate sets are a few hundred at most, each check arithmetic. Exported for the tests.
 */
export function firstLegal(input: BrainstormInput, team: BrainstormTeam, label: BrainstormVersion["label"], ordered: readonly Candidate[], skip: ReadonlySet<Candidate>): { c: Candidate; v: BrainstormVersion } | undefined {
  for (const c of ordered) {
    if (skip.has(c)) continue;
    const v = version(input, team, label, c);
    if (v) return { c, v };
  }
  return undefined;
}

/**
 * The three versions from a set of candidates. Sell / absorb (we receive): expected = the most for me that costs them
 * nothing; ask = more, at most `ASK_SLACK` a game against them; walk-away = the least I take (my gain at the floor).
 * Buy (we pay): expected = the cheapest that costs them nothing; ask = cheaper still, within `ASK_SLACK`; walk-away =
 * the most I pay while my gain stays at the floor. When we receive, the expected version and the walk-away take at
 * most `MAX_FIRSTS_EXPECTED` of their firsts and the ask at most `MAX_FIRSTS_ASK`; a buy's firsts are ours (`firsts` 0).
 */
function threeVersions(input: BrainstormInput, team: BrainstormTeam, cands: readonly Candidate[], kind: BrainstormKind, floor: number, maxFirsts = MAX_FIRSTS_ASK): BrainstormVersion[] | undefined {
  const fair = cands.filter((c) => c.v.them >= 0 && c.v.me >= floor && c.firsts <= Math.min(MAX_FIRSTS_EXPECTED, maxFirsts));
  const expected = firstLegal(input, team, "expected", [...fair].sort((a, b) => better(a, b, (c) => c.v.me)), new Set());
  if (!expected) return undefined;
  const used = new Set([expected.c]);
  const askPool = cands.filter((c) => c.v.them >= -ASK_SLACK && c.v.me > expected.c.v.me + 0.05 && c.firsts <= Math.min(MAX_FIRSTS_ASK, maxFirsts));
  const ask = firstLegal(input, team, "ask", [...askPool].sort((a, b) => better(a, b, (c) => c.v.me)), used);
  if (ask) used.add(ask.c);
  const walkPool = kind === "buy" ? fair.filter((c) => c.v.them > expected.c.v.them + 0.05) : fair.filter((c) => c.v.me < expected.c.v.me - 0.05);
  // Sell / absorb: the smallest gain for me still at the floor; buy: the most they get while mine stays at it.
  const walk = firstLegal(input, team, "walk-away", [...walkPool].sort((a, b) => (kind === "buy" ? better(a, b, (c) => c.v.them) : better(a, b, (c) => -c.v.me))), used);
  return [...(ask ? [ask.v] : []), expected.v, ...(walk ? [walk.v] : [])];
}

/** This season's 82-game pace (fantasy points): `values[0]` is the rest of this season only. */
function paceOf(input: Pick<BrainstormInput, "gamesLeft">, a: Pick<BrainstormAsset, "values">): number {
  return input.gamesLeft > 0 ? ((a.values[0] ?? 0) / input.gamesLeft) * 82 : (a.values[1] ?? 0);
}

/**
 * What the market prices a player on: this season's 82-game pace and next season's value, averaged (a buyer pays for
 * now and the year after; a player hurt today keeps his next season).
 */
export function marketValueOf(input: Pick<BrainstormInput, "gamesLeft">, a: Pick<BrainstormAsset, "values">): number {
  return (paceOf(input, a) + (a.values[1] ?? 0)) / 2;
}

/** Each player's market value (`marketValueOf`) by name across the league, for the market's reads. */
function marketPaceOf(input: BrainstormInput): (name: string) => number | undefined {
  const pace = new Map<string, number>();
  for (const a of [...input.me.players, ...input.teams.flatMap((t) => t.players)]) if (a.kind === "player") pace.set(nbaNameKey(a.name), marketValueOf(input, a));
  return (n) => pace.get(nbaNameKey(n));
}

/** The market's line for a first (`firstsLine`) on this input's values, by name across the league. */
export function marketLine(input: BrainstormInput): FirstsLine {
  if (!input.market?.length) return { comps: [] };
  return firstsLine(input.market, marketPaceOf(input));
}

/** What teams have paid in this league to move a player (`paidToMove`), on this input's values. */
export function marketMoves(input: BrainstormInput): PaidToMove {
  return paidToMove(input.market ?? [], marketPaceOf(input));
}

/** What an ask may hold (`sellFirstsCap`): its firsts, and for a bench vet one 2nd at most and no young player. */
export interface AskCap {
  max: number;
  /** A bench vet (under the market's line, not a rising young player): a 2nd or less (Kyle's card, Dec 22 2026). */
  bench?: boolean;
  why?: string;
}

/**
 * The most firsts this league has paid for a player worth `value` or less (the market's comps: a first bought a starter,
 * two firsts only a star, Fox, on Dec 22 2026), at most `MAX_FIRSTS_ASK`; 0 under the line. Undefined with no trade read
 * (no line), as before.
 */
export function firstsPaidFor(line: FirstsLine, value: number): { max: number; comp?: FirstComp } | undefined {
  if (line.line === undefined) return undefined;
  const paid = line.comps.filter((c) => c.pace <= value).sort((a, b) => b.firsts - a.firsts || b.pace - a.pace)[0];
  return paid ? { max: Math.min(MAX_FIRSTS_ASK, paid.firsts), comp: paid } : { max: 0 };
}

/**
 * What an absorb may ask with the contract it takes (Dec 29 2026: the ask caps of Kyle's card, Dec 22 2026, "Asks are
 * capped", carried to absorbs): no more firsts and no more seconds than any team in this league has paid to move a
 * player (`marketMoves`; to Dec 29 every dump here went for seconds: Ayton and Keon Johnson with Simmons came to the
 * Hawks with two each, Ball, Wagner and Mann with one). A protected 1st and a 1st swap count as firsts here (a swap
 * from a rebuilder is about one). No trade read (`moves` undefined): as before.
 */
export function dumpOk(moves: PaidToMove | undefined, ex: readonly BrainstormAsset[]): boolean {
  if (!moves) return true;
  const firsts = ex.filter((a) => a.pick?.round === 1).length;
  const seconds = ex.filter((a) => a.pick?.round === 2).length;
  return firsts <= Math.min(MAX_FIRSTS_ASK, moves.firsts) && seconds <= moves.seconds;
}

/** The absorb's note on what the league has paid to move a player (`dumpOk`). */
export function dumpNote(moves: PaidToMove): string {
  const most = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
  if (!moves.firsts && !moves.seconds) return `no pick asked: in this league's ${moves.trades} trades no team has paid a pick to move a player`;
  if (!moves.firsts) return `seconds only, ${most(moves.seconds, "2nd")} at most: in this league's ${moves.trades} trades no team has paid a first to move a player`;
  return `at most ${most(Math.min(MAX_FIRSTS_ASK, moves.firsts), "first")} and ${most(moves.seconds, "2nd")}: the most a team in this league has paid to move a player`;
}

/**
 * The most an ask for `focus` holds (Kyle, Dec 8 2026, fixes 1 and 5; his card Dec 22 2026, "Build them now": "Asks are
 * capped: two 1sts only for a star, one for a starter, a 2nd or less for bench vets"): no first for a contract ending
 * this season (an expiring vet goes for players and seconds) or a player under the market's line (no first in this
 * league bought anyone weaker); else no more firsts than this league has paid for a player of his value or less
 * (`firstsPaidFor`). A bench vet (under the line and not a rising young player) brings back a 2nd at most and no young
 * player. With the reason, for the idea's notes.
 */
export function sellFirstsCap(input: BrainstormInput, focus: BrainstormAsset, line: FirstsLine = marketLine(input)): AskCap {
  const value = marketValueOf(input, focus);
  const bench = line.line !== undefined && value < line.line && !isRising(input, focus);
  const benchWhy = bench ? `${focus.name} is a bench vet here (under the least a first has bought, and not a rising young player): a 2nd or less, no young player` : undefined;
  const withBench = (cap: AskCap): AskCap => (bench ? { ...cap, bench, why: [cap.why, benchWhy].filter(Boolean).join("; ") } : cap);
  const expiring = !!focus.through && seasonEnd(focus.through) <= seasonEnd(input.currentSeason);
  if (expiring) return withBench({ max: 0, why: `no first asked: ${focus.name}'s contract ends this season, and expiring vets go for players and seconds` });
  if (line.line !== undefined && value < line.line) {
    const weakest = line.comps[0];
    return withBench({ max: 0, why: `no first asked: ${focus.name}'s value (${Math.round(value)} points a season, now and next) is under the least a first has bought in this league (${weakest ? `${weakest.player}, ${weakest.pace}` : line.line})` });
  }
  const paid = firstsPaidFor(line, value);
  if (paid && paid.max < MAX_FIRSTS_ASK) {
    const stars = line.comps.filter((c) => c.firsts > paid.max).sort((a, b) => a.pace - b.pace);
    const star = stars[0];
    return { max: paid.max, why: `at most ${paid.max} first asked: no team in this league has paid more for a player of ${focus.name}'s value (${Math.round(value)} points a season, now and next) or less${star ? ` (${star.firsts} went only for ${star.player}, ${star.pace})` : ""}` };
  }
  return { max: MAX_FIRSTS_ASK };
}

/** A bench vet's ask (`AskCap.bench`): no first of any kind (a swap or a protected one included), one 2nd at most, no rising young player. */
function benchOk(input: BrainstormInput, get: readonly BrainstormAsset[]): boolean {
  const picks = get.filter((a) => a.kind === "pick");
  if (picks.some((a) => a.pick?.round === 1 || a.terms)) return false;
  if (picks.length > 1) return false;
  return !get.some((a) => isRising(input, a));
}

/** Passes on this team and player (`BrainstormInput.passes`). */
function passesOn(input: BrainstormInput, teamId: string, player: string): number {
  return input.passes?.[passKey(teamId, player)] ?? 0;
}

function tagsOf(input: BrainstormInput, team: BrainstormTeam, kind: BrainstormKind): BrainstormTag[] {
  const tags: BrainstormTag[] = [];
  if (team.shopping.length || team.openToAll) tags.push("trade-block");
  if (input.apron2 !== undefined && team.payroll !== undefined && team.payroll > input.apron2) tags.push("apron-2");
  if (team.timeline === "contender" && kind === "sell") tags.push("contender");
  if (kind === "sell") tags.push("sells-for-picks");
  return tags;
}

function redTeam(input: BrainstormInput, idea: Omit<BrainstormIdea, "redTeam" | "rebuttal" | "score">, focus: BrainstormAsset): { redTeam: string[]; rebuttal: string } {
  const exp = idea.versions.find((v) => v.label === "expected")!;
  const compete = competeOf(input);
  const out: string[] = [];
  if (idea.kind === "sell") {
    out.push(`${focus.name} is worth ${focus.values[0]!.toFixed(0)} lineup points this season; selling now costs the ${input.currentSeason} lineup (${r2(exp.mePerGameToday)} a game by today's weights).`);
    if (idea.timeline === "contender") out.push(`${idea.teamName} is a contender: its firsts are likely late picks, and they count here at the round's value, not a late slot's.`);
  } else if (idea.kind === "buy") {
    out.push(`${focus.name}'s later seasons come from the aging curve and an early-season pace; if he settles lower, the picks are gone.`);
    if (focus.age !== undefined && focus.age + compete.k >= 29) out.push(`${focus.name} is ${focus.age}: by ${compete.label} he is ${focus.age + compete.k}.`);
  } else {
    out.push(`Taking ${focus.name} adds ${money(focus.salary ?? 0)} this season${focus.through ? ` through ${focus.through}` : " (his contract's length is not read yet: the monthly cap tables)"}; it eats next summer's room.`);
  }
  if (idea.versions.some((v) => v.themPerGame <= -ASK_SLACK / 2)) out.push("The ask leans hard our way: a lopsided trade can be reversed by the commissioner within 48 hours (CBA Pg. 6).");
  if (idea.versions.some((v) => v.withheld)) out.push("Withholding salary: how it counts on each side is not written in the CBA; ask the commissioner before posting (provision withheld-salary).");
  if (idea.versions.some((v) => v.salary.verdict === "unchecked")) out.push("Salaries unchecked: FODS's salaries for one side are not read yet.");
  const rebuttal =
    idea.kind === "sell"
      ? `Stay the course: ${focus.name}'s value is mostly this season, and what comes back lasts into ${compete.label} (${r2(exp.mePerGame)} a game by the compete weights).`
      : idea.kind === "buy"
        ? `${focus.name} fits ${compete.label} and picks are currency (Kyle: spend them freely, Stepien permitting): ${r2(exp.mePerGame)} a game by the compete weights.`
        : `Paid to take it: the picks or the young player outlast the contract (${r2(exp.mePerGame)} a game by the compete weights).`;
  return { redTeam: out, rebuttal };
}

/** What keeping the CBA's share of a sold player's salary does for the buyer on the expected version; undefined without the cap, their payroll or his salary. */
function keepHalfOf(input: BrainstormInput, team: BrainstormTeam, focus: BrainstormAsset, exp: BrainstormVersion): KeepHalf | undefined {
  const salary = focus.salary ?? 0;
  if (!input.cap || team.payroll === undefined || salary <= 0) return undefined;
  const amount = Math.floor((input.rules.withhold.maxShare * salary) / 1000) * 1000;
  if (amount <= 0) return undefined;
  const theirs = new Map(team.players.map((a) => [a.id, a.salary ?? 0]));
  const back = exp.get.reduce((s, id) => s + (theirs.get(id) ?? 0), 0);
  const payrollFull = team.payroll - back + salary;
  const payrollHalf = payrollFull - amount;
  return {
    amount,
    theirSalary: salary - amount,
    payrollFull,
    payrollHalf,
    bandFull: capBand(input.cap, payrollFull),
    bandHalf: capBand(input.cap, payrollHalf),
    feeSaved: r2(taxBill(input.cap, payrollFull).fee - taxBill(input.cap, payrollHalf).fee),
  };
}

/**
 * A team's young core: its best rising young players by the compete season's value, this many, never asked for (Kyle,
 * Dec 22 2026, the trade push: "realistic" asks; the night before, Kuzma's ideas asked Cleveland for Paolo Banchero,
 * Chicago for Franz Wagner and the Lakers for Scottie Barnes, and a bench guard bought New Orleans's Cameron Boozer: no
 * GM trades the two young players he is building around for a vet, whatever our model makes of their salaries).
 */
export const YOUNG_CORE = 2;

/**
 * What a team can send back for one of ours (the sell's returns): up to two of its picks, alone or with one of its
 * rising young players or one of its cheapest salaries (filler for matching), or a young player alone or with filler.
 * The young players and the filler are four each at most; its young core (`YOUNG_CORE`) is neither.
 */
function sellReturns(input: BrainstormInput, team: BrainstormTeam): { young: BrainstormAsset[]; core: BrainstormAsset[]; returns: BrainstormAsset[][] } {
  const compete = competeOf(input);
  const competeValue = (a: BrainstormAsset) => a.values[compete.k] ?? 0;
  const pace82 = (a: BrainstormAsset) => (input.gamesLeft > 0 ? ((a.values[0] ?? 0) / input.gamesLeft) * 82 : (a.values[1] ?? 0));
  const rising = [...team.players].filter((a) => isRising(input, a)).sort((a, b) => competeValue(b) - competeValue(a));
  const core = rising.slice(0, YOUNG_CORE);
  const young = rising.slice(YOUNG_CORE, YOUNG_CORE + 4);
  const filler = [...team.players].filter((a) => (a.salary ?? 0) > 0 && !young.includes(a) && !core.includes(a)).sort((a, b) => competeValue(a) + pace82(a) - (competeValue(b) + pace82(b))).slice(0, 4);
  const returns: BrainstormAsset[][] = [];
  for (const ps of subsets(team.picks, 2)) {
    returns.push(ps);
    for (const y of young) returns.push([y, ...ps]);
    for (const f of filler) returns.push([f, ...ps]);
  }
  for (const y of young) {
    returns.push([y]);
    for (const f of filler) returns.push([y, f]);
  }
  // Protected 1sts and swaps (Kyle, Dec 21 2026): each alone, with a young player or filler, a protected 1st with one of
  // their 2nds, a swap with any one of their picks; never two on one pick.
  for (const t of team.pickTerms ?? []) {
    returns.push([t]);
    for (const y of young) returns.push([y, t]);
    for (const f of filler) returns.push([f, t]);
    for (const p of team.picks) if ((t.terms?.kind === "swap" || p.pick?.round === 2) && !picksClash([t, p])) returns.push([t, p]);
  }
  return { young, core, returns };
}

/**
 * Every return for one of ours, graded, without a "wrong player" Kyle named for it. A return with a protected pick or a
 * swap is left out when it takes more firsts than the sell may (`maxFirsts`): the plain ones stay, as before, for the
 * buyer screen's reasons. `protectedFree`: a protected 1st does not count as a first (front-office.json
 * `trades.pickTerms.protectedForExpiring`, for a sell whose cap is the expiring rule).
 */
function sellCandidates(input: BrainstormInput, team: BrainstormTeam, focus: BrainstormAsset, returns: readonly BrainstormAsset[][], banned: ReadonlySet<string>, cap: AskCap = { max: MAX_FIRSTS_ASK }, protectedFree = false): Candidate[] {
  const maxFirsts = cap.max;
  return returns
    .filter((r) => r.filter((a) => a.kind === "player").length <= input.rules.maxPerSide && !r.some((a) => banned.has(nameKey(a.name))))
    .filter((r) => !cap.bench || benchOk(input, r))
    .map((get) => ({ get, counts: countFirsts(get, protectedFree) }))
    .filter(({ get, counts }) => !get.some((a) => a.terms) || counts.firsts <= maxFirsts)
    .map(({ get, counts }) => ({ give: [focus], get, v: evaluate(input, team, [focus], get), ...counts }));
}

/** May a sell's return carry a protected 1st when its cap allows no first (`trades.pickTerms.protectedForExpiring`)? */
function protectedFreeFor(input: BrainstormInput, focus: BrainstormAsset): boolean {
  const expiring = !!focus.through && seasonEnd(focus.through) <= seasonEnd(input.currentSeason);
  return expiring && !!input.rules.pickTerms?.protectedForExpiring;
}

/** A counter's version: the Brainstorm's three, or the inquiry's own two (Kyle, Dec 1 2026: "3 versions + theirs"). */
export type CounterVersion = Omit<BrainstormVersion, "label"> & { label: BrainstormVersion["label"] | "best-for-you" | "theirs" };

/** When no version leaves the other team even, the best one for Kyle costs them at most this much a game. */
export const BEST_FOR_YOU_SLACK = 1;

/**
 * Counters for an owner who asks about one of Kyle's players (Kyle, Dec 1 2026: "Counters for inquiries"; "3 versions +
 * theirs"): the Brainstorm's sell of that player to that team (ask / expected / walk-away: their picks the Stepien rule
 * lets them send, their young players and filler, as the nightly ideas build it, Kyle's reactions on that idea
 * included); when none leaves them even, the best one for Kyle that costs them at most `BEST_FOR_YOU_SLACK` a game
 * (else the one that costs them least), with what they lose; and the version built on the players of theirs they named,
 * as named, kept even when its salaries do not match (the check says why). An untouchable player gets no counter.
 * Undefined when the team or the player is not in the input.
 */
export interface InquiryCounter {
  teamId: string;
  teamName: string;
  timeline: Timeline;
  focus: { id: string; name: string };
  untouchable?: boolean;
  versions: CounterVersion[];
  bestForYou?: CounterVersion;
  theirs?: CounterVersion;
  redTeam: string[];
  rebuttal: string;
  notes: string[];
}

/**
 * When no version leaves them even: the best for Kyle that costs them at most `BEST_FOR_YOU_SLACK` a game, else the one
 * that costs them least of those that gain him anything (an inquiry's counter and the buyer screen alike).
 */
function bestForYouOf(input: BrainstormInput, team: BrainstormTeam, cands: readonly Candidate[], floor: number, maxFirsts = MAX_FIRSTS_ASK): { c: Candidate; v: BrainstormVersion } | undefined {
  const capped = cands.filter((c) => c.firsts <= Math.min(MAX_FIRSTS_ASK, maxFirsts));
  const near = capped.filter((c) => c.v.me > floor && c.v.them >= -BEST_FOR_YOU_SLACK);
  return firstLegal(input, team, "expected", [...near].sort((a, b) => better(a, b, (c) => c.v.me)), new Set()) ?? firstLegal(input, team, "expected", capped.filter((c) => c.v.me > floor).sort((a, b) => b.v.them - a.v.them), new Set());
}

export function inquiryCounters(input: BrainstormInput, q: { teamId: string; focusId: string; theirIds?: readonly string[] }): InquiryCounter | undefined {
  return withBeforeValues(() => inquiryCountersUncached(input, q));
}
function inquiryCountersUncached(input: BrainstormInput, q: { teamId: string; focusId: string; theirIds?: readonly string[] }): InquiryCounter | undefined {
  const team = input.teams.find((t) => t.teamId === q.teamId);
  const focus = input.me.players.find((a) => a.id === q.focusId);
  if (!team || !focus) return undefined;
  const base = { teamId: team.teamId, teamName: team.name, timeline: team.timeline, focus: { id: focus.id, name: focus.name } };
  if (isProtectedPlayer(focus.name, input.rules.untouchable)) {
    return { ...base, untouchable: true, versions: [], redTeam: [], rebuttal: "", notes: [`${focus.name} is untouchable (front-office.json trades.untouchable): no counter.`] };
  }
  const reactions = input.reactions ?? [];
  const key = `sell:${nameKey(focus.name)}:${team.teamId}`;
  const raised = PRICE_STEP * reactions.filter((r) => r.key === key && r.reason === "gives-too-much").length;
  const passed = passesOn(input, team.teamId, focus.name);
  const floor = raised - PRICE_STEP * Math.min(passed, PASSES_TO_STOP - 1);
  const banned = new Set(reactions.filter((r) => r.kind === "sell" && nameKey(r.focus) === nameKey(focus.name) && r.reason === "wrong-player" && r.player).map((r) => nameKey(r.player!)));
  const cap = sellFirstsCap(input, focus);
  const cands = sellCandidates(input, team, focus, sellReturns(input, team).returns, banned, cap, protectedFreeFor(input, focus));
  const versions: CounterVersion[] = threeVersions(input, team, cands, "sell", floor, cap.max) ?? [];
  const notes: string[] = [
    ...(raised ? [`your "gives too much" on this idea raised the least we take by ${raised.toFixed(2)} a game`] : []),
    ...(passed ? [`${team.name} passed on him ${passed === 1 ? "once" : `${passed} times`}: the price came down ${PRICE_STEP.toFixed(2)} a game`] : []),
    ...(cap.why ? [cap.why] : []),
  ];
  let bestForYou: CounterVersion | undefined;
  if (!versions.length) {
    const pick = bestForYouOf(input, team, cands, floor, cap.max);
    if (pick) {
      bestForYou = { ...pick.v, label: "best-for-you" };
      notes.push(`no version leaves ${team.name} even: the best one for you ${pick.c.v.them >= -BEST_FOR_YOU_SLACK ? `that costs them at most ${BEST_FOR_YOU_SLACK} a game` : "costs them the least of those that gain you anything"} (${r2(pick.c.v.them)} a game for them).`);
    } else notes.push(`no counter with ${team.name} gains you anything for ${focus.name}.`);
  }
  let theirs: CounterVersion | undefined;
  const named = (q.theirIds ?? []).map((id) => team.players.find((a) => a.id === id) ?? team.picks.find((a) => a.id === id) ?? team.pickTerms?.find((a) => a.id === id)).filter((a): a is BrainstormAsset => !!a);
  if (named.length) {
    const c: Candidate = { give: [focus], get: named, v: evaluate(input, team, [focus], named), ...countFirsts(named) };
    theirs = version(input, team, "theirs", c, true);
  }
  const lead = versions.find((v) => v.label === "expected") ?? bestForYou;
  const idea = { key, kind: "sell" as const, ...base, tags: [], versions: lead ? [{ ...lead, label: "expected" as const }] : [], notes };
  const rt = lead ? redTeam(input, idea, focus) : { redTeam: [], rebuttal: "" };
  return { ...base, versions, ...(bestForYou ? { bestForYou } : {}), ...(theirs ? { theirs } : {}), ...rt, notes };
}

/**
 * One trade graded as the Brainstorm grades its versions (the counter-offer autopilot, Dec 7 2026): the Hawks send
 * `give`, the team sends `get` (players' Fantrax ids, picks as `pick:<year>|<round>|<from>`), my gain by Kyle's weights,
 * theirs by their timeline, the CBA's salary check (an illegal trade is kept, the check says why; a failing one is not
 * withheld into shape: the trade is graded as written). `missing` lists the ids neither side holds (never guessed);
 * undefined when the team is not in the input or a side is empty after that.
 */
export function gradeTrade(input: BrainstormInput, q: { teamId: string; give: readonly string[]; get: readonly string[]; label?: CounterVersion["label"] }): { version?: CounterVersion; missing: string[] } {
  return withBeforeValues(() => gradeTradeUncached(input, q));
}
function gradeTradeUncached(input: BrainstormInput, q: { teamId: string; give: readonly string[]; get: readonly string[]; label?: CounterVersion["label"] }): { version?: CounterVersion; missing: string[] } {
  const team = input.teams.find((t) => t.teamId === q.teamId);
  if (!team) return { missing: [] };
  const mine = [...input.me.players, ...input.me.picks, ...(input.me.pickTerms ?? [])];
  const theirs = [...team.players, ...team.picks, ...(team.pickTerms ?? [])];
  const missing: string[] = [];
  const find = (pool: readonly BrainstormAsset[], id: string) => {
    const a = pool.find((x) => x.id === id);
    if (!a) missing.push(id);
    return a;
  };
  const give = q.give.map((id) => find(mine, id)).filter((a): a is BrainstormAsset => !!a);
  const get = q.get.map((id) => find(theirs, id)).filter((a): a is BrainstormAsset => !!a);
  if (!give.length || !get.length) return { missing };
  const c: Candidate = { give, get, v: evaluate(input, team, give, get), ...countFirsts(get) };
  // The trade as written: no share of a salary withheld to make it pass (a share of 0 is never enough).
  const asWritten: BrainstormInput = { ...input, rules: { ...input.rules, withhold: { ...input.rules.withhold, maxShare: 0 } } };
  const v = version(asWritten, team, q.label ?? "theirs", c, true);
  return { ...(v ? { version: v } : {}), missing };
}

/** A team's facts for the buyer screen: needs, payroll and band, and which of its picks can go alone. */
function buyerTeam(input: BrainstormInput, team: BrainstormTeam): BuyerTeam {
  const cap = input.cap;
  const owned = team.picks.filter((p) => p.pick).map((p) => ({ year: p.pick!.year, round: p.pick!.round, from: p.pick!.from }));
  const start = cap ? Number(cap.season.slice(0, 4)) : 0;
  // The day's horizon (audit BUG-058): from June 1 of the next draft's year, a draft later.
  const before = cap?.picks.stepien ? new Set(stepienGaps(cap, owned, input.date).map((g) => g[0])) : undefined;
  const picks = team.picks
    .filter((p) => p.pick)
    .map((p) => {
      const k = p.pick!;
      let locked: "stepien" | "too-far" | undefined;
      if (cap && k.year > start + cap.picks.yearsOut) locked = "too-far";
      else if (cap && before && k.round === 1) {
        const after = owned.filter((o) => !(o.year === k.year && o.round === k.round && o.from === k.from));
        if (stepienGaps(cap, after, input.date).some((g) => !before.has(g[0]))) locked = "stepien";
      }
      return { id: p.id, name: p.name, year: k.year, round: k.round, ...(locked ? { locked } : {}) };
    })
    .sort((a, b) => a.year - b.year || a.round - b.round || a.name.localeCompare(b.name));
  return {
    teamId: team.teamId,
    name: team.name,
    timeline: team.timeline,
    needs: [...(team.needs ?? [])],
    ...(team.payroll !== undefined ? { payroll: team.payroll } : {}),
    ...(cap && team.payroll !== undefined ? { band: capBand(cap, team.payroll) } : {}),
    picks,
    shopping: [...team.shopping],
  };
}

/**
 * One team's row on the buyer screen for one of my sells: the expected version (else the best for Kyle, else why none),
 * its picks and grade after salary, their payroll after, and their players whose salary alone is a legal take-back.
 */
function buyerRow(input: BrainstormInput, team: BrainstormTeam, focus: BrainstormAsset, cands: readonly Candidate[], versions: BrainstormVersion[] | undefined, floor: number, notes: string[], maxFirsts = MAX_FIRSTS_ASK): BuyerRow {
  const currentEnd = seasonEnd(input.currentSeason);
  const expected = versions?.find((v) => v.label === "expected");
  let lead: CounterVersion | undefined = expected;
  let reason: string | undefined;
  if (!lead) {
    const best = bestForYouOf(input, team, cands, floor, maxFirsts);
    if (best) {
      lead = { ...best.v, label: "best-for-you" };
      const them = r2(best.c.v.them);
      reason =
        them >= 0
          ? `the versions that leave ${team.name} even take two of its firsts (the expected takes at most one): the best for you leaves them +${them.toFixed(2)} a game`
          : them >= -BEST_FOR_YOU_SLACK
            ? `no version leaves ${team.name} even: the best for you costs them ${Math.abs(them).toFixed(2)} a game`
            : `no version leaves ${team.name} even: of those that gain you anything, the one that costs them least costs them ${Math.abs(them).toFixed(2)} a game`;
    } else if (!cands.length) reason = `${team.name} has nothing to send back: no picks, rising young players or salary to match`;
    else if (!cands.some((c) => c.v.me > floor)) reason = `nothing ${team.name} can send gains you anything${floor ? ` past your raised floor (${floor.toFixed(2)} a game)` : ""}`;
    else if (!cands.some((c) => c.v.me > floor && c.firsts <= Math.min(MAX_FIRSTS_ASK, maxFirsts))) reason = `only a return with more firsts than this league has paid for him gains you anything (${maxFirsts === 0 ? "no first" : `at most ${maxFirsts}`})`;
    else {
      const top = [...cands].filter((c) => c.v.me > floor).sort((a, b) => better(a, b, (c) => c.v.me))[0]!;
      const note = version(input, team, "expected", top, true)?.salary.note;
      reason = `every return that gains you anything fails the CBA's salary check${note ? ` (the best: ${note})` : ""}`;
    }
  }
  const picksBack = lead ? [...team.picks, ...(team.pickTerms ?? [])].filter((p) => lead!.get.includes(p.id)) : [];
  const w = input.rules.weights;
  const pickValue = Math.round(picksBack.reduce((t, p) => t + p.values.reduce((u, x, s) => u + (w[s] ?? 0) * x, 0), 0));
  const theirSalary = new Map(team.players.map((a) => [a.id, a.salary ?? 0]));
  const payrollAfter = lead && team.payroll !== undefined && focus.salary != null ? team.payroll - lead.get.reduce((t, id) => t + (theirSalary.get(id) ?? 0), 0) + focus.salary - (lead.withheld?.id === focus.id ? lead.withheld.amount : 0) : undefined;
  const takeBack: BuyerTakeBack[] = [];
  const check = input.salary;
  if (check) {
    for (const p of team.players) {
      if (!((p.salary ?? 0) > 0)) continue;
      const verdict = check(team.teamId, [focus], [p]).verdict;
      if (verdict !== "legal" && verdict !== "unclear") continue;
      const expiring = !!p.through && seasonEnd(p.through) <= currentEnd;
      takeBack.push({ id: p.id, name: p.name, salary: p.salary!, ...(p.through ? { through: p.through } : {}), expiring, verdict });
    }
  }
  // Expiring first, then the deal that ends soonest (unknown last), then the smaller salary.
  const end = (t: BuyerTakeBack) => (t.through ? seasonEnd(t.through) : 9999);
  takeBack.sort((a, b) => Number(b.expiring) - Number(a.expiring) || end(a) - end(b) || a.salary - b.salary);
  const positions = new Set(focus.positions ?? []);
  return {
    teamId: team.teamId,
    deal: expected ? "expected" : lead ? "best-for-you" : "none",
    ...(lead ? { version: lead } : {}),
    firsts: picksBack.filter((p) => p.pick?.round === 1 && p.terms?.kind !== "swap").length,
    seconds: picksBack.filter((p) => p.pick?.round === 2).length,
    pickValue,
    ...(lead ? { me: lead.mePerGameNet ?? lead.mePerGame } : {}),
    fits: (team.needs ?? []).filter((n) => positions.has(n)),
    ...(payrollAfter !== undefined ? { payrollAfter } : {}),
    ...(payrollAfter !== undefined && input.cap ? { bandAfter: capBand(input.cap, payrollAfter) } : {}),
    takeBack: takeBack.slice(0, MAX_TAKE_BACK),
    ...(reason ? { reason } : {}),
    notes,
  };
}

const DEAL_TIER: Record<BuyerRow["deal"], number> = { expected: 0, "best-for-you": 1, none: 2 };
/** Picks first (Kyle, Dec 3 2026): deals that cost them nothing, then firsts back, the picks' value, my gain. */
export function byPicksFirst(a: BuyerRow, b: BuyerRow): number {
  return DEAL_TIER[a.deal] - DEAL_TIER[b.deal] || b.firsts - a.firsts || b.pickValue - a.pickValue || (b.me ?? -Infinity) - (a.me ?? -Infinity) || a.teamId.localeCompare(b.teamId);
}

export function brainstormTrades(input: BrainstormInput): Brainstorm {
  return withBeforeValues(() => brainstormTradesUncached(input));
}
function brainstormTradesUncached(input: BrainstormInput): Brainstorm {
  const rules = input.rules;
  const perFocus = input.perFocus ?? 3;
  const reactions = input.reactions ?? [];
  const sellNames = new Set(rules.sell.names.map(nameKey));
  const currentEnd = seasonEnd(input.currentSeason);
  const expiring = (a: BrainstormAsset) => !!a.through && seasonEnd(a.through) <= currentEnd;
  // Never offered: Kyle's untouchables, by the system's one matcher (`@fa/core`; audit H-17).
  const myPlayers = input.me.players.filter((a) => !isProtectedPlayer(a.name, rules.untouchable));
  const sells = myPlayers.filter((a) => (rules.sell.expiring && expiring(a) && (a.salary ?? 0) > 0) || sellNames.has(nameKey(a.name)));
  const priceFloor = (key: string) => PRICE_STEP * reactions.filter((r) => r.key === key && r.reason === "gives-too-much").length;
  const wrongPlayers = (kind: BrainstormKind, focus: string) => new Set(reactions.filter((r) => r.kind === kind && nameKey(r.focus) === nameKey(focus) && r.reason === "wrong-player" && r.player).map((r) => nameKey(r.player!)));
  const wrongTeam = (teamId: string) => reactions.filter((r) => r.teamId === teamId && r.reason === "wrong-team").length;
  const snoozed = reactions.filter((r) => r.reason === "not-now").map((r) => ({ key: r.key, until: addDays(r.date, SNOOZE_DAYS) })).filter((s) => s.until > input.date);
  const isSnoozed = (key: string) => snoozed.some((s) => s.key === key);
  const maxPlayers = rules.maxPerSide;
  const line = marketLine(input);
  // What this league has paid to move a player (`marketMoves`): an absorb asks no more (Dec 29 2026, the caps of Kyle's
  // card of Dec 22 carried to absorbs). Undefined with no trade read, as before.
  const moves = input.market?.length ? marketMoves(input) : undefined;
  const ideas: BrainstormIdea[] = [];
  // The buyer screen (build D): every team for each sell, beside the ideas' best three.
  const buyerTeams: BuyerTeam[] = [];
  const screens = new Map(sells.map((f) => [f.id, [] as BuyerRow[]]));

  const finish = (kind: BrainstormKind, team: BrainstormTeam, focus: BrainstormAsset, versions: BrainstormVersion[] | undefined, notes: string[]) => {
    const key = `${kind}:${nameKey(focus.name)}:${team.teamId}`;
    if (!versions?.length || isSnoozed(key)) return;
    const tags = tagsOf(input, team, kind);
    const exp = versions.find((v) => v.label === "expected")!;
    const keepHalf = kind === "sell" ? keepHalfOf(input, team, focus, exp) : undefined;
    const base = { key, kind, teamId: team.teamId, teamName: team.name, timeline: team.timeline, tags, focus: { id: focus.id, name: focus.name }, versions, notes, ...(keepHalf ? { keepHalf } : {}) };
    const bonusTags = tags.filter((t) => t !== "sells-for-picks").length;
    const gain = input.salaryCost?.rank ? (exp.mePerGameNet ?? exp.mePerGame) : exp.mePerGame;
    ideas.push({ ...base, ...redTeam(input, base, focus), score: r2(gain + 0.05 * bonusTags - WRONG_TEAM_PENALTY * wrongTeam(team.teamId)) });
  };

  // The compete season's value against this season's, both on the 82-game scale (audit BUG-061): `values[0]` is the
  // rest of this season only, so late in a season nearly everyone looked "rising"; the index comes from the seasons.
  const compete = competeOf(input);
  const competeValue = (a: BrainstormAsset) => a.values[compete.k] ?? 0;
  for (const team of input.teams) {
    const theirPicks = team.picks;
    const { young, core, returns } = sellReturns(input, team);

    // ---- Sell: one of ours for picks (preferred), a young player, and salary back when matching needs it ----
    if (sells.length) buyerTeams.push(buyerTeam(input, team));
    for (const focus of sells) {
      const cap = sellFirstsCap(input, focus, line);
      const cands = sellCandidates(input, team, focus, returns, wrongPlayers("sell", focus.name), cap, protectedFreeFor(input, focus));
      const key = `sell:${nameKey(focus.name)}:${team.teamId}`;
      const passed = passesOn(input, team.teamId, focus.name);
      const floor = priceFloor(key) - PRICE_STEP * Math.min(passed, PASSES_TO_STOP - 1);
      const versions = threeVersions(input, team, cands, "sell", floor, cap.max);
      const floorNote = [
        ...(priceFloor(key) ? [`your "gives too much" raised the least we take by ${priceFloor(key).toFixed(2)} a game`] : []),
        ...(passed ? [passed >= PASSES_TO_STOP ? `${team.name} passed ${passed} times: not pitched again` : `${team.name} passed once: the price came down ${PRICE_STEP.toFixed(2)} a game`] : []),
        ...(cap.why ? [cap.why] : []),
      ];
      if (passed < PASSES_TO_STOP) finish("sell", team, focus, versions, floorNote);
      const until = snoozed.find((s) => s.key === key)?.until;
      const rowNotes = [...floorNote, ...(until ? [`your "not now" hides this idea until ${until}`] : []), ...(wrongTeam(team.teamId) ? [`you marked ${team.name} "wrong team"`] : [])];
      screens.get(focus.id)!.push(buyerRow(input, team, focus, cands, versions, floor, rowNotes, cap.max));
    }

    // ---- Buy: a shopped player who fits the compete season, for our picks and expiring salary ----
    const shopped = new Set(team.shopping.map(nameKey));
    const targets = team.players.filter((a) => shopped.has(nameKey(a.name)) && competeValue(a) > 0 && (a.age ?? 99) <= 27);
    if (targets.length) {
      const myPicks = [...input.me.picks].sort((a, b) => (b.values.reduce((s, v) => s + v, 0)) - a.values.reduce((s, v) => s + v, 0));
      const firsts = myPicks.filter((p) => p.pick?.round === 1).slice(0, 10);
      // Our protected 1sts (Kyle, Dec 21 2026): each alone or with one of our six most valuable picks, never on one pick.
      const termSets = (input.me.pickTerms ?? []).flatMap((t) => [[t], ...myPicks.slice(0, 6).filter((p) => !picksClash([t, p])).map((p) => [t, p])]);
      const pickSets = [...subsets(myPicks.slice(0, 14), 2), ...subsets(firsts, 3).filter((s) => s.length === 3), ...termSets];
      const salarySets: BrainstormAsset[][] = [[], ...subsets(sells, 2)];
      for (const focus of targets) {
        const banned = wrongPlayers("buy", focus.name);
        // Never more of our firsts than this league has paid for a player of his value (Kyle's card, Dec 22 2026).
        const paid = firstsPaidFor(line, marketValueOf(input, focus));
        const cands: Candidate[] = [];
        for (const ps of pickSets) {
          if (paid && countFirsts(ps).firsts > paid.max) continue;
          for (const ss of salarySets) {
            if (ss.length > maxPlayers || ss.some((a) => banned.has(nameKey(a.name))) || ps.some((a) => banned.has(nameKey(a.name)))) continue;
            const give = [...ss, ...ps];
            cands.push({ give, get: [focus], v: evaluate(input, team, give, [focus]), firsts: 0, rebuilderFirsts: 0 });
          }
        }
        const key = `buy:${nameKey(focus.name)}:${team.teamId}`;
        const floor = priceFloor(key);
        if (passesOn(input, team.teamId, focus.name) >= PASSES_TO_STOP) continue;
        const paidNote = paid && paid.max < MAX_FIRSTS_ASK ? [`at most ${paid.max} of our firsts: no team in this league has paid more for a player of ${focus.name}'s value (${Math.round(marketValueOf(input, focus))} points a season, now and next)`] : [];
        finish("buy", team, focus, threeVersions(input, team, cands, "buy", floor), [`on ${team.name}'s trade block (Slack)`, ...(floor ? [`your "gives too much" lowered the most we pay by ${floor.toFixed(2)} a game`] : []), ...paidNote]);
      }
    }

    // ---- Absorb: a team over apron 2 dumps a contract, with picks or a young player attached ----
    if (input.apron2 !== undefined && team.payroll !== undefined && team.payroll > input.apron2) {
      const bad = [...team.players].filter((a) => (a.salary ?? 0) >= 10_000_000 && !young.includes(a) && !core.includes(a)).sort((a, b) => (a.values.reduce((s, v) => s + v, 0) / a.salary!) - b.values.reduce((s, v) => s + v, 0) / b.salary!).slice(0, 2);
      const outSets = subsets(sells, 2);
      for (const focus of bad) {
        const banned = wrongPlayers("absorb", focus.name);
        const cands: Candidate[] = [];
        const extras: BrainstormAsset[][] = [[], ...subsets(theirPicks, 2), ...young.map((y) => [y]), ...(team.pickTerms ?? []).map((t) => [t])];
        for (const ex of extras) {
          if (!dumpOk(moves, ex)) continue;
          for (const out of outSets) {
            const get = [focus, ...ex];
            if (get.filter((a) => a.kind === "player").length > maxPlayers || out.length > maxPlayers || [...get, ...out].some((a) => a.id !== focus.id && banned.has(nameKey(a.name)))) continue;
            cands.push({ give: out, get, v: evaluate(input, team, out, get), ...countFirsts(ex) });
          }
        }
        const key = `absorb:${nameKey(focus.name)}:${team.teamId}`;
        if (passesOn(input, team.teamId, focus.name) >= PASSES_TO_STOP) continue;
        finish("absorb", team, focus, threeVersions(input, team, cands, "absorb", priceFloor(key)), [`${team.name} is over apron 2 (${money(team.payroll)}): it cannot take back more salary than it sends`, ...(moves ? [dumpNote(moves)] : [])]);
      }
    }
  }

  // Keep the best few teams per player sold / bought / absorbed, then rank everything.
  const byFocus = new Map<string, BrainstormIdea[]>();
  for (const i of ideas) byFocus.set(`${i.kind}:${nameKey(i.focus.name)}`, [...(byFocus.get(`${i.kind}:${nameKey(i.focus.name)}`) ?? []), i]);
  const kept = [...byFocus.values()].flatMap((list) => list.sort((a, b) => b.score - a.score).slice(0, perFocus)).sort((a, b) => b.score - a.score);
  const perGroup = rules.delivery.digest.perGroup;
  const groups = Object.fromEntries(BRAINSTORM_TAGS.map((t) => [t, kept.filter((i) => i.tags.includes(t)).slice(0, perGroup).map((i) => i.key)])) as Record<BrainstormTag, string[]>;
  const notes = [
    `${sells.length} to sell (${sells.map((a) => a.name).join(", ") || "none"}): the contracts ending in ${input.currentSeason}${rules.sell.names.length ? ` and ${rules.sell.names.join(", ")}` : ""}; untouchable: ${rules.untouchable.join(", ") || "none"}.`,
    "Picks are valued by their round (the spread of its real outcomes in a lineup, nba-dynasty-v1.2); a rebuilder's first breaks ties, never changes a number.",
    line.line !== undefined
      ? `The market's line for a first: ${line.line} points a season (${line.comps.map((c) => `${c.player} ${c.pace}`).join(", ")}, from ${input.market!.length} league trades); a sell under it asks for no first.`
      : `No league trade read shows what a first buys${input.market?.length ? ` (${input.market.length} trades read)` : ""}: only expiring contracts are kept from asking for one.`,
  ];
  const buyers: Buyers = {
    teams: buyerTeams,
    screens: sells.map((f) => ({
      focus: { id: f.id, name: f.name, ...(f.salary != null ? { salary: f.salary } : {}), ...(f.through ? { through: f.through } : {}), ...(f.positions?.length ? { positions: [...f.positions] } : {}) },
      rows: screens.get(f.id)!.sort(byPicksFirst),
    })),
  };
  const pickups = dpePickups(input);
  return { ideas: kept, groups, snoozed, notes, buyers, ...(pickups ? { dpePickups: pickups } : {}) };
}

/** One line per idea for the Monday digest: its expected version. */
export function brainstormLine(idea: BrainstormIdea): string {
  const v = idea.versions.find((x) => x.label === "expected") ?? idea.versions[0]!;
  return `${idea.teamName}: ${v.giveNames.join(" + ")} for ${v.getNames.join(" + ")}${v.withheld ? ` (keep ${money(v.withheld.amount)})` : ""} · ${v.mePerGame >= 0 ? "+" : ""}${v.mePerGame.toFixed(2)}/g`;
}

/** The WordPress post for a version Kyle liked (Operations' draft; he edits and posts it, and makes the trade on Fantrax). */
export function draftBrainstormPost(idea: BrainstormIdea, v: BrainstormVersion, myName: string): string {
  const lines = [`Trade: ${myName} / ${idea.teamName}`, `${myName} receive: ${v.getNames.join(", ")}`, `${idea.teamName} receive: ${v.giveNames.join(", ")}`];
  if (v.withheld) lines.push(`${myName} withhold ${money(v.withheld.amount)} of ${v.withheld.name}'s year-1 salary (CBA Pg. 5; confirm with the commissioner how it counts first)`);
  lines.push(
    "",
    "Reasoning:",
    `${myName}: ${idea.kind === "sell" ? "picks and youth for a rebuild" : idea.kind === "buy" ? "a player for the long haul" : "assets for taking on salary"} (${v.mePerGame >= 0 ? "+" : ""}${v.mePerGame.toFixed(1)} lineup points a game by our numbers).`,
    `${idea.teamName}: ${idea.timeline === "contender" ? "help for a contender now" : idea.timeline === "rebuilder" ? "value for a rebuild" : "a better fit for their lineup"}${idea.kind === "absorb" ? " and salary relief" : ""} (${v.themPerGame >= 0 ? "+" : ""}${v.themPerGame.toFixed(1)} a game across their window).`,
    "",
    `(Draft by the Hawks' front office, the ${v.label} version: check the names, edit the reasoning, then post on WordPress and make the trade on Fantrax.)`,
  );
  return lines.join("\n");
}

/** The Slack message to the other owner (Kyle sends it himself). */
export function draftBrainstormSlack(idea: BrainstormIdea, v: BrainstormVersion): string {
  const opener = idea.kind === "buy" ? `Saw ${idea.focus.name} on the block.` : idea.kind === "absorb" ? "If you need room under the apron, I can help." : `Would ${idea.focus.name} help you?`;
  return `${opener} What about ${v.giveNames.join(" + ")} for ${v.getNames.join(" + ")}${v.withheld ? `, with me keeping ${money(v.withheld.amount)} of ${v.withheld.name}'s salary this season` : ""}? Open to tweaks.`;
}
