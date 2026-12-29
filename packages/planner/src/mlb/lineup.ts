/**
 * Gwinnett's daily lineup (Kyle, Dec 11 2026, his card "Lineups auto, pickups on Approve": "Each game day the best
 * lineup is saved on FODS by itself and the push lists what changed"; docs/BASEBALL-LINEUPS.md). Pure: given FODS's
 * Lineup page (structurally, as `@fa/connector-fods` baseball-lineup.ts parses it), MLB's schedule for the day (the
 * probable starters and the posted batting orders, `@fa/ingest` mlb/schedule.ts) and each player's day rates (from the
 * projection model's 2027 values, `dayRatesFromValues`), it returns the best legal lineup and what changed.
 *
 * The day's expected FODS points, per player:
 * - a hitter: points per start × the starts he gets today. A posted batting order decides it (in = a start, out = none);
 *   before it is posted, his share of his club's games (from his projected plate appearances);
 * - a starting pitcher: points per start when MLB lists him as a probable starter today, else nothing (a starter who
 *   does not pitch scores nothing; when his club has not named its starter yet, a fifth of a start);
 * - a reliever: points per appearance × his share of his club's games;
 * - nobody scores on a day his club does not play (or plays a game that was postponed);
 * - nobody scores while MLB has him on its injured list, in the minors or without a club (audit D-18: FODS's page shows
 *   its own IL only once Kyle approves the move), unless he is in today's posted order or a probable starter; a move MLB
 *   made today wins over where its roster read has him, which may lag it (`mlbAway`).
 * The lineup is `@fa/decisions` `optimizeLineup` (exact), over the slots FODS offers each player (its own eligibility)
 * and the smaller of FODS's footnote and the CBA for each slot's count (Dec 11 2026: SP 1 on FODS, 2 in the CBA:
 * asked of Justin). Rows past first pitch keep their slot; IL and minors rows, and a row at a slot the reader does not
 * know, are never moved (audit X-04), and one of them at a starting slot keeps that slot off the count left to fill
 * (audit BUG-039).
 */
import { optimizeLineup, type ValuedPlayer } from "@fa/decisions";
import { type MlbRosterEvent, type MlbWhere, mlbTeamId, type TeamDay } from "@fa/ingest";
import { BENCH, type Ruleset, type SlotAssignment } from "@fa/rules";
import { z } from "zod";
import { ISO_DAY, checkedFile } from "./file-check";

/** FODS's Lineup page, as `@fa/connector-fods` parses it (structural: the planner depends on no connector). */
export interface LineupPageRow {
  id: string;
  name: string;
  positions: string[];
  mlbTeam?: string;
  slot: string;
  options: string[];
  locked: boolean;
  il: boolean;
  minors: boolean;
  sent: boolean;
  /** Left as it is: the page shows a slot the reader does not know (audit X-04). */
  held?: string;
}
export interface LineupPage {
  teamId: string;
  date: string;
  rows: LineupPageRow[];
  caps: Record<string, number>;
}

export const BENCH_SLOT = "BENCH";
const RESERVE = new Set(["BENCH", "MINORS", "IL"]);
const PITCHER_SLOTS = new Set(["SP", "RP"]);

/** One player's day rates (FODS points). */
export interface DayRate {
  fodsId?: string;
  mlbam?: number;
  name: string;
  /** "H", "SP" or "RP" (the values file's role). */
  role?: string;
  /** The lineup slots the values file lists him at ("2B,DH,UT"), split. */
  eligible?: string[];
  /** Projected FODS points for the season. */
  pts?: number;
  /** Hitting: points per start, and the share of his club's games he starts. */
  hit?: { perStart: number; startRate: number };
  /** Starting: points per start. */
  sp?: { perStart: number };
  /** Relief: points per appearance, and the share of his club's games he pitches in. */
  rp?: { perApp: number; appRate: number };
  /**
   * The preseason rate the in-season blend starts from (`in-season.ts`, studies/PREREG-model-v5.md stage 5): batting
   * points per PA (a hitter) or core points per out (a pitcher: quality starts out), and the PA or outs in one unit of
   * his day rate (a start, an appearance). Only in a file made from values tables that carry it (Dec 23 2026 on).
   */
  pre?: { rate: number; unit: number };
}

/** The rates file (`leagues/baseball/day-rates-<season>.json`): compact rows, one per player. */
export interface DayRatesFile {
  version: string;
  season: number;
  /** Where the numbers came from (the values file and its date). */
  source: string;
  madeAt: string;
  columns: readonly string[];
  rows: ReadonlyArray<readonly (string | number | null)[]>;
}
export const DAY_RATE_COLUMNS = ["fodsId", "mlbam", "name", "role", "eligible", "pts", "hitPerStart", "startRate", "spPerStart", "rpPerApp", "appRate"] as const;
/** Columns a newer file adds and an older one lacks (read when present): the in-season blend's preseason rate. */
export const IN_SEASON_COLUMNS = ["preRate", "preUnit"] as const;

const DAY_RATES_SHAPE = z
  .object({
    version: z.string().min(1),
    season: z.number().int(),
    source: z.string(),
    madeAt: z.string().regex(ISO_DAY),
    columns: z.array(z.string()),
    rows: z.array(z.array(z.union([z.string(), z.number(), z.null()]))),
  })
  .refine((f) => DAY_RATE_COLUMNS.every((c) => f.columns.includes(c)), { message: `the columns must include ${DAY_RATE_COLUMNS.join(", ")}`, path: ["columns"] })
  .refine((f) => f.rows.every((r) => r.length === f.columns.length), { message: "every row has one value per column", path: ["rows"] });

/** The rates file checked against its shape (audit H-17); `what` names it in the error. */
export function parseDayRatesFile(json: unknown, what = "the day rates file"): DayRatesFile {
  return checkedFile<DayRatesFile>(DAY_RATES_SHAPE, json, what);
}

/** Plate appearances in a start (a regular's average, about 4.2: a lineup turns over 4-5 times). */
export const PA_PER_START = 4.2;
/** Innings in a relief appearance (about 1.0). */
export const RELIEF_IP_PER_APP = 1.0;
/** The club's games in a season. */
export const SEASON_GAMES = 162;
/** The chance an unannounced starter is today's (a five-man rotation). */
export const UNANNOUNCED_START_CHANCE = 0.2;

/** A row of the projection model's values file (values-<season>-rule-*.csv), the columns the rates use. */
export interface ValuesRow {
  name: string;
  role: string;
  slot?: string;
  eligible?: string;
  pts: string | number;
  pa?: string | number;
  ip?: string | number;
  gs?: string | number;
  mlbam_id?: string | number;
  fods_id?: string;
  /** The preseason rates (values tables from Dec 23 2026 on): batting points per PA, core points per out. */
  bat_per_pa?: string | number;
  core_per_out?: string | number;
  /** All points per PA / per out and outs per start, unrounded by the playing time (same tables). */
  pts_per_pa?: string | number;
  pts_per_out?: string | number;
  outs_per_start?: string | number;
}

const num = (x: unknown): number | undefined => {
  const v = typeof x === "number" ? x : typeof x === "string" && x.trim() !== "" ? Number(x) : NaN;
  return Number.isFinite(v) ? v : undefined;
};
const r2 = (x: number) => Math.round(x * 100) / 100;
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const r4 = (x: number) => Math.round(x * 10000) / 10000;

/**
 * One values row → day rates. A hitter: projected points over his projected starts (plate appearances / 4.2), starts
 * over 162 for the share. A starter: points over projected starts. A reliever: points over appearances (innings / 1.0),
 * appearances over 162. A row with no playing time gives nothing. A row with the unrounded rates (values tables from
 * Dec 23 2026 on) takes the per-start and per-appearance points from them: points per PA × 4.2, points per out × his
 * outs per start (so a starter projected for part of a start keeps a rate), points per out × 3 a relief inning.
 */
export function dayRateFromValues(row: ValuesRow): DayRate | undefined {
  const pts = num(row.pts);
  if (pts === undefined) return undefined;
  const role = (row.role ?? "").toUpperCase();
  const eligible = (row.eligible ?? "").split(",").map((x) => x.trim().toUpperCase()).filter(Boolean);
  const base = {
    name: row.name,
    ...(row.fods_id ? { fodsId: row.fods_id } : {}),
    ...(num(row.mlbam_id) ? { mlbam: num(row.mlbam_id)! } : {}),
    ...(eligible.length ? { eligible } : {}),
    pts: r2(pts),
  };
  // A two-way player (role TWP) counts as a hitter only (audit BUG-052, its recommended reading: FODS lists him at UT
  // and the lineup has one UT): his batting points per PA (`pts_per_pa`, his hitter line alone), never his pitching.
  if (role === "H" || role === "TWP") {
    const pa = Math.max(0, num(row.pa) ?? 0);
    const bat = num(row.bat_per_pa);
    const ppa = num(row.pts_per_pa);
    // A hitter the playing time leaves at 0 PA keeps his per-start rate when the table carries it (start rate 0): a
    // call-up in season then has a rate for the lineup and the in-season blend to work on.
    if (pa <= 0 && ppa === undefined) return undefined;
    const starts = pa / PA_PER_START;
    // Without the per-PA column a two-way player's points hold his pitching too: no rate rather than a wrong one.
    if (role === "TWP" && ppa === undefined) return undefined;
    return { ...base, role: "H", hit: { perStart: r2(ppa !== undefined ? ppa * PA_PER_START : pts / starts), startRate: r3(Math.min(1, starts / SEASON_GAMES)) }, ...(bat !== undefined ? { pre: { rate: r4(bat), unit: PA_PER_START } } : {}) };
  }
  const gs = num(row.gs) ?? 0;
  const ip = num(row.ip) ?? 0;
  const slot = (row.slot ?? "").toUpperCase();
  const core = num(row.core_per_out);
  const ppo = num(row.pts_per_out);
  const ops = num(row.outs_per_start);
  if (role === "SP" || slot === "SP") {
    if (ppo !== undefined && ops !== undefined && ops > 0) return { ...base, role: "SP", sp: { perStart: r2(ppo * ops) }, ...(core !== undefined ? { pre: { rate: r4(core), unit: r2(ops) } } : {}) };
    if (gs >= 1) return { ...base, role: "SP", sp: { perStart: r2(pts / gs) } };
  }
  // A reliever the playing time leaves at 0 innings keeps his rate when the table carries it (appearance rate 0).
  if ((role === "RP" || slot === "RP") && (ip > 0 || ppo !== undefined)) {
    const apps = ip / RELIEF_IP_PER_APP;
    const perApp = ppo !== undefined ? ppo * 3 * RELIEF_IP_PER_APP : pts / Math.max(1, apps);
    return { ...base, role: "RP", rp: { perApp: r2(perApp), appRate: r3(Math.min(0.6, Math.max(ip > 0 ? 1 : 0, apps) / SEASON_GAMES)) }, ...(core !== undefined ? { pre: { rate: r4(core), unit: 3 * RELIEF_IP_PER_APP } } : {}) };
  }
  return undefined;
}

export function dayRatesFile(rows: readonly ValuesRow[], meta: { version: string; season: number; source: string; madeAt: string }): DayRatesFile {
  const out: Array<(string | number | null)[]> = [];
  for (const row of rows) {
    const d = dayRateFromValues(row);
    if (!d || (!d.fodsId && !d.mlbam)) continue;
    out.push([d.fodsId ?? null, d.mlbam ?? null, d.name, d.role ?? null, d.eligible?.join(",") ?? null, d.pts ?? null, d.hit?.perStart ?? null, d.hit?.startRate ?? null, d.sp?.perStart ?? null, d.rp?.perApp ?? null, d.rp?.appRate ?? null, d.pre?.rate ?? null, d.pre?.unit ?? null]);
  }
  out.sort((a, b) => String(a[2]).localeCompare(String(b[2])));
  return { ...meta, columns: [...DAY_RATE_COLUMNS, ...IN_SEASON_COLUMNS], rows: out };
}

export interface DayRates {
  version: string;
  source: string;
  /** When the file was made (`pnpm baseball:rates`): checked against the player values' date (audit H-17). */
  madeAt?: string;
  byFods: Map<string, DayRate>;
  byMlbam: Map<number, DayRate>;
  /** By name (lowercase, accents off), only names held by one player: the last resort for a row the others miss. */
  byName: Map<string, DayRate>;
  /** Set once the in-season blend has moved the rates (`inSeasonRates`): its model and the season stats' day. */
  inSeason?: { model: string; asOf: string; changed: number };
}

export function nameKey(name: string): string {
  return name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();
}

export function readDayRates(file: DayRatesFile): DayRates {
  const col = (name: (typeof DAY_RATE_COLUMNS)[number]) => {
    const i = file.columns.indexOf(name);
    if (i < 0) throw new Error(`day rates: no ${name} column`);
    return i;
  };
  const [iF, iM, iN, iRole, iE, iP, iH, iS, iSp, iRp, iA] = DAY_RATE_COLUMNS.map(col);
  const [iPre, iUnit] = IN_SEASON_COLUMNS.map((c) => file.columns.indexOf(c));
  const byFods = new Map<string, DayRate>();
  const byMlbam = new Map<number, DayRate>();
  const names = new Map<string, DayRate[]>();
  for (const row of file.rows) {
    const f = row[iF!];
    const m = num(row[iM!]);
    const h = num(row[iH!]);
    const sr = num(row[iS!]);
    const sp = num(row[iSp!]);
    const rp = num(row[iRp!]);
    const ar = num(row[iA!]);
    const role = row[iRole!];
    const elig = row[iE!];
    const pts = num(row[iP!]);
    const pre = iPre! >= 0 ? num(row[iPre!]) : undefined;
    const unit = iUnit! >= 0 ? num(row[iUnit!]) : undefined;
    const d: DayRate = {
      name: String(row[iN!] ?? ""),
      ...(typeof role === "string" && role ? { role } : {}),
      ...(typeof elig === "string" && elig ? { eligible: elig.split(",") } : {}),
      ...(pts !== undefined ? { pts } : {}),
      ...(typeof f === "string" && f ? { fodsId: f } : {}),
      ...(m ? { mlbam: m } : {}),
      ...(h !== undefined && sr !== undefined ? { hit: { perStart: h, startRate: sr } } : {}),
      ...(sp !== undefined ? { sp: { perStart: sp } } : {}),
      ...(rp !== undefined && ar !== undefined ? { rp: { perApp: rp, appRate: ar } } : {}),
      ...(pre !== undefined && unit !== undefined ? { pre: { rate: pre, unit } } : {}),
    };
    if (d.fodsId) byFods.set(d.fodsId, d);
    if (d.mlbam) byMlbam.set(d.mlbam, d);
    const k = nameKey(d.name);
    names.set(k, [...(names.get(k) ?? []), d]);
  }
  const byName = new Map([...names].filter(([, v]) => v.length === 1).map(([k, v]) => [k, v[0]!]));
  return { version: file.version, source: file.source, madeAt: file.madeAt, byFods, byMlbam, byName };
}

/**
 * A player's day rates: by FODS id, else his MLBAM id, else a name only one player in the file holds (audit H-16: the
 * lineup, the IL moves and the call-ups all find a player this way; a name two players share is never a match).
 */
export function rateFor(rates: DayRates, p: { fodsId?: string; mlbam?: number; name?: string }): DayRate | undefined {
  return (p.fodsId ? rates.byFods.get(p.fodsId) : undefined) ?? (p.mlbam !== undefined ? rates.byMlbam.get(p.mlbam) : undefined) ?? (p.name ? rates.byName.get(nameKey(p.name)) : undefined);
}

/**
 * Rates for a player the values file does not have (a call-up, a pickup since): a replacement-level line, so a
 * projected regular is always preferred and he is never left out when he is all there is.
 */
export const FALLBACK_RATES: Readonly<Record<"hit" | "sp" | "rp", DayRate>> = {
  hit: { name: "", hit: { perStart: 2.4, startRate: 0.5 } },
  sp: { name: "", sp: { perStart: 8 } },
  rp: { name: "", rp: { perApp: 1.2, appRate: 0.35 } },
};

export interface PlayerDay {
  id: string;
  name: string;
  slot: string;
  value: number;
  /** One line on why: "probable starter", "not in the posted lineup", "off day". */
  why: string;
  /** No projection for him: fallback rates used. */
  fallback?: boolean;
}

function isHitterSlot(s: string) {
  return !RESERVE.has(s) && !PITCHER_SLOTS.has(s);
}

/** A start's context term for today (`@fa/planner/mlb-pitching` `contextTerm`, when the matchup study adopted one):
 * points added to his points per start, and the line the push shows ("vs MIA, matchup +1.2"). */
export type StartAdjust = (mlbam: number, day: TeamDay) => { adj: number; note: string } | undefined;

/** One player's expected FODS points today. */
export function projectPlayerDay(row: LineupPageRow, rate: DayRate | undefined, day: TeamDay | undefined, mlbam?: number, adjust?: StartAdjust): { value: number; why: string; fallback?: boolean } {
  const hits = row.options.some(isHitterSlot);
  const pitches = row.options.some((o) => PITCHER_SLOTS.has(o));
  const canStart = row.options.includes("SP");
  const fallback = !rate;
  const r: DayRate = rate ?? (hits ? FALLBACK_RATES.hit : canStart ? FALLBACK_RATES.sp : FALLBACK_RATES.rp);
  const tag = fallback ? { fallback: true } : {};
  if (!day || day.games === 0) return { value: 0, why: "off day", ...tag };
  const id = mlbam ?? r.mlbam;
  let value = 0;
  const whys: string[] = [];
  if (hits && r.hit) {
    const g = day.games;
    let starts: number;
    // On a doubleheader each game's posted order counts on its own (audit BUG-011: a hitter in game 1's order only used
    // to count two starts once both orders were posted): the games he is posted in, plus the unposted ones at his rate.
    const postedIn = id === undefined || !day.postedLineups ? undefined : day.postedLineups.filter((l) => l.has(id)).length;
    if (postedIn !== undefined && postedIn > 0) {
      starts = postedIn + (g - day.postedGames) * r.hit.startRate;
      whys.push(g === 1 ? "in the posted lineup" : postedIn < day.postedGames ? `doubleheader, in ${postedIn} of the ${day.postedGames} posted lineups` : "in the posted lineup (doubleheader)");
    } else if (postedIn === undefined && id !== undefined && day.lineup.has(id)) {
      starts = 1 + (g - day.postedGames > 0 ? (g - 1) * r.hit.startRate : g - 1);
      whys.push(g > 1 ? "in the posted lineup (doubleheader)" : "in the posted lineup");
    } else if (day.postedGames > 0 && id !== undefined) {
      starts = (g - day.postedGames) * r.hit.startRate;
      whys.push("not in the posted lineup");
    } else {
      starts = g * r.hit.startRate;
      whys.push(g > 1 ? "doubleheader, lineup not posted" : "lineup not posted");
    }
    value += starts * r.hit.perStart;
  }
  if (pitches) {
    const probableToday = id !== undefined && day.probables.includes(id);
    if (r.sp && canStart && probableToday) {
      const n = day.probables.filter((p) => p === id).length;
      const a = adjust?.(id!, day);
      value += n * Math.max(0, r.sp.perStart + (a?.adj ?? 0));
      whys.push(a ? `probable starter ${a.note}` : "probable starter");
    } else if (probableToday) {
      // MLB names him today's starter though his rating is a reliever's (an opener, a spot start), or FODS offers him
      // no SP slot: he is sure to pitch, so the day is a start at his own rate, else the replacement starter's, and
      // never less than his bullpen day (audit B-53: it used to be 0, and any reliever took his slot).
      const n = day.probables.filter((p) => p === id).length;
      const start = n * (r.sp?.perStart ?? FALLBACK_RATES.sp.sp!.perStart);
      const relief = r.rp ? day.games * r.rp.appRate * r.rp.perApp : 0;
      value += Math.max(start, relief);
      whys.push(r.sp ? "probable starter" : "probable starter (rated a reliever: a replacement start)");
    } else if (r.sp && canStart && day.probables.length < day.games) {
      value += UNANNOUNCED_START_CHANCE * r.sp.perStart;
      whys.push("starter not announced");
    } else if (r.rp) {
      value += day.games * r.rp.appRate * r.rp.perApp;
      whys.push("bullpen");
    } else if (r.sp && !r.rp) {
      whys.push("not starting today");
    }
  }
  return { value: Math.round(value * 100) / 100, why: whys.join(", ") || "no projection for today", ...tag };
}

export interface LineupChange {
  id: string;
  name: string;
  from: string;
  to: string;
}

export interface BaseballLineupPlan {
  date: string;
  /** The slot for every movable row (what the save sends: the page's other rows go as they are). */
  lineup: Array<{ id: string; slot: string }>;
  changes: LineupChange[];
  /** Expected FODS points of the starters, and of the page's lineup as it stands (both under today's projection). */
  total: number;
  current: number;
  players: PlayerDay[];
  /** Slot counts used: the smaller of FODS's footnote and the CBA. */
  caps: Record<string, number>;
  notes: string[];
}

/** A move MLB made today that takes a player out of its games, or brings him back. */
const OUT_TODAY = new Set<MlbRosterEvent["kind"]>(["il-placed", "il-transferred", "optioned", "dfa", "released"]);
const BACK_TODAY = new Set<MlbRosterEvent["kind"]>(["il-activated", "called-up"]);

/**
 * Why a player cannot score for his club today, from where MLB has him (audit D-18), or undefined when he can or it is
 * not known. In today's posted order or a probable starter: he plays, whatever the reads say. Else MLB's last move of
 * today decides (placed, optioned, designated or released: out; activated or called up: back); else the roster read
 * (its IL, the minors, no club: out).
 */
export function mlbAway(mlbam: number | undefined, date: string, day: TeamDay | undefined, levels?: ReadonlyMap<number, Pick<MlbWhere, "level" | "code">>, events?: readonly MlbRosterEvent[]): string | undefined {
  if (mlbam === undefined) return undefined;
  if (day && (day.lineup.has(mlbam) || day.probables.includes(mlbam))) return undefined;
  const today = (events ?? []).filter((e) => e.mlbam === mlbam && e.date === date && (OUT_TODAY.has(e.kind) || BACK_TODAY.has(e.kind))).at(-1);
  if (today) return BACK_TODAY.has(today.kind) ? undefined : today.kind === "optioned" ? "optioned to the minors today" : today.kind === "dfa" ? "designated for assignment today" : today.kind === "released" ? "released today" : `on MLB's ${today.days ? `${today.days}-day ` : ""}IL since today`;
  const where = levels?.get(mlbam);
  if (!where) return undefined;
  if (where.level === "il") return `on MLB's ${where.code?.match(/^D(\d+)$/)?.[1] ? `${where.code.slice(1)}-day ` : ""}IL`;
  if (where.level === "minors") return "in the minors (MLB)";
  if (where.level === "none") return "without an MLB club";
  return undefined;
}

export interface PlanLineupInput {
  page: LineupPage;
  ruleset: Ruleset;
  rates: DayRates;
  /** MLB's day by club id (`teamDays(playableGames(day))`); undefined clubs do not play. */
  clubs: ReadonlyMap<number, TeamDay>;
  /** MLBAM ids by FODS id, when known beyond the rates file (a crosswalk). */
  mlbamByFods?: ReadonlyMap<string, number>;
  /** Today's start values beyond points per start (the pitching plan's context term), when the study adopted one. */
  startAdjust?: StartAdjust;
  /** Where MLB has each player now (`@fa/ingest` `parseMlbPeople`, by MLBAM id), when read this run (audit D-18). */
  mlbLevels?: ReadonlyMap<number, Pick<MlbWhere, "level" | "code">>;
  /** MLB's roster moves read this run (`parseMlbRosterEvents`): today's win over `mlbLevels`. */
  mlbEvents?: readonly MlbRosterEvent[];
}

/** The best legal lineup for the day, what changed and why. */
export function planBaseballLineup(input: PlanLineupInput): BaseballLineupPlan {
  const { page, rates, clubs } = input;
  const players: PlayerDay[] = [];
  for (const row of page.rows) {
    const known = input.mlbamByFods?.get(row.id);
    const rate = rateFor(rates, { fodsId: row.id, ...(known !== undefined ? { mlbam: known } : {}), name: row.name });
    const mlbam = known ?? rate?.mlbam;
    const club = mlbTeamId(row.mlbTeam);
    const day = club !== undefined ? clubs.get(club) : undefined;
    const away = row.minors || row.il || row.held ? undefined : mlbAway(mlbam, page.date, day, input.mlbLevels, input.mlbEvents);
    const p =
      row.minors || row.il || row.held
        ? { value: 0, why: row.il ? "on the IL" : row.minors ? "in the minors" : row.held! }
        : away
          ? { value: 0, why: away, ...(rate ? {} : { fallback: true }) }
          : projectPlayerDay(row, rate, day, mlbam, input.startAdjust);
    players.push({ id: row.id, name: row.name, slot: row.slot, ...p });
  }
  return arrangeLineup(page, input.ruleset, players);
}

/**
 * The best lineup on a page as read now, by the values an approved plan gave each player (audit D-20: a lineup Kyle
 * approved hours after it was planned, with a player in it locked since). The same optimizer as `planBaseballLineup`,
 * on the page's locks, minors, IL and held rows as they are now; a player the approved plan did not value is worth 0.
 */
export function replanLineup(page: LineupPage, ruleset: Ruleset, approved: { values: Readonly<Record<string, number>>; whys?: Readonly<Record<string, string>> }): BaseballLineupPlan {
  const players: PlayerDay[] = page.rows.map((row) => {
    if (row.minors || row.il || row.held) return { id: row.id, name: row.name, slot: row.slot, value: 0, why: row.il ? "on the IL" : row.minors ? "in the minors" : row.held! };
    const value = approved.values[row.id];
    return { id: row.id, name: row.name, slot: row.slot, value: value ?? 0, why: value === undefined ? "not in the approved plan" : (approved.whys?.[row.id] ?? "as approved") };
  });
  return arrangeLineup(page, ruleset, players);
}

/** The exact optimizer over the page's movable rows by each player's value, with the plan's notes. */
function arrangeLineup(page: LineupPage, ruleset: Ruleset, players: PlayerDay[]): BaseballLineupPlan {
  const caps: Record<string, number> = { ...page.caps };
  for (const s of ruleset.roster.starters) caps[s.slot] = caps[s.slot] === undefined ? s.count : Math.min(caps[s.slot]!, s.count);
  const notes: string[] = [];
  for (const s of ruleset.roster.starters) {
    if (page.caps[s.slot] !== undefined && page.caps[s.slot] !== s.count) notes.push(`FODS's page allows ${page.caps[s.slot]} ${s.slot}, the CBA ${s.count}: the lineup uses ${caps[s.slot]} (a question for Justin).`);
  }

  const value = new Map(players.map((p) => [p.id, p.value]));
  const movable = page.rows.filter((r) => !r.minors && !r.il && !r.held && r.sent);
  // A row the plan may not move (an injury mark, a held slot, a select the form does not send) keeps the starting slot
  // it is in, so that slot has one place fewer to fill (audit BUG-039: the optimizer filled it again, and the save was
  // refused whole for one player too many there).
  const open: Record<string, number> = { ...caps };
  const kept = page.rows.filter((r) => !movable.includes(r) && open[r.slot] !== undefined && !RESERVE.has(r.slot));
  for (const r of kept) open[r.slot] = Math.max(0, open[r.slot]! - 1);
  if (kept.length) notes.push(`Kept where FODS has them (the lineup cannot move them): ${kept.map((r) => `${r.name} at ${r.slot} (${r.il ? "injured" : r.minors ? "in the minors" : "not in the form"})`).join(", ")}.`);
  const valued: ValuedPlayer[] = movable.map((row) => ({ id: row.id, positions: row.options.filter((o) => !RESERVE.has(o)), locked: row.locked, value: value.get(row.id) ?? 0 }));

  const starters = Object.entries(open)
    .filter(([slot, n]) => n > 0 && !RESERVE.has(slot))
    .map(([slot, count]) => ({ slot, count, eligible: [slot] }));
  const rs: Ruleset = { ...ruleset, roster: { ...ruleset.roster, starters, bench: movable.length, ir: { ...ruleset.roster.ir, count: 0 } } };
  // FODS's bench is "BENCH", the optimizer's `@fa/rules` BENCH.
  const toRules = (slot: string) => (slot === BENCH_SLOT ? BENCH : slot);
  const toFods = (slot: string) => (slot === BENCH ? BENCH_SLOT : slot);
  const previous: SlotAssignment[] = movable.map((r) => ({ playerId: r.id, slot: toRules(r.slot) }));
  const best = optimizeLineup(rs, valued, { previous });
  if (best.note) notes.push(best.note);

  const byId = new Map(page.rows.map((r) => [r.id, r]));
  const lineup = best.lineup.map((a) => ({ id: a.playerId, slot: toFods(a.slot) }));
  const changes: LineupChange[] = [];
  for (const a of lineup) {
    const row = byId.get(a.id)!;
    if (row.slot !== a.slot) changes.push({ id: a.id, name: row.name, from: row.slot, to: a.slot });
  }
  const sum = (ids: Iterable<string>) => Math.round([...ids].reduce((s, id) => s + (value.get(id) ?? 0), 0) * 10) / 10;
  const total = sum(lineup.filter((a) => a.slot !== BENCH_SLOT).map((a) => a.id));
  const current = sum(movable.filter((r) => !RESERVE.has(r.slot)).map((r) => r.id));

  // What the page would not let the plan touch (audit X-04: the reader fails closed), so a save that changes nothing
  // says why.
  const held = page.rows.filter((r) => r.held);
  if (held.length) notes.push(`Left as FODS has them (a slot the reader does not know): ${held.map((r) => `${r.name} (${r.slot})`).join(", ")}.`);
  if (page.rows.length && !movable.some((r) => !r.locked)) {
    const n = (f: (r: LineupPageRow) => boolean) => page.rows.filter(f).length;
    notes.push(`FODS's page shows no row the lineup can move (${n((r) => r.locked)} locked, ${n((r) => r.il)} injured, ${n((r) => r.minors)} in the minors, ${n((r) => !!r.held)} held, ${n((r) => !r.sent)} not in the form): nothing is changed.`);
  }
  const fallback = players.filter((p) => p.fallback && movable.some((r) => r.id === p.id));
  if (fallback.length) notes.push(`No projection for ${fallback.map((p) => p.name).join(", ")}: replacement-level rates used.`);
  const empty = Object.entries(open).filter(([slot, n]) => n > lineup.filter((a) => a.slot === slot).length);
  if (empty.length) notes.push(`Empty: ${empty.map(([slot, n]) => `${slot} (${n - lineup.filter((a) => a.slot === slot).length})`).join(", ")}.`);
  return { date: page.date, lineup, changes, total, current, players, caps, notes };
}

/** Where every row of the save goes: the plan's slots, the page's own slot for the rows it does not move. */
export function lineupToSave(page: LineupPage, plan: BaseballLineupPlan): Record<string, string> {
  const out: Record<string, string> = {};
  const planned = new Map(plan.lineup.map((a) => [a.id, a.slot]));
  for (const r of page.rows) out[r.id] = planned.get(r.id) ?? r.slot;
  return out;
}

/** The push after a save: what changed (at most 8 lines, the biggest starts first), the projected gain. */
export function lineupPushText(plan: BaseballLineupPlan, opts: { saved: boolean; teamName?: string } = { saved: true }): { title: string; body: string } {
  const team = opts.teamName ?? "Gwinnett";
  const gain = Math.round((plan.total - plan.current) * 10) / 10;
  const title = plan.changes.length ? `${team} lineup ${opts.saved ? "saved" : "ready"}: ${plan.changes.length} change${plan.changes.length === 1 ? "" : "s"}` : `${team} lineup: no changes`;
  const why = new Map(plan.players.map((p) => [p.id, p.why]));
  const value = new Map(plan.players.map((p) => [p.id, p.value]));
  // The biggest starts first.
  const ins = plan.changes.filter((c) => c.to !== BENCH_SLOT).sort((a, b) => (value.get(b.id) ?? 0) - (value.get(a.id) ?? 0));
  const outs = plan.changes.filter((c) => c.to === BENCH_SLOT);
  const lines = [
    ...ins.map((c) => `In ${c.to}: ${c.name} (${why.get(c.id)})`),
    ...outs.map((c) => `Out: ${c.name} (${why.get(c.id)})`),
  ];
  const shown = lines.slice(0, 8);
  if (lines.length > shown.length) shown.push(`and ${lines.length - shown.length} more`);
  shown.push(`Projected ${plan.total} pts${gain > 0 ? ` (+${gain})` : ""}`);
  return { title, body: shown.join("\n") };
}

export { battingPoints, blendRate, corePoints, inSeasonRates, type InSeasonModel, type YearToDate } from "./in-season";
