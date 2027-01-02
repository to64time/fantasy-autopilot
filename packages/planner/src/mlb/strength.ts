/**
 * Team strength and farm value in the AAA league, from FODS's rosters and the baseball model's player values (the weekly
 * Gwinnett report, Kyle, Dec 11 2026: "all of them if you can"; docs/BASEBALL-REPORT.md).
 *
 * Strength is the model's own measure (`mlb/src/fa_mlb/league.py` `best_lineup`, the offseason planner's "lineup PAR"):
 * the league's 15 daily starters (C, 1B, 2B, SS, 3B, three OF and UT; six SP, the active roster's cap, and four RP),
 * each counted at his points above replacement (PAR) for the slot he fills, the slots filled by an exact assignment
 * (the Hungarian method), so a 1B/3B can cover third and let a better first baseman start. A player counts for a team in
 * a season while FODS shows a salary, team control (TC), arbitration (ARB…) or an unsigned minor-league deal for that
 * year. This copy matches the planner's 30 team totals of Dec 11 within 0.3 PAR (rounding in its tables).
 *
 * The values come from `fixtures/models/mlb-values-<season>.json` (`pnpm mlb:values`, built from the model's tables);
 * a player the file does not know counts as replacement (0). Nothing here reads a site: the rosters are the stored
 * reads of the GM desk (`baseball-league-rosters`, `baseball-desk-read`).
 */
import { z } from "zod";
import type { BaseballRosterPage, BaseballRosterPlayer } from "./desk";
import { ISO_DAY, checkedFile } from "./file-check";

export const MLB_VALUES_FILE = (season: number) => `fixtures/models/mlb-values-${season}.json`;

/** One player's values (FODS player id → this), as `tools/build-mlb-values.ts` writes them. */
export interface MlbValue {
  name: string;
  /** Lineup eligibility at the model's run (FODS positions, LF/CF/RF read as OF, UT for any hitter). */
  elig: string[];
  /** A hitter's projected points and games: his PAR at a slot is points − games × the slot's replacement rate. */
  hit?: [number, number];
  /** A two-way player's PAR, both halves, counted at UT (the table does not split them). */
  utPar?: number;
  /** A pitcher's projected PAR (per start for a starter, per appearance for a reliever). */
  pitchPar?: number;
  /** The model's 2027 value of his PAR, $M. */
  valueM?: number;
  /** The prospect board's value, $M, with the level and real club he played for. */
  prospect?: { valueM: number; level?: string; org?: string; age?: number };
}

export interface MlbValuesFile {
  season: number;
  /** When the model's tables were made, and what made them (shown in the report). */
  modelDate: string;
  model: string;
  sources: Record<string, string>;
  /** Replacement points per opportunity, by slot (game for a hitter, start for SP, appearance for RP). */
  replacement: Record<string, number>;
  /** Rostered players at the model's run, by FODS id. */
  players: Record<string, MlbValue>;
  /** Players on no roster at the run (free agents with PAR, prospects worth $1M+), by `playerNameKey`: a signing since. */
  freeAgents?: Record<string, MlbValue>;
  /** The first 8 characters of every FODS id rostered at the run: those players are never matched by name. */
  known?: string[];
  /**
   * The price of a point above replacement in each input's own run (audit BUG-023): the values summary's and the prospect
   * board's. The builder refuses inputs from two runs, so the two agree; kept so the file says which run it holds.
   */
  prices?: { values?: number; prospects?: number };
}

const MLB_VALUE_SHAPE = z.object({
  name: z.string(),
  elig: z.array(z.string()),
  hit: z.tuple([z.number(), z.number()]).optional(),
  utPar: z.number().optional(),
  pitchPar: z.number().optional(),
  valueM: z.number().optional(),
  prospect: z.object({ valueM: z.number(), level: z.string().optional(), org: z.string().optional(), age: z.number().optional() }).optional(),
});
const MLB_VALUES_SHAPE = z.object({
  season: z.number().int(),
  modelDate: z.string().regex(ISO_DAY),
  model: z.string(),
  sources: z.record(z.string(), z.string()),
  replacement: z.record(z.string(), z.number()),
  players: z.record(z.string(), MLB_VALUE_SHAPE),
  freeAgents: z.record(z.string(), MLB_VALUE_SHAPE).optional(),
  known: z.array(z.string()).optional(),
  prices: z.object({ values: z.number().positive().optional(), prospects: z.number().positive().optional() }).optional(),
});

/** The values file checked against its shape (audit H-17); `what` names it in the error. */
export function parseMlbValuesFile(json: unknown, what = "the player values file"): MlbValuesFile {
  return checkedFile<MlbValuesFile>(MLB_VALUES_SHAPE, json, what);
}

/** A name as a match key: lower case, accents and punctuation gone, Jr./Sr./II/III dropped. */
export function playerNameKey(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[.'’,-]/g, " ")
    .replace(/\b(jr|sr|ii|iii|iv)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** A pitcher the league counts in one role only. */
export interface PitcherRole {
  player: string;
  role: "SP" | "RP";
}

/**
 * The values with each named pitcher eligible for his one role: the commissioner (Justin), Slack DM to Kyle, Dec 29 2026,
 * answer 4: a pitcher is an SP or an RP, never both (Nick Martinez counts as an SP until he moves to a real-life bullpen).
 * FODS still lists such a pitcher as RP,SP and the values file keeps FODS's list, so a lineup could put him in either
 * slot; this holds him to his role. The list is the bid run's (`offseason-2027.json` `bidStrategy.pitcherRoles`), matched
 * by name as there. Only his slot changes: his PAR stays the model's.
 */
/**
 * The offseason plan's pitcher roles (`leagues/baseball/offseason-2027.json` `bidStrategy.pitcherRoles`), checked: each
 * names a player and SP or RP. A role that is neither throws (a broken list is never guessed at); none listed, none.
 */
export function parsePitcherRoles(offseason: unknown): PitcherRole[] {
  const r = pitcherRolesFile.safeParse(offseason);
  if (!r.success) throw new Error(`offseason plan: ${r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  return r.data.bidStrategy?.pitcherRoles ?? [];
}

const pitcherRolesFile = z.object({ bidStrategy: z.object({ pitcherRoles: z.array(z.object({ player: z.string().min(1), role: z.enum(["SP", "RP"]) })).optional() }).optional() });

export function withPitcherRoles(values: MlbValuesFile, roles: readonly PitcherRole[]): MlbValuesFile {
  if (!roles.length) return values;
  const byName = new Map(roles.map((r) => [playerNameKey(r.player), r.role]));
  const held = (book: Record<string, MlbValue>) =>
    Object.fromEntries(
      Object.entries(book).map(([k, v]) => {
        const role = byName.get(playerNameKey(v.name));
        return [k, role ? { ...v, elig: [...v.elig.filter((e) => e !== "SP" && e !== "RP"), role] } : v];
      }),
    );
  return { ...values, players: held(values.players), ...(values.freeAgents ? { freeAgents: held(values.freeAgents) } : {}) };
}

/**
 * A rostered player's values: by his FODS id, or, for a player no roster had at the model's run (signed since), by his
 * name among that run's free agents. Undefined: he counts as replacement.
 */
export function valueOf(values: MlbValuesFile, p: Pick<BaseballRosterPlayer, "id" | "name">, known?: ReadonlySet<string>): MlbValue | undefined {
  const byId = values.players[p.id];
  if (byId) return byId;
  if (!values.freeAgents || (known ?? new Set(values.known ?? [])).has(p.id.slice(0, 8))) return undefined;
  return values.freeAgents[playerNameKey(p.name)];
}

/**
 * The lineup the values count (audit H-10: tied by tests to `leagues/baseball/ruleset.v1.json`, to the Python model's
 * copy in `mlb/src/fa_mlb/league.py` and to the writer's slots). The hitters and relievers are the ruleset's daily
 * starters; the six starters are the season's count (the CBA's six on the 26-man, `lineups.json` `callUps.spMax`),
 * not the day's SP slots (2 in the ruleset, 1 in FODS's page footnote: a question for Justin). If he answers 1, a day
 * holds fewer starts than six starters make and the values overrate starters: a change here reruns the value files and
 * the bid list.
 */
export const HIT_SLOTS = ["C", "1B", "2B", "SS", "3B", "OF", "OF", "OF", "UT"] as const;
export const SP_SLOTS = 6;
export const RP_SLOTS = 4;

/** Maximum-weight assignment of rows to distinct columns (rows ≤ columns): the column of each row. O(n²m). */
export function hungarian(weight: readonly (readonly number[])[]): number[] {
  const n = weight.length;
  if (!n) return [];
  const m = weight[0]!.length;
  if (m < n) throw new Error("hungarian: more rows than columns");
  const u = new Array<number>(n + 1).fill(0);
  const v = new Array<number>(m + 1).fill(0);
  const p = new Array<number>(m + 1).fill(0);
  const way = new Array<number>(m + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array<number>(m + 1).fill(Infinity);
    const used = new Array<boolean>(m + 1).fill(false);
    for (;;) {
      used[j0] = true;
      const i0 = p[j0]!;
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= m; j++) {
        if (used[j]) continue;
        const cur = -weight[i0 - 1]![j - 1]! - u[i0]! - v[j]!;
        if (cur < minv[j]!) {
          minv[j] = cur;
          way[j] = j0;
        }
        if (minv[j]! < delta) {
          delta = minv[j]!;
          j1 = j;
        }
      }
      for (let j = 0; j <= m; j++) {
        if (used[j]) {
          u[p[j]!] = u[p[j]!]! + delta;
          v[j] = v[j]! - delta;
        } else minv[j] = minv[j]! - delta;
      }
      j0 = j1;
      if (p[j0] === 0) break;
    }
    for (;;) {
      const j1 = way[j0]!;
      p[j0] = p[j1]!;
      j0 = j1;
      if (j0 === 0) break;
    }
  }
  const out = new Array<number>(n).fill(-1);
  for (let j = 1; j <= m; j++) if (p[j]) out[p[j]! - 1] = j - 1;
  return out;
}

/** A hitter's PAR at a slot (0 where he is not eligible or below replacement). */
export function hitterPar(v: MlbValue, slot: string, replacement: Record<string, number>): number {
  const ok = v.elig.includes(slot) || (slot === "UT" && v.elig.includes("UT"));
  if (!ok) return 0;
  if (v.utPar !== undefined) return slot === "UT" ? v.utPar : 0;
  if (!v.hit) return 0;
  const [pts, g] = v.hit;
  return Math.max(0, pts - g * (replacement[slot] ?? 0));
}

/** The PAR at a player's best slot (the model's single number for him). */
export function bestPar(v: MlbValue, replacement: Record<string, number>): number {
  const hit = Math.max(0, ...HIT_SLOTS.map((s) => hitterPar(v, s, replacement)));
  return hit + (v.pitchPar ?? 0);
}

const fitsSp = (v: MlbValue) => v.elig.includes("SP");
const fitsRp = (v: MlbValue) => v.elig.includes("RP") || (!v.elig.includes("SP") && !v.elig.includes("RP"));

export interface LineupSpot {
  slot: string;
  id: string;
  name: string;
  par: number;
}

export interface Lineup {
  total: number;
  hit: number;
  pitch: number;
  starters: LineupSpot[];
}

/** The PAR-maximizing daily lineup from `players` (FODS id → value). */
export function bestLineup(players: ReadonlyArray<{ id: string; value: MlbValue }>, replacement: Record<string, number>): Lineup {
  const starters: LineupSpot[] = [];
  const hit = players.filter((p) => HIT_SLOTS.some((sl) => hitterPar(p.value, sl, replacement) > 0));
  if (hit.length) {
    const cols = [...hit, ...new Array<undefined>(Math.max(0, HIT_SLOTS.length - hit.length)).fill(undefined)];
    const w = HIT_SLOTS.map((sl) => cols.map((c) => (c ? hitterPar(c.value, sl, replacement) : 0)));
    hungarian(w).forEach((j, i) => {
      const c = cols[j];
      const sl = HIT_SLOTS[i]!;
      const par = c ? hitterPar(c.value, sl, replacement) : 0;
      if (c && par > 0) starters.push({ slot: sl, id: c.id, name: c.value.name, par });
    });
  }
  const pit = players.filter((p) => (p.value.pitchPar ?? 0) > 0);
  if (pit.length) {
    const slots = [...new Array<string>(SP_SLOTS).fill("SP"), ...new Array<string>(RP_SLOTS).fill("RP")];
    const fits = (v: MlbValue, sl: string) => (sl === "SP" ? fitsSp(v) : fitsRp(v));
    const cols = [...pit, ...new Array<undefined>(Math.max(0, slots.length - pit.length)).fill(undefined)];
    const w = slots.map((sl) => cols.map((c) => (c && fits(c.value, sl) ? c.value.pitchPar! : 0)));
    hungarian(w).forEach((j, i) => {
      const c = cols[j];
      const sl = slots[i]!;
      if (c && fits(c.value, sl)) starters.push({ slot: sl, id: c.id, name: c.value.name, par: c.value.pitchPar! });
    });
  }
  const sum = (f: (s: LineupSpot) => boolean) => starters.filter(f).reduce((s, x) => s + x.par, 0);
  const isPitch = (s: LineupSpot) => s.slot === "SP" || s.slot === "RP";
  return { total: sum(() => true), hit: sum((s) => !isPitch(s)), pitch: sum(isPitch), starters };
}

/**
 * Is a rostered player on the team in `season`? A salary, TC or ARB… for that year, or a minor leaguer with no contract
 * shown at all (the CBA's unsigned minor-league deal); UFA, a blank year or anything else means he is gone by then.
 */
export function onTeamIn(p: Pick<BaseballRosterPlayer, "contract" | "status">, season: number | string): boolean {
  const c = p.contract[String(season)];
  if (typeof c === "number") return true;
  if (typeof c === "string") return c === "TC" || c.startsWith("ARB");
  return Object.keys(p.contract).length === 0 && p.status === "minors";
}

export interface TeamStrength {
  team: string;
  teamId?: string;
  total: number;
  hit: number;
  pitch: number;
  rank: number;
  starters: LineupSpot[];
}

/** One team's lineup PAR in `season` (its players the values file knows; the rest count as replacement). */
export function teamStrength(roster: Pick<BaseballRosterPage, "team" | "teamId" | "players">, values: MlbValuesFile, season = values.season): Omit<TeamStrength, "rank"> {
  const known = new Set(values.known ?? []);
  const players = roster.players.flatMap((p) => {
    const value = onTeamIn(p, season) ? valueOf(values, p, known) : undefined;
    return value ? [{ id: p.id, value }] : [];
  });
  const lu = bestLineup(players, values.replacement);
  return { team: roster.team, ...(roster.teamId ? { teamId: roster.teamId } : {}), total: lu.total, hit: lu.hit, pitch: lu.pitch, starters: lu.starters };
}

/** Every team's strength, best first, ranked 1…n. */
export function leagueStrength(rosters: ReadonlyArray<Pick<BaseballRosterPage, "team" | "teamId" | "players">>, values: MlbValuesFile, season = values.season): TeamStrength[] {
  return rosters
    .map((r) => teamStrength(r, values, season))
    .sort((a, b) => b.total - a.total || a.team.localeCompare(b.team))
    .map((t, i) => ({ ...t, rank: i + 1 }));
}

export interface FarmProspect {
  id: string;
  name: string;
  valueM: number;
  level?: string;
  org?: string;
  age?: number;
}

export interface Farm {
  team: string;
  totalM: number;
  prospects: FarmProspect[];
  rank: number;
}

/**
 * Every team's farm: the prospect board's values of the players on its roster (the board's own count, Dec 11: Gwinnett
 * $113M, 40 prospects, 28th of 30), best first.
 */
export function leagueFarms(rosters: ReadonlyArray<Pick<BaseballRosterPage, "team" | "players">>, values: MlbValuesFile): Farm[] {
  const known = new Set(values.known ?? []);
  return rosters
    .map((r) => {
      const prospects = r.players
        .flatMap((p): FarmProspect[] => {
          const pr = valueOf(values, p, known)?.prospect;
          return pr && pr.valueM > 0 ? [{ id: p.id, name: p.name, valueM: pr.valueM, ...(pr.level ? { level: pr.level } : {}), ...(pr.org ? { org: pr.org } : {}), ...(pr.age !== undefined ? { age: pr.age } : {}) }] : [];
        })
        .sort((a, b) => b.valueM - a.valueM);
      return { team: r.team, totalM: prospects.reduce((s, p) => s + p.valueM, 0), prospects };
    })
    .sort((a, b) => b.totalM - a.totalM || a.team.localeCompare(b.team))
    .map((f, i) => ({ ...f, rank: i + 1 }));
}
