/**
 * The contracts board in the worker (Kyle, Oct 28 2026; docs/CONTRACTS-BOARD.md). `buildContractBoard` puts together
 * FODS's contracts (the latest `fods-my-team` read), the players' values (the nightly league map's, else the latest
 * plan's), the league's going rate (FODS's Rosters page against the league map) and the 2029-30 starter line, and saves
 * a `hawks-contracts` snapshot; it runs inside the nightly league sweep (whose sell list then leads the trade ideas)
 * and after every salary read. `contractReminders` (each Hawks plan run) turns the board's deadlines into Kyle's
 * reminders: 14 days before a deadline a by-hand `contract` row per decision (the to-do's Done / Skip) and one push;
 * 3 days before, one more push for those still open; after the date, the open rows expire. Nothing is ever sent to a
 * league site: every extension, option, QO, renouncement and trade is Kyle's to make and post on WordPress.
 */
import { readFileSync } from "node:fs";
import { type FantraxNewsNote, fantraxNews } from "@fa/connector-fantrax";
import { type FodsCapPage, type FodsRostersPage, rereadCapTables } from "@fa/connector-fods";
import { type Db, actionEvents, actions, recordIntent, recordNote, snapshots, transition } from "@fa/db";
import { type EspnAthleteNews, espnAthleteOverviewUrl, parseEspnAthleteNews, saveSnapshot } from "@fa/ingest";
import { type GleaguePolicy, type PickupPolicy, type LeagueContractsSnapshot, leagueContracts, nbaNameKey, type BoardValue, type ContractBoard, type OffseasonAction, type ExpiringDefault, type HawksCalendar, type HawksTradeRules, type NbaContractNote, type NewsRead, type RosPlayerValue, NBA_CONTRACT_LABEL, classifyContractNote, contractBoard, contractNewsFromEspn, contractNewsFromReads, daysUntil, mergeContractNews, noteDay, goingRate, pacificDay, parseHawksCalendar, parseResignQuotes, parseTradeRules, type ResignQuote, rateSamples, seasonText, starterLine, SUMMER_CHARGES, type SummerCharge } from "@fa/planner";
import type { Ruleset } from "@fa/rules";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { repoFile } from "./env";
import { nbaSeasonOfDay } from "@fa/models";
import { type TankConfig, parseTankConfig } from "@fa/planner/nba-tank";

export const HAWKS = "hawks";
export const CONTRACTS_ACTOR = "operations:contracts";
/** The starter line's rank per team (2 G, 2 F, C, FLEX). */
export const STARTERS_PER_TEAM = 6;
/** Fewest league contracts for a going rate. */
export const RATE_MIN_CONTRACTS = 30;

export interface FrontOffice {
  competeSeason: number;
  goingRate: "league";
  expiringDefault: ExpiringDefault;
  reminders: { daysBefore: number[]; push: boolean; todo: boolean };
  /** The free-agent suggestions (Kyle, Oct 28 2026; docs/FREE-AGENTS.md). */
  freeAgents?: { perList: number; push: "would-start" | "never"; gLeagueClaimsInSeason: boolean };
  /** The league's Slack as data (Kyle, Oct 28 2026; docs/SLACK-INTEL.md). */
  slack?: { connection: "user-token"; channels: "all"; dms: boolean; draft: boolean; push: boolean; days: number };
  /** How trade ideas think (Kyle, Oct 31 2026; docs/TRADE-BRAINSTORM.md). */
  trades?: HawksTradeRules;
  /** Kyle's G-League rules (Dec 6 2026; `@fa/planner` GleaguePolicy): what the system may bid and switch to two-way. */
  gLeague?: Partial<GleaguePolicy>;
  /** The pickups' rules (Kyle, Dec 7 2026: "Auto NBA waivers"; docs/PICKUPS.md), over `DEFAULT_PICKUP_POLICY`. */
  pickups?: Partial<PickupPolicy>;
  /** The offseason plan (Kyle, Nov 23 2026; docs/OFFSEASON-PLANNER.md): the choices he already made, by player name. */
  offseason?: { decided?: Record<string, OffseasonAction>; declinedRookieOptions?: Record<string, string> };
  /** Agents' quotes (build C, Dec 3 2026: "Tell a chat"): a re-sign is priced on them (`@fa/planner` resign.ts). */
  quotes?: ResignQuote[];
  /** The summer plan (docs/OFFSEASON-PLANNER.md → Summer 2027): how a signing's salary is charged (`SummerCharge`). */
  summer?: { charge?: SummerCharge };
  /** The tank tracker (Kyle, Dec 10 2026; docs/TANK-TRACKER.md): the target and the push thresholds. */
  tank?: TankConfig;
}

/** `summer` from front-office.json: only a known charge passes (a typo fails loudly, never a silent default). */
export function parseSummerConfig(raw: unknown): FrontOffice["summer"] {
  if (raw === undefined) return undefined;
  const o = (raw ?? {}) as Record<string, unknown>;
  if (o.charge !== undefined && !SUMMER_CHARGES.includes(o.charge as SummerCharge)) throw new Error(`leagues/hawks/front-office.json summer.charge: one of ${SUMMER_CHARGES.join(", ")}, not ${JSON.stringify(o.charge)}`);
  return o.charge !== undefined ? { charge: o.charge as SummerCharge } : {};
}

export function frontOfficeConfig(): FrontOffice {
  const raw = JSON.parse(readFileSync(repoFile("leagues/hawks/front-office.json"), "utf8")) as Partial<FrontOffice>;
  if (typeof raw.competeSeason !== "number" || !raw.expiringDefault || !raw.reminders) throw new Error("leagues/hawks/front-office.json: competeSeason, expiringDefault and reminders are required");
  const trades = raw.trades ? parseTradeRules(raw.trades, raw.trades.weights?.length ?? 0) : undefined;
  return { competeSeason: raw.competeSeason, goingRate: "league", expiringDefault: raw.expiringDefault, reminders: raw.reminders, ...(raw.freeAgents ? { freeAgents: raw.freeAgents } : {}), ...(raw.slack ? { slack: raw.slack } : {}), ...(trades ? { trades } : {}), ...(raw.offseason ? { offseason: raw.offseason } : {}), ...(raw.gLeague ? { gLeague: raw.gLeague } : {}), ...(raw.pickups ? { pickups: raw.pickups } : {}), ...(raw.quotes ? { quotes: parseResignQuotes(raw.quotes) } : {}), ...(raw.summer !== undefined ? { summer: parseSummerConfig(raw.summer) } : {}), ...(raw.tank !== undefined ? { tank: parseTankConfig(raw.tank) } : {}) };
}

/**
 * A season number when it names a real NBA season (2027 = 2026-27), else undefined. A dynasty block whose inputs did
 * not load says `currentSeason: 0` (`hawksDynasty`), and snapshots written so carry it: read through `??` it was used
 * as a real season, so the board's seasons-ahead count was ~2030 and reminder rows were keyed `0-<date>`, never expired
 * and created again under the real key the next normal run, doubling the to-do and the pushes (audit BUG-020).
 */
export function knownSeason(season: unknown): number | undefined {
  return typeof season === "number" && Number.isInteger(season) && season >= 2000 && season <= 2100 ? season : undefined;
}

/** The NBA season a Pacific day belongs to: from July on, the next one (2026-11-02 → 2027, i.e. 2026-27). One definition, in `@fa/models`. */
export { nbaSeasonOfDay };

/** A team's values as `hawksTeamValues` / the plan carry them (only what the board reads). */
export interface TeamValuesLike {
  teamId?: string;
  teamName?: string;
  ros?: ReadonlyArray<Pick<RosPlayerValue, "id" | "name" | "gamesRemaining" | "perGame" | "pPlay" | "ros">>;
  players?: ReadonlyArray<{ id: string; name: string }>;
  dynasty?: { currentSeason: number; values: ReadonlyArray<{ id: string; name: string; age?: number; later: number[]; flags: string[] }> };
}

/** This season's pace on the 82-game scale: rest-of-season points per remaining team game × 82. */
export function seasonPace(r: Pick<RosPlayerValue, "gamesRemaining" | "perGame" | "pPlay" | "ros">): number {
  return r.gamesRemaining > 0 ? (r.ros / r.gamesRemaining) * 82 : r.perGame * r.pPlay * 82;
}

/** Every player's values by season: this season's pace, then the dynasty curve's later seasons. */
export function boardValues(v: TeamValuesLike): BoardValue[] {
  const ids = new Map<string, string>();
  for (const p of v.players ?? []) ids.set(p.id, p.name);
  for (const r of v.ros ?? []) ids.set(r.id, r.name);
  for (const d of v.dynasty?.values ?? []) if (!ids.has(d.id)) ids.set(d.id, d.name);
  return [...ids].map(([id, name]) => {
    const r = v.ros?.find((x) => x.id === id);
    const d = v.dynasty?.values.find((x) => x.id === id);
    return { id, name, ...(d?.age !== undefined ? { age: d.age } : {}), seasons: [r ? seasonPace(r) : 0, ...(d?.later ?? [])], ...(d?.flags.length ? { flags: d.flags } : {}) };
  });
}

/** "Los Angeles Clippers" and "LA Clippers" are one franchise (as in the sweep). */
export const franchiseKey = (s: string) => s.toLowerCase().replace(/^los angeles clippers$/, "la clippers").replace(/[^a-z0-9]/g, "");

export interface ContractsSnapshot extends ContractBoard {
  generatedAt: string;
  frontOffice: FrontOffice;
  sources: { myTeamAt: string; rostersAt?: string; capTablesAt?: string; valuesAt?: string; valuesFrom: "hawks-league" | "hawks-plan" | "none" };
  calendar?: HawksCalendar;
}

/** Cap tables that check out, at least this many teams, for the league's going rate. */
export const RATE_MIN_CAP_TABLES = 20;

export interface BoardBuildInput {
  now: Date;
  page: FodsCapPage;
  myTeamAt: Date;
  /** Kyle's own values (his team's entry in the league map, or the plan's). */
  mine?: TeamValuesLike;
  /** Every team's values tonight (the league map's), for the starter line and the rate. */
  /** `teams`: the league's size (Fantrax's team list), so a map with fewer teams read marks its starter line partial. */
  league?: { values: Record<string, TeamValuesLike>; myTeamId: string; at: Date; teams?: number };
  valuesFrom: ContractsSnapshot["sources"]["valuesFrom"];
  rosters?: { page?: FodsRostersPage; error?: string; at: Date };
  /**
   * Every team's cap table (the monthly `fods-cap-tables` read, its kept pages read again), for the going rate: unlike
   * the Rosters page, it shows each contract's years and kind, so rookie-scale and 2nd-round deals can be left out.
   */
  capTables?: { teams: ReadonlyArray<{ name: string; page?: FodsCapPage; error?: string }>; at: Date };
  ruleset: Ruleset;
  calendar?: HawksCalendar;
  fo: FrontOffice;
  /** NBA_SEASON when no values carry one (2027 = 2026-27). */
  season: number;
  /** Real-NBA contract news by Fantrax id, from the archived roster reads (`archivedFantraxNews`). */
  nbaNews?: Record<string, NbaContractNote[]>;
}

export function buildBoardSnapshot(input: BoardBuildInput): ContractsSnapshot {
  const { page, fo } = input;
  // 0 (dynasty inputs not loaded) is no season: NBA_SEASON stands in (audit BUG-020).
  const currentSeason = knownSeason(input.mine?.dynasty?.currentSeason) ?? knownSeason(input.season) ?? nbaSeasonOfDay(pacificDay(input.now));
  const k = Math.max(0, fo.competeSeason - currentSeason);
  const competeText = seasonText(fo.competeSeason);
  // The starter line: every valued player in the league that season, 6 per team read.
  let line: ReturnType<typeof starterLine>;
  let starterNote: string | undefined;
  if (!input.league) starterNote = "no starter line yet: it comes from the nightly league map (after the 10:40 PM PT salary read)";
  else {
    const teams = Object.values(input.league.values);
    const all = teams.flatMap(boardValues);
    if (!teams.some((t) => t.dynasty?.values.length)) starterNote = "no starter line: tonight's league map has no dynasty values";
    else {
      line = starterLine(all, k, competeText, STARTERS_PER_TEAM * teams.length);
      // Fewer teams read than the league has (audit BUG-131): the line is still the 6-per-team one, among the teams read, and says so.
      const of = input.league.teams;
      if (line && of !== undefined && teams.length < of) line = { ...line, partial: { read: teams.length, of } };
      if (!line) starterNote = `no starter line: fewer than ${STARTERS_PER_TEAM * teams.length} players valued for ${competeText}`;
    }
  }
  // The going rate: the league's standard contracts against tonight's values, and mine. From the cap tables when enough
  // of them check out (each contract's kind is known there), else from FODS's Rosters page (which cannot tell kinds).
  let rate: ReturnType<typeof goingRate>;
  let rateNote: string | undefined;
  const contracts = page.units.flatMap((u) => u.contracts);
  const tables = (input.capTables?.teams ?? []).filter((t) => t.page?.units.length && !t.error);
  if (input.league && tables.length >= RATE_MIN_CAP_TABLES) {
    const byKey = new Map(tables.map((t) => [franchiseKey(t.page?.team ?? t.name), t.page!]));
    for (const t of tables) byKey.set(franchiseKey(t.name), t.page!);
    const teams = Object.entries(input.league.values).map(([teamId, v]) => {
      if (teamId === input.league!.myTeamId) return { contracts, values: boardValues(v) };
      const table = byKey.get(franchiseKey(v.teamName ?? ""));
      return { contracts: table?.units.flatMap((u) => u.contracts) ?? [], values: boardValues(v) };
    });
    const samples = rateSamples(teams);
    rate = goingRate(samples, page.season ?? seasonText(currentSeason), RATE_MIN_CONTRACTS);
    const day = pacificDay(input.capTables!.at);
    rateNote = rate
      ? `${rate.n} standard contracts across ${tables.length} teams' cap tables (FODS, read ${day}; each cell cut down to the $0.1M) and your My Team page`
      : `no league rate: ${samples.length} standard contracts on ${tables.length} cap tables matched a value (${RATE_MIN_CONTRACTS} needed) or salary did not rise with value`;
  } else if (!input.rosters?.page) rateNote = `no league rate yet: FODS's Rosters page has not been read${input.rosters?.error ? ` (${input.rosters.error})` : ""}`;
  // The League Index cards show one season's salary and no contract type: rookie-scale and 2nd-round deals (set by the
  // CBA, not the market) cannot be told from standard ones, and a rate with them in it would be guessed.
  else if (input.rosters.page.layout === "cards") rateNote = "no league rate: FODS's Rosters page shows each player's salary for this season only, without the contract type, so rookie-scale and 2nd-round deals cannot be left out";
  else if (!input.league) rateNote = "no league rate yet: it needs the nightly league map's values";
  else {
    const teams = Object.entries(input.league.values).map(([teamId, v]) => {
      if (teamId === input.league!.myTeamId) return { contracts, values: boardValues(v) };
      const block = input.rosters!.page!.teams.find((t) => franchiseKey(t.name) === franchiseKey(v.teamName ?? ""));
      return { contracts: block?.contracts ?? [], values: boardValues(v) };
    });
    const samples = rateSamples(teams);
    rate = goingRate(samples, page.season ?? seasonText(currentSeason), RATE_MIN_CONTRACTS);
    rateNote = rate
      ? `${rate.n} standard contracts across the league; FODS's Rosters page parser is not yet checked on a real page, so treat the rate with care`
      : `no league rate: ${samples.length} league contracts matched a value (${RATE_MIN_CONTRACTS} needed) or salary did not rise with value`;
  }
  const board = contractBoard({
    date: pacificDay(input.now),
    currentSeason,
    competeSeason: fo.competeSeason,
    expiringDefault: fo.expiringDefault,
    contracts,
    values: input.mine ? boardValues(input.mine) : [],
    ...(rate ? { rate } : {}),
    ...(rateNote ? { rateNote } : {}),
    ...(line ? { starterLine: line } : {}),
    ...(starterNote ? { starterNote } : {}),
    ...(input.calendar ? { calendar: input.calendar } : {}),
    ...(input.ruleset.cap ? { cap: input.ruleset.cap } : {}),
    ...(page.units.find((u) => u.unit === "active")?.totals ? { fodsTotals: page.units.find((u) => u.unit === "active")!.totals } : {}),
    ...(input.nbaNews ? { nbaNews: input.nbaNews } : {}),
    ...(fo.quotes?.length ? { quotes: fo.quotes } : {}),
    ...(fo.offseason?.declinedRookieOptions ? { declinedRookieOptions: fo.offseason.declinedRookieOptions } : {}),
  });
  return {
    ...board,
    generatedAt: input.now.toISOString(),
    frontOffice: fo,
    sources: { myTeamAt: input.myTeamAt.toISOString(), ...(input.rosters ? { rostersAt: input.rosters.at.toISOString() } : {}), ...(input.capTables ? { capTablesAt: input.capTables.at.toISOString() } : {}), ...(input.league ? { valuesAt: input.league.at.toISOString() } : {}), valuesFrom: input.valuesFrom },
    ...(input.calendar ? { calendar: input.calendar } : {}),
  };
}

/** How far back the board looks for real-NBA contract news in the archived Fantrax reads. */
export const NBA_NEWS_DAYS = 180;

/**
 * The news lines of every archived Fantrax roster read since `since` (`fantrax-roster`: Kyle's plan and executor reads,
 * opponents, trade partners), one row per player per read, pulled out by the database so the full answers never load.
 */
export async function archivedFantraxNews(db: Db, since: Date): Promise<NewsRead[]> {
  const arr = (x: string) => sql.raw(`case when jsonb_typeof(${x}) = 'array' then ${x} else '[]'::jsonb end`);
  const res = (await db.execute(sql`
    select s.fetched_at as at, r->'scorer'->>'scorerId' as id, i->>'tooltip' as tip
    from snapshots s,
      jsonb_array_elements(${arr("s.payload->'response'->'tables'")}) t,
      jsonb_array_elements(${arr("t->'rows'")}) r,
      jsonb_array_elements(${arr("r->'scorer'->'icons'")}) i
    where s.league_id = 'hawks' and s.kind = 'fantrax-roster' and s.fetched_at >= ${since.toISOString()}
      and i->>'tooltip' ~ '^[A-Z][a-z]{2} [0-9]{1,2}, [0-9]{1,2}:[0-9]{2} [AP]M:'`)) as unknown as Array<{ at: Date | string; id: string | null; tip: string }> | { rows: Array<{ at: Date | string; id: string | null; tip: string }> };
  const rows = Array.isArray(res) ? res : res.rows;
  const reads = new Map<string, Map<string, Array<{ stamp: string; text: string }>>>();
  for (const r of rows) {
    if (!r.id) continue;
    const m = /^([A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} [AP]M):\s*(.+)$/s.exec(r.tip.trim());
    if (!m) continue;
    const at = new Date(r.at).toISOString();
    const players = reads.get(at) ?? new Map<string, Array<{ stamp: string; text: string }>>();
    players.set(r.id, [...(players.get(r.id) ?? []), { stamp: m[1]!, text: m[2]!.trim() }]);
    reads.set(at, players);
  }
  return [...reads].map(([at, players]) => ({ at: new Date(at), players: [...players].map(([id, notes]) => ({ id, notes })) }));
}

async function latestPayload<T>(db: Db, kind: string): Promise<{ payload: T; fetchedAt: Date } | undefined> {
  const [row] = await db.select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt }).from(snapshots).where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, kind))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  return row ? { payload: row.payload as T, fetchedAt: row.fetchedAt } : undefined;
}

/**
 * Builds and saves the board from the latest reads; `league` is tonight's map when the sweep calls it, else the
 * newest `hawks-league` snapshot (and the newest plan for Kyle's values when there is no map). Undefined without a
 * FODS read (no salaries, no board).
 */
export async function refreshContractBoard(db: Db, deps: { now: Date; ruleset: Ruleset; season: number; league?: BoardBuildInput["league"]; fo?: FrontOffice; calendar?: HawksCalendar }): Promise<ContractsSnapshot | undefined> {
  const cap = await latestPayload<{ page: FodsCapPage }>(db, "fods-my-team");
  if (!cap) return undefined;
  const rostersRead = await latestPayload<{ page?: FodsRostersPage; error?: string }>(db, "fods-rosters");
  const capRead = await latestPayload<{ teams: Array<{ name: string; teamId: string; page?: FodsCapPage; error?: string }>; html?: Record<string, string> }>(db, "fods-cap-tables");
  const capTables = capRead ? { teams: rereadCapTables(capRead.payload.teams, capRead.payload.html), at: capRead.fetchedAt } : undefined;
  let league = deps.league;
  if (!league) {
    const l = await latestPayload<{ myTeamId: string; values: Record<string, TeamValuesLike>; map?: Array<{ partial?: { read: number; of: number } }> }>(db, "hawks-league");
    // The league's size from the stored map's partial mark, so a line drawn from a partial map is marked here too
    // (audit BUG-131, BUG-233: this rebuild, after each salary read, left it unmarked).
    const of = l?.payload.map?.find((t) => t.partial)?.partial?.of;
    if (l) league = { values: l.payload.values, myTeamId: l.payload.myTeamId, at: l.fetchedAt, ...(of !== undefined ? { teams: of } : {}) };
  }
  let mine: TeamValuesLike | undefined = league?.values[league.myTeamId];
  let valuesFrom: ContractsSnapshot["sources"]["valuesFrom"] = mine ? "hawks-league" : "none";
  // A dynasty block without inputs (season 0, no values) is no dynasty block: the plan's may have one (audit BUG-020).
  if (!mine?.dynasty || knownSeason(mine.dynasty.currentSeason) === undefined) {
    const plan = await latestPayload<Omit<TeamValuesLike, "players"> & { roster?: Array<{ id: string; name: string }> }>(db, "hawks-plan");
    if (plan && ((plan.payload.dynasty && knownSeason(plan.payload.dynasty.currentSeason) !== undefined) || !mine)) {
      mine = { ros: plan.payload.ros, dynasty: plan.payload.dynasty, players: plan.payload.roster };
      valuesFrom = "hawks-plan";
    }
  }
  const calendar = deps.calendar ?? parseHawksCalendar(JSON.parse(readFileSync(repoFile("leagues/hawks/calendar.json"), "utf8")));
  const snap = buildBoardSnapshot({
    now: deps.now,
    page: cap.payload.page,
    myTeamAt: cap.fetchedAt,
    ...(mine ? { mine } : {}),
    ...(league ? { league } : {}),
    valuesFrom,
    ...(rostersRead ? { rosters: { ...rostersRead.payload, at: rostersRead.fetchedAt } } : {}),
    ...(capTables ? { capTables } : {}),
    ruleset: deps.ruleset,
    calendar,
    fo: deps.fo ?? frontOfficeConfig(),
    season: deps.season,
    nbaNews: mergeContractNews(contractNewsFromReads(await archivedFantraxNews(db, new Date(deps.now.getTime() - NBA_NEWS_DAYS * 86_400_000))), espnContractNews(await latestPayload<EspnNewsSnapshot>(db, ESPN_NEWS_KIND))),
  });
  await saveSnapshot(db, { leagueId: HAWKS, source: "fods", kind: "hawks-contracts", periodKey: snap.date, fetchedAt: deps.now, payload: snap });
  // Every team's contracts graded with the same rate and line (Kyle, Nov 30 2026: "League contracts page"): from the
  // nightly sweep only (its values are new; the salary read's rebuild would store the same ~270 KB again), and only
  // from cap tables that check out, so a month without a cap-table read keeps the last good page.
  if (capTables && deps.league && league) {
    const lc = buildLeagueContractsSnapshot({ now: deps.now, capTables, league, board: snap, ...(rostersRead?.payload.page ? { rosters: rostersRead.payload.page } : {}) });
    if (lc) await saveSnapshot(db, { leagueId: HAWKS, source: "fods", kind: LEAGUE_CONTRACTS_KIND, periodKey: snap.date, fetchedAt: deps.now, payload: lc });
  }
  return snap;
}

export const LEAGUE_CONTRACTS_KIND = "hawks-league-contracts";
export type { LeagueContractsSnapshot };


/**
 * Every team's contracts from the cap tables that check out, graded against tonight's values with the board's rate and
 * starter line; undefined when fewer than `RATE_MIN_CAP_TABLES` tables check out.
 */
export function buildLeagueContractsSnapshot(input: { now: Date; capTables: NonNullable<BoardBuildInput["capTables"]>; league: NonNullable<BoardBuildInput["league"]>; board: ContractBoard; rosters?: FodsRostersPage }): LeagueContractsSnapshot | undefined {
  const good = input.capTables.teams.filter((t) => t.page?.units.length && !t.error);
  if (good.length < RATE_MIN_CAP_TABLES) return undefined;
  const nowTeam = new Map<string, string>();
  for (const t of input.rosters?.teams ?? []) for (const c of t.contracts) nowTeam.set(nbaNameKey(c.name), t.name);
  const payrollOf = new Map((input.rosters?.teams ?? []).filter((t) => t.payroll !== undefined).map((t) => [franchiseKey(t.name), t.payroll!]));
  const k = Math.max(0, input.board.competeSeason - input.board.currentSeason);
  const line = input.board.starterLine;
  const lc = leagueContracts({
    currentSeason: seasonText(input.board.currentSeason),
    teams: good.map((t) => {
      const page = t.page!;
      const payroll = payrollOf.get(franchiseKey(t.name)) ?? page.payroll;
      return {
        name: t.name,
        ...(payroll !== undefined ? { payroll } : {}),
        contracts: page.units.flatMap((u) => u.contracts).map((c) => ({ name: c.name, unit: c.unit, ...(c.position ? { position: c.position } : {}), ...(c.acquired ? { acquired: c.acquired } : {}), years: c.years })),
        dead: page.deadMoney ?? [],
      };
    }),
    values: Object.values(input.league.values).map((v) => ({ team: v.teamName ?? v.teamId ?? "", values: boardValues(v) })),
    ...(input.board.rate ? { rate: input.board.rate } : {}),
    ...(line ? { starterLine: { season: line.season, value: line.value, k } } : {}),
    teamNow: (name) => nowTeam.get(nbaNameKey(name)),
  });
  return {
    ...lc,
    generatedAt: input.now.toISOString(),
    ...(input.board.rate ? { rate: input.board.rate } : {}),
    ...(line ? { starterLine: { season: line.season, value: line.value } } : {}),
    sources: { capTablesAt: input.capTables.at.toISOString(), valuesAt: input.league.at.toISOString(), teams: good.length, of: input.capTables.teams.length },
  };
}

// ---- Real-NBA contract news: the bad-news push (Kyle, Nov 22 2026: "Bad news only") ----

export const NBA_NEWS_PUSHED_KIND = "hawks-nba-news-pushed";
/** The moves that push: a real team declining his option, waiving him, or his going overseas. */
export const NBA_NEWS_PUSH_KINDS: ReadonlySet<string> = new Set(["option-declined", "waived", "overseas"]);
/** A note dated more than this many days before the read is old news: marked, not pushed (the first run after a deploy). */
export const NBA_NEWS_PUSH_MAX_AGE_DAYS = 3;

/** The players of a raw getTeamRosterInfo answer with their Fantrax news lines (`fantraxNews` on each row's icons). */
export function newsInRosterData(data: unknown): Array<{ id: string; name: string; notes: FantraxNewsNote[] }> {
  const tables = (data as { tables?: Array<{ rows?: Array<{ scorer?: { scorerId?: string; name?: string; icons?: unknown } }> }> })?.tables;
  const out: Array<{ id: string; name: string; notes: FantraxNewsNote[] }> = [];
  for (const t of Array.isArray(tables) ? tables : []) for (const r of Array.isArray(t.rows) ? t.rows : []) if (r.scorer?.scorerId) out.push({ id: r.scorer.scorerId, name: r.scorer.name ?? r.scorer.scorerId, notes: fantraxNews(r.scorer.icons) });
  return out;
}

/** One note to push or not: its once-only key, the player, and what the source said. */
interface PushCandidate {
  key: string;
  name: string;
  kind: NbaContractNote["kind"];
  /** "YYYY-MM-DD", or undefined when the stamp could not be read (marked, never pushed). */
  day: string | undefined;
  source: "Fantrax" | "ESPN";
  stamp: string;
  text: string;
}

/** The pushes for bad notes, once each (`hawks-nba-news-pushed`); old ones (over 3 days) marked; a failed push tried again. */
async function pushBadNews(db: Db, now: Date, candidates: readonly PushCandidate[], notify: (p: ReminderPush) => Promise<void>): Promise<{ pushed: number; marked: number; failed: number }> {
  const out = { pushed: 0, marked: 0, failed: 0 };
  const sent = await latestPayload<{ ids: string[] }>(db, NBA_NEWS_PUSHED_KIND);
  const done = new Set(sent?.payload.ids ?? []);
  const fresh: string[] = [];
  const today = pacificDay(now);
  for (const c of candidates) {
    if (!NBA_NEWS_PUSH_KINDS.has(c.kind) || done.has(c.key) || fresh.includes(c.key)) continue;
    if (!c.day || daysUntil(c.day, today) > NBA_NEWS_PUSH_MAX_AGE_DAYS) {
      fresh.push(c.key);
      out.marked++;
      continue;
    }
    try {
      await notify({ title: `Hawks: ${c.name}, real NBA: ${NBA_CONTRACT_LABEL[c.kind]}`, body: `${c.source}, ${c.stamp}: ${c.text}\nHis league contract and its next decision are on the Cap tab.`, path: "/l/hawks/cap" });
      fresh.push(c.key);
      out.pushed++;
    } catch {
      out.failed++;
    }
  }
  if (fresh.length) await saveSnapshot(db, { leagueId: HAWKS, source: "worker", kind: NBA_NEWS_PUSHED_KIND, periodKey: today, fetchedAt: now, payload: { ids: [...done, ...fresh] } });
  return out;
}

/**
 * One push for each bad contract note on Kyle's roster read just now (an option declined, a waiver, a move overseas),
 * once per note (`hawks-nba-news-pushed`); a note dated more than 3 days back is marked without a push. A push is
 * marked only once delivered, so one that fails is tried at the next read. Kyle's own words: "Bad news only".
 */
export async function nbaNewsPushes(db: Db, deps: { now: Date; players: ReadonlyArray<{ id: string; name: string; notes: readonly FantraxNewsNote[] }>; notify: (p: ReminderPush) => Promise<void> }): Promise<{ pushed: number; marked: number; failed: number }> {
  const candidates: PushCandidate[] = [];
  for (const p of deps.players)
    for (const n of p.notes) {
      const kind = classifyContractNote(n.text);
      if (kind) candidates.push({ key: `${p.id}|${n.stamp}|${n.text}`, name: p.name, kind, day: noteDay(n.stamp, deps.now), source: "Fantrax", stamp: n.stamp, text: n.text });
    }
  return pushBadNews(db, deps.now, candidates, deps.notify);
}

// ---- ESPN's headline news, nightly (Kyle, Nov 22 2026: "Add ESPN nightly") ----

export const ESPN_NEWS_KIND = "espn-athlete-news";

export interface EspnNewsSnapshot {
  fetchedAt: string;
  players: Array<{ fantraxId: string; espnId: string; name: string; items: EspnAthleteNews[] }>;
  /** A player whose overview could not be read tonight (the error), or who has no ESPN id (no read). */
  errors: Array<{ fantraxId: string; name: string; error: string }>;
}

/** The ESPN snapshot's contract notes by Fantrax id (`contractNewsFromEspn`). */
export function espnContractNews(snap: { payload: EspnNewsSnapshot; fetchedAt: Date } | undefined): Record<string, NbaContractNote[]> {
  const out: Record<string, NbaContractNote[]> = {};
  for (const p of snap?.payload.players ?? []) {
    const notes = contractNewsFromEspn(p.items, p.name, snap!.fetchedAt);
    if (notes.length) out[p.fantraxId] = notes;
  }
  return out;
}

/**
 * Tonight's read of ESPN's overview for each of Kyle's players with an ESPN id, all in one Browserless connection
 * (`fetchJsons`), saved as `espn-athlete-news`, then the bad-news pushes for its contract headlines (the same once-only
 * list as Fantrax's lines). Never throws on a player: his error is kept and the others go on.
 */
export async function readEspnPlayerNews(db: Db, deps: { now: Date; players: ReadonlyArray<{ id: string; name: string; espnId?: string }>; fetchJsons: (urls: string[]) => Promise<Array<{ url: string; json?: unknown; error?: string }>>; notify: (p: ReminderPush) => Promise<void> }): Promise<{ read: number; failed: number; pushed: number }> {
  const withId = deps.players.filter((p) => p.espnId);
  const snap: EspnNewsSnapshot = { fetchedAt: deps.now.toISOString(), players: [], errors: deps.players.filter((p) => !p.espnId).map((p) => ({ fantraxId: p.id, name: p.name, error: "no ESPN id" })) };
  const results = withId.length ? await deps.fetchJsons(withId.map((p) => espnAthleteOverviewUrl(p.espnId!))) : [];
  withId.forEach((p, i) => {
    const r = results[i];
    const items = r?.json !== undefined ? parseEspnAthleteNews(r.json) : undefined;
    if (items) snap.players.push({ fantraxId: p.id, espnId: p.espnId!, name: p.name, items });
    else snap.errors.push({ fantraxId: p.id, name: p.name, error: r?.error ?? "ESPN's answer had no news list" });
  });
  await saveSnapshot(db, { leagueId: HAWKS, source: "espn", kind: ESPN_NEWS_KIND, periodKey: pacificDay(deps.now), fetchedAt: deps.now, payload: snap });
  const candidates: PushCandidate[] = [];
  for (const p of snap.players)
    for (const n of contractNewsFromEspn(p.items, p.name, deps.now)) candidates.push({ key: `espn|${p.espnId}|${n.date}|${n.text}`, name: p.name, kind: n.kind, day: n.date, source: "ESPN", stamp: n.stamp, text: n.text });
  const pushed = await pushBadNews(db, deps.now, candidates, deps.notify);
  return { read: snap.players.length, failed: snap.errors.length, pushed: pushed.pushed };
}

// ---- Reminders: push + to-do (Kyle, Oct 28 2026) ----

export interface ReminderPush {
  title: string;
  body: string;
  /** The site page the push opens (the Cap tab). */
  path: string;
}

const SHORT_TITLE: Record<string, string> = { "final-year-extensions": "the extension deadline", "trade-deadline": "the trade deadline" };
const dayText = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const THREE_DAY = "3-day reminder";
/** On a row whose first push has not reached Kyle yet; `FIRST_SENT` once it has (audit BUG-059). */
const FIRST_PENDING = "first reminder due";
const FIRST_SENT = "first reminder pushed";

function pushFor(deadline: { id: string; date: string; title: string }, daysLeft: number, lines: readonly string[], again: boolean): ReminderPush {
  const when = daysLeft === 0 ? "today" : daysLeft === 1 ? "tomorrow" : `in ${daysLeft} days`;
  const shown = lines.slice(0, 6);
  const more = lines.length - shown.length;
  return {
    title: `Hawks: ${SHORT_TITLE[deadline.id] ?? deadline.title} is ${dayText(deadline.date)} (${when})`,
    body: [...shown, ...(more > 0 ? [`and ${more} more`] : []), again ? "Still open on your to-do: decide, post on WordPress if you act, then Done or Skip." : "On your to-do: decide, post on WordPress if you act, then Done or Skip. The board is on the Cap tab."].join("\n"),
    path: "/l/hawks/cap",
  };
}

/**
 * The reminders for every deadline on the latest board: rows and the first push from `daysBefore`'s largest, the
 * second push from its smallest; rows of a passed deadline expire, and a row whose player left the board's list is
 * cancelled. Safe to run many times a day: the ledger's idempotency key and the push notes make each step happen once.
 * A push is noted only once it was delivered (audit BUG-059: the rows and the 3-day note used to be written first, so
 * a push that failed was never tried again); one that fails is counted in `failed` and tried at the next run.
 */
export async function contractReminders(db: Db, deps: { now: Date; notify: (p: ReminderPush) => Promise<void> }): Promise<{ created: number; pushes: number; expired: number; cancelled: number; failed: number; errors: string[] }> {
  const out = { created: 0, pushes: 0, expired: 0, cancelled: 0, failed: 0, errors: [] as string[] };
  const today = pacificDay(deps.now);
  const open = await db
    .select({ id: actions.id, payload: actions.payload, periodKey: actions.periodKey, explanation: actions.explanation })
    .from(actions)
    .where(and(eq(actions.leagueId, HAWKS), eq(actions.type, "contract"), eq(actions.status, "alerted")));
  const payloadOf = (p: unknown) => (p ?? {}) as { deadline?: string; player?: string };

  // Rows of a deadline now past expire (only the board's deadline rows: a drafted signing is a contract row too). First,
  // before any return below (audit BUG-018 of Dec 27): with no board on record or both reminder switches off, a passed
  // deadline's rows still close.
  for (const r of open.filter((x) => payloadOf(x.payload).deadline)) {
    // Any season prefix, so a row keyed `0-<date>` (audit BUG-020) expires too.
    const date = r.periodKey.replace(/^\d+-(?=\d{4}-\d{2}-\d{2}$)/, "");
    if (/^\d{4}-\d{2}-\d{2}$/.test(date) && daysUntil(today, date) < 0) {
      const t = await transition(db, { actionId: r.id, from: "alerted", to: "expired", actor: CONTRACTS_ACTOR, note: `the deadline (${date}) passed` });
      if (t.ok) out.expired++;
    }
  }

  const latest = await latestPayload<ContractsSnapshot>(db, "hawks-contracts");
  if (!latest) return out;
  const board = latest.payload;
  const fo = board.frontOffice;
  if (!fo.reminders.todo && !fo.reminders.push) return out;
  // The rows' key: a real season only. A board built while the dynasty inputs failed says 0 (audit BUG-020); the
  // season then comes from today's date, the same one NBA_SEASON names.
  const season = knownSeason(board.currentSeason) ?? nbaSeasonOfDay(today);
  const first = Math.max(...fo.reminders.daysBefore);
  const second = Math.min(...fo.reminders.daysBefore);

  for (const d of board.deadlines) {
    const daysLeft = daysUntil(today, d.date);
    if (daysLeft < 0 || daysLeft > first) continue;
    const periodKey = `${season}-${d.date}`;
    for (const item of d.items) {
      const summary = item.text;
      const recorded = await recordIntent(db, {
        leagueId: HAWKS,
        period: { season, date: d.date },
        type: "contract",
        payload: { deadline: d.id, player: item.cardId },
        actor: CONTRACTS_ACTOR,
        note: `the contracts board's ${first}-day reminder`,
        explanation: { summary, todo: "Decide; if you act, post it on WordPress (an extension through his agent first), then tap Done. Skip if you let it pass.", deadline: { id: d.id, date: d.date, title: d.title }, call: item.call, name: item.name },
        // A card back on the list after a night off it (its call flipped, a partial map moved the line): the row the
        // board cancelled is made again as a new one, to-do and pushes alike (audit BUG-166). Never a row Kyle closed
        // himself (Done, Skip): only the board's own cancel reopens.
        reopenTerminal: (existing, ending) => existing.status === "cancelled" && ending?.actor === CONTRACTS_ACTOR,
      });
      if (recorded.created) {
        await transition(db, { actionId: recorded.action.id, from: "proposed", to: "alerted", actor: CONTRACTS_ACTOR, note: "on Kyle's to-do (by hand: Done / Skip)" });
        // Its first push is owed until one is delivered (noted below, after the push).
        if (fo.reminders.push) await recordNote(db, { actionId: recorded.action.id, status: "alerted", actor: CONTRACTS_ACTOR, note: FIRST_PENDING });
        out.created++;
      } else if (recorded.action.status === "alerted" && (recorded.action.explanation as { summary?: string } | null)?.summary !== summary) {
        // The board's call changed since the row went up: the to-do shows today's text.
        await db.update(actions).set({ explanation: { ...((recorded.action.explanation as object) ?? {}), summary } }).where(and(eq(actions.id, recorded.action.id), eq(actions.status, "alerted")));
      }
    }
    // A player no longer on this deadline's list (traded, extended, the call changed): his open row is cancelled.
    const keep = new Set(d.items.map((i) => i.cardId));
    for (const r of open.filter((x) => payloadOf(x.payload).deadline === d.id && !keep.has(payloadOf(x.payload).player ?? ""))) {
      const t = await transition(db, { actionId: r.id, from: "alerted", to: "cancelled", actor: CONTRACTS_ACTOR, note: "no longer on the contracts board's list for this deadline" });
      if (t.ok) out.cancelled++;
    }
    // The same reminder keyed on another season (`0-<date>`, from a board built without dynasty inputs) is a duplicate
    // of the row just recorded under the real season: cancelled, so the to-do lists each decision once (audit BUG-020).
    for (const r of open.filter((x) => payloadOf(x.payload).deadline === d.id && x.periodKey !== periodKey && x.periodKey.endsWith(`-${d.date}`) && keep.has(payloadOf(x.payload).player ?? ""))) {
      const t = await transition(db, { actionId: r.id, from: "alerted", to: "cancelled", actor: CONTRACTS_ACTOR, note: `a duplicate of the reminder for season ${season} (keyed ${r.periodKey})` });
      if (t.ok) out.cancelled++;
    }
    if (!fo.reminders.push) continue;
    // This deadline's rows only: a drafted signing or a fee owed (`hawks-fees.ts`) is a contract row too, and can share the day.
    const rows = (
      await db
        .select({ id: actions.id, explanation: actions.explanation, payload: actions.payload })
        .from(actions)
        .where(and(eq(actions.leagueId, HAWKS), eq(actions.type, "contract"), eq(actions.status, "alerted"), eq(actions.periodKey, periodKey)))
    ).filter((r) => payloadOf(r.payload).deadline === d.id);
    if (!rows.length) continue;
    const notes = await db
      .select({ actionId: actionEvents.actionId, note: actionEvents.note })
      .from(actionEvents)
      .where(and(inArray(actionEvents.actionId, rows.map((r) => r.id)), inArray(actionEvents.note, [FIRST_PENDING, FIRST_SENT, THREE_DAY])));
    const has = (id: string, note: string) => notes.some((n) => n.actionId === id && n.note === note);
    // The first push is owed by a row noted pending and never pushed (a row from before these notes had its push).
    const needsFirst = rows.filter((r) => has(r.id, FIRST_PENDING) && !has(r.id, FIRST_SENT) && !has(r.id, THREE_DAY)).map((r) => r.id);
    const needsSecond = daysLeft <= second ? rows.filter((r) => !has(r.id, THREE_DAY)).map((r) => r.id) : [];
    const due = [...new Set([...needsFirst, ...needsSecond])];
    if (!due.length) continue;
    const lines = due.map((id) => (rows.find((r) => r.id === id)?.explanation as { summary?: string } | null)?.summary ?? "");
    try {
      await deps.notify(pushFor(d, daysLeft, lines, needsFirst.length === 0));
    } catch (e) {
      // Nothing noted: the next run (each Hawks plan run) tries this push again.
      out.failed++;
      out.errors.push(`${d.id}: ${(e as Error).message}`);
      continue;
    }
    out.pushes++;
    for (const id of needsFirst) await recordNote(db, { actionId: id, status: "alerted", actor: CONTRACTS_ACTOR, note: FIRST_SENT });
    // Inside the second window this push was also the 3-day one, for every row it listed.
    if (daysLeft <= second) for (const id of due) await recordNote(db, { actionId: id, status: "alerted", actor: CONTRACTS_ACTOR, note: THREE_DAY });
  }
  return out;
}
