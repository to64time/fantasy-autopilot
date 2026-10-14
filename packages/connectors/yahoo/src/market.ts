/**
 * The Yahoo "market": every rostered offensive player's preseason rank, current (season-to-date)
 * rank, season points and percent rostered, as the league's players list shows them. Two inputs:
 *
 *  - the psv ATMFL's `scripts/yahoo_market.js` writes (`yid|name|owner|fanpts|pre_rank|cur_rank|pct_ros`),
 *    the input until a real page capture exists (`parseMarketPsv`);
 *  - the players list itself (`parseMarketPage`), UNVERIFIED against a saved page: it reuses the
 *    players-page table walk and reads the columns by their header text, so it ships to the executor
 *    only after a sanitized capture passes the real-page test (docs/YAHOO-CONNECTOR.md).
 *
 * `resolveMarket` turns either into a `MarketSnapshot` in canonical ids (Yahoo id first, then exact
 * name within the offensive positions; anything else is listed as unresolved, never guessed).
 */
import { type MarketSnapshot, type MarketSnapshotRow, periodKey } from "@fa/core";
import type { Db } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import { type FantasyPosition, type PlayerIndex, type PlayerRecord } from "@fa/players";
import { HTMLElement, parse } from "node-html-parser";
import { isLoginPage, text } from "./team-page";
import { leagueUrl, type YahooLeagueRef } from "./urls";

export interface MarketRow {
  yahooId: string;
  name: string;
  owner: string;
  fanPts: number;
  preRank: number;
  curRank: number;
  /** 0-100. */
  pctRostered: number;
}

/** The offensive positions the market page lists (`pos=O`). */
export const MARKET_POSITIONS: readonly FantasyPosition[] = ["QB", "RB", "WR", "TE"];

const PSV_HEADER = "yid|name|owner|fanpts|pre_rank|cur_rank|pct_ros";

function rank(raw: string): number {
  const n = Number(raw.replace(/,/g, "").trim());
  if (!Number.isInteger(n) || n < 1) throw new Error(`market: bad rank ${JSON.stringify(raw)}`);
  return n;
}

function pct(raw: string): number {
  const n = Number(raw.replace(/%/g, "").trim());
  if (!Number.isFinite(n) || n < 0 || n > 100) throw new Error(`market: bad percent rostered ${JSON.stringify(raw)}`);
  return n;
}

/**
 * ATMFL's psv (header optional; the raw `MV_BEGIN`/`MV_END` block the browser script prints is
 * accepted too). Duplicate Yahoo ids keep the first row.
 */
export function parseMarketPsv(text: string): MarketRow[] {
  const out: MarketRow[] = [];
  const seen = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line === "MV_BEGIN" || line === "MV_END" || line === PSV_HEADER) continue;
    const parts = line.split("|");
    if (parts.length !== 7) throw new Error(`market: expected 7 fields, got ${parts.length}: ${JSON.stringify(line)}`);
    const [yahooId, name, owner, fanPts, pre, cur, ros] = parts as [string, string, string, string, string, string, string];
    if (!/^\d+$/.test(yahooId.trim())) throw new Error(`market: bad Yahoo id ${JSON.stringify(yahooId)}`);
    const id = yahooId.trim();
    if (seen.has(id)) continue;
    seen.add(id);
    const pts = Number(fanPts.replace(/,/g, "").trim());
    if (!Number.isFinite(pts)) throw new Error(`market: bad points ${JSON.stringify(fanPts)}`);
    out.push({ yahooId: id, name: name.trim(), owner: owner.trim(), fanPts: pts, preRank: rank(pre), curRank: rank(cur), pctRostered: pct(ros) });
  }
  return out;
}

/**
 * ATMFL's address for one page of the market list: every taken (`status=T`) offensive player
 * (`pos=O`), season stats (`stat1=S_S_<season>`), sorted by overall rank, 25 a page from `count`.
 */
export function marketUrl(ref: Pick<YahooLeagueRef, "leagueId">, opts: { season: number; count?: number }): string {
  const q = new URLSearchParams();
  q.set("status", "T");
  q.set("pos", "O");
  q.set("cut_type", "9");
  q.set("stat1", `S_S_${opts.season}`);
  q.set("myteam", "0");
  q.set("sort", "OR");
  q.set("sdir", "1");
  q.set("count", String(opts.count ?? 0));
  return `${leagueUrl(ref)}/players?${q.toString()}`;
}

/** The page offsets that cover `total` rows at Yahoo's 25 a page. */
export function marketPageOffsets(total = 225, pageSize = 25): number[] {
  const out: number[] = [];
  for (let c = 0; c < total; c += pageSize) out.push(c);
  return out;
}

export interface MarketPage {
  rows: MarketRow[];
  skipped: string[];
  loginRequired: boolean;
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

/** Index of the first header that matches one of the patterns (header text as the page shows it). */
function column(cols: string[], ...patterns: RegExp[]): number {
  for (const p of patterns) {
    const i = cols.findIndex((c) => p.test(c));
    if (i >= 0) return i;
  }
  return -1;
}

/**
 * The market list page -> rows. UNVERIFIED markup (no capture yet): the same `statTable` walk as
 * the players page, with the columns found by header text ("Pre-Season" / "Current" rank, "Fan
 * Pts", "% Rostered" or "% Owned") and the owner read from the cell that links to a team page. A
 * row whose numbers cannot be read lands in `skipped`.
 */
export function parseMarketPage(html: string): MarketPage {
  const root = parse(html);
  const page: MarketPage = { rows: [], skipped: [], loginRequired: isLoginPage(html) };
  let tables = root.querySelectorAll("table[id^=statTable]");
  if (!tables.length) tables = root.querySelectorAll("table").filter((t) => !!t.querySelector('a[href*="/nfl/players/"]'));
  const seen = new Set<string>();
  for (const table of tables) {
    const cols = headerColumns(table);
    const iPre = column(cols, /^pre[- ]?season$/i, /^pre$/i, /pre[- ]?season.*rank/i);
    const iCur = column(cols, /^current$/i, /^cur$/i, /current.*rank/i);
    const iPts = column(cols, /^fan pts$/i);
    const iRos = column(cols, /^%\s*(rostered|owned)$/i, /rostered/i, /owned/i);
    const iOwner = column(cols, /^owner$/i);
    if (iPts < 0) page.skipped.push(`table without a "Fan Pts" column (headers: ${cols.join(" | ")}): fanPts recorded as 0 for its rows`);
    for (const tr of table.querySelectorAll("tbody tr")) {
      const cells = tr.childNodes.filter((n): n is HTMLElement => n instanceof HTMLElement && /^(td|th)$/i.test(n.rawTagName ?? ""));
      if (!cells.length) continue;
      const playerLink = tr.querySelector('a[href*="/nfl/players/"]');
      if (!playerLink) continue;
      const m = playerLink.getAttribute("href")?.match(/players\/(\d+)/);
      if (!m) {
        page.skipped.push(text(tr));
        continue;
      }
      const yahooId = m[1]!;
      if (seen.has(yahooId)) continue;
      const cell = (i: number) => (i >= 0 ? text(cells[i]) : "");
      let owner = cell(iOwner);
      if (!owner) {
        const ownerLink = tr.querySelectorAll('a[href*="/f1/"]').find((a) => /\/f1\/\d+\/\d+\/?$/.test(a.getAttribute("href") ?? ""));
        owner = ownerLink ? text(ownerLink) : "";
      }
      try {
        page.rows.push({
          yahooId, name: text(playerLink), owner,
          fanPts: Number(cell(iPts).replace(/[–—]/g, "").replace(/,/g, "") || "NaN"),
          preRank: rank(cell(iPre)), curRank: rank(cell(iCur)), pctRostered: pct(cell(iRos)),
        });
        seen.add(yahooId);
      } catch (e) {
        page.skipped.push(`${text(playerLink)}: ${(e as Error).message}`);
      }
    }
  }
  page.rows = page.rows.map((r) => (Number.isFinite(r.fanPts) ? r : { ...r, fanPts: 0 }));
  return page;
}

function resolveOne(index: PlayerIndex, r: MarketRow): { player: PlayerRecord; via: string } | { reason: string } {
  const byId = index.byId("yahoo", r.yahooId);
  if (byId) return { player: byId, via: "yahoo-id" };
  const found = MARKET_POSITIONS.map((pos) => index.byExactName(r.name, pos)).filter((p): p is PlayerRecord => !!p);
  if (found.length === 1) return { player: found[0]!, via: "exact-name" };
  if (found.length > 1) return { reason: `name "${r.name}" matches ${found.length} players (Yahoo id ${r.yahooId} not in the crosswalk)` };
  return { reason: `no player named "${r.name}" (Yahoo id ${r.yahooId} not in the crosswalk)` };
}

/** Rows -> snapshot in canonical ids. The same canonical id twice keeps the better (lower) current rank. */
export function resolveMarket(rows: readonly MarketRow[], index: PlayerIndex, meta: { season: number; week: number; fetchedAt?: Date | string; source?: string }): MarketSnapshot {
  const byId = new Map<string, MarketSnapshotRow>();
  const unresolved: MarketSnapshot["unresolved"] = [];
  for (const r of rows) {
    const res = resolveOne(index, r);
    if ("reason" in res) {
      unresolved.push({ name: r.name, yahooId: r.yahooId, owner: r.owner, reason: res.reason });
      continue;
    }
    const row: MarketSnapshotRow = { id: res.player.id, name: res.player.name, position: res.player.position, yahooId: r.yahooId, owner: r.owner, fanPts: r.fanPts, preRank: r.preRank, curRank: r.curRank, pctRostered: r.pctRostered, via: res.via };
    const prev = byId.get(row.id);
    if (!prev || row.curRank < prev.curRank) byId.set(row.id, row);
  }
  const fetchedAt = meta.fetchedAt instanceof Date ? meta.fetchedAt.toISOString() : (meta.fetchedAt ?? new Date().toISOString());
  return { season: meta.season, week: meta.week, fetchedAt, source: meta.source ?? "atmfl-psv", rows: [...byId.values()].sort((a, b) => a.curRank - b.curRank), unresolved };
}

/** Store a resolved market as a `market` snapshot (source "yahoo-page"); the worker's planning context loads the latest one. */
export async function saveMarketSnapshot(db: Db, leagueId: string, market: MarketSnapshot): Promise<string> {
  return saveSnapshot(db, { leagueId, source: market.source, kind: "market", periodKey: periodKey({ season: market.season, week: market.week }), fetchedAt: new Date(market.fetchedAt), payload: market });
}
