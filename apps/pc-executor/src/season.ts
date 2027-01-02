/**
 * Which season and which Yahoo league the PC executor works on (audit BUG-041 of Dec 27 2026: `--season` defaulted to
 * `SEASON ?? "2026"` and the league to `YAHOO_LEAGUE_ID ?? "751011"`, so after an Unpause in a new season the loop
 * re-imported the finished league, or never re-imported, and saved to the old league id). The season is the date's,
 * as the worker's (`@fa/core` `nflSeasonAt`), unless SEASON or `--season` says otherwise; the league id is the league
 * row's (Set up database writes leagues.json's `platformLeagueId`); the season's crosswalk must be there before a pass.
 */
import { existsSync } from "node:fs";
import { nflSeasonAt } from "@fa/core";
import { SetupError } from "./loop";

const CHECKLIST = "docs/RULES-IN-DETAIL.md → New NFL season checklist";

/** The default `--season`: SEASON when set and not empty, else the date's NFL season. */
export function defaultSeason(envSeason: string | undefined, now: Date): string {
  const v = envSeason?.trim();
  return v ? v : String(nflSeasonAt(now));
}

/** A line to print when the season planned is not the date's (a SEASON or `--season` left at last year's). */
export function seasonNote(season: number, now: Date): string | undefined {
  const dated = nflSeasonAt(now);
  return season === dated ? undefined : `Working on the ${season} season, but by the date it is the ${dated} season: SEASON (or --season) is set to ${season}.`;
}

/**
 * Yahoo's league id: the league row's, else leagues.json's (`login` reads it before the database), else YAHOO_LEAGUE_ID.
 * None of them: a SetupError, never last season's id.
 */
export function yahooLeagueId(leagueId: string, from: { row?: string | null; file?: string; env?: string }): string {
  const id = from.row?.trim() || from.file?.trim() || from.env?.trim();
  if (!id) throw new SetupError(`league ${leagueId} has no Yahoo league id: put platformLeagueId in leagues/leagues.json and run Set up database (${CHECKLIST})`);
  return id;
}

/**
 * Whether a pass can run on this season's crosswalk: "ok" when the file is there; "idle" when it is not and the league
 * is paused as a whole (the offseason: nothing is read or saved, so there is nothing to refuse yet); otherwise a
 * SetupError that stops the loop and names the command that builds it.
 */
export function crosswalkGate(season: number, path: string, leaguePaused: boolean, exists: (p: string) => boolean = existsSync): "ok" | "idle" {
  if (exists(path)) return "ok";
  if (leaguePaused) return "idle";
  throw new SetupError(`no player crosswalk for the ${season} season (${path}): build it with \`pnpm crosswalk:build\` before the executor runs (${CHECKLIST})`);
}
