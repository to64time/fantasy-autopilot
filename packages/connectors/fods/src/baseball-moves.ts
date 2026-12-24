/**
 * Gwinnett's offseason moves on FODS (Kyle, Dec 11 2026: "Offseason autopilot": the planner's bids and the one
 * restructure, each on his Approve; docs/BASEBALL-OFFSEASON-AUTOPILOT.md). Read on Kyle's signed-in pages Dec 11 2026,
 * nothing posted (fixtures/baseball/fods/moves/):
 *
 * - The player page (`/baseball/player/<uuid>`; `/player/<uuid>` redirects there): the header (status "Available" or
 *   "Pending Bid", the fantasy team), the contract by year, and for a free agent the major-league bid form
 *   (`POST /baseball/bid`, urlencoded `player_id`, `years` 1-5, `aav` at least the league minimum), the spring-training
 *   invite (the same path with `years` 1, `aav` 780000, `st_invite` 1: "Needs an open 40-man spot") and the MiLB signing
 *   (`milb` 1, from the MiLB balance: never sent from here). A player with a bid shows "Current Bid: $<points> by <team>",
 *   when it ends (`#bid-countdown[data-end]`) and the Bid History (Team, Bid Points, Years, AAV, Date). On Kyle's own
 *   player the restructure form (`#restructureForm`: `player_id`, `team_id`, `from_year`, `to_year`, `amount` in steps
 *   of $10,000; the page's script posts it as FormData to `/baseball/restructure` and reads `{message}` or `{error}`).
 * - The free agents (`/baseball/free-agents?type=mlb&league_id=&q=&sort=points`): Name (a `/player/<uuid>` link),
 *   Position, MLB Team, 2026 Pts (since the 2027 rollover), Status; the sorted column's header carries an arrow.
 *   A player's uuid is the league's own (the MLB league's Eduardo Rodriguez is not AAA's), so a bid goes only to a
 *   player found in AAA's own pool or AAA's pending bids.
 * - My Bids (`/baseball/bids/my-bids`): My Open Bids and Outbid, each a table or "You have no ...".
 *
 * Points are FODS's calculator: years × AAV × the length's multiplier (1 year 2.0, 2 1.8, 3 1.6, 4 1.4, 5 1.2) / $1M.
 * A new bid must beat the high bid by a full point (CBA, Free Agency: "Teams must increase the point by 1 point").
 * Extensions, the MiLB form and every commissioner control are refused by the write gate or never sent.
 */
import { type HTMLElement, parse } from "node-html-parser";
import { type FodsBrowser, FODS_ORIGIN, guarded, isSignInPage, LoginRequiredError } from "./browser";
import { BID_MULTIPLIERS, bidPoints, pointsToBeat } from "@fa/rules";
import { type ContractCell, baseballDollars, contractCell, parseBaseballRoster } from "./baseball";

export const BASEBALL_BID_URL = `${FODS_ORIGIN}/baseball/bid`;
export const BASEBALL_RESTRUCTURE_URL = `${FODS_ORIGIN}/baseball/restructure`;
export const BASEBALL_MY_BIDS_URL = `${FODS_ORIGIN}/baseball/bids/my-bids`;

export const baseballPlayerUrl = (id: string) => `${FODS_ORIGIN}/baseball/player/${id}`;
/**
 * The free-agent search as FODS's own form sends it (read Dec 22 2026: `type=mlb`, the league, the name, the sort),
 * ranked by 2026 points so the Name header carries no sort arrow (`headersOf` drops one anyway).
 */
export function baseballFreeAgentsUrl(leagueId: string, q?: string): string {
  const u = new URL("/baseball/free-agents", FODS_ORIGIN);
  u.searchParams.set("type", "mlb");
  u.searchParams.set("league_id", leagueId);
  if (q) {
    u.searchParams.set("q", q);
    u.searchParams.set("sort", "points");
  }
  return u.toString();
}
/**
 * A page of the league's free-agent list as FODS's own pager links it (read Dec 22 2026: `league_id`, `page`,
 * `type=mlb`), in its default order, by 2026 points: the best free agents first.
 */
export function baseballFreeAgentListUrl(leagueId: string, page = 1): string {
  const u = new URL("/baseball/free-agents", FODS_ORIGIN);
  u.searchParams.set("league_id", leagueId);
  if (page > 1) u.searchParams.set("page", String(page));
  u.searchParams.set("type", "mlb");
  return u.toString();
}
/** How many pages of the free-agent list (50 players each) a lookup reads at most: the top 200 by 2026 points. */
export const FREE_AGENT_LIST_PAGES = 4;
export function baseballPendingBidsUrl(leagueId: string): string {
  const u = new URL("/baseball/bids/pending", FODS_ORIGIN);
  u.searchParams.set("league_id", leagueId);
  return u.toString();
}
/** The league's whole bid history, every team's every major-league bid (`type=mlb`, FODS's default tab). */
export function baseballBidHistoryUrl(leagueId: string): string {
  const u = new URL("/baseball/bids/history", FODS_ORIGIN);
  u.searchParams.set("league_id", leagueId);
  u.searchParams.set("type", "mlb");
  return u.toString();
}

export { BID_MULTIPLIERS, BID_STEP_POINTS, aavForPoints, bidPoints, pointsToBeat } from "@fa/rules";

/** A name as FODS and the plan compare it (accents, case, punctuation and suffixes aside). */
export const baseballNameKey = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\b(jr|sr|ii|iii|iv)\b\.?/g, "")
    .replace(/[^a-z]/g, "");

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const clean = (s: string | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
const txt = (el: HTMLElement | null | undefined) => clean(el?.text);
const mainOf = (html: string) => {
  const root = parse(html);
  return root.querySelector("main") ?? root;
};
/**
 * A table's header texts. The column a FODS list is sorted by carries an arrow and loses its link ("Name ▲",
 * "2026 Pts ▼", read Dec 22 2026), so the arrow is dropped: a name-sorted free-agent search read as no table at all, and
 * no target was found in the pool (Dec 22 2026, the first plan on the $274M list).
 */
const headersOf = (table: HTMLElement) => table.querySelectorAll("thead th").map((th) => clean(txt(th).replace(/[\u25B2-\u25BF\u2191\u2193\u21E7\u21E9]/g, "")));
const rowsOf = (table: HTMLElement) => (table.querySelector("tbody") ?? table).querySelectorAll("tr").filter((tr) => tr.querySelectorAll("td").length > 0);
/**
 * A list page's table by its headers. A page with no table at all is FODS's empty state (no bids, no match); a page
 * whose tables all have other headers is a layout this reader does not know, and says so rather than read as empty
 * (Dec 22 2026: a sort arrow in the free-agent search's header read as "not a free agent" for every target).
 */
function listTable(html: string, what: string, match: (headers: string[]) => boolean): HTMLElement | undefined {
  const tables = mainOf(html).querySelectorAll("table");
  const table = tables.find((t) => match(headersOf(t)));
  if (!table && tables.length) throw new Error(`FODS changed ${what}: its table's headers are ${headersOf(tables[0]!).join(" | ") || "(none)"}, not the ones this reader knows`);
  return table;
}

/**
 * Every column a reader uses is there (audit X-09: inside a known table a renamed column read every row as unreadable,
 * which looked like FODS's honest "no bids").
 */
function needColumns(table: HTMLElement, what: string, need: readonly string[]): string[] {
  const h = headersOf(table);
  const gone = need.filter((x) => !h.includes(x));
  if (gone.length) throw new Error(`FODS changed ${what}: its table has no ${gone.join(", no ")} column (headers ${h.join(" | ")})`);
  return h;
}

/** A table with rows of players of which none read is a layout this reader does not know, never an empty list (X-09). */
function noneRead(what: string, rows: number, example: string | undefined): Error {
  return new Error(`FODS changed ${what}: none of its ${rows} row${rows === 1 ? "" : "s"} read${example ? ` (first: ${example.slice(0, 120)})` : ""}`);
}

/* ------------------------------------------------------------------ the player page ------------------------------------------------------------------ */

export interface BaseballBidHistoryRow {
  team: string;
  points: number;
  years: number;
  aav: number;
  /** FODS's time as shown ("2026-12-09T05:07:30", UTC). */
  at: string;
}

export interface BaseballPlayerPage {
  name: string;
  milb: boolean;
  /** "Available", "Pending Bid", "Active (26-Man)" … */
  status?: string;
  position?: string;
  mlbTeam?: string;
  /** The fantasy team he is on (Kyle's own players: "Gwinnett Stripers"); none for a free agent. */
  fantasyTeam?: string;
  /** Year → contract cell (dollars, or FODS's word); years showing "--" left out. */
  contract: Record<string, ContractCell>;
  /** The major-league bid form: its player, the lengths it offers and the lowest AAV it takes. */
  bidForm?: { playerId: string; years: number[]; minAav: number };
  /** The spring-training invite form: its player and fixed AAV. */
  stInvite?: { playerId: string; aav: number };
  /** The header's "Current Bid: $46 by Houston Astros" (points rounded as shown) and when the bid ends. */
  currentBid?: { points: number; team: string; endsAt?: string };
  bidHistory: BaseballBidHistoryRow[];
  /** The restructure form on Kyle's own player: its player, team and the years it offers. */
  restructure?: { playerId: string; teamId: string; fromYears: number[]; toYears: number[] };
}

function hiddenValue(form: HTMLElement, name: string): string | undefined {
  return form.querySelectorAll("input").find((i) => i.getAttribute("name") === name)?.getAttribute("value") ?? undefined;
}
function selectValues(form: HTMLElement, name: string): number[] {
  const sel = form.querySelectorAll("select").find((s) => s.getAttribute("name") === name);
  return (sel?.querySelectorAll("option") ?? []).map((o) => Number(o.getAttribute("value"))).filter((n) => Number.isInteger(n));
}

export function parseBaseballPlayerPage(html: string): BaseballPlayerPage {
  const main = mainOf(html);
  const h2 = main.querySelector(".player-profile h2") ?? main.querySelector("h2");
  const milb = !!h2?.querySelector(".milb-badge");
  const name = clean((h2?.childNodes ?? []).filter((n) => n.nodeType === 3).map((n) => n.text).join(" ")) || txt(h2).replace(/\s*MiLB$/, "");
  const meta: Record<string, string> = {};
  for (const p of main.querySelectorAll(".meta-card p")) {
    const label = txt(p.querySelector("strong")).replace(/:$/, "");
    if (label) meta[label] = clean(txt(p).slice(txt(p.querySelector("strong")).length));
  }

  const contract: Record<string, ContractCell> = {};
  const contractTable = main.querySelectorAll("table").find((t) => {
    const h = headersOf(t);
    return h.length > 0 && h.every((x) => /^\d{4}$/.test(x));
  });
  if (contractTable) {
    const years = headersOf(contractTable);
    const cells = rowsOf(contractTable)[0]?.querySelectorAll("td").map((td) => txt(td)) ?? [];
    years.forEach((y, i) => {
      const v = contractCell(cells[i] ?? "");
      if (v !== null) contract[y] = v;
    });
  }

  let bidForm: BaseballPlayerPage["bidForm"];
  let stInvite: BaseballPlayerPage["stInvite"];
  for (const f of main.querySelectorAll("form")) {
    if (f.getAttribute("action") !== "/baseball/bid") continue;
    const playerId = (hiddenValue(f, "player_id") ?? "").toLowerCase();
    if (!UUID_RE.test(playerId)) continue;
    if (hiddenValue(f, "milb") === "1") continue; // the MiLB signing: never sent from here
    if (hiddenValue(f, "st_invite") === "1") {
      const aav = Number(hiddenValue(f, "aav"));
      if (Number.isFinite(aav) && aav > 0) stInvite = { playerId, aav };
      continue;
    }
    const aavInput = f.querySelectorAll("input").find((i) => i.getAttribute("name") === "aav");
    const minAav = Number(aavInput?.getAttribute("min"));
    const years = selectValues(f, "years");
    if (years.length && Number.isFinite(minAav) && minAav > 0) bidForm = { playerId, years, minAav };
  }

  let currentBid: BaseballPlayerPage["currentBid"];
  const banner = main.querySelector(".bid-status-banner");
  if (banner) {
    const line = banner.querySelectorAll("p").find((p) => /Current Bid:/.test(txt(p)));
    const m = txt(line).match(/Current Bid:\s*\$?\s*([\d.,]+)\s*by\s*(.+)$/);
    const endsAt = banner.querySelector("#bid-countdown")?.getAttribute("data-end") ?? undefined;
    if (m) currentBid = { points: Number(m[1]!.replace(/,/g, "")), team: clean(m[2]), ...(endsAt ? { endsAt } : {}) };
  }

  // The Bid History table, found by its Bid Points column: one with a column gone, or rows of which none read, is a
  // layout this reader does not know and throws (audit X-09), never a player nobody bid on.
  const bidHistory: BaseballBidHistoryRow[] = [];
  const histTable = main.querySelectorAll("table").find((t) => headersOf(t).includes("Bid Points"));
  if (histTable) {
    const h = needColumns(histTable, "the player page's bid history", ["Team", "Bid Points", "Years", "AAV", "Date"]);
    const rows = rowsOf(histTable);
    for (const tr of rows) {
      const tds = tr.querySelectorAll("td");
      const at = (label: string) => txt(tds[h.indexOf(label)]);
      const points = Number(at("Bid Points").replace(/,/g, ""));
      const years = Number(at("Years"));
      const aav = baseballDollars(at("AAV"));
      if (!at("Team") || !Number.isFinite(points) || !Number.isInteger(years) || aav === undefined) continue;
      bidHistory.push({ team: at("Team"), points, years, aav, at: at("Date") });
    }
    if (rows.length && !bidHistory.length) throw noneRead("the player page's bid history", rows.length, txt(rows[0]));
  }

  let restructure: BaseballPlayerPage["restructure"];
  const rf = main.querySelector("#restructureForm");
  if (rf) {
    const playerId = (hiddenValue(rf, "player_id") ?? "").toLowerCase();
    const teamId = (hiddenValue(rf, "team_id") ?? "").toLowerCase();
    if (UUID_RE.test(playerId) && UUID_RE.test(teamId)) restructure = { playerId, teamId, fromYears: selectValues(rf, "from_year"), toYears: selectValues(rf, "to_year") };
  }

  return {
    name,
    milb,
    ...(meta.Status ? { status: meta.Status } : {}),
    ...(meta.Position ? { position: meta.Position } : {}),
    ...(meta["MLB Team"] ? { mlbTeam: meta["MLB Team"] } : {}),
    ...(meta["Fantasy Team"] ? { fantasyTeam: meta["Fantasy Team"] } : {}),
    contract,
    ...(bidForm ? { bidForm } : {}),
    ...(stInvite ? { stInvite } : {}),
    ...(currentBid ? { currentBid } : {}),
    bidHistory,
    ...(restructure ? { restructure } : {}),
  };
}

/** A Bid History time as an instant (FODS shows UTC without a zone). */
export const bidTime = (at: string): number => Date.parse(/(Z|[+-]\d\d:?\d\d)$/.test(at) ? at : `${at}Z`);

/**
 * The high bid on the page: the Bid History's best row (exact points), else the header's rounded figure. `since` (an
 * ISO time, the offseason's opening) leaves out an earlier season's rows: a player's page keeps every bid ever made on
 * him (Aaron Civale's shows El Paso's and Round Rock's of February 2026), which are not a bid on him now.
 */
export function highBid(page: Pick<BaseballPlayerPage, "currentBid" | "bidHistory">, o: { since?: string } = {}): { points: number; team: string; exact: boolean; years?: number; aav?: number; at?: string } | undefined {
  const since = o.since ? Date.parse(o.since) : undefined;
  const rows = since === undefined ? page.bidHistory : page.bidHistory.filter((b) => bidTime(b.at) >= since);
  const best = [...rows].sort((a, b) => b.points - a.points)[0];
  if (best) return { points: best.points, team: best.team, exact: true, years: best.years, aav: best.aav, ...(Number.isFinite(bidTime(best.at)) ? { at: new Date(bidTime(best.at)).toISOString() } : {}) };
  if (since !== undefined && page.bidHistory.length && !page.currentBid) return undefined;
  return page.currentBid ? { points: page.currentBid.points, team: page.currentBid.team, exact: false } : undefined;
}

/* ------------------------------------------------------------------ the lists ------------------------------------------------------------------ */

export interface BaseballFreeAgentRow {
  id: string;
  name: string;
  pos: string;
  mlbTeam?: string;
  /** "Available" (the MiLB badge aside). */
  status: string;
  milb: boolean;
}

/**
 * The free-agent search (`/baseball/free-agents?league_id=&q=`). Columns are found by their headers: since the 2027
 * rollover the list carries a "2026 Pts" column between MLB Team and Status (read Dec 16 2026), which a fixed layout
 * missed, so no target was ever found in the pool.
 */
export function parseBaseballFreeAgents(html: string): BaseballFreeAgentRow[] {
  const table = listTable(html, "the free-agent search", (h) => h[0] === "Name" && h.includes("Position") && h.includes("Status"));
  const out: BaseballFreeAgentRow[] = [];
  if (!table) return out;
  const h = headersOf(table);
  const col = (name: string) => h.indexOf(name);
  const [posAt, teamAt, statusAt] = [col("Position"), col("MLB Team"), col("Status")];
  for (const tr of rowsOf(table)) {
    const tds = tr.querySelectorAll("td");
    const a = tds[0]?.querySelector("a");
    const id = a?.getAttribute("href")?.match(UUID_RE)?.[0]?.toLowerCase();
    if (!id) continue;
    const statusCell = tds[statusAt];
    const team = teamAt >= 0 ? txt(tds[teamAt]) : "";
    out.push({
      id,
      name: txt(a),
      pos: txt(tds[posAt]),
      ...(team ? { mlbTeam: team } : {}),
      status: clean(txt(statusCell).replace(/\bMiLB\b/, "")),
      milb: !!statusCell?.querySelector(".milb-badge"),
    });
  }
  return out;
}

export interface BaseballPendingBid {
  playerId: string;
  name: string;
  league: string;
  highBidder: string;
  points: number;
  years: number;
  aav: number;
  /** When it ends (`data-end`, seconds since 1970, as an ISO time). */
  endsAt?: string;
}

/** The pending bids table (`/baseball/bids/pending?league_id=`), typed. */
export function parseBaseballPendingBids(html: string): BaseballPendingBid[] {
  const table = listTable(html, "the pending bids", (h) => h.includes("High Bidder"));
  if (!table) {
    // No table is FODS's empty state only when the page says so (audit X-09): anything else is not "no bids". Its words
    // changed by Dec 23 2026 from "No pending bids found." to "No MLB pending bids found." (the tab's name in them).
    if (/\bno (\w+ ){0,2}bids\b/i.test(txt(mainOf(html)))) return [];
    throw new Error(`FODS changed the pending bids: no table and no "No pending bids" (${txt(mainOf(html)).slice(0, 120) || "an empty page"})`);
  }
  const h = needColumns(table, "the pending bids", ["Player", "High Bidder", "Bid Points", "Years", "AAV"]);
  const rows = rowsOf(table);
  const out: BaseballPendingBid[] = [];
  for (const tr of rows) {
    const tds = tr.querySelectorAll("td");
    const at = (label: string) => tds[h.indexOf(label)];
    const a = at("Player")?.querySelector("a");
    const playerId = a?.getAttribute("href")?.match(UUID_RE)?.[0]?.toLowerCase();
    const points = Number(txt(at("Bid Points")).replace(/,/g, ""));
    const years = Number(txt(at("Years")));
    const aav = baseballDollars(txt(at("AAV")));
    if (!playerId || !Number.isFinite(points) || !Number.isInteger(years) || aav === undefined) continue;
    const end = Number(at("Time Remaining")?.querySelector("[data-end]")?.getAttribute("data-end"));
    out.push({
      playerId,
      name: txt(a),
      league: txt(at("League")),
      highBidder: txt(at("High Bidder")),
      points,
      years,
      aav,
      ...(Number.isFinite(end) && end > 0 ? { endsAt: new Date(end * 1000).toISOString() } : {}),
    });
  }
  // One odd row is left out; a table of rows of which none read is a layout change, never "every auction closed".
  if (rows.length && !out.length) throw noneRead("the pending bids", rows.length, txt(rows[0]));
  return out;
}

/** One bid in the league's bid history: who bid what on whom, and when. */
export interface BaseballLeagueBid {
  playerId: string;
  player: string;
  /** The league's short name ("AAA"). */
  league: string;
  team: string;
  points: number;
  years: number;
  aav: number;
  /** FODS's time as an ISO instant (the page shows UTC without a zone: "2026-03-08T23:01:06"). */
  at: string;
}

/**
 * The league's bid history (`/baseball/bids/history?league_id=&type=mlb`, read Dec 16 2026): one row per bid, every
 * team's, the losing ones too (Player, League, Team, Bid Points, Years, AAV, Date), sorted by player, on one page.
 * Only major-league bids are kept: the MLB tab also carries minor-league and international rows (a $1,000 AAV at 1,000
 * "points"), which are not a contract FODS's calculator prices, so a row counts only when its points are FODS's own
 * (years × AAV × the length's multiplier, to the hundredth) and its AAV at least `minAav`. Rows whose time or numbers do
 * not read are left out.
 */
export function parseBaseballBidHistory(html: string, o: { minAav?: number } = {}): BaseballLeagueBid[] {
  const table = listTable(html, "the bid history", (h) => h.includes("Player") && h.includes("Team") && h.includes("Bid Points") && h.includes("Date"));
  if (!table) return [];
  const h = needColumns(table, "the bid history", ["Player", "Team", "Bid Points", "Years", "AAV", "Date"]);
  const at = (tds: HTMLElement[], label: string) => tds[h.indexOf(label)];
  const rows = rowsOf(table);
  const out: BaseballLeagueBid[] = [];
  // Rows whose numbers or time do not read (the minor-league rows FODS's calculator does not price read, and are left out).
  let unread = 0;
  let firstUnread: string | undefined;
  for (const tr of rows) {
    const tds = tr.querySelectorAll("td");
    const a = at(tds, "Player")?.querySelector("a");
    const playerId = a?.getAttribute("href")?.match(UUID_RE)?.[0]?.toLowerCase();
    const points = Number(txt(at(tds, "Bid Points")).replace(/,/g, ""));
    const years = Number(txt(at(tds, "Years")));
    const aav = baseballDollars(txt(at(tds, "AAV")));
    const when = txt(at(tds, "Date"));
    const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(when) ? new Date(`${when}Z`) : undefined;
    if (!playerId || !Number.isFinite(points) || !Number.isInteger(years) || aav === undefined || !iso || Number.isNaN(iso.getTime())) {
      unread++;
      firstUnread ??= txt(tr);
      continue;
    }
    if (!BID_MULTIPLIERS[years] || aav < (o.minAav ?? 700_000) || Math.abs(bidPoints(years, aav) - points) > 0.011) continue;
    out.push({ playerId, player: txt(a), league: h.includes("League") ? txt(at(tds, "League")) : "", team: txt(at(tds, "Team")), points, years, aav, at: iso.toISOString() });
  }
  // A history with rows that do not read and none kept is a layout change (audit X-09), never "nobody bid".
  if (unread && !out.length) throw noneRead("the bid history", rows.length, firstUnread);
  return out;
}

export interface BaseballMyBids {
  /** Rows of My Open Bids and Outbid (the header's words → the cell's text, and the player's uuid). */
  open: Array<{ playerId?: string; cells: Record<string, string> }>;
  outbid: Array<{ playerId?: string; cells: Record<string, string> }>;
}

/** My Bids (`/baseball/bids/my-bids`): each section's table, or nothing under "You have no ...". */
export function parseBaseballMyBids(html: string): BaseballMyBids {
  const main = mainOf(html);
  const out: BaseballMyBids = { open: [], outbid: [] };
  let section: keyof BaseballMyBids | undefined;
  const walk = (el: HTMLElement) => {
    for (const child of el.childNodes as HTMLElement[]) {
      if (child.nodeType !== 1) continue;
      const tag = child.tagName?.toLowerCase();
      if (tag === "h2") {
        const t = txt(child);
        section = /^My Open Bids/i.test(t) ? "open" : /^Outbid/i.test(t) ? "outbid" : undefined;
        continue;
      }
      if (tag === "table" && section) {
        const h = headersOf(child);
        for (const tr of rowsOf(child)) {
          const tds = tr.querySelectorAll("td");
          const cells: Record<string, string> = {};
          tds.forEach((td, i) => {
            if (h[i]) cells[h[i]!] = txt(td);
          });
          const playerId = tr.querySelectorAll("a").map((a) => a.getAttribute("href") ?? "").find((x) => /player\//.test(x))?.match(UUID_RE)?.[0]?.toLowerCase();
          out[section].push({ ...(playerId ? { playerId } : {}), cells });
        }
        continue;
      }
      walk(child);
    }
  };
  walk(main);
  return out;
}

/* ------------------------------------------------------------------ reads ------------------------------------------------------------------ */

async function read(browser: FodsBrowser, url: string, what: string): Promise<string> {
  const p = await browser.get(url);
  if (isSignInPage(p)) throw new LoginRequiredError(p.finalUrl);
  if (p.status >= 400) throw new Error(`FODS answered HTTP ${p.status} for ${what}`);
  // Never the NBA side (Kyle, Dec 10 2026: "make sure its the baseball one").
  if (!/^\/baseball(\/|$)/.test(new URL(p.finalUrl, FODS_ORIGIN).pathname)) throw new Error(`FODS sent ${what} to ${p.finalUrl}, not a baseball page`);
  return p.html;
}

export async function readBaseballPendingBids(browser: FodsBrowser, leagueId: string): Promise<BaseballPendingBid[]> {
  return parseBaseballPendingBids(await read(browser, baseballPendingBidsUrl(leagueId), "the pending bids"));
}

/** Every team's major-league bids in the league (`parseBaseballBidHistory`). */
export async function readBaseballBidHistory(browser: FodsBrowser, leagueId: string): Promise<BaseballLeagueBid[]> {
  return parseBaseballBidHistory(await read(browser, baseballBidHistoryUrl(leagueId), "the bid history"));
}

export async function readBaseballPlayer(browser: FodsBrowser, id: string): Promise<BaseballPlayerPage> {
  return parseBaseballPlayerPage(await read(browser, baseballPlayerUrl(id), "the player page"));
}

export interface LeaguePlayerMatch {
  id: string;
  name: string;
  /** Where he was found: the league's free-agent pool, or its pending bids. */
  via: "free-agents" | "pending-bids";
  pending?: BaseballPendingBid;
}

/**
 * The player in this league's own market by name (and uuid when known): its free-agent pool first, then its pending
 * bids (a player with a bid on him can leave the pool's list). One match or none: two players of one name are neither.
 */
export async function findLeagueFreeAgent(browser: FodsBrowser, leagueId: string, name: string, id?: string, o: FindFreeAgentOptions = {}): Promise<LeaguePlayerMatch | undefined> {
  const key = baseballNameKey(name);
  const matching = (rows: readonly BaseballFreeAgentRow[]) => rows.filter((r) => baseballNameKey(r.name) === key && (!id || r.id === id));
  const hit = (r: BaseballFreeAgentRow): LeaguePlayerMatch => ({ id: r.id, name: r.name, via: "free-agents" });
  if (o.list) {
    const m = matching(o.list);
    if (m.length === 1) return hit(m[0]!);
    if (m.length > 1) return undefined;
  }
  const [whole, ...narrower] = searchTerms(name);
  const searched = matching(parseBaseballFreeAgents(await read(browser, baseballFreeAgentsUrl(leagueId, whole!), "the free-agent search")));
  if (searched.length === 1) return hit(searched[0]!);
  if (searched.length > 1) return undefined;
  // The surname alone: a search that does not read leaves the whole name's answer standing.
  for (const q of narrower) {
    let m: BaseballFreeAgentRow[];
    try {
      m = matching(parseBaseballFreeAgents(await read(browser, baseballFreeAgentsUrl(leagueId, q), "the free-agent search")));
    } catch (e) {
      if (e instanceof LoginRequiredError) throw e;
      continue;
    }
    if (m.length === 1) return hit(m[0]!);
    if (m.length > 1) return undefined;
  }
  // The league's pending bids: the caller's read of them (one page for many players), else a read now.
  let bids = o.pendingBids;
  let bidsError: Error | undefined;
  if (!bids) {
    try {
      bids = await readBaseballPendingBids(browser, leagueId);
    } catch (e) {
      if (e instanceof LoginRequiredError) throw e;
      bidsError = e as Error;
    }
  }
  const pending = (bids ?? []).filter((r) => baseballNameKey(r.name) === key && (!id || r.playerId === id));
  if (pending.length === 1) return { id: pending[0]!.playerId, name: pending[0]!.name, via: "pending-bids", pending: pending[0]! };
  // FODS's list itself, from the top, when the caller has not read it: the name search found none of Gwinnett's
  // targets on Dec 22-24 2026 though each was on the list's first two pages. A list that does not read leaves the
  // search's answer standing.
  const pages = o.list ? 0 : (o.listPages ?? FREE_AGENT_LIST_PAGES);
  if (pages > 0) {
    try {
      const m = matching(await readBaseballFreeAgentList(browser, leagueId, { pages, done: (rows) => matching(rows).length > 0 }));
      if (m.length === 1) return hit(m[0]!);
    } catch (e) {
      if (e instanceof LoginRequiredError) throw e;
    }
  }
  // Pending bids that did not read are no "nobody bid on him" (audit X-09).
  if (bidsError) throw bidsError;
  return undefined;
}

export interface FindFreeAgentOptions {
  /** The caller's read of the league's pending bids (one page for many players); else read here when needed. */
  pendingBids?: readonly BaseballPendingBid[];
  /** The caller's read of the free-agent list (`readBaseballFreeAgentList`): looked in first, and not read again here. */
  list?: readonly BaseballFreeAgentRow[];
  /** Pages of the list read here when the searches and the pending bids miss him and no `list` is given (0: none). */
  listPages?: number;
}

/** Name suffixes the search is not tried on alone ("Mark Leiter Jr." is searched as "Leiter"). */
const NAME_SUFFIX = /^(jr|sr|ii|iii|iv|v)\.?$/i;

/**
 * What the name search is tried with: the whole name, then the surname alone (FODS's search found no target by his
 * whole name on Dec 22-24 2026; a surname search, "Abad", found every Abad on Dec 11). The match is always the whole
 * name and the uuid, so a wider search never finds the wrong player.
 */
export function searchTerms(name: string): string[] {
  const words = clean(name).split(" ").filter(Boolean);
  while (words.length > 1 && NAME_SUFFIX.test(words.at(-1)!)) words.pop();
  const last = words.length > 1 ? words.at(-1)! : undefined;
  return last && last.length >= 2 && baseballNameKey(last) !== baseballNameKey(name) ? [clean(name), last] : [clean(name)];
}

/**
 * The league's free-agent list, page by page from the top (FODS sorts it by 2026 points), until `done` says the players
 * wanted are in it, a page adds no one new (past the last page), or `pages` are read. Rows are one per player. A later
 * page that does not read ends the list there (it is only ever looked in, never taken for "not a free agent"); a first
 * page that does not read is an error.
 */
export async function readBaseballFreeAgentList(browser: FodsBrowser, leagueId: string, o: { pages: number; done?: (rows: readonly BaseballFreeAgentRow[]) => boolean }): Promise<BaseballFreeAgentRow[]> {
  const out: BaseballFreeAgentRow[] = [];
  const seen = new Set<string>();
  for (let page = 1; page <= o.pages; page++) {
    let rows: BaseballFreeAgentRow[];
    try {
      rows = parseBaseballFreeAgents(await read(browser, baseballFreeAgentListUrl(leagueId, page), "the free-agent list"));
    } catch (e) {
      if (page === 1 || e instanceof LoginRequiredError) throw e;
      break;
    }
    const fresh = rows.filter((r) => !seen.has(r.id));
    for (const r of fresh) {
      seen.add(r.id);
      out.push(r);
    }
    if (!fresh.length || o.done?.(out)) break;
  }
  return out;
}

/* ------------------------------------------------------------------ the bid ------------------------------------------------------------------ */

export interface BaseballBidInput {
  /** FODS's league (AAA): the player must be in its own pool or pending bids. */
  leagueId: string;
  /** Kyle's team as FODS names it ("Gwinnett Stripers"): his bids in the history. */
  teamName: string;
  player: string;
  fodsId?: string;
  years: number;
  aav: number;
  /** The spring-training invite instead of a major-league bid (1 year at the page's fixed AAV). */
  stInvite?: boolean;
  /** Bids before this ISO time are an earlier season's, not a bid on him now (`highBid`). */
  since?: string;
  /**
   * Post only while this team holds the high bid: a raise Kyle allowed past his walk-away against one division rival
   * (`leagues/baseball/bid-watch.json` stretch) is never sent over anyone else's bid.
   */
  onlyOver?: string;
}

export type BaseballBidResult =
  | { outcome: "confirmed"; posted: boolean; playerId: string; points: number; years: number; aav: number; high: boolean; verifiedAt: Date; note: string }
  | {
      outcome: "failed";
      posted: boolean;
      playerId?: string;
      reason: string;
      /** Set when another team's bid is too high for this one: a raise needs its own Approve. */
      outbid?: { team: string; points: number; needed: number };
      detail?: unknown;
    };

const money = (n: number) => `$${n.toLocaleString("en-US")}`;

/**
 * Place one bid for Gwinnett. Read first: nothing is posted when the player is not in the league's own market, the page
 * names someone else, the form is gone or does not take these terms, Kyle's team already holds a bid at least this
 * high (confirmed, nothing posted), or another team's bid is within a point of it (failed with `outbid`: a raise is a new
 * move on Kyle's Approve, never a quiet one). After the post the player page is read again: `confirmed` only when the
 * Bid History shows a new row for Kyle's team with these years and AAV. Confirmed means the bid stands, not that he
 * signed: the auction ends 48 hours after the last legal bid (CBA) or at FODS's own clock.
 */
export async function submitBaseballBid(raw: FodsBrowser, input: BaseballBidInput): Promise<BaseballBidResult> {
  const browser = guarded(raw, ["baseball-bid"]);
  if (!browser.postForm) return { outcome: "failed", posted: false, reason: "this browser cannot send FODS's bid form; nothing was posted" };
  const no = (reason: string, extra: Partial<Extract<BaseballBidResult, { outcome: "failed" }>> = {}): BaseballBidResult => ({ outcome: "failed", posted: false, ...extra, reason: `${reason}; nothing was posted` });
  if (!Number.isInteger(input.years) || !BID_MULTIPLIERS[input.years]) return no(`${input.years} years is not a FODS bid length`);
  if (!Number.isInteger(input.aav) || input.aav <= 0) return no(`${input.aav} is not an AAV`);
  if (input.stInvite && input.years !== 1) return no("a spring-training invite is one year");

  const found = await findLeagueFreeAgent(browser, input.leagueId, input.player, input.fodsId);
  if (!found) return no(`${input.player} is not in this league's free-agent pool or pending bids on FODS (signed, not yet a free agent, or another name)`);
  const playerId = found.id;
  const before = await readBaseballPlayer(browser, playerId);
  if (baseballNameKey(before.name) !== baseballNameKey(input.player)) return no(`the page names ${before.name}, not ${input.player}`, { playerId });
  if (before.fantasyTeam) return no(`FODS shows ${before.name} on ${before.fantasyTeam}`, { playerId });
  const points = bidPoints(input.years, input.aav);
  const fields: Record<string, string> = { player_id: playerId, years: String(input.years), aav: String(input.aav) };
  if (input.stInvite) {
    if (!before.stInvite || before.stInvite.playerId !== playerId) return no(`the page offers no spring-training invite for ${before.name}`, { playerId });
    if (before.stInvite.aav !== input.aav) return no(`the invite is ${money(before.stInvite.aav)}, not ${money(input.aav)}`, { playerId });
    fields.st_invite = "1";
  } else {
    if (!before.bidForm || before.bidForm.playerId !== playerId) return no(`the page shows no bid form for ${before.name} (status ${before.status ?? "unknown"})`, { playerId });
    if (!before.bidForm.years.includes(input.years)) return no(`the form offers ${before.bidForm.years.join(", ")} years, not ${input.years}`, { playerId });
    if (input.aav < before.bidForm.minAav) return no(`${money(input.aav)} is under the form's minimum ${money(before.bidForm.minAav)}`, { playerId });
  }

  const high = highBid(before, input.since ? { since: input.since } : {});
  const mine = before.bidHistory.filter((b) => baseballNameKey(b.team) === baseballNameKey(input.teamName));
  if (high && baseballNameKey(high.team) === baseballNameKey(input.teamName) && high.points >= points - 0.005) {
    return { outcome: "confirmed", posted: false, playerId, points: high.points, years: mine[0]?.years ?? input.years, aav: mine[0]?.aav ?? input.aav, high: true, verifiedAt: new Date(), note: `${input.teamName} already holds the high bid on ${before.name} (${high.points.toFixed(2)} points; nothing posted)` };
  }
  if (input.onlyOver && (!high || baseballNameKey(high.team) !== baseballNameKey(input.onlyOver))) {
    return no(`this raise was allowed past your walk-away only against ${input.onlyOver}, and ${high ? `${high.team} holds the high bid now (${high.points.toFixed(2)} points)` : "nobody holds a bid on him now"}`, { playerId });
  }
  if (high && baseballNameKey(high.team) !== baseballNameKey(input.teamName)) {
    // The header's figure is rounded: without the history, a full point over the next whole number (`pointsToBeat`,
    // the planner's rule too: audit X-16).
    const needed = pointsToBeat(high);
    if (points < needed) return no(`${high.team} holds ${high.points.toFixed(2)} points on ${before.name}; this bid is ${points.toFixed(2)}, and a new bid needs ${needed.toFixed(2)}`, { playerId, outbid: { team: high.team, points: high.points, needed } });
  }

  const seen = new Set(before.bidHistory.map((b) => `${b.team}|${b.points}|${b.years}|${b.aav}|${b.at}`));
  let status = 0;
  try {
    status = (await browser.postForm(BASEBALL_BID_URL, fields, "urlencoded")).status;
  } catch {
    // It may have left: the re-read below is the only word on it, never a second post.
    status = 0;
  }
  const after = await readBaseballPlayer(browser, playerId).catch(() => undefined);
  const fresh = (after?.bidHistory ?? []).filter((b) => !seen.has(`${b.team}|${b.points}|${b.years}|${b.aav}|${b.at}`) && baseballNameKey(b.team) === baseballNameKey(input.teamName));
  const match = fresh.find((b) => b.years === input.years && b.aav === input.aav);
  if (match && after) {
    const top = highBid(after, input.since ? { since: input.since } : {});
    const holds = !!top && baseballNameKey(top.team) === baseballNameKey(input.teamName);
    return {
      outcome: "confirmed",
      posted: true,
      playerId,
      points: match.points,
      years: match.years,
      aav: match.aav,
      high: holds,
      verifiedAt: new Date(),
      note: `FODS's Bid History shows ${input.teamName}'s bid on ${after.name}: ${match.years} year${match.years > 1 ? "s" : ""} at ${money(match.aav)} (${match.points.toFixed(2)} points)${input.stInvite ? ", a spring-training invite" : ""}${holds ? ", the high bid" : `; ${top?.team ?? "another team"} is higher (${top?.points.toFixed(2)})`}`,
    };
  }
  return { outcome: "failed", posted: true, playerId, reason: after ? `the Bid History does not show a new ${input.teamName} bid on ${before.name} (HTTP ${status})` : `the player page could not be read after the post (HTTP ${status})`, detail: fresh };
}

/* ------------------------------------------------------------------ the restructure ------------------------------------------------------------------ */

export interface BaseballRestructureInput {
  /** Kyle's team uuid: the form and the roster page must be his. */
  teamId: string;
  player: string;
  fodsId: string;
  fromYear: number;
  toYear: number;
  amount: number;
  /**
   * Send even though the contract shows an earlier restructure (a year below zero). The CBA allows one per contract
   * ("Players' contracts can only be restructured one time"), so only on the commissioner's word that it does not count.
   */
  allowAfterEarlier?: boolean;
}

export type BaseballRestructureResult =
  | {
      outcome: "confirmed";
      posted: boolean;
      playerId: string;
      from: { year: number; before: number; after: number };
      to: { year: number; before: number; after: number };
      verifiedAt: Date;
      note: string;
      /**
       * FODS took a restructure request that the commissioner approves (Dec 12 2026: the post left the contract as it was,
       * the roster's count read "Restructures 1/1" naming the player and the log said "submitted a restructure request"):
       * the request is confirmed, the contract moves when he approves it.
       */
      request?: boolean;
    }
  | { outcome: "failed"; posted: boolean; playerId?: string; reason: string; detail?: unknown };

const yearDollars = (c: Record<string, ContractCell>, y: number) => {
  const v = c[String(y)];
  return typeof v === "number" ? v : v === undefined || v === null ? 0 : undefined;
};

/** Whether the roster's restructure counter names this player (its hint lists the players restructured or requested). */
export function restructureNames(counts: Record<string, { n: number; max?: number; note?: string }>, player: string): boolean {
  const note = counts.Restructures?.note;
  if (!note) return false;
  const key = baseballNameKey(player);
  return note.split(/[,;]/).some((x) => baseballNameKey(x) === key);
}

/** The restructure counter on the team's roster page ("Restructures 0/1"). */
export function restructuresLeft(counts: Record<string, { n: number; max?: number }>): number | undefined {
  const c = counts.Restructures;
  return c?.max !== undefined ? c.max - c.n : undefined;
}

/**
 * Move part of one season's salary to another (CBA, Contract Restructures: one a season, up to 50% of the year's salary,
 * one per contract, offseason only). Read first: nothing is posted when the team has none left this season, the page is
 * not Kyle's player or has no form, the years are not offered, the amount is over half the year's salary or not in
 * $10,000 steps, or the contract shows an earlier restructure (unless `allowAfterEarlier`). After the post the player
 * page is read again: `confirmed` only when the from-year fell and the to-year rose by the amount.
 */
export async function submitBaseballRestructure(raw: FodsBrowser, input: BaseballRestructureInput): Promise<BaseballRestructureResult> {
  const browser = guarded(raw, ["baseball-restructure"]);
  if (!browser.postForm) return { outcome: "failed", posted: false, reason: "this browser cannot send FODS's restructure form; nothing was posted" };
  const no = (reason: string): BaseballRestructureResult => ({ outcome: "failed", posted: false, playerId: input.fodsId, reason: `${reason}; nothing was posted` });
  if (input.fromYear === input.toYear) return no("the from and to years are the same");
  if (!Number.isInteger(input.amount) || input.amount <= 0 || input.amount % 10_000 !== 0) return no(`${money(input.amount)} is not a whole number of $10,000 steps`);

  const roster = parseBaseballRoster(await read(browser, `${FODS_ORIGIN}/baseball/roster/${input.teamId}`, "the roster page"));
  const left = restructuresLeft(roster.counts);
  if (left === undefined) return no("the roster page shows no restructure count");
  const used = `Restructures ${roster.counts.Restructures?.n}/${roster.counts.Restructures?.max}`;
  if (left <= 0) {
    if (restructureNames(roster.counts, input.player)) {
      // Already in (a request waiting on the commissioner, or done): never sent twice.
      const now = await readBaseballPlayer(browser, input.fodsId);
      const from = yearDollars(now.contract, input.fromYear) ?? 0;
      const to = yearDollars(now.contract, input.toYear) ?? 0;
      return {
        outcome: "confirmed",
        posted: false,
        request: true,
        playerId: input.fodsId,
        from: { year: input.fromYear, before: from, after: from },
        to: { year: input.toYear, before: to, after: to },
        verifiedAt: new Date(),
        note: `FODS already counts ${input.player}'s restructure (${used}); nothing was sent again`,
      };
    }
    return no(`the team has used its restructure this season (${used})`);
  }
  if (!roster.players.some((p) => p.id === input.fodsId)) return no(`${input.player} is not on the team's roster page`);

  const before = await readBaseballPlayer(browser, input.fodsId);
  if (baseballNameKey(before.name) !== baseballNameKey(input.player)) return no(`the page names ${before.name}, not ${input.player}`);
  const form = before.restructure;
  if (!form) return no(`the page shows no restructure form for ${before.name}`);
  if (form.playerId !== input.fodsId || form.teamId !== input.teamId.toLowerCase()) return no(`the form is for ${form.playerId} on ${form.teamId}, not ${input.player} on the team`);
  if (!form.fromYears.includes(input.fromYear) || !form.toYears.includes(input.toYear)) return no(`the form offers ${form.fromYears.join(", ")} → ${form.toYears.join(", ")}, not ${input.fromYear} → ${input.toYear}`);
  const earlier = Object.entries(before.contract).filter(([, v]) => typeof v === "number" && v < 0);
  if (earlier.length && !input.allowAfterEarlier) return no(`${before.name}'s contract already shows ${earlier.map(([y, v]) => `${money(v as number)} in ${y}`).join(", ")}, the mark of an earlier restructure, and the CBA allows one per contract (ask the commissioner first)`);
  const fromBefore = yearDollars(before.contract, input.fromYear);
  const toBefore = yearDollars(before.contract, input.toYear);
  if (fromBefore === undefined || fromBefore <= 0) return no(`${before.name} has no salary in ${input.fromYear} (${String(before.contract[String(input.fromYear)] ?? "--")})`);
  if (toBefore === undefined) return no(`${input.toYear} is ${String(before.contract[String(input.toYear)])} on his contract, not a salary year`);
  if (input.amount > fromBefore / 2) return no(`${money(input.amount)} is over half of his ${input.fromYear} salary (${money(fromBefore)})`);

  const fields = { player_id: input.fodsId, team_id: input.teamId.toLowerCase(), from_year: String(input.fromYear), to_year: String(input.toYear), amount: String(input.amount) };
  let answer: { message?: string; error?: string } = {};
  let status = 0;
  try {
    const r = await browser.postForm(BASEBALL_RESTRUCTURE_URL, fields, "multipart");
    status = r.status;
    try {
      answer = JSON.parse(r.html) as typeof answer;
    } catch {
      answer = {};
    }
  } catch {
    status = 0;
  }
  const after = await readBaseballPlayer(browser, input.fodsId).catch(() => undefined);
  const fromAfter = after ? yearDollars(after.contract, input.fromYear) : undefined;
  const toAfter = after ? yearDollars(after.contract, input.toYear) : undefined;
  if (fromAfter === fromBefore - input.amount && toAfter === toBefore + input.amount) {
    return {
      outcome: "confirmed",
      posted: true,
      playerId: input.fodsId,
      from: { year: input.fromYear, before: fromBefore, after: fromAfter },
      to: { year: input.toYear, before: toBefore, after: toAfter },
      verifiedAt: new Date(),
      note: `FODS shows ${before.name}'s ${input.fromYear} salary ${money(fromBefore)} → ${money(fromAfter)} and ${input.toYear} ${money(toBefore)} → ${money(toAfter)}${answer.message ? ` ("${answer.message.slice(0, 120)}")` : ""}`,
    };
  }
  // A request for the commissioner: the contract is as it was, and the roster's counter now names him (FODS's log: "submitted
  // a restructure request"). Confirmed as a request; his contract moves when the commissioner approves it.
  const rosterAfter = await read(browser, `${FODS_ORIGIN}/baseball/roster/${input.teamId}`, "the roster page")
    .then((h) => parseBaseballRoster(h))
    .catch(() => undefined);
  const leftAfter = rosterAfter ? restructuresLeft(rosterAfter.counts) : undefined;
  if (rosterAfter && leftAfter !== undefined && leftAfter < left && restructureNames(rosterAfter.counts, input.player)) {
    return {
      outcome: "confirmed",
      posted: true,
      request: true,
      playerId: input.fodsId,
      from: { year: input.fromYear, before: fromBefore, after: fromAfter ?? fromBefore },
      to: { year: input.toYear, before: toBefore, after: toAfter ?? toBefore },
      verifiedAt: new Date(),
      note: `FODS took the request to move ${money(input.amount)} of ${before.name}'s ${input.fromYear} salary to ${input.toYear} (Restructures ${rosterAfter.counts.Restructures?.n}/${rosterAfter.counts.Restructures?.max}, ${before.name})${answer.message ? ` ("${answer.message.slice(0, 120)}")` : ""}; his contract moves when the commissioner approves it`,
    };
  }
  if (after && fromAfter === fromBefore && toAfter === toBefore && answer.error) {
    // FODS said no and the contract did not move: a clean refusal, nothing changed.
    return { outcome: "failed", posted: false, playerId: input.fodsId, reason: `FODS refused it: "${answer.error.slice(0, 200)}"; the contract is unchanged` };
  }
  return { outcome: "failed", posted: true, playerId: input.fodsId, reason: after ? `the player page does not show the move (${input.fromYear} ${money(fromAfter ?? 0)}, ${input.toYear} ${money(toAfter ?? 0)}; HTTP ${status}${answer.error ? `, "${answer.error.slice(0, 120)}"` : ""})` : `the player page could not be read after the post (HTTP ${status})` };
}
