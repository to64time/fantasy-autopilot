/**
 * The Hawks' daily plan for the cloud jobs: the live Fantrax roster (read from a Browserless browser holding Kyle's
 * cookie; never a direct request from Trigger.dev, whose terms prohibit it) + the free NBA sources
 * (sportsdataverse, cached in DATA_RAW_DIR) → the availability baseline per player → the best legal lineup.
 * `planHawksDay` is pure given its inputs so a test can run it on the fixtures; `loadHawksInputs` does the fetching.
 */
import { readFileSync } from "node:fs";
import { BrowserFantraxTransport, FantraxClient, type FantraxRoster, type FantraxTag, LoginRequiredError, fantraxTag, type MatchupPeriod, addDays, fetchRosterInfo, parseCookieHeader, parseRosterInfo, toRulesRoster, trimRosterInfo } from "@fa/connector-fantrax";
import {
  ESPN_TEAM_IDS,
  easternDay,
  SOURCES,
  fetchBytes,
  fetchText,
  gamesOn,
  isNotFound,
  knownTipoff,
  latestNbaDepth,
  latestNbaInjuries,
  normalizeNbaTeam,
  type NbaDraftPick,
  type NbaGame,
  type NbaInjuryRow,
  type NbaLiveInjury,
  type NbaPlayerGame,
  type NbaRosterPlayer,
  type NbaTeam,
  parseCsv,
  ESPN_INJURIES_PAGE_SCRIPT,
  ESPN_NBA_INJURIES_MIRROR,
  parseEspnInjuriesPage,
  parseEspnLiveInjuries,
  parseNbaDepthCharts,
  parseNbaDraft,
  parseNbaInjuries,
  parseNbaPlayerBox,
  parseNbaRosters,
  parseNbaSchedule,
  parseParquet,
  saveSnapshot,
} from "@fa/ingest";
import type { DynastyFit, DynastySeason, NbaFit } from "@fa/models";
import { type NbaContext, appearanceFlagsOf, buildDynastySeason, nbaSeasonOfDay, projectNba, returnRun, seasonStartAtCheckpoints, tonightPlayRate } from "@fa/models";
import { DEPTH_RANK_MINUTES, type DailyPlan, type DailyPlayer, type DynastySources, type MatchupOdds, type MatchupPlayer, type NbaDynastyValue, type NameGuard, type PickRankRatios, type NbaIdCrosswalk, type RosPlayerInput, type RosPlayerValue, availabilityFactor, dailyExpectation, dynastyPickTable, dynastyPlayerInputs, latestBoxDay, matchupOdds, nbaAppearances, nbaDayContexts, nbaDynastyValues, nbaPointsSd, nbaRestOfSeason, planDailyLineup, resolveNbaIds } from "@fa/planner";
import { type Db, openExceptionsExcept, snapshots } from "@fa/db";
import { type Ruleset, requireRuleset, rosterCountOnly } from "@fa/rules";
import type { ActionType } from "@fa/core";
import { and, desc, eq, gte } from "drizzle-orm";
import { cancelOpenLineups } from "./auto";
import { type BrowserRead, type JsonBrowser, type JsonPage, connectBrowserless, readJsonInBrowser } from "./browserless";
import { env, repoFile } from "./env";
import { frontOfficeConfig, knownSeason } from "./hawks-contracts";
import { type TankGame, tankGameMatters } from "@fa/planner/nba-tank";

export interface HawksSources {
  /** The ruleset the plan runs under (set by `loadHawksSources` callers; the matchup helpers need it). */
  ruleset?: Ruleset;
  schedule: NbaGame[];
  espnRosters: NbaRosterPlayer[];
  history: Map<string, NbaPlayerGame[]>;
  injuries: ReturnType<typeof latestNbaInjuries>;
  /**
   * ESPN's live injury list, read at this run through the Browserless browser (Kyle, Oct 24 2026). When present it
   * replaces the daily file (`injuries`) for every player: a player missing from it is off ESPN's report now. Unless
   * it is partial (`liveInjuriesPartial`, audit BUG-211): then a player missing from it keeps his daily-file report.
   */
  liveInjuries?: { fetchedAt: Date; byAthlete: Map<string, NbaLiveInjury> };
  depth: ReturnType<typeof latestNbaDepth>;
  fetchedAt: Date;
  /** The NBA season these sources were loaded for (2027 = 2026-27), known even when the dynasty inputs failed. */
  season?: number;
  /** The dynasty value's inputs (docs/NBA-DYNASTY.md), when asked for: the last three seasons' lines and the draft. */
  dynasty?: HawksDynastySources;
  /** Why they could not be loaded (the plan goes out without dynasty values). */
  dynastyError?: string;
  /**
   * The files that did not download this run and what stood in (audit R-08; only when `loadHawksSources` was given a
   * database): each is a source problem on the plan and the to-do.
   */
  fallbacks?: SourceFallback[];
}

/** A file the run could not download (audit R-08): its copy from the database stood in, or nothing did. */
export interface SourceFallback {
  source: "schedule" | "rosters" | "box" | "injuries" | "depth";
  /** The download's error, cut. */
  error: string;
  /** When the copy that stood in was saved (ISO); absent: nothing stood in (the depth charts, or no copy on record). */
  copyAt?: string;
  /** The copy's own day, for the daily files (their `asOf`). */
  copyAsOf?: string;
  /**
   * The season planned has not started and its file is not published yet (a 404 from July 1 until its first tip-off,
   * audit BUG-047): the file is empty (or, for the rosters, last season's stands in), which is the normal summer state,
   * not a problem. `season` is the one planned (2028 = 2027-28).
   */
  notYet?: { season: number; standIn?: string };
}

const SOURCE_LABEL: Record<SourceFallback["source"], string> = { schedule: "the NBA schedule", rosters: "ESPN's NBA rosters", box: "the box scores", injuries: "the daily injury file", depth: "the depth charts" };

const seasonName = (season: number) => `${season - 1}-${String(season).slice(2)}`;

/**
 * The season planned has not begun (audit BUG-047): no game of its schedule has tipped off yet, or, with no schedule
 * (its file not published yet either), the day is before Nov 1 of its first year (the NBA starts in late October). A
 * 404 on one of its files then means "not published yet", never a failure.
 */
export function seasonNotStarted(season: number, now: Date, schedule: readonly Pick<NbaGame, "tipoff">[] = []): boolean {
  if (schedule.length) return !schedule.some((g) => g.tipoff.getTime() <= now.getTime());
  return easternDay(now) < `${season - 1}-11-01`;
}

/**
 * One line on a file that failed and what stood in. With `now` (the plan's text) it adds the download's error and the
 * copy's age; without (the to-do's stale-sources notice) it stays the same from run to run, so one notice is raised
 * and pushed for it, not one a run.
 */
export function fallbackLine(f: SourceFallback, now?: Date): string {
  if (f.notYet) return `${SOURCE_LABEL[f.source]} of the ${seasonName(f.notYet.season)} season ${f.source === "schedule" || f.source === "injuries" ? "is" : "are"} not published yet (it has not started): ${f.notYet.standIn ?? "empty until its first games"}`;
  const what = `${SOURCE_LABEL[f.source]} did not download${now ? ` (${f.error.slice(0, 120)})` : ""}`;
  if (!f.copyAt) return `${what}: ${f.source === "depth" ? "the depth-rank prior for players without minutes is off" : "nothing stood in"}`;
  const saved = new Date(f.copyAt);
  const hours = now ? Math.max(0, (now.getTime() - saved.getTime()) / 3_600_000) : undefined;
  const age = hours === undefined ? "" : hours < 1 ? ", under an hour old" : hours < 48 ? `, ${Math.round(hours)} h old` : `, ${Math.round(hours / 24)} days old`;
  const when = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(saved);
  return `${what}: the copy saved ${when} PT stood in (${f.copyAsOf ? `the file of ${f.copyAsOf}` : "the database's newest"}${age})`;
}

/**
 * Why the run cannot plan injuries at all, or undefined (audit R-08): the daily file and its archived copy both missing
 * and ESPN's live list not read. Then no lineup is planned, as when the file's download ended the run before; with any
 * one of the three the plan goes out (whether a stale one may still save by itself is audit D-11's question).
 */
export function noInjuryData(sources: Pick<HawksSources, "fallbacks" | "liveInjuries">): string | undefined {
  // A season not started has no injuries to plan around (audit BUG-047): its missing file stops nothing.
  const f = sources.fallbacks?.find((x) => x.source === "injuries" && !x.copyAt && !x.notYet);
  if (!f || sources.liveInjuries) return undefined;
  return `No injury data for the Hawks plan: the daily injury file did not download (${f.error.slice(0, 160)}), no copy of it is on record, and ESPN's live list was not read`;
}

/** The kinds of the schedule's and rosters' copies (one a day at most; pruned after a few days, `lib/prune.ts`). */
export const SOURCE_COPY_KINDS = { schedule: "nba-schedule-copy", rosters: "nba-rosters-copy" } as const;

export type HawksDynastySources = DynastySources;

/** Every roster player's later-season values (the G-League unit too: a dynasty asset) and the pick table, for the site. */
export interface HawksDynasty {
  model: string;
  /**
   * The season the values start from. 0 only in a block whose inputs failed to load and whose sources did not say
   * the season either; readers take it through `knownSeason` (lib/hawks-contracts.ts), never as a season (audit BUG-020).
   */
  currentSeason: number;
  /**
   * Kyle's window (the fit's seasons and ×decay, today's grade) and his trade weights (Oct 31 2026: 0.5 / 0.7 / 0.9 /
   * 1.0 / 1.0, `front-office.json` `trades.weights`): the site grades with `weights`, today's beside it.
   */
  window: { seasons: number; decay: number; weights?: number[] };
  values: NbaDynastyValue[];
  /** Each draft's round values (`dynastyPickTable`), before a first's owner-rank ratio. */
  picks: Array<{ year: number; round: 1 | 2; values: number[] }>;
  /** The fit's owner-rank ratios for picks this season and next (B2: firsts v1.3, seconds v1.4), for the site and the brainstorm. */
  pickRanks?: PickRankRatios;
  note?: string;
}

export interface HawksPlanInput {
  ruleset: Ruleset;
  roster: FantraxRoster;
  sources: HawksSources;
  /** Eastern calendar day being planned (YYYY-MM-DD). */
  date: string;
  aliases?: Record<string, string>;
  /** The projection (`fixtures/models/nba-v1.json`); absent = the v0 availability baseline. */
  fit?: NbaFit;
  /** Fantrax scorerId -> ESPN id (`leagues/hawks/espn-ids.json`); players not in it are matched by name. */
  crosswalk?: NbaIdCrosswalk;
  /** The planning instant: a player whose game has tipped off by then is locked, whatever Fantrax's row says. */
  now?: Date;
  /** The dynasty fit (`fixtures/models/nba-dynasty-v1.json`); with `sources.dynasty`, the plan carries dynasty values. */
  dynastyFit?: DynastyFit;
  /** Since when Fantrax has shown each player's current tag (`fantraxTagSince`, from the archived reads). */
  fantraxTagSince?: Map<string, Date>;
  /** The oldest archived read those dates come from: a tag dated then may be older (`newestInjury`, audit D-13). */
  fantraxTagsFrom?: Date;
}

/**
 * The injury report a plan uses for one player (Kyle, Oct 24 2026: "both, newest wins"): ESPN's (the live list when it
 * was read, else the daily file) and Fantrax's tag on the roster just read. When they agree, ESPN's row (it carries the
 * injury and return date). When only one reports anything, that one: a report beats silence. When they disagree, the
 * newer one: ESPN's own update time against the first read that showed Fantrax's tag; a side without a time loses to
 * one with a time, and with no time on either the stricter status (OUT) wins. OUT counts 0; a GTD's P(plays) is the
 * cue word's rate (`availabilityFactor`: probable 0.95, questionable 0.56, doubtful 0.03, else 0.5).
 */
export function newestInjury(
  espn: NbaLiveInjury | undefined,
  tag: FantraxTag | undefined,
  tagSince: Date | undefined,
  opts: { tagsFrom?: Date } = {},
): { injury?: NbaInjuryRow; source?: "ESPN" | "Fantrax"; overrode?: boolean; by?: "newer" | "stricter" } {
  // Fantrax's own words ride as the comment (audit D-13): "Knee - Doubtful" is read for its cue word like ESPN's comment.
  const fromTag = (t: FantraxTag): NbaInjuryRow => ({ asOf: (tagSince ?? new Date()).toISOString().slice(0, 10), athleteId: espn?.athleteId ?? "", name: espn?.name ?? "", position: espn?.position ?? "", status: t.label, fantasyStatus: t.status, injury: t.label.includes(" - ") ? t.label.split(" - ")[0] : t.label, comment: t.label });
  if (!tag) return espn ? { injury: espn, source: "ESPN" } : {};
  if (!espn) return { injury: fromTag(tag), source: "Fantrax" };
  const espnStatus = espn.fantasyStatus === "OFS" ? "OUT" : espn.fantasyStatus;
  if (espnStatus === tag.status) return { injury: espn, source: "ESPN" };
  const espnAt = espn.updatedAt?.getTime();
  const tagAt = tagSince?.getTime();
  // A tag shown since the oldest read on record (`tagsFrom`) may be much older than that read (audit D-13: a two-week-old
  // tag looked at most two days old): its true start is unknown, so it is newer than ESPN's entry only when ESPN's came
  // after the tag was already showing, and otherwise the stricter status wins, as when neither side has a time.
  const open = tagAt !== undefined && opts.tagsFrom !== undefined && tagAt <= opts.tagsFrom.getTime();
  const stricterTag = tag.status === "OUT";
  let fantraxWins: boolean;
  let by: "newer" | "stricter" = "newer";
  if (tagAt === undefined) {
    fantraxWins = espnAt === undefined ? stricterTag : false;
    if (espnAt === undefined) by = "stricter";
  } else if (open && !(espnAt !== undefined && espnAt > tagAt)) {
    fantraxWins = stricterTag;
    by = "stricter";
  } else fantraxWins = espnAt === undefined ? true : tagAt > espnAt;
  return fantraxWins ? { injury: fromTag(tag), source: "Fantrax", overrode: true, by } : { injury: espn, source: "ESPN", overrode: true, by };
}

/**
 * The share of the daily file's players a live list must hold to be believed whole (audit BUG-211). Both are ESPN's
 * one league-wide list, the daily file at most a day or so older. Its 42 snapshots in the fixture (Sep 8 - Oct 20
 * 2026) held 56 to 140 players; the largest drop in one day was 114 to 90 (-21%), in four days 140 to 90 (-36%). A live
 * list under half the daily file's count is not a day's change: it is a partial answer (a shape change that leaves
 * most entries without an id, a truncated page), and missing players would read as healthy.
 */
export const LIVE_INJURIES_MIN_SHARE = 0.5;

/** The counts when the live list is too small to be believed whole against the daily file; undefined when it stands. */
export function liveInjuriesPartial(sources: Pick<HawksSources, "injuries" | "liveInjuries">): { players: number; daily: number } | undefined {
  const live = sources.liveInjuries;
  if (!live) return undefined;
  const players = live.byAthlete.size;
  const daily = sources.injuries.byAthlete.size;
  return players < LIVE_INJURIES_MIN_SHARE * daily ? { players, daily } : undefined;
}

/**
 * The live list's size when there is no daily file to check it against (audit BUG-070 of Dec 27 2026): the partial-list
 * guard compares with the daily file's count, so an empty daily file lets any live list stand, whole or not. A new
 * season's file not published yet is left out (its empty file is expected). Undefined when the check could be made.
 */
export function liveInjuriesUnchecked(sources: Pick<HawksSources, "injuries" | "liveInjuries" | "fallbacks">): { players: number } | undefined {
  if (!sources.liveInjuries || sources.injuries.byAthlete.size > 0) return undefined;
  if (sources.fallbacks?.some((f) => f.source === "injuries" && f.notYet)) return undefined;
  return { players: sources.liveInjuries.byAthlete.size };
}

/**
 * ESPN's report for a player at this run: the live list when it was read (absent = off the report), else the daily
 * file. A partial live list (`liveInjuriesPartial`) is used for the players on it; the others fall back to the daily file.
 */
export function espnInjury(sources: HawksSources, athleteId: string | undefined): NbaLiveInjury | undefined {
  if (!athleteId) return undefined;
  if (!sources.liveInjuries) return sources.injuries.byAthlete.get(athleteId);
  const live = sources.liveInjuries.byAthlete.get(athleteId);
  return live || !liveInjuriesPartial(sources) ? live : sources.injuries.byAthlete.get(athleteId);
}

/**
 * Since when Fantrax has shown each player's current tag: walking back through the archived reads of the team (newest
 * first, the current read included), the earliest read of the unbroken run showing the same tag. A tag first seen in
 * the current read dates from it. Players without a tag are left out.
 */
export function tagSinceFromReads(reads: ReadonlyArray<{ at: Date; tags: ReadonlyMap<string, FantraxTag["status"] | undefined> }>): Map<string, Date> {
  const out = new Map<string, Date>();
  const newestFirst = [...reads].sort((a, b) => b.at.getTime() - a.at.getTime());
  const current = newestFirst[0];
  if (!current) return out;
  for (const [id, status] of current.tags) {
    if (!status) continue;
    let since = current.at;
    for (const r of newestFirst.slice(1)) {
      if (!r.tags.has(id) || r.tags.get(id) !== status) break;
      since = r.at;
    }
    out.set(id, since);
  }
  return out;
}

/** The tags in an archived `fantrax-roster` payload (every row, by scorer id; untagged players map to undefined). */
export function tagsInArchivedRead(payload: unknown): Map<string, FantraxTag["status"] | undefined> {
  const out = new Map<string, FantraxTag["status"] | undefined>();
  const tables = (payload as { response?: { tables?: Array<{ rows?: Array<{ scorer?: { scorerId?: string; icons?: unknown } }> }> } })?.response?.tables ?? [];
  for (const t of tables) for (const r of t.rows ?? []) if (r.scorer?.scorerId) out.set(r.scorer.scorerId, fantraxTag(r.scorer.icons)?.status);
  return out;
}

/**
 * `tagSinceFromReads` over my team's archived reads of the last two days (the read just archived included), with the
 * oldest of those reads (`from`): a tag dated `from` was already showing then, and how long before is unknown (audit D-13).
 */
export async function fantraxTagSince(db: Db, teamId: string, now: Date): Promise<{ since: Map<string, Date>; from?: Date }> {
  const rows = await db
    .select({ fetchedAt: snapshots.fetchedAt, payload: snapshots.payload })
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, "hawks"), eq(snapshots.kind, "fantrax-roster"), gte(snapshots.fetchedAt, new Date(now.getTime() - 2 * DAY))))
    .orderBy(desc(snapshots.fetchedAt));
  const mine = rows.filter((r) => (r.payload as { teamId?: string; read?: string })?.teamId === teamId && (r.payload as { read?: string }).read !== "opponent");
  const from = mine.at(-1)?.fetchedAt;
  return { since: tagSinceFromReads(mine.map((r) => ({ at: r.fetchedAt, tags: tagsInArchivedRead(r.payload) }))), ...(from ? { from } : {}) };
}

/** ESPN's own injuries page, the one that shows the live list: the route when no address of the API answers. */
export const ESPN_INJURIES_PAGE = "https://www.espn.com/nba/injuries";

/**
 * ESPN's live injury list for this run, read in a Browserless browser (Trigger.dev's terms bar a direct request), with
 * a trimmed record for the archive. Never throws: any failure (Browserless, ESPN, an unrecognized answer) returns
 * `error` and the plan keeps the daily file. The browser shows a real Chrome's user agent (the one Fantrax sees; the
 * first reads, Oct 24 3 and 4 PM, went out as headless Chrome and got HTTP 403). The routes, in one connection
 * (`readJsonInBrowser`): the API's address, its `site.web.api` mirror (Akamai refused the first from Dec 2 3 PM PT
 * while the second kept answering the nightly news read), each fetched from inside ESPN's injuries page, then the
 * page's own tables (`parseEspnInjuriesPage`). The record names the route that answered and what was refused before.
 */
export async function loadEspnLiveInjuries(deps: { connect?: () => Promise<JsonBrowser>; now?: Date; userAgent?: string } = {}): Promise<{ live?: NonNullable<HawksSources["liveInjuries"]>; record: Record<string, unknown>; error?: string }> {
  const fetchedAt = deps.now ?? new Date();
  let read: BrowserRead | undefined;
  let rows: NbaLiveInjury[] | undefined;
  try {
    read = await readJsonInBrowser([SOURCES.espnNbaInjuriesLive.url({ season: 0 }), ESPN_NBA_INJURIES_MIRROR], {
      connect: deps.connect,
      userAgent: "userAgent" in deps ? deps.userAgent : env.fantraxUserAgent(),
      via: ESPN_INJURIES_PAGE,
      scrape: (page: JsonPage) => page.evaluate<unknown, undefined>(ESPN_INJURIES_PAGE_SCRIPT),
    });
    // The parse inside the try too (audit BUG-168): an answer it cannot read is this run's error, never a failed plan.
    rows = read.how === "page" ? parseEspnInjuriesPage(read.json, fetchedAt) : parseEspnLiveInjuries(read.json, fetchedAt);
  } catch (e) {
    const raw = read ? { raw: String(JSON.stringify(read.json)).slice(0, 100_000) } : {};
    return { record: { fetchedAt: fetchedAt.toISOString(), error: (e as Error).message, ...raw }, error: (e as Error).message };
  }
  const route = { route: read.route, how: read.how, ...(read.refused.length ? { refused: read.refused } : {}) };
  if (!rows) {
    // Unrecognized: keep enough of the answer to see its shape.
    const error = read.how === "page" ? "ESPN's injuries page had no player we could read" : "ESPN's live list was not in the expected shape";
    return { record: { fetchedAt: fetchedAt.toISOString(), error: "unrecognized answer", ...route, raw: String(JSON.stringify(read.json)).slice(0, 100_000) }, error };
  }
  const byAthlete = new Map(rows.map((r) => [r.athleteId, r]));
  const sample = read.how === "page" ? (read.json as { tables?: unknown[] }).tables?.[0] : (read.json as { injuries?: unknown[] }).injuries?.[0];
  return { live: { fetchedAt, byAthlete }, record: { fetchedAt: fetchedAt.toISOString(), players: rows.length, ...route, rows, sample: JSON.stringify(sample ?? null).slice(0, 8_000) } };
}

export interface HawksDayPlan {
  date: string;
  fantraxPeriod: number;
  teamId: string;
  players: DailyPlayer[];
  plan: DailyPlan;
  games: NbaGame[];
  unmatched: string[];
  /** The Hawks' H2H record and rank as Fantrax's heading shows them. */
  record?: string;
  rank?: string;
  /** Every team in the league (Fantrax's `fantasyTeams`): the site's trade partner list. */
  teams: FantraxRoster["teams"];
  /** Everyone on the roster with Fantrax's status (the G-League unit too): the site's trade form. */
  roster: Array<{ id: string; name: string; positions: string[]; status: FantraxRoster["players"][number]["status"] }>;
  /** Which expectation produced the numbers ("projection nba-daily-v1" or "availability baseline v0"). */
  model: string;
  /** Rest-of-season values per main-roster player (with a fit only), best first. */
  ros: RosPlayerValue[];
  /** Later-season values per roster player (with the dynasty fit only). */
  dynasty?: HawksDynasty;
  /** The two-day matchup odds when the opponent's roster could be read; else why not. */
  matchup?: HawksMatchup;
  /** The period's other head-to-head opponents (Fantrax pairs each team with two a period; audit BUG-154). */
  moreMatchups?: HawksMatchup[];
  matchupNote?: string;
  /**
   * The game for the tank (Kyle, Dec 10 2026, the tank tracker; docs/TANK-TRACKER.md): the Hawks' bottom-3 chance if
   * they win this matchup and if they lose it, from last night's finish odds. Words only: the lineup stays the best one
   * (Kyle, Dec 6 2026: "Keep best lineups on auto").
   */
  tankGame?: TankGame;
  /** The lock heuristic against the schedule: what Fantrax's rows showed for the players whose games had tipped off. */
  lockCheck: HawksLockCheck;
  /** What this run did not believe in Fantrax's read (`fantraxReadShape`, audit D-10); absent when all looked right. */
  fantraxProblems?: string[];
  /**
   * This run did not believe Fantrax's lock marks (`fantraxReadShape` `locks`): each player locks at his game's
   * tip-off. The lineup row carries it, so the save does not believe them either (audit BUG-038).
   */
  lockMarksIgnored?: true;
  /** Fantrax's displayed period against the planned day (`fantraxPeriodCheck`, audit H-01): on record, refuses nothing yet. */
  periodCheck?: FantraxPeriodCheck;
  /**
   * The plan's errors when they are only roster counts no lineup change can fix (`rosterCountOnly`, audit O-03: one too
   * many on the bench after a 2-for-1 trade): the best lineup of the others is still saved, and the run says it once.
   */
  rosterLimit?: string[];
  /**
   * Players in an IR slot that neither ESPN nor Fantrax lists as injured, whose team plays today or who played in the
   * last three days (audit D-12): the lineup never moves anyone off IR, so each is said once; the activation is Kyle's.
   * Only on a run whose ESPN injury data is whole and fresh (a player dropped from a stale or partial list stays quiet).
   */
  healthyOnIr?: Array<{ id: string; name: string; team?: string; why: string }>;
  /** Human text for the alert and the ledger explanation. */
  text: string;
  sourcesAsOf: HawksSourcesAsOf;
}

/**
 * The unverified lock heuristic (`FantraxPlayer.locked` = a row without `actions`) checked against ESPN's tip-offs at
 * the planning instant. Until a run happens after a tip-off, `started` is empty and nothing is learned; the first run
 * that sees started games says whether the rows agree. Kept on every plan snapshot so the answer is on record.
 */
export interface HawksLockCheck {
  at: string;
  /** Players whose game had tipped off by `at`, with what Fantrax's row showed. */
  started: Array<{ id: string; name: string; tipoff: string; fantraxLocked: boolean }>;
  /** Players with a game still to come whose row Fantrax nevertheless showed without the swap control. */
  lockedBeforeTipoff: Array<{ id: string; name: string; tipoff: string }>;
  verdict: "no started games" | "rows agree" | "rows disagree";
}

export function hawksLockCheck(players: Array<{ id: string; name: string; tipoff?: Date; fantraxLocked: boolean }>, now: Date): HawksLockCheck {
  const started = players.filter((p) => p.tipoff && p.tipoff.getTime() <= now.getTime()).map((p) => ({ id: p.id, name: p.name, tipoff: p.tipoff!.toISOString(), fantraxLocked: p.fantraxLocked }));
  const lockedBeforeTipoff = players.filter((p) => p.tipoff && p.tipoff.getTime() > now.getTime() && p.fantraxLocked).map((p) => ({ id: p.id, name: p.name, tipoff: p.tipoff!.toISOString() }));
  const verdict = !started.length ? "no started games" : started.every((p) => p.fantraxLocked) && !lockedBeforeTipoff.length ? "rows agree" : "rows disagree";
  return { at: now.toISOString(), started, lockedBeforeTipoff, verdict };
}

export function describeLockCheck(c: HawksLockCheck): string | undefined {
  if (c.verdict === "no started games") return undefined;
  const stillOpen = c.started.filter((p) => !p.fantraxLocked);
  // Pacific, as every time written for Kyle (audit B-23: this one printed UTC).
  const at = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit" }).format(new Date(c.at));
  const parts = [`${c.started.length} player(s) had tipped off by ${at} PT`];
  if (c.verdict === "rows agree") parts.push("Fantrax's rows showed every one of them locked: the lock heuristic holds");
  else {
    if (stillOpen.length) parts.push(`Fantrax's rows still showed the swap control for ${stillOpen.map((p) => p.name).join(", ")}`);
    if (c.lockedBeforeTipoff.length) parts.push(`rows without it before tip-off: ${c.lockedBeforeTipoff.map((p) => p.name).join(", ")}`);
    parts.push("the lock heuristic does not match the schedule (the schedule wins; docs/fantrax-survey.md)");
  }
  return `Lock check: ${parts.join("; ")}.`;
}

export interface HawksSourcesAsOf {
  injuries?: string;
  /** When ESPN's live list was read (absent: the run used the daily file). */
  liveInjuries?: string;
  /** The live list's and the daily file's player counts when the live list was partial (audit BUG-211). */
  liveInjuriesPartial?: { players: number; daily: number };
  depth?: string;
  fetchedAt: string;
  /** Latest game day with box-score rows this season. */
  boxThrough?: string;
  /** Completed regular-season game days after `boxThrough` and before the planned day: the projection has not seen them. */
  staleGameDays: string[];
  /** The files that did not download and what stood in (audit R-08), one line each (`fallbackLine`). */
  fallbacks?: string[];
}

/** How far the box scores reach, and which completed game days they are missing (sportsdataverse updates at 07:00 UTC). */
export function sourcesAsOf(sources: HawksSources, date: string): HawksSourcesAsOf {
  let boxThrough: string | undefined;
  for (const list of sources.history.values()) for (const g of list) if (g.gameDate < date && (!boxThrough || g.gameDate > boxThrough)) boxThrough = g.gameDate;
  const stale = new Set<string>();
  // By the calendar, not the schedule file's `completed` flag: the file can be as stale as the box scores, and then no
  // day was listed (audit BUG-157). A regular-season day before the planned one has been played.
  for (const g of sources.schedule) if (g.seasonType === 2 && g.gameDate < date && (!boxThrough || g.gameDate > boxThrough)) stale.add(g.gameDate);
  const partial = liveInjuriesPartial(sources);
  const fallbacks = (sources.fallbacks ?? []).map((f) => fallbackLine(f, sources.fetchedAt));
  return { injuries: sources.injuries.asOf, liveInjuries: sources.liveInjuries?.fetchedAt.toISOString(), ...(partial ? { liveInjuriesPartial: partial } : {}), depth: sources.depth.asOf, fetchedAt: sources.fetchedAt.toISOString(), boxThrough, staleGameDays: [...stale].sort(), ...(fallbacks.length ? { fallbacks } : {}) };
}

/**
 * What is wrong with the day's NBA sources (audit BUG-094): a parser that meets a renamed column returns nothing, and a
 * Hawks plan on an empty schedule says "0 NBA games" and moves nothing, silently. Empty when all is well. `date` is the
 * Eastern day planned. Checked: the season's schedule has regular-season games; once games have been played, the box
 * scores hold minutes; the daily injury file is not empty and not older than its limit, unless ESPN's live list stands in;
 * the depth charts, when given, not older than theirs (the remainder of BUG-094; the same day of grace as the injuries).
 */
export function sourceProblems(sources: Pick<HawksSources, "schedule" | "history" | "injuries" | "liveInjuries" | "fallbacks"> & { depth?: HawksSources["depth"] }, date: string, now: Date): string[] {
  // A file that did not download and what stood in (audit R-08): said first, worded the same each run (no age). A new
  // season's file not published yet is no problem (audit BUG-047): the plan's text says it, the to-do does not.
  const problems: string[] = (sources.fallbacks ?? []).filter((f) => !f.notYet).map((f) => fallbackLine(f));
  const regular = sources.schedule.filter((g) => g.seasonType === 2);
  const scheduleNotYet = sources.fallbacks?.some((f) => f.source === "schedule" && f.notYet);
  if (!regular.length && !scheduleNotYet) problems.push("the NBA schedule file has no regular-season game (a renamed column, or the wrong season)");
  const played = regular.some((g) => g.completed && g.gameDate < date);
  let minutes = 0;
  for (const list of sources.history.values()) for (const g of list) minutes += g.stats.min ?? 0;
  if (played && minutes === 0) problems.push("the box scores hold no minutes though games have been played (a renamed column, or an empty file)");
  // A partial live list stands in only for the players on it: the daily file fills in, so its age counts (audit BUG-211).
  const partial = liveInjuriesPartial(sources);
  if (!sources.liveInjuries || partial) {
    const live = partial ? `ESPN's live list was partial (${partial.players} player${partial.players === 1 ? "" : "s"} against ${partial.daily})` : "ESPN's live list was not read";
    if (!sources.injuries.asOf) problems.push(`the daily injury file is empty and ${live}`);
    else {
      const ageH = (now.getTime() - Date.parse(`${sources.injuries.asOf}T12:00:00Z`)) / 3_600_000;
      const limitH = SOURCES.sdvNbaInjuries.maxAgeMs / 3_600_000;
      if (ageH > limitH + 24) problems.push(`the daily injury file is from ${sources.injuries.asOf} (limit ${limitH} h) and ${live}`);
    }
  }
  // Read and judged whole, but against nothing (audit BUG-070): a player missing from a partial list reads as healthy.
  const unchecked = liveInjuriesUnchecked(sources);
  if (unchecked) problems.push(`the daily injury file is empty, so ESPN's live list (${unchecked.players} player${unchecked.players === 1 ? "" : "s"}) could not be checked for a partial answer: a player missing from it reads as healthy`);
  const depthAsOf = sources.depth?.asOf;
  if (sources.depth && !depthAsOf && played && !sources.fallbacks?.some((f) => f.source === "depth")) problems.push("the depth charts file is empty: the depth-rank prior for players without minutes is off");
  if (depthAsOf) {
    const ageH = (now.getTime() - Date.parse(`${depthAsOf}T12:00:00Z`)) / 3_600_000;
    const limitH = SOURCES.sdvNbaDepthCharts.maxAgeMs / 3_600_000;
    if (ageH > limitH + 24) problems.push(`the depth charts are from ${depthAsOf} (limit ${limitH} h): the depth-rank prior for players without minutes is old`);
  }
  return problems;
}

/**
 * The tip-offs the pre-tip run is timed from (audit R-14): only the players who could start today, so never one on IR
 * (the lineup does not move him) or ruled out (P(plays) 0). A doubtful player still counts: he may be cleared late.
 */
export function preTipTipoffs(players: ReadonlyArray<Pick<DailyPlayer, "tipoff" | "currentSlot" | "status" | "pPlay">>): Date[] {
  return players.filter((p) => p.tipoff && p.currentSlot !== "IR" && p.status !== "IL" && (p.pPlay ?? 1) > 0).map((p) => p.tipoff!);
}

/**
 * Whether ESPN's injury data at this run is whole and fresh enough that a player missing from it is off the report
 * (audit D-12): the live list read in full, else a daily file inside its limit (the same rule as `sourceProblems`).
 */
export function espnInjuriesWhole(sources: Pick<HawksSources, "injuries" | "liveInjuries" | "fallbacks">, now: Date): boolean {
  if (sources.liveInjuries) return !liveInjuriesPartial(sources) && !liveInjuriesUnchecked(sources);
  const asOf = sources.injuries.asOf;
  if (!asOf) return false;
  const ageH = (now.getTime() - Date.parse(`${asOf}T12:00:00Z`)) / 3_600_000;
  return ageH <= SOURCES.sdvNbaInjuries.maxAgeMs / 3_600_000 + 24;
}

/** The league's latest box-score day before `date`, once per history and day: `nbaAppearances` stops there (audit BUG-025). */
const boxThroughMemo = new WeakMap<Map<string, NbaPlayerGame[]>, Map<string, string | undefined>>();
export function boxThroughFor(sources: Pick<HawksSources, "history">, date: string): string | undefined {
  let byDate = boxThroughMemo.get(sources.history);
  if (!byDate) boxThroughMemo.set(sources.history, (byDate = new Map()));
  if (!byDate.has(date)) byDate.set(date, latestBoxDay(sources.history, date));
  return byDate.get(date);
}

export function hawksConfig(): { ruleset: Ruleset; aliases: Record<string, string>; fit: NbaFit; crosswalk: NbaIdCrosswalk; dynastyFit: DynastyFit } {
  const ruleset = requireRuleset(JSON.parse(readFileSync(repoFile("leagues/hawks/ruleset.v1.json"), "utf8")));
  const aliases = (JSON.parse(readFileSync(repoFile("leagues/hawks/name-aliases.json"), "utf8")) as { aliases?: Record<string, string> }).aliases ?? {};
  const fit = JSON.parse(readFileSync(repoFile("fixtures/models/nba-v1.json"), "utf8")) as NbaFit;
  const crosswalk = JSON.parse(readFileSync(repoFile("leagues/hawks/espn-ids.json"), "utf8")) as NbaIdCrosswalk;
  const dynastyFit = JSON.parse(readFileSync(repoFile("fixtures/models/nba-dynasty-v1.json"), "utf8")) as DynastyFit;
  return { ruleset, aliases, fit, crosswalk, dynastyFit };
}

/** No FANTRAX_COOKIE on Trigger.dev: the Hawks jobs stop the way a login bounce stops them (`fantraxSignInStop`). */
export class MissingFantraxCookieError extends Error {
  /** `unparseable`: FANTRAX_COOKIE is set but reads as no cookie at all (audit B-04: a bad paste), treated as missing. */
  constructor(public readonly why: "missing" | "unparseable" = "missing") {
    super(why === "unparseable" ? "FANTRAX_COOKIE does not read as a cookie (expected name=value; name=value; docs/SETUP.md §8)" : "Missing environment variable FANTRAX_COOKIE (Kyle's Fantrax session cookie; docs/SETUP.md §8)");
    this.name = "MissingFantraxCookieError";
  }
}

/** No BROWSERLESS_TOKEN on Trigger.dev: the Hawks jobs cannot reach Fantrax at all, so they stop the same way. */
export class MissingBrowserlessTokenError extends Error {
  constructor() {
    super("Missing environment variable BROWSERLESS_TOKEN (the Hawks reach Fantrax only through Browserless; docs/SETUP.md §8)");
    this.name = "MissingBrowserlessTokenError";
  }
}

export interface FantraxSession {
  client: FantraxClient;
  /** Close the Browserless connection (Browserless bills each started 30 s; a later call reopens one). */
  close(): Promise<void>;
  /** Connections opened so far. */
  connections(): number;
}

/**
 * Kyle's Fantrax session for a cloud job: the calls run inside a Browserless browser holding FANTRAX_COOKIE (lib/
 * browserless.ts says why). Nothing connects until the first call. The job closes it once its Fantrax calls are done.
 */
export function openFantrax(opts: { allowWrites?: boolean; connect?: BrowserFantraxTransportOptions["connect"] } = {}): FantraxSession {
  const cookie = process.env.FANTRAX_COOKIE;
  if (!cookie) throw new MissingFantraxCookieError();
  // A paste that holds no name=value pair would throw a plain error in the transport and end the whole executor pass
  // (audit B-04): it is the sign-in stop for a missing cookie instead.
  if (!parseCookieHeader(cookie).length) throw new MissingFantraxCookieError("unparseable");
  if (!opts.connect && !process.env.BROWSERLESS_TOKEN) throw new MissingBrowserlessTokenError();
  const leagueId = process.env.FANTRAX_LEAGUE_ID ?? "42tulb4qmo1jpsta";
  const transport = new BrowserFantraxTransport({ connect: opts.connect ?? (() => connectBrowserless({ label: "fantrax" })), cookie, userAgent: env.fantraxUserAgent() });
  return { client: new FantraxClient(transport, leagueId, { allowWrites: opts.allowWrites }), close: () => transport.close(), connections: () => transport.connections };
}
type BrowserFantraxTransportOptions = ConstructorParameters<typeof BrowserFantraxTransport>[0];

/** The Hawks' moves made on FODS, not Fantrax: the G League's bids, two-way switches and drops, and the free-agent offers. */
export const FODS_MOVE_TYPES: readonly ActionType[] = ["gleague_bid", "two_way", "gleague_drop", "fa_offer"];

/**
 * The open exceptions that hold the Fantrax lineups (audit X-08; built on the recommended answer to the audit's question
 * on it, still Kyle's): every blocking one but those raised on a FODS move's row. A FODS drop whose re-read did not show
 * him gone holds the other FODS moves until Kyle has looked, never tonight's lineup. One raised on no row (a sign-in
 * stop, an illegal plan, Browserless down) or on a lineup's row holds the lineups as before; so does any new kind.
 */
export function lineupExceptions(db: Db, leagueId = "hawks") {
  return openExceptionsExcept(db, leagueId, FODS_MOVE_TYPES);
}

/**
 * A Fantrax job that cannot sign in, as the exception it raises and the info push the planner sends: no FANTRAX_COOKIE
 * at all or a login bounce (the cookie went stale): `login-required`; a CAPTCHA, bot check or 403: `bot-check` (audit
 * U-05: the cookie may be fine); no BROWSERLESS_TOKEN: `setup-required`.
 * Undefined for any other error, which is rethrown. The open exception holds the Hawks jobs until Kyle resolves it on
 * the site's Exceptions page.
 */
export function fantraxSignInStop(e: unknown, job: "planner" | "executor"): { kind: "login-required" | "setup-required" | "bot-check"; skipped: "no-cookie" | "no-browser" | "login-required" | "bot-check"; message: string; title: string; body: string } | undefined {
  const resume = "then resolve this exception on the site's Exceptions page so the Hawks jobs resume";
  if (e instanceof MissingBrowserlessTokenError) {
    return {
      kind: "setup-required",
      skipped: "no-browser",
      message: `BROWSERLESS_TOKEN is not set on Trigger.dev (Production), so the Hawks ${job} cannot reach Fantrax (the cloud jobs go through Browserless only): add it (docs/SETUP.md §8), ${resume}.`,
      title: "Fantrax: Browserless token needed",
      body: `The Hawks ${job} reaches Fantrax only through Browserless, and BROWSERLESS_TOKEN is not set. Add it on Trigger.dev (Production), ${resume}.`,
    };
  }
  if (e instanceof MissingFantraxCookieError && e.why === "unparseable") {
    return {
      kind: "login-required",
      skipped: "no-cookie",
      message: `FANTRAX_COOKIE on Trigger.dev (Production) does not read as a cookie (expected name=value; name=value), so the Hawks ${job} cannot read Fantrax: paste Kyle's Fantrax session cookie again (docs/SETUP.md §8), ${resume}.`,
      title: "Fantrax: the cookie does not read as one",
      body: `FANTRAX_COOKIE on Trigger.dev (Production) holds no name=value pair, so the Hawks ${job} cannot read Fantrax. Paste the cookie again (docs/SETUP.md §8), ${resume}.`,
    };
  }
  if (e instanceof MissingFantraxCookieError) {
    return {
      kind: "login-required",
      skipped: "no-cookie",
      message: `FANTRAX_COOKIE is not set on Trigger.dev (Production), so the Hawks ${job} cannot read Fantrax: add Kyle's Fantrax session cookie (docs/SETUP.md §8), ${resume}.`,
      title: "Fantrax: cookie needed",
      body: `The Hawks ${job} has no Fantrax session cookie. Add FANTRAX_COOKIE on Trigger.dev (Production), ${resume}.`,
    };
  }
  // A CAPTCHA, a bot check or a bare 403 is not a stale cookie (audit U-05): refreshing a cookie that is fine brings the
  // same stop back. It still stops the jobs (never answered: hard rule 6), and says to wait rather than refresh.
  if (e instanceof LoginRequiredError && /CAPTCHA|bot check|(?:HTTP|status) 403/i.test(e.detail)) {
    return {
      kind: "bot-check",
      skipped: "bot-check",
      message: `Fantrax answered the Hawks ${job} with a bot check, not a sign-in page (${e.detail}); it is never answered. The cookie may be fine: do not refresh it yet. Open Fantrax in your own browser; refresh FANTRAX_COOKIE only if Fantrax asks you to sign in there (docs/SETUP.md §8), ${resume}.`,
      title: "Fantrax: bot check, not a sign-in",
      body: `The Hawks ${job} met a bot check on Fantrax (${e.detail}), not a sign-in page, so the cookie may be fine: do not refresh it yet. Open Fantrax in your own browser; refresh FANTRAX_COOKIE only if it asks you to sign in, ${resume}.`,
    };
  }
  if (e instanceof LoginRequiredError) {
    return {
      kind: "login-required",
      skipped: "login-required",
      message: `Fantrax asked the Hawks ${job} for a login: refresh FANTRAX_COOKIE on Trigger.dev (docs/SETUP.md §8), ${resume}. ${e.message}`,
      title: "Fantrax: sign in needed",
      body: `The Hawks ${job} could not read your roster: the Fantrax session cookie is stale. Refresh FANTRAX_COOKIE, ${resume}.`,
    };
  }
  return undefined;
}

/**
 * The push when a Hawks plan breaks the rules (a roster-limit violation, an illegal slot): the `illegal-plan` exception
 * it raises holds every Hawks lineup, the `auto` saves included, until Kyle resolves it (audit BUG-005: raised silently).
 */
export function illegalPlanPush(date: string, errors: readonly string[]): { title: string; body: string } {
  const shown = errors.slice(0, 4);
  return {
    title: `Hawks ${date}: the plan breaks the rules, lineups held`,
    body: [...shown.map((m) => `• ${m}`), ...(errors.length > shown.length ? [`and ${errors.length - shown.length} more`] : []), "No Hawks lineup is saved until this is fixed on Fantrax and the exception is resolved on the site's Exceptions page."].join("\n"),
  };
}

const DAY = 24 * 3_600_000;

/**
 * The day's free NBA sources, cached for a day (box scores of last season for a month): the schedule, ESPN's rosters,
 * two seasons of box scores, the daily injury file and the depth charts. With `dynasty` (the ruleset that scores the
 * lines) also the dynasty value's inputs: three past seasons' box scores as parquet and the June draft; a failure there
 * is kept as `dynastyError` and the rest still loads. Given a database (`fallback`, the lineup run: audit R-08), a file that does not download does not end the run:
 * the schedule and rosters fall back to their newest copy in the database, the injury file and the depth charts to
 * their newest archived day (`archiveNbaSnapshots`), and the depth charts to none; each is listed in `fallbacks` with
 * the copy's age. The box scores have no stand-in (the projection is built on them): their failure still ends the run.
 * Without a database every failure ends the run, as before.
 *
 * A new season's files (audit BUG-047, the Dec 27 audit's recommended answer: plan the new season from July 1): while
 * the season has not started (`seasonNotStarted`), a 404 on its schedule, box scores, injury file or depth charts is
 * "not published yet": empty, said on the plan (`notYet`) and never a problem on the to-do; its ESPN rosters stand in
 * from last season's file. Last season's box scores are read as always. Any other failure is handled as above.
 */
export async function loadHawksSources(season: number, opts: { dynasty?: Ruleset; fallback?: { db: Db }; now?: Date } = {}): Promise<HawksSources> {
  const cacheDir = env.rawDir();
  const now = opts.now ?? new Date();
  const text = async (key: keyof typeof SOURCES, s: number, maxAgeMs = DAY) => (await fetchText(SOURCES[key].url({ season: s }), { cacheDir, cacheName: `${key}-${s}.csv`, maxAgeMs })).text;
  const fallbacks: SourceFallback[] = [];
  const db = opts.fallback?.db;
  const errorOf = (e: unknown) => (e as Error).message ?? String(e);
  /** A 404 while the season has not started (on the schedule read so far, or the date): the file is not published yet. */
  const notYet = (e: unknown, games: readonly NbaGame[] = []) => isNotFound(e) && seasonNotStarted(season, now, games);
  async function orCopy<T>(source: SourceFallback["source"], download: () => Promise<T>, copy: (db: Db) => Promise<{ value: T; at: Date; asOf?: string } | undefined>, alt: { none?: () => T; notPublished?: { value: () => Promise<T> | T; standIn?: string; games?: readonly NbaGame[] } } = {}): Promise<T> {
    try {
      return await download();
    } catch (e) {
      const error = errorOf(e);
      if (db) {
        const c = await copy(db).catch(() => undefined);
        if (c) {
          fallbacks.push({ source, error, copyAt: c.at.toISOString(), ...(c.asOf ? { copyAsOf: c.asOf } : {}) });
          return c.value;
        }
      }
      if (alt.notPublished && notYet(e, alt.notPublished.games)) {
        const value = await alt.notPublished.value();
        fallbacks.push({ source, error, notYet: { season, ...(alt.notPublished.standIn ? { standIn: alt.notPublished.standIn } : {}) } });
        return value;
      }
      if (!db || !alt.none) throw e;
      fallbacks.push({ source, error });
      return alt.none();
    }
  }
  const schedule = await orCopy("schedule", async () => parseNbaSchedule(parseCsv(await text("sdvNbaSchedule", season))), (d) => scheduleCopy(d, season), { notPublished: { value: () => [] } });
  const espnRosters = await orCopy("rosters", async () => parseNbaRosters(parseCsv(await text("sdvNbaRosters", season))), (d) => rostersCopy(d, season), {
    notPublished: { value: async () => parseNbaRosters(parseCsv(await text("sdvNbaRosters", season - 1, 7 * DAY))), standIn: `the ${seasonName(season - 1)} rosters file stands in`, games: schedule },
  });
  // This season's box scores: none before its first games (a 404 then is the file not published yet, audit BUG-047).
  let current: NbaPlayerGame[];
  try {
    current = parseNbaPlayerBox(parseCsv(await text("sdvNbaPlayerBox", season, 6 * 3_600_000)));
  } catch (e) {
    if (!notYet(e, schedule)) throw e;
    current = [];
    fallbacks.push({ source: "box", error: errorOf(e), notYet: { season } });
  }
  const box = [...parseNbaPlayerBox(parseCsv(await text("sdvNbaPlayerBox", season - 1, 30 * DAY))), ...current];
  const history = new Map<string, NbaPlayerGame[]>();
  for (const g of box) {
    const list = history.get(g.athleteId);
    if (list) list.push(g);
    else history.set(g.athleteId, [g]);
  }
  for (const list of history.values()) list.sort((a, b) => a.gameDate.localeCompare(b.gameDate));
  // The injury file: with no copy either it is empty here, and the run stops unless ESPN's live list stands in.
  const injuries = await orCopy(
    "injuries",
    async () => latestNbaInjuries(parseNbaInjuries(await parseParquet((await fetchBytes(SOURCES.sdvNbaInjuries.url({ season }))).bytes))),
    (d) => archivedInjuries(d),
    { none: () => ({ asOf: undefined, byAthlete: new Map<string, NbaInjuryRow>() }), notPublished: { value: () => ({ asOf: undefined, byAthlete: new Map<string, NbaInjuryRow>() }), games: schedule } },
  );
  const depth = await orCopy(
    "depth",
    async () => latestNbaDepth(parseNbaDepthCharts(await parseParquet((await fetchBytes(SOURCES.sdvNbaDepthCharts.url({ season }))).bytes))),
    (d) => archivedDepth(d),
    { none: () => latestNbaDepth([]), notPublished: { value: () => latestNbaDepth([]), games: schedule } },
  );
  const out: HawksSources = { schedule, espnRosters, history, injuries, depth, fetchedAt: new Date(), season, ...(fallbacks.length ? { fallbacks } : {}) };
  if (opts.dynasty) {
    try {
      out.dynasty = await loadDynastySources(season, opts.dynasty, text);
    } catch (e) {
      out.dynastyError = `dynasty inputs not loaded: ${(e as Error).message}`;
    }
  }
  return out;
}

async function newestSnapshot(db: Db, kind: string, periodKey?: string): Promise<{ fetchedAt: Date; periodKey: string | null; payload: unknown } | undefined> {
  const [row] = await db
    .select({ fetchedAt: snapshots.fetchedAt, periodKey: snapshots.periodKey, payload: snapshots.payload })
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, "hawks"), eq(snapshots.kind, kind), ...(periodKey !== undefined ? [eq(snapshots.periodKey, periodKey)] : [])))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  return row;
}

/** The newest copy of the season's schedule (`saveSourceCopies`), its tip-offs as dates again. */
export async function scheduleCopy(db: Db, season: number): Promise<{ value: NbaGame[]; at: Date } | undefined> {
  const row = await newestSnapshot(db, SOURCE_COPY_KINDS.schedule, String(season));
  const games = (row?.payload as { games?: Array<Omit<NbaGame, "tipoff"> & { tipoff: string }> } | undefined)?.games;
  if (!row || !games?.length) return undefined;
  return { value: games.map((g) => ({ ...g, tipoff: new Date(g.tipoff) })), at: row.fetchedAt };
}

/** The newest copy of the season's ESPN rosters (`saveSourceCopies`). */
export async function rostersCopy(db: Db, season: number): Promise<{ value: NbaRosterPlayer[]; at: Date } | undefined> {
  const row = await newestSnapshot(db, SOURCE_COPY_KINDS.rosters, String(season));
  const players = (row?.payload as { players?: NbaRosterPlayer[] } | undefined)?.players;
  if (!row || !players?.length) return undefined;
  return { value: players, at: row.fetchedAt };
}

/** The newest archived day of ESPN's injury file (`archiveNbaSnapshots`). */
async function archivedInjuries(db: Db): Promise<{ value: HawksSources["injuries"]; at: Date; asOf?: string } | undefined> {
  const row = await newestSnapshot(db, "nba-injuries");
  const p = row?.payload as { asOf?: string; rows?: NbaInjuryRow[] } | undefined;
  if (!row || !p?.asOf || !Array.isArray(p.rows)) return undefined;
  return { value: { asOf: p.asOf, byAthlete: new Map(p.rows.map((r) => [r.athleteId, r])) }, at: row.fetchedAt, asOf: p.asOf };
}

/** The newest archived day of ESPN's depth charts (`archiveNbaSnapshots`). */
async function archivedDepth(db: Db): Promise<{ value: HawksSources["depth"]; at: Date; asOf?: string } | undefined> {
  const row = await newestSnapshot(db, "nba-depth");
  const p = row?.payload as { asOf?: string; rows?: Array<{ athleteId: string; rank: number; position: string; team?: NbaTeam }> } | undefined;
  if (!row || !p?.asOf || !Array.isArray(p.rows)) return undefined;
  return { value: { asOf: p.asOf, byAthlete: new Map(p.rows.map(({ athleteId, ...d }) => [athleteId, d])) }, at: row.fetchedAt, asOf: p.asOf };
}

/**
 * The schedule's and rosters' copies (audit R-08): one each per Eastern day, from a run that downloaded them (never a
 * copy of a copy, so a copy's age stays true). Read only when a download fails (`loadHawksSources`).
 */
export async function saveSourceCopies(db: Db, sources: Pick<HawksSources, "schedule" | "espnRosters" | "season" | "fallbacks">, now: Date): Promise<{ schedule?: boolean; rosters?: boolean }> {
  const out: { schedule?: boolean; rosters?: boolean } = {};
  if (!sources.season) return out;
  const season = String(sources.season);
  const today = easternDay(now);
  const fresh = async (kind: string) => {
    const row = await newestSnapshot(db, kind, season);
    return !row || easternDay(row.fetchedAt) !== today;
  };
  const fellBack = new Set((sources.fallbacks ?? []).map((f) => f.source));
  if (!fellBack.has("schedule") && sources.schedule.length && (await fresh(SOURCE_COPY_KINDS.schedule))) {
    await saveSnapshot(db, { leagueId: "hawks", source: "sportsdataverse", kind: SOURCE_COPY_KINDS.schedule, periodKey: season, fetchedAt: now, payload: { season: sources.season, games: sources.schedule } });
    out.schedule = true;
  }
  if (!fellBack.has("rosters") && sources.espnRosters.length && (await fresh(SOURCE_COPY_KINDS.rosters))) {
    await saveSnapshot(db, { leagueId: "hawks", source: "sportsdataverse", kind: SOURCE_COPY_KINDS.rosters, periodKey: season, fetchedAt: now, payload: { season: sources.season, players: sources.espnRosters } });
    out.rosters = true;
  }
  return out;
}

/** The committed real drafts (Wikipedia, `pnpm nba:drafts`; docs/NBA-DATA-SOURCES.md → Drafts). */
export const DRAFTS_FILE = "fixtures/ingest/nba/drafts-wikipedia.csv";

/**
 * The last two NBA drafts' picks for season `season`'s rookies and sophomores, from the committed file. ESPN's
 * `espn_nba_draft` files hold its pre-draft prospect order, not the picks (Nov 22 2026; Kyle: "Real picks now"). A draft
 * missing from the file stops the dynasty values with a note (run `pnpm nba:drafts` after the June draft): its rookies
 * are never valued as undrafted for want of a file.
 */
export function realDrafts(season: number, file: string = repoFile(DRAFTS_FILE)): NbaDraftPick[] {
  const picks = parseNbaDraft(parseCsv(readFileSync(file, "utf8")));
  for (const d of [season - 1, season - 2]) if (!picks.some((p) => p.draft === d)) throw new Error(`the real drafts file has no ${d} draft: run pnpm nba:drafts`);
  return picks.filter((p) => p.draft === season - 1 || p.draft === season - 2);
}

async function loadDynastySources(season: number, ruleset: Ruleset, text: (key: keyof typeof SOURCES, s: number, maxAgeMs?: number) => Promise<string>): Promise<HawksDynastySources> {
  const seasons = new Map<number, DynastySeason>();
  for (let s = season - 3; s <= season - 1; s++) {
    const rows = (await parseParquet((await fetchBytes(SOURCES.sdvNbaPlayerBoxParquet.url({ season: s }))).bytes)).filter((r) => ESPN_TEAM_IDS[Number(r.team_id)] !== undefined);
    seasons.set(s, buildDynastySeason(s, parseNbaPlayerBox(rows), ruleset));
  }
  const draft = realDrafts(season);
  const birthDates = new Map(parseNbaRosters(parseCsv(await text("sdvNbaRosters", season - 1, 30 * DAY))).filter((r) => r.dateOfBirth).map((r) => [r.athleteId, r.dateOfBirth!]));
  return { currentSeason: season, seasons, draft, birthDates };
}

/**
 * The dynasty values of a roster (every player, the G-League unit included) from the resolved ESPN ids, with the pick
 * table; undefined without a fit, and a note instead of values when the inputs could not be loaded. A player off this
 * season's ESPN rosters is found by name in the past seasons' lines (unique matches only), so last season counts.
 */
/** The fit's window with Kyle's trade weights on it, when `front-office.json` has them for every season. */
export function tradeWindow(window: { seasons: number; decay: number }): HawksDynasty["window"] {
  const weights = frontOfficeConfig().trades?.weights;
  if (weights && weights.length !== window.seasons) throw new Error(`front-office.json trades.weights has ${weights.length} seasons, the dynasty window ${window.seasons}`);
  return { ...window, ...(weights ? { weights } : {}) };
}

export function hawksDynasty(players: ReadonlyArray<{ id: string; name: string; athleteId?: string }>, sources: HawksSources, fit: DynastyFit | undefined, aliases: Record<string, string> = {}, guard?: NameGuard): HawksDynasty | undefined {
  if (!fit) return undefined;
  const d = sources.dynasty;
  // Without inputs the season still comes from the sources (0 only when they do not say it, read as missing: audit BUG-020).
  if (!d) return { model: fit.version, currentSeason: knownSeason(sources.season) ?? 0, window: tradeWindow(fit.window), values: [], picks: [], note: sources.dynastyError ?? "dynasty inputs were not loaded for this run" };
  // The current season's start (study C, Oct 28 2026): each team's games so far, capped at the largest shipped checkpoint,
  // and each player's line over each checkpoint's games, so a checkpoint's coefficients get the features they were fitted
  // on (audit BUG-120: at 13 team games the 10-game fit was fed 13-game rates).
  const checkpoints = fit.aging.start?.checkpoints.map((c) => c.n) ?? [];
  const start = fit.aging.start && sources.ruleset ? seasonStartAtCheckpoints([...flatten(sources.history)].filter((g) => g.season === d.currentSeason), sources.ruleset, checkpoints) : undefined;
  const values = nbaDynastyValues({ fit, currentSeason: d.currentSeason, seasons: d.seasons, draft: d.draft, ...(start ? { start } : {}) }, dynastyPlayerInputs(players, { dynasty: d, espnRosters: sources.espnRosters, history: sources.history }, aliases, guard));
  return { model: fit.version, currentSeason: d.currentSeason, window: tradeWindow(fit.window), values, picks: dynastyPickTable(fit, d.currentSeason), ...(fit.draft.byRank ? { pickRanks: fit.draft.byRank } : {}) };
}

export async function loadHawksRoster(client: FantraxClient): Promise<FantraxRoster> {
  return (await fetchRosterInfo(client)).roster;
}

/** The roster with the raw response, for `archiveFantraxRoster`. */
export async function loadHawksRosterInfo(client: FantraxClient): Promise<{ data: unknown; roster: FantraxRoster }> {
  return fetchRosterInfo(client);
}

/**
 * Keep the raw getTeamRosterInfo response of every read on record (`fantrax-roster` snapshots keyed by the planned
 * day, trimmed by `trimRosterInfo`): the lock heuristic, the opponent read and any field the parser does not use yet
 * can be checked from our own database instead of a page capture on Kyle's PC. One row per read; `fetchedAt` orders them.
 */
export async function archiveFantraxRoster(db: Db, input: { data: unknown; date: string; now: Date; teamId: string; read: "plan" | "opponent" | "trade" | "execute-before" | "execute-after"; actionId?: string }): Promise<string> {
  return saveSnapshot(db, {
    leagueId: "hawks",
    source: "fantrax",
    kind: "fantrax-roster",
    periodKey: input.date,
    fetchedAt: input.now,
    payload: { read: input.read, teamId: input.teamId, actionId: input.actionId, response: trimRosterInfo(input.data) },
  });
}

/**
 * The newest plan read of the Hawks' own roster on record (`archiveFantraxRoster`, read "plan": a read that answered
 * another team is never archived as one), parsed; undefined when none is stored. For the session tools (audit BUG-034).
 */
export async function newestPlanRoster(db: Db): Promise<{ roster: FantraxRoster; readAt: Date } | undefined> {
  const rows = await db
    .select({ fetchedAt: snapshots.fetchedAt, payload: snapshots.payload })
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, "hawks"), eq(snapshots.kind, "fantrax-roster")))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(50);
  for (const r of rows) {
    const p = (r.payload ?? {}) as { read?: string; response?: unknown };
    if (p.read !== "plan" || !p.response) continue;
    try {
      return { roster: parseRosterInfo(p.response), readAt: r.fetchedAt };
    } catch {
      // A response the parser no longer reads: the one before it.
    }
  }
  return undefined;
}

/** One player's rest-of-season input, the same for the Hawks' plan and another team's trade values. */
function rosInput(p: FantraxRoster["players"][number], athleteId: string | undefined, team: NbaRosterPlayer["team"] | undefined, injury: NbaInjuryRow | undefined, sources: HawksSources, date: string, fit: NbaFit | undefined): RosPlayerInput {
  const depthRank = athleteId ? sources.depth.byAthlete.get(athleteId)?.rank : undefined;
  return {
    id: p.scorerId,
    name: p.name,
    team,
    position: p.positions[0] ?? "G",
    history: athleteId ? (sources.history.get(athleteId) ?? []) : [],
    injury,
    onIl: p.status === "ir",
    appearances: fit && athleteId ? nbaAppearances(sources.history.get(athleteId) ?? [], team, sources.schedule, date, boxThroughFor(sources, date), appearanceFlagsOf(fit.params)) : undefined,
    priorMinutes: depthRank !== undefined ? DEPTH_RANK_MINUTES[depthRank] ?? 2 : undefined,
  };
}

export interface HawksTeamValues {
  teamId: string;
  teamName: string;
  date: string;
  model: string;
  /** Rest-of-season values per main-roster player (IR included, the G-League unit left out), best first. */
  ros: RosPlayerValue[];
  /** Every player on the roster as Fantrax lists him (the G-League unit too, with `status` "minors"). */
  players: Array<{ id: string; name: string; positions: string[]; status: FantraxRoster["players"][number]["status"]; nbaTeam?: string }>;
  unmatched: string[];
  /** Later-season values (with the dynasty fit), computed as for the Hawks' own plan. */
  dynasty?: HawksDynasty;
  /** The team's draft picks as Fantrax lists them (Kyle, Oct 28 2026: other teams' picks). */
  picks: FantraxRoster["picks"];
  /** With a name guard (the free-agent pool): the players whose name match it refused, and why. */
  namesakes?: Array<{ id: string; name: string; reason: string }>;
}

/**
 * A player's NBA team today: Fantrax's (it follows a real trade the day it happens), else ESPN's roster file's (which
 * can lag by days). Every count of his games uses it: the game, P(plays), rest of season, trade values and the G-League
 * projections (audit D-02, BUG-037; the matchup odds take the same team in the BUG-007 fix).
 */
export function nbaTeamToday(p: { nbaTeam?: string | null }, espn: { team?: NbaTeam } | undefined): NbaTeam | undefined {
  return normalizeNbaTeam(p.nbaTeam) ?? espn?.team;
}

/**
 * Another team's rest-of-season values (a trade partner's), computed exactly as the Hawks' own in `planHawksDay`: the
 * same id matching, the same newest-wins injury report (ESPN against the tag on this read; no tag history for them),
 * the same projection. The site grades a trade from this and the latest plan's `ros`, as `pnpm hawks:trade` does.
 * `guard` is for the free-agent pool only (`NameGuard`): a namesake of a rostered player gets no history.
 */
export function hawksTeamValues(input: { roster: FantraxRoster; sources: HawksSources; fit: NbaFit; date: string; crosswalk?: NbaIdCrosswalk; aliases?: Record<string, string>; dynastyFit?: DynastyFit; guard?: NameGuard }): HawksTeamValues {
  const { roster, sources, date } = input;
  const ruleset = hawksRuleset(sources);
  const resolved = resolveNbaIds(roster.players.map((p) => ({ id: p.scorerId, name: p.name })), sources.espnRosters, { crosswalk: input.crosswalk, aliases: input.aliases, guard: input.guard });
  const inputs: RosPlayerInput[] = [];
  const players: HawksTeamValues["players"] = [];
  const unmatched: string[] = [];
  for (const p of roster.players) {
    const m = resolved.get(p.scorerId)!;
    const espn = m.athleteId ? sources.espnRosters.find((r) => r.athleteId === m.athleteId) : undefined;
    const team = nbaTeamToday(p, espn);
    players.push({ id: p.scorerId, name: p.name, positions: p.positions, status: p.status, ...(team ? { nbaTeam: team } : {}) });
    if (p.status === "minors") continue;
    if (!m.athleteId) unmatched.push(p.name);
    const report = newestInjury(espnInjury(sources, m.athleteId), p.tag, undefined);
    inputs.push(rosInput(p, m.athleteId, team, report.injury, sources, date, input.fit));
  }
  const name = roster.teams.find((t) => t.id === roster.teamId)?.name ?? roster.teamId;
  const dynasty = hawksDynasty(roster.players.map((p) => ({ id: p.scorerId, name: p.name, athleteId: resolved.get(p.scorerId)?.athleteId })), sources, input.dynastyFit, input.aliases, input.guard);
  const namesakes = input.guard
    ? roster.players.flatMap((p) => {
        const reason = resolved.get(p.scorerId)?.refused ?? dynasty?.values.find((v) => v.id === p.scorerId)?.namesake;
        return reason ? [{ id: p.scorerId, name: p.name, reason }] : [];
      })
    : undefined;
  return { teamId: roster.teamId, teamName: name, date, model: `projection ${input.fit.version}`, ros: nbaRestOfSeason({ ruleset, fit: input.fit, schedule: sources.schedule, date, players: inputs }), players, unmatched, ...(dynasty ? { dynasty } : {}), picks: roster.picks ?? [], ...(namesakes ? { namesakes } : {}) };
}

/**
 * The G-League unit (Fantrax's "minors") projected as if called up, for the tank tracker's call-up costs (Kyle, Dec 10
 * 2026; docs/TANK-TRACKER.md): the same id matching, injury report and rest-of-season projection as the main roster's
 * (`hawksTeamValues`), each player as a bench player of the main roster. A player with no NBA team or no projection is
 * left out (a call-up of his adds nothing the forecast can see).
 */
export function stashProjections(input: { roster: FantraxRoster; sources: HawksSources; fit: NbaFit; date: string; crosswalk?: NbaIdCrosswalk; aliases?: Record<string, string> }): Array<{ id: string; name: string; positions: string[]; status: string; nbaTeam?: string; perGame: number; pPlay: number }> {
  const { roster, sources, date } = input;
  const minors = roster.players.filter((p) => p.status === "minors");
  if (!minors.length) return [];
  const ruleset = hawksRuleset(sources);
  const resolved = resolveNbaIds(minors.map((p) => ({ id: p.scorerId, name: p.name })), sources.espnRosters, { crosswalk: input.crosswalk, aliases: input.aliases });
  const inputs: RosPlayerInput[] = [];
  for (const p of minors) {
    const m = resolved.get(p.scorerId)!;
    if (!m.athleteId) continue;
    const team = nbaTeamToday(p, sources.espnRosters.find((r) => r.athleteId === m.athleteId));
    if (!team) continue;
    const report = newestInjury(espnInjury(sources, m.athleteId), p.tag, undefined);
    // Projected as a main-roster player would be: the status is the forecast's, not the G-League unit's.
    inputs.push(rosInput({ ...p, status: "reserve" }, m.athleteId, team, report.injury, sources, date, input.fit));
  }
  if (!inputs.length) return [];
  const ros = nbaRestOfSeason({ ruleset, fit: input.fit, schedule: sources.schedule, date, players: inputs });
  const byId = new Map(minors.map((p) => [p.scorerId, p]));
  return ros
    .filter((r) => r.perGame > 0 && r.pPlay > 0 && r.team)
    .map((r) => {
      const p = byId.get(r.id)!;
      return { id: r.id, name: r.name, positions: p.positions, status: "reserve", ...(r.team ? { nbaTeam: r.team } : {}), perGame: Math.round(r.perGame * 100) / 100, pPlay: Math.round(r.pPlay * 100) / 100 };
    });
}

/** Fantrax's rows are believed only above these (audit D-10): enough players to judge, and a clear majority. */
export const FANTRAX_SHAPE_MIN_ROWS = 3;
/** How long before the day's first NBA tip-off a locked row is a data problem, not a lock. */
export const FANTRAX_EARLY_LOCK_MS = 15 * 60_000;

/**
 * Whether this run believes Fantrax's game cells (`cells`) and lock marks (`locks`), and why not (audit D-10). Both are
 * read from the roster page by guesswork: the game cell is a column of the table, the lock is a row without the swap
 * control (unverified). Not believed: a header with no Opponent column; a read of the planned day in which none of the
 * Hawks whose teams play by ESPN's schedule shows a game; most rows locked before any NBA game of the day has tipped
 * off. Then ESPN's schedule stands in for the run (who plays, and the lock at each tip-off).
 */
export function fantraxReadShape(
  roster: Pick<FantraxRoster, "opponentColumn">,
  rows: ReadonlyArray<{ p: Pick<FantraxRoster["players"][number], "status" | "locked">; espnTipoff?: Date; platformSaysGame: boolean }>,
  day: Pick<ReturnType<typeof gamesOn>, "games">,
  now: Date | undefined,
  readToday: boolean,
): { cells: boolean; locks: boolean; problems: string[] } {
  const problems: string[] = [];
  let cells = true;
  if (roster.opponentColumn === "missing") {
    cells = false;
    problems.push("Fantrax's roster table has no Opponent column, so its game cells say nothing: who plays comes from ESPN's schedule this run");
  } else if (readToday) {
    const playing = rows.filter((r) => r.espnTipoff);
    if (playing.length >= FANTRAX_SHAPE_MIN_ROWS && !playing.some((r) => r.platformSaysGame)) {
      cells = false;
      problems.push(`Fantrax showed no game for any of the ${playing.length} Hawks whose teams play today by ESPN's schedule, so its game cells are not believed: ESPN's schedule stands this run`);
    }
  }
  let locks = true;
  const firstTip = day.games.filter((g) => g.timeValid !== false).map((g) => g.tipoff.getTime()).sort((a, b) => a - b)[0];
  if (now && firstTip !== undefined && now.getTime() < firstTip - FANTRAX_EARLY_LOCK_MS) {
    const open = rows.filter((r) => r.p.status !== "ir");
    const locked = open.filter((r) => r.p.locked).length;
    if (locked >= FANTRAX_SHAPE_MIN_ROWS && locked * 2 > open.length) {
      locks = false;
      const clock = (ms: number) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit" }).format(new Date(ms));
      problems.push(`Fantrax showed ${locked} of ${open.length} Hawks rows locked at ${clock(now.getTime())} PT, before the day's first tip-off at ${clock(firstTip)} PT, so its lock marks are not believed: each player locks at his game's tip-off this run`);
    }
  }
  return { cells, locks, problems };
}

export interface FantraxPeriodCheck {
  /** The Eastern day planned. */
  planned: string;
  /** Fantrax's period stamps as instants, and as Eastern days. */
  startAt: string;
  endAt: string;
  startDay: string;
  endDay: string;
  /** The Eastern day the period is for, under `FANTRAX_PERIOD_STAMP_LAG_MS`. */
  periodDay: string;
  /** The planned day is the period's own: its midday lies in the stamps moved on by the lag, the end left out. */
  contains: boolean;
}

/**
 * How far Fantrax's period stamps run behind the day they are for, as Kyle's Oct 21 2026 capture showed: the period for
 * Eastern day D reads D-1 00:00 to D 00:00 Eastern. One named convention (audit Dec 27 2026, BUG-057): the check used
 * the stamps' own days with both ends in, so a plan for D-1 also read as contained.
 */
export const FANTRAX_PERIOD_STAMP_LAG_MS = 86_400_000;

/**
 * Fantrax's displayed lineup period (`displayedStartDate` / `displayedEndDate`) against the planned day (audit H-01: the
 * plan assumed the roster Fantrax answers with is for the day planned, and the executor's period check came from the
 * same assumption). Only recorded for now: what the stamps mean is unverified (the Oct 21 2026 capture of period 2,
 * Oct 21, reads Oct 20 00:00 to Oct 21 00:00 Eastern), so a week of runs is read before a mismatch refuses a plan.
 * Undefined when the read had no stamps.
 */
export function fantraxPeriodCheck(roster: Pick<FantraxRoster, "periodStartMs" | "periodEndMs">, planned: string): FantraxPeriodCheck | undefined {
  if (roster.periodStartMs === undefined || roster.periodEndMs === undefined) return undefined;
  const start = new Date(roster.periodStartMs);
  const end = new Date(roster.periodEndMs);
  const startDay = easternDay(start);
  const endDay = easternDay(end);
  const lag = FANTRAX_PERIOD_STAMP_LAG_MS;
  // Midday on each side, so a daylight-saving hour moves neither day.
  const periodDay = easternDay(new Date((roster.periodStartMs + roster.periodEndMs) / 2 + lag));
  const midday = Date.parse(`${planned}T12:00:00-05:00`);
  const contains = roster.periodStartMs + lag <= midday && midday < roster.periodEndMs + lag;
  return { planned, startAt: start.toISOString(), endAt: end.toISOString(), startDay, endDay, periodDay, contains };
}

/** Pure: the day's plan from a roster and the sources. */
export function planHawksDay(input: HawksPlanInput): HawksDayPlan {
  const { ruleset, roster, sources, date } = input;
  const day = gamesOn(sources.schedule, date, { regularSeasonOnly: true });
  const rules = toRulesRoster(roster);
  const resolved = resolveNbaIds(roster.players.map((p) => ({ id: p.scorerId, name: p.name })), sources.espnRosters, { crosswalk: input.crosswalk, aliases: input.aliases });
  const players: DailyPlayer[] = [];
  const unmatched: string[] = [];
  const contexts = input.fit ? nbaDayContexts(sources.schedule, date, flatten(sources.history), ruleset) : undefined;
  const rosInputs: RosPlayerInput[] = [];
  // Fantrax's opponent cell is for the day the roster was read. When that is the planned day (the cloud run reads it at
  // `now`), Fantrax showing no game wins over ESPN's schedule (audit BUG-212): Fantrax scores the day, and a postponed
  // game, or a trade ESPN's daily file has not caught up with, scores nothing there.
  const readToday = !!input.now && easternDay(input.now) === date;
  const rows = roster.players
    .filter((p) => p.status !== "minors")
    .map((p) => {
      const m = resolved.get(p.scorerId)!;
      const espn = m.athleteId ? sources.espnRosters.find((r) => r.athleteId === m.athleteId) : undefined;
      // His NBA team today: Fantrax's (it follows a real trade the day it happens; ESPN's roster file can lag by days),
      // else ESPN's (audit D-02: a traded player's new team's games went uncounted until the file caught up). Either way
      // the game and its tip-off come from ESPN's schedule, which drops a postponed game: that stays the veto.
      const fantraxTeam = normalizeNbaTeam(p.nbaTeam);
      const team = nbaTeamToday(p, espn);
      return { p, m, espn, fantraxTeam, team, espnTipoff: team ? day.teams.get(team) : undefined, platformSaysGame: p.opponent.trim() !== "" };
    });
  // Fantrax's game cells and lock marks are believed only when they look like Fantrax's (audit D-10): a changed roster
  // page would otherwise read as nobody plays, or everybody is locked, and every run would end "No moves" in silence.
  const shape = fantraxReadShape(roster, rows, day, input.now, readToday);
  const espnWhole = espnInjuriesWhole(sources, input.now ?? new Date(`${date}T17:00:00Z`));
  const healthyOnIr: NonNullable<HawksDayPlan["healthyOnIr"]> = [];
  const threeDaysBack = easternDay(new Date(Date.parse(`${date}T12:00:00Z`) - 3 * 86_400_000));
  for (const { p, m, espn, fantraxTeam, team, espnTipoff, platformSaysGame: shown } of rows) {
    const current = rules.players.find((x) => x.id === p.scorerId)!;
    const platformSaysGame = shape.cells ? shown : !!espnTipoff;
    const fantraxNoGame = readToday && !!espnTipoff && !platformSaysGame;
    const tipoff = fantraxNoGame ? undefined : espnTipoff;
    const report = newestInjury(espnInjury(sources, m.athleteId), p.tag, input.fantraxTagSince?.get(p.scorerId), { ...(input.fantraxTagsFrom ? { tagsFrom: input.fantraxTagsFrom } : {}) });
    const e = dailyExpectation({
      ruleset,
      position: p.positions[0] ?? "G",
      history: m.athleteId ? (sources.history.get(m.athleteId) ?? []) : [],
      tipoff,
      injury: report.injury,
      onIl: p.status === "ir",
      depthRank: m.athleteId ? sources.depth.byAthlete.get(m.athleteId)?.rank : undefined,
      fit: input.fit,
      context: team ? contexts?.get(team) : undefined,
      // The same team as the game's (audit BUG-037): with ESPN's stale team, each old-team game after a trade read as a miss.
      appearances: input.fit && m.athleteId ? nbaAppearances(sources.history.get(m.athleteId) ?? [], team, sources.schedule, date, boxThroughFor(sources, date), appearanceFlagsOf(input.fit.params)) : undefined,
      season: nbaSeasonOfDay(date),
    });
    // On IR with no injury report on either site, and in a game today or lately (audit D-12): said, never moved.
    if (p.status === "ir" && m.athleteId && espnWhole && !p.tag && !report.injury) {
      const played = (sources.history.get(m.athleteId) ?? []).some((g) => g.gameDate >= threeDaysBack && g.gameDate < date && (g.stats.min ?? 0) > 0);
      if (espnTipoff || played) healthyOnIr.push({ id: p.scorerId, name: p.name, ...(team ? { team } : {}), why: played ? "he has played in the last three days" : `${team} plays today` });
    }
    // Unmatched, he has no data and is worth 0 whatever his game; the run pushes his name once (`unmatchedNotices`).
    let note = m.athleteId ? `${team ?? "?"}: ${e.note}` : `no ESPN match (${m.via}): no data, valued 0${tipoff ? `; ${team} plays today` : "; treated as no game"}`;
    if (!m.athleteId) unmatched.push(p.name);
    if (m.athleteId && fantraxTeam && espn?.team && fantraxTeam !== espn.team) note += ` [Fantrax has him on ${fantraxTeam}, ESPN's roster file on ${espn.team}: ${fantraxTeam}'s game counts]`;
    if (report.source === "Fantrax") note += ` [Fantrax: ${p.tag!.label}${report.overrode ? (report.by === "stricter" ? ", stricter than ESPN (which is newer is not known)" : ", newer than ESPN") : ""}]`;
    else if (report.overrode && p.tag) note += report.by === "stricter" ? ` [ESPN stricter than Fantrax's ${p.tag.label} (which is newer is not known)]` : ` [ESPN newer than Fantrax's ${p.tag.label}]`;
    if (fantraxNoGame) note += " [Fantrax shows no game: -; ESPN's schedule has one, Fantrax wins]";
    else if (platformSaysGame !== !!tipoff) note += ` [Fantrax ${platformSaysGame ? "shows a game" : "shows no game"}: ${p.opponent.replace(/<br\/?>/g, " ") || "-"}]`;
    // A game whose time ESPN has not set carries midnight Eastern as a placeholder (audit BUG-117): he plays today, but
    // the instant is no tip-off, so it locks nobody, books no pre-tip run and is not sent with the moves.
    const tipKnown = fantraxNoGame ? undefined : knownTipoff(day, team);
    if (tipoff && !tipKnown) note += " [tip-off time not set yet]";
    const started = !!tipKnown && !!input.now && tipKnown.getTime() <= input.now.getTime();
    if (started && !p.locked) note += " [game started: locked by the schedule]";
    const rowLocked = shape.locks && p.locked;
    players.push({ id: p.scorerId, name: p.name, positions: p.positions, status: p.status === "ir" ? "IL" : undefined, locked: rowLocked || started, currentSlot: current.currentSlot, expected: e.expected, note, tipoff: tipKnown, athleteId: m.athleteId, pPlay: e.availability, perGame: e.perGame, ...(e.projection?.minutes !== undefined ? { minutes: e.projection.minutes } : {}) });
    rosInputs.push(rosInput(p, m.athleteId, team, report.injury, sources, date, input.fit));
  }
  const ros = input.fit ? nbaRestOfSeason({ ruleset, fit: input.fit, schedule: sources.schedule, date, players: rosInputs }) : [];
  const plan = planDailyLineup(ruleset, players);
  const model = input.fit ? `projection ${input.fit.version}` : "availability baseline v0";
  const asOf = sourcesAsOf(sources, date);
  const fantraxLocked = new Map(roster.players.map((p) => [p.scorerId, p.locked]));
  const lockCheck = hawksLockCheck(players.map((p) => ({ id: p.id, name: p.name, tipoff: p.tipoff, fantraxLocked: fantraxLocked.get(p.id) ?? false })), input.now ?? new Date(0));
  const dynasty = hawksDynasty(roster.players.map((p) => ({ id: p.scorerId, name: p.name, athleteId: resolved.get(p.scorerId)?.athleteId })), sources, input.dynastyFit, input.aliases);
  const out: HawksDayPlan = { date, fantraxPeriod: roster.period, teamId: roster.teamId, record: roster.record, rank: roster.rank, teams: roster.teams, roster: roster.players.map((p) => ({ id: p.scorerId, name: p.name, positions: p.positions, status: p.status })), players, plan, games: day.games, unmatched, model, ros, ...(dynasty ? { dynasty } : {}), lockCheck, ...(shape.problems.length ? { fantraxProblems: shape.problems } : {}), ...(shape.locks ? {} : { lockMarksIgnored: true as const }), text: "", sourcesAsOf: asOf };
  const periodCheck = fantraxPeriodCheck(roster, date);
  if (periodCheck) out.periodCheck = periodCheck;
  const countOnly = rosterCountOnly(ruleset, plan.lineup, plan.violations);
  if (countOnly) out.rosterLimit = countOnly.map((v) => v.message);
  if (healthyOnIr.length) out.healthyOnIr = healthyOnIr;
  out.text = describeHawksPlan(out);
  return out;
}

function* flatten(history: Map<string, NbaPlayerGame[]>): Iterable<NbaPlayerGame> {
  for (const list of history.values()) yield* list;
}

export function describeHawksPlan(p: HawksDayPlan): string {
  const lines: string[] = [];
  const gain = p.plan.expected - p.plan.currentExpected;
  lines.push(`Hawks ${p.date}: ${p.games.length} NBA games. Best lineup ${p.plan.expected.toFixed(1)} vs current ${p.plan.currentExpected.toFixed(1)} (+${gain.toFixed(1)}).`);
  if (p.plan.moves.length) lines.push("Moves: " + p.plan.moves.map((m) => `${m.name} ${m.from}→${m.to}`).join("; "));
  else lines.push("No moves: the current lineup is already the best.");
  for (const s of p.plan.starters) lines.push(`  ${s.slot.padEnd(3)} ${s.player.name} ${s.player.expected.toFixed(1)} — ${s.player.note}`);
  const bench = p.players.filter((x) => !p.plan.starters.some((s) => s.player.id === x.id));
  if (bench.length) lines.push("Bench: " + bench.map((b) => `${b.name} ${b.expected.toFixed(1)}${b.expected === 0 ? ` (${b.note.split(";")[0]})` : ""}`).join(", "));
  if (p.plan.emptyValueSlots.length) lines.push(`Slots with nobody worth starting: ${p.plan.emptyValueSlots.join(", ")}`);
  for (const m of p.matchup ? [p.matchup, ...(p.moreMatchups ?? [])] : []) {
    const span = m.window === "fantrax" ? `period ${m.period} ${m.dates.join(" + ")}${m.daysPlayed ? ` (${m.daysPlayed} day${m.daysPlayed === 1 ? "" : "s"} already played, not counted)` : ""}` : `${m.dates.join(" + ")} (period boundaries not read; today + tomorrow assumed)`;
    lines.push(`Matchup vs ${m.opponentName}, ${span}: P(win) ${(100 * m.pWin).toFixed(0)}% (${m.expected.toFixed(0)} vs ${m.theirExpected.toFixed(0)} expected; my p10-p90 ${m.p10.toFixed(0)}-${m.p90.toFixed(0)})${m.rosterNote ? `; ${m.rosterNote}` : ""}.`);
  }
  if (!p.matchup && p.matchupNote) lines.push(`Matchup odds: ${p.matchupNote}`);
  if (p.tankGame && tankGameMatters(p.tankGame)) lines.push(p.tankGame.line);
  if (p.unmatched.length) lines.push(`Not on an ESPN roster (no data): ${p.unmatched.join(", ")}`);
  const lock = p.lockCheck ? describeLockCheck(p.lockCheck) : undefined;
  if (lock) lines.push(lock);
  for (const f of p.fantraxProblems ?? []) lines.push(`FANTRAX READ: ${f}.`);
  const errors = p.plan.violations.filter((v) => v.severity === "error");
  for (const h of p.healthyOnIr ?? []) lines.push(`HEALTHY ON IR: ${h.name} has no injury report on ESPN or Fantrax and ${h.why}; the lineup never moves anyone off IR, activating him is a roster move on Fantrax.`);
  if (p.rosterLimit) lines.push(`ROSTER LIMIT: ${p.rosterLimit.join("; ")} Only a roster move fixes it (a drop, or IR for an injured player); the best lineup of the others is still saved.`);
  else if (errors.length) lines.push("RULE ERRORS: " + errors.map((v) => v.message).join("; "));
  const injuries = p.sourcesAsOf.liveInjuries ? `Injuries: ESPN live at ${pacificTime(p.sourcesAsOf.liveInjuries)} PT and Fantrax's tags, newest wins` : `Injuries as of ${p.sourcesAsOf.injuries ?? "?"} (ESPN daily; the live list was not read) and Fantrax's tags`;
  // Each tagged player's P(plays) is in his own line (audit B-02: a fixed "GTD at half" here no longer said the rule).
  lines.push(`${injuries}; box scores through ${p.sourcesAsOf.boxThrough ?? "?"}; ${p.model}.`);
  const partial = p.sourcesAsOf.liveInjuriesPartial;
  if (partial) lines.push(`ESPN's live list held ${partial.players} player${partial.players === 1 ? "" : "s"} against ${partial.daily} on the daily file of ${p.sourcesAsOf.injuries ?? "?"}: the daily file stands for anyone missing from it.`);
  for (const f of p.sourcesAsOf.fallbacks ?? []) lines.push(`SOURCE FALLBACK: ${f}.`);
  if (p.sourcesAsOf.staleGameDays.length) lines.push(`STALE SOURCES: the box scores are missing ${p.sourcesAsOf.staleGameDays.length} completed game day(s) (${p.sourcesAsOf.staleGameDays.join(", ")}); the projections have not seen them.`);
  return lines.join("\n");
}

/**
 * The main-roster players no ESPN player matches, each said once (audit D-02): with no data he is worth 0 every day, so
 * the plan never starts him, and only the alias file can fix it. A player Fantrax shows on no NBA team is left out (he
 * has no games to miss). The message starts with his name, which the notice is kept once by.
 */
export function unmatchedNotices(roster: Pick<FantraxRoster, "players">, unmatched: readonly string[]): Array<{ name: string; team: string; dedupeOn: string; message: string; title: string; body: string }> {
  const names = new Set(unmatched);
  return roster.players.flatMap((p) => {
    const team = normalizeNbaTeam(p.nbaTeam);
    if (p.status === "minors" || !team || !names.has(p.name)) return [];
    const dedupeOn = `${p.name} (${team}) matches no ESPN player`;
    return [
      {
        name: p.name,
        team,
        dedupeOn,
        message: `${dedupeOn}: the Hawks plan values him 0 every day and never starts him, until leagues/hawks/name-aliases.json (or espn-ids.json) names him.`,
        title: `Hawks: ${p.name} has no ESPN data, so he is never started`,
        body: `Fantrax has ${p.name} on ${team}, but no player on ESPN's rosters matches that name, so every lineup values him 0. A chat on this repo fixes it: his ESPN name goes in leagues/hawks/name-aliases.json (or his ESPN id in leagues/hawks/espn-ids.json).`,
      },
    ];
  });
}

/** How a roster's players are read for the odds; Kyle's own read takes the lineup's inputs (audit BUG-007). */
export interface MatchupRosterOptions {
  crosswalk?: NbaIdCrosswalk;
  aliases?: Record<string, string>;
  /** The run's instant. With the roster read at it, an empty Fantrax game cell for the day wins over ESPN's schedule. */
  now?: Date;
  /** The roster is an archived read, not this run's: its game cells are another day's, so ESPN's schedule stands. */
  archived?: boolean;
  /** Since when Fantrax has shown each player's tag (`fantraxTagSince`, Kyle's team), and the oldest read it rests on. */
  tagSince?: Map<string, Date>;
  tagsFrom?: Date;
}

/**
 * A Fantrax roster as matchup players: today's projection and P(plays), each player's own spread (`pnpm hawks:matchup`
 * does the same). Both are the lineup's own numbers (`dailyExpectation`'s fitted path; audit BUG-129: the odds used the
 * plain appearance rate and no context, so a player one game back from an absence was 0.41 here and 0.55 in the
 * lineup): the day's context for a team that plays today, the return ramp, and `tonightPlayRate` for an untagged player.
 * And from the lineup's inputs (audit BUG-007 of Dec 27 2026: an older ESPN GTD beat a fresh Fantrax OUT here, and a
 * game Fantrax showed none for still counted): his team is Fantrax's, else ESPN's; his report is `newestInjury` with the
 * tag history when given; on the day the roster was read, Fantrax showing no game for him takes that day out.
 */
export function matchupPlayers(roster: FantraxRoster, sources: HawksSources, fit: NbaFit, date: string, opts: MatchupRosterOptions = {}): MatchupPlayer[] {
  const resolved = resolveNbaIds(roster.players.map((p) => ({ id: p.scorerId, name: p.name })), sources.espnRosters, opts);
  const contexts = nbaDayContexts(sources.schedule, date, flatten(sources.history), hawksRuleset(sources));
  const ramp = fit.params.returnRamp;
  const day = gamesOn(sources.schedule, date, { regularSeasonOnly: true });
  const readToday = !opts.archived && !!opts.now && easternDay(opts.now) === date;
  const rows = roster.players
    .filter((p) => p.status !== "minors")
    .map((p) => {
      const m = resolved.get(p.scorerId)!;
      const espn = m.athleteId ? sources.espnRosters.find((x) => x.athleteId === m.athleteId) : undefined;
      const team = normalizeNbaTeam(p.nbaTeam) ?? espn?.team;
      return { p, m, team, espnTipoff: team ? day.teams.get(team) : undefined, platformSaysGame: p.opponent.trim() !== "" };
    });
  // Fantrax's cells are believed only when the read looks like Fantrax's, as in the lineup (`fantraxReadShape`, audit D-10).
  const cells = fantraxReadShape(roster, rows, day, opts.now, readToday).cells;
  return rows.map(({ p, m, team, espnTipoff, platformSaysGame }) => {
    const hist = m.athleteId ? sources.history.get(m.athleteId) ?? [] : [];
    const position = p.positions[0] ?? "G";
    const appearances = m.athleteId ? nbaAppearances(hist, team, sources.schedule, date, boxThroughFor(sources, date), appearanceFlagsOf(fit.params)) : [];
    const context: NbaContext = { ...(team ? contexts.get(team) : undefined), returnRun: ramp ? returnRun(appearances, ramp.absence, ramp.factors.length - 1) : undefined };
    const proj = projectNba({ ruleset: hawksRuleset(sources), position, history: hist, fit, context, season: nbaSeasonOfDay(date) });
    const rank = m.athleteId ? sources.depth.byAthlete.get(m.athleteId)?.rank : undefined;
    const perGame = proj?.expected ?? (rank !== undefined ? (DEPTH_RANK_MINUTES[rank] ?? 2) * fit.params.league.pointsPerMinute : 0);
    const injury = newestInjury(espnInjury(sources, m.athleteId), p.tag, opts.tagSince?.get(p.scorerId), { ...(opts.tagsFrom ? { tagsFrom: opts.tagsFrom } : {}) }).injury;
    const status = injury?.fantasyStatus;
    const pPlay = status ? availabilityFactor(status, injury?.comment) : fit.params.appearance && appearances.length ? tonightPlayRate(appearances, fit.params) : 1;
    const spread = nbaPointsSd(hist, hawksRuleset(sources), position);
    const sd = spread && proj ? (spread.sd / Math.max(spread.mean, 1)) * proj.expected : undefined;
    const fantraxNoGame = readToday && cells && !!espnTipoff && !platformSaysGame;
    return { id: p.scorerId, name: p.name, positions: p.positions, team, perGame, pPlay, sd, onIr: p.status === "ir", ...(fantraxNoGame ? { noGameOn: [date] } : {}) };
  });
}

/**
 * Kyle's roster with each player's ESPN report (the live list, else the daily file), the G-League unit marked: what the
 * DPE flag reads (`hawks-dpe` `outForSeason`).
 */
export function rosterInjuries(roster: FantraxRoster, sources: HawksSources, opts: { crosswalk?: NbaIdCrosswalk; aliases?: Record<string, string> } = {}): Array<{ name: string; minors: boolean; injury?: NbaInjuryRow }> {
  const resolved = resolveNbaIds(roster.players.map((p) => ({ id: p.scorerId, name: p.name })), sources.espnRosters, opts);
  return roster.players.map((p) => {
    const injury = espnInjury(sources, resolved.get(p.scorerId)?.athleteId);
    return { name: p.name, minors: p.status === "minors", ...(injury ? { injury } : {}) };
  });
}

/** The ruleset the sources were loaded for (kept on the sources so the pure helpers need no extra argument). */
function hawksRuleset(sources: HawksSources): Ruleset {
  if (!sources.ruleset) throw new Error("HawksSources.ruleset is missing: set it when loading the sources");
  return sources.ruleset;
}

export interface HawksMatchup {
  opponentTeamId: string;
  opponentName: string;
  /**
   * The days the odds cover: the rest of Fantrax's matchup period from today (`window: "fantrax"`, read from
   * getStandings; one day on the second day of a two-day period or on a one-day period), or today + tomorrow when the
   * periods could not be read (`window: "assumed"`).
   */
  dates: string[];
  window: "fantrax" | "assumed";
  /** Fantrax's matchup period number and label ("2 (Oct 22 - Oct 23)") when read. */
  period?: number;
  periodLabel?: string;
  /** Days of the period already played before today (not simulated: their points are on Fantrax, not here). */
  daysPlayed?: number;
  pWin: number;
  expected: number;
  theirExpected: number;
  p10: number;
  p90: number;
  theirStarters: Array<{ date: string; names: string[] }>;
  /**
   * Set when their roster did not come from this run's live read (Fantrax answered another team, or the read failed):
   * where it came from and when (`hawks-opponent` `fallbackNote`), said with the odds.
   */
  rosterNote?: string;
}

export function hawksMatchup(
  mine: FantraxRoster,
  theirs: FantraxRoster,
  sources: HawksSources,
  fit: NbaFit,
  date: string,
  opts: { crosswalk?: NbaIdCrosswalk; aliases?: Record<string, string>; period?: MatchupPeriod; rosterNote?: string; now?: Date; tagSince?: Map<string, Date>; tagsFrom?: Date } = {},
): HawksMatchup {
  const period = opts.period && opts.period.start <= date && date <= opts.period.end ? opts.period : undefined;
  const dates = period ? period.dates.filter((d) => d >= date) : [date, addDays(date, 1)];
  const window = period ? ("fantrax" as const) : ("assumed" as const);
  // Kyle's read is this run's, with his tag history; theirs is this run's unless it came from the archive (`rosterNote`).
  const ids = (tagSince?: Map<string, Date>, tagsFrom?: Date): MatchupRosterOptions => ({ crosswalk: opts.crosswalk, aliases: opts.aliases, now: opts.now, tagSince, tagsFrom });
  const odds: MatchupOdds = matchupOdds({ ruleset: hawksRuleset(sources), schedule: sources.schedule, dates, me: matchupPlayers(mine, sources, fit, date, ids(opts.tagSince, opts.tagsFrom)), them: matchupPlayers(theirs, sources, fit, date, { ...ids(), archived: !!opts.rosterNote }), draws: 10_000, seed: Number(date.replace(/-/g, "")) });
  const opponentName = mine.teams.find((t) => t.id === theirs.teamId)?.name ?? theirs.teams.find((t) => t.id === theirs.teamId)?.name ?? theirs.teamId;
  return { opponentTeamId: theirs.teamId, opponentName, dates, window, ...(period ? { period: period.period, periodLabel: period.label, daysPlayed: period.dates.length - dates.length } : {}), pWin: odds.pWin, expected: odds.me.expected, theirExpected: odds.them.expected, p10: odds.me.p10, p90: odds.me.p90, theirStarters: odds.them.days.map((d) => ({ date: d.date, names: d.starters.map((s) => s.name) })), ...(opts.rosterNote ? { rosterNote: opts.rosterNote } : {}) };
}

/** Cancel every other open set_lineup row of the day (proposed / awaiting_approval / alerted); returns the ids cancelled. */
export function supersedeOpenLineups(db: Db, periodKey: string, keepId: string, note: string): Promise<string[]> {
  return cancelOpenLineups(db, { leagueId: "hawks", periodKey, keepId, note, actor: "planner:hawks" });
}

/**
 * Keep each day's ESPN injury list and depth charts in our own database (`nba-injuries` / `nba-depth` snapshots keyed
 * by the snapshot day): the GTD factor and the depth-rank prior can only be fitted on a season of these, and the
 * upstream file's retention is not ours to count on. One row per source per day; a day already archived is skipped.
 */
export async function archiveNbaSnapshots(db: Db, sources: HawksSources, now: Date): Promise<{ injuries?: string; depth?: string }> {
  const out: { injuries?: string; depth?: string } = {};
  const have = async (kind: string, day: string) =>
    (await db.select({ id: snapshots.id }).from(snapshots).where(and(eq(snapshots.leagueId, "hawks"), eq(snapshots.kind, kind), eq(snapshots.periodKey, day))).limit(1)).length > 0;
  if (sources.injuries.asOf && !(await have("nba-injuries", sources.injuries.asOf))) {
    await saveSnapshot(db, { leagueId: "hawks", source: "sportsdataverse", kind: "nba-injuries", periodKey: sources.injuries.asOf, fetchedAt: now, payload: { asOf: sources.injuries.asOf, rows: [...sources.injuries.byAthlete.values()] } });
    out.injuries = sources.injuries.asOf;
  }
  if (sources.depth.asOf && !(await have("nba-depth", sources.depth.asOf))) {
    const rows = [...sources.depth.byAthlete.entries()].map(([athleteId, d]) => ({ athleteId, ...d }));
    await saveSnapshot(db, { leagueId: "hawks", source: "sportsdataverse", kind: "nba-depth", periodKey: sources.depth.asOf, fetchedAt: now, payload: { asOf: sources.depth.asOf, rows } });
    out.depth = sources.depth.asOf;
  }
  return out;
}

function pacificTime(iso: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit" }).format(new Date(iso));
}
