/**
 * `pnpm db:seed`'s checks on its inputs (tools/db-seed.ts; the Set up database workflow runs it).
 *   - The season whose crosswalk resolves the preferences' player names (audit BUG-226): `SEASON` read as `Number(…)`
 *     made an empty value season 0.
 */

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
