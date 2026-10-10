/**
 * Parse a Yahoo "My Team" page (the HTML of /f1/<league>/<team>?week=N) into roster rows.
 *
 * The selectors are the ones ATMFL's scripts/yahoo_scrape.js has used on live pages since Week 1:
 *   - every roster table has an id starting with "statTable" (offense, kickers, defense);
 *   - the last header row names the columns ("Fan Pts", "Proj Pts", "Opp"), some spanning two cells;
 *   - a player row links to /nfl/players/<yahooId>, a defense row to /nfl/teams/...;
 *   - the injury tag sits in an element with class ysf-player-status or F-injury;
 *   - on a bye, "Bye" lands in the Fan Pts column and "% rostered" in Proj Pts.
 * Anything this parser cannot read is reported in `skipped`, never guessed.
 */
import { HTMLElement, parse } from "node-html-parser";

export interface YahooRosterRow {
  /** Yahoo's slot label: QB, RB, WR, TE, W/T, W/R, K, DEF, BN, IR, IR+. */
  slot: string;
  /** "30977" for a player, "DEF:Eagles" for a defense (the same key the ATMFL scrape uses). */
  key: string;
  yahooId?: string;
  name: string;
  /** Yahoo's team abbreviation as shown ("Buf", "LAR"), when the row shows one. */
  teamLabel?: string;
  /** Yahoo's position text ("QB", "WR,TE" for dual eligibility). */
  position?: string;
  status: string;
  opponent?: string;
  points?: number;
  projected?: number;
  bye: boolean;
  /** True when the row has no slot control any more (Yahoo removes it once the game starts). */
  locked: boolean;
}

export interface TeamPage {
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

export function parseTeamPage(html: string): TeamPage {
  const root = parse(html);
  const page: TeamPage = { rows: [], skipped: [], loginRequired: isLoginPage(html) };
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
      const opp = iOpp >= 0 ? text(cells[iOpp]) || undefined : undefined;
      const bye = ptsRaw === "Bye" || opp === "Bye";
      const locked = !first.querySelector("select");
      page.rows.push({
        slot: slot.replace(/\s.*$/, ""),
        key,
        yahooId,
        name,
        teamLabel: pm?.[1],
        position: pm?.[2]?.replace("D/ST", "DEF") ?? (teamLink ? "DEF" : undefined),
        status,
        opponent: opp,
        points: bye ? undefined : num(ptsRaw),
        projected: bye ? 0 : num(projRaw),
        bye,
        locked,
      });
    }
  }
  return page;
}
