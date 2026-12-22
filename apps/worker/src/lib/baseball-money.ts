/**
 * Gwinnett's money beyond 2027 in the worker (Kyle, Dec 16 2026: "lets do all of them. take your time and build them
 * correct"; `@fa/planner` mlb/money.ts; docs/BASEBALL-MONEY.md). Built once a morning in the NL East rival tracker's
 * task, after the deadline plan, from stored reads only: the GM desk's newest read of Gwinnett's roster (FODS's Total
 * Payroll row and each contract) and the model's plan (`fixtures/models/mlb-money-<season>.json`, `fa-mlb money`).
 * Saves a `baseball-money` snapshot (the site's /baseball/money) and pushes only when something matters. Reads no site
 * and uses no Browserless unit; moves nothing (a release, an extension or a restructure is Kyle's on FODS).
 */
import { readFileSync } from "node:fs";
import { type Db, snapshots } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import { BASEBALL_DESK_READ_KIND, type BaseballDeskRead } from "@fa/planner/mlb-desk";
import { BASEBALL_MONEY_KIND, MLB_MONEY_FILE, type MoneyInput, type MoneyPlan, type MoneyQuestion, buildMoneyPlan, parseMoneyFile } from "@fa/planner/mlb-money";
import { and, desc, eq, isNull } from "drizzle-orm";
import { repoFile } from "./env";
import { gwinnettMoneyOrCopy } from "./gwinnett-money";

export { BASEBALL_MONEY_KIND } from "@fa/planner/mlb-money";

type Read = (path: string) => string;
const readRepo: Read = (path) => readFileSync(repoFile(path), "utf8");
const TZ = "America/Los_Angeles";
const pacificDay = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: TZ });
/** The plan's inputs: its season and the questions for the commissioner. */
const PLAN_FILE = "leagues/baseball/money-plan.json";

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

/** Everything the plan reads. Throws when the model's plan file is missing or malformed: there is nothing to build on. */
export async function gatherMoney(db: Db, now: Date, read: Read = readRepo, warn: (m: string, d?: Record<string, unknown>) => void = () => undefined): Promise<MoneyInput> {
  let season = 2027;
  let questions: MoneyQuestion[] | undefined;
  try {
    const plan = JSON.parse(read(PLAN_FILE)) as { season?: number; questions?: MoneyQuestion[] };
    season = plan.season ?? season;
    questions = plan.questions;
  } catch (e) {
    warn(`money: ${PLAN_FILE} not read`, { error: (e as Error).message });
  }
  const file = parseMoneyFile(JSON.parse(read(MLB_MONEY_FILE(season))));
  // Kyle's ceiling in force (audit H-14: offseason-2027.json, the file every job reads it from), so a change to it
  // reaches this plan the next morning without a rerun of the model; the model's copy stands in when it can't be read.
  const inForce = gwinnettMoneyOrCopy(season, read, warn);
  if (inForce) {
    const copy = file.ceiling[String(season)];
    if (copy !== undefined && copy !== inForce.ceiling) warn(`money: the model's ${season} ceiling ($${(copy / 1e6).toFixed(1)}M) differs from the one in force ($${(inForce.ceiling / 1e6).toFixed(1)}M); the one in force is used`);
    file.ceiling[String(season)] = inForce.ceiling;
  }
  const [desk] = await newest<BaseballDeskRead>(db, BASEBALL_DESK_READ_KIND);
  if (!desk?.payload.myTeam) warn("money: no read of Gwinnett's roster stored; the plan's own sums stand in");
  // Yesterday's (or older): never today's own, so a rerun the same day still compares with the day before.
  const previous = (await newest<MoneyPlan>(db, BASEBALL_MONEY_KIND, 3)).find((r) => r.periodKey !== pacificDay(now))?.payload;
  return {
    now,
    file,
    ...(desk?.payload.myTeam ? { desk: desk.payload } : {}),
    ...(questions?.length ? { questions } : {}),
    ...(previous ? { previous } : {}),
  };
}

export interface RunMoneyDeps {
  now: Date;
  notify: (p: { title: string; body: string; noticeId: string }) => Promise<void>;
  read?: Read;
  warn?: (m: string, d?: Record<string, unknown>) => void;
  /** Build again even when today's plan is saved (a request by hand). */
  force?: boolean;
}

/** One morning's money plan: built, saved, pushed when something matters. */
export async function runBaseballMoney(db: Db, deps: RunMoneyDeps): Promise<{ note: string; plan?: MoneyPlan; pushed: boolean }> {
  const day = pacificDay(deps.now);
  const [today] = await newest<unknown>(db, BASEBALL_MONEY_KIND);
  if (!deps.force && today?.periodKey === day) return { note: `already built today (${day})`, pushed: false };
  const plan = buildMoneyPlan(await gatherMoney(db, deps.now, deps.read, deps.warn));
  await saveSnapshot(db, { source: "worker", kind: BASEBALL_MONEY_KIND, periodKey: day, fetchedAt: deps.now, payload: plan });
  let pushed = false;
  let pushNote = "";
  if (plan.push) {
    try {
      await deps.notify({ ...plan.push, noticeId: `baseball-money-${day}` });
      pushed = true;
    } catch (e) {
      pushNote = `; the push failed (${(e as Error).message})`;
    }
  }
  const due = plan.releases.filter((r) => r.status === "due").length;
  const note = `${plan.seasons.map((x) => `${x.season} $${(x.planned / 1e6).toFixed(1)}M`).join(", ")} with the plan (payroll from ${plan.payrollFrom}); ${due} release${due === 1 ? "" : "s"} due, ${plan.extensions.length} extension${plan.extensions.length === 1 ? "" : "s"}${pushed ? ", pushed" : ""}${pushNote}`;
  return { note, plan, pushed };
}
