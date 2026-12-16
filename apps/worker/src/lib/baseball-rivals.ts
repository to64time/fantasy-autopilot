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
import { and, desc, eq, isNull } from "drizzle-orm";
import { mlbValues } from "./baseball-report";
import { repoFile } from "./env";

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

/** Whether today's tracker is saved (one a Pacific day). */
export async function rivalsBuiltToday(db: Db, now: Date): Promise<boolean> {
  const [r] = await newest<unknown>(db, BASEBALL_RIVALS_KIND);
  return r?.periodKey === pacificDay(now);
}

/** Whether today's desk read is in (the tracker reads its log, bids and Gwinnett's roster). */
export async function deskReadIn(db: Db, now: Date): Promise<boolean> {
  const [r] = await newest<unknown>(db, BASEBALL_DESK_READ_KIND);
  return !!r && pacificDay(r.fetchedAt) === pacificDay(now);
}

/**
 * The Hawks executor's pass starts the morning's tracker once today's desk read is in and today's tracker is not;
 * `start` triggers the task with a key for the day in the global scope (PR #246: a plain string from inside a task is
 * scoped to that run).
 */
export async function startBaseballRivalsIfDue(db: Db, now: Date, start: (key: string) => Promise<unknown>): Promise<string | undefined> {
  if (await rivalsBuiltToday(db, now)) return undefined;
  if (!(await deskReadIn(db, now))) return undefined;
  const key = `baseball-rivals-${pacificDay(now)}`;
  await start(key);
  return key;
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
  const config = parseRivalsConfig(json("leagues/baseball/rivals.json"), json("leagues/baseball/desk.json"));
  const season = Number(pacificDay(now).slice(0, 4)) + (Number(pacificDay(now).slice(5, 7)) >= 11 ? 1 : 0);
  const values = mlbValues(season, read);
  if (!values) warn("rivals: no player values file", { season });
  const rosters = rostersWithDivision(await newest<StoredRosters>(db, BASEBALL_LEAGUE_ROSTERS_KIND, 1 + ROSTER_READS_BACK), config.division.teams);
  const [desk] = await newest<BaseballDeskRead>(db, BASEBALL_DESK_READ_KIND);
  // Yesterday's (or older): never today's own, so a rerun the same day still compares with the day before.
  const previous = (await newest<RivalTracker>(db, BASEBALL_RIVALS_KIND, 3)).find((r) => r.periodKey !== pacificDay(now))?.payload;
  const moves = json("leagues/baseball/offseason-moves.json") as { bids?: PlannedBid[]; tenders?: { tender?: Array<{ expected?: number }> } } | undefined;
  const offers = (json("leagues/baseball/trade-offers.json") as { offers?: RivalOffer[] } | undefined)?.offers ?? [];
  const planTenders = (moves?.tenders?.tender ?? []).reduce((s, t) => s + (t.expected ?? 0), 0);
  return {
    now,
    config,
    ...(values ? { values } : {}),
    ...(rosters ? { rosters } : {}),
    ...(desk ? { desk: desk.payload } : {}),
    ...(previous ? { previous } : {}),
    plan: moves?.bids ?? [],
    offers,
    ...(planTenders ? { planTenders } : {}),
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
  const tracker = buildRivalTracker(await gatherRivals(db, deps.now, deps.read, deps.warn));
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
  return { note, tracker, pushed };
}
