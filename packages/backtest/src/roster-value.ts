/**
 * The roster-value study (docs/MODEL.md → "A." → A-ii), exactly as pre-registered: does the
 * availability-simulated roster value predict what a roster goes on to score, and does it make
 * better trade and drop decisions than the shipped best-lineup-of-expectations?
 *
 * Blocks: test season S × origin week W0. Per block, seeded deals of a 12-team league from the union
 * of the W0 and W0−1 consensus pages; every valuation runs through the live code path
 * (`makeForecaster` / `restOfSeason` → `seasonValue`) on a point-in-time `PlanInput` built here
 * (`planInputAt`: nothing dated after W0's Friday is visible, later weeks' market lines stripped). The
 * realized target T of a roster is what the autopilot's own weekly lineup rule would have scored
 * with it (week-w forecasts, actual points), summed over W0..14. Decision sets, metrics M1-M6 and the
 * ladder gate follow the doc; the numbers go to docs/backtest/roster-value*.json and the doc's
 * results table is written by hand from them.
 *
 * Valuations: V0 as shipped; V1 = V0 with the healthy-player hazard (needs `fit.persistence.hazard`,
 * fitted by the A-i study; absent → the row is skipped and the report says so); V2 = the Monte Carlo
 * over availability on V1's inputs (on V0's when the hazard is absent, stated in the output); V3 = V2
 * + the handcuff share; A0 = an ATMFL replica, a reference row.
 */
import type { ImportedPlayer } from "@fa/connector-manual";
import { seededRandom, seedFromString } from "@fa/core";
import { type TradePlayer, type ValuationOptions, bestLineup, compileSlots, rosterValue, seasonValue, uniformCache } from "@fa/decisions";
import { type EcrRow, type InjuryRow, type TeamGameView, injuriesByPlayer, reserveKind } from "@fa/ingest";
import { tierOf } from "@fa/models";
import type { FantasyPosition } from "@fa/players";
import { type HazardLike, type LaterRankRule, type LiveFit as PlannerFit, type PlanInput, type RestOfSeasonPlayer, makeForecaster, restOfSeason } from "@fa/planner";
import type { Ruleset } from "@fa/rules";
import { scoreStatLine } from "@fa/scoring";
import { type Loaded, type SeasonData, targetLastWeek } from "./load";
import { laterRankAt } from "./ranks";
import { type LiveFit, fitForLive, spearman } from "./run";

/** The last regular-season week the study values through (the HypeSeason playoffs start at 15). */
export const LAST_WEEK = 14;
export const TEAMS = 12;
/** Roster shape per team: 15 players. */
export const ROSTER_SHAPE: Record<FantasyPosition, number> = { QB: 2, RB: 4, WR: 5, TE: 2, K: 1, DEF: 1 };
export const VALUATIONS = ["V0", "V1", "V2", "V3", "A0", "V2h", "V2hn", "V2l", "V2hMED", "V2hR1", "V2hR1o"] as const;
export type ValuationName = (typeof VALUATIONS)[number];
/** The ladder the gate walks, step by step. */
export const LADDER: ValuationName[] = ["V0", "V1", "V2", "V3"];
/**
 * The depth study's candidates (docs/MODEL.md → A → "Depth study"): the shipped simulation with the untagged, non-IR
 * players' later-week P(play) from the A-i hazard (V2h), the same with the pool's level held at V0's (V2hn), or from
 * the last training season's raw curve (V2l). Judged each against V2 on V0's inputs, in this order of preference.
 */
export const CANDIDATES: ValuationName[] = ["V2h", "V2hn", "V2l"];
/**
 * The later-week rank study's candidates (docs/MODEL.md → "The later-week rank"): V2h's inputs with the rank behind the
 * later weeks' mean from the median of the last 4 weekly ranks, FantasyPros' rest-of-season rank, or that rank's order
 * on the weekly scale. Judged each against V2h, in the selection rule's order of preference.
 */
export const LATER_RANK_CANDIDATES: ValuationName[] = ["V2hMED", "V2hR1o", "V2hR1"];
const LATER_RANK_RULE: Partial<Record<ValuationName, LaterRankRule>> = { V2hMED: "median4", V2hR1: "ros", V2hR1o: "ros-order" };
const SKILL = new Set<FantasyPosition>(["QB", "RB", "WR", "TE"]);
/** The live verdict thresholds (gradeTrade's defaults), per week. */
const ACCEPT_AT = 1.5;
const REJECT_AT = -2;

export interface RosterStudyOptions {
  /** First training season (fits use trainFrom..S−1 for test season S). */
  trainFrom: number;
  testSeasons: number[];
  origins: number[];
  deals: number;
  swaps: { depth: number; starter: number; twoForOne: number };
  /** Availability draws for V2 / V3 (A0 always uses 200). */
  draws: number;
  valuations: ValuationName[];
  /** Deals per block whose one-for-one swaps feed M6 (draw-count error); default 2. */
  m6Deals?: number;
  /** Handcuff share for V3 (the A4 fit when it exists; default the 0.20 prior). */
  handcuffShare?: number;
  /** Fit the healthy-player hazard and the handcuff share on the training seasons (default true; false = V0-only fits). */
  hazard?: boolean;
  /** G3's bias clause: "pooled" (A-ii), "per-season" (the re-registered follow-up) or "none" (the depth study: level reported, G2 is the guard). */
  biasRule?: "pooled" | "per-season" | "none";
  /** V2's inputs: "ladder" = the hazard table when one is fitted (A-ii's convention), "shipped" = V0's inputs always (the depth study's baseline, v1.3 as wired). */
  v2Inputs?: "ladder" | "shipped";
  /** Depth study: judge each of `candidates` (default CANDIDATES) against this valuation instead of walking the ladder. */
  against?: ValuationName;
  candidates?: ValuationName[];
  log?: (s: string) => void;
}

// ---------------------------------------------------------------------------------------------
// Point-in-time inputs

/** The team a player belongs to as of W0: his last box score ≤ W0−1 this season, else last season's last, else the roster file, else the page. */
export function teamAt(s: SeasonData, previous: SeasonData | undefined, id: string, W0: number, fallback?: string): string | undefined {
  const facts = (s.byPlayer.get(id) ?? []).filter((f) => f.week <= W0 - 1);
  if (facts.length) return facts[facts.length - 1]!.team;
  const prev = previous?.byPlayer.get(id);
  if (prev?.length) return prev[prev.length - 1]!.team;
  const row = s.rosters.get(W0)?.get(id);
  return row?.team ?? fallback;
}

/** Yahoo-style reserve status from the week's NFL roster file, what the planner's IR rule reads. */
export function reserveStatusAt(s: SeasonData, id: string, W0: number): string | undefined {
  const row = s.rosters.get(W0)?.get(id);
  const kind = row ? reserveKind(row) : undefined;
  if (!kind) return undefined;
  return { ir: "IR", "ir-return": "IR-R", pup: "PUP", nfi: "NFI" }[kind];
}

/** A page's rows as the live planner reads them: ids resolved by name against the rosters (the study's ids are nflverse's, never the 2026 crosswalk's). */
function pageRows(rows: Iterable<EcrRow & { id: string }>): EcrRow[] {
  const out: EcrRow[] = [];
  for (const r of rows) out.push({ ...r, fantasyprosId: "", team: r.position === "DEF" ? (r.id.slice(4) as EcrRow["team"]) : r.team });
  return out;
}

/** Market lines exist for W0 only; later weeks keep the schedule (kickoff, teams) and nothing the market or the result says. */
function stripLater(teamGames: Map<string, TeamGameView>, season: number, W0: number): Map<string, TeamGameView> {
  const out = new Map<string, TeamGameView>();
  for (const [key, g] of teamGames) {
    const w = Number(key.split("|")[1]);
    if (w <= W0) {
      out.set(key, { ...g, final: w < W0, pointsAllowed: w < W0 ? g.pointsAllowed : undefined });
      continue;
    }
    out.set(key, { team: g.team, opponent: g.opponent, home: g.home, kickoff: g.kickoff, gameId: g.gameId, final: false, roof: g.roof });
  }
  return out;
}

/**
 * The planner's input as it would have stood on week W0's Friday: the W0 page as `ecr`, the earlier
 * scrapes as `priorEcr`, W0's final injury report, reserve status from the W0 roster file, this
 * season's box scores through W0−1 and last season's, the schedule with lines for W0 only.
 */
export function planInputAt(data: Loaded, season: number, W0: number, fit: PlannerFit, rosters: Map<number, ImportedPlayer[]> = new Map(), myTeam = 1): PlanInput {
  const s = data.seasons.get(season);
  if (!s) throw new Error(`season ${season} not loaded`);
  const previous = data.seasons.get(season - 1);
  const page = s.ecr.get(W0);
  if (!page) throw new Error(`${season} week ${W0}: no consensus page`);
  const prior: EcrRow[] = [];
  for (const [w, rows] of s.ecr) if (w < W0) prior.push(...pageRows(rows.values()));
  const kickoffs = [...s.teamGames.values()].filter((g) => g.gameId.startsWith(`${season}_${String(W0).padStart(2, "0")}`)).flatMap((g) => (g.kickoff ? [g.kickoff.getTime()] : []));
  const now = new Date((kickoffs.length ? Math.min(...kickoffs) : Date.UTC(season, 8, 1)) - 36 * 3_600_000); // the Friday before the week's first kickoff
  return {
    leagueId: "hypeseason",
    ruleset: data.ruleset,
    fit,
    index: data.index,
    period: { season, week: W0 },
    now,
    rosters,
    myTeam,
    factsThisSeason: s.facts.filter((f) => f.week < W0),
    factsLastSeason: previous?.facts ?? [],
    ecr: pageRows(page.values()),
    priorEcr: prior,
    injuries: s.injuries.filter((r): r is InjuryRow => r.season === season && r.week === W0),
    teamGames: stripLater(s.teamGames, season, W0),
  };
}

// ---------------------------------------------------------------------------------------------
// The league

export interface PoolPlayer {
  id: string;
  name: string;
  position: FantasyPosition;
  team: string;
  /** Best consensus rank on the W0 page, else the W0−1 page. */
  rank: number;
  fromW0: boolean;
}

/** The union of the W0 and W0−1 pages (W0's row when both), players with a team only. */
export function studyPool(data: Loaded, season: number, W0: number): PoolPlayer[] {
  const s = data.seasons.get(season)!;
  const previous = data.seasons.get(season - 1);
  const out = new Map<string, PoolPlayer>();
  for (const [w, fromW0] of [[W0, true], [W0 - 1, false]] as const) {
    const rows = s.ecr.get(w);
    if (!rows) continue;
    for (const [id, r] of rows) {
      if (out.has(id)) continue;
      const position = r.position as FantasyPosition;
      if (!(position in ROSTER_SHAPE)) continue;
      const team = position === "DEF" ? id.slice(4) : teamAt(s, previous, id, W0, r.team);
      if (!team) continue;
      out.set(id, { id, name: r.name, position, team, rank: r.ecr, fromW0 });
    }
  }
  return [...out.values()];
}

function rng(seed: string): () => number {
  return seededRandom(seedFromString(seed));
}

function shuffle<T>(xs: T[], rand: () => number): T[] {
  for (let i = xs.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [xs[i], xs[j]] = [xs[j]!, xs[i]!];
  }
  return xs;
}

/**
 * 12 rosters of 15 (QB 2, RB 4, WR 5, TE 2, K 1, DEF 1): at each position the best-ranked 12 × n
 * players of the pool, shuffled with the seed and dealt round-robin. Identical for every valuation.
 */
export function dealLeague(seed: string, pool: readonly PoolPlayer[], statusOf: (id: string) => string | undefined): ImportedPlayer[][] {
  const rand = rng(seed);
  const rosters: ImportedPlayer[][] = Array.from({ length: TEAMS }, () => []);
  for (const pos of Object.keys(ROSTER_SHAPE) as FantasyPosition[]) {
    const n = ROSTER_SHAPE[pos] * TEAMS;
    const take = pool.filter((p) => p.position === pos).sort((a, b) => a.rank - b.rank || (a.id < b.id ? -1 : 1)).slice(0, n);
    shuffle(take, rand);
    take.forEach((p, i) => rosters[i % TEAMS]!.push(toImported(p, statusOf(p.id))));
  }
  return rosters;
}

function toImported(p: PoolPlayer, status: string | undefined): ImportedPlayer {
  return { id: p.id, name: p.name, position: p.position, positions: [p.position], team: p.team, slot: "BN", status, bye: false, matchedVia: "study" };
}

// ---------------------------------------------------------------------------------------------
// Valuation tables: per player, what each valuation thinks of him at W0

/** Per player: the inputs `seasonValue` needs under one valuation (weekly expected, mean when he plays, P(play), lead). */
export type ValueTable = Map<string, RestOfSeasonPlayer>;

/** The A-i sample construct on one season, as an empirical curve by position: ATMFL's one-season design (A0's untagged rule). */
export function lastSeasonCurve(s: SeasonData, horizon = LAST_WEEK): HazardLike {
  const n = new Map<string, number>();
  const k = new Map<string, number>();
  // No target past the fantasy season's last week (audit BUG-036).
  const last = targetLastWeek(s);
  for (const w of s.weeks) {
    const page = s.ecr.get(w);
    if (!page) continue;
    const inj = injuriesByPlayer(s.injuries, s.season, w);
    for (const [id, r] of page) {
      const pos = r.position as FantasyPosition;
      if (!SKILL.has(pos) && pos !== "K") continue;
      if (tierOf(pos, r.ecr) !== "start") continue;
      if ((inj.get(id)?.status ?? "") !== "") continue;
      const facts = s.byPlayer.get(id) ?? [];
      const team = facts.filter((f) => f.week <= w).at(-1)?.team ?? facts[0]?.team;
      if (!team || !s.teamGames.has(`${s.season}|${w}|${team}`)) continue;
      const played = new Map(facts.map((f) => [f.week, f.played]));
      for (let a = 1; a <= horizon && w + a <= last; a++) {
        if (!s.teamGames.has(`${s.season}|${w + a}|${team}`)) continue;
        const key = `${pos}|${a}`;
        n.set(key, (n.get(key) ?? 0) + 1);
        if (played.get(w + a)) k.set(key, (k.get(key) ?? 0) + 1);
      }
    }
  }
  const byPosition: HazardLike["byPosition"] = {};
  for (const pos of ["QB", "RB", "WR", "TE", "K"] as FantasyPosition[]) {
    byPosition[pos] = Array.from({ length: horizon }, (_, i) => {
      const nn = n.get(`${pos}|${i + 1}`) ?? 0;
      return nn ? (k.get(`${pos}|${i + 1}`) ?? 0) / nn : 0.993;
    });
  }
  return { horizon, byPosition };
}

const IR_STATUS = /^(IR|IR-R|PUP|PUP-R|NFI|NFI-R)$/i;

/**
 * ATMFL's availability rule (docs/ATMFL-MODEL-REVIEW.md), on V0's means: untagged players follow the
 * last training season's curve; this week Q 0.85, D 0.25, O 0; a player Out this week returns
 * geometrically (0.7 × (1 − 0.6^k)); on injured reserve 0 for three weeks then 0.6.
 */
export function atmflTable(base: ValueTable, statusOf: (id: string) => { reported: string; onIr: boolean; position: FantasyPosition }, curve: HazardLike, weeks: number[]): ValueTable {
  const out: ValueTable = new Map();
  for (const [id, v] of base) {
    const st = statusOf(id);
    const pPlay = weeks.map((_, i) => {
      if (v.pPlay[i] === 0) return 0; // bye
      if (st.position === "DEF") return 1;
      if (st.onIr) return i + 1 <= 3 ? 0 : 0.6;
      if (i === 0) return st.reported === "Q" ? 0.85 : st.reported === "D" ? 0.25 : st.reported === "O" ? 0 : (curve.byPosition[st.position]?.[0] ?? 0.993);
      if (st.reported === "O") return 0.7 * (1 - 0.6 ** i);
      return curve.byPosition[st.position]?.[Math.min(i, curve.horizon) - 1] ?? 0.993;
    });
    out.set(id, { ...v, pPlay, weekly: v.meanIfPlays.map((m, i) => m * pPlay[i]!) });
  }
  return out;
}

/**
 * The depth study's V2l (and the shape V2h takes in the live code): the untagged, non-IR players' later-week P(play)
 * from `curve`, scaled by the tier as `forecastFor` does (P = curve(k) × healthy / flat, `healthy` being V0's own
 * later-week P(play) for the player, which is his tier's healthy rate); this week, tagged players, IR, DEF and byes
 * are V0's. `weekly` follows so the table stays consistent; the simulation reads only `meanIfPlays` and `pPlay`.
 */
export function curveTable(base: ValueTable, statusOf: (id: string) => { reported: string; onIr: boolean; position: FantasyPosition }, curve: HazardLike, flat: number): ValueTable {
  const out: ValueTable = new Map();
  for (const [id, v] of base) {
    const st = statusOf(id);
    const c = curve.byPosition[st.position];
    if (st.position === "DEF" || st.onIr || st.reported !== "" || !c?.length) {
      out.set(id, v);
      continue;
    }
    const pPlay = v.pPlay.map((p, i) => (i === 0 || p === 0 ? p : p * ((c[Math.min(i, curve.horizon) - 1] ?? flat) / flat)));
    out.set(id, { ...v, pPlay, weekly: v.meanIfPlays.map((m, i) => m * pPlay[i]!) });
  }
  return out;
}

/**
 * The depth study's V2hn: `hazard`'s availability with the pool's level held at `base`'s. Per position and later week,
 * every player's `meanIfPlays` is multiplied by Σ_pool(base pPlay × mean) / Σ_pool(hazard pPlay × mean), the sums over
 * `pool` (the W0 pool, forecasts only: no outcome enters). This week (index 0) is untouched, as are the rankings within a
 * position. A lead back's means (the handcuff block, share 0 here) take the RB factor.
 */
export function levelHeldTable(base: ValueTable, hazard: ValueTable, pool: ReadonlyArray<{ id: string; position: FantasyPosition }>): { table: ValueTable; factors: Record<string, number[]> } {
  const num = new Map<string, number[]>();
  const den = new Map<string, number[]>();
  for (const p of pool) {
    const b = base.get(p.id);
    const h = hazard.get(p.id);
    if (!b || !h) continue;
    const n = num.get(p.position) ?? Array.from({ length: b.pPlay.length }, () => 0);
    const d = den.get(p.position) ?? Array.from({ length: b.pPlay.length }, () => 0);
    for (let i = 1; i < b.pPlay.length; i++) {
      n[i]! += b.pPlay[i]! * b.meanIfPlays[i]!;
      d[i]! += h.pPlay[i]! * h.meanIfPlays[i]!;
    }
    num.set(p.position, n);
    den.set(p.position, d);
  }
  const factors: Record<string, number[]> = {};
  for (const [pos, n] of num) factors[pos] = n.map((x, i) => (i === 0 || !(den.get(pos)![i]! > 0) ? 1 : x / den.get(pos)![i]!));
  const positionOf = new Map(pool.map((p) => [p.id, p.position]));
  const scale = (means: readonly number[], f: number[] | undefined) => means.map((m, i) => m * (f?.[i] ?? 1));
  const table: ValueTable = new Map();
  for (const [id, v] of hazard) {
    const f = factors[positionOf.get(id) ?? v.position];
    const meanIfPlays = scale(v.meanIfPlays, f);
    table.set(id, { ...v, meanIfPlays, weekly: meanIfPlays.map((m, i) => m * v.pPlay[i]!), ...(v.lead ? { lead: { ...v.lead, meanIfPlays: scale(v.lead.meanIfPlays, factors.RB) } } : {}) });
  }
  return { table, factors };
}

/** The `TradePlayer` rows `seasonValue` grades: the live shape, from a valuation's table. */
function tradePlayers(table: ValueTable, roster: readonly ImportedPlayer[], weeks: number): TradePlayer[] {
  return roster.map((p) => {
    const v = table.get(p.id);
    const zero = Array.from({ length: weeks }, () => 0);
    return { id: p.id, name: p.name, positions: p.positions, status: p.status, weekly: v?.weekly ?? zero, sim: { meanIfPlays: v?.meanIfPlays ?? zero, pPlay: v?.pPlay ?? zero, ...(v?.lead ? { lead: v.lead } : {}) } };
  });
}

// ---------------------------------------------------------------------------------------------
// Samples

export interface RosterSample { season: number; W0: number; deal: number; team: number; pred: Partial<Record<ValuationName, number>>; T: number; hindsight: number }
export type SwapKind = "depth" | "starter" | "two-for-one";
export interface SwapSample {
  season: number; W0: number; deal: number; kind: SwapKind; side: "A" | "B";
  /** The swap moves a backup running back (one with a lead on the page). */
  rb2: boolean;
  /** Predicted gain per week for this side under each valuation, and the realized one. */
  pred: Partial<Record<ValuationName, number>>; realized: number;
}
export interface MarginalSample { season: number; W0: number; deal: number; team: number; players: Array<{ id: string; position: FantasyPosition; pred: Partial<Record<ValuationName, number>>; realized: number }> }
export interface DepthSample {
  season: number; W0: number; deal: number; team: number; pred: Partial<Record<ValuationName, number>>; realized: number;
  /**
   * D1 (the depth study): the realized depth value split by week into weeks where a W0 starter missed a game his team
   * played (absence), weeks where one was on a bye and none was absent (bye), and weeks where every W0 starter played
   * (forecast: the weekly rule preferred a bench player on forecast alone); `absenceWeeks` counts the first kind.
   */
  realizedBy?: { absence: number; bye: number; forecast: number; absenceWeeks: number; weeks: number };
}
export interface M6Sample { season: number; W0: number; deal: number; weeks: number; d200: number; d500: number; d1000: number; se200: number; valuation?: ValuationName }

export interface BlockResult {
  season: number;
  W0: number;
  weeks: number[];
  poolSize: number;
  rosters: RosterSample[];
  swaps: SwapSample[];
  marginals: MarginalSample[];
  depth: DepthSample[];
  m6: M6Sample[];
  notes: string[];
  seconds: number;
}

/** Strips a fitted hazard so V0 runs as shipped. */
function withoutHazard(fit: LiveFit): LiveFit {
  const { hazard: _h, ...rest } = fit.persistence as LiveFit["persistence"] & { hazard?: unknown };
  return { ...fit, persistence: rest };
}

/** The live v1.4 inputs as the study's V1 / V2h table: the hazard's P(play) (`simPPlay`) as P(play), weekly = mean × P(play). */
function hazardAsExpectation(players: ValueTable): ValueTable {
  return new Map([...players].map(([id, v]) => {
    const pPlay = v.simPPlay ?? v.pPlay;
    const weekly = v.meanIfPlays.map((m, i) => m * pPlay[i]!);
    return [id, { ...v, pPlay, simPPlay: pPlay, weekly, total: weekly.reduce((a, b) => a + b, 0) }];
  }));
}

export function runBlock(data: Loaded, season: number, W0: number, fit: LiveFit, opts: RosterStudyOptions): BlockResult {
  const t0 = Date.now();
  const log = opts.log ?? (() => {});
  const s = data.seasons.get(season)!;
  const rs = data.ruleset;
  const compiled = compileSlots(rs);
  const weeks: number[] = [];
  for (let w = W0; w <= LAST_WEEK; w++) weeks.push(w);
  const W = weeks.length;
  const notes: string[] = [];
  const hazard = (fit.persistence as { hazard?: HazardLike }).hazard;
  const fitV0 = withoutHazard(fit);
  const pool = studyPool(data, season, W0);
  const statusOf = (id: string) => reserveStatusAt(s, id, W0);
  const poolRoster = pool.map((p) => toImported(p, statusOf(p.id)));
  const asRosters = (players: ImportedPlayer[]) => new Map([[1, players]]);

  // Valuation tables at W0 for the whole pool: one restOfSeason per fit (the deals only partition the pool).
  const tables = new Map<ValuationName, ValueTable>();
  const simOf = new Map<ValuationName, ValuationOptions>();
  const inputV0 = planInputAt(data, season, W0, fitV0, asRosters(poolRoster));
  const rosV0 = restOfSeason(inputV0);
  if (rosV0.weeks.length !== W || rosV0.weeks[0] !== W0) throw new Error(`restOfSeason valued weeks ${rosV0.weeks.join(",")}, expected ${weeks.join(",")}`);
  const wants = new Set(opts.valuations);
  tables.set("V0", rosV0.players);
  let hazardTable: ValueTable | undefined;
  if (hazard) {
    // The live planner (v1.4) keeps the hazard out of the expectation and puts it in `simPPlay`; the study's V1 is
    // the hazard *as* the expectation, so the table is rebuilt with pPlay = simPPlay and weekly = mean × pPlay.
    const inputV1 = planInputAt(data, season, W0, fit, asRosters(poolRoster));
    hazardTable = hazardAsExpectation(restOfSeason(inputV1).players);
  } else if (wants.has("V1") || wants.has("V3")) {
    notes.push("V1 and V3 skipped: the fit carries no persistence.hazard block (run the A-i study and pnpm model:fit first).");
    wants.delete("V1");
    wants.delete("V3");
  }
  if (hazardTable) tables.set("V1", hazardTable);
  const seedKey = `${season}|${fit.version}`;
  const cache = uniformCache();
  const shippedV2 = opts.v2Inputs === "shipped";
  if (wants.has("V2")) {
    tables.set("V2", shippedV2 ? rosV0.players : (hazardTable ?? rosV0.players));
    if (!hazardTable) notes.push("V2 ran on V0's inputs (no hazard block): the simulation alone, not V1's level.");
    else if (shippedV2) notes.push("V2 ran on V0's inputs (--v2 shipped): the simulation as wired live (v1.3), not V1's level.");
    simOf.set("V2", { valuation: "simulated", draws: opts.draws, seedKey, firstWeek: W0, cache });
  }
  // The depth study's candidates: the same draws (seedKey) as V2, different P(play) for the untagged in later weeks.
  const needHazard = (["V2h", "V2hn"] as ValuationName[]).filter((v) => wants.has(v));
  if (needHazard.length && !hazardTable) {
    notes.push(`${needHazard.join(", ")} skipped: the fit carries no persistence.hazard block.`);
    for (const v of needHazard) wants.delete(v);
  }
  if (wants.has("V2h") && hazardTable) {
    tables.set("V2h", hazardTable);
    simOf.set("V2h", { valuation: "simulated", draws: opts.draws, seedKey, firstWeek: W0, cache });
  }
  // The later-week rank study's candidates: V2h's inputs with each rule's rank behind the later weeks' mean; week W0,
  // P(play) and the draws (seedKey) are V2h's.
  for (const name of LATER_RANK_CANDIDATES) {
    if (!wants.has(name)) continue;
    if (!hazardTable) {
      notes.push(`${name} skipped: the fit carries no persistence.hazard block.`);
      wants.delete(name);
      continue;
    }
    const rule = LATER_RANK_RULE[name]!;
    if (rule !== "median4" && !s.ros.has(W0)) notes.push(`${season} w${W0} ${name}: no rest-of-season page; every player keeps the live rule.`);
    const input = { ...planInputAt(data, season, W0, fit, asRosters(poolRoster)), laterRank: laterRankAt(s, W0, rule) };
    const table = hazardAsExpectation(restOfSeason(input).players);
    // Only the later weeks' mean may move: week W0 and P(play) (= simPPlay) must be V2h's, player for player.
    for (const [id, v] of hazardTable) {
      const c = table.get(id);
      if (!c || c.weekly[0] !== v.weekly[0] || c.pPlay.some((x, i) => x !== v.pPlay[i])) throw new Error(`${name} ${season} w${W0}: ${id}'s week-${W0} value or P(play) differs from V2h's`);
    }
    tables.set(name, table);
    simOf.set(name, { valuation: "simulated", draws: opts.draws, seedKey, firstWeek: W0, cache });
  }
  if (wants.has("V2hn") && hazardTable) {
    const held = levelHeldTable(rosV0.players, hazardTable, poolRoster);
    tables.set("V2hn", held.table);
    simOf.set("V2hn", { valuation: "simulated", draws: opts.draws, seedKey, firstWeek: W0, cache });
    const f = Object.entries(held.factors).map(([pos, xs]) => `${pos} ${xs.slice(1).map((x) => x.toFixed(3)).join("/")}`).join("; ");
    notes.push(`${season} w${W0} V2hn level factors by position and later week: ${f}`);
  }
  let statusAtW0: Map<string, { reported: string; onIr: boolean; position: FantasyPosition }> | undefined;
  const statusMap = () => {
    if (!statusAtW0) {
      const fc = makeForecaster(inputV0);
      statusAtW0 = new Map(poolRoster.map((p) => [p.id, { reported: fc.forecastOne(p).status as string, onIr: IR_STATUS.test(p.status ?? ""), position: p.position }]));
    }
    return statusAtW0;
  };
  if (wants.has("V2l")) {
    const prev = data.seasons.get(season - 1);
    if (!prev) notes.push(`V2l skipped: no season ${season - 1} loaded for the last-season curve.`);
    else {
      const st = statusMap();
      tables.set("V2l", curveTable(rosV0.players, (id) => st.get(id) ?? { reported: "", onIr: false, position: "WR" }, lastSeasonCurve(prev), fitV0.playRates.start[""]!));
      simOf.set("V2l", { valuation: "simulated", draws: opts.draws, seedKey, firstWeek: W0, cache });
    }
  }
  if (wants.has("V3") && hazardTable) {
    tables.set("V3", hazardTable);
    simOf.set("V3", { valuation: "simulated", draws: opts.draws, seedKey, firstWeek: W0, cache, handcuffShare: opts.handcuffShare ?? 0.2 });
  }
  if (wants.has("A0")) {
    const prev = data.seasons.get(season - 1);
    const curve = prev ? lastSeasonCurve(prev) : { horizon: LAST_WEEK, byPosition: {} };
    const st = statusMap();
    tables.set("A0", atmflTable(rosV0.players, (id) => st.get(id) ?? { reported: "", onIr: false, position: "WR" }, curve, weeks));
    simOf.set("A0", { valuation: "simulated", draws: 200, seedKey: `${seedKey}|A0`, firstWeek: W0, cache, handcuffShare: 0.3 });
  }
  const valuations = VALUATIONS.filter((v) => wants.has(v) && tables.has(v));

  // The realized target: week-w forecasts (the live weekly rule) and actual points, for everyone in the pool.
  const expectedAt = new Map<number, Map<string, number>>();
  const actualAt = new Map<number, Map<string, number>>();
  for (const w of weeks) {
    const rosterW = pool.map((p) => toImported(p, reserveStatusAt(s, p.id, w)));
    const fc = makeForecaster(planInputAt(data, season, w, fitV0, asRosters(rosterW)));
    const exp = new Map<string, number>();
    const act = new Map<string, number>();
    for (const p of rosterW) {
      exp.set(p.id, fc.forecastOne(p).expected);
      const f = s.byWeek.get(w)?.get(p.id);
      act.set(p.id, f?.played ? scoreStatLine(rs, p.position, f.stats).total : 0);
    }
    expectedAt.set(w, exp);
    actualAt.set(w, act);
  }
  const tCache = new Map<string, { T: number; hindsight: number; weekly: number[] }>();
  const realized = (roster: readonly ImportedPlayer[]): { T: number; hindsight: number; weekly: number[] } => {
    const key = roster.map((p) => p.id).sort().join(",");
    const hit = tCache.get(key);
    if (hit) return hit;
    let T = 0;
    let hindsight = 0;
    const weekly: number[] = [];
    for (const w of weeks) {
      const exp = expectedAt.get(w)!;
      const act = actualAt.get(w)!;
      const chosen = bestLineup(compiled, roster.map((p) => ({ id: p.id, positions: p.positions, value: exp.get(p.id) ?? 0 })));
      let tw = 0;
      for (const id of chosen.starters) tw += act.get(id) ?? 0;
      T += tw;
      weekly.push(tw);
      hindsight += bestLineup(compiled, roster.map((p) => ({ id: p.id, positions: p.positions, value: act.get(p.id) ?? 0 }))).total;
    }
    const out = { T, hindsight, weekly };
    tCache.set(key, out);
    return out;
  };
  // D1: did a W0 starter miss a game his team played in week w (absence), or sit on a bye?
  const playedAt = (p: ImportedPlayer, w: number): "played" | "absent" | "bye" => {
    if (s.byWeek.get(w)?.get(p.id)?.played) return "played";
    const team = p.team ?? teamAt(s, data.seasons.get(season - 1), p.id, w);
    return team && s.teamGames.has(`${season}|${w}|${team}`) ? "absent" : "bye";
  };
  const vCache = new Map<string, number>();
  const value = (v: ValuationName, roster: readonly ImportedPlayer[]): number => {
    const key = `${v}|${roster.map((p) => p.id).sort().join(",")}`;
    const hit = vCache.get(key);
    if (hit !== undefined) return hit;
    const out = seasonValue(rs, tradePlayers(tables.get(v)!, roster, W), W, simOf.get(v) ?? {}).total;
    vCache.set(key, out);
    return out;
  };
  const predAll = (roster: readonly ImportedPlayer[]): Partial<Record<ValuationName, number>> => Object.fromEntries(valuations.map((v) => [v, value(v, roster)]));
  const diff = (a: Partial<Record<ValuationName, number>>, b: Partial<Record<ValuationName, number>>, div = 1): Partial<Record<ValuationName, number>> =>
    Object.fromEntries(valuations.map((v) => [v, (a[v]! - b[v]!) / div]));
  // V0's W0 lineup: what the decision sets are classified by.
  const w0Starters = (roster: readonly ImportedPlayer[]): Set<string> => {
    const t = tables.get("V0")!;
    return new Set(bestLineup(compiled, roster.map((p) => ({ id: p.id, positions: p.positions, value: t.get(p.id)?.weekly[0] ?? 0 }))).starters);
  };
  const hasLead = (id: string) => !!tables.get("V0")!.get(id)?.lead;

  const rosters: RosterSample[] = [];
  const swaps: SwapSample[] = [];
  const marginals: MarginalSample[] = [];
  const depth: DepthSample[] = [];
  const m6: M6Sample[] = [];
  const m6Deals = opts.m6Deals ?? 2;
  const simForM6 = valuations.find((v) => v === "V2" || v === "V3");
  // M6 runs on the candidates when the study names them (the hazard adds variance to more players), else on V2 / V3 as in A-ii.
  const m6On: ValuationName[] = opts.candidates?.length ? valuations.filter((v) => opts.candidates!.includes(v) && simOf.has(v)) : simForM6 ? [simForM6] : [];
  for (let d = 0; d < opts.deals; d++) {
    const league = dealLeague(`${season}|${W0}|${d}`, pool, statusOf);
    const rand = rng(`${season}|${W0}|${d}|decisions`);
    const base = league.map((r) => ({ pred: predAll(r), ...realized(r), starters: w0Starters(r) }));
    league.forEach((r, i) => rosters.push({ season, W0, deal: d, team: i, pred: base[i]!.pred, T: base[i]!.T, hindsight: base[i]!.hindsight }));

    // One-for-one swaps: depth (the incoming player sits on the receiving side's bench) and starter (he starts), both sides.
    const want = { depth: opts.swaps.depth, starter: opts.swaps.starter };
    const got = { depth: 0, starter: 0 };
    const seen = new Set<string>();
    const m6Pairs: Array<[ImportedPlayer[], ImportedPlayer[]]> = [];
    for (let attempt = 0; attempt < 4000 && (got.depth < want.depth || got.starter < want.starter); attempt++) {
      const a = Math.floor(rand() * TEAMS);
      let b = Math.floor(rand() * (TEAMS - 1));
      if (b >= a) b++;
      const A = league[a]!;
      const B = league[b]!;
      const skillA = A.filter((p) => SKILL.has(p.position));
      const skillB = B.filter((p) => SKILL.has(p.position));
      const pa = skillA[Math.floor(rand() * skillA.length)]!;
      const pb = skillB[Math.floor(rand() * skillB.length)]!;
      const key = `${a}:${pa.id}|${b}:${pb.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const A2 = [...A.filter((p) => p.id !== pa.id), pb];
      const B2 = [...B.filter((p) => p.id !== pb.id), pa];
      const inStartsA = w0Starters(A2).has(pb.id);
      const inStartsB = w0Starters(B2).has(pa.id);
      const kind: SwapKind | undefined = !inStartsA && !inStartsB ? "depth" : inStartsA && inStartsB ? "starter" : undefined;
      if (!kind || got[kind] >= want[kind]) continue;
      got[kind]++;
      const rb2 = hasLead(pa.id) || hasLead(pb.id);
      swaps.push({ season, W0, deal: d, kind, side: "A", rb2, pred: diff(predAll(A2), base[a]!.pred, W), realized: (realized(A2).T - base[a]!.T) / W });
      swaps.push({ season, W0, deal: d, kind, side: "B", rb2, pred: diff(predAll(B2), base[b]!.pred, W), realized: (realized(B2).T - base[b]!.T) / W });
      if (d < m6Deals && m6On.length) m6Pairs.push([A, A2]);
    }
    if (got.depth < want.depth || got.starter < want.starter) notes.push(`${season} w${W0} deal ${d}: only ${got.depth} depth and ${got.starter} starter swaps found.`);

    // Two-for-one: two of A's W0 bench players for one of B's W0 starters, valued as is (no free-agent fill).
    let two = 0;
    for (let attempt = 0; attempt < 2000 && two < opts.swaps.twoForOne; attempt++) {
      const a = Math.floor(rand() * TEAMS);
      let b = Math.floor(rand() * (TEAMS - 1));
      if (b >= a) b++;
      const A = league[a]!;
      const B = league[b]!;
      const benchA = A.filter((p) => SKILL.has(p.position) && !base[a]!.starters.has(p.id));
      const startB = B.filter((p) => SKILL.has(p.position) && base[b]!.starters.has(p.id));
      if (benchA.length < 2 || !startB.length) continue;
      const i = Math.floor(rand() * benchA.length);
      let j = Math.floor(rand() * (benchA.length - 1));
      if (j >= i) j++;
      const give = [benchA[i]!, benchA[j]!];
      const get = startB[Math.floor(rand() * startB.length)]!;
      const key = `2:${a}:${give.map((p) => p.id).sort().join("+")}|${b}:${get.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      two++;
      const A2 = [...A.filter((p) => p.id !== give[0]!.id && p.id !== give[1]!.id), get];
      const B2 = [...B.filter((p) => p.id !== get.id), ...give];
      const rb2 = hasLead(give[0]!.id) || hasLead(give[1]!.id) || hasLead(get.id);
      swaps.push({ season, W0, deal: d, kind: "two-for-one", side: "A", rb2, pred: diff(predAll(A2), base[a]!.pred, W), realized: (realized(A2).T - base[a]!.T) / W });
      swaps.push({ season, W0, deal: d, kind: "two-for-one", side: "B", rb2, pred: diff(predAll(B2), base[b]!.pred, W), realized: (realized(B2).T - base[b]!.T) / W });
    }

    // Marginal values (drop ordering) and depth value per roster.
    league.forEach((r, i) => {
      const players = r.filter((p) => SKILL.has(p.position)).map((p) => {
        const without = r.filter((x) => x.id !== p.id);
        return { id: p.id, position: p.position, pred: diff(base[i]!.pred, predAll(without)), realized: base[i]!.T - realized(without).T };
      });
      marginals.push({ season, W0, deal: d, team: i, players });
      const core = r.filter((p) => base[i]!.starters.has(p.id));
      const full = realized(r);
      const coreR = realized(core);
      const by = { absence: 0, bye: 0, forecast: 0, absenceWeeks: 0, weeks: weeks.length };
      weeks.forEach((w, k) => {
        const dw = full.weekly[k]! - coreR.weekly[k]!;
        const states = core.map((p) => playedAt(p, w));
        if (states.includes("absent")) {
          by.absence += dw;
          by.absenceWeeks++;
        } else if (states.includes("bye")) by.bye += dw;
        else by.forecast += dw;
      });
      depth.push({ season, W0, deal: d, team: i, pred: diff(base[i]!.pred, predAll(core)), realized: full.T - coreR.T, realizedBy: by });
    });

    // M6: the draw-count error of a one-for-one delta, on the simulated valuation's inputs.
    for (const m6v of m6Pairs.length ? m6On : []) {
      const table = tables.get(m6v)!;
      // The 200- and 500-draw valuations use their own streams (not the first draws of the 1,000-draw reference), so the
      // difference measures the error of an independent valuation at that draw count.
      const at = (roster: ImportedPlayer[], draws: number) => rosterValue(rs, tradePlayers(table, roster, W).map((p) => ({ id: p.id, positions: p.positions, status: p.status, meanIfPlays: p.sim!.meanIfPlays, pPlay: p.sim!.pPlay, lead: p.sim!.lead })), { weeks, draws, seedKey: draws === 1000 ? seedKey : `${seedKey}|m6-${draws}`, cache: draws === 1000 ? cache : undefined, handcuffShare: simOf.get(m6v)?.handcuffShare });
      for (const [A, A2] of m6Pairs) {
        const v = (draws: number) => ({ a: at(A, draws), b: at(A2, draws) });
        const r200 = v(200);
        const r500 = v(500);
        const r1000 = v(1000);
        m6.push({ season, W0, deal: d, weeks: W, d200: (r200.b.total - r200.a.total) / W, d500: (r500.b.total - r500.a.total) / W, d1000: (r1000.b.total - r1000.a.total) / W, se200: Math.sqrt(r200.a.se ** 2 + r200.b.se ** 2) / W, ...(opts.candidates?.length ? { valuation: m6v } : {}) });
      }
    }
    log(`  ${season} w${W0} deal ${d}: ${swaps.filter((x) => x.deal === d).length / 2} swaps, ${(Date.now() - t0) / 1000}s`);
  }
  return { season, W0, weeks, poolSize: pool.length, rosters, swaps, marginals, depth, m6, notes, seconds: (Date.now() - t0) / 1000 };
}

// ---------------------------------------------------------------------------------------------
// Metrics

export interface LevelMetric { n: number; bias: number; slope: number; meanPred: number; meanT: number; meanHindsight: number }
export interface SwapMetric { n: number; mae: number; signAgreement: number; spearman: number; meanPred: number; meanRealized: number }
export interface PayoffMetric {
  /** Realized gain per week summed over the discordant sides (accept side − reverse, reject side scored too). */
  payoff: number;
  acceptSide: number;
  rejectSide: number;
  discordant: number;
  n: number;
}
export interface DropMetric { n: number; spearman: number; dropRegret: number }
export interface DepthMetric { n: number; mae: number; meanPred: number; meanRealized: number; ratio: number }
export interface M6Metric { n: number; within025At200: number; within025At500: number; meanSe200: number; meanAbs200: number; meanAbs500: number }

export interface ValuationMetrics {
  M1: LevelMetric;
  M2: Record<"all" | SwapKind | "rb2", SwapMetric>;
  M4: DropMetric;
  M5: DepthMetric;
}

/** D1 (the depth study): where the realized depth value came from, as shares of its sum. */
export interface DepthSplitMetric { n: number; meanRealized: number; absence: number; bye: number; forecast: number; absenceWeekShare: number }

export interface MetricSet {
  valuations: Partial<Record<ValuationName, ValuationMetrics>>;
  /** M3: candidate vs previous step, keyed "V1|V0", "V2|V1", "V3|V2", "V2|V0", "A0|V0". */
  M3: Record<string, PayoffMetric>;
  /** M6 on the ladder's simulated valuation (A-ii), or on the first candidate when the samples are tagged. */
  M6?: M6Metric;
  /** M6 per candidate (the depth study). */
  M6by?: Partial<Record<ValuationName, M6Metric>>;
  M7?: DepthSplitMetric;
}

function mean(xs: number[]): number {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN;
}

function slope(x: number[], y: number[]): number {
  const mx = mean(x);
  const my = mean(y);
  let num = 0;
  let den = 0;
  for (let i = 0; i < x.length; i++) {
    num += (x[i]! - mx) * (y[i]! - my);
    den += (x[i]! - mx) ** 2;
  }
  return den ? num / den : NaN;
}

function verdict(perWeek: number): "accept" | "reject" | "consider" {
  return perWeek >= ACCEPT_AT ? "accept" : perWeek <= REJECT_AT ? "reject" : "consider";
}

export function computeMetrics(blocks: BlockResult[], valuations: ValuationName[]): MetricSet {
  const rosters = blocks.flatMap((b) => b.rosters);
  const swaps = blocks.flatMap((b) => b.swaps);
  const marginals = blocks.flatMap((b) => b.marginals);
  const depth = blocks.flatMap((b) => b.depth);
  const have = valuations.filter((v) => rosters.length && rosters.every((r) => r.pred[v] !== undefined));
  const out: MetricSet = { valuations: {}, M3: {} };
  const swapMetric = (rows: SwapSample[], v: ValuationName): SwapMetric => {
    const pred = rows.map((r) => r.pred[v]!);
    const real = rows.map((r) => r.realized);
    return {
      n: rows.length,
      mae: mean(rows.map((r, i) => Math.abs(pred[i]! - real[i]!))),
      signAgreement: mean(rows.map((r, i) => (Math.sign(pred[i]!) === Math.sign(real[i]!) ? 1 : 0))),
      spearman: rows.length >= 3 ? spearman(pred, real) : NaN,
      meanPred: mean(pred),
      meanRealized: mean(real),
    };
  };
  for (const v of have) {
    const pred = rosters.map((r) => r.pred[v]!);
    const T = rosters.map((r) => r.T);
    const M1: LevelMetric = { n: rosters.length, bias: mean(rosters.map((r, i) => (pred[i]! - T[i]!) / T[i]!)), slope: slope(pred, T), meanPred: mean(pred), meanT: mean(T), meanHindsight: mean(rosters.map((r) => r.hindsight)) };
    const M2: ValuationMetrics["M2"] = {
      all: swapMetric(swaps, v),
      depth: swapMetric(swaps.filter((s) => s.kind === "depth"), v),
      starter: swapMetric(swaps.filter((s) => s.kind === "starter"), v),
      "two-for-one": swapMetric(swaps.filter((s) => s.kind === "two-for-one"), v),
      rb2: swapMetric(swaps.filter((s) => s.rb2 && s.kind !== "two-for-one"), v),
    };
    const rhos: number[] = [];
    const regrets: number[] = [];
    for (const m of marginals) {
      if (m.players.length < 3) continue;
      const p = m.players.map((x) => x.pred[v]!);
      const r = m.players.map((x) => x.realized);
      rhos.push(spearman(p, r));
      let first = 0;
      for (let i = 1; i < p.length; i++) if (p[i]! < p[first]!) first = i;
      regrets.push(r[first]! - Math.min(...r));
    }
    const M4: DropMetric = { n: rhos.length, spearman: mean(rhos), dropRegret: mean(regrets) };
    const dp = depth.map((x) => x.pred[v]!);
    const dr = depth.map((x) => x.realized);
    const M5: DepthMetric = { n: depth.length, mae: mean(depth.map((x, i) => Math.abs(dp[i]! - dr[i]!))), meanPred: mean(dp), meanRealized: mean(dr), ratio: mean(dr) ? mean(dp) / mean(dr) : NaN };
    out.valuations[v] = { M1, M2, M4, M5 };
  }
  // Every ordered pair the ladder can reach (a step is judged against the last step that passed), each discordant
  // swap scored ONCE: +realized when the candidate rates the swap higher (accept over consider/reject, consider over
  // reject), −realized when lower. `acceptSide` holds the swaps the candidate rates higher, `rejectSide` the rest.
  const score = (v: ReturnType<typeof verdict>) => (v === "accept" ? 1 : v === "reject" ? -1 : 0);
  for (const cand of have) {
    for (const prev of have) {
      if (cand === prev) continue;
      let acceptSide = 0;
      let rejectSide = 0;
      let discordant = 0;
      for (const s of swaps) {
        const d = score(verdict(s.pred[cand]!)) - score(verdict(s.pred[prev]!));
        if (d === 0) continue;
        discordant++;
        if (d > 0) acceptSide += s.realized;
        else rejectSide -= s.realized;
      }
      out.M3[`${cand}|${prev}`] = { payoff: acceptSide + rejectSide, acceptSide, rejectSide, discordant, n: swaps.length };
    }
  }
  const m6 = blocks.flatMap((b) => b.m6);
  const m6Metric = (rows: M6Sample[]): M6Metric => ({
    n: rows.length,
    within025At200: mean(rows.map((x) => (Math.abs(x.d200 - x.d1000) <= 0.25 ? 1 : 0))),
    within025At500: mean(rows.map((x) => (Math.abs(x.d500 - x.d1000) <= 0.25 ? 1 : 0))),
    meanSe200: mean(rows.map((x) => x.se200)),
    meanAbs200: mean(rows.map((x) => Math.abs(x.d200 - x.d1000))),
    meanAbs500: mean(rows.map((x) => Math.abs(x.d500 - x.d1000))),
  });
  if (m6.length) {
    const tagged = [...new Set(m6.map((x) => x.valuation).filter((v): v is ValuationName => !!v))];
    if (tagged.length) {
      out.M6by = {};
      for (const v of VALUATIONS) if (tagged.includes(v)) out.M6by[v] = m6Metric(m6.filter((x) => x.valuation === v));
      out.M6 = out.M6by[VALUATIONS.find((v) => tagged.includes(v))!];
    } else out.M6 = m6Metric(m6);
  }
  const split = depth.filter((x) => x.realizedBy);
  if (split.length) {
    const sum = split.reduce((a, x) => ({ r: a.r + x.realized, absence: a.absence + x.realizedBy!.absence, bye: a.bye + x.realizedBy!.bye, forecast: a.forecast + x.realizedBy!.forecast, aw: a.aw + x.realizedBy!.absenceWeeks, w: a.w + x.realizedBy!.weeks }), { r: 0, absence: 0, bye: 0, forecast: 0, aw: 0, w: 0 });
    out.M7 = { n: split.length, meanRealized: sum.r / split.length, absence: sum.r ? sum.absence / sum.r : NaN, bye: sum.r ? sum.bye / sum.r : NaN, forecast: sum.r ? sum.forecast / sum.r : NaN, absenceWeekShare: sum.w ? sum.aw / sum.w : NaN };
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// The gate

export interface GateStep {
  step: ValuationName;
  against: ValuationName;
  G1: { pass: boolean; bySeason: Record<string, [number, number]> };
  G2: { pass: boolean; pooled: number; bySeason: Record<string, number> };
  G3: { pass: boolean; spearman: [number, number]; bias: [number, number]; biasRule: "pooled" | "per-season" | "none"; biasBySeason?: Record<string, [number, number]> };
  tie?: { applies: boolean; pass: boolean };
  pass: boolean;
  note?: string;
}

/**
 * `biasRule`: "pooled" = the candidate's pooled |level bias| ≤ the previous step's (the A-ii pre-registration);
 * "per-season" = its |bias| not worse in at least two of the three seasons (re-registered Oct 14, 2026 for the
 * V2-alone follow-up after the pooled clause was seen to reward cancellation between seasons).
 */
export interface GateMode {
  /** Judge each candidate against this valuation, independently (the depth study), instead of walking the ladder. */
  against: ValuationName;
  candidates?: ValuationName[];
}

export function evaluateGate(pooled: MetricSet, perSeason: Record<string, MetricSet>, valuations: ValuationName[], biasRule: "pooled" | "per-season" | "none" = "pooled", mode?: GateMode): GateStep[] {
  const steps: GateStep[] = [];
  let last: ValuationName | undefined = mode ? mode.against : valuations.includes("V0") ? "V0" : undefined;
  const order: ValuationName[] = mode ? (mode.candidates ?? CANDIDATES).filter((v) => v !== mode.against) : LADDER.slice(1);
  for (const step of order) {
    if (!valuations.includes(step) || !last || !pooled.valuations[step] || !pooled.valuations[last]) continue;
    const prev: ValuationName = last;
    const seasons = Object.keys(perSeason);
    const G1by: Record<string, [number, number]> = {};
    let g1 = true;
    for (const s of seasons) {
      const a = perSeason[s]!.valuations[step]?.M2.all.mae ?? NaN;
      const b = perSeason[s]!.valuations[prev]?.M2.all.mae ?? NaN;
      G1by[s] = [a, b];
      if (!(a < b)) g1 = false;
    }
    const key = `${step}|${last}`;
    const payoff = pooled.M3[key]?.payoff ?? NaN;
    const G2by: Record<string, number> = {};
    let negatives = 0;
    for (const s of seasons) {
      const p = perSeason[s]!.M3[key]?.payoff ?? NaN;
      G2by[s] = p;
      if (p < 0) negatives++;
    }
    const g2 = payoff >= 0 && negatives <= 1;
    const sp: [number, number] = [pooled.valuations[step]!.M4.spearman, pooled.valuations[last]!.M4.spearman];
    const bias: [number, number] = [Math.abs(pooled.valuations[step]!.M1.bias), Math.abs(pooled.valuations[last]!.M1.bias)];
    const biasBySeason: Record<string, [number, number]> = {};
    let notWorse = 0;
    for (const s of seasons) {
      const a = Math.abs(perSeason[s]!.valuations[step]?.M1.bias ?? NaN);
      const b = Math.abs(perSeason[s]!.valuations[prev]?.M1.bias ?? NaN);
      biasBySeason[s] = [a, b];
      if (a <= b) notWorse++;
    }
    const biasOk = biasRule === "none" ? true : biasRule === "pooled" ? bias[0] <= bias[1] : notWorse >= Math.min(2, seasons.length);
    const g3 = sp[0] >= sp[1] - 0.02 && biasOk;
    let pass = g1 && g2 && g3;
    let tie: GateStep["tie"];
    if (!g1) {
      const pooledMae = [pooled.valuations[step]!.M2.all.mae, pooled.valuations[last]!.M2.all.mae];
      const wash = Math.abs(pooledMae[0]! - pooledMae[1]!) <= 0.02 && Object.values(G1by).some(([a, b]) => a < b);
      const positives = Object.values(G2by).filter((p) => p > 0).length;
      const depthBetter = seasons.every((s) => {
        const a = perSeason[s]!.valuations[step]?.M5.mae ?? NaN;
        const b = perSeason[s]!.valuations[prev]?.M5.mae ?? NaN;
        return a <= 0.8 * b;
      });
      tie = { applies: wash, pass: wash && positives >= 2 && depthBetter };
      pass = tie.pass && g3;
    }
    const note = mode ? undefined : step === "V1" ? "V1 also needs A1 (the hazard's own gate, backtest:availability)." : step === "V3" ? "V3 also needs A10 and the share inside [0.15, 0.45]." : undefined;
    steps.push({ step, against: last, G1: { pass: g1, bySeason: G1by }, G2: { pass: g2, pooled: payoff, bySeason: G2by }, G3: { pass: g3, spearman: sp, bias, biasRule, biasBySeason }, tie, pass, note });
    if (mode) continue; // every candidate is judged against the same baseline
    if (pass) last = step;
    // Pre-registered: "If V1 fails, nothing ships." The later steps are still reported, but judged as study rows only.
    else if (step === "V1") last = undefined;
  }
  return steps;
}

/**
 * The depth study's selection rule, written before the run: among the candidates that pass, the lowest pooled
 * swap-gain MAE; within 0.01 of each other, the earlier in CANDIDATES (V2h before V2hn before V2l).
 */
export function selectCandidate(steps: GateStep[], pooled: MetricSet, order: ValuationName[] = CANDIDATES): ValuationName | undefined {
  const passed = steps.filter((g) => g.pass && pooled.valuations[g.step]).map((g) => g.step);
  if (!passed.length) return undefined;
  const mae = (v: ValuationName) => pooled.valuations[v]!.M2.all.mae;
  const best = Math.min(...passed.map(mae));
  return order.find((v) => passed.includes(v) && mae(v) <= best + 0.01) ?? passed[0];
}

// ---------------------------------------------------------------------------------------------
// The study

export interface RosterStudyReport {
  options: Omit<RosterStudyOptions, "log">;
  fitVersions: Record<string, string>;
  hazardPresent: boolean;
  valuations: ValuationName[];
  blocks: Array<Omit<BlockResult, "rosters" | "swaps" | "marginals" | "depth" | "m6"> & { samples: { rosters: number; swaps: number; marginals: number; depth: number; m6: number } }>;
  pooled: MetricSet;
  perSeason: Record<string, MetricSet>;
  gate: GateStep[];
  /** The depth study: the candidate the selection rule picks among those that pass (undefined = none passes). */
  selected?: ValuationName;
  timing: { seconds: number; oneValuation200Ms?: number };
  notes: string[];
}

/**
 * The consensus pages a block needs and the season lacks: W0−1 and W0 for the pool, and every week W0..LAST_WEEK, whose
 * forecasts make the realized target (`planInputAt` throws without the week's page). Audit BUG-078: only W0 and W0−1
 * were checked, so one missed scrape later in the season aborted the whole study instead of skipping the block.
 */
export function missingBlockPages(s: Pick<SeasonData, "ecr"> | undefined, W0: number): number[] {
  const out: number[] = [];
  for (let w = W0 - 1; w <= Math.max(W0, LAST_WEEK); w++) if (!s?.ecr.has(w)) out.push(w);
  return out;
}

export function runRosterStudy(data: Loaded, opts: RosterStudyOptions): RosterStudyReport & { raw: BlockResult[] } {
  const t0 = Date.now();
  const log = opts.log ?? (() => {});
  const blocks: BlockResult[] = [];
  const fitVersions: Record<string, string> = {};
  let hazardPresent = false;
  const notes: string[] = [];
  let oneValuation200Ms: number | undefined;
  for (const S of opts.testSeasons) {
    const train = [...data.seasons.keys()].filter((y) => y >= opts.trainFrom && y < S).sort();
    if (!train.length) throw new Error(`no training seasons before ${S} from ${opts.trainFrom}`);
    // The hazard and the handcuff share (study A-i) are fitted on the same training seasons; V3 takes the fitted RB share.
    const fit = fitForLive(data, train, S - 1, { hazard: opts.hazard ?? true });
    const fittedShare = fit.handcuff?.RB?.share;
    // Each test season's blocks use that season's own fitted share (the caller's value, when given, wins); `opts` is never mutated.
    const seasonOpts: RosterStudyOptions = { ...opts, handcuffShare: opts.handcuffShare ?? fittedShare, ...(opts.against ? { candidates: opts.candidates ?? CANDIDATES } : {}) };
    fitVersions[String(S)] = `${fit.version} (train ${train.join(",")}${fittedShare !== undefined ? `, RB handcuff share ${fittedShare.toFixed(3)}` : ""})`;
    if ((fit.persistence as { hazard?: unknown }).hazard) hazardPresent = true;
    log(`season ${S}: fit on ${train.join(",")}${(fit.persistence as { hazard?: unknown }).hazard ? " with hazard" : " (no hazard block)"}`);
    for (const W0 of opts.origins) {
      const missing = missingBlockPages(data.seasons.get(S), W0);
      if (missing.length) {
        notes.push(`${S} w${W0} skipped: no consensus page for week${missing.length > 1 ? "s" : ""} ${missing.join(", ")}.`);
        continue;
      }
      const b = runBlock(data, S, W0, fit, { ...seasonOpts, log });
      log(`block ${S} w${W0}: pool ${b.poolSize}, ${b.rosters.length} rosters, ${b.swaps.length} swap sides, ${b.seconds.toFixed(1)}s`);
      blocks.push(b);
      if (oneValuation200Ms === undefined && b.rosters.length) {
        // M6's run time: one 15-player valuation at 200 draws on this block's inputs.
        const s = data.seasons.get(S)!;
        const pool = studyPool(data, S, W0);
        const roster = dealLeague(`${S}|${W0}|0`, pool, (id) => reserveStatusAt(s, id, W0))[0]!;
        const table = restOfSeason(planInputAt(data, S, W0, fit, new Map([[1, roster]]))).players;
        const players = tradePlayers(table, roster, b.weeks.length).map((p) => ({ id: p.id, positions: p.positions, meanIfPlays: p.sim!.meanIfPlays, pPlay: p.sim!.pPlay }));
        const t1 = performance.now();
        for (let i = 0; i < 20; i++) rosterValue(data.ruleset, players, { weeks: b.weeks, draws: 200, seedKey: `timing|${i}` });
        oneValuation200Ms = (performance.now() - t1) / 20;
      }
    }
  }
  const valuations = VALUATIONS.filter((v) => blocks.length && blocks.every((b) => b.rosters.every((r) => r.pred[v] !== undefined)));
  const pooled = computeMetrics(blocks, valuations);
  const perSeason: Record<string, MetricSet> = {};
  for (const S of opts.testSeasons) {
    const mine = blocks.filter((b) => b.season === S);
    if (mine.length) perSeason[String(S)] = computeMetrics(mine, valuations);
  }
  const mode: GateMode | undefined = opts.against ? { against: opts.against, candidates: opts.candidates ?? CANDIDATES } : undefined;
  const gate = evaluateGate(pooled, perSeason, valuations, opts.biasRule ?? "pooled", mode);
  for (const b of blocks) notes.push(...b.notes.filter((n) => !notes.includes(n)));
  const { log: _l, ...options } = opts;
  return {
    options,
    fitVersions,
    hazardPresent,
    valuations,
    blocks: blocks.map(({ rosters, swaps, marginals, depth, m6, ...rest }) => ({ ...rest, samples: { rosters: rosters.length, swaps: swaps.length, marginals: marginals.length, depth: depth.length, m6: m6.length } })),
    pooled,
    perSeason,
    gate,
    ...(mode ? { selected: selectCandidate(gate, pooled, mode.candidates) } : {}),
    timing: { seconds: (Date.now() - t0) / 1000, oneValuation200Ms },
    notes,
    raw: blocks,
  };
}

// ---------------------------------------------------------------------------------------------
// Printing

const f2 = (x: number | undefined, d = 2, w = 7) => (x === undefined || !Number.isFinite(x) ? "-".padStart(w) : x.toFixed(d).padStart(w));

export function describeRosterStudy(r: RosterStudyReport): string {
  const lines: string[] = [];
  lines.push(`Roster-value study: seasons ${r.options.testSeasons.join(",")} × origins ${r.options.origins.join(",")}, ${r.options.deals} deals per block, ${r.options.draws} draws; ${r.blocks.length} blocks in ${r.timing.seconds.toFixed(0)}s`);
  lines.push(`Fits: ${Object.entries(r.fitVersions).map(([s, v]) => `${s}: ${v}`).join("; ")}; hazard block ${r.hazardPresent ? "present" : "absent"}`);
  const total = r.blocks.reduce((a, b) => ({ rosters: a.rosters + b.samples.rosters, swaps: a.swaps + b.samples.swaps, m6: a.m6 + b.samples.m6 }), { rosters: 0, swaps: 0, m6: 0 });
  lines.push(`Samples: ${total.rosters} rosters, ${total.swaps} swap sides, ${total.m6} M6 pairs`);
  const sets: Array<[string, MetricSet]> = [["pooled", r.pooled], ...Object.entries(r.perSeason)];
  for (const [name, m] of sets) {
    lines.push("");
    lines.push(`== ${name} ==`);
    lines.push(`${"valuation".padEnd(10)} ${"M1 bias".padStart(8)} ${"slope".padStart(7)} | M2 MAE all/depth/starter/2for1/rb2 | sign  rho | M4 rho  regret | M5 MAE  pred/real`);
    for (const v of r.valuations) {
      const x = m.valuations[v];
      if (!x) continue;
      lines.push(`${v.padEnd(10)} ${f2(x.M1.bias, 3, 8)} ${f2(x.M1.slope, 2)} | ${f2(x.M2.all.mae)} ${f2(x.M2.depth.mae)} ${f2(x.M2.starter.mae)} ${f2(x.M2["two-for-one"].mae)} ${f2(x.M2.rb2.mae)} | ${f2(x.M2.all.signAgreement, 2, 5)} ${f2(x.M2.all.spearman, 2, 5)} | ${f2(x.M4.spearman, 3)} ${f2(x.M4.dropRegret)} | ${f2(x.M5.mae)} ${f2(x.M5.ratio, 2)}`);
    }
    for (const [k, p] of Object.entries(m.M3)) lines.push(`  M3 ${k.padEnd(6)} payoff ${f2(p.payoff)} (accept side ${f2(p.acceptSide)}, reject side ${f2(p.rejectSide)}; ${p.discordant} discordant of ${p.n})`);
    const m6Line = (x: M6Metric, who: string) => `  M6${who} within 0.25/wk of 1,000 draws: 200 → ${(100 * x.within025At200).toFixed(0)}%, 500 → ${(100 * x.within025At500).toFixed(0)}% (mean |Δ| ${f2(x.meanAbs200, 3)} / ${f2(x.meanAbs500, 3)}, mean SE at 200 ${f2(x.meanSe200, 3)}; n=${x.n})`;
    if (m.M6by) for (const [v, x] of Object.entries(m.M6by)) lines.push(m6Line(x!, ` ${v}`));
    else if (m.M6) lines.push(m6Line(m.M6, ""));
    if (m.M7) lines.push(`  D1 realized depth ${f2(m.M7.meanRealized, 1)} per roster: ${(100 * m.M7.absence).toFixed(0)}% in weeks with a W0 starter absent (${(100 * m.M7.absenceWeekShare).toFixed(0)}% of roster-weeks), ${(100 * m.M7.bye).toFixed(0)}% bye weeks, ${(100 * m.M7.forecast).toFixed(0)}% on forecast alone`);
  }
  if (r.timing.oneValuation200Ms !== undefined) lines.push(`\nOne 15-player valuation at 200 draws: ${r.timing.oneValuation200Ms.toFixed(1)} ms`);
  lines.push("");
  lines.push(r.options.against ? `Gate (each candidate against ${r.options.against}; level clause: ${r.options.biasRule ?? "pooled"}):` : "Gate (each step against the last that passed):");
  lines.push(`${"step".padEnd(8)} ${"G1 swap MAE per season".padEnd(40)} ${"G2 payoff pooled/seasons".padEnd(34)} ${"G3 rho / |bias|".padEnd(30)} result`);
  for (const g of r.gate) {
    const g1 = Object.entries(g.G1.bySeason).map(([s, [a, b]]) => `${s}: ${f2(a, 2, 5)} vs ${f2(b, 2, 5)}`).join(", ");
    const g2 = `${f2(g.G2.pooled)} / ${Object.values(g.G2.bySeason).map((p) => f2(p, 1, 6)).join(" ")}`;
    const g3 = `${f2(g.G3.spearman[0], 3)} vs ${f2(g.G3.spearman[1], 3)} / ${f2(g.G3.bias[0], 3)} vs ${f2(g.G3.bias[1], 3)}${g.G3.biasRule === "per-season" ? ` (per season: ${Object.entries(g.G3.biasBySeason ?? {}).map(([s, [a, b]]) => `${s} ${a.toFixed(3)} vs ${b.toFixed(3)}`).join(", ")})` : ""}`;
    lines.push(`${`${g.step}>${g.against}`.padEnd(8)} ${(g1 + (g.G1.pass ? " ok" : " FAIL")).padEnd(40)} ${(g2 + (g.G2.pass ? " ok" : " FAIL")).padEnd(34)} ${(g3 + (g.G3.pass ? " ok" : " FAIL")).padEnd(30)} ${g.pass ? "SHIPS" : "does not ship"}${g.tie?.applies ? ` (tie rule ${g.tie.pass ? "passed" : "failed"})` : ""}${g.note ? ` — ${g.note}` : ""}`);
  }
  if (!r.gate.length) lines.push("  (no ladder step could be judged: V0 and at least one of V1-V3 are needed)");
  if (r.options.against) lines.push(`Selected: ${r.selected ?? "none (no candidate passes; v1.3 stays)"}`);
  for (const n of r.notes) lines.push(`Note: ${n}`);
  return lines.join("\n");
}
