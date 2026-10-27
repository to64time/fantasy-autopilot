/**
 * The ramp-up ladder as it applies right now. `leagues.settings.automation` holds the level per move type; a league may
 * also carry `automationAfterFirstSave`, levels that take over once the platform has confirmed the league's first
 * lineup save made by an executor (Kyle, Oct 27 2026: HypeSeason lineups go to `auto` and pickups behind Approve once a
 * lineup saved on Yahoo reads `confirmed`). Nothing is written when that happens: every reader (the alerts, the
 * executors, the site) derives it from the ledger, so only a confirmed save opens it, and taking the block out of
 * `leagues/leagues.json` (then Set up database) closes it again.
 */
import { and, asc, eq } from "drizzle-orm";
import type { Db } from "./client";
import { type LeagueSettings, actionEvents, actions, leagues } from "./schema";

export type AutomationMap = NonNullable<LeagueSettings["automation"]>;

/**
 * The league's first lineup saved by an executor and confirmed from the platform's re-read (`submitted` → `confirmed`;
 * a lineup Kyle made by hand and an import later matched does not count). Undefined while there is none.
 */
export async function firstLineupSave(db: Db, leagueId: string): Promise<{ actionId: string; at: Date } | undefined> {
  const [row] = await db
    .select({ actionId: actionEvents.actionId, at: actionEvents.at })
    .from(actionEvents)
    .innerJoin(actions, eq(actions.id, actionEvents.actionId))
    .where(and(eq(actions.leagueId, leagueId), eq(actions.type, "set_lineup"), eq(actions.status, "confirmed"), eq(actionEvents.fromStatus, "submitted"), eq(actionEvents.toStatus, "confirmed")))
    .orderBy(asc(actionEvents.at))
    .limit(1);
  return row;
}

/** The levels in force: the stored ladder, with the after-first-save levels on top once that save exists. */
export function effectiveAutomation(settings: LeagueSettings, firstSaveConfirmed: boolean): AutomationMap {
  return { ...settings.automation, ...(firstSaveConfirmed ? settings.automationAfterFirstSave : undefined) };
}

/**
 * The league's settings with `automation` replaced by the levels in force, which is what the alerts and the executors
 * read. `settings` saves a read when the caller has the row already. The ledger is only asked when the league has an
 * after-first-save block.
 */
export async function settingsInForce(db: Db, leagueId: string, settings?: LeagueSettings): Promise<{ settings: LeagueSettings; firstSave?: { actionId: string; at: Date } }> {
  let s = settings;
  if (!s) {
    const [row] = await db.select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, leagueId));
    s = (row?.settings ?? {}) as LeagueSettings;
  }
  if (!Object.keys(s.automationAfterFirstSave ?? {}).length) return { settings: s };
  const firstSave = await firstLineupSave(db, leagueId);
  return { settings: { ...s, automation: effectiveAutomation(s, !!firstSave) }, firstSave };
}
