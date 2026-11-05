/**
 * `pnpm roster:import --paste` reads one team's Yahoo page, but the worker takes the newest roster-import snapshot as
 * the whole league (apps/worker/src/lib/context.ts `latestRosterImport`). Saved alone, a one-team import made every other
 * team's player look free, left no opponent and lost the standings and offers until the next full import (audit
 * BUG-034). So the pasted team is merged into the latest full import, its standings and trade offers carried over, and
 * without a full import nothing is saved.
 */

/** A roster-import snapshot as the tool reads it back: the payload's rosters by team number, and whatever else it carries. */
export interface RosterImportRow<P> {
  id: string;
  periodKey: string | null;
  payload: { rosters: Record<string, P[]>; [key: string]: unknown };
}

/** A full import: every team of the league (`teams`, from leagues.json's team names; more than one when unknown). */
export function isFullImport(payload: { rosters?: Record<string, unknown> } | undefined, teams: number | undefined): boolean {
  const n = Object.keys(payload?.rosters ?? {}).length;
  return teams !== undefined && teams > 0 ? n >= teams : n > 1;
}

/** The newest full import among `rows` (newest first), or undefined. */
export function latestFullImport<P>(rows: ReadonlyArray<RosterImportRow<P>>, teams: number | undefined): RosterImportRow<P> | undefined {
  return rows.find((r) => isFullImport(r.payload, teams));
}

/**
 * The pasted team on top of the latest full import: every other team's roster, the standings and the trade offers come
 * from it (`mergedFrom` names it, `pasted` the team replaced). A refusal (no full import, or one from another season)
 * says why; the tool then saves nothing.
 */
export function mergePastedTeam<P>(base: RosterImportRow<P> | undefined, team: string, players: P[], opts: { season: number; teams: number | undefined }): { payload: Record<string, unknown> & { rosters: Record<string, P[]> }; note: string } | { refusal: string } {
  if (!base || !isFullImport(base.payload, opts.teams)) {
    return { refusal: `no full roster import to merge team ${team} into: a pasted page holds one team, and the worker reads the newest import as the whole league. Run the full import first (the scrape, or the executor's read), then paste again.` };
  }
  const baseSeason = Number((base.periodKey ?? "").slice(0, 4));
  if (baseSeason && baseSeason !== opts.season) return { refusal: `the latest full roster import (${base.id}, ${base.periodKey}) is from another season than ${opts.season}; run a full import first` };
  // The base's unresolved rows for the pasted team are that read's, not the paste's (a paste is saved only when every
  // row resolved): they go, the other teams' stay.
  const { [team]: _stale, ...unresolved } = (base.payload.unresolved ?? {}) as Record<string, unknown>;
  const { unresolved: _base, ...rest } = base.payload;
  const payload = { ...rest, rosters: { ...base.payload.rosters, [team]: players }, ...(Object.keys(unresolved).length ? { unresolved } : {}), mergedFrom: base.id, pasted: team };
  return { payload, note: `team ${team} pasted onto the full import ${base.id} (${base.periodKey ?? "no period"}): ${Object.keys(payload.rosters).length} teams, the other rosters, standings and offers as of that import` };
}
