/**
 * The league map and the Hawks' trade ideas, nightly (Kyle, Oct 27 2026: "build the league map"; League Intelligence,
 * the Trade Desk and Operations in docs/HAWKS-FRONT-OFFICE.md). One Browserless Fantrax session reads the standings,
 * the Hawks' roster and every other team's (about a minute, ~2-3 Browserless units), closed before the sources load;
 * then every team is valued exactly as the Hawks' own plan values them (`hawksTeamValues`: rest of season + dynasty),
 * mapped (`leagueMap`: timeline, needs, ages) and searched for trades (`leagueIdeas`: up to 2-for-2, their side by their
 * timeline, the CBA's salary check from the latest FODS read when there is one). One `hawks-league` snapshot per run:
 * the map, the ideas, every team's values (the Trades page grades from them when a team was not read on its own) and
 * the deadline calendar. The contracts board is rebuilt from tonight's values first (`hawks-contracts`, after a FODS read)
 * and its sell list leads the ideas; the free-agent pool is read in the same session and its two lists saved
 * (`hawks-free-agents`, lib/hawks-free-agents.ts). Reads only; nothing is sent.
 */
import { type DeadlinePitches, PITCHES_PER_NIGHT, journalPitches } from "./trade-agent";
import { buildDeadlineBoard, deadlinePitches, deadlinePlanConfig, offerState, saveDeadlineBoard } from "./hawks-deadline";
import { leagueMarketTrades, tradePasses } from "./trade-market";
import { buildScouting, saveScouting } from "./hawks-scouting";
import { readFileSync } from "node:fs";
import { type FodsCapPage, type FodsContract, type FodsRostersPage, type FodsRostersTeam, rereadCapTables } from "@fa/connector-fods";
import { FantraxBrowserUnavailableError, LoginRequiredError, type FantraxRoster, type MatchupPeriod, type PoolPlayer, type StandingsRow, fetchFreeAgents, fetchRosterInfo, fetchStandings, fetchTeamRosterInfo, trimPlayerPool } from "@fa/connector-fantrax";
import { type Db, snapshots } from "@fa/db";
import { easternDay, saveSnapshot } from "@fa/ingest";
import { type ContractCard, type DynastyAsset, type GoingRate, type IdeaOptions, type ResignEntry, committedSalaries, dealThrough, fodsPayroll, fodsThrough, myFodsBook, planResign, decayWeights, isCurrency, type HawksCalendar, type IdeaTalk, type LeagueIdea, type LeagueTalk, type LeagueTeamInput, type LeagueTeamView, type MarketTrade, type OfferRow, type SalaryBook, ideaSalaryCheck, leagueIdeas, leagueMap, nbaNameKey, parseHawksCalendar, pickWindowValues, rankIdeasByTalk, resolveNbaIds, talkSummary, windowSeasons } from "@fa/planner";
import { draftSlotValue } from "@fa/models";
import { stepienGaps } from "@fa/rules";
import { and, desc, eq } from "drizzle-orm";
import { repoFile } from "./env";
import { type FantraxSession, type HawksSources, type HawksTeamValues, hawksConfig, hawksTeamValues, stashProjections, tradeWindow } from "./hawks";
import { type BrainstormSnapshot, type BuildContext, buildBrainstorm, freshSalaryRead, latestPickLedger, saveBrainstorm, staleSalaryNote, tradeReactions } from "./hawks-brainstorm";
import { hawksHoldChoices, refreshSummerUses } from "./hawks-summer";
import { franchiseKey, frontOfficeConfig, readEspnPlayerNews, refreshContractBoard } from "./hawks-contracts";
import { refreshDynastyPlan } from "./hawks-dynasty-plan";
import { refreshOffseasonPlan } from "./hawks-offseason";
import type { FinishSnapshot, TradeLotteryView } from "@fa/planner/nba-finish-odds";
import { type IdeaTrade, ideaLotteries, refreshFinishOdds } from "./hawks-finish";
import { refreshTank, tankIdeas, tradeTankCost } from "./hawks-tank";
import type { TankCost } from "@fa/planner/nba-tank";
import type { DeadlineBoardTarget } from "@fa/planner";
import type { Ruleset } from "@fa/rules";
import type { WatchList } from "@fa/planner/nba-draft-board";
import { buildFreeAgents, rawPoolKeptSince } from "./hawks-free-agents";
import { LEAGUE_TALK_KIND, offerCloses, slackConfig, talkRows } from "./hawks-slack";
import { hawksDpeInForce } from "./hawks-dpe";

export const HAWKS_LEAGUE_ID = "hawks";
export const HAWKS_LEAGUE_TASK = "hawks-league";

export interface HawksLeagueSnapshot {
  date: string;
  generatedAt: string;
  myTeamId: string;
  model: string;
  dynastyModel?: string;
  currentSeason?: number;
  window?: { seasons: number; decay: number };
  standings?: StandingsRow[];
  standingsError?: string;
  map: LeagueTeamView[];
  /** Each with the team's Slack talk when it bears on it (Kyle, Oct 28 2026: a team shopping a player we would get comes first). */
  ideas: Array<LeagueIdea & { talk?: IdeaTalk }>;
  /**
   * Salary weighed (Kyle, Nov 22 2026; front-office.json `trades.salaryCost`): in "shadow", the ideas found and ranked by
   * my gain less the salary's cost, saved beside `ideas` (which then carry the cost but keep tonight's ranking).
   */
  salaryIdeas?: Array<LeagueIdea & { talk?: IdeaTalk }>;
  /** The rate, the salaries known and the mode, or why salary was not weighed. */
  salaryNote?: string;
  /** Every team's values as read tonight (the Hawks' too). */
  values: Record<string, Pick<HawksTeamValues, "teamId" | "teamName" | "date" | "model" | "ros" | "players" | "unmatched" | "dynasty" | "picks">>;
  /**
   * My picks on Fantrax against FODS's My Team page, when FODS has been read (Kyle, Oct 28 2026: FODS stays the source
   * for the Stepien lock status; a disagreement is flagged on the Cap tab).
   */
  picksCheck?: PicksCheck;
  /** Teams whose roster could not be read tonight (they are left out of the map and the ideas). */
  failures: Array<{ teamId: string; name: string; error: string }>;
  /** What the salary check could use. */
  salaries: { mine?: string; rosters?: string };
  calendar: HawksCalendar;
  /** The contracts board's sell list the ideas led with (its Fantrax ids), or why there was none. */
  sell?: string[];
  contractsNote?: string;
  /** How the free-agent lists went (`hawks-free-agents` snapshot). */
  freeAgentsNote?: string;
  /** The league talk the ideas were ranked with (`hawks-league-talk` snapshot), or why there was none. */
  talkNote?: string;
  /** How the trade brainstorm went last night (Kyle, Oct 31 2026; the Brainstorm page). */
  brainstormNote?: string;
  /**
   * Re-sign or walk as tonight's ideas and brainstorm counted it (Kyle's build C, Dec 3 2026; `resignPlanFor`): the
   * inquiries' counters read the same. Absent on snapshots before it.
   */
  resign?: ResignSnapshot;
}

/** "Los Angeles Clippers" and "LA Clippers" are one franchise (as on the site). */

/**
 * Each player's salary committed in each season of the window, by Fantrax id (Kyle, Nov 22 2026: salary weighed in the
 * ideas): the Hawks' from My Team, every other team's from its cap table (the monthly read, kept pages read again),
 * else from the one cap table that names him (traded since the read). A name matching two contracts, or none, is not
 * known: never guessed.
 */
export function salaryLookup(input: {
  values: ReadonlyArray<Pick<HawksTeamValues, "teamId" | "teamName" | "players">>;
  myTeamId: string;
  mine?: FodsCapPage;
  tables: ReadonlyArray<{ name: string; page?: FodsCapPage; error?: string }>;
  seasons: readonly string[];
}): { salary: (id: string) => number[] | undefined; through: (id: string) => string | undefined; known: number; of: number } {
  const byName = (contracts: readonly FodsContract[]) => {
    const m = new Map<string, FodsContract[]>();
    for (const c of contracts) m.set(nbaNameKey(c.name), [...(m.get(nbaNameKey(c.name)) ?? []), c]);
    return m;
  };
  const good = input.tables.filter((t) => t.page?.units.length && !t.error);
  const tableBy = new Map<string, Map<string, FodsContract[]>>();
  for (const t of good) {
    const contracts = byName(t.page!.units.flatMap((u) => u.contracts));
    tableBy.set(franchiseKey(t.name), contracts);
    if (t.page!.team) tableBy.set(franchiseKey(t.page!.team), contracts);
  }
  const all = byName(good.flatMap((t) => t.page!.units.flatMap((u) => u.contracts)));
  const mine = input.mine ? byName(input.mine.units.flatMap((u) => u.contracts)) : undefined;
  const out = new Map<string, number[]>();
  // The deal's last season (build C: past it a player counts on my side only if he re-signs); none off the cap.
  const ends = new Map<string, string>();
  let of = 0;
  for (const v of input.values) {
    const own = v.teamId === input.myTeamId ? mine : tableBy.get(franchiseKey(v.teamName));
    for (const p of v.players) {
      of++;
      const k = nbaNameKey(p.name);
      const hits = own?.get(k);
      const moved = v.teamId !== input.myTeamId && !hits?.length ? all.get(k) : undefined;
      const c = hits?.length === 1 ? hits[0] : moved?.length === 1 ? moved[0] : undefined;
      if (c) out.set(p.id, committedSalaries(c.years, c.unit, input.seasons));
      const end = c && c.unit !== "g-league" && c.unit !== "two-way" ? dealThrough(c.years) : undefined;
      if (end) ends.set(p.id, end);
    }
  }
  return { salary: (id) => out.get(id), through: (id) => ends.get(id), known: out.size, of };
}

async function latestPayload<T>(db: Db, kind: string): Promise<{ payload: T; fetchedAt: Date } | undefined> {
  const [row] = await db.select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt }).from(snapshots).where(and(eq(snapshots.leagueId, HAWKS_LEAGUE_ID), eq(snapshots.kind, kind))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  return row ? { payload: row.payload as T, fetchedAt: row.fetchedAt } : undefined;
}

/**
 * A trade partner's salaries from FODS's Rosters page: the block's total as payroll (else this season's active and IR
 * salaries). FODS's cards do not say who is in the G-League unit, so Fantrax's minors set it, as on the site's Trades
 * page. The cards show this season only: each deal's last season comes from the team's cap table when one was read
 * (`table`), for the DPE's expiring-contract rule (CBA Pg. 10).
 */
export function partnerBook(v: Pick<HawksTeamValues, "teamName" | "players">, block: FodsRostersTeam, table?: Pick<FodsCapPage, "units">): SalaryBook {
  const minors = new Set(v.players.filter((p) => p.status === "minors").map((p) => nbaNameKey(p.name)));
  const ends = new Map<string, string | undefined>();
  for (const c of (table?.units ?? []).flatMap((u) => u.contracts)) {
    const k = nbaNameKey(c.name);
    ends.set(k, ends.has(k) ? undefined : fodsThrough(c.years));
  }
  const contracts = block.contracts.map((c) => {
    const through = ends.get(nbaNameKey(c.name));
    return { name: c.name, salary: c.salary, unit: c.unit === "active" && minors.has(nbaNameKey(c.name)) ? "g-league" : c.unit, ...(through ? { through } : {}) };
  });
  const payroll = block.payroll ?? block.contracts.filter((c) => c.unit === "active" || c.unit === "ir").reduce((s, c) => s + (c.salary ?? 0), 0);
  return { team: v.teamName, payroll, contracts, mainRoster: v.players.filter((p) => p.status === "active" || p.status === "reserve").length };
}

/** A team's values as league assets: every player, this season's rest of season then the dynasty values. */
export function teamAssets(v: Pick<HawksTeamValues, "players" | "ros" | "dynasty">, seasons: number): DynastyAsset[] {
  return v.players.map((p) => {
    const ros = v.ros.find((r) => r.id === p.id)?.ros ?? 0;
    const d = v.dynasty?.values.find((x) => x.id === p.id);
    return { id: p.id, name: p.name, kind: "player" as const, values: [ros, ...Array.from({ length: seasons - 1 }, (_, i) => d?.later[i] ?? 0)], ...(d ? { note: d.note, flags: d.flags } : {}) };
  });
}

/** Re-sign or walk as the nightly sweep applied it (Kyle's build C, Dec 3 2026), stored on `hawks-league`. */
export interface ResignSnapshot {
  /** My side's values for each player past his deal inside the window: mine by the board's call, everyone else's walk. */
  mine: Record<string, number[]>;
  /** What each of my re-signs costs by season (the agent's quote, else the league rate on his value), past his deal. */
  salary: Record<string, number[]>;
  /** My players' choices and why, for the pages. */
  entries: ResignEntry[];
  /** Every player's deal end as tonight's reads give it (the board's for mine, the cap tables' for theirs), by id: the Trades page's switch. */
  through: Record<string, string>;
  note: string;
}

/**
 * Re-sign or walk for tonight's ideas, brainstorm and the inquiries' counters (Kyle, Dec 3 2026: "League rate",
 * "Walk", "Tell a chat", "Trades page + ideas"; `@fa/planner` resign.ts): my players by the contracts board's call (no
 * card: his deal from the salary lookup, re-signed), at an agent's quote on the card or the board's going rate; every
 * other team's player walks past his deal on my side. Their side counts as before.
 */
export function resignPlanFor(i: {
  values: ReadonlyArray<Pick<HawksTeamValues, "teamId" | "players" | "ros" | "dynasty">>;
  myTeamId: string;
  seasons: number;
  currentSeason: number;
  cards: ReadonlyArray<Pick<ContractCard, "fantraxId" | "kind" | "through" | "call" | "quote">>;
  rate?: GoingRate;
  through: (id: string) => string | undefined;
  /** Kyle's Keep / Renounce on his cap holds (build F, the Cap tab), by name: Keep re-signs, Renounce walks. */
  holdChoices?: Readonly<Record<string, "keep" | "renounce" | "sign-and-trade">>;
}): ResignSnapshot {
  const ends = Array.from({ length: i.seasons }, (_, s) => i.currentSeason + s);
  const cardOf = new Map(i.cards.filter((c) => c.fantraxId).map((c) => [c.fantraxId!, c]));
  const switchOf = new Map(Object.entries(i.holdChoices ?? {}).map(([name, c]) => [nbaNameKey(name), c === "keep" ? ("re-sign" as const) : ("walk" as const)]));
  const out: ResignSnapshot = { mine: {}, salary: {}, entries: [], through: {}, note: "" };
  let walked = 0;
  for (const v of i.values) {
    const mineSide = v.teamId === i.myTeamId;
    const r = planResign(teamAssets(v, i.seasons), {
      side: mineSide ? "mine" : "theirs",
      seasons: ends,
      ...(i.rate ? { rate: i.rate } : {}),
      facts: (a) => {
        const c = mineSide ? cardOf.get(a.id) : undefined;
        const t = c ? (c.kind === "two-way" ? undefined : c.through) : i.through(a.id);
        if (t) out.through[a.id] = t;
        const switched = mineSide ? switchOf.get(nbaNameKey(a.name)) : undefined;
        return t ? { through: t, ...(c ? { call: c.call, ...(c.quote ? { quote: c.quote } : {}) } : {}), ...(switched ? { switched } : {}) } : undefined;
      },
    });
    for (const e of r.entries) {
      out.mine[e.id] = e.view.values;
      if (mineSide) {
        out.entries.push(e);
        if (e.choice === "re-sign" && e.view.salary.some((x) => x > 0)) out.salary[e.id] = e.view.salary;
      } else walked++;
    }
  }
  const re = out.entries.filter((e) => e.choice === "re-sign").length;
  const quoted = out.entries.filter((e) => e.quote).length;
  out.note = `re-sign or walk: ${out.entries.length} of mine end inside the window (${re} re-sign, ${out.entries.length - re} walk${quoted ? `, ${quoted} on an agent's quote` : ""}${i.rate ? "" : "; no going rate tonight: re-signs at no salary"}); ${walked} of other teams' players walk past their deals on my side`;
  return out;
}

/** The assets with my side's values from the plan (`ResignSnapshot.mine`); unchanged without one. */
export function withResign<T extends DynastyAsset>(assets: readonly T[], resign: Pick<ResignSnapshot, "mine"> | undefined): T[] {
  return assets.map((a) => (resign?.mine[a.id] ? { ...a, mine: resign.mine[a.id]! } : a));
}

function leagueInput(v: HawksTeamValues, standing: StandingsRow | undefined, seasons: number): LeagueTeamInput {
  const ageOf = new Map((v.dynasty?.values ?? []).map((d) => [d.id, d.age]));
  return {
    teamId: v.teamId,
    name: v.teamName,
    ...(standing ? { standing: { rank: standing.rank, wins: standing.wins, losses: standing.losses, ties: standing.ties, pointsFor: standing.pointsFor, ...(standing.divisionOdds !== undefined ? { divisionOdds: standing.divisionOdds } : {}) } } : {}),
    players: v.players.map((p) => ({ id: p.id, name: p.name, positions: p.positions, status: p.status, ...(ageOf.get(p.id) !== undefined ? { age: ageOf.get(p.id)! } : {}) })),
    assets: teamAssets(v, seasons),
    picks: (v.picks ?? []).map((p) => ({ year: p.year, round: p.round, from: p.from, fromTeamId: p.fromTeamId })),
  };
}

/**
 * My Fantrax picks against FODS's. `fodsReadAt` is when FODS's picks were read: for picks a later read carried (it
 * listed none), the read that listed them (`carried`, audit BUG-175). FODS listing none at all is said
 * (`fodsListedNone`, nothing compared), never every Fantrax pick "only on Fantrax" (audit BUG-174).
 */
export interface PicksCheck {
  fodsReadAt: string;
  agree: boolean;
  onlyFantrax: string[];
  onlyFods: string[];
  carried?: true;
  fodsListedNone?: true;
  note?: string;
}

const pickKey = (p: { year: number; round: 1 | 2; from: string }) => `${p.year}|${p.round}|${p.from}`;

/** My Fantrax picks against FODS's (same codes on both sites, Oct 20-21 2026). */
export function comparePicks(fantrax: ReadonlyArray<{ year: number; round: 1 | 2; from: string }>, fods: ReadonlyArray<{ year: number; round: 1 | 2; from: string }>): { agree: boolean; onlyFantrax: string[]; onlyFods: string[] } {
  const a = new Set(fantrax.map(pickKey));
  const b = new Set(fods.map(pickKey));
  const onlyFantrax = [...a].filter((k) => !b.has(k)).sort();
  const onlyFods = [...b].filter((k) => !a.has(k)).sort();
  return { agree: !onlyFantrax.length && !onlyFods.length, onlyFantrax, onlyFods };
}

/** The check of my picks from the latest `fods-my-team` read (none without one). */
export function picksCheckOf(
  fantrax: ReadonlyArray<{ year: number; round: 1 | 2; from: string }>,
  capRead: { payload: { page: { picks: ReadonlyArray<{ year: number; round: 1 | 2; from: string }> }; picksFrom?: string }; fetchedAt: Date } | undefined,
): PicksCheck | undefined {
  if (!capRead) return undefined;
  const fods = capRead.payload.page.picks;
  if (!fods.length) return { fodsReadAt: capRead.fetchedAt.toISOString(), agree: false, onlyFantrax: [], onlyFods: [], fodsListedNone: true, note: "FODS listed no picks on its latest My Team read: nothing to check Fantrax's against" };
  const carried = capRead.payload.picksFrom;
  return {
    fodsReadAt: carried ?? capRead.fetchedAt.toISOString(),
    ...comparePicks(fantrax, fods),
    ...(carried ? { carried: true as const, note: "FODS's latest My Team read listed no picks: checked against the picks of its last read that listed them" } : {}),
  };
}

export interface SweepDeps {
  now: Date;
  openFantrax: () => FantraxSession;
  sources: () => Promise<HawksSources>;
  /** NBA_SEASON (2027 = 2026-27). */
  season: number;
  /** ESPN's per-player news (Kyle, Nov 22 2026: "Add ESPN nightly"): every URL in one Browserless connection, and the push. Left out, no ESPN read. */
  /** The college watch list for a draft year (`refreshWatchList`). Left out, the board has none. */
  watchList?: (season: number) => Promise<WatchList>;
  espnNews?: { fetchJsons: (urls: string[]) => Promise<Array<{ url: string; json?: unknown; error?: string }>>; notify: (p: { title: string; body: string; path: string }) => Promise<void> };
  /** The tank tracker's push (Kyle, Dec 10 2026). Left out, its alerts are kept on the snapshot and not sent. */
  tankNotify?: (p: { title: string; body: string }) => Promise<unknown>;
  /**
   * Whether this sweep drafts the night's trade pitches (default true). A same-day refresh passes false: its job is fresh
   * data, and the night's three pitches are the day's (audit BUG-021, Kyle's answer: option a, "never draft pitches").
   */
  pitches?: boolean;
}

/** More rosters than this failing in one sweep, and the night's map is not saved (last night's stays the newest). */
export const MAX_FAILED_ROSTERS = 2;

export async function sweepHawksLeague(db: Db, deps: SweepDeps): Promise<{ text: string; snapshot: HawksLeagueSnapshot }> {
  const date = easternDay(deps.now);
  const { ruleset, fit, crosswalk, aliases, dynastyFit } = hawksConfig();
  const calendar = parseHawksCalendar(JSON.parse(readFileSync(repoFile("leagues/hawks/calendar.json"), "utf8")));
  // The NBA files first (audit BUG-014 of Dec 27): one that fails ends the sweep before a Browserless unit is spent
  // (with the database's copies standing in where the caller gave one), never after every Fantrax read.
  const sources = await deps.sources();
  sources.ruleset = ruleset;
  // Every Fantrax read in one Browserless connection, closed before the rest (Browserless bills by the 30 s).
  const rosters: FantraxRoster[] = [];
  const failures: HawksLeagueSnapshot["failures"] = [];
  let standings: StandingsRow[] | undefined;
  let periods: MatchupPeriod[] | undefined;
  let standingsError: string | undefined;
  let myTeamId: string;
  let pool: PoolPlayer[] | undefined;
  let poolFirst: unknown;
  let poolError: string | undefined;
  // The pool read stopped at its page cap with more players left (audit BUG-116): said in the run's note, never silent.
  let poolCut: string | undefined;
  const fx = deps.openFantrax();
  try {
    const mine = (await fetchRosterInfo(fx.client)).roster;
    myTeamId = mine.teamId;
    rosters.push(mine);
    try {
      ({ standings, periods } = await fetchStandings(fx.client, deps.season - 1));
    } catch (e) {
      standingsError = (e as Error).message;
    }
    for (const t of mine.teams.filter((x) => x.id !== mine.teamId)) {
      try {
        rosters.push((await fetchTeamRosterInfo(fx.client, t.id)).roster);
      } catch (e) {
        // Fantrax or the browser stopped answering (busy, a bot check, a sign-in page): stop here. Going on opened a
        // new Browserless connection per remaining team against a site that had just refused us, and saved a map
        // missing most teams as the newest (audit, Dec 1 2026). The caller skips the night; last night's map stays.
        if (e instanceof FantraxBrowserUnavailableError || e instanceof LoginRequiredError) throw e;
        failures.push({ teamId: t.id, name: t.name, error: (e as Error).message });
      }
    }
    // A map missing more than a couple of teams is not saved as the newest either: the hourly Slack read matches
    // owners to its teams, and an owner missing from it gets no offer or inquiry alert.
    if (failures.length > MAX_FAILED_ROSTERS) throw new Error(`league sweep stopped: ${failures.length} of ${mine.teams.length} rosters could not be read (${failures.slice(0, 3).map((f) => `${f.name}: ${f.error}`).join("; ")})`);
    // The free-agent pool (Kyle, Oct 28 2026), unverified: its first page is archived weekly until checked.
    try {
      const read = await fetchFreeAgents(fx.client, { pages: 3, perPage: 100 });
      pool = read.players;
      poolFirst = read.first;
      if (read.truncated) poolCut = `Fantrax's free-agent list was cut at its top ${read.players.length}${read.totalResults !== undefined ? ` of ${read.totalResults}` : ""} by season score; players below that were not seen`;
    } catch (e) {
      poolError = (e as Error).message;
    }
  } finally {
    await fx.close();
  }
  if (poolFirst !== undefined && !(await rawPoolKeptSince(db, new Date(deps.now.getTime() - 7 * 86_400_000)))) {
    await saveSnapshot(db, { leagueId: HAWKS_LEAGUE_ID, source: "fantrax", kind: "fantrax-players", periodKey: date, fetchedAt: deps.now, payload: { verified: false, read: pool?.length ?? 0, truncated: poolCut !== undefined, response: trimPlayerPool(poolFirst) } });
  }
  // ESPN's headline news for Kyle's players (one Browserless connection), before the board reads it.
  let espnNote: string | undefined;
  if (deps.espnNews) {
    try {
      const mine = rosters.find((r) => r.teamId === myTeamId)!;
      const ids = resolveNbaIds(mine.players.map((p) => ({ id: p.scorerId, name: p.name })), sources.espnRosters, { crosswalk, aliases });
      const r = await readEspnPlayerNews(db, { now: deps.now, players: mine.players.map((p) => ({ id: p.scorerId, name: p.name, ...(ids.get(p.scorerId)?.athleteId ? { espnId: ids.get(p.scorerId)!.athleteId! } : {}) })), ...deps.espnNews });
      espnNote = `ESPN news: ${r.read} players read${r.failed ? `, ${r.failed} not` : ""}${r.pushed ? `, ${r.pushed} pushed` : ""}`;
    } catch (e) {
      espnNote = `ESPN news not read: ${(e as Error).message}`;
    }
  }
  const values = rosters.map((r) => hawksTeamValues({ roster: r, sources, fit, date, crosswalk, aliases, dynastyFit }));
  const seasons = dynastyFit.window.seasons;
  const inputs = values.map((v) => leagueInput(v, standings?.find((s) => s.teamId === v.teamId), seasons));
  const mineV = values.find((v) => v.teamId === myTeamId)!;
  // The finish odds and lottery chances (Kyle, Nov 30 2026; docs/NBA-FINISH-ODDS.md): tonight's standings and values,
  // before the ideas, which carry each one's lottery effect from them.
  let finishNote = "";
  let finish: FinishSnapshot | undefined;
  if (standings && periods) {
    try {
      // The college watch list (docs/PROSPECT-RATING.md; free files, no Browserless): a failure leaves the board without it.
      let watch: WatchList | undefined;
      if (deps.watchList) {
        try {
          watch = await deps.watchList(Math.max(...periods.map((p) => Number(p.end.slice(0, 4)))));
        } catch (e) {
          finishNote += `; watch list not read: ${(e as Error).message}`;
        }
      }
      // The G-League unit projected as if called up (the tank tracker's call-up costs; a failure leaves them out).
      let stash: ReturnType<typeof stashProjections> | undefined;
      try {
        stash = stashProjections({ roster: rosters.find((r) => r.teamId === myTeamId)!, sources, fit, date, crosswalk, aliases });
      } catch (e) {
        finishNote += `; call-up projections failed: ${(e as Error).message}`;
      }
      finish = await refreshFinishOdds(db, { ruleset, date, now: deps.now, myTeamId, standings, periods, values, schedule: sources.schedule, board: { slotValue: (n, y) => draftSlotValue(dynastyFit, n, y), ...(watch ? { watch } : {}) }, ...(stash ? { stash } : {}) });
      const me = finish.odds.find((o) => o.teamId === myTeamId);
      finishNote += `; finish odds (${finish.periodsLeft} periods left)${me ? `: top 6 ${(100 * me.pTop6).toFixed(0)}%, play-in ${(100 * me.pPlayIn).toFixed(0)}%, lottery ${(100 * me.pLottery).toFixed(0)}%` : ""}`;
    } catch (e) {
      finishNote = `; finish odds failed: ${(e as Error).message}`;
    }
  } else finishNote = "; finish odds skipped (no standings tonight)";
  // Each idea's lottery effect (Kyle, Nov 30 2026: "build the lottery effect into the trade ideas"): one shared season,
  // then each idea's own, within a minute in all; ideas past it carry none.
  const theirPicks = (teamId: string) => values.find((v) => v.teamId === teamId)?.picks ?? [];
  const withLottery = <T extends { lottery?: TradeLotteryView }>(items: readonly T[], tradeOf: (x: T) => IdeaTrade | undefined): { items: T[]; note: string } => {
    if (!finish?.inputs) return { items: [...items], note: "" };
    try {
      const trades = items.map(tradeOf).filter((t): t is IdeaTrade => !!t);
      const r = ideaLotteries({ finish, ruleset, trades, theirPicks });
      const keyOf = new Map(items.map((x) => [x, tradeOf(x)?.key]));
      return { items: items.map((x): T => { const v = r.byKey.get(keyOf.get(x) ?? ""); return v ? { ...x, lottery: v } : { ...x }; }), note: `${r.done} played out${r.skipped ? `, ${r.skipped} past the minute left without` : ""}` };
    } catch (e) {
      return { items: [...items], note: `failed (${(e as Error).message})` };
    }
  };
  const myName = mineV.teamName;
  // Every team's picks (Kyle, Oct 28 2026): valued by round from the rookie season on (`pickWindowValues`; the round's outcome spread since nba-dynasty-v1.2), Stepien by the CBA.
  // (a dynasty block without inputs says currentSeason 0: the NBA season then stands in)
  const currentSeason = mineV.dynasty?.currentSeason || sources.dynasty?.currentSeason || deps.season;
  // Kyle's trade weights (Oct 31 2026), on the map too since Nov 5 2026: every Hawks number reads the seasons the same way.
  const tradeWeights = tradeWindow(dynastyFit.window).weights;
  const map = leagueMap(inputs, {
    decay: dynastyFit.window.decay,
    ...(tradeWeights ? { weights: tradeWeights } : {}),
    seasons,
    // The league's size from Fantrax's team list: a night with rosters that failed gives a map marked partial (audit BUG-131).
    leagueSize: rosters[0]!.teams.length,
    pickValues: (p, ownerRank) => pickWindowValues(dynastyFit, p, currentSeason, ownerRank),
    // The day's horizon (audit BUG-058): from June 1 of the next draft's year, a draft later.
    ...(ruleset.cap ? { stepien: (picks) => stepienGaps(ruleset.cap!, picks, date) } : {}),
  });

  // The Capologist's check from the latest FODS read, when there is one; else every idea is "salaries unchecked".
  // A read over 72 hours old checks nothing (audit D-17): the check is "unchecked" and the note says why.
  const capReadAny = await latestPayload<{ page: FodsCapPage; picksFrom?: string }>(db, "fods-my-team");
  const picksCheck = picksCheckOf(mineV.picks ?? [], capReadAny);
  const rostersReadAny = await latestPayload<{ page?: FodsRostersPage; error?: string }>(db, "fods-rosters");
  const capRead = freshSalaryRead(capReadAny, deps.now);
  const rostersRead = freshSalaryRead(rostersReadAny, deps.now);
  const salariesStale = staleSalaryNote({ "My Team": capReadAny, "Rosters page": rostersReadAny?.payload.page ? rostersReadAny : undefined }, deps.now);
  // My payroll on FODS's own count (its space to the lines), as the Cap tab and the trade checker use it (Kyle's "Payroll fix", Dec 3 2026).
  const myPayroll = capRead && ruleset.cap ? fodsPayroll(capRead.payload.page, ruleset.cap) : capRead?.payload.page.payroll;
  // An approved DPE (Kyle, Dec 5 2026: "Flag + use once approved") until the trade deadline; the mid-level as FODS shows it.
  const dpe = await hawksDpeInForce(db, { today: date, season: ruleset.cap?.season, calendar });
  const myBook: SalaryBook | undefined = capRead && myPayroll !== undefined ? myFodsBook(capRead.payload.page, { team: myName, payroll: myPayroll, mainRoster: mineV.players.filter((p) => p.status === "active" || p.status === "reserve").length, ...(dpe ? { dpe } : {}) }) : undefined;
  // Each partner's deal ends from its cap table, when the monthly read has it (the DPE takes only an expiring contract).
  const capTablesRead = await latestPayload<{ teams: Array<{ name: string; teamId: string; page?: FodsCapPage; error?: string }>; html?: Record<string, string> }>(db, "fods-cap-tables");
  const tables = capTablesRead ? rereadCapTables(capTablesRead.payload.teams, capTablesRead.payload.html) : [];
  const bookFor = (teamId: string): SalaryBook | undefined => {
    const v = values.find((x) => x.teamId === teamId);
    const block = v && rostersRead?.payload.page?.teams.find((t) => franchiseKey(t.name) === franchiseKey(v.teamName));
    const table = v && tables.find((t) => franchiseKey(t.name) === franchiseKey(v.teamName))?.page;
    return v && block ? partnerBook(v, block, table) : undefined;
  };
  // The contracts board from tonight's values (Kyle, Oct 28 2026): its sell list leads the ideas. Needs a FODS read.
  let sell: string[] | undefined;
  let contractsNote: string | undefined;
  let rate: { perPoint: number; n: number } | undefined;
  let boardCards: ContractCard[] = [];
  let boardRate: GoingRate | undefined;
  try {
    const board = await refreshContractBoard(db, { now: deps.now, ruleset, season: deps.season, calendar, league: { values: Object.fromEntries(values.map((v) => [v.teamId, v])), myTeamId, at: deps.now, teams: rosters[0]!.teams.length } });
    if (board) {
      sell = board.sell;
      boardCards = board.cards;
      boardRate = board.rate;
      if (board.rate) rate = { perPoint: board.rate.perPoint, n: board.rate.n };
    } else contractsNote = "no contracts board: no FODS salary read yet";
  } catch (e) {
    contractsNote = `contracts board failed: ${(e as Error).message}`;
  }
  const nameOf = (v: HawksTeamValues | undefined, id: string) => ({ id, name: v?.players.find((p) => p.id === id)?.name ?? id });
  const others = map.filter((t) => t.teamId !== myTeamId);
  // The other side the brainstorm's way (Kyle, Nov 5 2026: "League tab = brainstorm"): their rising young players at
  // the league's × decay, by each player's age on tonight's values and Kyle's compete season.
  const ages = new Map(values.flatMap((v) => (v.dynasty?.values ?? []).filter((d) => d.age !== undefined).map((d) => [d.id, d.age!] as const)));
  let competeSeason: number | undefined;
  try {
    competeSeason = frontOfficeConfig().competeSeason;
  } catch {
    competeSeason = undefined;
  }
  const ideasGamesLeft = Math.max(0, ...mineV.ros.map((r) => r.gamesRemaining));
  const currencyInput = {
    currentSeason: `${currentSeason - 1}-${String(currentSeason % 100).padStart(2, "0")}`,
    ...(competeSeason !== undefined ? { competeSeason } : {}),
    rules: { weights: tradeWeights ?? decayWeights(dynastyFit.window.decay, seasons) },
    gamesLeft: ideasGamesLeft,
  };
  // Salary weighed (Kyle, Nov 22 2026: "Weigh cost in trade ideas", every season by weight, at the league's going rate):
  // each player's committed salary from My Team and the cap tables, priced at the contracts board's rate tonight.
  // Salary weighed (not checked) on the newest My Team read, whatever its age: it ranks ideas, it never makes one legal.
  const salaries = salaryLookup({ values, myTeamId, ...(capReadAny ? { mine: capReadAny.payload.page } : {}), tables, seasons: windowSeasons(currentSeason, seasons) });
  let salaryMode: "shadow" | "on" = "shadow";
  try {
    salaryMode = frontOfficeConfig().trades?.salaryCost ?? "shadow";
  } catch {
    salaryMode = "shadow";
  }
  // Re-sign or walk (Kyle's build C, Dec 3 2026): my side counts a player past his deal only if he re-signs, and a
  // re-sign's salary (an agent's quote, else the league rate) joins his committed salary in the cost.
  // Kyle's hold switches (build F, Dec 5 2026: "Switch per player") decide those players' later seasons here too.
  const holdChoices = await hawksHoldChoices(db);
  const resign = resignPlanFor({ values, myTeamId, seasons, currentSeason, cards: boardCards, ...(boardRate ? { rate: boardRate } : {}), through: salaries.through, holdChoices });
  const assetsFor = (v: HawksTeamValues) => withResign(teamAssets(v, seasons), resign);
  const salaryWithResign = (id: string) => {
    const c = salaries.salary(id);
    const r = resign.salary[id];
    return c && r ? c.map((x, s) => x + (r[s] ?? 0)) : c;
  };
  const salaryCost = rate ? { salary: salaryWithResign, perPoint: rate.perPoint, rank: salaryMode === "on" } : undefined;
  const salaryNote = rate
    ? `salary weighed (${salaryMode}): $${Math.round(rate.perPoint).toLocaleString("en-US")} a point (${rate.n} standard contracts); ${salaries.known} of ${salaries.of} players' salaries known${capTablesRead ? ` (cap tables read ${capTablesRead.fetchedAt.toISOString().slice(0, 10)})` : " (no cap tables yet)"}`
    : "salary not weighed: no going rate on the contracts board tonight";
  // Kyle's trade weights (Oct 31 2026; docs/TRADE-BRAINSTORM.md): my side of every idea, today's × decay beside.
  const ideasWith = (cost: IdeaOptions["salaryCost"]) =>
    leagueIdeas(
      { assets: assetsFor(mineV) },
      others.map((t) => ({ teamId: t.teamId, name: t.name, timeline: t.timeline, assets: assetsFor(values.find((v) => v.teamId === t.teamId)!) })),
      {
        seasons,
        decay: dynastyFit.window.decay,
        ...(tradeWeights ? { weights: tradeWeights } : {}),
        gamesLeft: ideasGamesLeft,
        ...(sell?.length ? { sell } : {}),
        currency: { isCurrency: (a) => isCurrency(currencyInput, { kind: a.kind, values: a.values, ...(ages.get(a.id) !== undefined ? { age: ages.get(a.id)! } : {}) }) },
        // Kyle's untouchables (front-office.json trades.untouchable) are never offered (audit BUG-028).
        untouchable: frontOfficeConfig().trades?.untouchable ?? [],
        salary: (teamId, give, get) => {
          const them = values.find((v) => v.teamId === teamId);
          return ideaSalaryCheck(ruleset, date, myBook, bookFor(teamId), give.map((id) => nameOf(mineV, id)), get.map((id) => nameOf(them, id)));
        },
        ...(cost ? { salaryCost: cost } : {}),
      },
    );
  const ranked = ideasWith(salaryCost);
  // The league's Slack (Kyle, Oct 28 2026): a team shopping a player we would get comes first; the talk rides on each idea.
  const talk = await latestPayload<LeagueTalk>(db, LEAGUE_TALK_KIND);
  const positionsOf = (id: string) => mineV.players.find((p) => p.id === id)?.positions ?? [];
  const talked = rankIdeasByTalk(ranked, talk?.payload, positionsOf);
  const ideaKey = (i: LeagueIdea) => `idea:${i.teamId}:${i.give.join(",")}:${i.get.join(",")}`;
  const lotteryIdeas = withLottery(talked, (i) => ({ key: ideaKey(i), teamId: i.teamId, give: i.give, get: i.get }));
  const ideas = lotteryIdeas.items;
  if (lotteryIdeas.note) finishNote += `; ideas' lottery effect: ${lotteryIdeas.note}`;
  // In shadow, the salary-weighed ranking is saved beside tonight's, for Kyle to compare before he switches it on.
  const salaryIdeas = salaryCost && !salaryCost.rank ? rankIdeasByTalk(ideasWith({ ...salaryCost, rank: true }), talk?.payload, positionsOf) : undefined;
  const talkNote = talk ? `${talkSummary(talk.payload)} (read ${talk.fetchedAt.toISOString()})` : "Slack not read yet (SLACK_USER_TOKEN on Trigger.dev, docs/SETUP.md §11)";
  // The trade brainstorm (Kyle, Oct 31 2026; docs/TRADE-BRAINSTORM.md): the same reads, his trade rules and reactions.
  let brainstormNote: string;
  let brainstormIdeas: BrainstormSnapshot["ideas"] | undefined;
  let summerNote = "no summer uses: no trade rules or no brainstorm input";
  try {
    const rules = frontOfficeConfig().trades;
    // What the asks learn from (Kyle, Dec 8 2026: "Apply all five fixes"): the league's real trades and the passes.
    // A failed read leaves the asks as before, never the brainstorm unbuilt.
    let market: MarketTrade[] = [];
    let passes: Record<string, number> = {};
    let offerRowsNow: OfferRow[] = [];
    let pickLedger: Awaited<ReturnType<typeof latestPickLedger>>;
    try {
      pickLedger = await latestPickLedger(db, deps.now);
    } catch (e) {
      finishNote += `; pick ledger not read: ${(e as Error).message}`;
    }
    try {
      offerRowsNow = talk ? talkRows(talk.payload, await offerCloses(db), deps.now) : [];
      market = await leagueMarketTrades(db);
      passes = await tradePasses(db, offerRowsNow);
    } catch (e) {
      finishNote += `; market and passes not read: ${(e as Error).message}`;
    }
    const brainstormCtx: BuildContext | undefined = rules
      ? {
          now: deps.now,
          date,
          ruleset,
          rules,
          values,
          myTeamId,
          map,
          assets: (v) => withResign(teamAssets(v, seasons), resign),
          ...(capRead ? { capRead } : {}),
          ...(rostersRead?.payload.page ? { rostersPage: rostersRead.payload.page } : {}),
          ...(talk ? { talk: talk.payload } : {}),
          ...(myBook ? { myBook } : {}),
          bookFor,
          ...(salariesStale ? { salariesStale } : {}),
          decay: dynastyFit.window.decay,
          gamesLeft: Math.max(0, ...mineV.ros.map((r) => r.gamesRemaining)),
          reactions: await tradeReactions(db),
          ...(salaryCost ? { salaryCost } : {}),
          salaryNote,
          through: salaries.through,
          market,
          passes,
          // Protected picks and swaps (Kyle, Dec 21 2026): tonight's odds and the ledger the salary read just saved.
          pickTerms: { fit: dynastyFit, ...(finish ? { finish } : {}), ...(pickLedger ? { ledger: pickLedger } : {}) },
        }
      : undefined;
    const snap = brainstormCtx ? buildBrainstorm(brainstormCtx) : undefined;
    // Summer 2027's uses of the room (build F), on the same input: a failure here never costs the brainstorm.
    if (brainstormCtx) {
      try {
        summerNote = await refreshSummerUses(db, { now: deps.now, date, ctx: brainstormCtx, ruleset, cards: boardCards, ...(boardRate ? { rate: boardRate } : {}), holdChoices });
      } catch (e) {
        summerNote = `summer uses failed: ${(e as Error).message}`;
      }
    }
    if (snap) {
      // The expected version of each brainstorm idea, played out like the League tab's ideas.
      const versionOf = (i: (typeof snap.ideas)[number]) => i.versions.find((v) => v.label === "expected") ?? i.versions[0];
      const b = withLottery(snap.ideas, (i) => { const v = versionOf(i); return v ? { key: i.key, teamId: i.teamId, give: v.give, get: v.get } : undefined; });
      snap.ideas = b.items;
      brainstormIdeas = snap.ideas;
      if (b.note) finishNote += `; brainstorm's lottery effect: ${b.note}`;
      await saveBrainstorm(db, snap, deps.now);
      brainstormNote = `brainstorm: ${snap.ideas.length} ideas`;
      // The trade agent (autopilot Phase 2): tonight's best pitches, decided and journaled (shadow: logged, never sent).
      try {
        const talkRow = await db.select({ payload: snapshots.payload }).from(snapshots).where(and(eq(snapshots.leagueId, "hawks"), eq(snapshots.kind, LEAGUE_TALK_KIND))).orderBy(desc(snapshots.fetchedAt)).limit(1);
        const talkNow = talkRow[0]?.payload as LeagueTalk | undefined;
        // The deadline plan (Kyle, Dec 6 2026: the week-by-week sell plan to Jan 15): its board, and its due targets
        // ahead of the brainstorm's ideas. A failure here never costs the brainstorm's pitches.
        let deadline: DeadlinePitches | undefined;
        let boardNow: Awaited<ReturnType<typeof buildDeadlineBoard>> | undefined;
        // Why tonight drafts no pitch at all (a same-day refresh, or a sell list that cannot be read).
        let noPitches: string | undefined = deps.pitches === false ? "a same-day refresh drafts none: the night's sweep does" : undefined;
        // The open conversations, as the deadline board reads them: the brainstorm's pitches skip those teams too (audit D-26).
        const rowsNow = talkNow ? talkRows(talkNow, await offerCloses(db), deps.now) : [];
        const { busyTeams } = offerState(rowsNow, deps.now);
        try {
          const board = buildDeadlineBoard(brainstormCtx!, { plan: deadlinePlanConfig(), pitched: await deadlinePitches(db), rows: rowsNow, max: PITCHES_PER_NIGHT, passes });
          boardNow = board;
          await saveDeadlineBoard(db, board, deps.now);
          const by = new Map(board.players.flatMap((p) => p.targets.map((t) => [t, p.name] as const)));
          // Each due target's tank cost (the tank tracker): its players by name on tonight's rosters, played out.
          const costs = deadlineTankCosts(board.due, { finish, ruleset, values, myTeamId });
          deadline = { due: board.due.map((t) => ({ player: by.get(t) ?? t.give[0]!, target: t, ...(costs.get(t.key) ? { tank: costs.get(t.key)! } : {}) })), players: new Set(board.players.filter((p) => p.status !== "sold").map((p) => nbaNameKey(p.name))) };
          brainstormNote += `; deadline plan: ${board.daysLeft} days left, ${board.players.filter((p) => p.status === "sold").length} of ${board.players.length} sold, ${board.due.length} due`;
        } catch (e) {
          brainstormNote += `; deadline plan failed: ${(e as Error).message}`;
          // The plan's sell list stays the plan's even when its board failed (audit BUG-063): its players are left out
          // of the brainstorm's pitches by name; a plan file that cannot be read at all means no brainstorm pitch tonight.
          try {
            deadline = { due: [], players: new Set(deadlinePlanConfig().sell.map((x) => nbaNameKey(x.name))) };
          } catch (e2) {
            deadline = undefined;
            noPitches = `the deadline plan could not be read (${(e2 as Error).message}), so its sell list is not known`;
          }
        }
        // The scouting reports on the other GMs (Kyle, Dec 27 2026: "Hawks GM scouting reports"; docs/GM-SCOUTING.md):
        // the GMs pages, and the trade agent's aim. A failure here never costs the pitches.
        let scouting: Awaited<ReturnType<typeof buildScouting>> | undefined;
        try {
          scouting = await buildScouting(db, brainstormCtx!, { snap, ...(boardNow ? { deadline: boardNow } : {}), ...(talkNow ? { talk: talkNow } : {}), rows: rowsNow, passes });
          await saveScouting(db, scouting, date, deps.now);
          brainstormNote += `; scouting: ${scouting.reports.length} teams, ${scouting.trades} league trades`;
        } catch (e) {
          brainstormNote += `; scouting failed: ${(e as Error).message}`;
        }
        if (noPitches) brainstormNote += `; trade agent: no pitch tonight (${noPitches})`;
        else brainstormNote += `; ${await journalPitches(db, snap, deps.now, { ...(talkNow ? { talk: talkNow } : {}), owners: slackConfig().owners, busyTeams, ...(scouting ? { scouting } : {}) }, undefined, deadline)}`;
      } catch (e) {
        brainstormNote += `; trade agent failed: ${(e as Error).message}`;
      }
    } else brainstormNote = rules ? "no brainstorm: no dynasty values for the Hawks tonight" : "no brainstorm: front-office.json has no trades rules";
  } catch (e) {
    brainstormNote = `brainstorm failed: ${(e as Error).message}`;
  }
  // The free-agent lists from the same reads (a failure here never costs the map or the ideas).
  let freeAgentsNote: string;
  try {
    const fo = frontOfficeConfig();
    const r = await buildFreeAgents(db, {
      now: deps.now,
      date,
      ...(pool ? { pool } : {}),
      ...(poolError ? { poolError } : {}),
      values,
      myTeamId,
      failures: failures.length,
      sources,
      ruleset,
      fit,
      crosswalk,
      aliases,
      dynastyFit,
      competeSeason: fo.competeSeason,
      perList: fo.freeAgents?.perList ?? 10,
      gLeagueClaimsInSeason: fo.freeAgents?.gLeagueClaimsInSeason ?? false,
      period: rosters[0]!.period,
    });
    freeAgentsNote = poolCut ? `${r.note} (${poolCut})` : r.note;
  } catch (e) {
    freeAgentsNote = `free agents failed: ${(e as Error).message}`;
  }
  const snapshot: HawksLeagueSnapshot = {
    date,
    generatedAt: deps.now.toISOString(),
    myTeamId,
    model: `projection ${fit.version}`,
    // A dynasty block whose inputs failed says season 0: the snapshot then carries the season the map used (audit BUG-020).
    ...(mineV.dynasty ? { dynastyModel: mineV.dynasty.model, currentSeason: mineV.dynasty.currentSeason || currentSeason, window: mineV.dynasty.window } : {}),
    ...(standings ? { standings } : {}),
    ...(standingsError ? { standingsError } : {}),
    map,
    ideas,
    ...(salaryIdeas ? { salaryIdeas } : {}),
    salaryNote,
    values: Object.fromEntries(values.map((v) => [v.teamId, { teamId: v.teamId, teamName: v.teamName, date: v.date, model: v.model, ros: v.ros, players: v.players, unmatched: v.unmatched, ...(v.dynasty ? { dynasty: v.dynasty } : {}), picks: v.picks ?? [] }])),
    ...(picksCheck ? { picksCheck } : {}),
    failures,
    salaries: {
      ...(capReadAny ? { mine: `My Team read ${capReadAny.fetchedAt.toISOString()}${capRead ? "" : " (too old to check a trade)"}` } : {}),
      ...(rostersReadAny ? { rosters: rostersReadAny.payload.page ? `Rosters page read ${rostersReadAny.fetchedAt.toISOString()}, ${rostersReadAny.payload.page.teams.length} franchises${rostersReadAny.payload.page.verified ? "" : " (parser unverified)"}${rostersRead ? "" : " (too old to check a trade)"}` : `Rosters page: ${rostersReadAny.payload.error ?? "not parsed"}` } : {}),
    },
    calendar,
    ...(sell ? { sell } : {}),
    ...(contractsNote ? { contractsNote } : {}),
    freeAgentsNote,
    talkNote,
    brainstormNote,
    resign,
  };
  await saveSnapshot(db, { leagueId: HAWKS_LEAGUE_ID, source: "fantrax", kind: "hawks-league", periodKey: date, fetchedAt: deps.now, payload: snapshot });
  // The tank tracker (Kyle, Dec 10 2026; docs/TANK-TRACKER.md): tonight's finish odds against the runs before, the
  // call-ups and tonight's ideas; its alerts as one push. A failure never costs the sweep.
  let tankNote = "";
  if (finish) {
    try {
      const t = await refreshTank(db, { now: deps.now, ruleset, finish, ideas: tankIdeas({ league: ideas, ...(brainstormIdeas ? { brainstorm: brainstormIdeas } : {}) }), ...(deps.tankNotify ? { notify: deps.tankNotify } : {}) });
      tankNote = `; ${t.note}`;
    } catch (e) {
      tankNote = `; tank failed: ${(e as Error).message}`;
    }
  }
  // The 2027 offseason plan from tonight's board and map (docs/OFFSEASON-PLANNER.md): the picks and standings are the map's.
  let offseasonNote = "";
  try {
    const o = await refreshOffseasonPlan(db, { now: deps.now, ruleset });
    offseasonNote = o ? `; offseason plan: ${o.freeAgentCount} free agents, ${o.picks.length} picks` : "";
  } catch (e) {
    offseasonNote = `; offseason plan failed: ${(e as Error).message}`;
  }
  // The living dynasty plan from the same snapshots (docs/DYNASTY-PLAN.md): a failure never costs the sweep.
  try {
    const d = await refreshDynastyPlan(db, { now: deps.now, ruleset, dynastyFit });
    offseasonNote += d ? `; dynasty plan: ${d.flip.status}${d.log[0]?.at === d.date && d.log[0].lines.length ? ` (${d.log[0].lines.length} changes)` : ""}` : "";
  } catch (e) {
    offseasonNote += `; dynasty plan failed: ${(e as Error).message}`;
  }
  const text = `${rosters.length} rosters read${failures.length ? ` (${failures.length} failed: ${failures.map((f) => f.name).join(", ")})` : ""}; ${values.reduce((n, v) => n + (v.picks?.length ?? 0), 0)} picks${picksCheck ? (picksCheck.fodsListedNone ? " (mine not checked: FODS listed no picks)" : ` (mine ${picksCheck.agree ? "agree with" : "DIFFER from"} FODS${picksCheck.carried ? "'s last pick list" : ""})`) : ""}; ${ideas.length} trade ideas; salaries ${salariesStale ?? (myBook ? "checked where FODS's Rosters page matched" : "unchecked (no FODS read yet)")}; ${sell ? `contracts board saved (${sell.length} to sell)` : contractsNote}; ${freeAgentsNote}; ${brainstormNote}; ${salaryNote}; ${resign.note}${espnNote ? `; ${espnNote}` : ""}${map[0]?.partial ? `; a partial map (${map[0].partial.read} of ${map[0].partial.of} teams): ranks, timelines and pick ratios stretched onto ${map[0].partial.of}` : ""}${offseasonNote}; ${summerNote}${finishNote}${tankNote}`;
  return { text, snapshot };
}

/**
 * The deadline plan's due targets' tank costs (the tank tracker, Kyle, Dec 10 2026): each target's players found by name
 * on tonight's rosters (mine for what I give, theirs for what I get; picks move no strength), played out on tonight's
 * finish odds. A target with a name not on its roster tonight gets none.
 */
export function deadlineTankCosts(due: readonly DeadlineBoardTarget[], ctx: { finish: FinishSnapshot | undefined; ruleset: Ruleset; values: ReadonlyArray<Pick<HawksTeamValues, "teamId" | "players">>; myTeamId: string }): Map<string, TankCost> {
  const out = new Map<string, TankCost>();
  if (!ctx.finish?.inputs) return out;
  const idsOf = (teamId: string, names: readonly string[]): string[] | undefined => {
    const players = ctx.values.find((v) => v.teamId === teamId)?.players ?? [];
    const ids: string[] = [];
    for (const n of names) {
      if (/\b(1st|2nd)\b/i.test(n) && /\b20\d\d\b/.test(n)) continue; // a pick
      const hits = players.filter((p) => nbaNameKey(p.name) === nbaNameKey(n));
      if (hits.length !== 1) return undefined;
      ids.push(hits[0]!.id);
    }
    return ids;
  };
  for (const t of due) {
    const give = idsOf(ctx.myTeamId, t.give);
    const get = idsOf(t.teamId, t.get);
    if (!give || !get) continue;
    const c = tradeTankCost({ finish: ctx.finish, ruleset: ctx.ruleset, teamId: t.teamId, give, get });
    if (c) out.set(t.key, c);
  }
  return out;
}
