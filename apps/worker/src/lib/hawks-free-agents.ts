/**
 * Hawks free agents in the worker (Kyle, Oct 28 2026; docs/FREE-AGENTS.md). The nightly league sweep reads Fantrax's
 * free-agent pool in its one Browserless session (`fetchFreeAgents`, unverified: its first page is archived weekly as a
 * `fantrax-players` snapshot until a real answer is checked), drops anyone on the 30 rosters it read, values the rest
 * exactly as the Hawks' own players (`hawksTeamValues`), and saves a `hawks-free-agents` snapshot with the two lists
 * (`@fa/planner` `freeAgentLists`). When Fantrax's list cannot be read, ESPN's NBA rosters minus every rostered player
 * stand in, but only when all 30 rosters were read (a team not read would make its players look free).
 * `freeAgentPush` (each Hawks plan run, the 9 AM one first) pushes a free agent who would start, once per player.
 * Namesakes (Oct 29 2026: a guard on no NBA team called "Jalen Johnson" was valued from the Hawks star's record): the
 * pool's name matches go through `@fa/planner` `NameGuard` (no ESPN player a rostered one holds; none on an NBA team for
 * a player Fantrax shows on none), and a list built before the guard never pushes.
 * Nothing is signed here: Kyle makes every signing through the agent or the G-League bid, and posts it on WordPress.
 */
import type { FodsCapPage } from "@fa/connector-fods";
import type { FantraxPlayer, FantraxRoster, PoolPlayer } from "@fa/connector-fantrax";
import { type Db, snapshots } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import { type FreeAgentInput, type FreeAgentLists, type HawksRosterState, fodsPayroll, freeAgentLists, pacificDay, starterLine } from "@fa/planner";
import type { Cap, Ruleset } from "@fa/rules";
import { and, desc, eq, gte } from "drizzle-orm";
import type { DynastyFit, NbaFit } from "@fa/models";
import { type NameGuard, type NbaIdCrosswalk, dynastyPlayerInputs, resolveNbaIds } from "@fa/planner";
import { type HawksSources, type HawksTeamValues, hawksTeamValues, tradeWindow } from "./hawks";
import { boardValues, knownSeason, nbaSeasonOfDay, seasonPace } from "./hawks-contracts";

export const HAWKS = "hawks";
export const FREE_AGENT_TEAM = "free-agents";

export interface FreeAgentsSnapshot {
  date: string;
  generatedAt: string;
  /** Where the list came from: Fantrax's own pool, or ESPN's rosters minus every rostered player. */
  source: "fantrax" | "espn";
  sourceNote: string;
  myName: string;
  competeSeason: number;
  starterLine?: number;
  /**
   * The line drawn from fewer teams than the league has (rosters not read tonight: audit BUG-131): 6 per team read, so
   * "would start" is against a partial map, and the list and its push say so.
   */
  starterLinePartial?: { read: number; of: number };
  lists: FreeAgentLists;
  /** Pool players the name guard left unvalued, and why; on every list built since the guard (Oct 29 2026). */
  namesakes?: Array<{ id: string; name: string; reason: string }>;
}

/** Pool players as a pseudo-roster (everyone on the reserve), so `hawksTeamValues` values them like a real team. */
export function poolRoster(pool: readonly PoolPlayer[], period: number): FantraxRoster {
  const players: FantraxPlayer[] = pool.map((p) => ({
    scorerId: p.scorerId,
    name: p.name,
    ...(p.nbaTeam ? { nbaTeam: p.nbaTeam } : {}),
    position: p.position,
    positions: p.positions.length ? p.positions : ["G"],
    status: "reserve",
    statusId: "2",
    posId: "",
    posCode: "",
    eligiblePosIds: [],
    eligibleStatusIds: [],
    opponent: "",
    minorsEligible: p.minorsEligible,
    locked: false,
    ...(p.tag ? { tag: p.tag } : {}),
  }));
  return { teamId: FREE_AGENT_TEAM, period, players, statusTotals: [], opponentTeamIds: [], teams: [{ id: FREE_AGENT_TEAM, name: "Free agents", shortName: "FA" }], picks: [] };
}

const ESPN_POS: Record<string, string[]> = { PG: ["G"], SG: ["G"], G: ["G"], SF: ["F"], PF: ["F"], F: ["F"], C: ["C"], "F-C": ["F", "C"], "G-F": ["G", "F"] };

/** The stand-in pool: ESPN's NBA rosters minus every rostered player (by ESPN id); ids "espn:<athleteId>". */
export function espnPool(sources: HawksSources, rosteredAthletes: ReadonlySet<string>): PoolPlayer[] {
  return sources.espnRosters
    .filter((r) => r.team && !rosteredAthletes.has(r.athleteId))
    .map((r) => ({ scorerId: `espn:${r.athleteId}`, name: r.name, nbaTeam: r.team, position: r.position, positions: ESPN_POS[r.position] ?? ["G"], minorsEligible: false }));
}

/**
 * The ESPN ids the rostered players resolve to (the crosswalk, a unique name on ESPN's rosters, else a unique name in
 * the past seasons' lines, as `hawksTeamValues` resolves them): no free agent's name may take one.
 */
export function heldAthletes(players: ReadonlyArray<{ id: string; name: string }>, sources: HawksSources, opts: { crosswalk?: NbaIdCrosswalk; aliases?: Record<string, string> }): Set<string> {
  const ids = resolveNbaIds(players, sources.espnRosters, opts);
  const resolved = players.map((p) => ({ ...p, athleteId: ids.get(p.id)?.athleteId }));
  const all = sources.dynasty ? dynastyPlayerInputs(resolved, { dynasty: sources.dynasty, espnRosters: sources.espnRosters, history: sources.history }, opts.aliases) : resolved;
  return new Set(all.map((p) => p.athleteId).filter((x): x is string => !!x));
}

/** The pool's name guard: every held ESPN id, and the pool players Fantrax shows on no NBA team. */
export function poolGuard(pool: readonly PoolPlayer[], held: ReadonlySet<string>): NameGuard {
  return { taken: held, noTeam: new Set(pool.filter((p) => !p.nbaTeam).map((p) => p.scorerId)) };
}

/** NBA games we can count (this season + the dynasty's past seasons), and whether that is his whole career. */
export function nbaGames(athleteId: string | undefined, sources: HawksSources): FreeAgentInput["nbaGames"] {
  if (!athleteId) return undefined;
  const past = sources.dynasty ? [...sources.dynasty.seasons.values()] : [];
  const games = (sources.history.get(athleteId)?.filter((g) => !g.dnp && (g.stats.min ?? 0) > 0).length ?? 0) + past.reduce((s, season) => s + (season.lines.get(athleteId)?.games ?? 0), 0);
  const exp = sources.espnRosters.find((r) => r.athleteId === athleteId)?.experienceYears;
  return { games, complete: exp !== undefined && exp <= past.length };
}

/** The values of the pool's players as the lists' inputs (an ESPN id for the games count comes from the values' match). */
export function freeAgentInputs(values: HawksTeamValues, sources: HawksSources, athleteOf: (id: string) => string | undefined, pool: readonly PoolPlayer[]): FreeAgentInput[] {
  const out: FreeAgentInput[] = [];
  for (const v of boardValues(values)) {
    const r = values.ros.find((x) => x.id === v.id);
    const p = pool.find((x) => x.scorerId === v.id);
    if (!r || !p || !v.id) continue;
    const games = nbaGames(athleteOf(v.id), sources);
    out.push({
      id: v.id,
      name: v.name,
      positions: p.positions,
      ...(p.nbaTeam ? { nbaTeam: p.nbaTeam } : {}),
      ...(v.age !== undefined ? { age: v.age } : {}),
      ros: r.ros,
      perGame: r.perGame,
      seasons: [seasonPace(r), ...v.seasons.slice(1)],
      ...(v.flags?.length ? { flags: v.flags } : {}),
      ...(p.tag ? { tag: p.tag.label } : {}),
      ...(games ? { nbaGames: games } : {}),
    });
  }
  return out;
}

/**
 * The Hawks' roster and cap state: FODS's capacities and cap figures when read, else Fantrax's counts. The payroll is
 * FODS's own count (its space to the lines) when the rules' cap is given (Kyle's "Payroll fix", Dec 3 2026).
 */
export function rosterState(mine: HawksTeamValues, seasons: number, cap: FodsCapPage | undefined, rules?: Cap): HawksRosterState {
  const assets = mine.players.map((p) => {
    const ros = mine.ros.find((r) => r.id === p.id)?.ros ?? 0;
    const d = mine.dynasty?.values.find((x) => x.id === p.id);
    return { id: p.id, name: p.name, values: [p.status === "minors" ? 0 : ros, ...Array.from({ length: seasons - 1 }, (_, i) => d?.later[i] ?? 0)], main: p.status !== "minors", ...(p.status === "ir" ? { ir: true } : {}) };
  });
  const capacity = (re: RegExp) => Object.entries(cap?.capacity ?? {}).find(([k]) => re.test(k))?.[1];
  const main15 = capacity(/15-MAN/i);
  const twoWay = capacity(/TWO-WAY/i);
  const gl = capacity(/G-LEAGUE/i);
  const mainUsed = mine.players.filter((p) => p.status === "active" || p.status === "reserve").length;
  const minors = mine.players.filter((p) => p.status === "minors").length;
  const payroll = cap && rules ? fodsPayroll(cap, rules) : cap?.payroll;
  return {
    assets,
    main: main15 ?? { used: mainUsed, max: 15 },
    ...(twoWay ? { twoWay } : {}),
    gLeague: { ...(gl ?? { used: minors, max: 10 }), ...(cap?.gLeagueBudget !== undefined ? { budget: cap.gLeagueBudget } : {}) },
    ...(payroll !== undefined ? { cap: { payroll, ...(cap?.bae ? { bae: cap.bae } : {}), ...(cap?.mle ? { mle: cap.mle } : {}) } } : {}),
  };
}

async function latestPayload<T>(db: Db, kind: string): Promise<{ payload: T; fetchedAt: Date } | undefined> {
  const [row] = await db.select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt }).from(snapshots).where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, kind))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  return row ? { payload: row.payload as T, fetchedAt: row.fetchedAt } : undefined;
}

/** Whether a raw Fantrax players page was archived in the last week (kept until the parser is checked on one). */
export async function rawPoolKeptSince(db: Db, since: Date): Promise<boolean> {
  const rows = await db.select({ id: snapshots.id }).from(snapshots).where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, "fantrax-players"), gte(snapshots.fetchedAt, since))).limit(1);
  return rows.length > 0;
}

export interface FreeAgentBuild {
  now: Date;
  date: string;
  /** Fantrax's pool when it was read; its error otherwise. */
  pool?: PoolPlayer[];
  poolError?: string;
  /** Every team's values tonight (mine included) and the teams not read. */
  values: readonly HawksTeamValues[];
  myTeamId: string;
  failures: number;
  sources: HawksSources;
  ruleset: Ruleset;
  fit: NbaFit;
  crosswalk?: NbaIdCrosswalk;
  aliases?: Record<string, string>;
  dynastyFit: DynastyFit;
  competeSeason: number;
  perList: number;
  gLeagueClaimsInSeason: boolean;
  period: number;
}

/** The two lists from tonight's reads; undefined (with why) when there is no pool to value. */
export async function buildFreeAgents(db: Db, b: FreeAgentBuild): Promise<{ snapshot?: FreeAgentsSnapshot; note: string }> {
  const rostered = new Set(b.values.flatMap((v) => v.players.map((p) => p.id)));
  const held = heldAthletes(b.values.flatMap((v) => v.players.map((p) => ({ id: p.id, name: p.name }))), b.sources, { crosswalk: b.crosswalk, aliases: b.aliases });
  let pool: PoolPlayer[];
  let source: FreeAgentsSnapshot["source"];
  let sourceNote: string;
  if (b.pool) {
    pool = b.pool.filter((p) => !rostered.has(p.scorerId));
    source = "fantrax";
    sourceNote = `Fantrax's free-agent list (${b.pool.length} read${b.pool.length > pool.length ? `; ${b.pool.length - pool.length} on a roster tonight left out` : ""})`;
  } else if (b.failures === 0) {
    pool = espnPool(b.sources, held);
    source = "espn";
    sourceNote = `ESPN's NBA rosters minus every rostered player (Fantrax's list not read: ${b.poolError ?? "unknown"}); check a player is free on Fantrax before you act`;
  } else return { note: `no free-agent list: Fantrax's was not read (${b.poolError ?? "unknown"}) and ${b.failures} rosters were not read, so ESPN's rosters cannot stand in` };
  const guard = poolGuard(pool, held);
  const valued = hawksTeamValues({ roster: poolRoster(pool, b.period), sources: b.sources, fit: b.fit, date: b.date, crosswalk: b.crosswalk, aliases: b.aliases, dynastyFit: b.dynastyFit, guard });
  const resolved = resolveNbaIds(pool.filter((p) => !p.scorerId.startsWith("espn:")).map((p) => ({ id: p.scorerId, name: p.name })), b.sources.espnRosters, { crosswalk: b.crosswalk, aliases: b.aliases, guard });
  const athleteOf = (id: string) => (id.startsWith("espn:") ? id.slice(5) : resolved.get(id)?.athleteId);
  const inputs = freeAgentInputs(valued, b.sources, athleteOf, pool);
  const mine = b.values.find((v) => v.teamId === b.myTeamId)!;
  const seasons = b.dynastyFit.window.seasons;
  const cap = (await latestPayload<{ page: FodsCapPage }>(db, "fods-my-team"))?.payload.page;
  // 0 (a dynasty block without inputs) is no season (audit BUG-020): the sources' own season, else today's.
  const currentSeason = knownSeason(mine.dynasty?.currentSeason) ?? knownSeason(b.sources.dynasty?.currentSeason) ?? knownSeason(b.sources.season) ?? nbaSeasonOfDay(b.date);
  const k = Math.max(0, b.competeSeason - currentSeason);
  const line = starterLine(b.values.flatMap((v) => boardValues(v)), k, "compete", 6 * b.values.length);
  // Rosters not read tonight: the line is the 6-per-team one among the teams read, marked (audit BUG-131).
  const linePartial = line && b.failures > 0 ? { read: b.values.length, of: b.values.length + b.failures } : undefined;
  const lists = freeAgentLists(inputs, rosterState(mine, seasons, cap, b.ruleset.cap), {
    currentSeason,
    competeSeason: b.competeSeason,
    ...(line ? { starterLine: line.value } : {}),
    gamesLeft: Math.max(0, ...mine.ros.map((r) => r.gamesRemaining)),
    seasons,
    decay: b.dynastyFit.window.decay,
    // Kyle's trade weights (Nov 5 2026: the free agents' window gain reads the seasons as the trade grades do).
    ...(tradeWindow(b.dynastyFit.window).weights ? { weights: tradeWindow(b.dynastyFit.window).weights } : {}),
    date: pacificDay(b.now),
    perList: b.perList,
    ...(b.ruleset.cap ? { cap: b.ruleset.cap } : {}),
    gLeagueClaimsInSeason: b.gLeagueClaimsInSeason,
  });
  const namesakes = valued.namesakes ?? [];
  if (namesakes.length) lists.notes.push(`Not valued, ${namesakes.length === 1 ? "a namesake" : "namesakes"}: ${namesakes.map((n) => `${n.name} (${n.reason})`).join("; ")}.`);
  const snapshot: FreeAgentsSnapshot = { date: b.date, generatedAt: b.now.toISOString(), source, sourceNote, myName: mine.teamName, competeSeason: b.competeSeason, ...(line ? { starterLine: Math.round(line.value) } : {}), ...(linePartial ? { starterLinePartial: linePartial } : {}), lists, namesakes };
  await saveSnapshot(db, { leagueId: HAWKS, source, kind: "hawks-free-agents", periodKey: b.date, fetchedAt: b.now, payload: snapshot });
  return { snapshot, note: `free agents: ${inputs.length} valued (${source}); ${lists.helpNow.filter((p) => p.wouldStart).length} would start${linePartial ? ` (a line from ${linePartial.read} of ${linePartial.of} teams read)` : ""}${namesakes.length ? `; ${namesakes.length} namesake${namesakes.length === 1 ? "" : "s"} not valued` : ""}` };
}

// ---- The push: a free agent who would start, once per player (Kyle, Oct 28 2026) ----

export interface FreeAgentPush {
  title: string;
  body: string;
  path: string;
}

/** Pushes the free agents of the latest list who would start and were never pushed; records them. */
export async function freeAgentPush(db: Db, deps: { now: Date; notify: (p: FreeAgentPush) => Promise<void> }): Promise<{ pushed: string[] }> {
  const latest = await latestPayload<FreeAgentsSnapshot>(db, "hawks-free-agents");
  // A list built before the namesake guard (Oct 29 2026) never pushes: its "would start" may be a namesake's.
  if (!latest?.payload.namesakes) return { pushed: [] };
  const sent = await latestPayload<{ ids: string[] }>(db, "hawks-fa-pushed");
  const done = new Set(sent?.payload.ids ?? []);
  const due = latest.payload.lists.helpNow.filter((p) => p.wouldStart && !done.has(p.id));
  if (!due.length) return { pushed: [] };
  const line = (p: (typeof due)[number]) => `${p.name}${p.nbaTeam ? ` (${p.nbaTeam}, ${p.positions.join("/")})` : ""}: ${p.perGame.toFixed(1)} points a game expected, +${p.nowGain.toFixed(2)} lineup points a game for you${p.best ? `; route: ${p.best === "two-way" ? "a two-way (check he wasn't drafted in this league)" : p.best === "g-league" ? "a G-League claim" : "a standard contract through his agent"}` : ""}`;
  await deps.notify({
    title: due.length === 1 ? `Hawks: a free agent would start for you` : `Hawks: ${due.length} free agents would start for you`,
    body: [
      ...due.slice(0, 4).map(line),
      ...(due.length > 4 ? [`and ${due.length - 4} more`] : []),
      ...(latest.payload.starterLinePartial ? [`The starter line is from a partial league map (${latest.payload.starterLinePartial.read} of ${latest.payload.starterLinePartial.of} teams read tonight).`] : []),
      `From ${latest.payload.sourceNote.split(" (")[0]}. The League tab has both lists; 👍 drafts the post.`,
    ].join("\n"),
    path: "/l/hawks/league#free-agents",
  });
  await saveSnapshot(db, { leagueId: HAWKS, source: "worker", kind: "hawks-fa-pushed", periodKey: pacificDay(deps.now), fetchedAt: deps.now, payload: { ids: [...done, ...due.map((p) => p.id)] } });
  return { pushed: due.map((p) => p.id) };
}
