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

/** Resolve a form action (absolute, root-relative or relative) against the page it came from. */
export function resolveUrl(pageUrl: string, action: string | undefined): string {
  if (!action) return pageUrl;
  return new URL(action, pageUrl).toString();
}

/** The pages a save may post to, under Kyle's own team's address (audit Dec 22 2026, S-04). */
export type YahooPostPage = "editroster" | "addplayer" | "dropplayer";

/**
 * Why a save may not post to this address, or undefined when it may (audit Dec 22 2026, S-04): only Yahoo Fantasy
 * Football's own host and `/f1/<league>/<my team>/<page>` for the page the save expects (the roster form, the add or the
 * drop confirmation; every one seen on a real page: `team-6-w13.html`, `add-w13.html`, `drop-w13.html`). A form that names
 * any other address (another team's, a commissioner's page) is refused with nothing posted, as the FODS write gate does.
 */
export function yahooPostRefusal(ref: YahooLeagueRef, postUrl: string, pages: readonly YahooPostPage[]): string | undefined {
  let u: URL;
  try {
    u = new URL(postUrl);
  } catch {
    return `not an address: ${postUrl}`;
  }
  if (u.origin !== YAHOO_FOOTBALL) return `${u.origin} is not Yahoo Fantasy Football`;
  const path = u.pathname.replace(/\/+$/, "");
  if (pages.some((p) => path === `/f1/${ref.leagueId}/${ref.team}/${p}`)) return undefined;
  return `${u.pathname} is not team ${ref.team}'s ${pages.join(" or ")} page in league ${ref.leagueId}`;
}

/**
 * Transactions. Verified on real pages: the team's "Drop Player" action links to `/f1/<league>/<team>/dropplayer`
 * (the Week 5 team page), the available-players list is `/f1/<league>/players?status=A&pos=<POS>`
 * (`players-w06.html`), and the add and drop confirmation forms post to `/f1/<league>/<team>/addplayer` and
 * `.../dropplayer` (`add-w13.html`, `drop-w13.html`, saved Dec 6 2026). The connector prefers the add link the
 * players page itself carries over `addPlayerUrl`.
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
