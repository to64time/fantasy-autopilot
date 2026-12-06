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

/**
 * Transactions. Verified on the real Week 5 team page: the team's "Drop Player" action links to
 * `/f1/<league>/<team>/dropplayer`. UNVERIFIED (Yahoo's long-standing addresses; a saved page will
 * confirm or correct them, see docs/YAHOO-CONNECTOR.md): the available-players list at
 * `/f1/<league>/players?status=A&pos=<POS>` and the add confirmation at
 * `/f1/<league>/<team>/addplayer?apid=<yahooId>[&dpid=<yahooId>]`. The connector prefers the add link
 * the players page itself carries over `addPlayerUrl`.
 */
export type PlayerListStatus = "A" | "FA" | "W";

/**
 * `count`: where the page starts in the list. Yahoo shows 25 players a page; its "Next 25" link on the real players page
 * (`fixtures/hypeseason/yahoo/players-w06.html`) carries `count=25`. Left out for the first page.
 */
export function playersUrl(ref: Pick<YahooLeagueRef, "leagueId">, opts: { status?: PlayerListStatus; pos?: string; week?: number; count?: number } = {}): string {
  const q = new URLSearchParams();
  q.set("status", opts.status ?? "A");
  if (opts.pos) q.set("pos", opts.pos === "DEF" ? "DEF" : opts.pos);
  if (opts.week !== undefined) q.set("stat1", `S_PW_${opts.week}`);
  if (opts.count) q.set("count", String(opts.count));
  return `${leagueUrl(ref)}/players?${q.toString()}`;
}

export function addPlayerUrl(ref: YahooLeagueRef, apid: string, dpid?: string): string {
  return `${leagueUrl(ref)}/${ref.team}/addplayer?apid=${encodeURIComponent(apid)}${dpid ? `&dpid=${encodeURIComponent(dpid)}` : ""}`;
}

export function dropPlayerUrl(ref: YahooLeagueRef, dpid?: string): string {
  return `${leagueUrl(ref)}/${ref.team}/dropplayer${dpid ? `?dpid=${encodeURIComponent(dpid)}` : ""}`;
}

/**
 * Trades. The propose link, as another team's page shows it (seen Dec 6 2026, after the trade deadline, so the form itself
 * is still uncaptured): `/f1/<league>/<team>/proposetrade?stage=1&mid2=<otherTeam>` (the page adds `tpids2[]=<id>` for
 * the player it was opened from; the connector ticks players on the form instead). Pending offers are
 * assumed to show on the team page with a review link the connector follows (`parseTradeOffers`); no
 * review address is guessed, so an offer without a link on the page cannot be answered by the system.
 */
export function proposeTradeUrl(ref: YahooLeagueRef, otherTeam: number): string {
  return `${leagueUrl(ref)}/${ref.team}/proposetrade?stage=1&mid2=${otherTeam}`;
}
