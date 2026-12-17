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
  /** When that import was saved; the carried teams are no newer than this. */
  fetchedAt?: Date;
  payload: { rosters: Record<string, P[]>; [key: string]: unknown };
}

/** A full import: every team of the league (`teams`, from leagues.json's team names; more than one when unknown). */
export function isFullImport(payload: { rosters?: Record<string, unknown> } | undefined, teams: number | undefined): boolean {
  const n = Object.keys(payload?.rosters ?? {}).length;
  return teams !== undefined && teams > 0 ? n >= teams : n > 1;
}

/**
 * Why `pnpm roster:import` may not save what it parsed (audit BUG-184); undefined when it may. The worker reads the
 * newest roster-import snapshot as the whole league, with a fresh `fetchedAt` that passes its staleness guard, so a file
 * with no parsable line (saved as `{ rosters: {} }` under `2026-wundefined`), a truncated scrape (fewer teams than the
 * league's), teams on different weeks, or a week that is not an NFL regular-season week (`--week abc`: `2026-wNaN`)
 * would stand in for the league. `teams` is the number of teams parsed; `weeks` each team's week (a scrape) or the
 * `--week` given (a paste); `leagueTeams` the league's team count (leagues.json's team names; more than one when
 * unknown, as `isFullImport` reads it). A paste holds one team by design (merged into the latest full import afterwards).
 */
export function rosterImportRefusal(input: { teams: number; weeks: ReadonlyArray<number | undefined>; leagueTeams: number | undefined; pasted?: boolean }): string | undefined {
  const { teams, leagueTeams } = input;
  if (teams === 0) return "no team was parsed (every line skipped, or an empty file): nothing to save";
  if (!input.pasted) {
    if (leagueTeams !== undefined && leagueTeams > 0 && teams < leagueTeams) return `${teams} of the league's ${leagueTeams} teams were parsed: a truncated scrape would stand in for the whole league`;
    if ((leagueTeams === undefined || leagueTeams <= 0) && teams < 2) return "one team was parsed: a full import holds every team of the league (paste one team with --paste, which merges it into the latest full import)";
  }
  const distinct = [...new Set(input.weeks.map(String))];
  if (distinct.length > 1) return `the teams' weeks differ (${distinct.join(", ")}): one import is one week`;
  const week = input.weeks[0];
  if (week === undefined || !Number.isInteger(week) || week < 1 || week > 18) return `week ${week} is not a regular-season week (a whole number from 1 to 18)`;
  return undefined;
}

/** The newest full import among `rows` (newest first), or undefined. */
export function latestFullImport<P>(rows: ReadonlyArray<RosterImportRow<P>>, teams: number | undefined): RosterImportRow<P> | undefined {
  return rows.find((r) => isFullImport(r.payload, teams));
}

/**
 * The pasted team on top of the latest full import: every other team's roster, the standings and the trade offers come
 * from it (`mergedFrom` names it, `pasted` the team replaced, `carriedTeams` the teams carried over, `carriedPeriodKey`
 * their own week and `oldestReadAt` when they were read). A refusal (no full import, or one from another season)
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
  // The other teams are that import's, not this week's read (audit H-27): they are named with the week and time they
  // were read, in the keys the executor's own one-team read uses (`carriedTeams`, `oldestReadAt`), so a reader of the
  // snapshot does not take them for rosters read at the paste.
  const carriedTeams = Object.keys(base.payload.rosters).filter((t) => t !== team).sort((a, b) => Number(a) - Number(b));
  const oldest = typeof base.payload.oldestReadAt === "string" ? base.payload.oldestReadAt : base.fetchedAt?.toISOString();
  const payload = {
    ...rest,
    rosters: { ...base.payload.rosters, [team]: players },
    ...(Object.keys(unresolved).length ? { unresolved } : {}),
    mergedFrom: base.id,
    pasted: team,
    carriedTeams,
    ...(base.periodKey ? { carriedPeriodKey: base.periodKey } : {}),
    ...(oldest ? { oldestReadAt: oldest } : {}),
  };
  return { payload, note: `team ${team} pasted onto the full import ${base.id} (${base.periodKey ?? "no period"}): ${Object.keys(payload.rosters).length} teams, the other rosters, standings and offers as of that import` };
}
