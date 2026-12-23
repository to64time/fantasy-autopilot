/**
 * Gwinnett's news watch in the worker (Kyle, Dec 16 2026: "lets do all of them. take your time and build them correct";
 * his card the same evening, "Yes, add ESPN's notes"; `@fa/planner` mlb/news.ts; docs/BASEBALL-NEWS.md). A read each
 * morning (once the desk's read is in, or from 11 AM PT without it) and, in MLB's regular season, a second one from
 * 3:30 PM PT: MLB's transactions at every level, where MLB has each watched player, ESPN's MLB injury list, and in the
 * season the games and pitchers' logs behind the roles; all in one Browserless connection (about 1 unit a read), never
 * a request straight from Trigger.dev. Saves a `baseball-news` snapshot (the site's /baseball/news) and pushes Kyle when
 * something loud is new. Nothing here is a move.
 */
import { readFileSync } from "node:fs";
import { type Db, actions, snapshots } from "@fa/db";
import {
  ESPN_MLB_INJURIES,
  ESPN_MLB_INJURIES_MIRROR,
  type EspnMlbInjury,
  type MlbAppearance,
  type MlbClub,
  type MlbGame,
  type MlbTransaction,
  type MlbWhere,
  easternDay,
  mlbAllTransactionsUrl,
  mlbClubsUrl,
  mlbPeopleSearchUrl,
  mlbPeopleUrl,
  mlbPitchingLogsUrl,
  mlbScheduleRangeUrl,
  mlbTeamId,
  espnMlbInjuryTeams,
  parseEspnMlbInjuries,
  parseMlbClubs,
  parseMlbPeople,
  parseMlbPeopleSearch,
  parseMlbPitchingLogs,
  parseMlbScheduleRange,
  parseMlbTransactions,
  saveSnapshot,
} from "@fa/ingest";
import { BASEBALL_DESK_READ_KIND, type BaseballDeskRead } from "@fa/planner/mlb-desk";
import { BASEBALL_DEADLINE_KIND } from "@fa/planner/mlb-deadline";
import type { DayRates } from "@fa/planner/mlb-lineup";
import { BASEBALL_NEWS_KIND, type BaseballNews, type NewsConfig, type WatchCandidate, buildBaseballNews, buildWatchList, parseNewsConfig, pickSearchHit, rosterCandidates } from "@fa/planner/mlb-news";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { repoFile } from "./env";
import {
  GWINNETT,
  type GwinnettLineupConfig,
  type SeasonDatesAlert,
  gwinnettLineupConfig,
  gwinnettRates,
  gwinnettRatesCheck,
  gwinnettSeasonDatesCheck,
  gwinnettSeasonUrl,
  gwinnettValuesDate,
  parseMlbSeasonDates,
  raiseGwinnettSeasonDates,
  seasonDatesToRead,
} from "./gwinnett";

export { BASEBALL_NEWS_KIND } from "@fa/planner/mlb-news";
export const BASEBALL_NEWS_TASK = "baseball-news";

type Read = (path: string) => string;
const readRepo: Read = (path) => readFileSync(repoFile(path), "utf8");
const TZ = "America/Los_Angeles";
const pacificDay = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: TZ });
const pacificTime = (d: Date) => d.toLocaleTimeString("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false });
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** The morning read waits for the desk's read (Gwinnett's roster) until this Pacific time, then goes without it. */
const MORNING_FROM = "08:30";
const MORNING_WITHOUT_DESK = "11:00";
/** Clubs are read again after a week. */
const CLUBS_DAYS = 7;
/** People asked for in one request. */
const PEOPLE_CHUNK = 150;
const OPEN = ["proposed", "awaiting_approval", "alerted", "submitted"] as const;

export type NewsSlot = "morning" | "afternoon";
export type FetchJsons = (urls: readonly string[]) => Promise<Array<{ url: string; json?: unknown; error?: string }>>;

interface Stored<T> {
  payload: T;
  fetchedAt: Date;
  periodKey: string | null;
}

async function newest<T>(db: Db, kind: string, n = 1): Promise<Stored<T>[]> {
  const rows = await db
    .select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt, periodKey: snapshots.periodKey })
    .from(snapshots)
    .where(and(isNull(snapshots.leagueId), eq(snapshots.kind, kind)))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(n);
  return rows.map((r) => ({ payload: r.payload as T, fetchedAt: new Date(r.fetchedAt), periodKey: r.periodKey }));
}

export function newsConfig(read: Read = readRepo): NewsConfig {
  try {
    return parseNewsConfig(JSON.parse(read("leagues/baseball/news.json")));
  } catch {
    return parseNewsConfig(undefined);
  }
}

/** The lineups config's season and its dates (leagues/baseball/lineups.json); undefined when it does not read. */
function lineupSeason(read: Read): Pick<GwinnettLineupConfig, "season" | "regularSeason" | "ratesPath"> | undefined {
  try {
    const c = gwinnettLineupConfig(() => read("leagues/baseball/lineups.json"));
    return { season: c.season, regularSeason: c.regularSeason, ratesPath: c.ratesPath };
  } catch {
    return undefined;
  }
}

/** MLB's regular season (leagues/baseball/lineups.json), by MLB's own (Eastern) day. */
function regularSeason(read: Read): { start: string; end: string } {
  return lineupSeason(read)?.regularSeason ?? { start: "9999-12-31", end: "9999-12-31" };
}

/** Which read is due now, if any: the morning's once the desk's read is in (or from 11 AM), the afternoon's in the season. */
export async function newsSlotDue(db: Db, now: Date, read: Read = readRepo): Promise<NewsSlot | undefined> {
  const day = pacificDay(now);
  const hm = pacificTime(now);
  if (hm < MORNING_FROM) return undefined;
  const stored = new Set((await newest<unknown>(db, BASEBALL_NEWS_KIND, 4)).map((r) => r.periodKey));
  if (!stored.has(`${day}-morning`)) {
    const [desk] = await newest<unknown>(db, BASEBALL_DESK_READ_KIND);
    const deskToday = !!desk && pacificDay(desk.fetchedAt) === day;
    return deskToday || hm >= MORNING_WITHOUT_DESK ? "morning" : undefined;
  }
  const c = newsConfig(read);
  const season = regularSeason(read);
  const today = easternDay(now);
  if (c.afternoonPT && hm >= c.afternoonPT && today >= season.start && today <= season.end && !stored.has(`${day}-afternoon`)) return "afternoon";
  return undefined;
}

/**
 * The Hawks executor's pass starts the read that is due, with a key for the day and slot in the global scope (PR #246: a
 * plain string from inside a task is scoped to that run).
 */
export async function startBaseballNewsIfDue(db: Db, now: Date, start: (key: string, slot: NewsSlot) => Promise<unknown>, read: Read = readRepo): Promise<string | undefined> {
  const slot = await newsSlotDue(db, now, read);
  if (!slot) return undefined;
  const key = `baseball-news-${pacificDay(now)}-${slot}`;
  await start(key, slot);
  return key;
}

const sideOfRole = (role?: string): "H" | "P" | undefined => (role === "H" ? "H" : role === "SP" || role === "RP" ? "P" : undefined);

/** Everyone the watch could follow, each with why (Gwinnett's roster, the bid list, the trade offers, the deadline plan, pickups, Kyle's list). */
export async function watchCandidates(db: Db, now: Date, config: NewsConfig, read: Read = readRepo, warn: (m: string, d?: Record<string, unknown>) => void = () => undefined): Promise<{ candidates: WatchCandidate[]; pending: Array<{ mlbam?: number; fodsId?: string; player: string }> }> {
  const json = (path: string): unknown => {
    try {
      return JSON.parse(read(path));
    } catch (e) {
      warn(`news: ${path} not read`, { error: (e as Error).message });
      return undefined;
    }
  };
  const out: WatchCandidate[] = [];
  const [desk] = await newest<BaseballDeskRead>(db, BASEBALL_DESK_READ_KIND);
  if (desk?.payload.myTeam?.players?.length) out.push(...rosterCandidates(desk.payload.myTeam.players));
  else warn("news: no desk read with Gwinnett's roster");
  const moves = json("leagues/baseball/offseason-moves.json") as { bids?: Array<{ player: string; fodsId?: string; role?: string; open?: string }> } | undefined;
  for (const b of moves?.bids ?? []) out.push({ name: b.player, ...(b.fodsId ? { fodsId: b.fodsId } : {}), tag: { kind: "bid", ...(b.role ? { role: b.role } : {}), ...(b.open ? { open: b.open } : {}) } });
  const sheet = json("leagues/baseball/trade-offers.json") as { asOf?: string; maxAgeDays?: number; offers?: Array<{ team: string; get?: Array<{ name: string; fodsId?: string }> }> } | undefined;
  const today = pacificDay(now);
  if (sheet?.asOf && (sheet.maxAgeDays === undefined || addDays(sheet.asOf, sheet.maxAgeDays) >= today)) {
    for (const o of sheet.offers ?? []) for (const g of o.get ?? []) out.push({ name: g.name, ...(g.fodsId ? { fodsId: g.fodsId } : {}), tag: { kind: "trade", team: o.team } });
  }
  const [deadline] = await newest<{ pitch?: Array<{ team: string; get?: Array<{ name: string; fodsId?: string }> }> }>(db, BASEBALL_DEADLINE_KIND);
  for (const o of deadline?.payload.pitch ?? []) for (const g of o.get ?? []) out.push({ name: g.name, ...(g.fodsId ? { fodsId: g.fodsId } : {}), tag: { kind: "deadline", team: o.team } });
  const rows = await db
    .select({ payload: actions.payload })
    .from(actions)
    .where(and(eq(actions.leagueId, GWINNETT), eq(actions.type, "fa_bid"), inArray(actions.status, [...OPEN])));
  const pending: Array<{ mlbam?: number; fodsId?: string; player: string }> = [];
  for (const r of rows) {
    const p = r.payload as { player?: string; fodsId?: string; mlbam?: number; source?: string };
    if (!p.player) continue;
    pending.push({ player: p.player, ...(p.fodsId ? { fodsId: p.fodsId } : {}), ...(p.mlbam !== undefined ? { mlbam: p.mlbam } : {}) });
    if (p.source !== "offseason") out.push({ name: p.player, ...(p.fodsId ? { fodsId: p.fodsId } : {}), ...(p.mlbam !== undefined ? { mlbam: p.mlbam } : {}), tag: { kind: "pickup" } });
  }
  for (const e of config.extra) out.push({ name: e.name, ...(e.mlbam !== undefined ? { mlbam: e.mlbam } : {}), tag: { kind: "extra", ...(e.note ? { note: e.note } : {}) } });
  return { candidates: out, pending };
}

export interface RunNewsDeps {
  now: Date;
  /** Which read; by default the one the clock says (the afternoon's only in the season). */
  slot?: NewsSlot;
  /** Reads JSON URLs in one Browserless connection (`fetchJsonsInBrowser`). */
  fetchJsons: FetchJsons;
  notify: (p: { title: string; body: string; priority: 1 | 2 | 3 | 4; noticeId: string }) => Promise<void>;
  /** The season dates check's push (audit R-23); by default `notify`. */
  alert?: (p: { title: string; body: string }) => Promise<void>;
  read?: Read;
  /** The day rates (FODS id → MLBAM id, and the file's date); by default the lineups config's file. */
  rates?: Pick<DayRates, "byFods" | "madeAt">;
  warn?: (m: string, d?: Record<string, unknown>) => void;
  /** Read again even when this slot's read is saved (a request by hand). */
  force?: boolean;
}

const chunks = <T>(xs: readonly T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

/** One read: the URLs in one connection, the news built, saved and pushed. */
export async function runBaseballNews(db: Db, deps: RunNewsDeps): Promise<{ note: string; news?: BaseballNews; pushed: boolean; urls: number }> {
  const read = deps.read ?? readRepo;
  const warn = deps.warn ?? (() => undefined);
  const now = deps.now;
  const day = pacificDay(now);
  const today = easternDay(now);
  const config = newsConfig(read);
  const lineupCfg = lineupSeason(read);
  const season = lineupCfg?.regularSeason ?? { start: "9999-12-31", end: "9999-12-31" };
  const inSeason = today >= season.start && today <= season.end;
  const slot: NewsSlot = deps.slot ?? (inSeason && config.afternoonPT && pacificTime(now) >= config.afternoonPT ? "afternoon" : "morning");
  const period = `${day}-${slot}`;
  const stored = await newest<BaseballNews>(db, BASEBALL_NEWS_KIND, 4);
  if (!deps.force && stored.some((r) => r.periodKey === period)) return { note: `already read (${period})`, pushed: false, urls: 0 };
  const previous = stored.find((r) => r.periodKey !== period)?.payload;

  // Who is watched.
  const rates = deps.rates ?? gwinnettRates(gwinnettLineupConfig(() => read("leagues/baseball/lineups.json")));
  const byFods = (id: string) => {
    const r = rates.byFods.get(id);
    if (!r) return undefined;
    const side = sideOfRole(r.role);
    return { ...(r.mlbam !== undefined ? { mlbam: r.mlbam } : {}), ...(side ? { side } : {}) };
  };
  const { candidates, pending } = await watchCandidates(db, now, config, read, warn);
  const resolved: Record<string, number | null> = { ...(previous?.resolved ?? {}) };
  let watch = buildWatchList(candidates, { byFods, resolved });
  const toSearch = watch.unresolved.filter((u) => !(u.key in resolved)).slice(0, config.searchesPerRead);

  // The URLs, all in one connection.
  const first = !previous;
  const back = first ? config.firstRunDays : inSeason ? config.lookbackDays.season : config.lookbackDays.offseason;
  const txStart = addDays(today, -back);
  const clubSeason = Number(today.slice(0, 4));
  const clubsFresh = previous?.clubs && previous.clubs.season === clubSeason && addDays(previous.clubs.readAt.slice(0, 10), CLUBS_DAYS) > today;
  const ids = watch.watched.map((w) => w.mlbam);
  const morning = slot === "morning";
  const roles = morning && inSeason;
  const gamesStart = addDays(today, -config.roles.windowDays);
  const yesterday = addDays(today, -1);
  const pitcherIds = watch.watched.filter((w) => w.side !== "H").map((w) => w.mlbam);
  // From Feb 1, the season dates check (audit R-23): MLB's dates for the config's season, or this year's once the
  // config's season is past, in the same connection.
  const datesSeason = morning && lineupCfg ? seasonDatesToRead(lineupCfg, day) : undefined;
  const urls = {
    transactions: mlbAllTransactionsUrl(txStart, today),
    clubs: clubsFresh ? undefined : mlbClubsUrl(clubSeason),
    people: morning ? chunks(ids, PEOPLE_CHUNK).map((c) => mlbPeopleUrl(c)) : [],
    espn: ESPN_MLB_INJURIES,
    search: toSearch.map((u) => mlbPeopleSearchUrl(u.name)),
    logs: roles && pitcherIds.length ? chunks(pitcherIds, PEOPLE_CHUNK).map((c) => mlbPitchingLogsUrl(c, gamesStart, yesterday)) : [],
    schedule: roles ? mlbScheduleRangeUrl(gamesStart, yesterday) : undefined,
    season: datesSeason !== undefined ? gwinnettSeasonUrl(datesSeason) : undefined,
  };
  const list = [urls.transactions, ...(urls.clubs ? [urls.clubs] : []), ...urls.people, urls.espn, ...urls.search, ...urls.logs, ...(urls.schedule ? [urls.schedule] : []), ...(urls.season ? [urls.season] : [])];
  const results = new Map((await deps.fetchJsons(list)).map((r) => [r.url, r]));
  const missed: BaseballNews["missed"] = [];
  const take = <T>(url: string | undefined, what: string, parse: (json: unknown) => T): T | undefined => {
    if (!url) return undefined;
    const r = results.get(url);
    if (!r || r.error !== undefined || r.json === undefined) {
      missed.push({ what, error: (r?.error ?? "not read").slice(0, 200) });
      return undefined;
    }
    try {
      return parse(r.json);
    } catch (e) {
      missed.push({ what, error: (e as Error).message.slice(0, 200) });
      return undefined;
    }
  };

  const transactions: MlbTransaction[] | undefined = take(urls.transactions, "MLB's transactions", parseMlbTransactions);
  let clubs: Map<number, MlbClub> | undefined = take(urls.clubs, "MLB's clubs", parseMlbClubs);
  const clubsKept = clubs ? { season: clubSeason, readAt: now.toISOString(), list: [...clubs.values()] } : previous?.clubs;
  if (!clubs && previous?.clubs) clubs = new Map(previous.clubs.list.map((c) => [c.id, c]));
  let where: Map<number, MlbWhere> | undefined;
  for (const [i, url] of urls.people.entries()) {
    const part = take(url, `where MLB has the watched players (${i + 1} of ${urls.people.length})`, parseMlbPeople);
    if (part) where = new Map([...(where ?? []), ...part]);
  }
  // A list with no rows is a list only when the answer names its clubs and an earlier read had rows; else it is read
  // as not read, so nobody is told "off ESPN's injury list" on ESPN's bad day (audit B-58).
  const espnRows = (j: unknown): EspnMlbInjury[] => {
    const rows = parseEspnMlbInjuries(j);
    if (!rows) throw new Error("not ESPN's injury list");
    if (!rows.length && !(espnMlbInjuryTeams(j) > 0 && previous?.espnNonEmpty)) throw new Error("an empty list: taken as not read");
    return rows;
  };
  let espn: EspnMlbInjury[] | undefined = take(urls.espn, "ESPN's injury list", espnRows);
  if (!espn) {
    // ESPN's other address, in a second connection only when the first failed (about 1 unit more, rarely).
    const again = (await deps.fetchJsons([ESPN_MLB_INJURIES_MIRROR]).catch((e: unknown): Array<{ url: string; json?: unknown; error?: string }> => [{ url: ESPN_MLB_INJURIES_MIRROR, error: (e as Error).message }]))[0];
    let rows: EspnMlbInjury[] | undefined;
    try {
      rows = again?.json !== undefined ? espnRows(again.json) : undefined;
    } catch {
      rows = undefined;
    }
    if (rows) {
      espn = rows;
      const i = missed.findIndex((m) => m.what === "ESPN's injury list");
      if (i >= 0) missed.splice(i, 1);
    }
  }
  for (const [i, url] of urls.search.entries()) {
    const u = toSearch[i]!;
    const hits = take(url, `the name search for ${u.name}`, parseMlbPeopleSearch);
    if (hits) resolved[u.key] = pickSearchHit(hits, u.name, mlbTeamId(u.mlbTeam));
  }
  let pitching: Map<number, MlbAppearance[]> | undefined;
  for (const url of urls.logs) {
    const part = take(url, "pitchers' game logs", parseMlbPitchingLogs);
    if (part) pitching = new Map([...(pitching ?? []), ...part]);
  }
  if (roles && urls.logs.length === 0) pitching = new Map();
  const games: MlbGame[] | undefined = take(urls.schedule, "MLB's games and lineups", parseMlbScheduleRange);
  if (lineupCfg && datesSeason !== undefined) {
    // The config's season over with a new one coming is told even when MLB's answer was not read.
    const mlb = take(urls.season, "MLB's season dates", (j) => parseMlbSeasonDates(j, datesSeason));
    const alerts: SeasonDatesAlert[] = [];
    const dates = gwinnettSeasonDatesCheck(lineupCfg, day, mlb);
    if (dates) alerts.push(dates);
    // Before the config's Opening Day, the day rates against the player values too (audit H-17).
    if (datesSeason === lineupCfg.season) {
      try {
        const stale = gwinnettRatesCheck(lineupCfg, rates.madeAt, gwinnettValuesDate(lineupCfg.season, read));
        if (stale) alerts.push(stale);
      } catch (e) {
        warn("gwinnett day rates: the values file did not read", { error: (e as Error).message });
      }
    }
    const alert = deps.alert ?? ((p: { title: string; body: string }) => deps.notify({ ...p, priority: 4, noticeId: `gwinnett-season-dates-${day}` }));
    for (const a of alerts) await raiseGwinnettSeasonDates(db, a, now, alert).catch((e: unknown) => warn("gwinnett season dates: the alert failed", { error: (e as Error).message }));
  }
  if (urls.search.length) watch = buildWatchList(candidates, { byFods, resolved });
  if (!transactions && !espn && !where) throw new Error(`nothing read: ${missed.map((m) => `${m.what}: ${m.error}`).join("; ")}`);

  const news = buildBaseballNews({
    now,
    slot,
    config,
    season,
    watch,
    ...(previous ? { previous } : {}),
    ...(transactions ? { transactions } : {}),
    ...(clubs ? { clubs } : {}),
    ...(where ? { where } : {}),
    ...(pitching ? { pitching } : {}),
    ...(games ? { games } : {}),
    ...(espn ? { espn } : {}),
    pendingBids: pending,
    mlbTeamId,
    windows: { transactions: { start: txStart, end: today }, ...(roles ? { games: { start: gamesStart, end: yesterday } } : {}) },
    missed,
    resolved,
  });
  if (clubsKept) news.clubs = clubsKept;
  await saveSnapshot(db, { source: "worker", kind: BASEBALL_NEWS_KIND, periodKey: period, fetchedAt: now, payload: news });
  let pushed = false;
  let pushNote = "";
  if (news.push) {
    try {
      await deps.notify({ ...news.push, noticeId: `baseball-news-${period}` });
      pushed = true;
    } catch (e) {
      pushNote = `; the push failed (${(e as Error).message})`;
    }
  }
  const note = `${period}: watching ${news.watch.count}, ${news.items.length} new (${news.items.filter((i) => i.priority >= config.pushMinPriority).length} loud)${pushed ? ", pushed" : ""}${missed.length ? `; not read: ${missed.map((m) => m.what).join(", ")}` : ""}${pushNote}`;
  return { note, news, pushed, urls: list.length };
}
