/**
 * The baseball GM desk in the worker (Kyle, Dec 10 2026: "and start on 1", a morning read of his roster, the league's
 * moves and the Slack, with pushes when something matters; docs/BASEBALL-DESK.md). Once a morning (`baseball-desk`,
 * started by the first hourly `hawks-slack` run at or after `readAfterHour` Pacific): FODS's baseball pages for the
 * AAA league in the read-only cloud browser with Kyle's stored FODS login (the same login as basketball's: Kyle, Dec
 * 10 2026), the desk built by fixed rules (`@fa/planner/mlb-desk`), one push only when something matters. On the
 * configured weekday it also reads all 30 rosters (`baseball-league-rosters`, for the player values and the trade
 * finder). Its own snapshots (no league row: `league_id` null), its own exception; the Hawks' reads are untouched.
 * Reads only: the browser refuses every POST, and only `/baseball/` pages are read (never the NBA side: Kyle, Dec 10
 * 2026, "make sure its the baseball one").
 */
import { FODS_LOGIN_REQUIRED, noteFodsSignIn } from "./fods-session";
import { readFileSync } from "node:fs";
import { DEFAULT_KEEP_DAYS, pruneKinds } from "./prune";
import {
  type FetchedPage,
  type FodsBrowser,
  FODS_ORIGIN,
  LoginRequiredError,
  type BaseballRosterPage,
  baseballPageState,
  baseballUrls,
  parseBaseballActivity,
  parseBaseballCalendar,
  parseBaseballStandings,
  parseBaseballRoster,
  parsePendingBids,
  parseTradeBlock,
  parseWaivers,
} from "@fa/connector-fods";
import { type Db, exceptions, raiseException, resolveException, resolveOpenExceptions, snapshots } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import {
  BASEBALL_DESK_KIND,
  BASEBALL_DESK_READ_KIND,
  BASEBALL_LEAGUE_ROSTERS_KIND,
  type BaseballDesk,
  type BaseballDeskConfig,
  type BaseballDeskRead,
  type BaseballDeskSlackPost,
  buildBaseballDesk,
  deskBaseline,
  keptActivity,
  rostersDue,
} from "@fa/planner/mlb-desk";
import { pacificHour } from "@fa/autopilot";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { BASEBALL_SLACK_DIGEST_KIND } from "./baseball-slack";
import { repoFile } from "./env";
import { pacificDay } from "@fa/core";

export const BASEBALL_DESK_EXCEPTION = "baseball-desk-failed";
/** Days the desk's own snapshots are kept (the newest of each kind always). */
export const BASEBALL_DESK_KEEP_DAYS = DEFAULT_KEEP_DAYS;

export interface BaseballDeskSettings extends BaseballDeskConfig {
  /** Pacific hour from which the day's read may start. */
  readAfterHour: number;
}

/** `leagues/baseball/desk.json`. Throws when it cannot be read: the desk has nothing to read without it. */
export function baseballDeskConfig(read: () => string = () => readFileSync(repoFile("leagues/baseball/desk.json"), "utf8")): BaseballDeskSettings {
  const raw = JSON.parse(read()) as Partial<BaseballDeskSettings>;
  if (!raw.leagueId || !raw.myTeam?.id || !raw.myTeam.name) throw new Error("leagues/baseball/desk.json needs leagueId and myTeam");
  return {
    leagueId: raw.leagueId,
    league: raw.league ?? "AAA",
    myTeam: raw.myTeam,
    division: raw.division ?? { name: "Division", teams: [] },
    teams: raw.teams ?? [],
    rostersWeekday: raw.rostersWeekday ?? 1,
    deadlineDays: raw.deadlineDays ?? 7,
    windows: raw.windows ?? [],
    readAfterHour: raw.readAfterHour ?? 8,
  };
}

/**
 * The day's start key for the hourly run (`hawks-slack`): one read a Pacific day, from `readAfterHour` on; undefined
 * before that hour.
 */
export function deskStartKey(now: Date, config: Pick<BaseballDeskSettings, "readAfterHour">): string | undefined {
  if (pacificHour(now) < config.readAfterHour) return undefined;
  return `baseball-desk-${now.toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" })}`;
}

/** Hours after `readAfterHour` in which a morning with no stored read is tried again (4 starts at most a day). */
export const DESK_RETRY_HOURS = 3;

const pacificDayOf = pacificDay;

/**
 * Whether a desk read of today's Pacific day with Gwinnett's roster is stored (its `periodKey` is the day it was read
 * for). A read whose roster page failed is stored for the rest, but counts as failed for the retry rule (audit R-02):
 * the roster carries the payroll the day's bids are checked against.
 */
export async function deskReadStoredToday(db: Db, now: Date): Promise<boolean> {
  const [row] = await db
    .select({ id: snapshots.id })
    .from(snapshots)
    .where(and(isNull(snapshots.leagueId), eq(snapshots.kind, BASEBALL_DESK_READ_KIND), eq(snapshots.periodKey, pacificDayOf(now)), sql`${snapshots.payload} ? 'myTeam'`))
    .limit(1);
  return !!row;
}

/**
 * The desk's start for the hourly run (`hawks-slack`), decided from what is stored (audit B-01: a plain key alone made a
 * read every hour): a key only from `readAfterHour` Pacific, while no read of today is stored, and within
 * `DESK_RETRY_HOURS` of that hour, so a failed morning is tried again each hour up to four times and then left until
 * tomorrow (audit R-12). The key carries the hour; the caller creates it in the global scope.
 */
export async function deskStartIfDue(db: Db, now: Date, config: Pick<BaseballDeskSettings, "readAfterHour">): Promise<string | undefined> {
  const hour = pacificHour(now);
  if (hour < config.readAfterHour || hour > config.readAfterHour + DESK_RETRY_HOURS) return undefined;
  if (await deskReadStoredToday(db, now)) return undefined;
  return `baseball-desk-${pacificDayOf(now)}-h${hour}`;
}

/** The window pages by key (`desk.json` windows). */
function windowUrl(key: string, leagueId: string): string | undefined {
  switch (key) {
    case "team-control":
      return baseballUrls.teamControl();
    case "team-options":
      return baseballUrls.teamOptions();
    case "qualifying-offers":
      return baseballUrls.qualifyingOffers();
    case "arbitration":
      return baseballUrls.arbitration();
    case "draft-room":
      return baseballUrls.draftRoom();
    case "rule5":
      return baseballUrls.rule5(leagueId);
    case "rule5-eligible":
      return baseballUrls.rule5Eligible(leagueId);
    case "lottery":
      return baseballUrls.lottery(leagueId);
    default:
      return undefined;
  }
}

/** FODS sent the read somewhere other than the baseball page asked for (the portal, the NBA side): not this page. */
export class NotBaseballPageError extends Error {
  constructor(asked: string, landed: string) {
    super(`FODS answered ${asked} with ${landed}`);
    this.name = "NotBaseballPageError";
  }
}

/** A `/baseball/` page of FODS, refused for any other path and for an answer that landed outside `/baseball`. */
export async function getBaseball(fods: FodsBrowser, url: string): Promise<FetchedPage> {
  const asked = new URL(url, FODS_ORIGIN);
  if (!asked.pathname.startsWith("/baseball")) throw new Error(`refusing a non-baseball page: ${asked.pathname}`);
  const page = await fods.get(asked.toString());
  const landed = new URL(page.finalUrl || asked.toString(), FODS_ORIGIN);
  if (page.status >= 400) throw new Error(`HTTP ${page.status}`);
  if (!landed.pathname.startsWith("/baseball")) throw new NotBaseballPageError(asked.pathname, landed.pathname);
  return page;
}

export interface DeskReadResult {
  read: BaseballDeskRead;
  rosters?: Array<BaseballRosterPage & { teamId: string }>;
}

/**
 * One morning's read. A sign-in stop ends it (nothing else would read either); any other failure of a page is noted in
 * `missed` and the rest stands.
 */
export async function readBaseballDesk(fods: FodsBrowser, config: BaseballDeskConfig, opts: { now: () => Date; rosters: boolean }): Promise<DeskReadResult> {
  const missed: BaseballDeskRead["missed"] = [];
  const attempt = async <T>(page: string, url: string, parse: (html: string) => T): Promise<T | undefined> => {
    try {
      return parse((await getBaseball(fods, url)).html);
    } catch (e) {
      if (e instanceof LoginRequiredError) throw e;
      missed.push({ page, error: (e as Error).message.slice(0, 200) });
      return undefined;
    }
  };
  const L = config.leagueId;
  const myTeam = await attempt("my roster", baseballUrls.roster(config.myTeam.id), parseBaseballRoster);
  const activity = await attempt("transaction log", baseballUrls.activity(L), parseBaseballActivity);
  const bids = await attempt("pending bids", baseballUrls.pendingBids(L), parsePendingBids);
  const waivers = await attempt("waivers", baseballUrls.waivers(L), parseWaivers);
  const tradeBlock = await attempt("trade block", baseballUrls.tradeBlock(L), parseTradeBlock);
  const year = Number(opts.now().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" }).slice(0, 4));
  const calendars = [];
  for (const y of [year, year + 1]) {
    const c = await attempt(`calendar ${y}`, baseballUrls.calendar(L, y), parseBaseballCalendar);
    if (c) calendars.push({ ...c, year: c.year ?? y });
  }
  // In season (March to October, Pacific) the standings too: the deadline plan reads Gwinnett's race from them
  // (docs/BASEBALL-DEADLINE.md). One page more in the same browser session.
  const month = Number(opts.now().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" }).slice(5, 7));
  const standings = month >= 3 && month <= 10 ? await attempt("standings", baseballUrls.standings(L, year), parseBaseballStandings) : undefined;
  const windows: NonNullable<BaseballDeskRead["windows"]> = {};
  for (const w of config.windows) {
    const url = windowUrl(w.key, L);
    if (!url) continue;
    const s = await attempt(w.label, url, baseballPageState);
    if (s) windows[w.key] = s;
  }
  let rosters: DeskReadResult["rosters"];
  let rostersReadAt: string | undefined;
  if (opts.rosters && config.teams.length) {
    rosters = [];
    for (const t of config.teams) {
      const r = t.id === config.myTeam.id && myTeam ? myTeam : await attempt(`${t.name}'s roster`, baseballUrls.roster(t.id), parseBaseballRoster);
      if (r) rosters.push({ ...r, teamId: t.id });
    }
    rostersReadAt = opts.now().toISOString();
  }
  const now = opts.now();
  const read: BaseballDeskRead = {
    readAt: now.toISOString(),
    ...(myTeam ? { myTeam } : {}),
    ...(activity ? { activity: keptActivity(activity.filter((a) => a.league === config.league), now) } : {}),
    ...(bids ? { bids } : {}),
    ...(waivers ? { waivers } : {}),
    ...(tradeBlock ? { tradeBlock } : {}),
    calendars,
    ...(standings?.rows.length ? { standings: { ...standings, season: standings.season ?? year } } : {}),
    windows,
    missed,
    ...(rostersReadAt ? { rostersReadAt } : {}),
  };
  return { read, ...(rosters ? { rosters } : {}) };
}

async function latest<T>(db: Db, kind: string): Promise<{ payload: T; fetchedAt: Date } | undefined> {
  const [row] = await db.select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt }).from(snapshots).where(and(isNull(snapshots.leagueId), eq(snapshots.kind, kind))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  return row ? { payload: row.payload as T, fetchedAt: new Date(row.fetchedAt) } : undefined;
}

type StoredRoster = BaseballRosterPage & { teamId: string; /** When this team's roster was last read, if it was kept from an earlier read. */ carriedFrom?: string };

/** The `baseball-league-rosters` payload. */
interface StoredRosters {
  readAt: string;
  leagueId?: string;
  teams: StoredRoster[];
  /** Teams whose roster page failed that morning, kept from the last read that had them (Dec 13 2026: Lehigh Valley's page gave 404). */
  carried?: Array<{ teamId: string; team: string; from?: string }>;
}

/**
 * The league's teams this read missed, kept from the last stored rosters with the time they were really read, so the
 * week's snapshot stays whole for the values, the trade finder and the Sunday report. A team no longer in the config
 * is dropped.
 */
export function carryMissedRosters(read: Array<BaseballRosterPage & { teamId: string }>, last: StoredRosters | undefined, config: Pick<BaseballDeskConfig, "teams">): StoredRoster[] {
  if (!last?.teams?.length) return [];
  const have = new Set(read.map((t) => t.teamId));
  const inLeague = new Set(config.teams.map((t) => t.id));
  return last.teams.filter((t) => !have.has(t.teamId) && inLeague.has(t.teamId)).map((t) => ({ ...t, carriedFrom: t.carriedFrom ?? last.readAt }));
}

/** The last week's morning reads, newest first (`deskBaseline` fills one morning's missed page from an older one). */
async function recentReads(db: Db): Promise<BaseballDeskRead[]> {
  const rows = await db.select({ payload: snapshots.payload }).from(snapshots).where(and(isNull(snapshots.leagueId), eq(snapshots.kind, BASEBALL_DESK_READ_KIND))).orderBy(desc(snapshots.fetchedAt)).limit(7);
  return rows.map((r) => r.payload as BaseballDeskRead);
}

/** The baseball Slack digest's tagged posts (newest first), for the desk's Slack section. */
async function slackPosts(db: Db): Promise<BaseballDeskSlackPost[]> {
  const d = await latest<{ posts?: BaseballDeskSlackPost[] }>(db, BASEBALL_SLACK_DIGEST_KIND);
  return d?.payload.posts ?? [];
}

/** Delete the desk's own snapshots older than the keep days, never the newest of a kind (the one table: lib/prune.ts). */
export async function pruneBaseballDesk(db: Db, now: Date): Promise<number> {
  const gone = await pruneKinds(db, [BASEBALL_DESK_KIND, BASEBALL_DESK_READ_KIND, BASEBALL_LEAGUE_ROSTERS_KIND], now);
  return Object.values(gone).reduce((n, x) => n + x, 0);
}

export interface RunBaseballDeskDeps {
  now: Date;
  /** The read-only cloud browser (`openFods()`), closed when the read is done. */
  openFods: () => FodsBrowser & { close(): Promise<void> };
  notify: (p: { title: string; body: string }) => Promise<void>;
  config?: BaseballDeskSettings;
  /** Read all the rosters whatever the day (a request). */
  rosters?: boolean;
  /** Read again though a read of today is stored (a request). */
  force?: boolean;
}

export interface RunBaseballDeskResult {
  note: string;
  /** Absent when nothing was read (`skipped`). */
  desk?: BaseballDesk;
  pushed: boolean;
  /** True when a read of today was already stored: FODS was not opened. */
  skipped?: boolean;
}

/**
 * One morning's desk (see the module's header). Throws when FODS stops the read or nothing at all could be read. A read
 * without Gwinnett's roster is stored and pushed as usual, says so in its note, and is read again within the morning's
 * retry hours (`deskStartIfDue`; audit R-02).
 */
export async function runBaseballDesk(db: Db, deps: RunBaseballDeskDeps): Promise<RunBaseballDeskResult> {
  const config = deps.config ?? baseballDeskConfig();
  // One read a Pacific day (audit B-01): a second start the same day opens nothing unless it was asked for.
  if (!deps.force && deps.rosters === undefined && (await deskReadStoredToday(db, deps.now))) return { note: "already read today: FODS not opened (force reads again)", pushed: false, skipped: true };
  const previous = deskBaseline(await recentReads(db));
  const lastRosters = await latest<StoredRosters>(db, BASEBALL_LEAGUE_ROSTERS_KIND);
  const withRosters = deps.rosters ?? rostersDue(deps.now, config, lastRosters?.payload.readAt);
  const fods = deps.openFods();
  let result: DeskReadResult;
  try {
    result = await readBaseballDesk(fods, config, { now: () => deps.now, rosters: withRosters });
  } finally {
    await fods.close();
  }
  const { read, rosters } = result;
  if (!read.myTeam && !read.activity && !Object.keys(read.windows ?? {}).length) {
    throw new Error(`nothing on FODS could be read (${read.missed.map((m) => `${m.page}: ${m.error}`).slice(0, 3).join("; ")})`);
  }
  const desk = buildBaseballDesk({ now: deps.now, config, read, ...(previous ? { previous } : {}), slack: await slackPosts(db) });
  const day = deps.now.toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
  // The countdown marks told so far ride on the read, which the next morning compares against (audit R-29).
  if (desk.countdownTold) read.countdownTold = desk.countdownTold;
  await saveSnapshot(db, { source: "fods", kind: BASEBALL_DESK_READ_KIND, periodKey: day, fetchedAt: deps.now, payload: read });
  const carried = rosters ? carryMissedRosters(rosters, lastRosters?.payload, config) : [];
  if (rosters) await saveSnapshot(db, { source: "fods", kind: BASEBALL_LEAGUE_ROSTERS_KIND, periodKey: day, fetchedAt: deps.now, payload: { readAt: deps.now.toISOString(), leagueId: config.leagueId, teams: [...rosters, ...carried], ...(carried.length ? { carried: carried.map((t) => ({ teamId: t.teamId, team: t.team, from: t.carriedFrom })) } : {}) } satisfies StoredRosters });
  await saveSnapshot(db, { source: "worker", kind: BASEBALL_DESK_KIND, periodKey: day, fetchedAt: deps.now, payload: desk });

  let pushed = false;
  let pushNote = "";
  if (desk.push) {
    try {
      await deps.notify(desk.push);
      pushed = true;
    } catch (e) {
      pushNote = `; the push failed (${(e as Error).message})`;
    }
  }
  const open = await db.select({ id: exceptions.id }).from(exceptions).where(and(isNull(exceptions.leagueId), eq(exceptions.kind, BASEBALL_DESK_EXCEPTION), eq(exceptions.status, "open")));
  for (const o of open) await resolveException(db, o.id, "the baseball desk read FODS again");
  // FODS let the desk in (a kept session or a fresh FODS_COOKIE): the sign-in its hold was waiting for has happened, as
  // a Hawks salary read that gets in says (audit BUG-027: the Gwinnett moves run waits on the hold to clear).
  if (read.myTeam) await resolveOpenExceptions(db, "hawks", FODS_LOGIN_REQUIRED, "FODS let the baseball desk in again").catch(() => 0);
  const pruned = await pruneBaseballDesk(db, deps.now);
  const note = `${read.myTeam ? "" : "Gwinnett's roster page was not read (tried again within the morning's retry hours); "}read ${pageCount(read)} pages${rosters ? ` and ${rosters.length} rosters${carried.length ? ` (${carried.map((t) => t.team).join(", ")} kept from the last read)` : ""}` : ""}${read.missed.length ? `, ${read.missed.length} missed (${read.missed.slice(0, 3).map((m) => m.page).join(", ")}${read.missed.length > 3 ? ` and ${read.missed.length - 3} more` : ""})` : ""}; ${desk.matters.length} thing${desk.matters.length === 1 ? "" : "s"} that matter${desk.matters.length === 1 ? "s" : ""}${pushed ? ", pushed" : desk.push ? "" : ", no push"}${pushNote}${pruned ? `; pruned ${pruned} old snapshots` : ""}`;
  return { note, desk, pushed };
}

function pageCount(r: BaseballDeskRead): number {
  return [r.myTeam, r.activity, r.bids, r.waivers, r.tradeBlock, r.standings].filter(Boolean).length + (r.calendars?.length ?? 0) + Object.keys(r.windows ?? {}).length;
}

/**
 * A failed morning: one non-blocking exception and one push while it lasts (the next good read closes it). A sign-in
 * stop also opens FODS's sign-in hold, as the executors' sends do (audit Dec 27 2026, BUG-027): the desk's retries
 * then never type a login FODS refused, and every FODS job knows to wait. Gwinnett's bids, raises and watch passes plan
 * on the desk's read, so the push says they wait too.
 */
export async function baseballDeskFailed(db: Db, error: unknown, deps: { notify: (p: { title: string; body: string }) => Promise<void> }): Promise<{ message: string; raised: boolean }> {
  const message = (error as Error).message ?? String(error);
  const signIn = error instanceof LoginRequiredError;
  if (signIn) await noteFodsSignIn(db, error, { waiting: "The baseball desk's morning read (Gwinnett's bids, raises and watch passes plan on it)", read: true }).catch(() => undefined);
  const r = await raiseException(db, { kind: BASEBALL_DESK_EXCEPTION, message: `The baseball desk's FODS read stopped: ${message}`, blocks: false, dedupeOn: "The baseball desk's FODS read stopped" });
  if (r.created) {
    await deps
      .notify({
        title: "Baseball desk: the FODS read stopped",
        body: `${message}\n${signIn ? "FODS wants a sign-in: the stored FODS login (the same as basketball's) did not get in, so it is not typed again until that is cleared (the \"FODS needs a sign-in\" item on the to-do)." : "It tries again in the next hours of the morning, then tomorrow."} Until a read works, Gwinnett's bids, raises and watch passes use the last good desk read (up to 30 hours old), then wait.`,
      })
      .catch(() => undefined);
  }
  return { message, raised: r.created };
}
