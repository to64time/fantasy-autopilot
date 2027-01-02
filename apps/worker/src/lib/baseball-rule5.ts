/**
 * Gwinnett's Rule V draft plan in the worker (Kyle, Jan 1 2027: "Gwinnett Rule V draft plan", his tap on the
 * coordinator's card; `@fa/planner` mlb/rule5.ts; docs/BASEBALL-RULE5.md). Built once a morning in the NL East rival
 * tracker's task, after the money plan, from stored reads only: the GM desk's newest read (Gwinnett's roster, FODS's
 * Rule V room and eligible list, the calendar), the newest 30 rosters, the model's values, the bid and tender lists in
 * force (`offseason-moves.json`) and the money the deadline plan counted that morning. Saves a `baseball-rule5` snapshot
 * (the site's /baseball/rule5) and pushes only when something matters. Reads no site and uses no Browserless unit;
 * moves nothing (protecting and picking are Kyle's on FODS).
 */
import { readFileSync } from "node:fs";
import { type Db, snapshots } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import { BASEBALL_DEADLINE_KIND, type DeadlinePlan } from "@fa/planner/mlb-deadline";
import { BASEBALL_DESK_READ_KIND, BASEBALL_LEAGUE_ROSTERS_KIND, type BaseballDeskRead, type BaseballRosterPage } from "@fa/planner/mlb-desk";
import { BASEBALL_RULE5_KIND, type Rule5Config, type Rule5Input, type Rule5Plan, buildRule5Plan, parseRule5Config } from "@fa/planner/mlb-rule5";
import { and, desc, eq, isNull } from "drizzle-orm";
import { mlbValues } from "./baseball-report";
import { newestNotOf } from "./baseball-rivals";
import { repoFile } from "./env";
import { pacificDay } from "@fa/core";

export { BASEBALL_RULE5_KIND } from "@fa/planner/mlb-rule5";

type Read = (path: string) => string;
const readRepo: Read = (path) => readFileSync(repoFile(path), "utf8");
const DAY = 86_400_000;
/** The deadline plan's money stands this long (the morning's, built in the same run just before). */
const MONEY_MAX_AGE_MS = 1.5 * DAY;

interface Stored<T> {
  payload: T;
  fetchedAt: Date;
  periodKey: string | null;
}

async function newest<T>(db: Db, kind: string): Promise<Stored<T> | undefined> {
  const [r] = await db
    .select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt, periodKey: snapshots.periodKey })
    .from(snapshots)
    .where(and(isNull(snapshots.leagueId), eq(snapshots.kind, kind)))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  return r ? { payload: r.payload as T, fetchedAt: new Date(r.fetchedAt), periodKey: r.periodKey } : undefined;
}

/** The rules file with desk.json's teams and the offseason plan's pitcher roles (throws on a bad file). */
export function loadRule5Config(read: Read = readRepo): Rule5Config {
  return parseRule5Config(JSON.parse(read("leagues/baseball/rule5.json")), JSON.parse(read("leagues/baseball/desk.json")), JSON.parse(read("leagues/baseball/offseason-2027.json")));
}

interface MovesFile {
  bids?: Array<{ player: string; fodsId?: string; role?: string }>;
  tenders?: { nonTender?: string[]; decline?: string[] };
}

/** Everything the plan reads. Throws only when the rules file cannot be read: there is nothing to build on. */
export async function gatherRule5(db: Db, now: Date, read: Read = readRepo, warn: (m: string, d?: Record<string, unknown>) => void = () => undefined): Promise<Rule5Input> {
  const config = loadRule5Config(read);
  const values = mlbValues(config.season, read);
  if (!values) warn("rule5: no player values file", { season: config.season });
  let moves: MovesFile | undefined;
  try {
    moves = JSON.parse(read("leagues/baseball/offseason-moves.json")) as MovesFile;
  } catch (e) {
    warn("rule5: offseason-moves.json not read", { error: (e as Error).message });
  }
  const desk = await newest<BaseballDeskRead>(db, BASEBALL_DESK_READ_KIND);
  if (!desk?.payload.myTeam) warn("rule5: no read of Gwinnett's roster stored");
  const rosters = await newest<{ readAt?: string; teams?: Array<BaseballRosterPage & { teamId?: string }> }>(db, BASEBALL_LEAGUE_ROSTERS_KIND);
  // The money the deadline plan counted this morning (the bid list at its tops and the planned tenders), when fresh.
  const deadline = await newest<DeadlinePlan>(db, BASEBALL_DEADLINE_KIND);
  const money = deadline && now.getTime() - deadline.fetchedAt.getTime() <= MONEY_MAX_AGE_MS ? deadline.payload.money : undefined;
  // Yesterday's (or older): never today's own, so a rerun the same day still compares with the day before.
  const previous = await newestNotOf<Rule5Plan>(db, BASEBALL_RULE5_KIND, pacificDay(now));
  return {
    now,
    config,
    ...(desk ? { desk: desk.payload } : {}),
    ...(rosters?.payload.teams?.length ? { rosters: { readAt: rosters.payload.readAt ?? rosters.fetchedAt.toISOString(), teams: rosters.payload.teams } } : {}),
    ...(values ? { values } : {}),
    bids: moves?.bids ?? [],
    leaving: [...(moves?.tenders?.nonTender ?? []), ...(moves?.tenders?.decline ?? [])],
    ...(money ? { money } : {}),
    ...(previous ? { previous } : {}),
  };
}

export interface RunRule5Deps {
  now: Date;
  notify: (p: { title: string; body: string; noticeId: string }) => Promise<void>;
  read?: Read;
  warn?: (m: string, d?: Record<string, unknown>) => void;
  /** Build again even when today's plan is saved (a request by hand). */
  force?: boolean;
}

/** One morning's Rule V plan: built, saved, pushed when something matters. */
export async function runBaseballRule5(db: Db, deps: RunRule5Deps): Promise<{ note: string; plan?: Rule5Plan; pushed: boolean }> {
  const day = pacificDay(deps.now);
  const today = await newest<unknown>(db, BASEBALL_RULE5_KIND);
  if (!deps.force && today?.periodKey === day) return { note: `already built today (${day})`, pushed: false };
  const plan = buildRule5Plan(await gatherRule5(db, deps.now, deps.read, deps.warn));
  let pushed = false;
  let pushNote = "";
  if (plan.push) {
    try {
      await deps.notify({ ...plan.push, noticeId: `baseball-rule5-${day}` });
      pushed = true;
    } catch (e) {
      pushNote = `; the push failed (${(e as Error).message}), told again tomorrow`;
      plan.untold = plan.matters;
    }
  }
  // Saved after the push, so a failed one is stored as untold and the next morning tells it.
  await saveSnapshot(db, { source: "worker", kind: BASEBALL_RULE5_KIND, periodKey: day, fetchedAt: deps.now, payload: plan });
  const note = `lock ${plan.dates.lock} (${plan.dates.daysLeft} days); eligibility from ${plan.eligibleFrom} (${plan.eligibleCount} in AAA); protect ${plan.protect.length ? plan.protect.join(", ") : "no one"}; ${plan.targets.filter((t) => t.fits).length} picks worth it${pushed ? ", pushed" : ""}${pushNote}`;
  return { note, plan, pushed };
}
