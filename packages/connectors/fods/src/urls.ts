/** FODS addresses (docs/fods-survey.md). Site-relative, so one browser implementation serves every origin form. */
import { FODS_ORIGIN } from "./browser";

/** The Hawks' team uuid on FODS (from the cap-table link, docs/fods-survey.md). */
export const HAWKS_TEAM_ID = "11111111-1111-1111-1111-aaaaaaaa0011";

export function lineupUrl(ref: { teamId?: string; date?: string } = {}): string {
  const u = new URL("/nba/lineup", FODS_ORIGIN);
  if (ref.teamId) u.searchParams.set("team", ref.teamId);
  if (ref.date) u.searchParams.set("date", ref.date);
  return u.toString();
}

export const LINEUP_SUBMIT_URL = `${FODS_ORIGIN}/nba/lineup/submit`;
export const TONIGHT_GAMES_URL = `${FODS_ORIGIN}/nba/home/tonight-games`;
export const MY_TEAM_URL = `${FODS_ORIGIN}/nba/my-team`;
/** Every pick in the league with its owner, tags and the terms FODS generated (protections, swaps, freezes). */
export const PICK_LEDGER_URL = `${FODS_ORIGIN}/nba/pick-ledger`;
export function playerUrl(playerId: string): string {
  return `${FODS_ORIGIN}/nba/player/${playerId}`;
}
/** Every franchise with its salaries (unverified page: no capture yet). */
export const ROSTERS_URL = `${FODS_ORIGIN}/nba/league/rosters`;
export function capTableUrl(teamId: string): string {
  return `${FODS_ORIGIN}/nba/team/${teamId}/cap-table`;
}
