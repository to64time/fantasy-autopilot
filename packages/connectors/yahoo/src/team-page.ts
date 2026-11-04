/**
 * Parse a Yahoo "My Team" page (the HTML of /f1/<league>/<team>?week=N) into roster rows.
 *
 * The selectors are the ones ATMFL's scripts/yahoo_scrape.js has used on live pages since Week 1:
 *   - every roster table has an id starting with "statTable" (offense, kickers, defense);
 *   - the last header row names the columns ("Fan Pts", "Proj Pts"), some spanning several cells;
 *   - a player row links to /nfl/players/<yahooId>, a defense row to /nfl/teams/...;
 *   - the injury tag sits in an element with class ysf-player-status or F-injury;
 *   - on a bye, "Bye" lands in the Fan Pts column and "% rostered" in Proj Pts.
 * Verified on Kyle's real Week 5 page (fixtures/hypeseason/yahoo/team-6-w05.html):
 *   - the slot control is a <select name="<yahooId>"> (defenses: Yahoo's team id) in the "Edit" cell;
 *     once the game has started the row carries <input type="hidden" name=...> instead: that is a lock;
 *   - the opponent and kickoff ("Sun 1:25 pm vs Det", "Final W 24-16 @ Dal") sit in .ysf-game-status.
 * Anything this parser cannot read is reported in `skipped`, never guessed.
 */
import { HTMLElement, parse } from "node-html-parser";

export interface YahooRosterRow {
  /** Yahoo's slot label: QB, RB, WR, TE, W/T, W/R, K, DEF, BN, IR, IR+. */
  slot: string;
  /** "30977" for a player, "DEF:Eagles" for a defense (the same key the ATMFL scrape uses). */
  key: string;
  /**
   * Yahoo's numeric id: the player's ("30977", the same as `key`), or for a defense Yahoo's team id ("100004" for the
   * Bengals on the real Week 5 page, from the name link's data-ys-playerid or the slot control's name). The add/drop
   * pages take this id as `dpid`; a defense's `key` stays "DEF:<name>" for matching (audit BUG-015).
   */
  yahooId?: string;
  name: string;
  /** Yahoo's team abbreviation as shown ("Buf", "LAR"), when the row shows one. */
  teamLabel?: string;
  /** Yahoo's position text ("QB", "WR,TE" for dual eligibility). */
  position?: string;
  status: string;
  /** Opponent abbreviation as Yahoo shows it ("Det"), from the game-status line. */
  opponent?: string;
  /** Yahoo's game line: "Sun 1:25 pm vs Det", "Final W 24-16 @ Dal", "Bye". */
  gameStatus?: string;
  /** True once Yahoo shows the game as final. */
  played: boolean;
  points?: number;
  projected?: number;
  bye: boolean;
  /** True when the row has no slot <select> any more (Yahoo swaps it for a hidden input once the game starts). */
  locked: boolean;
}

export interface TeamOverview {
  /** The team's record as the page header shows it ("2-2-0"). */
  record?: { wins: number; losses: number; ties: number };
  /** League rank ("4th Place" -> 4). */
  rank?: number;
  /** Season points for, when the header shows them. */
  pointsFor?: number;
  /** "Waiver Priority: 9th" -> 9. */
  waiverPriority?: number;
}

export interface TeamPage extends TeamOverview {
  rows: YahooRosterRow[];
  /** Rows that were in a roster table but could not be read. */
  skipped: string[];
  /** The week Yahoo shows, when the page says it. */
  week?: number;
  /** The team name Yahoo shows in the page title, when present. */
  teamName?: string;
  /** True when the page is a Yahoo login page instead of a team page. */
  loginRequired: boolean;
}

const POSITION_RE = /\b([A-Z][A-Za-z]{1,2})\s+-\s+((?:QB|RB|WR|TE|K|DEF|D\/ST)(?:,(?:QB|RB|WR|TE|K))*)\b/;

export function text(el: HTMLElement | null | undefined): string {
  return (el?.text ?? "").replace(/\s+/g, " ").trim();
}

/** Text with a space between child elements, so "<a>Name</a><span>Buf - QB</span>" reads "Name Buf - QB". */
export function spacedText(el: HTMLElement | null | undefined): string {
  if (!el) return "";
  const parts: string[] = [];
  const walk = (n: HTMLElement) => {
    for (const c of n.childNodes) {
      if (c instanceof HTMLElement) walk(c);
      else parts.push(c.text);
    }
  };
  walk(el);
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

/** The cell's text without its slot control, so an editable row still reads "QB", not "QB RB BN...". */
function cellTextWithoutControls(cell: HTMLElement): string {
  const clone = parse(cell.outerHTML);
  for (const s of clone.querySelectorAll("select, option, input")) s.remove();
  return text(clone);
}

function headerColumns(table: HTMLElement): string[] {
  const headRows = table.querySelectorAll("thead tr");
  const last = headRows[headRows.length - 1];
  if (!last) return [];
  const cols: string[] = [];
  for (const c of last.querySelectorAll("th, td")) {
    const span = Number(c.getAttribute("colspan") ?? "1") || 1;
    for (let k = 0; k < span; k++) cols.push(text(c));
  }
  return cols;
}

function num(raw: string): number | undefined {
  const s = raw.replace(/[–—-]/g, "").trim();
  if (!s) return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
}

export function isLoginPage(html: string): boolean {
  const lower = html.toLowerCase();
  if (lower.includes("statTable".toLowerCase())) return false;
  return lower.includes("login.yahoo.com") || /name="(username|passwd)"/.test(lower);
}

/**
 * The classic team card in the server HTML (real Week 5 page): `<span class="Fw-b Fz-xxl">2-2-0</span>` over
 * `<em>4<sup>th</sup> Place</em>`, and `<span class="Fw-b Fz-xxl">414.60</span>` over `<em>Total Points (2<sup>nd</sup>)</em>`.
 * Each figure is read only from its own span, by the label under it.
 */
function classicTeamCard(root: HTMLElement): TeamOverview {
  const out: TeamOverview = {};
  for (const span of root.querySelectorAll("span.Fz-xxl")) {
    const label = span.nextElementSibling;
    if (label?.tagName !== "EM") continue;
    const value = text(span);
    const caption = text(label);
    const place = caption.match(/^(?:T-)?(\d{1,2})(?:st|nd|rd|th)\s+Place$/i);
    const rec = value.match(/^(\d{1,2})-(\d{1,2})(?:-(\d{1,2}))?$/);
    if (place && rec && out.record === undefined) {
      out.record = { wins: Number(rec[1]), losses: Number(rec[2]), ties: Number(rec[3] ?? 0) };
      out.rank = Number(place[1]);
    } else if (/^Total Points\b/i.test(caption) && out.pointsFor === undefined) {
      const pts = value.replace(/,/g, "").match(/^\d+(?:\.\d{1,2})?$/);
      if (pts) out.pointsFor = Number(pts[0]);
    }
  }
  return out;
}

/**
 * The team header: record, rank, points for and waiver priority. Verified on the real Week 5 page
 * ("2-2-0 | 4th Place", "Waiver Priority: 9th"). The page carries the record twice: the classic team card in the
 * server HTML, read first, and the newer header inside `#hybrid_entry_point`, a section Yahoo's script fills in. The
 * executors save the page at DOMContentLoaded (`page-browser.ts`), evidently before that header is there: every live
 * import in Supabase (Oct 20 - Nov 2 2026) read no record, rank or points for on any of the 12 teams, only Kyle's
 * waiver priority, so the playoff odds started everyone at 0-0-0. The newer header stays as the fallback.
 */
export function parseTeamOverview(html: string): TeamOverview {
  const root = parse(html);
  const out: TeamOverview = classicTeamCard(root);
  const nameEl = root.querySelector('[data-tst="fantasy-team-overview-name"]');
  const header = spacedText(nameEl?.parentNode as HTMLElement | undefined) || spacedText(root.querySelector("#team-overview, .team-overview") ?? undefined);
  if (!out.record) {
    const rec = header.match(/\b(\d{1,2})-(\d{1,2})-(\d{1,2})\b/) ?? html.match(/>\s*(\d{1,2})-(\d{1,2})-(\d{1,2})\s*<[^<]{0,200}?(\d{1,2})(?:st|nd|rd|th) Place/);
    if (rec) out.record = { wins: Number(rec[1]), losses: Number(rec[2]), ties: Number(rec[3]) };
  }
  if (out.rank === undefined) {
    const rank = header.match(/(\d{1,2})(?:st|nd|rd|th) Place/) ?? html.match(/(\d{1,2})(?:st|nd|rd|th) Place/);
    if (rank) out.rank = Number(rank[1]);
  }
  if (out.pointsFor === undefined) {
    const pf = html.match(/(\d{1,2})(?:st|nd|rd|th) Place\s*(?:<[^>]*>\s*)*([\d,]+\.\d{1,2})/);
    if (pf) out.pointsFor = Number(pf[2]!.replace(/,/g, ""));
  }
  const wp = html.match(/Waiver Priority:?\s*(?:<[^>]*>\s*)*(\d{1,2})(?:st|nd|rd|th)?/i);
  if (wp) out.waiverPriority = Number(wp[1]);
  return out;
}

/**
 * A defense row's numeric Yahoo id. On Kyle's real Week 5 page the Bengals row carries it twice: data-ys-playerid="100004"
 * on the name link, and as the slot control's name (<select name="100004">, a hidden input once the game has started).
 * Only an all-digits value counts; none means undefined, never the "DEF:<name>" key, which Yahoo's add/drop pages would
 * not take as `dpid` (audit BUG-015).
 */
function defenseYahooId(tr: HTMLElement, teamLink: HTMLElement): string | undefined {
  const digits = (v: string | undefined) => (v && /^\d+$/.test(v.trim()) ? v.trim() : undefined);
  const fromLink = digits(teamLink.getAttribute("data-ys-playerid"));
  if (fromLink) return fromLink;
  for (const el of tr.querySelectorAll("[data-ys-playerid]")) {
    const id = digits(el.getAttribute("data-ys-playerid"));
    if (id) return id;
  }
  for (const el of tr.querySelectorAll("select, input")) {
    const id = digits(el.getAttribute("name"));
    if (id) return id;
  }
  return undefined;
}

export function parseTeamPage(html: string): TeamPage {
  const root = parse(html);
  const page: TeamPage = { rows: [], skipped: [], loginRequired: isLoginPage(html), ...parseTeamOverview(html) };
  const title = text(root.querySelector("title"));
  const wk = html.match(/[?&;]week=(\d{1,2})\b[^"']*["'][^>]*class="[^"]*\bselected\b/) ?? html.match(/<option[^>]*selected[^>]*>\s*Week\s+(\d{1,2})\b/i) ?? html.match(/data-week="(\d{1,2})"/);
  if (wk) page.week = Number(wk[1]);
  if (title) page.teamName = title.split(/\s[-|–]\s/)[0]!.trim() || undefined;

  for (const table of root.querySelectorAll("table[id^=statTable]")) {
    const cols = headerColumns(table);
    const iPts = cols.indexOf("Fan Pts");
    const iProj = cols.indexOf("Proj Pts");
    const iOpp = cols.indexOf("Opp");
    for (const tr of table.querySelectorAll("tbody tr")) {
      const cells = tr.childNodes.filter((n): n is HTMLElement => n instanceof HTMLElement && /^(td|th)$/i.test(n.rawTagName ?? ""));
      if (!cells.length) continue;
      const playerLink = tr.querySelector('a[href*="/nfl/players/"]');
      const teamLink = tr.querySelector('a[href*="/nfl/teams/"]');
      let key: string;
      let yahooId: string | undefined;
      let name: string;
      if (playerLink) {
        const m = playerLink.getAttribute("href")?.match(/players\/(\d+)/);
        if (!m) {
          page.skipped.push(text(tr));
          continue;
        }
        yahooId = m[1]!;
        key = yahooId;
        name = text(playerLink);
      } else if (teamLink) {
        name = text(teamLink);
        key = `DEF:${name}`;
        yahooId = defenseYahooId(tr, teamLink);
      } else {
        // Empty slot ("(Empty)") or a header-like row: not a player.
        continue;
      }
      const first = cells[0]!;
      let slot = cellTextWithoutControls(first);
      if (!slot) {
        const sel = first.querySelector("option[selected]");
        slot = text(sel);
      }
      if (!slot) {
        page.skipped.push(`no slot: ${name}`);
        continue;
      }
      const status = text(tr.querySelector(".ysf-player-status, .F-injury"));
      const playerCell = playerLink ? playerLink.closest("td") : teamLink!.closest("td");
      const pm = spacedText(playerCell).match(POSITION_RE);
      const ptsRaw = iPts >= 0 ? text(cells[iPts]) : "";
      const projRaw = iProj >= 0 ? text(cells[iProj]) : "";
      const gs = tr.querySelector(".ysf-game-status");
      const gameStatus = spacedText(gs) || undefined;
      const gsLinks = gs?.querySelectorAll("a") ?? [];
      const opp = (iOpp >= 0 ? text(cells[iOpp]) : "") || (gsLinks.length ? text(gsLinks[gsLinks.length - 1]) : "") || undefined;
      const bye = ptsRaw === "Bye" || opp === "Bye" || gameStatus === "Bye";
      const locked = !tr.querySelector("select");
      const played = /^Final\b/i.test(gameStatus ?? "");
      page.rows.push({
        slot: slot.replace(/\s.*$/, ""),
        key,
        yahooId,
        name,
        teamLabel: pm?.[1],
        position: pm?.[2]?.replace("D/ST", "DEF") ?? (teamLink ? "DEF" : undefined),
        status,
        opponent: bye ? undefined : opp,
        gameStatus,
        played,
        points: bye ? undefined : num(ptsRaw),
        projected: bye ? 0 : num(projRaw),
        bye,
        locked,
      });
    }
  }
  return page;
}
