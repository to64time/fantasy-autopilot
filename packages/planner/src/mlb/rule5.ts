/**
 * Gwinnett's Rule V draft plan (Kyle, Jan 1 2027, his tap on the coordinator's card "Gwinnett Rule V draft plan":
 * "Shows who you could lose, who deserves a 40-man spot, and the best players to take from other teams. Protect and
 * pick calls stay yours."; docs/BASEBALL-RULE5.md; the rules in `leagues/baseball/rule5.json`). Pure: built each morning
 * in the NL East rival tracker's run from what the GM desk stored (Gwinnett's roster, FODS's Rule V eligible list and
 * room, the calendar; the 30 rosters on Sundays), the model's values, the bid and tender lists in force and the money
 * the deadline plan counted that morning. It moves nothing: Kyle protects and picks on FODS.
 *
 * The commissioner has posted no Rule V rules (Jan 1 2027: he will add the draft to AAA; don't protect yet), so each
 * rule the plan uses carries its status (`fods`, `commissioner`, `working` = MLB's rule until he posts his, `unknown`),
 * and the page shows which parts stand on a working reading. Each morning:
 * 1. Who is eligible: FODS's eligible list once the desk has read it; before, an R5 mark for this season or earlier on
 *    FODS's roster pages; neither, not known (said, never guessed).
 * 2. Who Gwinnett could lose: its minor leaguers off the 40-man who are eligible, each with the model's worth and how
 *    high he ranks among every eligible player in AAA (the risk another team takes him).
 * 3. Who deserves a 40-man spot: the ones worth protecting, against the 40-man spots left at Opening Day with the bid
 *    and tender lists in force, and the money each spot costs against Kyle's ceiling.
 * 4. The best players to take: other teams' eligible players by worth, with what each adds to Gwinnett's 2027 lineup
 *    (under MLB's rule a pick must stay on the 26-man all season) and whether he is likely still there at Gwinnett's pick.
 * 5. What changed: the list read for the first time, the protect list, the best picks, a rule Justin posted. One push.
 */
import { z } from "zod";
import { type BaseballCalendar, type BaseballDeskRead, type BaseballPageState, type BaseballRosterPage, type BaseballRosterPlayer, calendarDay, money } from "./desk";
import { type MlbValue, type MlbValuesFile, type PitcherRole, bestLineup, bestPar, onTeamIn, parsePitcherRoles, playerNameKey, valueOf, withPitcherRoles } from "./strength";
import { pacificDay } from "@fa/core";

export const BASEBALL_RULE5_KIND = "baseball-rule5";
/** The desk's windows (`desk.json`): the draft room and FODS's eligible list. */
export const RULE5_ROOM_WINDOW = "rule5";
export const RULE5_ELIGIBLE_WINDOW = "rule5-eligible";

const DAY = 86_400_000;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / DAY);
const longDay = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const m1 = (x: number) => `$${x.toFixed(1)}M`;
const ord = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th"}`;
const list = (xs: readonly string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/* ------------------------------------------------------------ the rules file ------------------------------------------------------------ */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const status = z.enum(["fods", "commissioner", "working", "unknown"]);
export type RuleStatus = z.infer<typeof status>;
const rule = <T extends z.ZodTypeAny>(value: T) => z.object({ label: z.string(), value, status, source: z.string(), text: z.string() });
const configSchema = z.object({
  season: z.number().int(),
  sources: z.record(z.string(), z.string()),
  dates: z.object({ lock: day, draft: day, source: z.string() }),
  protectOpen: z.object({ value: z.boolean(), status, source: z.string(), text: z.string() }),
  rules: z.object({
    eligible: rule(z.enum(["fods-list"])),
    /** "forty-man": a spot on the 40-man at the lock protects; `{ list: n }`: a protected list of n outside the 40-man. */
    protect: rule(z.union([z.literal("forty-man"), z.object({ list: z.number().int().nonnegative() })])),
    pickNeedsSpot: rule(z.boolean()),
    /** "active-all-season": a pick stays on the picking team's 26-man all season (MLB); "none": no such rule. */
    hold: rule(z.enum(["active-all-season", "none"])),
    spotCost: rule(z.number().nonnegative().nullable()),
    price: rule(z.number().nonnegative().nullable()),
    order: rule(z.object({ slot: z.number().int().positive(), teams: z.number().int().positive() })),
    rounds: rule(z.number().int().positive().nullable()),
  }),
  plannedAdds: z.array(z.object({ player: z.string(), why: z.string() })).default([]),
  settings: z.object({
    protectMinM: z.number().nonnegative(),
    considerMinM: z.number().nonnegative(),
    riskHigh: z.number().int().positive(),
    riskSome: z.number().int().positive(),
    keepOpen: z.number().int().nonnegative(),
    targets: z.number().int().positive(),
    /** Guess the other owners' protections from their open 40-man spots (the Sunday rosters' counts). */
    othersProtect: z.boolean().default(true),
  }),
});
export type Rule5Config = z.infer<typeof configSchema> & { myTeam: { id: string; name: string }; teams: Array<{ id: string; name: string }>; pitcherRoles?: PitcherRole[] };
export type Rule5RuleId = keyof Rule5Config["rules"];

/** The rules file with desk.json's teams and the offseason plan's pitcher roles (throws on a bad file: no plan from half a rule). */
export function parseRule5Config(raw: unknown, desk: unknown, offseason?: unknown): Rule5Config {
  const r = configSchema.safeParse(raw);
  if (!r.success) throw new Error(`rule5.json: ${r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  const d = (desk ?? {}) as { myTeam?: { id: string; name: string }; teams?: Array<{ id: string; name: string }> };
  if (!d.myTeam?.id || !d.myTeam.name) throw new Error("desk.json needs myTeam");
  for (const [id, x] of Object.entries(r.data.rules)) if (!r.data.sources[x.source]) throw new Error(`rule5.json: rule ${id} cites ${x.source}, which is not in sources`);
  if (!r.data.sources[r.data.protectOpen.source]) throw new Error(`rule5.json: protectOpen cites ${r.data.protectOpen.source}, which is not in sources`);
  if (r.data.settings.riskHigh > r.data.settings.riskSome) throw new Error("rule5.json: settings.riskHigh must not pass riskSome");
  const roles = offseason === undefined ? [] : parsePitcherRoles(offseason);
  return { ...r.data, myTeam: d.myTeam, teams: d.teams ?? [], ...(roles.length ? { pitcherRoles: roles } : {}) };
}

/* ------------------------------------------------------------ FODS's pages ------------------------------------------------------------ */

export interface EligibleEntry {
  name: string;
  playerId?: string;
  /** The fantasy team that holds him, when the row names one of the league's teams. */
  team?: string;
  /** FODS's "Rule V Year" column: the first draft year FODS counts him in (2022-2026 on Jan 2 2027). */
  year?: number;
  cells: Record<string, string>;
}

export interface EligibleList {
  /** The desk read the page and it says who is eligible (a table, or words that say no one is). */
  read: boolean;
  entries: EligibleEntry[];
  /** When it was not read, why. */
  why?: string;
}

const PLAYER_HEADER = /^(player|name|player name)$/i;
const TEAM_HEADER = /^(team|fantasy team|owner|roster|club|aaa team|current team)$/i;
const NONE_WORDS = /\bno (players|one|eligible)\b|\bnone\b|\bnobody\b/i;
const YEAR_HEADER = /^rule\s*(v|5)\s*year$|^year$/i;
/** FODS puts an "R5" badge after each name on the list (Jan 2 2027); the name is the rest. */
const BADGE = /\s+R5$/;

/**
 * FODS's Rule V Eligible list as the desk stored it (`baseballPageState`: its words and tables, the layout not known when
 * this was written): every table row that names a player, with the league team its row names (a cell holding one of
 * the league's team names, or a team column). A page with no table is read only when its words say no one is eligible.
 */
export function readEligibleList(state: BaseballPageState | undefined, teams: readonly string[]): EligibleList {
  if (!state) return { read: false, entries: [], why: "the desk has not read FODS's eligible list yet" };
  const teamNames = new Map(teams.map((t) => [t.toLowerCase(), t]));
  const entries: EligibleEntry[] = [];
  for (const t of state.tables) {
    const playerCol = t.headers.find((h) => PLAYER_HEADER.test(h.trim()));
    const teamCol = t.headers.find((h) => TEAM_HEADER.test(h.trim()));
    const yearCol = t.headers.find((h) => YEAR_HEADER.test(h.trim()));
    for (const row of t.rows) {
      const name = ((playerCol ? row.cells[playerCol] : undefined) ?? Object.values(row.cells)[0])?.trim().replace(BADGE, "");
      if (!name) continue;
      const byValue = Object.values(row.cells)
        .map((v) => teamNames.get(v.trim().toLowerCase()))
        .find(Boolean);
      // A team FODS renamed since desk.json was written (Scranton's RailRiders became the Highlanders in Dec 2026) keeps
      // the name FODS shows: it is still another team's player.
      const shown = teamCol ? (row.cells[teamCol] ?? "").trim() : "";
      const team = byValue ?? (shown ? (teamNames.get(shown.toLowerCase()) ?? shown) : undefined);
      const year = yearCol ? Number((row.cells[yearCol] ?? "").trim()) : NaN;
      entries.push({ name, ...(row.playerId ? { playerId: row.playerId } : {}), ...(team ? { team } : {}), ...(Number.isInteger(year) && year > 1900 ? { year } : {}), cells: row.cells });
    }
  }
  if (entries.length) return { read: true, entries };
  if (NONE_WORDS.test(state.text)) return { read: true, entries: [] };
  return { read: false, entries: [], why: `FODS's eligible list showed no table the plan could read ("${state.text.slice(0, 120)}")` };
}

/** The room's state in a few words (closed, open), from the desk's read of `/baseball/rule5-draft`. */
export function roomOf(state: BaseballPageState | undefined): { status: "closed" | "open" | "unknown"; text?: string } {
  if (!state) return { status: "unknown" };
  const t = state.text;
  if (/room is closed|is closed/i.test(t)) return { status: "closed", text: "The Rule V draft room is closed." };
  if (state.tables.length || /on the clock|your pick|make (a|your) (pick|selection)|room is open/i.test(t)) return { status: "open", text: t.slice(0, 160) };
  return { status: "unknown", text: t.slice(0, 160) };
}

/** The Rule V dates on FODS's calendar (the rows whose event names Rule V), else the file's. */
export function rule5Dates(config: Pick<Rule5Config, "dates" | "season">, calendars: readonly BaseballCalendar[] | undefined): { lock: string; draft: string; from: "fods" | "file" } {
  let lock: string | undefined;
  let draft: string | undefined;
  for (const c of calendars ?? []) {
    for (const d of c.dates) {
      if (!/rule\s*(v|5)\b/i.test(d.event)) continue;
      const iso = calendarDay(d.date, c.year);
      if (!iso) continue;
      if (/lock|40/i.test(d.event)) lock ??= iso;
      else if (/draft/i.test(d.event)) draft ??= iso;
    }
  }
  return lock || draft ? { lock: lock ?? draft!, draft: draft ?? lock!, from: "fods" } : { lock: config.dates.lock, draft: config.dates.draft, from: "file" };
}

/**
 * The first year FODS marks a player Rule V eligible: a contract year cell reading "R5" (FODS's roster pages since Dec 31
 * 2026), the earliest one.
 */
export function r5Year(p: Pick<BaseballRosterPlayer, "contract">): number | undefined {
  const ys = Object.entries(p.contract)
    .filter(([, c]) => typeof c === "string" && c.toUpperCase() === "R5")
    .map(([y]) => Number(y))
    .filter(Number.isFinite);
  return ys.length ? Math.min(...ys) : undefined;
}

/* ------------------------------------------------------------ the plan ------------------------------------------------------------ */

export type Eligibility = { status: "eligible" | "not-eligible" | "not-yet" | "unknown"; basis: "list" | "mark" | "none"; from?: number };

export interface Rule5Player {
  id: string;
  name: string;
  team: string;
  positions: string[];
  mlbTeam?: string;
  eligibility: Eligibility;
  /** The model's dynasty worth, $M: the larger of his value and his prospect board value. */
  worthM: number;
  /** His 2027 points above replacement at his best slot (the model's). */
  par: number;
  level?: string;
  age?: number;
  /** Among every eligible player in AAA, best worth first (eligible only). */
  rank?: number;
  /** Among the eligible players likely left exposed once the other owners protect (eligible only). */
  poolRank?: number;
  /** His owner would likely protect him: one of his team's best, within its open 40-man spots (a guess). */
  ownerProtects?: boolean;
  /** FODS's Rule V year for him, from the list. */
  since?: number;
}

export type ProtectCall = "protect" | "consider" | "leave" | "check";

export interface ExposedPlayer extends Rule5Player {
  risk?: "high" | "some" | "low";
  call: ProtectCall;
  why: string;
  /** Already in the spring plan's 40-man (no new spot). */
  planned?: boolean;
  /** A protect call past the 40-man spots left. */
  overSpots?: boolean;
}

export interface Target extends Rule5Player {
  /** What he adds to Gwinnett's 2027 lineup, points above replacement (0: he would not start). */
  gain: number;
  /** Likely still there at Gwinnett's first pick (his rank among the other teams' eligible players passes the picks before it). */
  likelyThere: boolean;
  /** Worth a pick under the rules in force (the hold rule: he plays, or is worth carrying on the 26-man all season). */
  fits: boolean;
  why: string;
}

export interface Rule5Input {
  now: Date;
  config: Rule5Config;
  desk?: BaseballDeskRead;
  /** The newest 30 rosters (Sundays): the other teams' players and their R5 marks. */
  rosters?: { readAt: string; teams: Array<BaseballRosterPage & { teamId?: string }> };
  values?: MlbValuesFile;
  /** The bid list's signings (`offseason-moves.json` bids): the primaries join the 40-man by Opening Day. */
  bids?: ReadonlyArray<{ player: string; fodsId?: string; role?: string }>;
  /** The tender calls in force (`offseason-moves.json` tenders): who leaves the 40-man before Opening Day. */
  leaving?: readonly string[];
  /** Gwinnett's 2027 money as the deadline plan counted it this morning (the bid and tender lists in force). */
  money?: { payroll: number; ceiling: number; room: number; notRead?: boolean };
  previous?: Rule5Plan;
}

export interface Rule5Plan {
  builtAt: string;
  season: number;
  dates: { lock: string; draft: string; from: "fods" | "file"; daysLeft: number };
  room: { status: "closed" | "open" | "unknown"; text?: string };
  protectOpen: boolean;
  /** Where eligibility came from today. */
  eligibleFrom: "list" | "marks" | "none";
  listNote?: string;
  eligibleCount: number;
  rules: Array<{ id: Rule5RuleId; label: string; status: RuleStatus; text: string; source: string }>;
  forty: { now: number; max: number; leaving: string[]; signing: string[]; plannedAdds: string[]; openingDay: number; keepOpen: number; free: number; protectList?: number };
  money?: { room: number; ceiling: number; spotCost: number | null; fits: number | null };
  /** The guess at the other owners' protections: how many, the pool left, the best few protected. */
  owners?: { protectedCount: number; pool: number; teams: number; best: string[] };
  exposed: ExposedPlayer[];
  protect: string[];
  targets: Target[];
  /** The best players to take if there is no hold rule (by worth alone), when the hold rule is in force. */
  noHoldTargets?: string[];
  valuesDate?: string;
  rostersReadAt?: string;
  deskReadAt?: string;
  sections: Array<{ id: string; title: string; lines: string[] }>;
  matters: string[];
  push?: { title: string; body: string };
  /** The matters of a push that failed (set by the run): the next morning's push tells them again. */
  untold?: string[];
}

const STATUS_TAG: Record<RuleStatus, string> = { fods: "FODS", commissioner: "Justin", working: "working, MLB's rule until Justin posts his", unknown: "not known" };

const worthOf = (v: MlbValue | undefined) => Math.max(v?.valueM ?? 0, v?.prospect?.valueM ?? 0);
const minorsOff40 = (p: Pick<BaseballRosterPlayer, "status">) => p.status === "minors";
const on40 = (p: Pick<BaseballRosterPlayer, "status">) => p.status !== "minors";

function eligibilityOf(p: Pick<BaseballRosterPlayer, "id" | "name" | "contract">, team: string, season: number, listIds: Set<string> | undefined, listNames: Set<string> | undefined): Eligibility {
  const mark = r5Year(p);
  if (listIds && listNames) {
    const on = listIds.has(p.id) || listNames.has(`${playerNameKey(p.name)}|${team}`) || listNames.has(`${playerNameKey(p.name)}|`);
    if (on) return { status: "eligible", basis: "list" };
    return mark && mark >= season ? { status: "not-yet", basis: "list", from: mark } : { status: "not-eligible", basis: "list" };
  }
  // FODS's list (Jan 2 2027) holds Rule V years up to the season before the draft's; a roster mark in the draft's own
  // season (Veach, Ager, Mueth: 2027) is not on it. So a mark of the season or later is "not yet".
  if (mark !== undefined) return mark < season ? { status: "eligible", basis: "mark", from: mark } : { status: "not-yet", basis: "mark", from: mark };
  return { status: "unknown", basis: "none" };
}

export function buildRule5Plan(input: Rule5Input): Rule5Plan {
  const { config: c, desk } = input;
  const me = c.myTeam.name;
  const today = pacificDay(input.now);
  const values = input.values && c.pitcherRoles?.length ? withPitcherRoles(input.values, c.pitcherRoles) : input.values;
  const known = new Set(values?.known ?? []);
  const dates = rule5Dates(c, desk?.calendars);
  const room = roomOf(desk?.windows?.[RULE5_ROOM_WINDOW]);
  const listState = readEligibleList(desk?.windows?.[RULE5_ELIGIBLE_WINDOW], c.teams.map((t) => t.name));
  const listIds = listState.read ? new Set(listState.entries.flatMap((e) => (e.playerId ? [e.playerId] : []))) : undefined;
  const listNames = listState.read ? new Set(listState.entries.map((e) => `${playerNameKey(e.name)}|${e.team ?? ""}`)) : undefined;
  const yearOf = new Map(listState.entries.flatMap((e) => (e.playerId && e.year ? [[e.playerId, e.year] as const] : [])));

  // Every AAA minor leaguer off a 40-man: Gwinnett's from this morning's read, the others from the Sunday rosters.
  const mine = desk?.myTeam;
  const teams: Array<{ team: string; players: BaseballRosterPlayer[] }> = [
    ...(mine ? [{ team: me, players: mine.players }] : []),
    ...(input.rosters?.teams ?? []).filter((t) => t.team !== me).map((t) => ({ team: t.team, players: t.players })),
  ];
  const all: Rule5Player[] = [];
  for (const t of teams) {
    for (const p of t.players.filter(minorsOff40)) {
      const v = values ? valueOf(values, p, known) : undefined;
      all.push({
        id: p.id,
        name: p.name,
        team: t.team,
        positions: p.positions,
        ...(p.mlbTeam ? { mlbTeam: p.mlbTeam } : {}),
        eligibility: eligibilityOf(p, t.team, c.season, listIds, listNames),
        ...(yearOf.has(p.id) ? { since: yearOf.get(p.id) } : {}),
        worthM: worthOf(v),
        par: v && values ? bestPar(v, values.replacement) : 0,
        ...(v?.prospect?.level ? { level: v.prospect.level } : {}),
        ...(v?.prospect?.age !== undefined ? { age: v.prospect.age } : {}),
      });
    }
  }
  // A listed player the rosters do not hold (the Sunday read is older, or missed his team): from the list's own row,
  // valued by his FODS id (the values file's key), so the count and the ranks are whole.
  if (listState.read) {
    const have = new Set(all.map((p) => p.id));
    const haveName = new Set(all.map((p) => `${playerNameKey(p.name)}|${p.team}`));
    for (const e of listState.entries) {
      if ((e.playerId && have.has(e.playerId)) || haveName.has(`${playerNameKey(e.name)}|${e.team ?? ""}`)) continue;
      const v = values ? valueOf(values, { id: e.playerId ?? "", name: e.name }, known) : undefined;
      all.push({
        id: e.playerId ?? `list:${playerNameKey(e.name)}`,
        name: e.name,
        team: e.team ?? "?",
        positions: v?.elig.filter((x) => x !== "UT") ?? [],
        eligibility: { status: "eligible", basis: "list" },
        ...(e.year ? { since: e.year } : {}),
        worthM: worthOf(v),
        par: v && values ? bestPar(v, values.replacement) : 0,
        ...(v?.prospect?.level ? { level: v.prospect.level } : {}),
        ...(v?.prospect?.age !== undefined ? { age: v.prospect.age } : {}),
        ...(v?.prospect?.org ? { mlbTeam: v.prospect.org } : {}),
      });
    }
  }
  const eligible = all.filter((p) => p.eligibility.status === "eligible").sort((a, b) => b.worthM - a.worthM || a.name.localeCompare(b.name));
  eligible.forEach((p, i) => (p.rank = i + 1));
  const s = c.settings;
  // The other owners' protections, a guess (settings.othersProtect): each protects its best eligible players worth
  // protectMinM or more, up to its open 40-man spots less keepOpen (the Sunday rosters' counts). Nobody has protected
  // yet (Justin, Jan 1), so FODS's list holds every owner's best prospects; ranking Gwinnett's against them would
  // overstate the risk, and listing them as picks would name players who will not be there.
  const openOf = new Map<string, number>();
  for (const t of input.rosters?.teams ?? []) {
    const f = t.counts?.["40-Man"];
    if (t.team !== me && f) openOf.set(t.team, Math.max(0, (f.max ?? 40) - f.n - s.keepOpen));
  }
  let owners: Rule5Plan["owners"];
  if (s.othersProtect && openOf.size) {
    const taken = new Map<string, number>();
    for (const p of eligible) {
      const open = openOf.get(p.team);
      if (p.team === me || p.worthM < s.protectMinM || open === undefined) continue;
      const n = taken.get(p.team) ?? 0;
      if (n >= open) continue;
      p.ownerProtects = true;
      taken.set(p.team, n + 1);
    }
    const prot = eligible.filter((p) => p.ownerProtects);
    owners = { protectedCount: prot.length, pool: eligible.length - prot.length, teams: openOf.size, best: prot.slice(0, 4).map((p) => `${p.name} (${p.team})`) };
  }
  const pool = eligible.filter((p) => !p.ownerProtects);
  pool.forEach((p, i) => (p.poolRank = i + 1));
  const eligibleFrom: Rule5Plan["eligibleFrom"] = listState.read ? "list" : all.some((p) => p.eligibility.basis === "mark") ? "marks" : "none";

  // The 40-man at Opening Day with the lists in force.
  const counts = mine?.counts?.["40-Man"];
  const fortyNow = counts?.n ?? (mine ? mine.players.filter(on40).length : 0);
  const fortyMax = counts?.max ?? 40;
  const onForty = new Set((mine?.players ?? []).filter(on40).map((p) => playerNameKey(p.name)));
  const onRoster = new Set((mine?.players ?? []).map((p) => playerNameKey(p.name)));
  const leaving = (input.leaving ?? []).filter((n) => onForty.has(playerNameKey(n)));
  const primaries = (input.bids ?? []).filter((b) => (b.role ?? "primary") === "primary" && !onRoster.has(playerNameKey(b.player)));
  const plannedAdds = c.plannedAdds.map((a) => a.player).filter((n) => !onForty.has(playerNameKey(n)) && onRoster.has(playerNameKey(n)));
  const plannedKeys = new Set(plannedAdds.map(playerNameKey));
  const openingDay = fortyNow - leaving.length + primaries.length + plannedAdds.length;
  const protectByList = typeof c.rules.protect.value === "object" ? c.rules.protect.value.list : undefined;
  const free = Math.max(0, fortyMax - openingDay - c.settings.keepOpen);
  const spotCost = c.rules.spotCost.status === "unknown" ? null : c.rules.spotCost.value;
  const moneyPart = input.money && !input.money.notRead ? { room: input.money.room, ceiling: input.money.ceiling, spotCost, fits: spotCost ? Math.max(0, Math.floor(input.money.room / spotCost)) : null } : undefined;

  // Who Gwinnett could lose.
  const exposed: ExposedPlayer[] = all
    .filter((p) => p.team === me && (p.eligibility.status === "eligible" || p.eligibility.status === "unknown"))
    .map((p) => {
      const planned = plannedKeys.has(playerNameKey(p.name));
      if (p.eligibility.status === "unknown") {
        const call: ProtectCall = p.worthM >= s.considerMinM ? "check" : "leave";
        return { ...p, call, why: call === "check" ? `FODS shows no Rule V mark for him and the eligible list is not read yet: check it (worth ${m1(p.worthM)})` : `worth ${m1(p.worthM)}: not worth a spot whatever the list says`, ...(planned ? { planned } : {}) };
      }
      const rank = p.poolRank ?? Infinity;
      const risk: ExposedPlayer["risk"] = rank <= s.riskHigh ? "high" : rank <= s.riskSome ? "some" : "low";
      const where = owners
        ? `${ord(rank)} of the ${pool.length} likely left once the other owners protect, by the model's worth (${m1(p.worthM)})`
        : `${ord(rank)} of ${eligible.length} eligible in AAA by the model's worth (${m1(p.worthM)})`;
      if (planned) return { ...p, risk, call: "protect" as const, planned, why: `${where}; the spring plan already adds him to the 40-man, so protecting him costs no new spot` };
      if (p.worthM >= s.protectMinM && risk !== "low") return { ...p, risk, call: "protect" as const, why: `${where}: another team would likely take him` };
      if (p.worthM >= s.considerMinM) return { ...p, risk, call: "consider" as const, why: risk === "low" ? `${where}: worth keeping, but ranked too low for a team to spend a pick on` : `${where}: worth less than a spot (${m1(s.protectMinM)} or more protects)` };
      return { ...p, risk, call: "leave" as const, why: `${where}: not worth a 40-man spot` };
    })
    .sort((a, b) => callOrder(a.call) - callOrder(b.call) || b.worthM - a.worthM || a.name.localeCompare(b.name));
  // Spots: the planned adds cost none; the rest take the free ones, best worth first.
  let left = protectByList ?? free;
  for (const e of exposed.filter((x) => x.call === "protect" && !x.planned)) {
    if (left > 0) left--;
    else e.overSpots = true;
  }
  const protect = exposed.filter((x) => x.call === "protect" && !x.overSpots).map((x) => x.name);

  // The best players to take: the other teams' eligible players, with what each adds to Gwinnett's 2027 lineup.
  const holdRule = c.rules.hold.value === "active-all-season";
  const base = gwinnettLineup(mine, values, input.bids, input.leaving, c.season, known);
  const baseTotal = values ? bestLineup(base, values.replacement).total : 0;
  const slot = c.rules.order.value.slot;
  const others = pool.filter((p) => p.team !== me);
  const gains = new Map<string, number>();
  const gainOf = (p: Rule5Player): number => {
    if (!values) return 0;
    const had = gains.get(p.id);
    if (had !== undefined) return had;
    const v = values.players[p.id] ?? values.freeAgents?.[playerNameKey(p.name)];
    const g = v ? Math.max(0, bestLineup([...base, { id: p.id, value: v }], values.replacement).total - baseTotal) : 0;
    gains.set(p.id, g);
    return g;
  };
  const targets: Target[] = others.slice(0, Math.max(s.targets * 3, 40)).map((p, i) => {
    const gain = Math.round(gainOf(p) * 10) / 10;
    const likelyThere = i + 1 >= slot;
    const fits = p.worthM >= s.considerMinM && (!holdRule || gain > 0 || p.worthM >= s.protectMinM);
    const bits = [`worth ${m1(p.worthM)}`, gain > 0 ? `adds ${gain.toFixed(1)} points to your 2027 lineup` : holdRule ? "would not start for you: under the hold rule he sits on your 26-man all season" : "would not start for you in 2027"];
    bits.push(likelyThere ? `likely there at your pick (${ord(i + 1)} best of the other teams' eligible players)` : `likely gone before your pick (${ord(i + 1)} best; ${slot - 1} picks come before yours)`);
    return { ...p, gain, likelyThere, fits, why: bits.join("; ") };
  });
  targets.sort((a, b) => Number(b.fits) - Number(a.fits) || Number(b.likelyThere) - Number(a.likelyThere) || b.worthM + b.gain / 20 - (a.worthM + a.gain / 20) || a.name.localeCompare(b.name));
  const shown = targets.slice(0, s.targets);
  const noHoldTargets = holdRule ? others.filter((p, i) => i + 1 >= slot && p.worthM >= s.considerMinM).slice(0, 5).map((p) => p.name) : undefined;

  const rules = (Object.keys(c.rules) as Rule5RuleId[]).map((id) => ({ id, label: c.rules[id].label, status: c.rules[id].status, text: c.rules[id].text, source: c.rules[id].source }));
  const base0: Omit<Rule5Plan, "sections" | "matters"> = {
    builtAt: input.now.toISOString(),
    season: c.season,
    dates: { ...dates, daysLeft: daysBetween(today, dates.lock) },
    room,
    protectOpen: c.protectOpen.value,
    eligibleFrom,
    ...(listState.why ? { listNote: listState.why } : {}),
    eligibleCount: eligible.length,
    rules,
    ...(owners ? { owners } : {}),
    forty: { now: fortyNow, max: fortyMax, leaving, signing: primaries.map((b) => b.player), plannedAdds, openingDay, keepOpen: s.keepOpen, free, ...(protectByList !== undefined ? { protectList: protectByList } : {}) },
    ...(moneyPart ? { money: moneyPart } : {}),
    exposed,
    protect,
    targets: shown,
    ...(noHoldTargets ? { noHoldTargets } : {}),
    ...(values ? { valuesDate: values.modelDate } : {}),
    ...(input.rosters ? { rostersReadAt: input.rosters.readAt } : {}),
    ...(desk ? { deskReadAt: desk.readAt } : {}),
  };
  return finish(base0, input);
}

function callOrder(c: ProtectCall): number {
  return { protect: 0, check: 1, consider: 2, leave: 3 }[c];
}

/** Gwinnett's 2027 players for the lineup: the 40-man in 2027, less the planned leavers, with the bid list's primaries. */
function gwinnettLineup(mine: BaseballRosterPage | undefined, values: MlbValuesFile | undefined, bids: Rule5Input["bids"], leaving: Rule5Input["leaving"], season: number, known: ReadonlySet<string>): Array<{ id: string; value: MlbValue }> {
  if (!mine || !values) return [];
  const gone = new Set((leaving ?? []).map(playerNameKey));
  const out = mine.players.flatMap((p) => {
    if (!on40(p) || gone.has(playerNameKey(p.name)) || !onTeamIn(p, season)) return [];
    const v = valueOf(values, p, known);
    return v ? [{ id: p.id, value: v }] : [];
  });
  const have = new Set(mine.players.map((p) => playerNameKey(p.name)));
  for (const b of (bids ?? []).filter((x) => (x.role ?? "primary") === "primary")) {
    if (have.has(playerNameKey(b.player))) continue;
    const v = (b.fodsId ? values.players[b.fodsId] : undefined) ?? values.freeAgents?.[playerNameKey(b.player)];
    if (v) out.push({ id: b.fodsId ?? `plan:${playerNameKey(b.player)}`, value: v });
  }
  return out;
}

/* ------------------------------------------------------------ the page and the push ------------------------------------------------------------ */

function playerLine(p: Rule5Player): string {
  const bits = [p.positions.join("/"), p.mlbTeam, p.level, p.age !== undefined ? `age ${p.age}` : undefined].filter(Boolean);
  return bits.length ? `${p.name} (${bits.join(", ")})` : p.name;
}
/** At most this many "leave exposed" names on the page (the rest counted). */
const LEAVE_NAMES = 8;

function finish(p: Omit<Rule5Plan, "sections" | "matters">, input: Rule5Input): Rule5Plan {
  const c = input.config;
  const sections: Rule5Plan["sections"] = [];
  const waitsOnJustin = ruleCount(p.rules);

  // When.
  const when = [
    `The 40-man locks and the Rule V draft are ${p.dates.lock === p.dates.draft ? `both on ${longDay(p.dates.lock)}` : `on ${longDay(p.dates.lock)} and ${longDay(p.dates.draft)}`} (${p.dates.from === "fods" ? "FODS's calendar" : "the plan's dates"}): ${p.dates.daysLeft > 0 ? `${p.dates.daysLeft} day${p.dates.daysLeft === 1 ? "" : "s"} away` : p.dates.daysLeft === 0 ? "today" : "past"}.`,
    p.protectOpen ? "Protection is open: make the protect moves on FODS before the lock." : c.protectOpen.text,
    p.room.status === "closed" ? "FODS's Rule V room is closed (the commissioner opens it when the draft is ready)." : p.room.status === "open" ? `FODS's Rule V room is open: ${p.room.text ?? ""}` : "FODS's Rule V room was not read this morning.",
  ];
  sections.push({ id: "when", title: "When", lines: when });

  // The rules the plan stands on.
  sections.push({
    id: "rules",
    title: waitsOnJustin ? `The rules (${waitsOnJustin})` : "The rules",
    lines: p.rules.map((r) => `${r.label} [${STATUS_TAG[r.status]}]: ${r.text}`),
  });

  // Who Gwinnett could lose.
  const from = p.eligibleFrom === "list" ? `FODS's eligible list (${p.eligibleCount} players in AAA)` : p.eligibleFrom === "marks" ? `the R5 marks on FODS's roster pages (FODS's list itself not read${p.listNote ? `: ${p.listNote}` : ""})` : `nothing yet (${p.listNote ?? "no list and no marks"})`;
  const exp = p.exposed.filter((e) => e.eligibility.status === "eligible");
  const unknown = p.exposed.filter((e) => e.call === "check");
  const lose = [`Eligibility from ${from}.`];
  if (p.owners)
    lose.push(`The other owners' protections are a guess (nobody has protected yet): each protects its best eligible players worth ${m1(c.settings.protectMinM)} or more, up to its open 40-man spots less ${c.settings.keepOpen} (the Sunday rosters). That takes ${p.owners.protectedCount} of the ${p.eligibleCount} off the board and leaves ${p.owners.pool}; the ranks below are among those left.`);
  for (const e of exp.filter((x) => x.call !== "leave")) lose.push(`${callWord(e)}: ${playerLine(e)}: ${e.why}.`);
  const leave = exp.filter((x) => x.call === "leave");
  if (leave.length) lose.push(`Leave exposed (worth under ${m1(c.settings.considerMinM)}): ${leave.length} player${leave.length === 1 ? "" : "s"}: ${leave.slice(0, LEAVE_NAMES).map((e) => `${e.name} (${m1(e.worthM)})`).join(", ")}${leave.length > LEAVE_NAMES ? ", …" : ""}.`);
  if (!exp.length)
    lose.push(p.eligibleFrom === "list" ? "None of your minor leaguers off the 40-man is on FODS's list." : "None of your minor leaguers off the 40-man is marked eligible for this draft.");
  if (unknown.length) lose.push(`Not known until FODS's list is read (worth ${m1(c.settings.considerMinM)} or more): ${unknown.map((e) => `${e.name} (${m1(e.worthM)})`).join(", ")}.`);
  const later = (input.desk?.myTeam?.players ?? []).filter((x) => x.status === "minors" && (r5Year(x) ?? 0) >= c.season);
  if (later.length) lose.push(`Safe this year by FODS's marks (a Rule V year of ${c.season} or later is not in this draft): ${later.map((x) => `${x.name} (${r5Year(x)})`).join(", ")}.`);
  sections.push({ id: "lose", title: "Who you could lose", lines: lose });

  // Who deserves a 40-man spot.
  const f = p.forty;
  const spots: string[] = [];
  if (f.protectList !== undefined) spots.push(`Each team protects a list of ${f.protectList} (the rule in force), outside the 40-man.`);
  else {
    spots.push(
      `Your 40-man: ${f.now}/${f.max} on FODS today; at Opening Day ${f.openingDay}/${f.max} with the lists in force (${f.leaving.length} leave by the tender calls${f.leaving.length ? `: ${list(f.leaving)}` : ""}; ${f.signing.length} join from the bid list${f.plannedAdds.length ? `; ${list(f.plannedAdds)} from the spring plan` : ""}). Keeping ${f.keepOpen} open for the season, ${f.free} spot${f.free === 1 ? "" : "s"} can go to protection or picks.`,
    );
    spots.push("At the lock itself (Jan 15) the 40-man is lower: the non-tenders are gone by Jan 12 and the signings come after Jan 21, so the squeeze is Opening Day, not the lock.");
  }
  const prot = p.exposed.filter((e) => e.call === "protect");
  if (prot.length) spots.push(`Protect: ${prot.map((e) => `${e.name}${e.planned ? " (already in the spring plan)" : e.overSpots ? " (past the spots left: only if one opens)" : ""}`).join(", ")}.`);
  else spots.push("Protect: no one. None of your exposed players is worth a spot another team would likely spend a pick on.");
  const cons = p.exposed.filter((e) => e.call === "consider");
  if (cons.length) spots.push(`Your call, not needed: ${cons.map((e) => `${e.name} (${m1(e.worthM)})`).join(", ")}.`);
  if (p.money) {
    const cost = p.money.spotCost;
    spots.push(
      cost
        ? `Money: ${money(p.money.room)} of room under your ${money(p.money.ceiling)} ceiling with the bid list at its tops; each new 40-man player costs about ${money(cost)} in 2027 (a working reading), so ${p.money.fits === 0 ? "a protection or a pick goes past the ceiling unless a bid lands under its top or a planned tender goes" : `${p.money.fits} fit${p.money.fits === 1 ? "s" : ""} under it`}.`
        : `Money: ${money(p.money.room)} of room under your ${money(p.money.ceiling)} ceiling; what a 40-man spot costs is not known.`,
    );
  }
  sections.push({ id: "protect", title: "Who deserves a 40-man spot", lines: spots });

  // The best players to take.
  const take: string[] = [];
  const holdRule = c.rules.hold.value === "active-all-season";
  if (!input.rosters) take.push("The other teams' rosters are not read yet (the desk reads all 30 each Sunday).");
  if (p.owners?.best.length) take.push(`Left out as likely protected by their owners: ${list(p.owners.best)}${p.owners.protectedCount > p.owners.best.length ? ` and ${p.owners.protectedCount - p.owners.best.length} more` : ""}.`);
  const fit = p.targets.filter((t) => t.fits);
  if (p.targets.length) {
    for (const t of p.targets) take.push(`${t.fits ? (t.likelyThere ? "Take" : "Take if there") : "Pass"}: ${playerLine(t)}, ${t.team}: ${t.why}.`);
    if (!fit.length) take.push("No eligible player on the other teams is worth a pick under the rules in force.");
  } else if (input.rosters) take.push(p.eligibleFrom === "none" ? "No one is known to be eligible yet." : "No eligible player on the other teams is known to the model.");
  const sameList = p.noHoldTargets?.join("|") === fit.slice(0, p.noHoldTargets?.length ?? 0).map((t) => t.name).join("|");
  if (holdRule && p.noHoldTargets?.length && !sameList) take.push(`If Justin has no hold rule (a pick need not stay on your 26-man), take by worth alone: ${list(p.noHoldTargets)}.`);
  if (c.rules.pickNeedsSpot.value) take.push(`A pick needs an open 40-man spot (a working reading): ${p.forty.protectList !== undefined ? p.forty.free : Math.max(0, p.forty.free - p.exposed.filter((e) => e.call === "protect" && !e.planned && !e.overSpots).length)} left after the protections above.`);
  sections.push({ id: "take", title: "Best players to take", lines: take });

  // If Justin's rules differ.
  const ifs = [
    "Justin posts his rules: change each rule in leagues/baseball/rule5.json (its value, status and source) and the next morning's plan follows.",
    "If a protected list (not the 40-man) protects: set protect to { \"list\": n } and the spots above stop mattering.",
    "If a pick need not stay on the 26-man: set hold to \"none\" and the picks go by worth alone.",
    "If a 40-man spot costs nothing in 2027: set spotCost to 0 and the money line goes.",
  ];
  sections.push({ id: "ifs", title: "If the rules differ", lines: ifs });
  const src = [
    `Values: the model's run of ${p.valuesDate ?? "(none)"}; your roster: the desk's read of ${p.deskReadAt ? p.deskReadAt.slice(0, 10) : "(none)"}; the other teams: the Sunday rosters of ${p.rostersReadAt ? p.rostersReadAt.slice(0, 10) : "(none)"}.`,
    "Nothing here moves a player: protecting and picking are yours on FODS.",
  ];
  sections.push({ id: "sources", title: "What it reads", lines: src });

  // What yesterday's push failed to tell comes first (the run marks it `untold`): a lost push is never lost news.
  const fresh = mattersOf(p, input);
  const matters = [...(input.previous?.untold ?? []).filter((m) => !fresh.includes(m)), ...fresh];
  const push = matters.length
    ? { title: "Gwinnett: Rule V plan", body: matters.slice(0, 5).join("\n") }
    : undefined;
  return { ...p, sections, matters, ...(push ? { push } : {}) };
}

function callWord(e: ExposedPlayer): string {
  return { protect: "Protect", consider: "Your call", leave: "Leave exposed", check: "Check" }[e.call];
}

/** "7 wait on Justin: 5 follow MLB's for now, 2 are not known"; "" when no rule waits on him. */
function ruleCount(rules: Rule5Plan["rules"]): string {
  const working = rules.filter((r) => r.status === "working").length;
  const unknown = rules.filter((r) => r.status === "unknown").length;
  if (!working && !unknown) return "";
  const parts = [
    working ? `${working} follow${working === 1 ? "s" : ""} MLB's for now` : "",
    unknown ? `${unknown} ${unknown === 1 ? "is" : "are"} not known` : "",
  ].filter(Boolean);
  const n = working + unknown;
  return `${n} wait${n === 1 ? "s" : ""} on Justin: ${parts.join(", ")}`;
}

function mattersOf(p: Omit<Rule5Plan, "sections" | "matters">, input: Rule5Input): string[] {
  const prev = input.previous;
  const out: string[] = [];
  const protectText = p.protect.length ? `protect ${list(p.protect)}` : "protect no one";
  const best = p.targets.filter((t) => t.fits && t.likelyThere).slice(0, 3).map((t) => t.name);
  if (!prev) {
    out.push(p.protect.length ? `Lock and draft ${longDay(p.dates.lock)}: ${protectText}${p.protectOpen ? "" : " (not yet: Justin said don't protect yet)"}.` : `Lock and draft ${longDay(p.dates.lock)}: none of your players needs protecting.`);
    if (best.length) out.push(`Best to take: ${list(best)}.`);
    const adds = p.protect.filter((n) => !p.forty.plannedAdds.includes(n)).length + (best.length ? 1 : 0);
    if (adds && p.money?.fits === 0 && p.money.spotCost) out.push(`Each protection or pick costs about ${money(p.money.spotCost)} against ${money(p.money.room)} of room: past your ${money(p.money.ceiling)} ceiling unless a bid lands under its top.`);
    const waits = ruleCount(p.rules);
    if (waits) out.push(`Of the ${p.rules.length} rules, ${waits}.`);
    return out;
  }
  if (p.eligibleFrom === "list" && prev.eligibleFrom !== "list") out.push(`FODS's eligible list read: ${p.eligibleCount} players in AAA; ${protectText}.`);
  else if (p.protect.join("|") !== prev.protect.join("|")) out.push(`The protect list changed: ${protectText} (was ${prev.protect.length ? list(prev.protect) : "no one"}).`);
  const prevBest = prev.targets.filter((t) => t.fits && t.likelyThere).slice(0, 3).map((t) => t.name);
  if (best.join("|") !== prevBest.join("|") && best.length) out.push(`Best to take now: ${list(best)}.`);
  const prevRules = new Map(prev.rules.map((r) => [r.id, `${r.status}|${r.text}`]));
  const changed = p.rules.filter((r) => prevRules.get(r.id) !== `${r.status}|${r.text}`);
  if (changed.length) out.push(`Rules changed: ${changed.map((r) => `${r.label} (${STATUS_TAG[r.status]})`).join(", ")}.`);
  if (p.protectOpen && !prev.protectOpen) out.push(`Protection is open: ${protectText} on FODS before ${longDay(p.dates.lock)}.`);
  if (p.room.status === "open" && prev.room.status !== "open") out.push("FODS's Rule V room is open.");
  return out;
}
