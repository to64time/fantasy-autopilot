/**
 * `pnpm db:seed`'s checks on its inputs (tools/db-seed.ts; the Set up database workflow runs it).
 *   - The season whose crosswalk resolves the preferences' player names (audit BUG-226): `SEASON` read as `Number(…)`
 *     made an empty value season 0.
 *   - Every league checked before the first write (audit BUG-228): the tool checked each league inside its write loop,
 *     so a name that did not resolve in the second league threw "nothing written" after the migrations, the first
 *     league's rows, registry, ladder and preferences and the second league's rows had been written.
 */
import { ACTION_TYPES, AUTOMATION_LEVELS } from "@fa/core";
import { type LeaguePreferences, type LeagueSettings, type RegistryFileEntry, type ResolvedPreferences, parseRegistry, resolvePreferences } from "@fa/db";

/**
 * The crosswalk's season: `SEASON` when set; 2026 when it is unset or empty (the committed crosswalk's season, and the
 * SEASON docs/SETUP.md sets on Trigger.dev; Set up database sets none), never season 0 (audit BUG-226). Anything else
 * but a season year throws before the tool writes anything.
 */
export const SEED_DEFAULT_SEASON = 2026;

export function seedSeason(raw: string | undefined): number {
  const value = raw?.trim();
  if (!value) return SEED_DEFAULT_SEASON;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 2000 || n > 2100) throw new Error(`SEASON is "${value}": expected a season year such as ${SEED_DEFAULT_SEASON}, or unset (nothing written)`);
  return n;
}

export type SeedLeague = RegistryFileEntry & {
  id: string;
  sport?: "nfl" | "nba";
  preferences?: LeaguePreferences;
  automation?: LeagueSettings["automation"];
  automationAfterFirstSave?: LeagueSettings["automationAfterFirstSave"];
};

/** An automation block's problems, as `applyAutomation` would throw them (an unknown action type or level). */
function levelProblems(block: string, levels: Record<string, unknown> | undefined): string[] {
  return Object.entries(levels ?? {}).flatMap(([type, level]) =>
    !(ACTION_TYPES as readonly string[]).includes(type) ? [`${block}: unknown action type "${type}"`] : !(AUTOMATION_LEVELS as readonly string[]).includes(level as string) ? [`${block}: unknown level "${level}" for ${type}`] : [],
  );
}

/**
 * Every league checked before the tool opens the database (audit BUG-228): its registry entry (`parseRegistry`), its
 * automation blocks and, for an NFL league, its preferences resolved against the crosswalk (`lookup` / `byId`, as
 * `resolvePreferences` takes them; NBA preferences resolve against an NBA crosswalk later, as the tool does).
 * `problems` lists every league's (a registry value out of range, an unknown level, a protected or injury-override name
 * that resolves to no single player, a malformed override): when it is not empty the tool writes nothing, so its message
 * can say so. `preferences` holds each NFL league's resolved preferences for the write.
 */
export function checkSeedLeagues(
  leagues: readonly SeedLeague[],
  lookup: Parameters<typeof resolvePreferences>[1],
  byId?: Parameters<typeof resolvePreferences>[2],
): { preferences: Map<string, ResolvedPreferences>; problems: string[] } {
  const preferences = new Map<string, ResolvedPreferences>();
  const problems: string[] = [];
  for (const l of leagues) {
    try {
      parseRegistry(l, l.id);
    } catch (e) {
      problems.push(`${l.id}: ${(e as Error).message}`);
    }
    if (l.automation) {
      problems.push(...levelProblems("automation", l.automation).map((p) => `${l.id}: ${p}`));
      problems.push(...levelProblems("automationAfterFirstSave", l.automationAfterFirstSave ?? undefined).map((p) => `${l.id}: ${p}`));
    }
    if (!l.preferences || (l.sport ?? "nfl") !== "nfl") continue;
    let r: ResolvedPreferences;
    try {
      r = resolvePreferences(l.preferences, lookup, byId);
    } catch (e) {
      problems.push(`${l.id}: ${(e as Error).message}`);
      continue;
    }
    if (r.unresolved.length) problems.push(`${l.id}: protected players not found in the crosswalk: ${JSON.stringify(r.unresolved)}`);
    if (r.unresolvedOverrides.length) problems.push(`${l.id}: injury-override players not found in the crosswalk: ${JSON.stringify(r.unresolvedOverrides)}`);
    if (!r.unresolved.length && !r.unresolvedOverrides.length) preferences.set(l.id, r);
  }
  return { preferences, problems };
}
