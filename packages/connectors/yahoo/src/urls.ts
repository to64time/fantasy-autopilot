/**
 * Yahoo Fantasy Football page addresses for one league and team. Only the pages the connector
 * reads or posts to; every one of them sits behind Kyle's login.
 */
export interface YahooLeagueRef {
  /** Yahoo's league id, "751011" for ATMFL2013. */
  leagueId: string;
  /** Our team number within the league, 6 for HypeSeason. */
  team: number;
}

export const YAHOO_FOOTBALL = "https://football.fantasysports.yahoo.com";

export function leagueUrl(ref: Pick<YahooLeagueRef, "leagueId">): string {
  return `${YAHOO_FOOTBALL}/f1/${ref.leagueId}`;
}

/** A team's roster page for a week. This is also the page that carries the roster edit form. */
export function teamPageUrl(ref: Pick<YahooLeagueRef, "leagueId">, team: number, week?: number): string {
  return `${leagueUrl(ref)}/${team}${week !== undefined ? `?week=${week}` : ""}`;
}

/** Where the roster edit form posts (ATMFL's README: `/f1/<league>/<team>/editroster`). */
export function editRosterUrl(ref: YahooLeagueRef): string {
  return `${leagueUrl(ref)}/${ref.team}/editroster`;
}

/** Resolve a form action (absolute, root-relative or relative) against the page it came from. */
export function resolveUrl(pageUrl: string, action: string | undefined): string {
  if (!action) return pageUrl;
  return new URL(action, pageUrl).toString();
}
