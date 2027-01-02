/**
 * The weekly Gwinnett report's inputs (Kyle, Dec 11 2026; `@fa/planner` mlb/weekly-report.ts; docs/BASEBALL-REPORT.md),
 * read from what the jobs already stored: the GM desk's newest morning read and the one about a week before it, all 30
 * rosters (read Sunday mornings) and the read before them, the league Slack's digest, the baseball league's ledger,
 * and the model's player values shipped with the jobs. Reads no site and uses no Browserless unit.
 */
import { readFileSync } from "node:fs";
import { type Db, actions, leagues, snapshots } from "@fa/db";
import { BASEBALL_DESK_READ_KIND, BASEBALL_LEAGUE_ROSTERS_KIND, type BaseballDeskRead, type BaseballDeskSlackPost } from "@fa/planner/mlb-desk";
import { MLB_VALUES_FILE, type MlbValuesFile, parseMlbValuesFile, parsePitcherRoles, withPitcherRoles } from "@fa/planner/mlb-strength";
import { type GwinnettReport, type GwinnettReportConfig, type GwinnettReportInput, type RostersRead, buildGwinnettReport, reportSeason } from "@fa/planner/mlb-weekly-report";
import type { ReportMove } from "@fa/planner/weekly-report";
import { and, desc, eq, gt, gte, inArray, isNull, lte, or } from "drizzle-orm";
import { BASEBALL_SLACK_DIGEST_KIND } from "./baseball-slack";
import { repoFile } from "./env";
import { gwinnettMoneyOrCopy } from "./gwinnett-money";

export { GWINNETT_REPORT_KIND, type GwinnettReport } from "@fa/planner/mlb-weekly-report";

const DAY = 86_400_000;
/** A read at least this old counts as "a week before" (the desk reads in the morning, the report runs at 6 PM). */
const BEFORE_DAYS = 6;
/** The baseball league's id in the ledger, once the autopilot acts for it (the ruleset's `leagueId`). */
export const BASEBALL_LEAGUE_ID = "baseball";

type Read = (path: string) => string;
const readRepo: Read = (path) => readFileSync(repoFile(path), "utf8");

/** The report's settings: `leagues/baseball/report.json`, with the team and league from the desk's `desk.json`. */
export function gwinnettReportConfig(read: Read = readRepo): GwinnettReportConfig {
  const report = JSON.parse(read("leagues/baseball/report.json")) as Omit<GwinnettReportConfig, "myTeam" | "league">;
  const desk = JSON.parse(read("leagues/baseball/desk.json")) as { myTeam: { id: string; name: string }; league: string };
  return { myTeam: desk.myTeam, league: desk.league, divisions: report.divisions, ...(report.teamIds ? { teamIds: report.teamIds } : {}), playoffs: report.playoffs, ...(report.goal ? { goal: report.goal } : {}), money: report.money, deadlineDays: report.deadlineDays, lineupThinPar: report.lineupThinPar };
}

/**
 * The model's player values for `season` (`pnpm mlb:values`); undefined when the file is not there. A file that is there
 * but does not read as one throws (audit H-17), so a broken file is a failed run, not a report on no values.
 */
export function mlbValues(season: number, read: Read = readRepo): MlbValuesFile | undefined {
  let text: string;
  try {
    text = read(MLB_VALUES_FILE(season));
  } catch {
    return undefined;
  }
  const values = parseMlbValuesFile(JSON.parse(text), MLB_VALUES_FILE(season));
  // A pitcher the league counts in one role fills only that role's slots in every job that reads the values (the
  // rival tracker, the report, the bid watch, the deadline plan, the draft board): the commissioner, Dec 29 2026,
  // answer 4, as the bid run's `bidStrategy.pitcherRoles` names them. No offseason plan for the season: FODS's lists.
  let offseason: string;
  try {
    offseason = read(OFFSEASON_PLAN_FILE(season));
  } catch {
    return values;
  }
  return withPitcherRoles(values, parsePitcherRoles(JSON.parse(offseason)));
}

/** The offseason plan for a season, where the bid run's pitcher roles are written. */
export const OFFSEASON_PLAN_FILE = (season: number) => `leagues/baseball/offseason-${season}.json`;

interface Stored<T> {
  payload: T;
  fetchedAt: Date;
}

async function newest<T>(db: Db, kind: string, atOrBefore?: Date): Promise<Stored<T> | undefined> {
  const [row] = await db
    .select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt })
    .from(snapshots)
    .where(and(isNull(snapshots.leagueId), eq(snapshots.kind, kind), ...(atOrBefore ? [lte(snapshots.fetchedAt, atOrBefore)] : [])))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  return row ? { payload: row.payload as T, fetchedAt: new Date(row.fetchedAt) } : undefined;
}

async function oldestBefore<T>(db: Db, kind: string, before: Date): Promise<Stored<T> | undefined> {
  const [row] = await db
    .select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt })
    .from(snapshots)
    .where(and(isNull(snapshots.leagueId), eq(snapshots.kind, kind), lte(snapshots.fetchedAt, new Date(before.getTime() - 60_000))))
    .orderBy(snapshots.fetchedAt)
    .limit(1);
  return row ? { payload: row.payload as T, fetchedAt: new Date(row.fetchedAt) } : undefined;
}

/**
 * A kind's newest snapshot and the one to compare it with: the newest at least `BEFORE_DAYS` older, or, in the first
 * weeks, the oldest one there is before it.
 */
export async function newestAndBefore<T>(db: Db, kind: string): Promise<{ now?: Stored<T>; before?: Stored<T> }> {
  const now = await newest<T>(db, kind);
  if (!now) return {};
  const before = (await newest<T>(db, kind, new Date(now.fetchedAt.getTime() - BEFORE_DAYS * DAY))) ?? (await oldestBefore<T>(db, kind, now.fetchedAt));
  return { now, ...(before ? { before } : {}) };
}

/** Everything the report reads (each part on its own: a part that fails leaves its section saying so). */
export async function gatherGwinnettReport(db: Db, now: Date, warn: (m: string, d?: Record<string, unknown>) => void = () => undefined, read: Read = readRepo): Promise<GwinnettReportInput> {
  const part = async <T>(name: string, f: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await f();
    } catch (e) {
      warn(`gwinnett report: ${name} not read`, { error: (e as Error).message });
      return undefined;
    }
  };
  const ownConfig = gwinnettReportConfig(read);
  // What Kyle allows over the tax line comes from the offseason plan file, the one place it is written (audit H-14).
  const inForce = gwinnettMoneyOrCopy(reportSeason(now), read, warn);
  const config = inForce ? { ...ownConfig, money: { ...ownConfig.money, overMax: inForce.overMax } } : ownConfig;
  const values = mlbValues(reportSeason(now), read);
  if (!values) warn("gwinnett report: no player values file", { file: MLB_VALUES_FILE(reportSeason(now)) });
  const rosters = await part("rosters", () => newestAndBefore<RostersRead>(db, BASEBALL_LEAGUE_ROSTERS_KIND));
  const desk = await part("desk reads", () => newestAndBefore<BaseballDeskRead>(db, BASEBALL_DESK_READ_KIND));
  const slack = (await part("slack digest", () => newest<{ posts?: BaseballDeskSlackPost[] }>(db, BASEBALL_SLACK_DIGEST_KIND)))?.payload.posts ?? [];

  // The ledger, once anything acts for the league: its id, or any league registered as baseball.
  const ids = new Set([BASEBALL_LEAGUE_ID, ...((await part("leagues", () => db.select({ id: leagues.id }).from(leagues).where(eq(leagues.sport, "mlb")))) ?? []).map((l) => l.id)]);
  const cols = { leagueId: actions.leagueId, type: actions.type, status: actions.status, explanation: actions.explanation, updatedAt: actions.updatedAt };
  const move = (a: { leagueId: string; type: string; status: string; explanation: unknown; updatedAt: Date }): ReportMove => {
    const e = (a.explanation ?? {}) as { summary?: unknown };
    return { leagueId: a.leagueId, type: a.type, status: a.status, updatedAt: a.updatedAt, ...(typeof e.summary === "string" ? { summary: e.summary } : {}) };
  };
  const waiting = ((await part("waiting moves", () => db.select(cols).from(actions).where(and(inArray(actions.leagueId, [...ids]), or(eq(actions.status, "alerted"), and(eq(actions.status, "awaiting_approval"), or(isNull(actions.approvalExpiresAt), gt(actions.approvalExpiresAt, now)))))).orderBy(desc(actions.updatedAt)).limit(40))) ?? []).map(move);
  const settled = ((await part("settled moves", () => db.select(cols).from(actions).where(and(inArray(actions.leagueId, [...ids]), gte(actions.updatedAt, new Date(now.getTime() - 7 * DAY)), inArray(actions.status, ["confirmed", "reported_done", "failed"]))).orderBy(desc(actions.updatedAt)).limit(100))) ?? []).map(move);

  const asRosters = (s: Stored<RostersRead> | undefined): RostersRead | undefined => (s?.payload.teams?.length ? { readAt: s.payload.readAt ?? s.fetchedAt.toISOString(), teams: s.payload.teams } : undefined);
  const r = asRosters(rosters?.now);
  const rb = asRosters(rosters?.before);
  return {
    now,
    config,
    ...(values ? { values } : {}),
    ...(r ? { rosters: r } : {}),
    ...(rb ? { rostersBefore: rb } : {}),
    ...(desk?.now ? { desk: desk.now.payload } : {}),
    ...(desk?.before ? { deskBefore: desk.before.payload } : {}),
    slack,
    waiting,
    settled,
  };
}

export async function gwinnettReport(db: Db, now: Date, warn?: (m: string, d?: Record<string, unknown>) => void, read?: Read): Promise<GwinnettReport> {
  return buildGwinnettReport(await gatherGwinnettReport(db, now, warn, read));
}
