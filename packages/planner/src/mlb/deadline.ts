/**
 * Gwinnett's 2027 trade deadline plan (Kyle, Dec 16 2026: "start building them all if you can", on the coordinator's
 * list whose item 3 is "In-season trade deadline plan for Gwinnett: buy and sell rules for the 2027 deadline, using the
 * rival tracker"; docs/BASEBALL-DEADLINE.md; the rules in `leagues/baseball/deadline-2027.json`). Pure: built each
 * morning with the NL East rival tracker from what the jobs stored (the GM desk's read: Gwinnett's roster, FODS's
 * calendar and, in season, its standings; the 30 rosters) and the model's values. It decides nothing on FODS: its
 * offers go to the trade agent, each a DM on Kyle's Approve, and a yes is his to make himself.
 *
 * Four answers each morning:
 * 1. When: the deadline (FODS's 2027 calendar once it shows it, else the plan's working date) and the phase (preview
 *    before Opening Day, early, scout, deal, last call, closed).
 * 2. Buy, hold or sell: Gwinnett's deficit on its nearest way into the playoffs (the NL East lead or the third NL
 *    wildcard) in units of what luck alone moves over the games left (each game a coin flip: sqrt(left / 2) games).
 *    No forecast model: the projected lineup strength is shown beside it, never used (a study first). Before the
 *    season, Kyle's direction (compete for the NL East) stands.
 * 3. What to buy, or sell: deals with the teams on the other side (sellers when buying, buyers when selling), each one
 *    or two players for one, read on both sides the way the CBA's money works in season (the rest of 2027's salary is a
 *    budget, not a value: the buyer pays only what is left, the seller is refunded nothing) and on the model's dynasty
 *    readings after 2027; of the packages both teams take, the one that splits the gain most evenly (Kyle, of the
 *    Hawks' asks: "way too much").
 * 4. What changed: a new phase, a new posture, the deadline's date set on FODS, a new best offer. One push at most.
 */
import { z } from "zod";
import { type BaseballCalendar, type BaseballDeskRead, type BaseballRosterPage, type BaseballRosterPlayer, type BaseballStandings, type BaseballStandingsRow, calendarDay, money } from "./desk";
import { type MlbValue, type MlbValuesFile, type PitcherRole, bestLineup, bestPar, leagueFarms, onTeamIn, playerNameKey, valueOf, withPitcherRoles } from "./strength";
import { type TradeSheet, type TradeSheetOffer, parseTradeProtections } from "./trade-agent";
import { pacificDay } from "@fa/core";

export const BASEBALL_DEADLINE_KIND = "baseball-deadline";
export const MLB_DYNASTY_FILE = (season: number) => `fixtures/models/mlb-dynasty-${season}.json`;

/* ------------------------------------------------------------ settings ------------------------------------------------------------ */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const weights = z.tuple([z.number(), z.number(), z.number(), z.number(), z.number()]);
const directionMap = <T extends z.ZodTypeAny>(t: T) => z.object({ compete: t, retool: t, rebuild: t });
const configSchema = z.object({
  season: z.number().int(),
  dates: z.object({
    openingDay: day,
    regularSeasonEnd: day,
    allStar: day.optional(),
    deadline: day,
    deadlineStatus: z.enum(["working", "announced"]),
    postseasonEligibility: day.optional(),
  }),
  phases: z.object({ scoutDays: z.number().int().positive(), dealDays: z.number().int().positive(), lastCallDays: z.number().int().positive() }),
  posture: z.object({
    minGamesPlayed: z.number().int().nonnegative(),
    buyWithinSd: z.number(),
    sellBeyondSd: z.number(),
    sellMaxGamesLeft: z.number().int().positive(),
    games: z.number().int().positive(),
    playoffs: z.object({ divisionWinners: z.number().int().positive(), wildcards: z.number().int().nonnegative() }),
    preseason: z.enum(["compete", "retool", "rebuild"]),
  }),
  money: z.object({ taxLine: z.number().positive(), overMax: z.number().nonnegative(), overMaxDecided: z.string().optional(), pickPenaltyOver: z.number().positive(), minSalary: z.number().positive() }),
  value: z.object({ pricePerPar: z.number().positive(), weights: directionMap(weights), prospectShare: directionMap(z.number().nonnegative()), arbShare: z.record(z.string(), z.number()) }),
  buy: z.object({ minGainPar: z.number().nonnegative(), maxOffers: z.number().int().nonnegative(), perTeam: z.number().int().positive(), perPlayer: z.number().int().positive(), maxGive: z.number().int().min(1).max(2), rentalsFirst: z.boolean(), ballast: z.number().int().nonnegative().default(8), ballastMinM: z.number().nonnegative().default(0.5) }),
  sell: z.object({ restWeight: z.number().min(0).max(1).default(0.3), minAge: z.number(), maxYearsAfter: z.number().int().nonnegative(), maxOffers: z.number().int().nonnegative(), perTeam: z.number().int().positive(), maxGet: z.number().int().min(1).max(2), noFutureToDivision: z.boolean() }),
  core: z.object({ topCompete: z.number().int().nonnegative(), youngAge: z.number(), youngControlYears: z.number().int(), youngMinRetoolM: z.number(), farmTop: z.number().int().nonnegative(), named: z.array(z.string()), keep: z.array(z.string()).default([]) }),
  realism: z.object({ minGainM: z.number().nonnegative(), partnerShare: z.number().nonnegative(), talentFloor: z.number().nonnegative(), lopsidedM: z.number().positive(), noFutureDumps: z.boolean().default(true) }),
  push: z.object({ phases: z.array(z.string()) }),
  pitch: z.object({ phases: z.array(z.string()), maxPerDay: z.number().int().nonnegative() }),
  questions: z.array(z.string()).optional(),
});
export type DeadlineConfig = z.infer<typeof configSchema> & { myTeam: { id: string; name: string }; division: { name: string; teams: string[] }; pitcherRoles?: PitcherRole[] };
export type Direction = "compete" | "retool" | "rebuild";

/**
 * `leagues/baseball/deadline-2027.json` with the team and division from `desk.json`; throws with every problem named.
 * With the offseason plan given (`leagues/baseball/offseason-2027.json`), its `keep` list, the players Kyle holds out of
 * every offer (`parseTradeProtections`, the list the trade agent reads), joins `core.keep`: a kept player is core here
 * wherever he ranks (audit B-14). An offseason plan that does not parse throws: no offers on an unread list. Its
 * `bidStrategy.pitcherRoles` ride in too: a pitcher the league counts in one role fills only that role's slots in every
 * team's lineup here (the commissioner, Dec 29 2026, answer 4: an SP or an RP, never both; `withPitcherRoles`).
 */
export function parseDeadlineConfig(raw: unknown, desk: unknown, offseason?: unknown): DeadlineConfig {
  const r = configSchema.safeParse(raw);
  if (!r.success) throw new Error(`deadline-2027.json: ${r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  const d = (desk ?? {}) as { myTeam?: { id: string; name: string }; division?: { name: string; teams: string[] } };
  if (!d.myTeam?.id || !d.myTeam.name || !d.division?.teams?.length) throw new Error("desk.json needs myTeam and division");
  const keep = [...new Set([...r.data.core.keep, ...(offseason !== undefined ? parseTradeProtections(offseason, raw).keep : [])])];
  const roles = offseason !== undefined ? rolesFile.safeParse(offseason) : undefined;
  if (roles && !roles.success) throw new Error(`offseason plan: ${roles.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  const pitcherRoles = roles?.data.bidStrategy?.pitcherRoles ?? [];
  return { ...r.data, core: { ...r.data.core, keep }, myTeam: d.myTeam, division: d.division, ...(pitcherRoles.length ? { pitcherRoles } : {}) };
}

/** The offseason plan's pitcher roles (`bidStrategy.pitcherRoles`): each one names its player and one role. */
const rolesFile = z.object({ bidStrategy: z.object({ pitcherRoles: z.array(z.object({ player: z.string().min(1), role: z.enum(["SP", "RP"]) })).optional() }).optional() });

/** The model's dynasty readings by FODS id (`pnpm mlb:dynasty`): [age, 2027 surplus, compete, retool, rebuild, retool talent], $M. */
export type DynastyRow = [number, number, number, number, number, number];
export interface MlbDynastyFile {
  season: number;
  modelDate: string;
  model: string;
  source: string;
  pricePerPar: number;
  weights: Record<Direction, number[]>;
  columns: string[];
  players: Record<string, DynastyRow>;
}

/* ------------------------------------------------------------ helpers ------------------------------------------------------------ */

const DAY = 86_400_000;
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / DAY);
const shortDay = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const int = (x: number) => Math.round(x).toLocaleString("en-US");
const signed = (x: number, d = 0) => `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(d)}`;
const m1 = (x: number) => `$${x.toFixed(1)}M`;
const DIRS: readonly Direction[] = ["compete", "retool", "rebuild"];
const dirIndex = (d: Direction) => DIRS.indexOf(d);

/* ------------------------------------------------------------ 1. when ------------------------------------------------------------ */

export type Phase = "preview" | "early" | "scout" | "deal" | "lastCall" | "closed" | "over";
export const PHASE_LABEL: Record<Phase, string> = {
  preview: "Before the season",
  early: "Early season",
  scout: "Scouting",
  deal: "Dealing",
  lastCall: "Last call",
  closed: "Deadline passed",
  over: "Season over",
};

/** The deadline: FODS's calendar for the season when it shows a Trade Deadline (it wins), else the plan's date. */
export function deadlineOf(config: Pick<DeadlineConfig, "season" | "dates">, calendars: readonly BaseballCalendar[] | undefined): { date: string; source: "fods" | "plan"; status: string } {
  for (const c of calendars ?? []) {
    if (c.year !== config.season) continue;
    const row = c.dates.find((d) => /trade\s*deadline/i.test(d.event));
    const date = row ? calendarDay(row.date, c.year) : undefined;
    if (date) return { date, source: "fods", status: "on FODS's calendar" };
  }
  return { date: config.dates.deadline, source: "plan", status: config.dates.deadlineStatus === "announced" ? "announced" : "working date (FODS's 2027 calendar has none yet)" };
}

/** Each phase's first day for a deadline. */
export function phaseDays(config: Pick<DeadlineConfig, "dates" | "phases">, deadline: string): Record<Exclude<Phase, "preview">, string> {
  const p = config.phases;
  const clamp = (d: string) => (d < config.dates.openingDay ? config.dates.openingDay : d);
  return {
    early: config.dates.openingDay,
    scout: clamp(addDays(deadline, -p.scoutDays)),
    deal: clamp(addDays(deadline, -p.dealDays)),
    lastCall: clamp(addDays(deadline, -p.lastCallDays)),
    closed: addDays(deadline, 1),
    over: addDays(config.dates.regularSeasonEnd, 1),
  };
}

export function phaseOf(today: string, config: Pick<DeadlineConfig, "dates" | "phases">, deadline: string): Phase {
  const d = phaseDays(config, deadline);
  if (today < d.early) return "preview";
  if (today >= d.over) return "over";
  if (today >= d.closed) return "closed";
  if (today >= d.lastCall) return "lastCall";
  if (today >= d.deal) return "deal";
  if (today >= d.scout) return "scout";
  return "early";
}

/* ------------------------------------------------------------ 2. the race ------------------------------------------------------------ */

export type Posture = "buy" | "hold" | "sell";

export interface TeamRace {
  team: string;
  league: string;
  division: string;
  w: number;
  l: number;
  played: number;
  left: number;
  /** What luck alone moves the gap between two teams over the games left (one standard deviation, games). */
  sd: number;
  divLeader: string;
  /** Games behind the division's leader (≤ 0: leads by that many). */
  divGb: number;
  /** Games behind the last wildcard (≤ 0: holds one by that many); undefined for a division leader. */
  wcGb?: number;
  wcLine?: string;
  route: "division" | "wildcard";
  /** The nearest route's deficit in luck's units. */
  z: number;
  posture: Posture;
  why: string;
}

/** A tie counts half a win (FODS's own Pct counts it as a game not won: the order is the same within a division's games). */
const pct = (r: Pick<BaseballStandingsRow, "w" | "l" | "t">) => {
  const g = r.w + r.l + (r.t ?? 0);
  return g ? (r.w + (r.t ?? 0) / 2) / g : 0;
};
/** Games `a` trails `b` by (negative: `a` leads). */
/** Games behind (a tie moves both teams half a game the same way, so it cancels). */
export const gamesBehind = (a: Pick<BaseballStandingsRow, "w" | "l" | "t">, b: Pick<BaseballStandingsRow, "w" | "l" | "t">) => (b.w - a.w + (a.l - b.l)) / 2;
const order = (a: BaseballStandingsRow, b: BaseballStandingsRow) => pct(b) - pct(a) || (b.pf ?? 0) - (a.pf ?? 0) || a.team.localeCompare(b.team);

/** Every team's race and posture from FODS's standings (its league's divisions and wildcards). */
export function racesOf(standings: BaseballStandings, config: Pick<DeadlineConfig, "posture">): TeamRace[] {
  const p = config.posture;
  const rows = standings.rows;
  const leaders = new Map<string, BaseballStandingsRow>();
  const divisions = new Map<string, BaseballStandingsRow[]>();
  for (const r of rows) {
    const k = `${r.league}|${r.division}`;
    divisions.set(k, [...(divisions.get(k) ?? []), r]);
  }
  for (const [k, rs] of divisions) {
    rs.sort(order);
    leaders.set(k, rs[0]!);
  }
  const leaderSet = new Set([...leaders.values()].map((r) => r.team));
  const out: TeamRace[] = [];
  for (const r of rows) {
    const div = divisions.get(`${r.league}|${r.division}`)!;
    const leader = div[0]!;
    const played = r.w + r.l + (r.t ?? 0);
    const left = Math.max(0, p.games - played);
    const sd = Math.sqrt(Math.max(1, left) / 2);
    const divGb = leader.team === r.team ? -(div[1] ? gamesBehind(div[1], r) : left) : gamesBehind(r, leader);
    let wcGb: number | undefined;
    let wcLine: string | undefined;
    if (!leaderSet.has(r.team)) {
      const wc = rows.filter((x) => x.league === r.league && !leaderSet.has(x.team)).sort(order);
      const i = wc.findIndex((x) => x.team === r.team);
      const n = p.playoffs.wildcards;
      if (n > 0) {
        if (i < n) {
          const out1 = wc[n];
          wcGb = out1 ? -gamesBehind(out1, r) : -left;
          wcLine = out1?.team;
        } else {
          wcGb = gamesBehind(r, wc[n - 1]!);
          wcLine = wc[n - 1]!.team;
        }
      }
    }
    const route = wcGb !== undefined && wcGb < divGb ? "wildcard" : "division";
    const gb = Math.min(divGb, wcGb ?? Number.POSITIVE_INFINITY);
    const z = gb / sd;
    let posture: Posture;
    let why: string;
    const behind = (g: number, what: string) => (g <= 0 ? `${g === 0 ? "tied for" : `${fmtGames(-g)} up on`} ${what}` : `${fmtGames(g)} behind ${what}`);
    const routeText = route === "division" ? behind(divGb, leader.team === r.team ? "the division" : `${leader.team} for the division`) : behind(wcGb!, "the last wildcard");
    if (played < p.minGamesPlayed) {
      posture = "hold";
      why = `${played} games played: too early to call (${p.minGamesPlayed})`;
    } else if (z <= p.buyWithinSd) {
      posture = "buy";
      why = `${routeText}, ${left} games left (luck moves a gap about ${sd.toFixed(1)} games): within ${p.buyWithinSd} of that`;
    } else if (divGb / sd >= p.sellBeyondSd && (wcGb === undefined || wcGb / sd >= p.sellBeyondSd) && left <= p.sellMaxGamesLeft) {
      posture = "sell";
      why = `${routeText}, ${left} games left: more than ${p.sellBeyondSd} times what luck moves (${sd.toFixed(1)} games) on every route`;
    } else {
      posture = "hold";
      why = `${routeText}, ${left} games left (luck moves a gap about ${sd.toFixed(1)} games)`;
    }
    out.push({ team: r.team, league: r.league, division: r.division, w: r.w, l: r.l, played, left, sd, divLeader: leader.team, divGb, ...(wcGb !== undefined ? { wcGb } : {}), ...(wcLine ? { wcLine } : {}), route, z, posture, why });
  }
  return out;
}

const fmtGames = (g: number) => `${Number.isInteger(g) ? g : g.toFixed(1)} game${g === 1 ? "" : "s"}`;

/* ------------------------------------------------------------ 3. the deals ------------------------------------------------------------ */

type Entry = { id: string; value: MlbValue };

/** One player as the deals read him. */
export interface Asset {
  id: string;
  name: string;
  team: string;
  value?: MlbValue;
  /** Full-season PAR at his best slot. */
  par: number;
  valueM: number;
  prospectM: number;
  dyn?: DynastyRow;
  age?: number;
  /** His contract ends with the season (no salary, TC or ARB after it). */
  rental: boolean;
  /** Seasons under control after this one. */
  yearsAfter: number;
  /** What he costs this season ($): the salary, the minimum for TC, the arbitration share of his value for ARB, 0 in the minors. */
  salary: number;
  /** Off the 40-man (FODS's Minors section). */
  minors: boolean;
  /** On the 26-man (Active). */
  active: boolean;
  /** On the 40-man (Active, 40-man minors or IL). */
  onForty: boolean;
  /** No contract on FODS: a minor leaguer whose rights run on (team control, then arbitration, once he is up). */
  rights: boolean;
  /** In this season's lineup reading (`onTeamIn`). */
  counts: boolean;
}

export interface DealSide {
  team: string;
  players: Array<{ name: string; fodsId: string; rental: boolean; prospect?: boolean; salaryM: number }>;
}

export interface DeadlineOffer {
  key: string;
  kind: "buy" | "sell";
  team: string;
  teamId?: string;
  teamDirection: Direction;
  give: DealSide["players"];
  get: DealSide["players"];
  /** Gwinnett's lineup PAR for the rest of the season (+ buy, − sell). */
  restPar: number;
  gwinnettGainM: number;
  partnerGainM: number;
  neutralBalanceM: number;
  /** Gwinnett's payroll change from the rest of the season's salaries ($). */
  payrollChange: number;
  payrollAfter: number;
  /** A division buyer the player would help (buy offers): taking him first keeps him from them. */
  keepsFrom?: { team: string; par: number };
  /** The talent the partner gets over the talent it sends (controlled years, salary aside; the realism floor's reading). */
  partnerTalentRatio?: number;
  notes: string[];
}

export interface DeadlineReadings {
  left: number;
  played: number;
}

function contractYears(p: Pick<BaseballRosterPlayer, "contract">, season: number) {
  let after = 0;
  for (const [y, c] of Object.entries(p.contract)) {
    if (Number(y) <= season) continue;
    if (typeof c === "number" || (typeof c === "string" && (c === "TC" || c.startsWith("ARB")))) after++;
  }
  return after;
}

/** A roster's players as assets for `season` (every player the values know, or who has a prospect value). */
export function assetsOf(roster: Pick<BaseballRosterPage, "team" | "players">, values: MlbValuesFile, dynasty: MlbDynastyFile | undefined, config: Pick<DeadlineConfig, "season" | "money" | "value">): Asset[] {
  const known = new Set(values.known ?? []);
  const out: Asset[] = [];
  for (const p of roster.players) {
    const value = valueOf(values, p, known);
    const dyn = dynasty?.players[p.id];
    const counts = onTeamIn(p, config.season);
    if (!value && !dyn) continue;
    const c = p.contract[String(config.season)];
    const valueM = value?.valueM ?? 0;
    const minors = p.status === "minors";
    const signed = Object.values(p.contract).some((v) => typeof v === "number" || v === "TC" || (typeof v === "string" && v.startsWith("ARB")));
    let salary = 0;
    if (typeof c === "number") salary = Math.max(0, c);
    else if (c === "TC") salary = minors ? 0 : config.money.minSalary;
    else if (typeof c === "string" && c.startsWith("ARB")) salary = Math.max(config.money.minSalary, (config.value.arbShare[c] ?? config.value.arbShare.ARB ?? 0.45) * valueM * 1e6);
    const yearsAfter = contractYears(p, config.season);
    const prospectAge = value?.prospect?.age;
    out.push({
      id: p.id,
      name: p.name,
      team: roster.team,
      ...(value ? { value } : {}),
      par: value && counts ? bestPar(value, values.replacement) : 0,
      valueM: counts ? valueM : 0,
      prospectM: value?.prospect?.valueM ?? 0,
      ...(dyn ? { dyn, age: dyn[0] } : prospectAge !== undefined ? { age: prospectAge + 1 } : {}),
      rental: c !== undefined && (typeof c === "number" || c === "TC" || (typeof c === "string" && c.startsWith("ARB"))) && yearsAfter === 0,
      yearsAfter,
      salary,
      minors,
      active: p.status === "active",
      onForty: p.status === "active" || p.status === "forty-minors" || p.status === "il",
      rights: !signed,
      counts,
    });
  }
  return out;
}

/** The reading after this season, $M: the model's dynasty reading less its 2027 part, or the prospect board's value at the direction's share. */
export function futureM(a: Pick<Asset, "dyn" | "prospectM">, dir: Direction, config: Pick<DeadlineConfig, "value">): number {
  if (a.dyn) return (a.dyn[2 + dirIndex(dir)] ?? 0) - config.value.weights[dir][0] * a.dyn[1];
  return a.prospectM * config.value.prospectShare[dir];
}

/**
 * Talent for the rest of the season and the seasons under control after it, salary aside, on a retooling team's weights
 * (the realism floor's measure), $M. The model's talent reading counts five seasons whatever the contract, so the part
 * after this season is kept in the share of the weights his control covers (a rental keeps none of it).
 */
export function talentM(a: Pick<Asset, "dyn" | "prospectM" | "valueM" | "yearsAfter" | "rights">, r: DeadlineReadings, config: Pick<DeadlineConfig, "value">): number {
  const w = config.value.weights.retool;
  const rest = w[0] * a.valueM * r.left;
  if (!a.dyn) return rest + a.prospectM * config.value.prospectShare.retool;
  const after = Math.max(0, a.dyn[5] - w[0] * a.valueM);
  const all = w.slice(1).reduce((s, x) => s + x, 0);
  // A minor leaguer's rights run past his listed years (team control, then arbitration): all five count.
  const held = a.rights ? all : w.slice(1, 1 + Math.min(4, a.yearsAfter)).reduce((s, x) => s + x, 0);
  return rest + (all > 0 ? (after * held) / all : 0);
}

/** A neutral (retooling) team's reading, for the lopsided check, $M. */
export function neutralM(a: Pick<Asset, "dyn" | "prospectM" | "valueM">, r: DeadlineReadings, config: Pick<DeadlineConfig, "value">): number {
  return a.valueM * r.left * config.value.weights.retool[0] + futureM(a, "retool", config);
}

/** Gwinnett's core (never offered), with why. */
export function coreOf(assets: readonly Asset[], config: Pick<DeadlineConfig, "core" | "value">, farmIds: readonly string[]): Map<string, string> {
  const c = config.core;
  const out = new Map<string, string>();
  const named = new Set(c.named.map(playerNameKey));
  for (const a of assets) if (named.has(playerNameKey(a.name))) out.set(a.id, "named by Kyle");
  // The players Kyle holds out of every offer (the offseason plan's `keep`): core wherever they rank (audit B-14).
  const kept = new Set((c.keep ?? []).map(playerNameKey));
  for (const a of assets) if (!out.has(a.id) && kept.has(playerNameKey(a.name))) out.set(a.id, "kept by Kyle: never offered until he says");
  // A rental is never core: he leaves after the season, and a seller's season is over.
  const byCompete = assets.filter((a) => a.dyn && !a.rental).sort((a, b) => b.dyn![2] - a.dyn![2]);
  for (const a of byCompete.slice(0, c.topCompete)) if (!out.has(a.id)) out.set(a.id, `one of the ${c.topCompete} best by the compete reading`);
  for (const a of assets) {
    if (out.has(a.id) || !a.dyn) continue;
    if ((a.age ?? 99) <= c.youngAge && a.yearsAfter + 1 >= c.youngControlYears && a.dyn[3] >= c.youngMinRetoolM) out.set(a.id, `${a.age} with ${a.yearsAfter + 1} seasons of control`);
  }
  for (const id of farmIds.slice(0, c.farmTop)) if (!out.has(id)) out.set(id, `the farm's top ${c.farmTop}`);
  return out;
}

const lineupTotal = (entries: readonly Entry[], repl: Record<string, number>) => bestLineup(entries, repl).total;
const entriesOf = (assets: readonly Asset[]): Entry[] => assets.filter((a) => a.counts && a.value).map((a) => ({ id: a.id, value: a.value! }));

export interface Team {
  name: string;
  teamId?: string;
  direction: Direction;
  role: "buyer" | "seller" | "neutral";
  assets: Asset[];
  entries: Entry[];
  base: number;
  core: Set<string>;
}

interface Pkg {
  sent: Asset[];
  gw: number;
  partner: number;
  neutral: number;
  payroll: number;
  /** Gwinnett's lineup PAR change over a full season (buy offers). */
  lineup?: number;
  /** The talent the partner gets over the talent it sends (controlled years, salary aside). */
  talentRatio?: number;
}

/** The best of the packages both teams take: the larger of the two smaller gains, then fewer players, then Gwinnett's gain. */
function better(a: Pkg | undefined, b: Pkg): Pkg {
  if (!a) return b;
  const ma = Math.min(a.gw, a.partner);
  const mb = Math.min(b.gw, b.partner);
  if (Math.abs(mb - ma) > 1e-9) return mb > ma ? b : a;
  if (b.sent.length !== a.sent.length) return b.sent.length < a.sent.length ? b : a;
  return b.gw > a.gw ? b : a;
}

const pairs = <T>(xs: readonly T[], max: number): T[][] => {
  const out: T[][] = xs.map((x) => [x]);
  if (max >= 2) for (let i = 0; i < xs.length; i++) for (let j = i + 1; j < xs.length; j++) out.push([xs[i]!, xs[j]!]);
  return out;
};

export interface DealContext {
  config: DeadlineConfig;
  values: MlbValuesFile;
  readings: DeadlineReadings;
  me: Team;
  teams: Team[];
  payroll: number;
  ceiling: number;
  /** The division's buyers (a buy offer that keeps a player from one says so). */
  divisionBuyers: Team[];
  /** Counts of the packages each floor turned down (why a list is short). */
  why?: Record<string, number>;
}

const tally = (ctx: DealContext, k: string) => {
  if (ctx.why) ctx.why[k] = (ctx.why[k] ?? 0) + 1;
};

/** The roster spots Gwinnett must open to take `incoming` for `outgoing` (the CBA reverses a trade over the limits). */
function spotNotes(incoming: readonly Asset[], outgoing: readonly Asset[]): string[] {
  const n = (xs: readonly Asset[], f: (a: Asset) => boolean) => xs.filter(f).length;
  const need26 = n(incoming, (a) => a.active) - n(outgoing, (a) => a.active);
  const need40 = n(incoming, (a) => a.onForty) - n(outgoing, (a) => a.onForty);
  const spots = [need26 > 0 ? `${need26} on the 26-man` : "", need40 > 0 ? `${need40} on the 40-man` : ""].filter(Boolean);
  return spots.length ? [`needs ${spots.join(" and ")}: name the corresponding move in the trade post (the CBA reverses a trade over the roster limits)`] : [];
}

const sideOf = (assets: readonly Asset[], left: number) => assets.map((a) => ({ name: a.name, fodsId: a.id, rental: a.rental, ...(a.rights ? { prospect: true } : {}), salaryM: Math.round((a.salary * left) / 1e4) / 100 }));
const keyOf = (team: string, give: readonly Asset[], get: readonly Asset[]) => `deadline:${team}:${give.map((a) => a.name).join("+")}>${get.map((a) => a.name).join("+")}`;

/** Deals where Gwinnett buys: a seller's player for one or two of Gwinnett's (never its core). */
export function buyOffers(ctx: DealContext): DeadlineOffer[] {
  const { config: c, values, readings: r, me } = ctx;
  const repl = values.replacement;
  const price = c.value.pricePerPar / 1e6;
  const w0 = (d: Direction) => c.value.weights[d][0];
  const real = c.realism;
  const sendable = me.assets.filter((a) => !me.core.has(a.id) && (a.prospectM > 0 || a.dyn) && (a.counts || a.minors));
  const candidates: Array<{ t: Team; x: Asset; gain: number }> = [];
  for (const t of ctx.teams) {
    if (t.role === "buyer") continue;
    for (const x of t.assets) {
      if (!x.counts || !x.value || t.core.has(x.id)) continue;
      if (t.role === "neutral" && !x.rental) continue;
      const gain = lineupTotal([...me.entries, { id: x.id, value: x.value }], repl) - me.base;
      if (gain >= c.buy.minGainPar) candidates.push({ t, x, gain });
    }
  }
  candidates.sort((a, b) => b.gain - a.gain);
  const offers: DeadlineOffer[] = [];
  for (const { t, x, gain } of candidates.slice(0, 40)) {
    const withX = [...me.entries, { id: x.id, value: x.value! }];
    const baseX = me.base + gain;
    const tLoss = t.base - lineupTotal(t.entries.filter((e) => e.id !== x.id), repl);
    const getGw = gain * r.left * price + futureM(x, "compete", c);
    const giveP = tLoss * r.left * price * w0(t.direction) + futureM(x, t.direction, c);
    const talentX = talentM(x, r, c);
    const neutralX = neutralM(x, r, c);
    const tAfter = t.entries.filter((e) => e.id !== x.id);
    const tAfterBase = t.base - tLoss;
    const reads = sendable.map((s) => {
      const gwLoss = s.counts && s.value ? baseX - lineupTotal(withX.filter((e) => e.id !== s.id), repl) : 0;
      const pGain = s.counts && s.value ? lineupTotal([...tAfter, { id: s.id, value: s.value }], repl) - tAfterBase : 0;
      return {
        s,
        gwCost: gwLoss * r.left * price + futureM(s, "compete", c),
        pRecv: pGain * r.left * price * w0(t.direction) + futureM(s, t.direction, c),
        talent: talentM(s, r, c),
        neutral: neutralM(s, r, c),
        rest: s.salary * r.left,
      };
    });
    // The cheapest first, so the pairs stay few: the 25 sendables worth the most to the partner per dollar of Gwinnett's
    // cost, and the 8 salaried ones that cost Gwinnett least to send (the salary back that keeps a deal under the ceiling).
    const net = (q: (typeof reads)[number]) => q.pRecv - q.gwCost;
    // No salary dumps at the deadline: a player whose seasons after 2027 the partner reads as a cost never goes.
    const fair = reads.filter((q) => !c.realism.noFutureDumps || futureM(q.s, t.direction, c) >= 0);
    const pool = fair.filter((q) => q.pRecv > 0).sort((a, b) => net(b) - net(a)).slice(0, 25);
    const inPool = new Set(pool.map((q) => q.s.id));
    pool.push(...fair.filter((q) => !inPool.has(q.s.id) && q.rest >= c.buy.ballastMinM * 1e6).sort((a, b) => net(b) - net(a)).slice(0, c.buy.ballast));
    let best: Pkg | undefined;
    for (const set of pairs(pool, c.buy.maxGive)) {
      const gw = getGw - set.reduce((s, q) => s + q.gwCost, 0);
      const partner = set.reduce((s, q) => s + q.pRecv, 0) - giveP;
      if (gw < real.minGainM) { tally(ctx, "buy: Gwinnett gains too little"); continue; }
      if (partner < Math.max(real.minGainM, real.partnerShare * Math.max(0, giveP))) { tally(ctx, "buy: partner gains too little"); continue; }
      const partnerTalent = set.reduce((s, q) => s + q.talent, 0);
      if (partnerTalent < real.talentFloor * talentX) { tally(ctx, "buy: talent floor"); continue; }
      const neutral = neutralX - set.reduce((s, q) => s + q.neutral, 0);
      if (neutral > real.lopsidedM) { tally(ctx, "buy: lopsided"); continue; }
      const payroll = x.salary * r.left - set.reduce((s, q) => s + q.rest, 0);
      if (ctx.payroll + payroll > ctx.ceiling || ctx.payroll + payroll >= c.money.taxLine + c.money.pickPenaltyOver) { tally(ctx, "buy: over the money ceiling"); continue; }
      // A deadline buy makes the lineup better for the race: read the package exactly (two of Gwinnett's starters
      // together), never a salary dump dressed as a buy.
      const sentIds = new Set(set.map((q) => q.s.id));
      const lineup = lineupTotal(withX.filter((e) => !sentIds.has(e.id)), repl) - me.base;
      if (lineup < c.buy.minGainPar) { tally(ctx, "buy: lineup not better"); continue; }
      best = better(best, { sent: set.map((q) => q.s), gw, partner, neutral, payroll, lineup, ...(talentX > 0 ? { talentRatio: partnerTalent / talentX } : {}) });
    }
    if (!best) continue;
    const exactRest = best.lineup ?? 0;
    const notes: string[] = [];
    if (x.rental) notes.push("a rental: nothing owed after the season");
    else notes.push(`under control ${x.yearsAfter} more season${x.yearsAfter === 1 ? "" : "s"}`);
    notes.push(...spotNotes([x], best.sent));
    const keepsFrom = ctx.divisionBuyers
      .filter((b) => b.name !== t.name)
      .map((b) => ({ team: b.name, par: lineupTotal([...b.entries, { id: x.id, value: x.value! }], repl) - b.base }))
      .sort((a, b) => b.par - a.par)[0];
    offers.push({
      key: keyOf(t.name, best.sent, [x]),
      kind: "buy",
      team: t.name,
      ...(t.teamId ? { teamId: t.teamId } : {}),
      teamDirection: t.direction,
      give: sideOf(best.sent, r.left),
      get: sideOf([x], r.left),
      restPar: exactRest * r.left,
      gwinnettGainM: round2(best.gw),
      partnerGainM: round2(best.partner),
      neutralBalanceM: round2(best.neutral),
      payrollChange: Math.round(best.payroll),
      payrollAfter: Math.round(ctx.payroll + best.payroll),
      ...(keepsFrom && keepsFrom.par >= c.buy.minGainPar ? { keepsFrom: { team: keepsFrom.team, par: Math.round(keepsFrom.par) } } : {}),
      ...(best.talentRatio != null ? { partnerTalentRatio: round2(best.talentRatio) } : {}),
      notes,
    });
  }
  // Best for Gwinnett first (rentals ahead of a deal that helps about the same), at most `perTeam` a team and each of
  // Gwinnett's players in at most `perPlayer`.
  const score = (o: DeadlineOffer) => o.gwinnettGainM + (c.buy.rentalsFirst && o.get.every((g) => g.rental) ? 0.5 : 0);
  return pickOffers(offers.sort((a, b) => score(b) - score(a)), c.buy.maxOffers, c.buy.perTeam, c.buy.perPlayer, (o) => o.give.map((g) => g.fodsId));
}

/** Deals where Gwinnett sells: a rental or an older player on a short deal for one or two of a buyer's young players. */
export function sellOffers(ctx: DealContext): DeadlineOffer[] {
  const { config: c, values, readings: r, me } = ctx;
  const repl = values.replacement;
  const price = c.value.pricePerPar / 1e6;
  const w0 = (d: Direction) => c.value.weights[d][0];
  const real = c.realism;
  // Out of the race the rest of 2027 counts little to Gwinnett (a rebuilding team's weight); what comes back is read as
  // a retooling team's future (2028 is still a race).
  const mine: Direction = "retool";
  const restW = c.sell.restWeight;
  const sellable = me.assets.filter((a) => a.counts && a.value && !me.core.has(a.id) && a.par > 0 && (a.rental || ((a.age ?? 0) >= c.sell.minAge && a.yearsAfter <= c.sell.maxYearsAfter)));
  const offers: DeadlineOffer[] = [];
  for (const s of sellable) {
    const gwLoss = me.base - lineupTotal(me.entries.filter((e) => e.id !== s.id), repl);
    const meAfter = me.entries.filter((e) => e.id !== s.id);
    const meAfterBase = me.base - gwLoss;
    const giveGw = gwLoss * r.left * price * restW + futureM(s, mine, c);
    const talentS = talentM(s, r, c);
    const neutralS = neutralM(s, r, c);
    for (const b of ctx.teams) {
      if (b.role !== "buyer") continue;
      if (c.sell.noFutureToDivision && !s.rental && c.division.teams.includes(b.name)) continue;
      const gain = lineupTotal([...b.entries, { id: s.id, value: s.value! }], repl) - b.base;
      if (gain < c.buy.minGainPar) continue;
      const getB = gain * r.left * price * w0(b.direction) + futureM(s, b.direction, c);
      const withS = [...b.entries, { id: s.id, value: s.value! }];
      const askable = b.assets.filter((a) => !b.core.has(a.id) && (a.minors ? a.prospectM > 0 : a.dyn && (a.age ?? 99) <= c.core.youngAge + 1 && futureM(a, mine, c) > 0));
      const reads = askable.map((a) => {
        const bLoss = a.counts && a.value ? b.base + gain - lineupTotal(withS.filter((e) => e.id !== a.id), repl) : 0;
        const gwGain = a.counts && a.value ? lineupTotal([...meAfter, { id: a.id, value: a.value }], repl) - meAfterBase : 0;
        return {
          a,
          bCost: bLoss * r.left * price * w0(b.direction) + futureM(a, b.direction, c),
          gwGet: gwGain * r.left * price * restW + futureM(a, mine, c),
          talent: talentM(a, r, c),
          neutral: neutralM(a, r, c),
          rest: a.salary * r.left,
        };
      });
      const pool = reads.filter((q) => q.gwGet > 0).sort((x, y) => y.gwGet - y.bCost - (x.gwGet - x.bCost)).slice(0, 25);
      let best: Pkg | undefined;
      for (const set of pairs(pool, c.sell.maxGet)) {
        const gw = set.reduce((t, q) => t + q.gwGet, 0) - giveGw;
        const partner = getB - set.reduce((t, q) => t + q.bCost, 0);
        const bGives = set.reduce((t, q) => t + Math.max(0, q.bCost), 0);
        if (gw < real.minGainM) { tally(ctx, "sell: Gwinnett gains too little"); continue; }
        if (partner < Math.max(real.minGainM, real.partnerShare * bGives)) { tally(ctx, "sell: partner gains too little"); continue; }
        const sentTalent = set.reduce((t, q) => t + q.talent, 0);
        if (talentS < real.talentFloor * sentTalent) { tally(ctx, "sell: talent floor"); continue; }
        const neutral = set.reduce((t, q) => t + q.neutral, 0) - neutralS;
        if (neutral > real.lopsidedM) { tally(ctx, "sell: lopsided"); continue; }
        const payroll = set.reduce((t, q) => t + q.rest, 0) - s.salary * r.left;
        if (ctx.payroll + payroll > ctx.ceiling && payroll > 0) { tally(ctx, "sell: over the money ceiling"); continue; }
        best = better(best, { sent: set.map((q) => q.a), gw, partner, neutral, payroll, ...(sentTalent > 0 ? { talentRatio: talentS / sentTalent } : {}) });
      }
      if (!best) continue;
      const notes = [s.rental ? "a rental: he leaves after the season anyway" : `${s.age ?? "?"} with ${s.yearsAfter} season${s.yearsAfter === 1 ? "" : "s"} left after this one`, ...spotNotes(best.sent, [s])];
      offers.push({
        key: keyOf(b.name, [s], best.sent),
        kind: "sell",
        team: b.name,
        ...(b.teamId ? { teamId: b.teamId } : {}),
        teamDirection: b.direction,
        give: sideOf([s], r.left),
        get: sideOf(best.sent, r.left),
        restPar: -gwLoss * r.left,
        gwinnettGainM: round2(best.gw),
        partnerGainM: round2(best.partner),
        neutralBalanceM: round2(best.neutral),
        payrollChange: Math.round(best.payroll),
        payrollAfter: Math.round(ctx.payroll + best.payroll),
        ...(best.talentRatio != null ? { partnerTalentRatio: round2(best.talentRatio) } : {}),
        notes,
      });
    }
  }
  return pickOffers(offers.sort((a, b) => b.gwinnettGainM - a.gwinnettGainM), c.sell.maxOffers, c.sell.perTeam, 1, (o) => o.give.map((g) => g.fodsId));
}

const round2 = (x: number) => Math.round(x * 100) / 100;

function pickOffers(sorted: readonly DeadlineOffer[], max: number, perTeam: number, perPlayer: number, players: (o: DeadlineOffer) => string[]): DeadlineOffer[] {
  const out: DeadlineOffer[] = [];
  const teams = new Map<string, number>();
  const used = new Map<string, number>();
  for (const o of sorted) {
    if (out.length >= max) break;
    if ((teams.get(o.team) ?? 0) >= perTeam) continue;
    if (players(o).some((p) => (used.get(p) ?? 0) >= perPlayer)) continue;
    out.push(o);
    teams.set(o.team, (teams.get(o.team) ?? 0) + 1);
    for (const p of players(o)) used.set(p, (used.get(p) ?? 0) + 1);
  }
  return out;
}

/** The deadline's offers in the trade agent's sheet shape (`source: "deadline"`), in order. */
/**
 * The trade agent's sheet with today's deadline pitches first (the deal and last-call phases, the posture's list). The
 * finder's own offers follow while its sheet is fresh; a stale sheet stops only its own offers, never the day's plan.
 */
export function withDeadlinePitches(sheet: TradeSheet, pitch: readonly DeadlineOffer[] | undefined, today: string): TradeSheet {
  if (!pitch?.length) return sheet;
  const mine = deadlineSheetOffers(pitch);
  const keys = new Set(mine.map((o) => o.key));
  const age = daysBetween(sheet.asOf, today);
  const theirs = age <= sheet.maxAgeDays ? sheet.offers.filter((o) => !keys.has(o.key)).map((o) => ({ ...o, priority: o.priority + mine.length })) : [];
  return { ...sheet, asOf: theirs.length ? sheet.asOf : today, offers: [...mine, ...theirs] };
}

export function deadlineSheetOffers(offers: readonly DeadlineOffer[]): TradeSheetOffer[] {
  return offers.map((o, i) => ({
    key: o.key,
    source: "deadline",
    kind: "get",
    team: o.team,
    ...(o.teamId ? { teamId: o.teamId } : {}),
    teamDirection: o.teamDirection,
    give: o.give.map((p) => ({ name: p.name, fodsId: p.fodsId })),
    get: o.get.map((p) => ({ name: p.name, fodsId: p.fodsId })),
    gwinnettGainM: o.gwinnettGainM,
    partnerGainM: o.partnerGainM,
    neutralBalanceM: o.neutralBalanceM,
    mayLookLopsided: false,
    salary2027M: Math.round(o.payrollChange / 1e4) / 100,
    lineupPar2027: Math.round(o.restPar * 10) / 10,
    ...(o.partnerTalentRatio != null ? { partnerTalentRatio: o.partnerTalentRatio } : {}),
    givesCore: [],
    priority: i + 1,
  }));
}

/* ------------------------------------------------------------ the plan ------------------------------------------------------------ */

export interface PlannedSigning {
  player: string;
  fodsId?: string;
  role?: string;
  years?: number;
  aav?: number;
}

export interface DeadlineInput {
  now: Date;
  config: DeadlineConfig;
  values?: MlbValuesFile;
  dynasty?: MlbDynastyFile;
  /** The newest 30 rosters (Sundays), with any team carried from an older read. */
  rosters?: { readAt: string; teams: BaseballRosterPage[] };
  /** The GM desk's newest read: Gwinnett's roster, the calendar, in season the standings. */
  desk?: BaseballDeskRead;
  /** Each team's direction as known (rivals.json, the offer sheet's reading). */
  directions?: Record<string, string>;
  /** Gwinnett's bid plan (`offseason-moves.json` bids): before the season the plan reads Gwinnett with its primaries signed. */
  plan?: readonly PlannedSigning[];
  /** The planned tenders' cost, $ (before the season). */
  planTenders?: number;
  previous?: DeadlinePlan;
}

export interface DeadlinePlan {
  builtAt: string;
  season: number;
  deadline: { date: string; source: "fods" | "plan"; status: string; daysLeft: number };
  phase: Phase;
  phaseDays: Record<Exclude<Phase, "preview">, string>;
  posture: Posture;
  postureWhy: string;
  /** Gwinnett's race when FODS's standings count games. */
  race?: TeamRace;
  /** Every team's role in the deals (buyer, seller, neutral) and why. */
  roles: Array<{ team: string; role: Team["role"]; direction: Direction; why: string }>;
  readings: DeadlineReadings;
  /** `notRead`: FODS's payroll row did not parse, so `payroll` and `room` are 0, nothing is known and no offer is made (audit B-55). */
  money: { payroll: number; ceiling: number; room: number; line: number; fromPlan: boolean; notRead?: boolean };
  strength?: { me: number; leader?: { team: string; total: number } };
  buy: DeadlineOffer[];
  sell: DeadlineOffer[];
  /** The offers the trade agent pitches today (deal and last call, the posture's list). */
  pitch: DeadlineOffer[];
  core: Array<{ name: string; why: string }>;
  valuesDate?: string;
  dynastyDate?: string;
  rostersReadAt?: string;
  standingsSettled?: number;
  /** How many packages each floor turned down today (why a list is short). */
  turnedDown?: Record<string, number>;
  sections: Array<{ id: string; title: string; lines: string[] }>;
  matters: string[];
  push?: { title: string; body: string };
}

const directionOf = (s: string | undefined): Direction | undefined => (s === "compete" || s === "retool" || s === "rebuild" ? s : undefined);

export function buildDeadlinePlan(input: DeadlineInput): DeadlinePlan {
  const { config: c, desk } = input;
  // A pitcher the league counts in one role fills only that role's slots, on every team (Justin's answer 4, Dec 29 2026).
  const values = input.values && c.pitcherRoles?.length ? withPitcherRoles(input.values, c.pitcherRoles) : input.values;
  const me = c.myTeam.name;
  const today = pacificDay(input.now);
  const dl = deadlineOf(c, desk?.calendars);
  const days = phaseDays(c, dl.date);
  const phase = phaseOf(today, c, dl.date);
  const seasonDays = daysBetween(c.dates.openingDay, c.dates.regularSeasonEnd) + 1;

  // How much of the season is left: FODS's games in season, else the deadline's share of the calendar (the preview).
  // FODS's 2026 page counted 858 matchups as 15 wins, 15 losses and the rest ties: a table mostly of ties is not a race to
  // read a posture from (the plan says so and keeps Kyle's direction).
  const read = desk?.standings && desk.standings.rows.some((r) => r.w + r.l + (r.t ?? 0) > 0) ? desk.standings : undefined;
  const ties = read ? read.rows.reduce((s, r) => s + (r.t ?? 0), 0) : 0;
  const decided = read ? read.rows.reduce((s, r) => s + r.w + r.l, 0) : 0;
  const tiesOdd = !!read && ties > decided;
  const standings = tiesOdd ? undefined : read;
  const races = standings ? racesOf(standings, c) : [];
  const race = races.find((x) => x.team === me);
  const atDeadline = Math.max(0, daysBetween(dl.date, c.dates.regularSeasonEnd)) / seasonDays;
  const left = race ? race.left / c.posture.games : phase === "preview" || phase === "early" || phase === "scout" ? atDeadline : Math.max(0, daysBetween(today, c.dates.regularSeasonEnd) / seasonDays);
  const readings: DeadlineReadings = { left, played: 1 - left };

  let posture: Posture;
  let postureWhy: string;
  if (race) {
    posture = race.posture;
    postureWhy = race.why;
  } else if (phase === "preview" || phase === "early") {
    posture = c.posture.preseason === "rebuild" ? "sell" : c.posture.preseason === "retool" ? "hold" : "buy";
    postureWhy = phase === "preview" ? "before the season: Kyle's direction, compete for the NL East (his card, Dec 10 2026)" : "FODS's standings count no games yet: Kyle's direction stands (compete for the NL East)";
  } else if (tiesOdd) {
    posture = c.posture.preseason === "rebuild" ? "sell" : c.posture.preseason === "retool" ? "hold" : "buy";
    postureWhy = `FODS's standings count ${int(ties)} ties against ${int(decided)} decided games (its 2026 table did the same): no race to read, so Kyle's direction stands until they settle`;
  } else {
    posture = "hold";
    postureWhy = "no standings read in season: hold until the desk reads FODS's standings";
  }

  const base: Omit<DeadlinePlan, "sections" | "matters"> = {
    builtAt: input.now.toISOString(),
    season: c.season,
    deadline: { ...dl, daysLeft: daysBetween(today, dl.date) },
    phase,
    phaseDays: days,
    posture,
    postureWhy,
    ...(race ? { race } : {}),
    roles: [],
    readings,
    money: { payroll: 0, ceiling: c.money.taxLine + c.money.overMax, room: 0, line: c.money.taxLine, fromPlan: false },
    buy: [],
    sell: [],
    pitch: [],
    core: [],
    ...(values ? { valuesDate: values.modelDate } : {}),
    ...(input.dynasty ? { dynastyDate: input.dynasty.modelDate } : {}),
    ...(input.rosters ? { rostersReadAt: input.rosters.readAt } : {}),
    ...(standings?.settled !== undefined ? { standingsSettled: standings.settled } : {}),
  };
  if (!values || !input.rosters?.teams.length) {
    const why = !values ? "the model's player values are not in the repo" : "no roster read on record yet (the GM desk reads all 30 on Sundays)";
    return finish(base, input, [`No deals today: ${why}.`]);
  }

  // Gwinnett's roster: this morning's read when newer than the Sunday rosters; before the season, with its bid plan's
  // primaries signed (by FODS id, or by name among the model's free agents).
  const mineRead = desk?.myTeam && desk.readAt > input.rosters.readAt ? desk.myTeam : undefined;
  const rosterTeams = input.rosters.teams.map((t) => (mineRead && t.team === me ? { ...mineRead, team: me, ...(t.teamId ? { teamId: t.teamId } : {}) } : t));
  const myRoster = rosterTeams.find((t) => t.team === me) ?? (mineRead ? { ...mineRead, team: me } : undefined);
  if (!myRoster) return finish(base, input, [`No deals today: ${me} is not in the roster read.`]);
  let myAssets = assetsOf(myRoster, values, input.dynasty, c);
  const onRoster = new Set(myAssets.map((a) => playerNameKey(a.name)));
  let fromPlan = false;
  let planSpend = 0;
  if (phase === "preview") {
    for (const b of (input.plan ?? []).filter((x) => (x.role ?? "primary") === "primary")) {
      if (onRoster.has(playerNameKey(b.player))) continue;
      const v = (b.fodsId ? values.players[b.fodsId] : undefined) ?? values.freeAgents?.[playerNameKey(b.player)];
      if (!v) continue;
      const years = b.years ?? 1;
      // His age from the model's row (his old contract's readings do not fit the new deal, so none are kept).
      const age = b.fodsId ? input.dynasty?.players[b.fodsId]?.[0] : undefined;
      myAssets = [...myAssets, { id: b.fodsId ?? `plan:${playerNameKey(b.player)}`, name: b.player, team: me, value: v, ...(age ? { age: age } : {}), par: bestPar(v, values.replacement), valueM: v.valueM ?? 0, prospectM: 0, rental: years <= 1, yearsAfter: Math.max(0, years - 1), salary: b.aav ?? 0, minors: false, active: true, onForty: true, rights: false, counts: true }];
      planSpend += b.aav ?? 0;
      fromPlan = true;
    }
  }
  const line = myRoster.financials?.["Luxury Tax Limit"]?.[String(c.season)] ?? c.money.taxLine;
  // A payroll row that did not parse is unknown, never $0 of payroll and a full ceiling of room (audit B-55).
  const readPayroll = myRoster.financials?.["Total Payroll"]?.[String(c.season)] ?? myRoster.financials?.["Active Payroll"]?.[String(c.season)];
  const payrollRead = typeof readPayroll === "number" && Number.isFinite(readPayroll) && readPayroll > 0;
  const fodsPayroll = payrollRead ? readPayroll : 0;
  const payroll = fodsPayroll + (phase === "preview" ? planSpend + (input.planTenders ?? 0) : 0);
  const ceiling = line + c.money.overMax;
  base.money = payrollRead
    ? { payroll, ceiling, room: ceiling - payroll, line, fromPlan: fromPlan || (phase === "preview" && !!input.planTenders) }
    : { payroll: 0, ceiling, room: 0, line, fromPlan: false, notRead: true };

  // Every team: its assets, lineup, direction and role in the deals.
  const farms = leagueFarms(rosterTeams, values);
  const totals = rosterTeams.map((t) => ({ t, total: lineupTotal(entriesOf(assetsOf(t, values, input.dynasty, c)), values.replacement) })).sort((a, b) => b.total - a.total);
  const rankOf = new Map(totals.map((x, i) => [x.t.team, i + 1]));
  const raceOf = new Map(races.map((x) => [x.team, x]));
  const teams: Team[] = [];
  let meTeam: Team | undefined;
  for (const t of rosterTeams) {
    const isMe = t.team === me;
    const assets = isMe ? myAssets : assetsOf(t, values, input.dynasty, c);
    const entries = entriesOf(assets);
    const farmIds = (farms.find((f) => f.team === t.team)?.prospects ?? []).map((p) => p.id);
    const rank = rankOf.get(t.team) ?? 15;
    const said = directionOf(input.directions?.[t.team]);
    const tr = raceOf.get(t.team);
    let direction: Direction;
    let role: Team["role"];
    let why: string;
    if (tr && tr.played >= c.posture.minGamesPlayed) {
      role = tr.posture === "buy" ? "buyer" : tr.posture === "sell" ? "seller" : "neutral";
      direction = tr.posture === "buy" ? "compete" : tr.posture === "sell" ? "rebuild" : "retool";
      why = `${tr.w}-${tr.l}: ${tr.why}`;
    } else {
      direction = said ?? (rank <= 10 ? "compete" : rank <= 20 ? "retool" : "rebuild");
      role = direction === "compete" ? "buyer" : direction === "rebuild" ? "seller" : "neutral";
      why = said ? `its direction (${said})` : `${rank}${rank === 1 ? "st" : rank === 2 ? "nd" : rank === 3 ? "rd" : "th"} of 30 by projection`;
    }
    // Another team's core: its young players under control and its farm's best; a buyer's best players too (a seller's
    // best veterans are what it sells).
    const coreMap = coreOf(assets, isMe ? c : { ...c, core: { ...c.core, named: [], keep: [], topCompete: role === "buyer" ? c.core.topCompete : 0 } }, farmIds);
    const team: Team = { name: t.team, ...(t.teamId ? { teamId: t.teamId } : {}), direction, role, assets, entries, base: lineupTotal(entries, values.replacement), core: new Set(coreMap.keys()) };
    if (isMe) {
      meTeam = team;
      base.core = [...coreMap].map(([id, w]) => ({ name: assets.find((a) => a.id === id)?.name ?? id, why: w }));
    } else {
      teams.push(team);
      base.roles.push({ team: t.team, role, direction, why });
    }
  }
  base.roles.sort((a, b) => a.role.localeCompare(b.role) || a.team.localeCompare(b.team));
  const leaderTeam = race ? race.divLeader : [...teams].filter((t) => c.division.teams.includes(t.name)).sort((a, b) => b.base - a.base)[0]?.name;
  const leader = teams.find((t) => t.name === leaderTeam && t.name !== me);
  base.strength = { me: meTeam!.base, ...(leader ? { leader: { team: leader.name, total: leader.base } } : {}) };

  const ctx: DealContext = {
    config: c,
    values,
    readings,
    me: meTeam!,
    teams,
    payroll,
    ceiling,
    divisionBuyers: teams.filter((t) => c.division.teams.includes(t.name) && t.role === "buyer"),
    why: {},
  };
  // No offer is checked against a ceiling without the payroll under it: none is made that day.
  const open = phase !== "closed" && phase !== "over" && payrollRead;
  if (open) {
    base.buy = buyOffers(ctx);
    base.sell = sellOffers(ctx);
    base.turnedDown = ctx.why;
  }
  base.pitch = open && c.pitch.phases.includes(phase) ? (posture === "buy" ? base.buy : posture === "sell" ? base.sell : []) : [];
  return finish(base, input, payrollRead ? [] : [`No offers today: Gwinnett's ${c.season} payroll was not read from FODS's roster page (the Total Payroll row), so nothing can be checked against the money ceiling.`]);
}

/* ------------------------------------------------------------ 4. what it says ------------------------------------------------------------ */

const offerLine = (o: DeadlineOffer) => {
  const names = (ps: DeadlineOffer["give"]) => ps.map((p) => p.name).join(" + ");
  return `${o.team}: ${names(o.give)} for ${names(o.get)}`;
};

function offerDetail(o: DeadlineOffer): string {
  const gets = o.get.map((p) => (p.prospect ? `${p.name} (a prospect, no contract)` : `${p.name}${p.rental ? " (rental" : " (signed past 2027"}, ${m1(p.salaryM)} of salary left)`)).join(" + ");
  const gives = o.give.map((p) => `${p.name}${p.salaryM > 0 ? ` (${m1(p.salaryM)} left)` : ""}`).join(" + ");
  return [
    `${o.team} (${o.teamDirection}): ${gives} for ${gets}.`,
    `${o.kind === "buy" ? `Adds ${int(o.restPar)}` : `Costs ${int(-o.restPar)}`} lineup PAR over the rest of the season; Gwinnett ${signed(o.gwinnettGainM, 1)}M, ${o.team} ${signed(o.partnerGainM, 1)}M by their own readings.`,
    `Payroll ${o.payrollChange >= 0 ? "+" : "−"}${money(Math.abs(o.payrollChange))} to ${money(o.payrollAfter)}.`,
    ...(o.keepsFrom ? [`Keeps him from ${o.keepsFrom.team} (worth ${int(o.keepsFrom.par)} to its lineup over a season).`] : []),
    ...o.notes.map((n) => `${n[0]!.toUpperCase()}${n.slice(1)}.`),
  ].join(" ");
}

function finish(base: Omit<DeadlinePlan, "sections" | "matters">, input: DeadlineInput, problems: string[]): DeadlinePlan {
  const c = input.config;
  const p = base;
  const sections: DeadlinePlan["sections"] = [];
  const dl = p.deadline;
  const when: string[] = [
    `The deadline: ${shortDay(dl.date)}, ${dl.daysLeft > 0 ? `${dl.daysLeft} days away` : dl.daysLeft === 0 ? "today" : `${-dl.daysLeft} days ago`} (${dl.status}).`,
    `Now: ${PHASE_LABEL[p.phase]}. Scouting from ${shortDay(p.phaseDays.scout)}, dealing from ${shortDay(p.phaseDays.deal)}, last call from ${shortDay(p.phaseDays.lastCall)}.`,
  ];
  if (c.dates.postseasonEligibility) when.push(`After the deadline: players must be on the 40-man by about ${shortDay(c.dates.postseasonEligibility)} to play in the postseason, and the roster grows to 28 then.`);
  sections.push({ id: "when", title: "The deadline", lines: when });

  const race: string[] = [];
  const postureWord = p.posture === "buy" ? "Buy" : p.posture === "sell" ? "Sell" : "Hold";
  race.push(`${postureWord}: ${p.postureWhy}.`);
  if (p.race) {
    const r = p.race;
    race.push(`${input.config.myTeam.name} ${r.w}-${r.l}; ${r.divGb <= 0 ? `leads the ${input.config.division.name}${r.divGb < 0 ? ` by ${fmtGames(-r.divGb)}` : ""}` : `${fmtGames(r.divGb)} behind ${r.divLeader}`}${r.wcGb !== undefined ? `; ${r.wcGb <= 0 ? `holds a wildcard${r.wcGb < 0 ? ` by ${fmtGames(-r.wcGb)}` : ""}` : `${fmtGames(r.wcGb)} out of the last wildcard${r.wcLine ? ` (${r.wcLine})` : ""}`}` : ""}; ${r.left} games left.`);
  }
  if (p.strength) race.push(`On paper (the model's lineup PAR on the newest rosters, shown, never used for the posture): ${input.config.myTeam.name} ${int(p.strength.me)}${p.money.fromPlan ? " with the bid plan signed" : ""}${p.strength.leader ? `, ${p.strength.leader.team} ${int(p.strength.leader.total)}` : ""}.`);
  race.push(`The rule: buy within ${c.posture.buyWithinSd} of what luck moves over the games left on the nearest way in (the division or the last wildcard); sell beyond ${c.posture.sellBeyondSd} on both with ${c.posture.sellMaxGamesLeft} or fewer games left; hold between (no rentals bought, nobody sold, the agent's regular offers only).`);
  sections.push({ id: "race", title: "Buy, hold or sell", lines: race });

  if (p.money.ceiling) {
    const pctLeft = Math.round(p.readings.left * 100);
    const ceilingCard = ceilingCardDate(c.money.overMaxDecided);
    sections.push({
      id: "money",
      title: "Money at the deadline",
      lines: p.money.notRead ? [`Payroll not read: FODS's roster page showed no Total Payroll for ${c.season} today. Kyle's ceiling is ${money(p.money.ceiling)} (the ${money(p.money.line)} line + ${money(c.money.overMax)}); no offer is made until the payroll is read.`] : [
        `Payroll ${money(p.money.payroll)}${p.money.fromPlan ? " with the bid plan and tenders" : ""}; Kyle's ceiling ${money(p.money.ceiling)} (the ${money(p.money.line)} line + ${money(c.money.overMax)}${ceilingCard ? `: his card, ${ceilingCard}` : ""}): ${p.money.room >= 0 ? `${money(p.money.room)} of room` : `${money(-p.money.room)} over it`}.`,
        `The CBA pays salaries per game: ${p.phase === "preview" || p.phase === "early" || p.phase === "scout" ? "at the deadline" : "today"} about ${pctLeft}% of a season is left, so a $10M player costs about ${money(10_000_000 * p.readings.left)} to take on, and a player sent away frees the same share (no refund for what was already billed).`,
        ...(p.money.room < 2_000_000 ? ["With so little room every buy sends back about as much salary as it takes on: the offers below do."] : []),
      ],
    });
  }

  const list = (offers: DeadlineOffer[], none: string) => (offers.length ? offers.map((o, i) => `${i + 1}. ${offerDetail(o)}`) : [none]);
  const buyLive = p.posture === "buy";
  sections.push({
    id: "buy",
    title: buyLive ? (p.pitch.length ? "Buying: pitched first" : "Buying") : "If it comes to buying",
    lines: problems.length ? problems : list(p.buy, "No deal both teams take fits the money and the rules today."),
  });
  sections.push({
    id: "sell",
    title: p.posture === "sell" ? (p.pitch.length ? "Selling: pitched first" : "Selling") : "If it comes to selling",
    lines: problems.length ? problems : list(p.sell, "Nobody to sell: no rental or short-deal veteran a buyer takes at a fair price."),
  });

  if (p.roles.length) {
    const by = (role: string) => p.roles.filter((r) => r.role === role).map((r) => r.team);
    sections.push({
      id: "market",
      title: "Sellers and buyers",
      lines: [`Sellers: ${by("seller").join(", ") || "none"}.`, `Buyers: ${by("buyer").join(", ") || "none"}.`, `In between (rentals only): ${by("neutral").join(", ") || "none"}.`, p.race ? "From FODS's standings by the same rule as Gwinnett's." : "Before the standings count: each team's direction where it said one, else its rank by projection (1-10 buy, 21-30 sell)."],
    });
  }
  if (p.core.length) sections.push({ id: "core", title: "Never offered", lines: [p.core.map((x) => `${x.name} (${x.why})`).join("; ") + "."] });
  sections.push({
    id: "rules",
    title: "The rules every offer keeps",
    lines: [
      `Both teams gain by their own readings (at least $${c.realism.minGainM}M each, the partner ${Math.round(c.realism.partnerShare * 100)}% of what it gives), the partner gets at least ${Math.round(c.realism.talentFloor * 100)}% of the talent it sends, nothing more than $${c.realism.lopsidedM}M apart on a neutral reading (the CBA's lopsided rule), and of the packages that pass, the one that splits the gain most evenly.`,
      "Regular draft picks never move (the CBA); ISBP money is Kyle's to add by hand; a 50% cover is not used (the rest of 2027's salary is a budget only; the league lets a cover hold this season only, never later years).",
      "Every offer is a pitch on Kyle's Approve through the trade agent; a yes is his to make on FODS. Nothing is posted to the league.",
    ],
  });
  if (c.questions?.length) sections.push({ id: "questions", title: "Questions for Justin", lines: c.questions });

  const matters = mattersOf(p, input);
  const first = !input.previous;
  const push = matters.length ? { title: first ? "Gwinnett deadline plan is on" : `Gwinnett deadline: ${matters[0]!.split(":")[0]}`, body: matters.slice(0, 5).map((m) => `• ${m}`).join("\n") } : undefined;
  return { ...p, sections, matters, ...(push ? { push } : {}) };
}

function mattersOf(p: Omit<DeadlinePlan, "sections" | "matters">, input: DeadlineInput): string[] {
  const prev = input.previous;
  const c = input.config;
  const out: string[] = [];
  if (!prev) {
    out.push(`Deadline ${shortDay(p.deadline.date)} (${p.deadline.status}); dealing from ${shortDay(p.phaseDays.deal)}.`);
    out.push(`Now: ${p.posture === "buy" ? "buy" : p.posture} (${p.postureWhy}).`);
    const top = p.posture === "sell" ? p.sell[0] : p.buy[0];
    if (top) out.push(`The plan's best ${top.kind} today: ${offerLine(top)}.`);
    return out;
  }
  if (prev.deadline.date !== p.deadline.date || prev.deadline.source !== p.deadline.source) out.push(`Deadline date: ${shortDay(p.deadline.date)} (${p.deadline.status}${prev.deadline.date !== p.deadline.date ? `, was ${shortDay(prev.deadline.date)}` : ""}).`);
  if (prev.phase !== p.phase && c.push.phases.includes(p.phase)) out.push(`${PHASE_LABEL[p.phase]}: ${p.phase === "deal" ? `the plan's offers now go to the trade agent first, each on your Approve` : p.phase === "lastCall" ? `the deadline's final week (${shortDay(p.deadline.date)})` : p.phase === "closed" ? "no more trades this season" : "the posture and the lists each morning, no pitch yet"}.`);
  if (prev.posture !== p.posture && p.race) out.push(`Posture: ${p.posture} (was ${prev.posture}): ${p.postureWhy}.`);
  if (p.phase === "deal" || p.phase === "lastCall") {
    const top = p.pitch[0];
    if (top && prev.pitch[0]?.key !== top.key) out.push(`New best ${top.kind}: ${offerLine(top)}.`);
  }
  return out;
}

/** The day of Kyle's latest card on the ceiling, the last date in `money.overMaxDecided` ("... Wed Dec 16 2026 8:56 PM
 *  PST ..." gives "Dec 16 2026"), so the report never names an older card than the one in force. */
export function ceilingCardDate(decided: string | undefined): string | null {
  const last = [...(decided ?? "").matchAll(/\b([A-Z][a-z]{2}) (\d{1,2}),? (\d{4})\b/g)].at(-1);
  return last ? `${last[1]} ${last[2]} ${last[3]}` : null;
}
