/**
 * The league map and the Hawks' trade ideas (Kyle, Oct 27 2026; League Intelligence and the Trade Desk in
 * docs/HAWKS-FRONT-OFFICE.md). Pure: the nightly `hawks-league` job hands it every team's values (this season's rest
 * of season and the dynasty values, `dynasty.ts`) and the standings.
 * - Each team's **timeline** from its lineup-weighted value this season: the top 10 are contenders, the bottom 10
 *   rebuilders, the rest the middle. A heuristic (not fitted), stated on the page.
 * - Its **needs**: the lineup slots (2 G, 2 F, C) where its best players this season rank in the league's bottom 8.
 * - **Ideas** (Kyle: up to 2-for-2; the other side judged by its timeline): every trade of one or two of my players for
 *   one or two of theirs that gains me at least `minGain` points a game across my window (× 0.9) and costs them nothing
 *   across theirs (contenders × 0.5, the middle × 0.8, rebuilders × 0.9); the CBA's salary check, when salaries are
 *   known, drops the illegal ones (the Capologist's veto). The best few per team with different targets.
 */
import type { TradeLotteryView } from "./finish-odds";
import type { CapContract, CapTradeSide, DraftPick, PickTerm, Ruleset, TradeCheck } from "@fa/rules";
import { checkTradeSalary, pickTermOutcomes, stepienGaps } from "@fa/rules";
import { isProtectedPlayer } from "@fa/core";
import { type DynastyAsset, NBA_DYNASTY_PER_GAME, NBA_TRADE_WEIGHTS, type NbaTradeWeights, teamValue } from "./trade";

export type Timeline = "contender" | "middle" | "rebuilder";

/** Each season after this one counts this much of the one before, by timeline (Kyle's own window is the rebuilder's). */
export const TIMELINE_DECAY: Record<Timeline, number> = { contender: 0.5, middle: 0.8, rebuilder: 0.9 };
/**
 * This season's weight when it is not 1, by timeline (Kyle, Nov 5 2026, multiple choice: "0.5 this season" for
 * rebuilders; docs/BRAINSTORM-STUDY.md → Part A, by his word until the league's trades can fit it): a rebuilding team
 * counts this season's points at half, the later seasons as before (× 0.9 a season).
 */
export const TIMELINE_FIRST_SEASON: Partial<Record<Timeline, number>> = { rebuilder: 0.5 };

/** A timeline's window, one weight a season: × its decay a season, this season at `TIMELINE_FIRST_SEASON` when set. */
export function timelineWeights(timeline: Timeline, seasons: number): number[] {
  const w = Array.from({ length: seasons }, (_, i) => TIMELINE_DECAY[timeline] ** i);
  const first = TIMELINE_FIRST_SEASON[timeline];
  if (first !== undefined && w.length) w[0] = first;
  return w;
}
export const TIMELINE_CUTS = { contenders: 10, rebuilders: 10 } as const;
/** A slot is a need when the team's best players for it rank below this many teams. */
export const NEED_RANK = 22;

export interface LeaguePlayer {
  id: string;
  name: string;
  positions: string[];
  status: "active" | "reserve" | "ir" | "minors";
  age?: number;
}

/** A draft pick a team owns (Fantrax's roster answer; Kyle, Oct 28 2026: other teams' picks). */
export interface LeaguePick {
  year: number;
  round: 1 | 2;
  /** The original owner's code ("ATL"). */
  from: string;
  fromTeamId?: string;
}

export interface LeagueTeamInput {
  teamId: string;
  name: string;
  shortName?: string;
  standing?: { rank: number; wins: number; losses: number; ties: number; pointsFor: number; divisionOdds?: number };
  players: LeaguePlayer[];
  /** Every player's values over the window (index 0 = this season's rest of season). */
  assets: DynastyAsset[];
  /** The picks the team owns, when read. */
  picks?: LeaguePick[];
}

/** A team's picks on the map: counts, the window value by round (`pickWindowValues`), the Stepien gaps. */
export interface LeaguePicksView {
  firsts: number;
  seconds: number;
  /** Lineup-free sum of every pick's window-weighted value (by round: `pickWindowValues`); 0 when no values. */
  value: number;
  /** 1 = the most pick value in the league. */
  valueRank: number;
  /** Consecutive drafts with no 1st (the Stepien rule); empty when the rule cannot be checked. */
  stepienGaps: Array<[number, number]>;
  /** Per draft: the 1sts' and 2nds' origins ("ATL", "CLE"...). */
  byYear: Array<{ year: number; firsts: string[]; seconds: string[] }>;
  list: LeaguePick[];
}

export interface LeagueTeamView {
  teamId: string;
  name: string;
  shortName?: string;
  standing?: LeagueTeamInput["standing"];
  /** Lineup-weighted value this season (rest of season) and its rank (1 = best). */
  now: number;
  nowRank: number;
  /** The later seasons, weighted by Kyle's window, and their rank. */
  later: number;
  laterRank: number;
  timeline: Timeline;
  /** Lineup-weighted value per season of the window. */
  bySeason: number[];
  /** Mean age of the eight most valuable players over the window (those with a known age). */
  ageTop8?: number;
  roster: { main: number; ir: number; minors: number };
  /** The three most valuable assets over the window; a pick when it beats the players (`kind: "pick"`). */
  top: Array<{ id: string; name: string; age?: number; values: number[]; kind?: "pick" }>;
  picks?: LeaguePicksView;
  /** This season's best two G, two F and one C, summed, and the slots where that ranks in the bottom 8. */
  slots: { G: number; F: number; C: number };
  needs: Array<"G" | "F" | "C">;
  /**
   * Set when fewer teams were read than the league has (`LeagueMapOptions.leagueSize`; audit BUG-131): `nowRank`,
   * `laterRank` and the pick ranks are among the `read` teams only, and the timeline, the needs and the pick ratios
   * were taken from those ranks stretched onto the whole league (`leagueScaleRank`).
   */
  partial?: { read: number; of: number };
}

/**
 * A rank among the teams read, on the whole league's scale: unchanged for a full map, else stretched in proportion
 * (the worst of 25 read reads as 30th of 30, so the pick buckets, the timeline cuts and the need rank keep their
 * 30-team meaning; audit BUG-131). The teams not read could sit anywhere: the map says it is partial.
 */
export function leagueScaleRank(rank: number, partial: { read: number; of: number } | undefined): number {
  if (!partial || partial.read <= 0 || partial.read >= partial.of) return rank;
  return Math.min(partial.of, Math.max(1, Math.round((rank * partial.of) / partial.read)));
}

const weightsFor = (decay: number, n: number) => Array.from({ length: n }, (_, i) => decay ** i);
const weighted = (values: readonly number[], w: readonly number[]) => values.reduce((s, v, i) => s + v * (w[i] ?? 0), 0);

function rankBy<T>(items: readonly T[], key: (t: T) => number): Map<T, number> {
  const sorted = [...items].sort((a, b) => key(b) - key(a));
  return new Map(sorted.map((t, i) => [t, i + 1]));
}

export interface LeagueMapOptions {
  decay: number;
  seasons: number;
  /**
   * Kyle's trade weights per season (Kyle, Nov 5 2026: the map reads every team by the same 0.5 / 0.7 / 0.9 / 1.0 / 1.0
   * as the trade grades): the later seasons, the pick values and the best assets use them when given, else × decay.
   */
  weights?: readonly number[];
  lineup?: NbaTradeWeights;
  /**
   * A pick's value per season of the window (`pickWindowValues`: its round's value from its rookie season on), given its
   * original team's rank by this season's lineup value (1 = best; undefined when that team is not in the map), which
   * moves a pick this season or next (B2: firsts nba-dynasty-v1.3, seconds v1.4).
   */
  pickValues?: (pick: LeaguePick, ownerRank?: number) => number[];
  /** The Stepien gaps for a set of picks (`@fa/rules` `stepienGaps` with the ruleset's cap block). */
  stepien?: (picks: readonly LeaguePick[]) => Array<[number, number]>;
  /**
   * Teams in the league (30). With fewer teams given, the map marks every view `partial` and reads the ranks on the
   * whole league's scale (`leagueScaleRank`). Absent: the teams given are the league, as before.
   */
  leagueSize?: number;
}

export const pickName = (p: LeaguePick) => `${p.year} ${p.round === 1 ? "1st" : "2nd"} (${p.from})`;

/**
 * The season counts as over for the ranks when the best team's rest-of-season value is under this share of the best
 * next-season value (about the last week of the regular season, and the offseason).
 */
export const SEASON_OVER_SHARE = 0.1;

export function leagueMap(teams: readonly LeagueTeamInput[], opts: LeagueMapOptions): LeagueTeamView[] {
  const lineup = opts.lineup ?? NBA_TRADE_WEIGHTS;
  if (opts.weights && opts.weights.length !== opts.seasons) throw new Error(`league map: ${opts.weights.length} trade weights for a ${opts.seasons}-season window`);
  const w = opts.weights ? [...opts.weights] : weightsFor(opts.decay, opts.seasons);
  // This season's lineup value per team first: a pick's original team's rank prices its first (B2, Nov 5 2026).
  const nowOfTeam = teams.map((t) => teamValue(t.assets, lineup, (a) => a.values[0] ?? 0));
  // What ranks the teams: this season's value, until the season is all but over (audit BUG-097: with no games left every
  // team's value is 0 and the sort kept input order, so the first ten in the list became "contenders"). Then next
  // season's value ranks them, the order a draft and an offseason are about.
  const nextOfTeam = teams.map((t) => teamValue(t.assets, lineup, (a) => a.values[1] ?? 0));
  const seasonOver = Math.max(0, ...nowOfTeam) < SEASON_OVER_SHARE * Math.max(0, ...nextOfTeam);
  const strengthOfTeam = seasonOver ? nextOfTeam : nowOfTeam;
  const partial = opts.leagueSize !== undefined && teams.length > 0 && teams.length < opts.leagueSize ? { read: teams.length, of: opts.leagueSize } : undefined;
  const ownerRank = new Map([...teams.keys()].sort((a, b) => strengthOfTeam[b]! - strengthOfTeam[a]!).map((i, r) => [teams[i]!.teamId, leagueScaleRank(r + 1, partial)]));
  const codeToTeam = new Map<string, string>();
  for (const t of teams) for (const p of t.picks ?? []) if (p.fromTeamId) codeToTeam.set(p.from, p.fromTeamId);
  const rankOfPick = (p: LeaguePick) => ownerRank.get(p.fromTeamId ?? codeToTeam.get(p.from) ?? "");
  const base = teams.map((t) => {
    const bySeason = Array.from({ length: opts.seasons }, (_, i) => teamValue(t.assets, lineup, (a) => a.values[i] ?? 0));
    const later = bySeason.slice(1).reduce((s, v, i) => s + v * w[i + 1]!, 0);
    const pickAssets: DynastyAsset[] = (t.picks ?? []).map((p) => ({ id: `pick:${p.year}|${p.round}|${p.from}`, name: pickName(p), kind: "pick" as const, values: opts.pickValues ? opts.pickValues(p, rankOfPick(p)) : new Array<number>(opts.seasons).fill(0) }));
    const pickValue = pickAssets.reduce((s, a) => s + weighted(a.values, w), 0);
    const byValue = [...t.assets, ...pickAssets].sort((a, b) => weighted(b.values, w) - weighted(a.values, w));
    const ages = byValue.slice(0, 8).map((a) => t.players.find((p) => p.id === a.id)?.age).filter((x): x is number => x !== undefined);
    const nowOf = (id: string) => t.assets.find((a) => a.id === id)?.values[0] ?? 0;
    const best = (pos: string, n: number) =>
      t.players
        .filter((p) => p.status !== "minors" && p.positions.includes(pos))
        .map((p) => nowOf(p.id))
        .sort((a, b) => b - a)
        .slice(0, n)
        .reduce((s, v) => s + v, 0);
    return {
      t,
      bySeason,
      strength: seasonOver ? (bySeason[1] ?? 0) : (bySeason[0] ?? 0),
      now: bySeason[0] ?? 0,
      later,
      ageTop8: ages.length ? ages.reduce((s, a) => s + a, 0) / ages.length : undefined,
      top: byValue.slice(0, 3).map((a) => ({ id: a.id, name: a.name, ...(t.players.find((p) => p.id === a.id)?.age !== undefined ? { age: t.players.find((p) => p.id === a.id)!.age } : {}), values: a.values, ...(a.kind === "pick" ? { kind: "pick" as const } : {}) })),
      slots: { G: best("G", 2), F: best("F", 2), C: best("C", 1) },
      pickValue,
    };
  });
  const nowRank = rankBy(base, (b) => b.strength);
  const laterRank = rankBy(base, (b) => b.later);
  const pickRank = rankBy(base, (b) => b.pickValue);
  const picksView = (b: (typeof base)[number]): LeaguePicksView | undefined => {
    const picks = b.t.picks;
    if (!picks) return undefined;
    const years = [...new Set(picks.map((p) => p.year))].sort((x, y) => x - y);
    return {
      firsts: picks.filter((p) => p.round === 1).length,
      seconds: picks.filter((p) => p.round === 2).length,
      value: Math.round(b.pickValue),
      valueRank: pickRank.get(b)!,
      stepienGaps: opts.stepien ? opts.stepien(picks) : [],
      byYear: years.map((year) => ({ year, firsts: picks.filter((p) => p.year === year && p.round === 1).map((p) => p.from), seconds: picks.filter((p) => p.year === year && p.round === 2).map((p) => p.from) })),
      list: [...picks],
    };
  };
  const slotRank = { G: rankBy(base, (b) => b.slots.G), F: rankBy(base, (b) => b.slots.F), C: rankBy(base, (b) => b.slots.C) };
  const n = partial ? partial.of : base.length;
  return base.map((b) => {
    const r = nowRank.get(b)!;
    const scaled = leagueScaleRank(r, partial);
    const timeline: Timeline = scaled <= TIMELINE_CUTS.contenders ? "contender" : scaled > n - TIMELINE_CUTS.rebuilders ? "rebuilder" : "middle";
    const needs = (["G", "F", "C"] as const).filter((s) => leagueScaleRank(slotRank[s].get(b)!, partial) > NEED_RANK);
    const count = (st: LeaguePlayer["status"][]) => b.t.players.filter((p) => st.includes(p.status)).length;
    return {
      teamId: b.t.teamId,
      name: b.t.name,
      ...(b.t.shortName ? { shortName: b.t.shortName } : {}),
      ...(b.t.standing ? { standing: b.t.standing } : {}),
      now: b.now,
      nowRank: r,
      later: b.later,
      laterRank: laterRank.get(b)!,
      timeline,
      bySeason: b.bySeason,
      ...(b.ageTop8 !== undefined ? { ageTop8: Math.round(b.ageTop8 * 10) / 10 } : {}),
      roster: { main: count(["active", "reserve"]), ir: count(["ir"]), minors: count(["minors"]) },
      top: b.top,
      ...(picksView(b) ? { picks: picksView(b) } : {}),
      slots: b.slots,
      needs,
      ...(partial ? { partial } : {}),
    };
  });
}

/**
 * What a pick's original team's timeline says about where it may land (Kyle, Oct 28 2026: a note beside the round-average
 * value, never a change to it; the lottery is for the 16 non-playoff teams, CBA Pg. 10).
 */
export function pickTimelineNote(timeline: Timeline | undefined, from: string): string {
  if (timeline === "rebuilder") return `${from} is rebuilding: likely a lottery pick`;
  if (timeline === "contender") return `${from} is contending: likely a late pick`;
  if (timeline === "middle") return `${from} is mid-table: lottery or playoff pick, either way`;
  return `${from}'s timeline is not known`;
}

// ---- Ideas ----

export type IdeaShape = "1-for-1" | "2-for-1" | "1-for-2" | "2-for-2";

export interface SalaryVerdict {
  verdict: TradeCheck["verdict"] | "unchecked";
  note?: string;
  /**
   * A "legal" that holds only on a condition the system cannot see (another team's mid-level unused: `CapFinding`
   * `condition`): the pitch, the accept and their pushes say it, so Kyle confirms it before he sends (audit D-16).
   */
  condition?: string;
}

export interface LeagueIdea {
  teamId: string;
  teamName: string;
  timeline: Timeline;
  give: string[];
  get: string[];
  giveNames: string[];
  getNames: string[];
  shape: IdeaShape;
  /**
   * My change per team game across my window (Kyle's trade weights when given, Oct 31 2026; else × decay), and theirs
   * across their timeline's window.
   */
  mePerGame: number;
  /** Mine by today's × decay window, shown beside when the trade weights differ. */
  mePerGameToday?: number;
  themPerGame: number;
  /** Lineup-weighted change per season, mine and theirs. */
  meBySeason: number[];
  themBySeason: number[];
  salary: SalaryVerdict;
  /** The players it sells that the contracts board marks to sell (Kyle, Oct 28 2026: those ideas first). */
  sells?: string[];
  /**
   * Salary weighed (Kyle, Nov 22 2026; `IdeaOptions.salaryCost`): the salary this idea adds to my books, in points per
   * game across my window at the league's going rate (negative: it takes salary off), and my gain less it.
   */
  salaryPerGame?: number;
  mePerGameNet?: number;
  /** The salary it adds (dollars, negative: off my books) in each season of the window. */
  salaryBySeason?: number[];
  /** The lottery effect (Kyle, Nov 30 2026: "build the lottery effect into the trade ideas"): the season with and without it. */
  lottery?: TradeLotteryView;
  /** Players in it whose salary is not known (counted as none). */
  salaryUnknown?: string[];
}

/** One side's per-season sorted values, for fast "remove up to two, add up to two" lineup values. */
interface SideCache {
  values: number[][]; // [asset][season]
  order: number[][]; // [season] asset indexes, best first
  sums: number[]; // [season] sum of all values
  before: number[]; // [season] team value
}

function cacheSide(assets: readonly DynastyAsset[], seasons: number, lineup: NbaTradeWeights, own = false): SideCache {
  // My side counts each asset as I would (`mine`, build C); theirs by `values`.
  const values = assets.map((a) => Array.from({ length: seasons }, (_, s) => ((own ? a.mine : undefined) ?? a.values)[s] ?? 0));
  const order = Array.from({ length: seasons }, (_, s) => values.map((_, i) => i).sort((a, b) => values[b]![s]! - values[a]![s]!));
  const sums = Array.from({ length: seasons }, (_, s) => values.reduce((t, v) => t + v[s]!, 0));
  const before = Array.from({ length: seasons }, (_, s) => teamValue(values, lineup, (v) => v[s]!));
  return { values, order, sums, before };
}

/** The side's value in season `s` without `out` (asset indexes) and with `inc` (values), lineup-weighted. */
function valueAfter(c: SideCache, s: number, out: readonly number[], inc: readonly number[], lineup: NbaTradeWeights): number {
  let sum = c.sums[s]!;
  for (const i of out) sum -= c.values[i]![s]!;
  for (const v of inc) sum += v;
  const added = [...inc].sort((a, b) => b - a);
  let top = 0;
  let taken = 0;
  let ai = 0;
  for (const idx of c.order[s]!) {
    if (taken >= lineup.starters) break;
    if (out.includes(idx)) continue;
    const v = c.values[idx]![s]!;
    while (ai < added.length && added[ai]! > v && taken < lineup.starters) {
      top += added[ai++]!;
      taken++;
    }
    if (taken >= lineup.starters) break;
    top += v;
    taken++;
  }
  while (ai < added.length && taken < lineup.starters) {
    top += added[ai++]!;
    taken++;
  }
  return lineup.benchWeight * sum + (1 - lineup.benchWeight) * top;
}

function subsets(n: number, keep: (i: number) => boolean, maxSize: number): number[][] {
  const idx = Array.from({ length: n }, (_, i) => i).filter(keep);
  const out: number[][] = idx.map((i) => [i]);
  if (maxSize >= 2) for (let a = 0; a < idx.length; a++) for (let b = a + 1; b < idx.length; b++) out.push([idx[a]!, idx[b]!]);
  return out;
}

export interface IdeaOptions {
  /** Seasons in the window (Kyle's: 5). */
  seasons: number;
  /** Kyle's decay (0.9): today's window. */
  decay: number;
  /** Kyle's trade weights per season (Oct 31 2026: 0.5 / 0.7 / 0.9 / 1.0 / 1.0): my side is judged by them when given. */
  weights?: readonly number[];
  /** Games left this season (the window's first G); later seasons count 82. */
  gamesLeft: number;
  /** My gain per game to list an idea (default: the dynasty grade's accept, 0.5). */
  minGain?: number;
  /** Ideas kept per team, each with a different player to get (default 3). */
  perTeam?: number;
  /** Players per side, at most (Kyle: 2). */
  maxPerSide?: number;
  lineup?: NbaTradeWeights;
  /** The CBA's salary check for a candidate; an "illegal" one is dropped. */
  salary?: (teamId: string, give: readonly string[], get: readonly string[]) => SalaryVerdict;
  /** My players the contracts board marks to sell: each team keeps its best idea selling one (beyond `perTeam`), and those ideas lead. */
  sell?: readonly string[];
  /**
   * Kyle's untouchables by name (front-office.json `trades.untouchable`, via `parseTradeRules`): never in my side of an
   * idea (audit BUG-028: only the brainstorm enforced it, so a League-tab idea could offer Peterson).
   */
  untouchable?: readonly string[];
  /**
   * The other side the brainstorm's way (Kyle, Nov 5 2026: "League tab = brainstorm"): what their currency (rising young
   * players, `isCurrency`) adds counts by `weights` (default the league's × decay), the rest by their timeline's window,
   * as `gradeNbaDynastyTrade` with `theirs` counts it. Without it, their side is their timeline's window alone.
   */
  currency?: { isCurrency: (a: DynastyAsset) => boolean; weights?: readonly number[] };
  /**
   * Salary as a cost on my side (Kyle, Nov 22 2026: "Weigh cost in trade ideas", "Every season, by weight", "The
   * league's going rate"). `salary(id)`: a player's salary committed in each season of the window (dollars; options
   * in, cap holds and QO years out), undefined when not known. `perPoint`: the league's going rate, dollars per point
   * of an 82-game season. Each season's change in my salary costs that season's points at the rate (this season's at
   * the share of its games left), weighted like the points. `rank`: ideas are found and ranked by the net; without it
   * the net only rides on each idea (shadow), the ideas found as before. Their side is unchanged.
   */
  salaryCost?: { salary: (id: string) => ReadonlyArray<number> | undefined; perPoint: number; rank: boolean };
}

export function leagueIdeas(me: { assets: readonly DynastyAsset[] }, teams: ReadonlyArray<{ teamId: string; name: string; timeline: Timeline; assets: readonly DynastyAsset[] }>, opts: IdeaOptions): LeagueIdea[] {
  const lineup = opts.lineup ?? NBA_TRADE_WEIGHTS;
  const S = opts.seasons;
  const minGain = opts.minGain ?? NBA_DYNASTY_PER_GAME;
  const perTeam = opts.perTeam ?? 3;
  const sell = new Set(opts.sell ?? []);
  const maxPerSide = opts.maxPerSide ?? 2;
  const games = Array.from({ length: S }, (_, s) => (s === 0 ? opts.gamesLeft : 82));
  const todayW = weightsFor(opts.decay, S);
  const myW = opts.weights ? [...opts.weights] : todayW;
  const myDen = myW.reduce((t, w, s) => t + w * games[s]!, 0);
  const todayDen = todayW.reduce((t, w, s) => t + w * games[s]!, 0);
  const mine = cacheSide(me.assets, S, lineup, true);
  // What my players are worth to them (their side counts every season as before).
  const myRaw = me.assets.map((a) => Array.from({ length: S }, (_, s) => a.values[s] ?? 0));
  const untouchable = opts.untouchable ?? [];
  const myGive = subsets(me.assets.length, (i) => mine.values[i]!.some((v) => v > 0) && !isProtectedPlayer(me.assets[i]!.name, untouchable), maxPerSide);
  const curW = opts.currency ? [...(opts.currency.weights ?? todayW)] : undefined;
  const myCur = me.assets.map((a) => !!opts.currency?.isCurrency(a));
  // Salary as a cost (Kyle, Nov 22 2026): a season's salary in points at the going rate, this season's at its games left.
  const sc = opts.salaryCost && opts.salaryCost.perPoint > 0 ? opts.salaryCost : undefined;
  const share = (s: number) => (s === 0 ? Math.min(1, opts.gamesLeft / 82) : 1);
  const salaries = (assets: readonly DynastyAsset[]) => assets.map((a) => (a.kind === "player" ? sc?.salary(a.id) : []));
  const mySal = salaries(me.assets);
  const out: LeagueIdea[] = [];
  for (const team of teams) {
    const theirs = cacheSide(team.assets, S, lineup);
    // What their players are worth to me: past a deal only if he re-signs (build C: a player I get walks by default).
    const theirMine = team.assets.map((a) => Array.from({ length: S }, (_, s) => (a.mine ?? a.values)[s] ?? 0));
    const theirW = timelineWeights(team.timeline, S);
    const theirDen = theirW.reduce((t, w, s) => t + w * games[s]!, 0);
    const theirGive = subsets(team.assets.length, (i) => theirs.values[i]!.some((v) => v > 0), maxPerSide);
    const theirCur = team.assets.map((a) => !!opts.currency?.isCurrency(a));
    const theirSal = salaries(team.assets);
    const found: Array<{ give: number[]; get: number[]; me: number; today: number; them: number; meBy: number[]; themBy: number[]; score: number; cost?: number; salBy?: number[] }> = [];
    for (const g of myGive) {
      for (const r of theirGive) {
        const meBy: number[] = [];
        const themBy: number[] = [];
        let me = 0;
        let them = 0;
        // Their side the brainstorm's way when currency moves: the trade without it by their window, what it adds by curW.
        const rRest = curW ? r.filter((i) => !theirCur[i]) : r;
        const gRest = curW ? g.filter((i) => !myCur[i]) : g;
        const split = rRest.length !== r.length || gRest.length !== g.length;
        for (let s = 0; s < S; s++) {
          const dMe = valueAfter(mine, s, g, r.map((i) => theirMine[i]![s]!), lineup) - mine.before[s]!;
          const dThem = valueAfter(theirs, s, r, g.map((i) => myRaw[i]![s]!), lineup) - theirs.before[s]!;
          meBy.push(dMe);
          themBy.push(dThem);
          me += myW[s]! * dMe;
          if (split) {
            const dRest = valueAfter(theirs, s, rRest, gRest.map((i) => myRaw[i]![s]!), lineup) - theirs.before[s]!;
            them += theirW[s]! * dRest + curW![s]! * (dThem - dRest);
          } else them += theirW[s]! * dThem;
        }
        me /= myDen;
        them /= theirDen;
        // The salary I take on less the salary I send, each season; its points at the rate, weighted like mine.
        const salBy = sc ? Array.from({ length: S }, (_, s) => r.reduce((t, i) => t + (theirSal[i]?.[s] ?? 0), 0) - g.reduce((t, i) => t + (mySal[i]?.[s] ?? 0), 0)) : undefined;
        const cost = salBy ? salBy.reduce((t, d, s) => t + (myW[s]! * d * share(s)) / sc!.perPoint, 0) / myDen : undefined;
        const score = sc?.rank ? me - cost! : me;
        if (score >= minGain && them >= 0) found.push({ give: g, get: r, me, today: meBy.reduce((t, d, s) => t + todayW[s]! * d, 0) / todayDen, them, meBy, themBy, score, ...(cost !== undefined ? { cost, salBy: salBy! } : {}) });
      }
    }
    found.sort((a, b) => b.score - a.score || a.give.length + a.get.length - (b.give.length + b.get.length));
    const kept: typeof found = [];
    const keep = (f: (typeof found)[number]): boolean => {
      if (kept.some((k) => k.get.some((i) => f.get.includes(i)))) return false;
      const give = f.give.map((i) => me.assets[i]!.id);
      const get = f.get.map((i) => team.assets[i]!.id);
      const salary = opts.salary ? opts.salary(team.teamId, give, get) : { verdict: "unchecked" as const };
      if (salary.verdict === "illegal") return false;
      kept.push(f);
      const sells = give.filter((id) => sell.has(id));
      const unknown = sc ? [...f.give.map((i) => [me.assets[i]!, mySal[i]] as const), ...f.get.map((i) => [team.assets[i]!, theirSal[i]] as const)].filter(([, s]) => s === undefined).map(([a]) => a.name) : [];
      const r2 = (x: number) => Math.round(x * 100) / 100 || 0;
      out.push({
        teamId: team.teamId,
        teamName: team.name,
        timeline: team.timeline,
        give,
        get,
        giveNames: f.give.map((i) => me.assets[i]!.name),
        getNames: f.get.map((i) => team.assets[i]!.name),
        shape: `${f.give.length}-for-${f.get.length}` as IdeaShape,
        mePerGame: Math.round(f.me * 100) / 100 || 0,
        ...(opts.weights ? { mePerGameToday: Math.round(f.today * 100) / 100 || 0 } : {}),
        themPerGame: Math.round(f.them * 100) / 100 || 0,
        meBySeason: f.meBy.map((x) => Math.round(x) || 0),
        themBySeason: f.themBy.map((x) => Math.round(x) || 0),
        salary,
        ...(sells.length ? { sells } : {}),
        ...(f.cost !== undefined ? { salaryPerGame: r2(f.cost), mePerGameNet: r2(f.me - f.cost), salaryBySeason: f.salBy!.map((d) => Math.round(d)) } : {}),
        ...(unknown.length ? { salaryUnknown: unknown } : {}),
      });
      return true;
    };
    for (const f of found) {
      if (kept.length >= perTeam) break;
      keep(f);
    }
    const sells = (f: (typeof found)[number]) => f.give.some((i) => sell.has(me.assets[i]!.id));
    if (sell.size && !kept.some(sells)) for (const f of found.filter(sells)) if (keep(f)) break;
  }
  const gain = (x: LeagueIdea) => (sc?.rank ? (x.mePerGameNet ?? x.mePerGame) : x.mePerGame);
  return out.sort((a, b) => Number(!!b.sells) - Number(!!a.sells) || gain(b) - gain(a));
}

// ---- The salary check for an idea (the Capologist), from FODS's contracts by name ----

/** The same name key as `@fa/ingest` normalizeNbaName (kept here so the site can import this file alone). */
export function nbaNameKey(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[.'’]/g, "")
    .replace(/-/g, " ")
    .replace(/\b(jr|sr|ii|iii|iv|v)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** A year's kinds that commit no salary: a cap hold, a free-agent year, a qualifying offer (FODS's colours). */
const UNCOMMITTED = new Set(["cap-hold", "ufa-year", "qualifying-offer", "qo-extended"]);

/**
 * A contract's salary committed in each season of a window ("2026-27", …), for salary weighed in the ideas (Kyle, Nov
 * 22 2026): team and player options count (the cost of keeping him); cap holds, free-agent years and qualifying offers
 * do not (no salary is owed); a G-League or two-way contract is off the cap and costs nothing; a season the contract
 * does not reach, nothing.
 */
export function committedSalaries(years: ReadonlyArray<{ season: string; salary: number | null; kind?: string }>, unit: string, seasons: readonly string[]): number[] {
  if (unit === "g-league" || unit === "two-way") return seasons.map(() => 0);
  return seasons.map((season) => {
    const y = years.find((x) => x.season === season);
    return y && y.salary !== null && !(y.kind && UNCOMMITTED.has(y.kind)) ? y.salary : 0;
  });
}

/** The window's season labels from its first season's year (2027 → "2026-27", "2027-28", …). */
export const windowSeasons = (currentSeason: number, n: number): string[] => Array.from({ length: n }, (_, s) => `${currentSeason - 1 + s}-${String((currentSeason + s) % 100).padStart(2, "0")}`);

export interface SalaryBook {
  team: string;
  /** Payroll before the trade; undefined = not read. */
  payroll?: number;
  /**
   * FODS's contracts: name, this season's salary, unit ("active", "ir", "g-league", "two-way"...), and the deal's last
   * season when a page with every season showed it (My Team, a cap table; the Rosters cards show this season only).
   */
  contracts: ReadonlyArray<{ name: string; salary: number | null; unit: string; through?: string }>;
  /** Players on the main roster now. */
  mainRoster?: number;
  /**
   * The full mid-level's unused part, as a trade exception (CBA Pg. 9): the Hawks' read from FODS's My Team (`known`).
   * Another team's is never read: the checks take it as unused (`mleUnread`), legal on that named condition (Kyle, Dec 5
   * 2026: "Legal if MLE unused").
   */
  mle?: { unused: number; known: boolean };
  /** An approved, unused DPE (Pg. 10; Kyle, Dec 5 2026: "Flag + use once approved"), until the trade deadline. */
  dpe?: { amount: number; player: string };
  /** The G-League budget (FODS's My Team), for G-League cash (Pg. 6). */
  cashBudget?: number;
}

function contractOf(book: SalaryBook, id: string, name: string): CapContract {
  const key = nbaNameKey(name);
  const hits = book.contracts.filter((c) => nbaNameKey(c.name) === key);
  const c = hits.length === 1 ? hits[0] : undefined;
  return { id, name, ...(c?.salary != null ? { salary: c.salary } : {}), ...(c?.unit === "two-way" ? { twoWay: true } : {}), ...(c?.unit === "g-league" ? { gLeague: true } : {}), ...(c?.unit === "ir" ? { ir: true } : {}), ...(c?.through ? { through: c.through } : {}) };
}

/** The deal's last season on a page with every season: the last with a salary that is no cap hold or qualifying offer. */
export function fodsThrough(years: ReadonlyArray<{ season: string; salary: number | null; kind?: string }>): string | undefined {
  return years.filter((y) => y.salary !== null && !(y.kind && UNCOMMITTED.has(y.kind))).at(-1)?.season;
}

/** The mid-level another team's check assumes (never read): the full MLE, unused. */
export const mleUnread = (ruleset: Ruleset): SalaryBook["mle"] => (ruleset.cap?.mleAmount ? { unused: ruleset.cap.mleAmount.value, known: false } : undefined);

/**
 * The Hawks' salary book from FODS's My Team (`payroll` on FODS's own count, `fodsPayroll`): every contract with its
 * deal's end, the mid-level's unused part as FODS shows it (none under the taxpayer MLE, which is never a trade
 * exception, Pg. 9), the G-League budget, and an approved DPE when there is one.
 */
export function myFodsBook(
  page: { units: ReadonlyArray<{ contracts: ReadonlyArray<{ name: string; salary: number | null; unit: string; years: ReadonlyArray<{ season: string; salary: number | null; kind?: string }> }> }>; mle?: { remaining?: number; status?: string }; gLeagueBudget?: number },
  o: { team: string; payroll: number; mainRoster?: number; dpe?: SalaryBook["dpe"] },
): SalaryBook {
  const mle = page.mle;
  const fullMle = mle?.remaining !== undefined && !/\btp|tax/i.test(mle.status ?? "");
  return {
    team: o.team,
    payroll: o.payroll,
    contracts: page.units.flatMap((u) => u.contracts.map((c) => {
      const through = fodsThrough(c.years);
      return { name: c.name, salary: c.salary, unit: c.unit, ...(through ? { through } : {}) };
    })),
    ...(o.mainRoster !== undefined ? { mainRoster: o.mainRoster } : {}),
    ...(fullMle ? { mle: { unused: mle!.remaining!, known: true } } : {}),
    ...(o.dpe ? { dpe: o.dpe } : {}),
    ...(page.gLeagueBudget !== undefined ? { cashBudget: page.gLeagueBudget } : {}),
  };
}

/** The exceptions and cash budget a book brings to a side; another team's mid-level as `mleUnread` when not read. */
function exceptionsOf(ruleset: Ruleset, book: SalaryBook, other: boolean): Pick<CapTradeSide, "mle" | "dpe" | "cashBudget"> {
  const mle = book.mle ?? (other ? mleUnread(ruleset) : undefined);
  return { ...(mle ? { mle } : {}), ...(book.dpe ? { dpe: book.dpe } : {}), ...(book.cashBudget !== undefined ? { cashBudget: book.cashBudget } : {}) };
}

/**
 * The finding an idea shows: the verdict's own first, else the exception a legal trade leans on (its named condition),
 * else the first that is not the reversal note every check carries.
 */
function headlineOf(check: TradeCheck): string | undefined {
  const f = check.findings.find((x) => x.level === check.verdict) ?? check.findings.find((x) => x.about === "exception") ?? check.findings.find((x) => x.about !== "reversal");
  return f ? (f.cite ? `${f.text} (${f.cite})` : f.text) : undefined;
}

/** The line a push prints above Approve for a legal that rests on a condition (audit D-16). */
export const conditionLine = (condition: string) => `Before you approve: this is legal only on a condition the system cannot see. ${condition}`;

/** The condition a legal verdict rests on (another team's unread mid-level), as one sentence; none otherwise (audit D-16). */
export function conditionOf(check: Pick<TradeCheck, "verdict" | "findings">): string | undefined {
  if (check.verdict !== "legal") return undefined;
  const c = check.findings.filter((x) => x.condition).map((x) => x.text);
  return c.length ? c.join(" ") : undefined;
}

/** `checkTradeSalary` for an idea; "unchecked" while either side's salaries are not read. */
export function ideaSalaryCheck(ruleset: Ruleset, date: string, me: SalaryBook | undefined, them: SalaryBook | undefined, give: ReadonlyArray<{ id: string; name: string }>, get: ReadonlyArray<{ id: string; name: string }>): SalaryVerdict {
  if (!ruleset.cap) return { verdict: "unchecked", note: "the ruleset has no cap block" };
  if (!me?.contracts.length || me.payroll === undefined) return { verdict: "unchecked", note: "my salaries are not read yet (FODS)" };
  if (!them?.contracts.length) return { verdict: "unchecked", note: `${them?.team ?? "their"} salaries are not read yet (FODS's Rosters page)` };
  const a: CapTradeSide = { team: me.team, payroll: me.payroll, gives: give.map((p) => contractOf(me, p.id, p.name)), ...(me.mainRoster !== undefined ? { mainRoster: me.mainRoster } : {}), ...exceptionsOf(ruleset, me, false) };
  const b: CapTradeSide = { team: them.team, ...(them.payroll !== undefined ? { payroll: them.payroll } : {}), gives: get.map((p) => contractOf(them, p.id, p.name)), ...(them.mainRoster !== undefined ? { mainRoster: them.mainRoster } : {}), ...exceptionsOf(ruleset, them, true) };
  const check = checkTradeSalary(ruleset, { date, a, b });
  const note = headlineOf(check);
  const condition = conditionOf(check);
  return { verdict: check.verdict, ...(note ? { note } : {}), ...(condition ? { condition } : {}) };
}

/** One piece of a brainstorm version for the cap check: a player by name, or a pick. */
export interface CheckPiece {
  id: string;
  name: string;
  kind: "player" | "pick";
  pick?: { year: number; round: 1 | 2; from: string };
  /** A protected pick or a swap (`pick-terms.ts`): checked as the term, never as its base pick going plain. */
  terms?: PickTerm;
}

/**
 * The Stepien rule alone, from a side's pick list (as `checkTradeSalary` reads it: a new pair of consecutive drafts with
 * no 1st-round pick after the trade): the finding's text, or undefined when it holds, the side sends no 1st or its
 * picks are not known.
 */
function stepienBreak(cap: NonNullable<Ruleset["cap"]>, date: string, side: { team?: string; ownedPicks?: DraftPick[] } | undefined, gives: readonly CheckPiece[], gets: readonly CheckPiece[]): string | undefined {
  const picksOf = (pieces: readonly CheckPiece[]) => pieces.filter((p) => p.kind === "pick" && p.pick && !p.terms).map((p) => ({ year: p.pick!.year, round: p.pick!.round, from: p.pick!.from }));
  const protectedOf = (pieces: readonly CheckPiece[]) => pieces.flatMap((p) => (p.terms?.kind === "protected" ? [p.terms] : []));
  const sent = picksOf(gives);
  const sentTerms = protectedOf(gives);
  if (!cap.picks.stepien || !side?.ownedPicks || !(sent.some((p) => p.round === 1) || sentTerms.length)) return undefined;
  const key = (p: DraftPick) => `${p.year}|${p.round}|${p.from}`;
  // The day's horizon (audit BUG-058): from June 1 of the next draft's year, a draft later.
  const before = new Set(stepienGaps(cap, side.ownedPicks, date).map((g) => g[0]));
  // A protected pick conveys one pick of its chain, or nothing: a break only when every way breaks (as `checkTradeSalary`).
  const ways = (ts: readonly PickTerm[]): DraftPick[][] => ts.reduce<DraftPick[][]>((acc, t) => acc.flatMap((a) => pickTermOutcomes(t).map((o) => [...a, ...o])), [[]]);
  let found: [number, number] | undefined;
  for (const out of ways(sentTerms)) {
    for (const got of ways(protectedOf(gets))) {
      const gone = new Set([...sent, ...out].map(key));
      const gap = stepienGaps(cap, [...side.ownedPicks.filter((p) => !gone.has(key(p))), ...picksOf(gets), ...got], date).find((g) => !before.has(g[0]));
      if (!gap) return undefined;
      found ??= gap;
    }
  }
  return found ? `${side.team ?? "a team"} would own no 1st-round pick in ${found[0]} or ${found[1]} (Stepien rule${cap.picks.source.locator ? `, ${cap.picks.source.locator}` : ""})` : undefined;
}

/**
 * `checkTradeSalary` for a brainstorm version (Kyle, Oct 31 2026): players and picks both ways, every pick each side
 * owns for the Stepien rule, and an optional withheld amount on a player we send (the check's `withheld`: it stays on
 * our payroll this season, and the matching is judged on both readings of provision withheld-salary, so the caller
 * flags it). `excess`: the incoming salary over the allowance on a side that fails on matching. `keep`: the least we
 * would have to keep on one player we send for their side to fit, matching on the salaries that move (the check's
 * least-to-keep, build A of Dec 3 2026; the brainstorm's reading since Oct 31), when one player is enough.
 */
export function brainstormSalaryCheck(
  ruleset: Ruleset,
  date: string,
  me: (SalaryBook & { ownedPicks?: DraftPick[] }) | undefined,
  them: (SalaryBook & { ownedPicks?: DraftPick[] }) | undefined,
  give: readonly CheckPiece[],
  get: readonly CheckPiece[],
  withheld?: { id: string; amount: number },
): SalaryVerdict & { excess?: number; keep?: { id: string; amount: number } } {
  if (!ruleset.cap) return { verdict: "unchecked", note: "the ruleset has no cap block" };
  const unread = !me?.contracts.length || me.payroll === undefined ? "my salaries are not read yet (FODS)" : !them?.contracts.length ? `${them?.team ?? "their"} salaries are not read yet (FODS's Rosters page)` : undefined;
  if (unread) {
    // The Stepien rule needs the pick lists only (audit BUG-123): a version that breaks it is illegal whatever the salaries.
    const stepien = stepienBreak(ruleset.cap, date, me, give, get) ?? stepienBreak(ruleset.cap, date, them, get, give);
    return stepien ? { verdict: "illegal", note: `${stepien}; salaries unchecked: ${unread}` } : { verdict: "unchecked", note: unread };
  }
  if (!me || !them) return { verdict: "unchecked", note: "salaries are not read yet" }; // unreachable: `unread` covers it
  const players = (book: SalaryBook, pieces: readonly CheckPiece[], keep?: { id: string; amount: number }) =>
    pieces.filter((p) => p.kind === "player").map((p) => {
      const c = contractOf(book, p.id, p.name);
      return keep && keep.id === p.id && c.salary !== undefined ? { ...c, withheld: keep.amount } : c;
    });
  const picks = (pieces: readonly CheckPiece[]) => pieces.filter((p) => p.kind === "pick" && p.pick && !p.terms).map((p) => ({ year: p.pick!.year, round: p.pick!.round, from: p.pick!.from }));
  const terms = (pieces: readonly CheckPiece[]) => pieces.flatMap((p) => (p.terms ? [p.terms] : []));
  const side = (book: SalaryBook & { ownedPicks?: DraftPick[] }, pieces: readonly CheckPiece[], other: boolean, keep?: { id: string; amount: number }): CapTradeSide => ({
    team: book.team,
    ...(book.payroll !== undefined ? { payroll: book.payroll } : {}),
    gives: players(book, pieces, keep),
    givesPicks: picks(pieces),
    ...(terms(pieces).length ? { givesTerms: terms(pieces) } : {}),
    ...(book.ownedPicks ? { ownedPicks: book.ownedPicks } : {}),
    ...(book.mainRoster !== undefined ? { mainRoster: book.mainRoster } : {}),
    ...exceptionsOf(ruleset, book, other),
  });
  const check = checkTradeSalary(ruleset, { date, a: side(me, give, false, withheld), b: side(them, get, true) });
  const over = check.sides.map((s) => (s.verdict === "illegal" && s.allowedIn !== undefined ? s.matchIn - s.allowedIn : 0));
  const excess = Math.max(0, ...over);
  const least = check.withholding?.find((f) => f.keeper === me.team && f.fits === them.team && f.reading === "reduced" && f.amount && f.on?.length === 1);
  const note = headlineOf(check);
  const condition = conditionOf(check);
  return { verdict: check.verdict, ...(note ? { note } : {}), ...(condition ? { condition } : {}), ...(excess > 0 ? { excess } : {}), ...(least ? { keep: { id: least.on![0]!.id, amount: least.amount! } } : {}) };
}

// ---- The drafted WordPress post (Operations; Kyle posts it himself) ----

const r1 = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(1)}`;

export function draftTradePost(idea: LeagueIdea, myName: string, opts: { salaries?: string } = {}): string {
  const lines = [
    `Trade: ${myName} / ${idea.teamName}`,
    `${myName} receive: ${idea.getNames.join(", ")}`,
    `${idea.teamName} receive: ${idea.giveNames.join(", ")}`,
  ];
  if (opts.salaries) lines.push(`Salaries: ${opts.salaries}`);
  lines.push(
    "",
    "Reasoning:",
    `${myName}: a longer window for a rebuilding roster (${r1(idea.mePerGame)} lineup points a game across the next five seasons by our numbers).`,
    `${idea.teamName}: ${idea.timeline === "contender" ? "help for a contender now" : idea.timeline === "rebuilder" ? "value for a rebuild" : "a better fit for their lineup"} (${r1(idea.themPerGame)} a game across their window).`,
    "",
    "(Draft by the Hawks' front office: check the names, add the salaries if blank, edit the reasoning, then post on WordPress and make the trade on Fantrax.)",
  );
  return lines.join("\n");
}
