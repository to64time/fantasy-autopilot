/**
 * Parse a Yahoo available-players list (/f1/<league>/players?status=A&pos=...) into rows.
 *
 * The first page of the list is checked against a real page (`fixtures/hypeseason/yahoo/players-w06.html`, saved Oct
 * 20 2026; `test/real-page.test.ts`); a later page (`count=25`, ...) was never captured and is assumed to look the
 * same. The parser leans on the same markup the team page has (statTable ids, /nfl/players/<id> and
 * /nfl/teams/ links, ysf-player-status, Fan Pts / Proj Pts headers) and reads availability from a
 * cell that says "FA" (free agent) or "W" / "W (Wed)" (on waivers); a row linking to another team's
 * page is owned. The add action is taken from the row's own link when it points at `addplayer`.
 * Anything it cannot read lands in `skipped`.
 */
import { HTMLElement, parse } from "node-html-parser";
import { spacedText, text } from "./team-page";

export type Availability = "FA" | "W" | "owned" | "unknown";

export interface YahooPlayerListRow {
  /** "30977" for a player, "DEF:Eagles" for a defense (same keys as the team page). */
  key: string;
  yahooId?: string;
  name: string;
  teamLabel?: string;
  position?: string;
  status: string;
  availability: Availability;
  /** The availability cell as shown ("W (Wed)"), when the player is on waivers. */
  waiverNote?: string;
  /** The owning team's label when the row shows one. */
  owner?: string;
  /** The row's add link when the page carries one (`.../addplayer?apid=...`). */
  addUrl?: string;
  /** The Yahoo id the add link names (a defense's team id), when the link carries one. */
  addId?: string;
  points?: number;
  projected?: number;
}

export interface PlayersPage {
  rows: YahooPlayerListRow[];
  skipped: string[];
  loginRequired: boolean;
}

const POSITION_RE = /\b([A-Z][A-Za-z]{1,2})\s+-\s+((?:QB|RB|WR|TE|K|DEF|D\/ST)(?:,(?:QB|RB|WR|TE|K))*)\b/;
const WAIVER_RE = /^W\b(\s*\(.*\))?$/;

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

export function parsePlayersPage(html: string): PlayersPage {
  const root = parse(html);
  // The strict sign-in test (the username/password form), as `isSignInPage` in browser.ts: the real players list
  // (captured Oct 20, 2026) has no statTable and carries login.yahoo.com links in its top bar, so the team-page test
  // read it as a sign-in.
  const page: PlayersPage = { rows: [], skipped: [], loginRequired: /name="(username|passwd)"/i.test(html) };
  let tables = root.querySelectorAll("table[id^=statTable]");
  if (!tables.length) tables = root.querySelectorAll("table").filter((t) => !!t.querySelector('a[href*="/nfl/players/"], a[href*="/nfl/teams/"]'));
  for (const table of tables) {
    const cols = headerColumns(table);
    const iPts = cols.indexOf("Fan Pts");
    const iProj = cols.indexOf("Proj Pts");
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
      } else continue;
      const playerCell = (playerLink ?? teamLink!).closest("td");
      const pm = spacedText(playerCell).match(POSITION_RE);
      const status = text(tr.querySelector(".ysf-player-status, .F-injury"));
      let availability: Availability = "unknown";
      let waiverNote: string | undefined;
      let owner: string | undefined;
      for (const c of cells) {
        if (c === playerCell) continue;
        const t = text(c);
        if (t === "FA") availability = "FA";
        else if (WAIVER_RE.test(t)) {
          availability = "W";
          waiverNote = t;
        } else {
          // An owner cell links to that team's page; action buttons (Add/Drop, often a "#" link) are not owners.
          const ownerLink = c.querySelectorAll('a[href*="/f1/"]').find((a) => !/addplayer|dropplayer|players|#$/.test(a.getAttribute("href") ?? "") && !/add|drop|trade/i.test(a.getAttribute("title") ?? ""));
          if (ownerLink) {
            availability = "owned";
            owner = text(ownerLink);
          }
        }
        if (availability !== "unknown") break;
      }
      const addLink = tr.querySelector('a[href*="addplayer"]');
      const addHref = addLink?.getAttribute("href");
      const addId = addHref?.match(/[?&]apid=(\d+)/)?.[1];
      page.rows.push({
        key,
        yahooId,
        name,
        teamLabel: pm?.[1],
        position: pm?.[2]?.replace("D/ST", "DEF") ?? (teamLink ? "DEF" : undefined),
        status,
        availability,
        waiverNote,
        owner,
        addUrl: addHref,
        addId,
        points: iPts >= 0 ? num(text(cells[iPts])) : undefined,
        projected: iProj >= 0 ? num(text(cells[iProj])) : undefined,
      });
    }
  }
  return page;
}

/**
 * Player keys named in a "pending transactions" / "pending claims" block of a page (the team page
 * lists waiver claims there while they wait). UNVERIFIED markup: the reader looks for an element
 * whose id, class or heading says "pending" and collects the player links inside it. A block that
 * says "trade" is an offer, not a claim (`parseTradeOffers` reads those).
 */
export function parsePendingClaims(html: string): string[] {
  const root = parse(html);
  const keys = new Set<string>();
  const collect = (el: HTMLElement) => {
    for (const a of el.querySelectorAll('a[href*="/nfl/players/"]')) {
      const m = a.getAttribute("href")?.match(/players\/(\d+)/);
      if (m) keys.add(m[1]!);
    }
    for (const a of el.querySelectorAll('a[href*="/nfl/teams/"]')) keys.add(`DEF:${text(a)}`);
  };
  const isTrade = (el: HTMLElement) => /trade/i.test(`${el.getAttribute("id") ?? ""} ${el.getAttribute("class") ?? ""}`);
  for (const el of root.querySelectorAll("[id*=pending i], [class*=pending i]")) if (!isTrade(el)) collect(el);
  for (const h of root.querySelectorAll("h1, h2, h3, h4, caption, th")) {
    // "Pending" only (audit BUG-189): a bare "Waiver Claim" heading is also the claim form Yahoo shows again with an error.
    if (!/pending (transactions?|claims?|waivers?)/i.test(text(h)) || /trade/i.test(text(h))) continue;
    const scope = h.closest("section, div, table") ?? h.parentNode;
    if (scope instanceof HTMLElement) collect(scope);
  }
  return [...keys];
}
