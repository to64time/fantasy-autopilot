/**
 * The NL East rival tracker in the worker (Kyle, Dec 16 2026: "lets start all of these"; `@fa/planner` mlb/rivals.ts;
 * docs/BASEBALL-RIVALS.md). Once a morning, after the GM desk's read (started by the Hawks executor's first pass that
 * finds today's read, like the offseason moves): the newest 30 rosters (Sundays; a division team whose page failed is
 * kept from an older read), the desk's newest read (Gwinnett's roster, the log, the bids, the trade block), yesterday's
 * tracker, the model's values, the bid plan and the trade agent's offer sheet. Saves a `baseball-rivals` snapshot (the
 * site's /baseball/rivals) and pushes only when something matters. Reads no site and uses no Browserless unit.
 */
import { readFileSync } from "node:fs";
import { type Db, snapshots } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import { BASEBALL_DESK_READ_KIND, BASEBALL_LEAGUE_ROSTERS_KIND, type BaseballDeskRead, type BaseballRosterPage } from "@fa/planner/mlb-desk";
import { BASEBALL_RIVALS_KIND, type PlannedBid, type RivalOffer, type RivalTracker, type RostersSnapshot, buildRivalTracker, parseRivalsConfig } from "@fa/planner/mlb-rivals";
import { pacificHour } from "@fa/autopilot";
import { nameKey, tendersNotOnPayroll } from "@fa/planner/mlb-offseason-moves";
import { BASEBALL_DEADLINE_KIND } from "@fa/planner/mlb-deadline";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { mlbValues } from "./baseball-report";
import { repoFile } from "./env";
import { gwinnettMoneyOrCopy } from "./gwinnett-money";

export { BASEBALL_RIVALS_KIND } from "@fa/planner/mlb-rivals";
export const BASEBALL_RIVALS_TASK = "baseball-rivals";

type Read = (path: string) => string;
const readRepo: Read = (path) => readFileSync(repoFile(path), "utf8");
const TZ = "America/Los_Angeles";
const pacificDay = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: TZ });
/** Older roster reads looked through for a division team the newest one missed. */
const ROSTER_READS_BACK = 4;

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

/** The newest row's day and time without its payload (audit O-02): the "built today?" checks run on every executor pass. */
async function newestMeta(db: Db, kind: string): Promise<{ fetchedAt: Date; periodKey: string | null } | undefined> {
  const [r] = await db.select({ fetchedAt: snapshots.fetchedAt, periodKey: snapshots.periodKey }).from(snapshots).where(and(isNull(snapshots.leagueId), eq(snapshots.kind, kind))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  return r ? { fetchedAt: new Date(r.fetchedAt), periodKey: r.periodKey } : undefined;
}

/** The newest row of a kind that is not of `day` (yesterday's tracker or plan, for what changed): one payload, not three. */
export async function newestNotOf<T>(db: Db, kind: string, day: string): Promise<T | undefined> {
  const [r] = await db
    .select({ payload: snapshots.payload })
    .from(snapshots)
    .where(and(isNull(snapshots.leagueId), eq(snapshots.kind, kind), sql`${snapshots.periodKey} is distinct from ${day}`))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  return r?.payload as T | undefined;
}

type StoredRoster = BaseballRosterPage & { carriedFrom?: string };
interface StoredRosters {
  readAt?: string;
  teams?: StoredRoster[];
}

/**
 * The newest 30 rosters, each division team the newest read lacks taken from the newest older read that has it (FODS
 * answered 404 for Lehigh Valley's page from Dec 12 2026), named in `carried` with when it was really read.
 */
export function rostersWithDivision(reads: ReadonlyArray<Stored<StoredRosters>>, division: readonly string[]): RostersSnapshot | undefined {
  const [top, ...older] = reads.filter((r) => r.payload.teams?.length);
  if (!top) return undefined;
  const readAt = top.payload.readAt ?? top.fetchedAt.toISOString();
  const teams: BaseballRosterPage[] = [...top.payload.teams!];
  const carried: RostersSnapshot["carried"] = top.payload.teams!.filter((t) => t.carriedFrom && division.includes(t.team)).map((t) => ({ team: t.team, readAt: t.carriedFrom! }));
  for (const name of division) {
    if (teams.some((t) => t.team === name)) continue;
    for (const r of older) {
      const t = r.payload.teams!.find((x) => x.team === name);
      if (!t) continue;
      teams.push(t);
      carried.push({ team: name, readAt: t.carriedFrom ?? r.payload.readAt ?? r.fetchedAt.toISOString() });
      break;
    }
  }
  return { readAt, teams, ...(carried.length ? { carried } : {}) };
}

/**
 * The stored roster reads `rostersWithDivision` needs, newest first (audit O-02): the newest alone when it has every
 * division team, which is nearly always; an older read is loaded, one at a time and `ROSTER_READS_BACK` at most, only
 * while a division team is still missing. Each is all 30 rosters, and the task runs on a micro machine: five used to
 * be loaded on every build, by the tracker and again by the deadline plan.
 */
export async function divisionRosterReads(db: Db, division: readonly string[]): Promise<Stored<StoredRosters>[]> {
  const reads: Stored<StoredRosters>[] = [];
  for (let back = 0; back <= ROSTER_READS_BACK; back++) {
    const [r] = await db
      .select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt, periodKey: snapshots.periodKey })
      .from(snapshots)
      .where(and(isNull(snapshots.leagueId), eq(snapshots.kind, BASEBALL_LEAGUE_ROSTERS_KIND)))
      .orderBy(desc(snapshots.fetchedAt))
      .limit(1)
      .offset(back);
    if (!r) break;
    reads.push({ payload: r.payload as StoredRosters, fetchedAt: new Date(r.fetchedAt), periodKey: r.periodKey });
    const have = new Set(reads.flatMap((x) => x.payload.teams ?? []).map((t) => t.team));
    if (reads.some((x) => x.payload.teams?.length) && division.every((name) => have.has(name))) break;
  }
  return reads;
}

/** Whether today's tracker is saved (one a Pacific day). */
export async function rivalsBuiltToday(db: Db, now: Date): Promise<boolean> {
  return (await newestMeta(db, BASEBALL_RIVALS_KIND))?.periodKey === pacificDay(now);
}

/** Whether today's desk read is in (the tracker reads its log, bids and Gwinnett's roster). */
export async function deskReadIn(db: Db, now: Date): Promise<boolean> {
  const r = await newestMeta(db, BASEBALL_DESK_READ_KIND);
  return !!r && pacificDay(r.fetchedAt) === pacificDay(now);
}

/** The deadline plan's snapshot kind (built in this task's run). */
const DEADLINE_KIND = BASEBALL_DEADLINE_KIND;
/** From this Pacific hour the tracker no longer waits for today's desk read (audit R-12; as the news watch). */
const WITHOUT_DESK_FROM_HOUR = 11;
/** A deadline plan that failed after the tracker was saved is tried again each hour for this long (audit R-13). */
const DEADLINE_RETRY_MS = 3 * 3_600_000;

/**
 * The Hawks executor's pass starts the morning's run once today's desk read is in (from 11 AM PT without it, on the
 * stored reads: audit R-12) and today's tracker or today's deadline plan is not built (audit R-13: the plan is built
 * after the tracker in the same run, and the run skips the half already saved). `start` triggers the task with a key in
 * the global scope (PR #246: a plain string from inside a task is scoped to that run): the day's key for the first run;
 * a key for the hour when only the deadline plan is missing, for three hours after the tracker was saved.
 */
export async function startBaseballRivalsIfDue(db: Db, now: Date, start: (key: string) => Promise<unknown>): Promise<string | undefined> {
  const day = pacificDay(now);
  const hour = pacificHour(now);
  const tracker = await newestMeta(db, BASEBALL_RIVALS_KIND);
  let key: string;
  if (tracker?.periodKey === day) {
    const plan = await newestMeta(db, DEADLINE_KIND);
    if (plan?.periodKey === day) return undefined;
    if (now.getTime() - tracker.fetchedAt.getTime() > DEADLINE_RETRY_MS) return undefined;
    key = `baseball-rivals-${day}-deadline-h${hour}`;
  } else {
    if (!(await deskReadIn(db, now)) && hour < WITHOUT_DESK_FROM_HOUR) return undefined;
    key = `baseball-rivals-${day}`;
  }
  await start(key);
  return key;
}

/**
 * The plan's tenders FODS does not carry as dollars yet (audit B-54; the offseason autopilot's rule, `tendersNotOnPayroll`):
 * once a tender is made its salary is inside FODS's Total Payroll, and counting the plan's figure again made the room
 * $9.2M too small. Gwinnett's contracts from the newest read of its roster page (the desk's, else the league read's);
 * with neither, every tender counts, as before.
 */
export function plannedTendersNotOnPayroll(moves: unknown, pages: ReadonlyArray<BaseballRosterPage | undefined>): number {
  const m = moves as { season?: number; team?: { name?: string }; tenders?: { tender?: Array<{ player?: string; expected?: number }> } } | undefined;
  const tender = (m?.tenders?.tender ?? []).filter((t): t is { player: string; expected: number } => typeof t.player === "string" && typeof t.expected === "number");
  const page = pages.find((p) => p && (!m?.team?.name || p.team === m.team.name));
  if (!page || !Number.isInteger(m?.season)) return tender.reduce((s, t) => s + t.expected, 0);
  const contracts = Object.fromEntries(page.players.map((p) => [nameKey(p.name), p.contract]));
  return tendersNotOnPayroll({ season: m!.season!, tenders: { season: m!.season!, tender, nonTender: [], decline: [], matchOrDecline: [] } }, contracts);
}

/** Everything the tracker reads, each part on its own (a missing file leaves its part out). */
export async function gatherRivals(db: Db, now: Date, read: Read = readRepo, warn: (m: string, d?: Record<string, unknown>) => void = () => undefined) {
  const json = (path: string): unknown => {
    try {
      return JSON.parse(read(path));
    } catch (e) {
      warn(`rivals: ${path} not read`, { error: (e as Error).message });
      return undefined;
    }
  };
  const season = Number(pacificDay(now).slice(0, 4)) + (Number(pacificDay(now).slice(5, 7)) >= 11 ? 1 : 0);
  // The tax line and Kyle's allowance come from the offseason plan file, the one place they are written (audit H-14).
  const inForce = gwinnettMoneyOrCopy(season, read, warn);
  const ownConfig = parseRivalsConfig(json("leagues/baseball/rivals.json"), json("leagues/baseball/desk.json"));
  const config = inForce ? { ...ownConfig, taxLine: inForce.taxLine, myOverMax: inForce.overMax } : ownConfig;
  const values = mlbValues(season, read);
  if (!values) warn("rivals: no player values file", { season });
  const rosters = rostersWithDivision(await divisionRosterReads(db, config.division.teams), config.division.teams);
  const [desk] = await newest<BaseballDeskRead>(db, BASEBALL_DESK_READ_KIND);
  // Yesterday's (or older): never today's own, so a rerun the same day still compares with the day before.
  const previous = await newestNotOf<RivalTracker>(db, BASEBALL_RIVALS_KIND, pacificDay(now));
  const moves = json("leagues/baseball/offseason-moves.json") as { bids?: PlannedBid[]; tenders?: { tender?: Array<{ expected?: number }> } } | undefined;
  const offers = (json("leagues/baseball/trade-offers.json") as { offers?: RivalOffer[] } | undefined)?.offers ?? [];
  const planTenders = plannedTendersNotOnPayroll(moves, [desk?.payload.myTeam, ...(rosters?.teams ?? [])]);
  return {
    now,
    config,
    ...(values ? { values } : {}),
    ...(rosters ? { rosters } : {}),
    ...(desk ? { desk: desk.payload } : {}),
    ...(previous ? { previous } : {}),
    plan: moves?.bids ?? [],
    offers,
    // Always given when the plan file was read: 0 means every tender is on FODS's payroll already.
    ...(moves ? { planTenders } : {}),
  };
}

export interface RunRivalsDeps {
  now: Date;
  notify: (p: { title: string; body: string; noticeId: string }) => Promise<void>;
  read?: Read;
  warn?: (m: string, d?: Record<string, unknown>) => void;
  /** Build again even when today's tracker is saved (a request by hand). */
  force?: boolean;
}

/** One morning's tracker: built, saved, pushed when something matters. */
export async function runBaseballRivals(db: Db, deps: RunRivalsDeps): Promise<{ note: string; tracker?: RivalTracker; pushed: boolean }> {
  const day = pacificDay(deps.now);
  if (!deps.force && (await rivalsBuiltToday(db, deps.now))) return { note: `already built today (${day})`, pushed: false };
  const gathered = await gatherRivals(db, deps.now, deps.read, deps.warn);
  // Said in the note and the log when the run stands on an earlier day's desk read (audit R-12: from 11 AM PT).
  const deskDay = gathered.desk?.readAt ? pacificDay(new Date(gathered.desk.readAt)) : undefined;
  const deskNote = deskDay === day ? "" : deskDay ? `; today's desk read is missing: used the read of ${deskDay}` : "; no desk read is stored";
  if (deskNote) deps.warn?.(`rivals${deskNote.slice(1)}`);
  const tracker = buildRivalTracker(gathered);
  await saveSnapshot(db, { source: "worker", kind: BASEBALL_RIVALS_KIND, periodKey: day, fetchedAt: deps.now, payload: tracker });
  let pushed = false;
  let pushNote = "";
  if (tracker.push) {
    try {
      await deps.notify({ ...tracker.push, noticeId: `baseball-rivals-${day}` });
      pushed = true;
    } catch (e) {
      pushNote = `; the push failed (${(e as Error).message})`;
    }
  }
  const r = tracker.race;
  const note = r ? `${tracker.teams.length} teams; ${r.myPos === 1 ? `you lead by ${Math.round(-r.gap)}` : `${Math.round(r.gap)} behind ${r.leader}`}${r.margin !== undefined ? `; plan vs ${r.threat?.team} ${Math.round(r.margin)}` : ""}; ${tracker.matters.length} thing(s) that matter${pushed ? ", pushed" : ""}${pushNote}` : tracker.sections[0]?.lines[0] ?? "no tracker";
  return { note: `${note}${deskNote}`, tracker, pushed };
}
