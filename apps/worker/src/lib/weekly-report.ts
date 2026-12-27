/**
 * The weekly GM report's inputs, read from what the jobs already stored (Kyle, Dec 6 2026; `@fa/planner` weekly-report):
 * the Hawks' finish odds tonight and a week ago, the open offers list, the G-League plan and FODS's two-way count, the
 * deadline calendar, HypeSeason's last plan, the ledger's week and the autopilot's journal. Reads no site and uses no
 * Browserless unit. Only the fields the report needs are pulled out of the large snapshots (the finish odds carry every
 * roster).
 */
import { readFileSync } from "node:fs";
import { type Db, type LeagueRegistry, type LeagueSettings, actions, autopilotDecisions, globalStop, leagues, ownLeaguePause, snapshots } from "@fa/db";
import { type HawksCalendar, parseHawksCalendar } from "@fa/planner/nba-calendar";
import type { FinishOdds, FinishPick } from "@fa/planner/nba-finish-odds";
import { TANK_KIND, type TankSnapshot } from "@fa/planner/nba-tank";
import type { GleaguePlan } from "@fa/planner";
import { type OfferThread, type SentOffer, offerRows } from "@fa/planner/nba-open-offers";
import type { TradeOffer } from "@fa/planner/nba-trade-offers";
import { type ReportFinish, type ReportMove, type ReportNflPlan, type WeeklyReportInput, buildWeeklyReport } from "@fa/planner/weekly-report";
import { and, desc, eq, gt, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { nbaSeasonAt, repoFile } from "./env";
import { twoWayDeadline } from "./hawks-gleague";
import { recentGmRecords } from "./gm-session";
import { gmWeek } from "@fa/planner/nba-gm-session";

export { WEEKLY_REPORT_KIND, type WeeklyReport } from "@fa/planner/weekly-report";

const DAY = 86_400_000;
const HAWKS = "hawks";
const AWAITING_OR_ALERTED = or(eq(actions.status, "alerted"), eq(actions.status, "awaiting_approval"));

/** A snapshot's chosen fields (jsonb paths), newest first, optionally at or before a moment. */
async function fields<T>(db: Db, leagueId: string | null, kind: string, keys: readonly string[], before?: Date): Promise<{ payload: T; fetchedAt: Date } | undefined> {
  const obj = sql.raw(`jsonb_build_object(${keys.map((k) => `'${k}', payload->'${k}'`).join(", ")})`);
  const [row] = await db
    .select({ payload: sql<T>`${obj}`, fetchedAt: snapshots.fetchedAt })
    .from(snapshots)
    .where(and(leagueId ? eq(snapshots.leagueId, leagueId) : isNull(snapshots.leagueId), eq(snapshots.kind, kind), ...(before ? [lte(snapshots.fetchedAt, before)] : [])))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  return row;
}

const FINISH_FIELDS = ["date", "myTeamId", "odds", "picks"] as const;
type FinishFields = { date: string; myTeamId: string; odds: FinishOdds[] | null; picks: FinishPick[] | null };
const asFinish = (f: { payload: FinishFields } | undefined): ReportFinish | undefined =>
  f?.payload.odds ? { date: f.payload.date, myTeamId: f.payload.myTeamId, odds: f.payload.odds, picks: f.payload.picks ?? [] } : undefined;

export function hawksCalendar(): HawksCalendar | undefined {
  try {
    return parseHawksCalendar(JSON.parse(readFileSync(repoFile("leagues/hawks/calendar.json"), "utf8")));
  } catch {
    return undefined;
  }
}

/** Everything the report reads, in one place (each part on its own: a part that fails leaves its section saying so). */
export async function gatherWeeklyReport(db: Db, now: Date, warn: (m: string, d?: Record<string, unknown>) => void = () => undefined): Promise<WeeklyReportInput> {
  const part = async <T>(name: string, f: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await f();
    } catch (e) {
      warn(`weekly report: ${name} not read`, { error: (e as Error).message });
      return undefined;
    }
  };
  const weekAgo = new Date(now.getTime() - 7 * DAY);
  const leagueRows = (await part("leagues", () => db.select({ id: leagues.id, name: leagues.name, sport: leagues.sport, settings: leagues.settings, registry: leagues.registry }).from(leagues))) ?? [];
  const leagueNames = Object.fromEntries(leagueRows.map((l) => [l.id, l.name]));
  const hawksRow = leagueRows.find((l) => l.id === HAWKS);

  let hawks: WeeklyReportInput["hawks"];
  if (hawksRow) {
    const finish = asFinish(await part("finish odds", () => fields<FinishFields>(db, HAWKS, "hawks-finish-odds", FINISH_FIELDS)));
    // The run closest to a week before tonight's (the sweep runs nightly; a missed night takes the one before).
    const finishWeekAgo = asFinish(await part("last week's finish odds", () => fields<FinishFields>(db, HAWKS, "hawks-finish-odds", FINISH_FIELDS, new Date(now.getTime() - 6.5 * DAY))));
    const talk = await part("league talk", () => fields<{ offers: TradeOffer[] | null; sent: SentOffer[] | null; offerThreads: OfferThread[] | null }>(db, HAWKS, "hawks-league-talk", ["offers", "sent", "offerThreads"]));
    const closes = ((hawksRow.settings ?? {}) as LeagueSettings).offerCloses ?? [];
    const offers = talk ? offerRows({ threads: talk.payload.offerThreads ?? [], offers: talk.payload.offers ?? [], sent: talk.payload.sent ?? [], closes, now }) : undefined;
    const tank = (await part("tank tracker", () => fields<Pick<TankSnapshot, "date" | "line" | "callUps">>(db, HAWKS, TANK_KIND, ["date", "line", "callUps"])))?.payload;
    const gleague = (await part("g-league plan", () => fields<GleaguePlan>(db, HAWKS, "hawks-gleague-plan", ["date", "bids", "twoWays", "spots", "money", "standing", "notes"])))?.payload;
    const myTeam = await part("fods my team", () => fields<{ page: { capacity?: Record<string, { used: number; max: number }> } | null }>(db, HAWKS, "fods-my-team", ["page"]));
    const calendar = hawksCalendar();
    const tw = myTeam?.payload.page?.capacity?.["TWO-WAY UNIT"];
    const season = nbaSeasonAt(now);
    hawks = {
      name: hawksRow.name,
      ...(finish ? { finish } : {}),
      ...(finishWeekAgo && finish && finishWeekAgo.date !== finish.date ? { finishWeekAgo } : {}),
      ...(offers ? { offers } : {}),
      ...(gleague?.spots ? { gleague } : {}),
      ...(tw ? { twoWay: { used: tw.used, max: tw.max } } : {}),
      twoWayBy: twoWayDeadline(season),
      ...(calendar ? { calendar } : {}),
      ...(tank?.line ? { tank: { date: tank.date, line: tank.line, callUps: tank.callUps ?? [] } } : {}),
    };
  }

  let nfl: WeeklyReportInput["nfl"];
  const nflRow = leagueRows.find((l) => l.sport === "nfl");
  const reg = nflRow?.registry as LeagueRegistry | null | undefined;
  // A league paused as a whole (the offseason switch, `ownLeaguePause`; Dec 27 2026) is left out: its last plan is a
  // finished season's. Its moves still waiting, if any, stay in the waiting list.
  const nflOff = nflRow ? await part("nfl pause", () => ownLeaguePause(db, nflRow.id)) : undefined;
  if (nflRow && reg?.myTeam != null && !nflOff) {
    const plan = await part("nfl plan", () => fields<{ period: { week?: number } | null; winProbability: number | null; playoffs: ReportNflPlan["playoffs"] | null }>(db, nflRow.id, "plan", ["period", "winProbability", "playoffs"]));
    const week = plan?.payload.period?.week;
    const pair = week !== undefined ? (reg.schedule[String(week)] ?? []).find(([a, b]) => a === reg.myTeam || b === reg.myTeam) : undefined;
    const opp = pair ? (pair[0] === reg.myTeam ? pair[1] : pair[0]) : undefined;
    nfl = {
      leagueId: nflRow.id,
      name: nflRow.name,
      myTeam: reg.myTeam,
      teamNames: reg.teamNames,
      ...(plan
        ? {
            planAt: plan.fetchedAt,
            plan: {
              ...(week !== undefined ? { week } : {}),
              ...(plan.payload.winProbability != null ? { winProbability: plan.payload.winProbability } : {}),
              ...(opp !== undefined ? { opponent: reg.teamNames[String(opp)] ?? `Team ${opp}` } : {}),
              ...(plan.payload.playoffs ? { playoffs: plan.payload.playoffs } : {}),
            },
          }
        : {}),
    };
  }

  const move = (a: { leagueId: string; type: string; status: string; explanation: unknown; updatedAt: Date }): ReportMove => {
    const e = (a.explanation ?? {}) as { summary?: unknown };
    return { leagueId: a.leagueId, type: a.type, status: a.status, updatedAt: a.updatedAt, ...(typeof e.summary === "string" ? { summary: e.summary } : {}) };
  };
  const cols = { leagueId: actions.leagueId, type: actions.type, status: actions.status, explanation: actions.explanation, updatedAt: actions.updatedAt };
  // What waits on Kyle, as the app's badge counts it (`waitingOnKyleCount`): alerted, or awaiting approval and not expired.
  const waiting = ((await part("waiting moves", () => db.select(cols).from(actions).where(and(AWAITING_OR_ALERTED, or(eq(actions.status, "alerted"), isNull(actions.approvalExpiresAt), gt(actions.approvalExpiresAt, now)))).orderBy(desc(actions.updatedAt)).limit(40))) ?? []).map(move);
  const settled = ((await part("settled moves", () => db.select(cols).from(actions).where(and(gte(actions.updatedAt, weekAgo), inArray(actions.status, ["confirmed", "reported_done", "failed"]))).orderBy(desc(actions.updatedAt)).limit(200))) ?? []).map(move);
  const decisions = (await part("autopilot journal", () => db.select({ leagueId: autopilotDecisions.leagueId, kind: autopilotDecisions.kind, subject: autopilotDecisions.subject, outcome: autopilotDecisions.outcome, createdAt: autopilotDecisions.createdAt }).from(autopilotDecisions).where(gte(autopilotDecisions.createdAt, weekAgo)).limit(500))) ?? [];
  const stopped = !!(await part("stop switch", () => globalStop(db)));
  // The daily GM session's week (Dec 8 2026): its records and what became of the replies it drafted.
  const gm = await part("gm sessions", async () => {
    const records = await recentGmRecords(db, weekAgo);
    if (!records.length) return undefined;
    const ids = records.flatMap((r) => r.record.replies.map((x) => x.actionId)).filter((x): x is string => !!x);
    const rows = ids.length ? await db.select({ id: actions.id, status: actions.status }).from(actions).where(inArray(actions.id, ids)) : [];
    return gmWeek(records, rows);
  });

  return { now, leagueNames, waiting, settled, decisions, stopped, ...(hawks ? { hawks } : {}), ...(nfl ? { nfl } : {}), ...(gm ? { gm } : {}) };
}

export async function weeklyReport(db: Db, now: Date, warn?: (m: string, d?: Record<string, unknown>) => void) {
  return buildWeeklyReport(await gatherWeeklyReport(db, now, warn));
}
