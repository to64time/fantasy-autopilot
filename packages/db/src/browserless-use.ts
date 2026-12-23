/**
 * A meter for Browserless (audit R-05, Dec 22 2026). The free plan is 1,000 units a month (a unit is each started 30
 * seconds of one connection) and nothing counted them: the only figure was Browserless's own dashboard, and the first
 * sign of running out was every Hawks lineup save failing until the 1st. Each connection the jobs open is recorded
 * when it closes (`apps/worker/src/lib/browserless.ts`, the one place that connects), summed here by calendar month
 * (UTC), shown on the site's System page, and told once at 70% and once at 90% by the dispatcher.
 *
 * It is an estimate: a connection whose job died before closing is not counted, and Browserless's own month may not
 * start on the 1st. Its dashboard stays the truth; compare the two when the first warning comes.
 */
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "./client";
import { snapshots } from "./schema";

export const BROWSERLESS_USE_KIND = "browserless-use";
export const BROWSERLESS_BUDGET_KIND = "browserless-budget";
export const BROWSERLESS_MONTHLY_UNITS = 1000;
export const BROWSERLESS_WARN_AT = [70, 90] as const;

/** Each started 30 seconds of a connection is a unit. */
export const browserlessUnits = (seconds: number): number => Math.max(1, Math.ceil(seconds / 30));
const month = (d: Date) => d.toISOString().slice(0, 7);

export interface BrowserlessUse {
  /** The site the connection was for: fantrax, fods, yahoo, espn, mlb. */
  label: string;
  startedAt: Date;
  seconds: number;
}

/** One closed connection. */
export async function recordBrowserlessUse(db: Db, use: BrowserlessUse): Promise<void> {
  const payload = { label: use.label, seconds: Math.round(use.seconds), units: browserlessUnits(use.seconds) };
  await db.insert(snapshots).values({ id: randomUUID(), leagueId: null, source: "worker:browserless", kind: BROWSERLESS_USE_KIND, periodKey: month(use.startedAt), fetchedAt: use.startedAt, sha256: "-", payload });
}

export interface BrowserlessMonth {
  month: string;
  units: number;
  connections: number;
  byLabel: Array<{ label: string; units: number; connections: number }>;
  cap: number;
  percent: number;
  /** The highest warning level reached (70 or 90), or 0. */
  level: 0 | (typeof BROWSERLESS_WARN_AT)[number];
}

export function browserlessLevel(units: number, cap: number = BROWSERLESS_MONTHLY_UNITS): BrowserlessMonth["level"] {
  const percent = (units / cap) * 100;
  return [...BROWSERLESS_WARN_AT].reverse().find((l) => percent >= l) ?? 0;
}

/** The calendar month's use so far (UTC), by site. */
export async function browserlessMonth(db: Db, now: Date, cap: number = BROWSERLESS_MONTHLY_UNITS): Promise<BrowserlessMonth> {
  const rows = await db
    .select({ label: sql<string>`${snapshots.payload}->>'label'`, units: sql<number>`coalesce(sum((${snapshots.payload}->>'units')::int), 0)::int`, connections: sql<number>`count(*)::int` })
    .from(snapshots)
    .where(and(eq(snapshots.kind, BROWSERLESS_USE_KIND), eq(snapshots.periodKey, month(now))))
    .groupBy(sql`${snapshots.payload}->>'label'`);
  const byLabel = rows.map((r) => ({ label: r.label ?? "other", units: Number(r.units), connections: Number(r.connections) })).sort((a, b) => b.units - a.units);
  const units = byLabel.reduce((n, r) => n + r.units, 0);
  return { month: month(now), units, connections: byLabel.reduce((n, r) => n + r.connections, 0), byLabel, cap, percent: Math.round((units / cap) * 100), level: browserlessLevel(units, cap) };
}

/** The warning for a level, worded once here: the exception's message names the month and the level, so each is told once. */
export function browserlessWarning(m: BrowserlessMonth): { title: string; message: string; body: string } | undefined {
  if (!m.level) return undefined;
  const top = m.byLabel.slice(0, 3).map((r) => `${r.label} ${r.units}`).join(", ");
  return {
    title: `Browserless: ${m.level}% of the month's units used`,
    message: `Browserless: ${m.level}% of ${m.month}'s ${m.cap.toLocaleString("en-US")} free units used, by the jobs' own count.`,
    body: `The jobs have used about ${m.units.toLocaleString("en-US")} of ${m.cap.toLocaleString("en-US")} Browserless units in ${m.month} (${m.connections} connections${top ? `; most: ${top}` : ""}). When they run out, every Fantrax lineup save, FODS read and send, and the Yahoo cloud browser stops until the month resets. ${m.level >= 90 ? "At this rate they run out before then: set the Hawks' lineups yourself if saves start failing, or tell a chat which reads to turn off." : "Nothing to do yet; the next warning is at 90%."} Browserless's own dashboard has the exact figure.`,
  };
}
