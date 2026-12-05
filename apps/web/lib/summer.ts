/**
 * Summer 2027 on the Cap tab (Kyle's build F, Dec 5 2026; docs/OFFSEASON-PLANNER.md → Summer 2027): the worker's nightly
 * `hawks-summer` grades, Kyle's Keep / Renounce switches from the league's settings, and the offseason plan, put in order
 * by `@fa/planner` `summerPlan` on each view (a switch moves the room at once). Pure but for `holdChoicesFor`.
 */
import { type Db, type DpeRecord, holdChoicesOf, leagues } from "@fa/db";
import { type SummerPlan, summerPlan } from "@fa/planner/nba-summer-plan";
import type { HoldChoice, SummerUses } from "@fa/planner/nba-summer";
import type { Cap } from "@fa/rules";
import { eq } from "drizzle-orm";
import type { HawksOffseasonSnapshot } from "./offseason";

export interface HawksSummerSnapshot extends SummerUses {
  date: string;
  generatedAt: string;
  holdChoices: Record<string, HoldChoice>;
}

/** Kyle's switches for a league (`leagues.settings.holdChoices`). */
export async function holdChoicesFor(database: Db, leagueId: string): Promise<Record<string, HoldChoice>> {
  const [row] = await database.select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, leagueId));
  return holdChoicesOf(row?.settings);
}

/** The summer in order; undefined without a plan. `stale`: switches changed since the grades were made. */
export function summerView(i: { plan: HawksOffseasonSnapshot | undefined; uses: HawksSummerSnapshot | undefined; cap: Cap | undefined; choices: Record<string, HoldChoice>; exceptions?: { mle?: number; bae?: number; baeUsed?: boolean } }): { plan: SummerPlan; stale: boolean } | undefined {
  if (!i.plan || !i.cap) return undefined;
  const plan = summerPlan({ plan: i.plan, cap: i.cap, choices: i.choices, ...(i.uses ? { uses: i.uses } : {}), ...(i.exceptions ? { exceptions: i.exceptions } : {}) });
  const graded = i.uses?.holdChoices ?? {};
  const keys = new Set([...Object.keys(graded), ...Object.keys(i.choices)]);
  const stale = !!i.uses && [...keys].some((k) => graded[k] !== i.choices[k]);
  return { plan, stale };
}

/** Kyle's DPE lines for a league and season (`leagues.settings.dpes`; Kyle, Dec 5 2026: "Flag + use once approved"). */
export async function dpesFor(database: Db, leagueId: string, season: string | undefined): Promise<DpeRecord[]> {
  const [row] = await database.select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, leagueId));
  return (row?.settings?.dpes ?? []).filter((x) => !season || x.season === season);
}
