/**
 * Gwinnett's pitching plan in season (Kyle, Dec 16 2026, on the coordinator's list of six baseball builds: "lets do
 * all of them. take your time and build them correct"; item 3, "Plan pitching starts in season ... two-start weeks
 * and streaming arms"; docs/BASEBALL-PITCHING.md). Pure: MLB's schedule (announced probables, venues), the clubs'
 * batting by pitcher hand and the matchup file (`fixtures/models/mlb-matchups-<season>.json`, made by `fa-mlb
 * matchups` from the pre-registered study `mlb/studies/PREREG-pitching-matchups-v1.md`) in; out:
 * - each start's value: the pitcher's points per start (the day rates) plus, when the study adopted it, the context
 *   term (opponent's offense against his hand, park, home or away), with its parts;
 * - the starts to come: MLB's announced probables, then each club's rotation carried forward, each weighted by how
 *   often such a start happened in 2024-2026 (`rotation`);
 * - the week by day and by matchup period (the AAA league's are Mon/Tue, Wed/Thu, Fri, Sat, Sun: CBA "Regular Season
 *   Schedule"): who fills the SP and RP slots, the starts left on the bench, the SP slots left empty;
 * - each pitcher's worth to Gwinnett's slots (slot-aware): what a free agent adds over the rest of the season, given
 *   the one or two SP slots and four RP slots a day, the six starters FODS allows on the 26-man and who he would
 *   replace. The pickups (`@fa/planner/mlb-pickups`) value pitchers with it.
 * Nothing here is a move: a pickup is still an `fa_bid` row for Kyle's Approve, the lineup still saves itself.
 */
import { type BatCounts, type BatCountKey, BAT_COUNT_KEYS, type MlbGame, ZERO_COUNTS, addCounts } from "@fa/ingest";
import { z } from "zod";
import { ISO_DAY, checkedFile } from "./file-check";
import { type DayRate, FALLBACK_RATES } from "./lineup";

/* ------------------------------------------------------------------------------------------- the matchup file */

export type Hand = "L" | "R";

export interface MatchupModel {
  /** The arm the study adopted: "M2" (opponent, park, home), "M1" (park, home) or "none". */
  arm: "M1" | "M2" | "none";
  /** Points per unit of each centered feature (`park_woba`, `park_k`, `home_c`, `opp_woba`, `opp_k`). */
  coefficients: Record<string, number>;
  constants: {
    wobaWeights: Record<"ubb" | "hbp" | "b1" | "b2" | "b3" | "hr", number>;
    priorSeasonWeight: number;
    kTeam: { woba: number; k: number };
    kHand: number;
    kPark: number;
    parkSeasons: number;
    homeCenter: number;
  };
  fit?: Record<string, unknown>;
}

export interface MatchupFile {
  version: string;
  season: number;
  madeAt: string;
  source: string;
  model: MatchupModel;
  /** The season the teams' counts are from (the one before `season`). */
  priorSeason: number;
  /** The order of every counts array. */
  counts: readonly string[];
  /** Each club's batting last season (MLB team id → A all, L vs left-handers, R vs right-handers). */
  teams: Record<string, Partial<Record<"A" | Hand, number[]>>>;
  league: Partial<Record<"A" | Hand, number[]>>;
  /** Park factors by MLB venue id (the feature, pf - 1), and the plate appearances behind them. */
  parks: Record<string, { woba: number; k: number; pa: number; home?: number }>;
  /** Pitchers' throwing hands (MLBAM ids). */
  hands: Record<Hand, number[]>;
  /** How often a start happened: an announced probable, and a projected one by days ahead (1 = today). */
  rotation: { probableHit: number; daysAhead: Record<string, number> };
}

const COUNTS_BY_HAND = z.object({ A: z.array(z.number()).optional(), L: z.array(z.number()).optional(), R: z.array(z.number()).optional() });
const MATCHUP_FILE_SHAPE = z.object({
  version: z.string().min(1),
  season: z.number().int(),
  madeAt: z.string().regex(ISO_DAY),
  source: z.string(),
  model: z.object({
    arm: z.enum(["M1", "M2", "none"]),
    coefficients: z.record(z.string(), z.number()),
    constants: z.object({
      wobaWeights: z.object({ ubb: z.number(), hbp: z.number(), b1: z.number(), b2: z.number(), b3: z.number(), hr: z.number() }),
      priorSeasonWeight: z.number(),
      kTeam: z.object({ woba: z.number(), k: z.number() }),
      kHand: z.number(),
      kPark: z.number(),
      parkSeasons: z.number(),
      homeCenter: z.number(),
    }),
    fit: z.record(z.string(), z.unknown()).optional(),
  }),
  priorSeason: z.number().int(),
  counts: z.array(z.string()),
  teams: z.record(z.string(), COUNTS_BY_HAND),
  league: COUNTS_BY_HAND,
  parks: z.record(z.string(), z.object({ woba: z.number(), k: z.number(), pa: z.number(), home: z.number().optional() })),
  hands: z.object({ L: z.array(z.number()), R: z.array(z.number()) }),
  rotation: z.object({ probableHit: z.number(), daysAhead: z.record(z.string(), z.number()) }),
});

/** The matchup file checked against its shape (audit H-17); `what` names it in the error. */
export function parseMatchupFile(json: unknown, what = "the matchup file"): MatchupFile {
  return checkedFile<MatchupFile>(MATCHUP_FILE_SHAPE, json, what);
}

const toCounts = (arr: readonly number[] | undefined, order: readonly string[]): BatCounts => {
  const out = { ...ZERO_COUNTS };
  if (!arr) return out;
  order.forEach((k, i) => {
    if ((BAT_COUNT_KEYS as readonly string[]).includes(k)) out[k as BatCountKey] = arr[i] ?? 0;
  });
  return out;
};

/* ------------------------------------------------------------------------------------------- context features */

function wobaParts(c: BatCounts, w: MatchupModel["constants"]["wobaWeights"]): [number, number] {
  return [w.ubb * c.ubb + w.hbp * c.hbp + w.b1 * c.b1 + w.b2 * c.b2 + w.b3 * c.b3 + w.hr * c.hr, c.pa - c.ibb - c.sh - c.ci];
}
const kParts = (c: BatCounts): [number, number] => [c.k, c.pa];
const div = (a: number, b: number) => (b > 0 ? a / b : 0);

export interface OffenseFeatures {
  opp_woba: number;
  opp_k: number;
}

/**
 * The opponent features of the study (studies/PREREG-pitching-matchups-v1.md): this season's counts plus 0.3 of last
 * season's, the club's rate over the league's shrunk toward 1 (1,500 PA for wOBA, 800 for K), the hand split shrunk
 * toward the club's own (600 PA); the feature is that relative rate less 1.
 */
export function offenseFeatures(
  model: MatchupModel,
  team: { cur: Record<"A" | Hand, BatCounts>; prior: Record<"A" | Hand, BatCounts> },
  league: { cur: Record<"A" | Hand, BatCounts>; prior: Record<"A" | Hand, BatCounts> },
  hand: Hand | undefined,
): OffenseFeatures {
  const c = model.constants;
  const w = c.priorSeasonWeight;
  const h = hand ?? "A";
  const out = { opp_woba: 0, opp_k: 0 };
  for (const [name, parts, kTeam] of [
    ["woba", (x: BatCounts) => wobaParts(x, c.wobaWeights), c.kTeam.woba],
    ["k", kParts, c.kTeam.k],
  ] as const) {
    const comb = (cur: BatCounts, prior: BatCounts): [number, number] => {
      const [cn, cd] = parts(cur);
      const [pn, pd] = parts(prior);
      return [cn + w * pn, cd + w * pd];
    };
    const [tn, td] = comb(team.cur.A, team.prior.A);
    const [hn, hd] = comb(team.cur[h], team.prior[h]);
    const [ln, ld] = comb(league.cur.A, league.prior.A);
    const [lhn, lhd] = comb(league.cur[h], league.prior[h]);
    const L = div(ln, ld);
    const Lh = div(lhn, lhd);
    const relAll = (td * div(div(tn, td), L) + kTeam) / (td + kTeam);
    const relH = (hd * div(div(hn, hd), Lh) + c.kHand * relAll) / (hd + c.kHand);
    out[`opp_${name}`] = relH - 1;
  }
  return out;
}

/** This season's batting by club and hand (MLB's team splits), or nothing before the first game. */
export type SeasonSplits = ReadonlyMap<number, { L: BatCounts; R: BatCounts }>;

export interface MatchupContext {
  file: MatchupFile;
  /** Opponent features by club and hand, computed once. */
  offense(teamId: number, hand: Hand | undefined): OffenseFeatures;
  park(venueId: number | undefined): { park_woba: number; park_k: number; pa: number };
  hand(mlbam: number | undefined): Hand | undefined;
}

/** The context for a day: last season's counts from the file, this season's from MLB's splits (empty in March). */
export function matchupContext(file: MatchupFile, current?: SeasonSplits): MatchupContext {
  const order = file.counts;
  const priorOf = (t: string): Record<"A" | Hand, BatCounts> => {
    const x = file.teams[t] ?? {};
    const L = toCounts(x.L, order);
    const R = toCounts(x.R, order);
    return { L, R, A: x.A ? toCounts(x.A, order) : addCounts(L, R) };
  };
  const curOf = (t: number): Record<"A" | Hand, BatCounts> => {
    const x = current?.get(t);
    const L = x?.L ?? { ...ZERO_COUNTS };
    const R = x?.R ?? { ...ZERO_COUNTS };
    return { L, R, A: addCounts(L, R) };
  };
  const leaguePrior: Record<"A" | Hand, BatCounts> = (() => {
    const L = toCounts(file.league.L, order);
    const R = toCounts(file.league.R, order);
    return { L, R, A: file.league.A ? toCounts(file.league.A, order) : addCounts(L, R) };
  })();
  const leagueCur: Record<"A" | Hand, BatCounts> = { L: { ...ZERO_COUNTS }, R: { ...ZERO_COUNTS }, A: { ...ZERO_COUNTS } };
  for (const [, v] of current ?? []) {
    leagueCur.L = addCounts(leagueCur.L, v.L);
    leagueCur.R = addCounts(leagueCur.R, v.R);
  }
  leagueCur.A = addCounts(leagueCur.L, leagueCur.R);
  const hands = new Map<number, Hand>();
  for (const h of ["L", "R"] as const) for (const id of file.hands[h] ?? []) hands.set(id, h);
  const cache = new Map<string, OffenseFeatures>();
  return {
    file,
    offense(teamId, hand) {
      const key = `${teamId}:${hand ?? "A"}`;
      let f = cache.get(key);
      if (!f) {
        f = offenseFeatures(file.model, { cur: curOf(teamId), prior: priorOf(String(teamId)) }, { cur: leagueCur, prior: leaguePrior }, hand);
        cache.set(key, f);
      }
      return f;
    },
    park(venueId) {
      const p = venueId !== undefined ? file.parks[String(venueId)] : undefined;
      return p ? { park_woba: p.woba, park_k: p.k, pa: p.pa } : { park_woba: 0, park_k: 0, pa: 0 };
    },
    hand(mlbam) {
      return mlbam !== undefined ? hands.get(mlbam) : undefined;
    },
  };
}

export interface StartContext {
  pitcher?: number;
  opponent: number;
  home: boolean;
  venueId?: number;
}

export interface ContextTerm {
  /** Points added to the pitcher's points per start (0 when the study adopted no context term). */
  adj: number;
  /** Each feature's share of it. */
  parts: Record<string, number>;
  features: Record<string, number>;
}

/** The adopted arm's context term for one start: Σ coefficient × feature (centered, as the study fit it). */
export function contextTerm(ctx: MatchupContext, s: StartContext): ContextTerm {
  const m = ctx.file.model;
  const park = ctx.park(s.venueId);
  const off = ctx.offense(s.opponent, ctx.hand(s.pitcher));
  const features: Record<string, number> = {
    park_woba: park.park_woba,
    park_k: park.park_k,
    home_c: (s.home ? 1 : 0) - m.constants.homeCenter,
    opp_woba: off.opp_woba,
    opp_k: off.opp_k,
  };
  if (m.arm === "none") return { adj: 0, parts: {}, features };
  const parts: Record<string, number> = {};
  let adj = 0;
  for (const [k, b] of Object.entries(m.coefficients)) {
    const v = (features[k] ?? 0) * b;
    parts[k] = Math.round(v * 100) / 100;
    adj += v;
  }
  return { adj: Math.round(adj * 100) / 100, parts, features };
}

/** "vs MIA" / "at COL", with the matchup's sign: the start's one line. */
export function matchupNote(term: ContextTerm, opponentAbbr: string, home: boolean): string {
  const where = `${home ? "vs" : "at"} ${opponentAbbr}`;
  if (!term.parts || !Object.keys(term.parts).length) return where;
  const a = term.adj;
  return Math.abs(a) < 0.25 ? `${where}, neutral matchup` : `${where}, matchup ${a > 0 ? "+" : ""}${a.toFixed(1)}`;
}

/* ------------------------------------------------------------------------------------------- the starts to come */

export interface ClubGame {
  gamePk: number;
  date: string;
  start: string;
  gameNumber: number;
  teamId: number;
  opponent: number;
  opponentAbbr: string;
  home: boolean;
  venueId?: number;
  probable?: number;
  probableName?: string;
  /** Played (final or under way), still to play, or off the schedule (postponed). */
  state: "played" | "scheduled" | "postponed";
}

/** Each club's regular-season games in order (one row per side). */
export function clubGames(games: readonly MlbGame[]): Map<number, ClubGame[]> {
  const out = new Map<number, ClubGame[]>();
  for (const g of games) {
    if (g.gameType !== "R") continue;
    const state = g.status === "postponed" ? "postponed" : g.status === "final" || g.status === "live" ? "played" : "scheduled";
    for (const [side, other, home] of [
      [g.away, g.home, false],
      [g.home, g.away, true],
    ] as const) {
      const list = out.get(side.teamId) ?? [];
      list.push({
        gamePk: g.gamePk,
        date: g.officialDate,
        start: g.start,
        gameNumber: g.gameNumber,
        teamId: side.teamId,
        opponent: other.teamId,
        opponentAbbr: other.abbr,
        home,
        ...(g.venueId ? { venueId: g.venueId } : {}),
        ...(side.probable ? { probable: side.probable.id, probableName: side.probable.name } : {}),
        state,
      });
      out.set(side.teamId, list);
    }
  }
  for (const list of out.values()) list.sort((a, b) => a.date.localeCompare(b.date) || a.gameNumber - b.gameNumber || a.start.localeCompare(b.start));
  return out;
}

export interface ProjectedStart {
  gamePk: number;
  date: string;
  teamId: number;
  opponent: number;
  opponentAbbr: string;
  home: boolean;
  venueId?: number;
  pitcher: number;
  pitcherName?: string;
  /** MLB announced him; else the rotation carried forward. */
  announced: boolean;
  /** The chance the start happens (the rotation file's rates). */
  prob: number;
  /** 1 = today. */
  daysAhead: number;
}

/** The rule of the study: the five most recent distinct starters of the last 15 games; a member with fewer than 4 days
 * since his last start is skipped for that game. */
export const ROTATION = { lookbackGames: 15, members: 5, minDaysBetween: 4 } as const;

export const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
export const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * Every club's starts from `today` for `horizonDays` days: MLB's announced probable where there is one, else the
 * rotation carried forward from the games already played (their probables are the record of who started) and the
 * announced ones. `out` are pitchers known to be out (MLB's injured list, a demotion): never projected.
 */
export function projectStarts(
  byClub: ReadonlyMap<number, readonly ClubGame[]>,
  today: string,
  opts: { horizonDays: number; rotation: MatchupFile["rotation"]; out?: ReadonlySet<number> },
): ProjectedStart[] {
  const out: ProjectedStart[] = [];
  const last = addDays(today, opts.horizonDays - 1);
  const rate = (days: number) => opts.rotation.daysAhead[String(days)] ?? opts.rotation.daysAhead[String(Math.max(...Object.keys(opts.rotation.daysAhead).map(Number)))] ?? 0.5;
  for (const [teamId, games] of byClub) {
    const past = games.filter((g) => g.date < today && g.state === "played" && g.probable !== undefined).slice(-ROTATION.lookbackGames);
    const lastStart = new Map<number, string>();
    for (const g of past) lastStart.set(g.probable!, g.date);
    let members = [...lastStart.entries()]
      .filter(([p]) => !opts.out?.has(p))
      .sort((a, b) => b[1].localeCompare(a[1]))
      .slice(0, ROTATION.members)
      .map(([p, d]) => ({ p, d }));
    const names = new Map(games.filter((g) => g.probable !== undefined).map((g) => [g.probable!, g.probableName]));
    for (const g of games) {
      if (g.date < today || g.date > last || g.state === "postponed") continue;
      if (g.state === "played" && g.date < today) continue;
      const daysAhead = daysBetween(today, g.date) + 1;
      let pitcher: number | undefined;
      let announced = false;
      if (g.probable !== undefined) {
        pitcher = g.probable;
        announced = true;
        const m = members.find((x) => x.p === pitcher);
        if (m) m.d = g.date;
        else {
          members.push({ p: pitcher, d: g.date });
          if (members.length > ROTATION.members) members = members.sort((a, b) => b.d.localeCompare(a.d)).slice(0, ROTATION.members);
        }
      } else {
        const queue = [...members].sort((a, b) => a.d.localeCompare(b.d));
        const pick = queue.find((x) => daysBetween(x.d, g.date) >= ROTATION.minDaysBetween);
        if (!pick) continue;
        pitcher = pick.p;
        pick.d = g.date;
      }
      if (opts.out?.has(pitcher) && !announced) continue;
      out.push({
        gamePk: g.gamePk,
        date: g.date,
        teamId,
        opponent: g.opponent,
        opponentAbbr: g.opponentAbbr,
        home: g.home,
        ...(g.venueId ? { venueId: g.venueId } : {}),
        pitcher,
        ...(names.get(pitcher) ? { pitcherName: names.get(pitcher) } : {}),
        announced,
        prob: announced ? opts.rotation.probableHit : rate(daysAhead),
        daysAhead,
      });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.teamId - b.teamId);
}

/* ------------------------------------------------------------------------------------------- the slots */

/** The AAA league's matchup periods (CBA "Regular Season Schedule"): two days Mon/Tue and Wed/Thu, then one a day. */
export function matchupPeriod(date: string): string {
  const wd = new Date(`${date}T12:00:00Z`).getUTCDay();
  return ["Sun", "Mon/Tue", "Mon/Tue", "Wed/Thu", "Wed/Thu", "Fri", "Sat"][wd]!;
}

/** The Monday that starts a date's week (Mon-Sun). */
export function weekOf(date: string): string {
  const wd = new Date(`${date}T12:00:00Z`).getUTCDay();
  return addDays(date, -((wd + 6) % 7));
}

export interface SlotPlayer {
  id: string;
  value: number;
  sp: boolean;
  rp: boolean;
  starting?: boolean;
}

/**
 * The best use of the pitcher slots: the set of players filling `spCap` SP slots and `rpCap` RP slots with the most
 * points. A set fits when its SP-only players ≤ spCap, RP-only ≤ rpCap and all ≤ spCap + rpCap (a transversal
 * matroid), so taking players by value, best first, whenever the set still fits, is exact. A start goes to an SP slot
 * when one is free, else to an RP slot when he has RP eligibility.
 */
export function fillPitcherSlots(players: readonly SlotPlayer[], spCap: number, rpCap: number): { total: number; sp: string[]; rp: string[]; bench: string[] } {
  const chosen: SlotPlayer[] = [];
  let spOnly = 0;
  let rpOnly = 0;
  for (const p of [...players].filter((x) => x.value > 0 && (x.sp || x.rp)).sort((a, b) => b.value - a.value || a.id.localeCompare(b.id))) {
    const so = p.sp && !p.rp ? 1 : 0;
    const ro = p.rp && !p.sp ? 1 : 0;
    if (spOnly + so > spCap || rpOnly + ro > rpCap || chosen.length + 1 > spCap + rpCap) continue;
    chosen.push(p);
    spOnly += so;
    rpOnly += ro;
  }
  const sp: string[] = [];
  const rp: string[] = [];
  for (const p of chosen) if (p.sp && !p.rp) sp.push(p.id);
  for (const p of chosen) if (p.rp && !p.sp) rp.push(p.id);
  // Two-way eligible: starts into SP first, relievers into RP first.
  for (const p of chosen.filter((x) => x.sp && x.rp).sort((a, b) => Number(!!b.starting) - Number(!!a.starting))) {
    if (p.starting ? sp.length < spCap : rp.length >= rpCap) sp.push(p.id);
    else rp.push(p.id);
  }
  const used = new Set([...sp, ...rp]);
  return { total: Math.round(chosen.reduce((s, p) => s + p.value, 0) * 100) / 100, sp, rp, bench: players.filter((p) => p.value > 0 && !used.has(p.id)).map((p) => p.id) };
}

export interface PlanPitcher {
  /** FODS id. */
  id: string;
  name: string;
  mlbam?: number;
  /** The MLB club (team id) he pitches for. */
  club?: number;
  /** FODS's lineup options for him (SP, RP). */
  sp: boolean;
  rp: boolean;
  rate?: DayRate;
  /** Counted against the six starters on the 26-man (listed at SP, SP/RP too: the commissioner, Dec 29 2026). */
  countsAsSp?: boolean;
}

export interface DayStart {
  id: string;
  name: string;
  prob: number;
  announced: boolean;
  opponent: number;
  opponentAbbr: string;
  home: boolean;
  venueId?: number;
  base: number;
  adj: number;
  value: number;
  note: string;
  /** Where he goes when the start happens and every other projected start does too. */
  slot: "SP" | "RP" | "BENCH";
}

export interface PitchingDay {
  date: string;
  period: string;
  starts: DayStart[];
  /** Expected points of the pitcher slots, over which of the day's starts happen. */
  expected: number;
  /** Expected SP slots with no start, and expected starts left on the bench. */
  emptySp: number;
  benched: number;
}

const r2 = (x: number) => Math.round(x * 100) / 100;

/** Reliever's day: games × his share of them × points per appearance. */
function relieverDay(r: DayRate | undefined, games: number): number {
  return r?.rp ? games * r.rp.appRate * r.rp.perApp : 0;
}

interface DayInput {
  pitchers: readonly PlanPitcher[];
  /** Each pitcher's starts that day, keyed by FODS id. */
  starts: ReadonlyMap<string, Array<{ prob: number; value: number }>>;
  /** Games each club plays that day. */
  games: ReadonlyMap<number, number>;
  spCap: number;
  rpCap: number;
}

/** The expected points of a day's pitcher slots: every combination of the day's starts happening, weighted. */
export function expectedDay(input: DayInput): { expected: number; emptySp: number; benched: number } {
  const { pitchers, spCap, rpCap } = input;
  const uncertain: Array<{ id: string; prob: number; value: number }> = [];
  const base: SlotPlayer[] = [];
  for (const p of pitchers) {
    const st = input.starts.get(p.id) ?? [];
    const relief = relieverDay(p.rate, p.club !== undefined ? input.games.get(p.club) ?? 0 : 0);
    if (st.length) {
      // A starter's start: worth its value when it happens (the reliever line of a starter is not counted).
      for (const s of st) uncertain.push({ id: p.id, prob: s.prob, value: s.value });
    } else if (relief > 0) base.push({ id: p.id, value: relief, sp: p.sp, rp: p.rp });
  }
  const capped = uncertain.slice(0, 10);
  let expected = 0;
  let emptySp = 0;
  let benched = 0;
  const n = capped.length;
  for (let mask = 0; mask < 1 << n; mask++) {
    let pr = 1;
    const players = [...base];
    for (let i = 0; i < n; i++) {
      const u = capped[i]!;
      if (mask & (1 << i)) {
        pr *= u.prob;
        const p = pitchers.find((x) => x.id === u.id)!;
        players.push({ id: `${u.id}#${i}`, value: u.value, sp: p.sp, rp: p.rp, starting: true });
      } else pr *= 1 - u.prob;
    }
    if (pr === 0) continue;
    const fill = fillPitcherSlots(players, spCap, rpCap);
    expected += pr * fill.total;
    const startsInSp = fill.sp.filter((id) => id.includes("#")).length;
    emptySp += pr * Math.max(0, spCap - startsInSp);
    benched += pr * fill.bench.filter((id) => id.includes("#")).length;
  }
  return { expected: r2(expected), emptySp: r2(emptySp), benched: r2(benched) };
}

export interface PitchingWeekInput {
  today: string;
  horizonDays: number;
  pitchers: readonly PlanPitcher[];
  starts: readonly ProjectedStart[];
  /** Games by club and date (`clubGames`). */
  byClub: ReadonlyMap<number, readonly ClubGame[]>;
  ctx?: MatchupContext;
  spCap: number;
  rpCap: number;
}

export interface PitchingPeriod {
  label: string;
  dates: string[];
  expected: number;
  starts: number;
  emptySp: number;
  benched: number;
}

export interface PitchingWeek {
  today: string;
  days: PitchingDay[];
  periods: PitchingPeriod[];
  /** Each Gwinnett starter's starts in the window (two-start weeks show here). */
  starters: Array<{ id: string; name: string; starts: number; dates: string[]; notes: string[] }>;
  spCap: number;
  rpCap: number;
  /** "M2", "M1" or "none": whether the starts carry the context term. */
  arm: string;
  notes: string[];
}

/** A start's value for a pitcher with these rates: points per start plus the context term. */
export function startValue(rate: DayRate | undefined, ctx: MatchupContext | undefined, s: StartContext, opponentAbbr: string): { base: number; adj: number; value: number; note: string; term?: ContextTerm } {
  const base = rate?.sp?.perStart ?? 0;
  if (!ctx) return { base, adj: 0, value: base, note: `${s.home ? "vs" : "at"} ${opponentAbbr}` };
  const term = contextTerm(ctx, s);
  return { base, adj: term.adj, value: r2(Math.max(0, base + term.adj)), note: matchupNote(term, opponentAbbr, s.home), term };
}

/** Gwinnett's pitching week: each day's starts and slots, by matchup period, each starter's starts. */
export function planPitchingWeek(input: PitchingWeekInput): PitchingWeek {
  const { pitchers, ctx, spCap, rpCap } = input;
  const byMlbam = new Map(pitchers.filter((p) => p.mlbam !== undefined).map((p) => [p.mlbam!, p]));
  const days: PitchingDay[] = [];
  const startsOf = new Map<string, DayStart[]>();
  for (let i = 0; i < input.horizonDays; i++) {
    const date = addDays(input.today, i);
    const games = new Map<number, number>();
    for (const [club, list] of input.byClub) {
      const n = list.filter((g) => g.date === date && g.state !== "postponed").length;
      if (n) games.set(club, n);
    }
    const dayStarts: DayStart[] = [];
    const startMap = new Map<string, Array<{ prob: number; value: number }>>();
    for (const s of input.starts.filter((x) => x.date === date)) {
      const p = byMlbam.get(s.pitcher);
      if (!p || (!p.sp && !p.rp)) continue;
      if (p.rate && !p.rate.sp) {
        // A reliever by his rates whom MLB names as the starter (an opener, a spot start) is valued as the day's
        // lineup values him (lineup.ts, audit B-53): a start at the replacement starter's rate, never less than his
        // bullpen day, with no matchup term. Only a start MLB announced: a carried-forward rotation never makes a
        // reliever a starter.
        if (!s.announced) continue;
        const base = FALLBACK_RATES.sp.sp!.perStart;
        const value = r2(Math.max(base, relieverDay(p.rate, p.club !== undefined ? games.get(p.club) ?? 0 : 0)));
        const ds: DayStart = { id: p.id, name: p.name, prob: s.prob, announced: s.announced, opponent: s.opponent, opponentAbbr: s.opponentAbbr, home: s.home, ...(s.venueId ? { venueId: s.venueId } : {}), base, adj: r2(value - base), value, note: `${s.home ? "vs" : "at"} ${s.opponentAbbr} (rated a reliever: a replacement start)`, slot: "BENCH" };
        dayStarts.push(ds);
        startMap.set(p.id, [...(startMap.get(p.id) ?? []), { prob: s.prob, value }]);
        startsOf.set(p.id, [...(startsOf.get(p.id) ?? []), ds]);
        continue;
      }
      const v = startValue(p.rate, ctx, { pitcher: s.pitcher, opponent: s.opponent, home: s.home, ...(s.venueId ? { venueId: s.venueId } : {}) }, s.opponentAbbr);
      const ds: DayStart = { id: p.id, name: p.name, prob: s.prob, announced: s.announced, opponent: s.opponent, opponentAbbr: s.opponentAbbr, home: s.home, ...(s.venueId ? { venueId: s.venueId } : {}), base: v.base, adj: v.adj, value: v.value, note: v.note, slot: "BENCH" };
      dayStarts.push(ds);
      startMap.set(p.id, [...(startMap.get(p.id) ?? []), { prob: s.prob, value: v.value }]);
      startsOf.set(p.id, [...(startsOf.get(p.id) ?? []), ds]);
    }
    // Where each start goes when every projected start happens.
    const all: SlotPlayer[] = [];
    for (const p of pitchers) {
      const st = dayStarts.filter((d) => d.id === p.id);
      if (st.length) st.forEach((d, j) => all.push({ id: `${p.id}#${j}`, value: d.value, sp: p.sp, rp: p.rp, starting: true }));
      else {
        const relief = relieverDay(p.rate, p.club !== undefined ? games.get(p.club) ?? 0 : 0);
        if (relief > 0) all.push({ id: p.id, value: relief, sp: p.sp, rp: p.rp });
      }
    }
    const fill = fillPitcherSlots(all, spCap, rpCap);
    for (const ds of dayStarts) {
      const key = `${ds.id}#${dayStarts.filter((d) => d.id === ds.id).indexOf(ds)}`;
      ds.slot = fill.sp.includes(key) ? "SP" : fill.rp.includes(key) ? "RP" : "BENCH";
    }
    const e = expectedDay({ pitchers, starts: startMap, games, spCap, rpCap });
    days.push({ date, period: matchupPeriod(date), starts: dayStarts.sort((a, b) => b.value * b.prob - a.value * a.prob), ...e });
  }
  const byPeriod = new Map<string, PitchingPeriod>();
  for (const d of days) {
    const key = `${weekOf(d.date)}:${d.period}`;
    const p = byPeriod.get(key) ?? { label: d.period, dates: [], expected: 0, starts: 0, emptySp: 0, benched: 0 };
    byPeriod.set(key, p);
    p.dates.push(d.date);
    p.expected = r2(p.expected + d.expected);
    p.starts = r2(p.starts + d.starts.reduce((s, x) => s + x.prob, 0));
    p.emptySp = r2(p.emptySp + d.emptySp);
    p.benched = r2(p.benched + d.benched);
  }
  const periods = [...byPeriod.values()];
  const starters = pitchers
    .filter((p) => p.sp)
    .map((p) => {
      const st = startsOf.get(p.id) ?? [];
      return { id: p.id, name: p.name, starts: st.length, dates: [...new Set(days.flatMap((d) => d.starts.filter((x) => x.id === p.id).map(() => d.date)))], notes: st.map((s) => `${s.note}${s.announced ? "" : ` (projected, ${Math.round(s.prob * 100)}%)`}`) };
    })
    .sort((a, b) => b.starts - a.starts || a.name.localeCompare(b.name));
  const notes: string[] = [];
  if (spCap < 2) notes.push(`FODS's Lineup page allows ${spCap} SP a day, the CBA 2: the plan uses ${spCap} (a question for Justin).`);
  if (!ctx || ctx.file.model.arm === "none") notes.push("Starts are valued at each pitcher's own points per start: the study adopted no matchup term.");
  return { today: input.today, days, periods, starters, spCap, rpCap, arm: ctx?.file.model.arm ?? "none", notes };
}

/* ------------------------------------------------------------------------------------------- slot-aware worth */

/** Days in the AAA league's regular season (MLB's: Mar 24 - Sep 26 2027, 187 days) and an MLB club's games. */
export const SEASON_DAYS = 187;
export const CLUB_GAMES = 162;

/** A pitcher's typical day: the chance he starts (his starts over the season's days) and what a start or his relief day is worth. */
function typicalDay(p: PlanPitcher): { startProb: number; startValue: number; relief: number } {
  const r = p.rate;
  if (r?.sp && r.pts !== undefined && r.sp.perStart > 0 && p.sp) {
    const gs = r.pts / r.sp.perStart;
    return { startProb: Math.min(0.3, Math.max(0, gs / SEASON_DAYS)), startValue: r.sp.perStart, relief: 0 };
  }
  if (r?.rp) return { startProb: 0, startValue: 0, relief: (CLUB_GAMES / SEASON_DAYS) * r.rp.appRate * r.rp.perApp };
  return { startProb: 0, startValue: 0, relief: 0 };
}

/** The expected points of Gwinnett's pitcher slots on a typical day (each starter starting at his rate, independently). */
export function typicalDayPoints(pitchers: readonly PlanPitcher[], spCap: number, rpCap: number): number {
  const starts = new Map<string, Array<{ prob: number; value: number }>>();
  const games = new Map<number, number>();
  const ps: PlanPitcher[] = [];
  pitchers.forEach((p, i) => {
    const t = typicalDay(p);
    const club = 1000 + i;
    if (t.startProb > 0) starts.set(p.id, [{ prob: t.startProb, value: t.startValue }]);
    // The reliever's typical day as one game at his day value (appRate × perApp already per game).
    games.set(club, CLUB_GAMES / SEASON_DAYS);
    ps.push({ ...p, club });
  });
  return expectedDay({ pitchers: ps, starts, games, spCap, rpCap }).expected;
}

export interface PitcherGain {
  /** Rest-of-season points he adds to the slots. */
  gain: number;
  /** Who he replaces on the active roster (the move that makes room). */
  replaces?: { id: string; name: string; pts?: number };
  why: string;
}

/**
 * What a pitcher adds to Gwinnett's pitcher slots over the rest of the season: the typical day with him, less the
 * typical day as it is, times the days left. Room on the 26-man comes from the active pitcher whose loss costs least;
 * when he would be a seventh starter FODS counts (listed at SP alone), that pitcher must be one FODS counts too.
 */
export function slotAwareGain(
  roster: readonly PlanPitcher[],
  cand: PlanPitcher,
  opts: { spCap: number; rpCap: number; daysLeft: number; spMax?: number; activeFull?: boolean },
): PitcherGain {
  const spMax = opts.spMax ?? 6;
  const before = typicalDayPoints(roster, opts.spCap, opts.rpCap);
  const counted = roster.filter((p) => p.countsAsSp).length;
  const mustSwapSp = !!cand.countsAsSp && counted >= spMax;
  const needRoom = mustSwapSp || !!opts.activeFull;
  let best: { day: number; out?: PlanPitcher } = { day: needRoom ? -Infinity : typicalDayPoints([...roster, cand], opts.spCap, opts.rpCap) };
  if (needRoom) {
    for (const out of roster) {
      if (mustSwapSp && !out.countsAsSp) continue;
      const day = typicalDayPoints([...roster.filter((p) => p !== out), cand], opts.spCap, opts.rpCap);
      if (day > best.day) best = { day, out };
    }
  }
  if (!Number.isFinite(best.day)) return { gain: 0, why: "no room: every pitcher who could make room is worth more" };
  const gain = Math.round((best.day - before) * opts.daysLeft * 10) / 10;
  const role = cand.sp ? (cand.rp ? "SP/RP" : "SP") : "RP";
  const slots = `${opts.spCap} SP and ${opts.rpCap} RP slots a day`;
  return {
    gain,
    ...(best.out ? { replaces: { id: best.out.id, name: best.out.name, ...(best.out.rate?.pts !== undefined ? { pts: best.out.rate.pts } : {}) } } : {}),
    why: `${role}: ${gain >= 0 ? "+" : ""}${gain} pts to Gwinnett's ${slots} over the rest of the season`,
  };
}

/* ------------------------------------------------------------------------------------------- free-agent starters */

export interface StreamerCandidate {
  name: string;
  fodsId?: string;
  mlbam: number;
  rate: DayRate;
  /** FODS eligibility as the values file lists it (SP, RP). */
  sp: boolean;
  rp: boolean;
}

export interface StreamerIdea {
  name: string;
  fodsId?: string;
  mlbam: number;
  /** His starts from the first day he could pitch for Gwinnett (a bid wins after 48 hours, CBA "Free Agency"). */
  starts: Array<{ date: string; note: string; value: number; prob: number; announced: boolean }>;
  /** Points he adds to the pitcher slots over the plan's days from that first day (with the move that makes room). */
  weekGain: number;
  season: PitcherGain;
}

/**
 * The free-agent starters worth a look this week: their starts from `firstDay` (bid today, won after 48 hours, added
 * the next day at the latest), what they add to the week's slots and to the rest of the season. Ranked by the season's
 * gain, which is what a one-year deal buys; the week's starts say when he first helps.
 */
export function streamerIdeas(input: {
  week: PitchingWeekInput;
  candidates: readonly StreamerCandidate[];
  firstDay: string;
  daysLeft: number;
  spMax?: number;
  activeFull?: boolean;
  max?: number;
}): StreamerIdea[] {
  const { week } = input;
  const out: StreamerIdea[] = [];
  const base = planPitchingWeek(week);
  const baseFrom = base.days.filter((d) => d.date >= input.firstDay).reduce((s, d) => s + d.expected, 0);
  for (const c of input.candidates) {
    const mine = week.starts.filter((s) => s.pitcher === c.mlbam && s.date >= input.firstDay);
    const cand: PlanPitcher = { id: c.fodsId ?? `mlbam:${c.mlbam}`, name: c.name, mlbam: c.mlbam, sp: c.sp, rp: c.rp, rate: c.rate, countsAsSp: c.sp, ...(mine[0] ? { club: mine[0].teamId } : {}) };
    const season = slotAwareGain(week.pitchers, cand, { spCap: week.spCap, rpCap: week.rpCap, daysLeft: input.daysLeft, ...(input.spMax !== undefined ? { spMax: input.spMax } : {}), ...(input.activeFull !== undefined ? { activeFull: input.activeFull } : {}) });
    let weekGain = 0;
    if (mine.length) {
      const roster = season.replaces ? week.pitchers.filter((p) => p.id !== season.replaces!.id) : week.pitchers;
      const withHim = planPitchingWeek({ ...week, pitchers: [...roster, cand] });
      const from = withHim.days.filter((d) => d.date >= input.firstDay).reduce((s, d) => s + d.expected, 0);
      weekGain = Math.round((from - baseFrom) * 10) / 10;
    }
    const starts = mine.map((s) => {
      const v = startValue(c.rate, week.ctx, { pitcher: s.pitcher, opponent: s.opponent, home: s.home, ...(s.venueId ? { venueId: s.venueId } : {}) }, s.opponentAbbr);
      return { date: s.date, note: v.note, value: v.value, prob: s.prob, announced: s.announced };
    });
    out.push({ name: c.name, ...(c.fodsId ? { fodsId: c.fodsId } : {}), mlbam: c.mlbam, starts, weekGain, season });
  }
  return out.sort((a, b) => b.season.gain - a.season.gain || b.weekGain - a.weekGain).slice(0, input.max ?? 5);
}

/* ------------------------------------------------------------------------------------------- the push */

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const dow = (d: string) => DOW[new Date(`${d}T12:00:00Z`).getUTCDay()]!;

/** The Monday push: the week's starts by matchup period, the slots left empty or crowded, the best free-agent starter. */
export function pitchingWeekPushText(week: PitchingWeek, streamers: readonly StreamerIdea[] = [], team = "Gwinnett"): { title: string; body: string } {
  const starts = week.days.reduce((s, d) => s + d.starts.reduce((t, x) => t + x.prob, 0), 0);
  const empty = week.days.reduce((s, d) => s + d.emptySp, 0);
  const benched = week.days.reduce((s, d) => s + d.benched, 0);
  const n = Math.round(starts);
  const title = `${team} pitching week: about ${n} start${n === 1 ? "" : "s"} for ${week.days.length * week.spCap} SP slots`;
  const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
  const lines: string[] = [];
  for (const p of week.periods) {
    const ds = week.days.filter((d) => p.dates.includes(d.date));
    const names = ds.flatMap((d) => d.starts.map((s) => `${s.name.split(" ").slice(-1)[0]} ${dow(d.date)} ${s.note.split(",")[0]}${s.announced ? "" : "?"}`));
    lines.push(`${p.label} ${md(p.dates[0]!)}: ${names.length ? names.join("; ") : "no start"}`);
  }
  const two = week.starters.filter((s) => s.starts >= 2).map((s) => s.name);
  if (two.length) lines.push(`Two starts: ${two.join(", ")}`);
  lines.push(`SP slots empty: about ${Math.round(empty)}${benched >= 0.5 ? `; starts on the bench: about ${Math.round(benched)}` : ""}`);
  const best = streamers.find((s) => s.season.gain > 0);
  if (best) lines.push(`Free agent: ${best.name} ${best.season.gain > 0 ? `+${best.season.gain} pts for the season` : ""}${best.starts[0] ? `, first start ${dow(best.starts[0].date)} ${best.starts[0].note.split(",")[0]}` : ""}`);
  return { title, body: lines.slice(0, 10).join("\n") };
}
