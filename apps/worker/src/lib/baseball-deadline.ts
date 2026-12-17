/**
 * Gwinnett's 2027 trade deadline plan in the worker (Kyle, Dec 16 2026: "start building them all if you can";
 * `@fa/planner` mlb/deadline.ts; docs/BASEBALL-DEADLINE.md). Built once a morning in the NL East rival tracker's task,
 * after the GM desk's read, from stored reads only: the newest 30 rosters, the desk's newest read (Gwinnett's roster,
 * FODS's calendar, in season its standings), the model's values and dynasty readings, the bid plan and each team's
 * direction. Saves a `baseball-deadline` snapshot (the site's /baseball/deadline) and pushes only when something matters;
 * in the deal and last-call phases its pitch list goes to the trade agent ahead of the finder's sheet
 * (`deadlinePitches`), each still a DM on Kyle's Approve. Reads no site and uses no Browserless unit.
 */
import { readFileSync } from "node:fs";
import { type Db, exceptions, raiseException, resolveException, snapshots } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import {
  BASEBALL_DEADLINE_KIND,
  type DeadlineInput,
  type DeadlineOffer,
  type DeadlinePlan,
  MLB_DYNASTY_FILE,
  type MlbDynastyFile,
  type PlannedSigning,
  buildDeadlinePlan,
  parseDeadlineConfig,
} from "@fa/planner/mlb-deadline";
import { BASEBALL_DESK_READ_KIND, BASEBALL_LEAGUE_ROSTERS_KIND, type BaseballDeskRead } from "@fa/planner/mlb-desk";
import { and, desc, eq, isNull } from "drizzle-orm";
import { mlbValues } from "./baseball-report";
import { divisionRosterReads, newestNotOf, plannedTendersNotOnPayroll, rostersWithDivision } from "./baseball-rivals";
import { repoFile } from "./env";
import { gwinnettMoneyInForce } from "./gwinnett-money";

export { BASEBALL_DEADLINE_KIND } from "@fa/planner/mlb-deadline";

type Read = (path: string) => string;
const readRepo: Read = (path) => readFileSync(repoFile(path), "utf8");
const TZ = "America/Los_Angeles";
const pacificDay = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: TZ });
const DAY = 86_400_000;
/** A standings read this many days old still stands when the newest desk read missed the page. */
const STANDINGS_MAX_AGE_DAYS = 3;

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

/** The desk's newest read, with the newest standings of the last few days when this morning's read missed the page. */
export function deskWithStandings(reads: ReadonlyArray<Stored<BaseballDeskRead>>, now: Date): BaseballDeskRead | undefined {
  const [top] = reads;
  if (!top) return undefined;
  if (top.payload.standings?.rows.length) return top.payload;
  const older = reads.find((r) => r.payload.standings?.rows.length && now.getTime() - r.fetchedAt.getTime() <= STANDINGS_MAX_AGE_DAYS * DAY);
  return older ? { ...top.payload, standings: older.payload.standings! } : top.payload;
}

/** Everything the plan reads, each part on its own (a missing file leaves its part out). */
export async function gatherDeadline(db: Db, now: Date, read: Read = readRepo, warn: (m: string, d?: Record<string, unknown>) => void = () => undefined): Promise<DeadlineInput> {
  const json = (path: string): unknown => {
    try {
      return JSON.parse(read(path));
    } catch (e) {
      warn(`deadline: ${path} not read`, { error: (e as Error).message });
      return undefined;
    }
  };
  // The offseason plan's `keep` list rides in: a player Kyle holds is never in an offer (audit B-14). Read strictly: a
  // plan that cannot be read stops the run instead of building offers without the list.
  const parsed = parseDeadlineConfig(json("leagues/baseball/deadline-2027.json"), json("leagues/baseball/desk.json"), JSON.parse(read("leagues/baseball/offseason-2027.json")));
  // The tax line and the allowance come from the offseason plan file, the one place they are written (audit H-14).
  const inForce = gwinnettMoneyInForce(parsed.season, read);
  const config = { ...parsed, money: { ...parsed.money, taxLine: inForce.taxLine, overMax: inForce.overMax } };
  const values = mlbValues(config.season, read);
  if (!values) warn("deadline: no player values file", { season: config.season });
  const dynasty = json(MLB_DYNASTY_FILE(config.season)) as MlbDynastyFile | undefined;
  const rosters = rostersWithDivision(await divisionRosterReads(db, config.division.teams), config.division.teams);
  const desk = deskWithStandings(await newest<BaseballDeskRead>(db, BASEBALL_DESK_READ_KIND, 4), now);
  // Yesterday's (or older): never today's own, so a rerun the same day still compares with the day before.
  const previous = await newestNotOf<DeadlinePlan>(db, BASEBALL_DEADLINE_KIND, pacificDay(now));
  const moves = json("leagues/baseball/offseason-moves.json") as { bids?: PlannedSigning[]; tenders?: { tender?: Array<{ expected?: number }> } } | undefined;
  // Only the tenders FODS does not carry as dollars yet (audit B-54).
  const planTenders = plannedTendersNotOnPayroll(moves, [desk?.myTeam, ...(rosters?.teams ?? [])]);
  // Each team's direction as known: the finder's reading on its offers, then what the rival tracker records.
  const directions: Record<string, string> = {};
  for (const o of (json("leagues/baseball/trade-offers.json") as { offers?: Array<{ team: string; teamDirection?: string }> } | undefined)?.offers ?? []) if (o.teamDirection) directions[o.team] = o.teamDirection;
  for (const [team, d] of Object.entries((json("leagues/baseball/rivals.json") as { directions?: Record<string, { direction?: string }> } | undefined)?.directions ?? {})) if (d.direction) directions[team] = d.direction;
  return {
    now,
    config,
    ...(values ? { values } : {}),
    ...(dynasty ? { dynasty } : {}),
    ...(rosters ? { rosters } : {}),
    ...(desk ? { desk } : {}),
    directions,
    plan: moves?.bids ?? [],
    ...(planTenders ? { planTenders } : {}),
    ...(previous ? { previous } : {}),
  };
}

/** Whether today's plan is saved (one a Pacific day). */
export async function deadlineBuiltToday(db: Db, now: Date): Promise<boolean> {
  const [r] = await db.select({ periodKey: snapshots.periodKey }).from(snapshots).where(and(isNull(snapshots.leagueId), eq(snapshots.kind, BASEBALL_DEADLINE_KIND))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  return r?.periodKey === pacificDay(now);
}

export interface RunDeadlineDeps {
  now: Date;
  notify: (p: { title: string; body: string; noticeId: string }) => Promise<void>;
  read?: Read;
  warn?: (m: string, d?: Record<string, unknown>) => void;
  /** Build again even when today's plan is saved (a request by hand). */
  force?: boolean;
}

/** One morning's plan: built, saved, pushed when something matters. */
export async function runBaseballDeadline(db: Db, deps: RunDeadlineDeps): Promise<{ note: string; plan?: DeadlinePlan; pushed: boolean }> {
  const day = pacificDay(deps.now);
  if (!deps.force && (await deadlineBuiltToday(db, deps.now))) return { note: `already built today (${day})`, pushed: false };
  const plan = buildDeadlinePlan(await gatherDeadline(db, deps.now, deps.read, deps.warn));
  await saveSnapshot(db, { source: "worker", kind: BASEBALL_DEADLINE_KIND, periodKey: day, fetchedAt: deps.now, payload: plan });
  let pushed = false;
  let pushNote = "";
  if (plan.push) {
    try {
      await deps.notify({ ...plan.push, noticeId: `baseball-deadline-${day}` });
      pushed = true;
    } catch (e) {
      pushNote = `; the push failed (${(e as Error).message})`;
    }
  }
  const open = await db.select({ id: exceptions.id }).from(exceptions).where(and(isNull(exceptions.leagueId), eq(exceptions.kind, BASEBALL_DEADLINE_EXCEPTION), eq(exceptions.status, "open")));
  for (const o of open) await resolveException(db, o.id, "the deadline plan was built again");
  const note = `${plan.phase}, deadline ${plan.deadline.date} (${plan.deadline.daysLeft} days); ${plan.posture}; ${plan.buy.length} buy, ${plan.sell.length} sell, ${plan.pitch.length} to pitch${pushed ? ", pushed" : ""}${pushNote}`;
  return { note, plan, pushed };
}

export const BASEBALL_DEADLINE_EXCEPTION = "baseball-deadline-failed";

/**
 * A deadline plan that could not be built (audit R-13: it was only logged, and the trade agent lost the day's deadline
 * pitches with no word): one non-blocking exception and one push while it lasts; the next plan built closes it. The
 * executor's pass starts the run again for the next three hours.
 */
export async function baseballDeadlineFailed(db: Db, error: unknown, deps: { notify: (p: { title: string; body: string; noticeId: string }) => Promise<void>; now: Date }): Promise<{ message: string; raised: boolean }> {
  const message = (error as Error).message ?? String(error);
  const r = await raiseException(db, { kind: BASEBALL_DEADLINE_EXCEPTION, message: `Gwinnett's deadline plan was not built: ${message}`, blocks: false, dedupeOn: "Gwinnett's deadline plan was not built" });
  if (r.created) {
    await deps
      .notify({ title: "Gwinnett: the deadline plan was not built", body: `${message}\nIt is tried again each hour for the next three hours. Until it is built, the trade agent has no deadline pitches today. Nothing else is affected.`, noticeId: `baseball-deadline-failed-${pacificDay(deps.now)}` })
      .catch(() => undefined);
  }
  return { message, raised: r.created };
}

/** Today's deadline pitches for the trade agent (none before the plan's morning build, or outside the pitch phases). */
export async function deadlinePitches(db: Db, now: Date): Promise<DeadlineOffer[]> {
  const [r] = await newest<DeadlinePlan>(db, BASEBALL_DEADLINE_KIND);
  return r && r.periodKey === pacificDay(now) ? (r.payload.pitch ?? []) : [];
}
