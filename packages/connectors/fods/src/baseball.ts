/**
 * FODS's baseball side, read only (Kyle, Dec 10 2026: "i have my baseball team now", the Gwinnett Stripers in the
 * Moneyball Dynasty AAA league; Dec 10: "start on 1", the baseball GM desk; docs/BASEBALL-DESK.md). The pages live
 * under `/baseball/`, the four baseball leagues (MLB, AAA, AA, High A) told apart by `league_id`; the NBA side is never
 * read for it (Kyle: "make sure its the baseball one"). Every parser here was written against Kyle's real pages of
 * Dec 10 2026 (fixtures/baseball/fods/), read in his own signed-in browser. Nothing here writes: the desk's browser is
 * the read-only cloud browser, whose every POST is refused.
 *
 * The pages: a team's roster (`/baseball/roster/<team uuid>`: owner, the counts bar, the financials by year, a table
 * per roster unit with each player's contract by year), the transaction log (`/baseball/activity`, newest first, up
 * to 500 rows, times in UTC), the pending free-agent bids, the waiver wire, the trade block, the league calendar by
 * year, and the offseason pages (team control, team options, qualifying offers, arbitration, the draft room, the Rule V
 * draft, the draft lottery), read as their state: the page's words and its tables, so a window opening shows as a
 * change even before its layout is known.
 */
import { type HTMLElement, parse } from "node-html-parser";
import { FODS_ORIGIN } from "./browser";

/** FODS's baseball leagues (the `league_id` select on every baseball page). */
export const BASEBALL_LEAGUE_IDS = {
  MLB: "11111111-1111-1111-1111-111111111111",
  AAA: "22222222-2222-2222-2222-222222222222",
  AA: "33333333-3333-3333-3333-333333333333",
  "High A": "44444444-4444-4444-4444-444444444444",
} as const;

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

function withQuery(path: string, q: Record<string, string | undefined>): string {
  const u = new URL(path, FODS_ORIGIN);
  for (const [k, v] of Object.entries(q)) if (v !== undefined) u.searchParams.set(k, v);
  return u.toString();
}

/** The addresses the desk reads (site-relative paths on FODS's own origin). */
export const baseballUrls = {
  home: () => `${FODS_ORIGIN}/baseball`,
  roster: (teamId: string) => `${FODS_ORIGIN}/baseball/roster/${teamId}`,
  activity: (leagueId: string) => withQuery("/baseball/activity", { league_id: leagueId, transaction_type: "" }),
  pendingBids: (leagueId: string) => withQuery("/baseball/bids/pending", { league_id: leagueId }),
  waivers: (leagueId: string) => withQuery("/baseball/waivers", { league_id: leagueId }),
  tradeBlock: (leagueId: string) => withQuery("/baseball/trade-block", { league_id: leagueId }),
  calendar: (leagueId: string, year: number) => withQuery("/baseball/calendar", { league_id: leagueId, year: String(year) }),
  standings: (leagueId: string, year: number) => withQuery("/baseball/standings", { league_id: leagueId, year: String(year) }),
  teamControl: () => `${FODS_ORIGIN}/baseball/team-control`,
  teamOptions: () => `${FODS_ORIGIN}/baseball/team-options`,
  qualifyingOffers: () => `${FODS_ORIGIN}/baseball/qualifying-offers`,
  arbitration: () => `${FODS_ORIGIN}/baseball/arbitration`,
  draftRoom: () => `${FODS_ORIGIN}/baseball/draft-room`,
  rule5: (leagueId: string) => withQuery("/baseball/rule5-draft", { league_id: leagueId }),
  /** The Rule V Eligible list the room's page links to (Jan 2027: the commissioner is adding the draft to AAA). */
  rule5Eligible: (leagueId: string) => withQuery("/baseball/rule5/eligible", { league_id: leagueId }),
  lottery: (leagueId: string) => withQuery("/baseball/fypd-lottery", { league_id: leagueId }),
} as const;

const clean = (s: string | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
const txt = (el: HTMLElement | null | undefined) => clean(el?.text);

/** "$12,000,000" → 12000000, "$-15,391,119" → -15391119; anything else undefined. */
export function baseballDollars(s: string): number | undefined {
  const m = clean(s).match(/^\$\s*(-?[\d,]+)$/);
  return m ? Number(m[1]!.replace(/,/g, "")) : undefined;
}

/** A year cell of a contract: dollars, or FODS's word for the year ("TC", "ARB1" for "ARB 1" or "$ARB 1", "UFA", "R5"); null for "--". */
export type ContractCell = number | string | null;
export function contractCell(s: string): ContractCell {
  const t = clean(s);
  if (!t || t === "--" || t === "—") return null;
  const d = baseballDollars(t);
  if (d !== undefined) return d;
  return t.replace(/^\$/, "").replace(/^ARB\s*(\d)$/i, "ARB$1").toUpperCase();
}

/** The main part of a page (FODS wraps every page's content in `<main>`). */
function mainOf(html: string): HTMLElement {
  const root = parse(html);
  return root.querySelector("main") ?? root;
}

/**
 * A table's header texts. The column a FODS list is sorted by carries an arrow ("Name ▲", read Dec 22 2026), which is
 * dropped: with it the roster's money table ("Year ▲") read as no table at all (audit R-02).
 */
function headers(table: HTMLElement): string[] {
  return table.querySelectorAll("thead th").map((th) => clean(txt(th).replace(/[\u25B2-\u25BF\u2191\u2193\u21E7\u21E9]/g, "")));
}

function bodyRows(table: HTMLElement): HTMLElement[] {
  const tbody = table.querySelector("tbody");
  return (tbody ?? table).querySelectorAll("tr").filter((tr) => tr.querySelectorAll("td").length > 0);
}

function linkId(el: HTMLElement | null | undefined, kind: "player" | "team"): string | undefined {
  const href = el?.querySelectorAll("a").map((a) => a.getAttribute("href") ?? "").find((h) => (kind === "player" ? /\/player\//.test(h) : /team_id=|\/roster\//.test(h)));
  return href?.match(UUID_RE)?.[0]?.toLowerCase();
}

/* ------------------------------------------------------------------ roster ------------------------------------------------------------------ */

export type BaseballRosterStatus = "active" | "forty-minors" | "minors" | "il" | "restricted" | "other";

export interface BaseballRosterPlayer {
  /** FODS player uuid (`data-player-id`). */
  id: string;
  name: string;
  /** FODS's "MiLB" badge on the name (`data-milb="1"`). */
  milb: boolean;
  positions: string[];
  /** The real club as FODS shows it ("LAD", "(N/A)"). */
  mlbTeam?: string;
  /** FODS's fantasy points this season; undefined where it shows "--". */
  fpts?: number;
  status: BaseballRosterStatus;
  /** FODS's own words ("Active (26-Man)", "40-Man (Minors)"). */
  statusText: string;
  /** Set when neither the status text nor the section said where he is: `status` is then "other", not a guess (audit B-28). */
  statusUnrecognised?: true;
  /** The roster section's title ("26-Man Roster"). */
  section: string;
  /** The "Opts" column ("0yr / 0s"). */
  options?: string;
  /** Year → contract cell, from the page's year columns (2026 …). Years showing "--" are left out. */
  contract: Record<string, ContractCell>;
}

export interface BaseballRosterPage {
  team: string;
  owner?: string;
  isbpBalance?: number;
  milbBalance?: number;
  /** The counts bar: "25/26" → { n: 25, max: 26 }; "Minors 80" → { n: 80 }. */
  counts: Record<string, { n: number; max?: number; note?: string }>;
  /** The financials table by row label ("Active Payroll", "Dead Cap", "Total Payroll", "Luxury Tax Limit", "Tax Space (+/-)"), year → dollars. */
  financials: Record<string, Record<string, number>>;
  years: string[];
  players: BaseballRosterPlayer[];
  deadCap: Array<{ player: string; year: number; amount?: number; note?: string }>;
  /** Each roster section's title with its player rows, or the words it shows when it has none. */
  sections: Array<{ title: string; players: number; empty?: string }>;
  /** The Propose Trade link's team id on another team's page; undefined on Kyle's own. */
  teamId?: string;
}

/** The injured list by its own words (audit B-28): "IL", "10-Day IL", "60-day IL", "Injured List", "Injured". */
const IL_WORDS = /\bIL\b|\bInjured\b/i;
const STATUS_OF: Array<[RegExp, BaseballRosterStatus]> = [
  [/^Active\b/i, "active"],
  [/^40-Man\b/i, "forty-minors"],
  [/^Minors\b/i, "minors"],
  [/Restricted|Suspended/i, "restricted"],
];

/**
 * A roster row's status from its status text and its section's title. The injured-list words decide first, wherever
 * they stand in the text ("40-Man (10-Day IL)" is on the IL, not in the 40-man's minors: audit B-28), then the "Injured
 * List" section, then the text's first word. `recognised` is false when nothing matched: the status is then "other"
 * (left out of the pickups and roster moves), never a guess.
 */
export function baseballRosterStatus(statusText: string, sectionTitle: string): { status: BaseballRosterStatus; recognised: boolean } {
  if (IL_WORDS.test(statusText)) return { status: "il", recognised: true };
  if (/Injured/i.test(sectionTitle)) return { status: "il", recognised: true };
  const hit = STATUS_OF.find(([re]) => re.test(statusText.trim()));
  return hit ? { status: hit[1], recognised: true } : { status: "other", recognised: false };
}

function countOf(raw: string): { n: number; max?: number; note?: string } | undefined {
  const m = raw.match(/(-?\d+)\s*(?:\/\s*(\d+))?/);
  if (!m) return undefined;
  return { n: Number(m[1]), ...(m[2] ? { max: Number(m[2]) } : {}) };
}

/** A page read as a roster that is not one (no team, no money table or no player): never read as an empty roster. */
export class BaseballRosterUnreadError extends Error {
  constructor(missing: string[]) {
    super(`FODS's roster page did not read as a roster (no ${missing.join(", no ")}): another page, or FODS changed its layout`);
    this.name = "BaseballRosterUnreadError";
  }
}

/**
 * A team's roster page (`/baseball/roster/<uuid>`): Kyle's own (a drag-handle column first) or another team's. Throws
 * `BaseballRosterUnreadError` when it finds no team name, no money table or no player (audit R-02: such a page read as a
 * roster of nobody with no payroll, and the day's bids stopped in silence).
 */
export function parseBaseballRoster(html: string): BaseballRosterPage {
  const main = mainOf(html);
  const header = main.querySelector(".team-header");
  const team = txt(header?.querySelector("h2")) || txt(main.querySelector("h2"));
  const ownerLine = header?.querySelectorAll("p").map((p) => txt(p)).find((t) => /Owner:/.test(t)) ?? "";
  const owner = ownerLine.match(/Owner:\s*([^|]+?)\s*(\||$)/)?.[1];
  const isbp = ownerLine.match(/ISBP Balance:\s*(\$[-\d,]+)/)?.[1];
  const milb = ownerLine.match(/MiLB Balance:\s*(\$[-\d,]+)/)?.[1];

  const counts: BaseballRosterPage["counts"] = {};
  for (const item of main.querySelectorAll(".roster-count-item")) {
    const label = txt(item.querySelector(".roster-count-label"));
    const valueEl = item.querySelector(".roster-count-value");
    const c = countOf(txt(valueEl));
    if (!label || !c) continue;
    const note = valueEl?.getAttribute("title");
    counts[label] = { ...c, ...(note ? { note: clean(note) } : {}) };
  }

  const financials: BaseballRosterPage["financials"] = {};
  let years: string[] = [];
  const finTable = main.querySelectorAll("table").find((t) => headers(t)[0] === "Year");
  if (finTable) {
    years = headers(finTable).slice(1);
    for (const tr of bodyRows(finTable)) {
      const cells = tr.querySelectorAll("td").map((td) => txt(td));
      const label = cells[0];
      if (!label) continue;
      const row: Record<string, number> = {};
      cells.slice(1).forEach((c, i) => {
        const d = baseballDollars(c);
        if (d !== undefined && years[i]) row[years[i]!] = d;
      });
      financials[label] = row;
    }
  }

  const players: BaseballRosterPlayer[] = [];
  const deadCap: BaseballRosterPage["deadCap"] = [];
  const sections: BaseballRosterPage["sections"] = [];
  for (const sec of main.querySelectorAll(".roster-section")) {
    const title = txt(sec.querySelector(".section-title") ?? sec.querySelector("h2"));
    const table = sec.querySelector("table");
    if (!table) {
      sections.push({ title, players: 0, empty: clean(sec.querySelectorAll("p").map((p) => txt(p)).join(" ")) });
      continue;
    }
    const hdr = headers(table);
    if (hdr[0] === "Player" && hdr.includes("Amount")) {
      for (const tr of bodyRows(table)) {
        const c = tr.querySelectorAll("td").map((td) => txt(td));
        if (c.length < 3) continue;
        deadCap.push({ player: c[0]!, year: Number(c[1]), ...(baseballDollars(c[2]!) !== undefined ? { amount: baseballDollars(c[2]!) } : {}), ...(c[3] ? { note: c[3] } : {}) });
      }
      sections.push({ title, players: 0 });
      continue;
    }
    const iName = hdr.indexOf("Name");
    if (iName < 0) {
      sections.push({ title, players: 0 });
      continue;
    }
    let n = 0;
    for (const tr of bodyRows(table)) {
      const id = (tr.getAttribute("data-player-id") ?? "").toLowerCase();
      if (!UUID_RE.test(id)) continue;
      const tds = tr.querySelectorAll("td");
      const at = (h: string) => {
        const i = hdr.indexOf(h);
        return i >= 0 && tds[i] ? txt(tds[i]) : "";
      };
      const nameCell = tds[iName];
      const name = txt(nameCell?.querySelector("a")) || at("Name").replace(/\s*MiLB$/, "");
      const statusText = at("Status");
      const read = baseballRosterStatus(statusText, title);
      const fpts = Number(at("FPTS"));
      const contract: Record<string, ContractCell> = {};
      for (const y of hdr.filter((h) => /^\d{4}$/.test(h))) {
        const v = contractCell(at(y));
        if (v !== null) contract[y] = v;
      }
      players.push({
        id,
        name,
        milb: tr.getAttribute("data-milb") === "1",
        positions: at("Pos").split(",").map((p) => p.trim()).filter(Boolean),
        ...(at("MLB") ? { mlbTeam: at("MLB") } : {}),
        ...(at("FPTS") && at("FPTS") !== "--" && Number.isFinite(fpts) ? { fpts } : {}),
        status: read.status,
        statusText,
        ...(read.recognised ? {} : { statusUnrecognised: true as const }),
        section: title,
        ...(at("Opts") ? { options: at("Opts") } : {}),
        contract,
      });
      n++;
    }
    sections.push({ title, players: n });
  }
  const missing = [...(team ? [] : ["team name"]), ...(finTable ? [] : ["money table"]), ...(players.length ? [] : ["player"])];
  if (missing.length) throw new BaseballRosterUnreadError(missing);
  const teamId = linkId(header, "team");
  return {
    team,
    ...(owner ? { owner: clean(owner) } : {}),
    ...(isbp && baseballDollars(isbp) !== undefined ? { isbpBalance: baseballDollars(isbp) } : {}),
    ...(milb && baseballDollars(milb) !== undefined ? { milbBalance: baseballDollars(milb) } : {}),
    counts,
    financials,
    years,
    players,
    deadCap,
    sections,
    ...(teamId ? { teamId } : {}),
  };
}

/* ----------------------------------------------------------------- activity ----------------------------------------------------------------- */

export interface BaseballActivity {
  /** ISO time (FODS shows UTC: "Dec 11, 2026 2:40 AM"). */
  at: string;
  /** "Added Player", "Dropped Player", "Roster Move", "Trade". */
  type: string;
  /** The league's short name ("AAA"). */
  league: string;
  team: string;
  details: string;
}

const MONTHS: Record<string, number> = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };

/** "Dec 11, 2026 2:40 AM" (UTC) → ISO; undefined when it does not read. */
export function activityTime(s: string): string | undefined {
  const m = clean(s).match(/^([A-Z][a-z]{2})\w*\s+(\d{1,2}),\s*(\d{4})\s+(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (!m || MONTHS[m[1]!] === undefined) return undefined;
  let h = Number(m[4]) % 12;
  if (m[6]!.toUpperCase() === "PM") h += 12;
  return new Date(Date.UTC(Number(m[3]), MONTHS[m[1]!]!, Number(m[2]), h, Number(m[5]))).toISOString();
}

/** The transaction log (`/baseball/activity`), newest first. A row whose time does not read is left out. */
export function parseBaseballActivity(html: string): BaseballActivity[] {
  const main = mainOf(html);
  const table = main.querySelectorAll("table").find((t) => headers(t).join("|") === "Date|Type|League|Team|Details");
  if (!table) return [];
  const out: BaseballActivity[] = [];
  for (const tr of bodyRows(table)) {
    const c = tr.querySelectorAll("td").map((td) => txt(td));
    const at = activityTime(c[0] ?? "");
    if (!at || c.length < 5) continue;
    out.push({ at, type: c[1]!, league: c[2]!, team: c[3]!, details: c[4]! });
  }
  return out;
}

/** One activity row's key: the same move read twice is one move. */
export const activityKey = (a: BaseballActivity) => `${a.at}|${a.team}|${a.details}`;

/* ------------------------------------------------------------ market: bids, waivers, trade block ------------------------------------------------------------ */

/** A generic table row: the header's words → the cell's text, and the first player link's id. */
export interface BaseballTableRow {
  cells: Record<string, string>;
  playerId?: string;
}

function tableRows(table: HTMLElement): BaseballTableRow[] {
  const hdr = headers(table);
  return bodyRows(table)
    .map((tr) => {
      const tds = tr.querySelectorAll("td");
      if (tds.length === 1 && tds[0]!.getAttribute("colspan")) return undefined; // "No players currently on waivers…"
      const cells: Record<string, string> = {};
      tds.forEach((td, i) => {
        if (hdr[i]) cells[hdr[i]!] = txt(td);
      });
      const playerId = linkId(tr, "player");
      return { cells, ...(playerId ? { playerId } : {}) };
    })
    .filter((r): r is BaseballTableRow => !!r);
}

/** The pending free-agent bids for one league (`/baseball/bids/pending?league_id=`): one row per player. */
export function parsePendingBids(html: string): BaseballTableRow[] {
  const table = mainOf(html).querySelectorAll("table").find((t) => headers(t).includes("High Bidder"));
  return table ? tableRows(table) : [];
}

/** The waiver wire for one league (`/baseball/waivers?league_id=`). */
export function parseWaivers(html: string): BaseballTableRow[] {
  const table = mainOf(html).querySelectorAll("table").find((t) => headers(t).includes("Expires"));
  return table ? tableRows(table) : [];
}

export interface BaseballTradeBlockEntry {
  team: string;
  teamId?: string;
  playerId?: string;
  name: string;
  positions: string[];
  mlbTeam?: string;
  /** Year → contract cell for the page's three year columns. */
  contract: Record<string, ContractCell>;
  notes?: string;
}

/** The trade block for one league (`/baseball/trade-block?league_id=`): each team's block with its notes. */
export function parseTradeBlock(html: string): BaseballTradeBlockEntry[] {
  const out: BaseballTradeBlockEntry[] = [];
  for (const block of mainOf(html).querySelectorAll(".trade-block-team")) {
    const team = txt(block.querySelector(".team-header h3"));
    const teamId = linkId(block.querySelector(".team-header"), "team");
    const table = block.querySelector("table");
    if (!table) continue;
    const hdr = headers(table);
    for (const r of tableRows(table)) {
      const contract: Record<string, ContractCell> = {};
      for (const y of hdr.filter((h) => /^\d{4}$/.test(h))) {
        const v = contractCell(r.cells[y] ?? "");
        if (v !== null) contract[y] = v;
      }
      out.push({
        team,
        ...(teamId ? { teamId } : {}),
        ...(r.playerId ? { playerId: r.playerId } : {}),
        name: r.cells.Player ?? "",
        positions: (r.cells.Pos ?? "").split(",").map((p) => p.trim()).filter(Boolean),
        ...(r.cells["MLB Team"] ? { mlbTeam: r.cells["MLB Team"] } : {}),
        contract,
        ...(r.cells.Notes ? { notes: r.cells.Notes } : {}),
      });
    }
  }
  return out;
}

/* --------------------------------------------------------------- calendar and states --------------------------------------------------------------- */

export interface BaseballCalendar {
  year?: number;
  dates: Array<{ date: string; event: string; when: string }>;
  /** The page's words when it lists no date ("No dates set for 2027 yet."). */
  empty?: string;
}

/** The league calendar for one year (`/baseball/calendar?league_id=&year=`). */
export function parseBaseballCalendar(html: string): BaseballCalendar {
  const main = mainOf(html);
  const year = Number(main.querySelectorAll("select[name=year] option").find((o) => o.getAttribute("selected") !== undefined)?.getAttribute("value")) || Number(txt(main.querySelector("h2")).match(/(\d{4})/)?.[1]) || undefined;
  const table = main.querySelectorAll("table").find((t) => headers(t).join("|") === "Date|Event|When");
  const dates = table ? tableRows(table).map((r) => ({ date: r.cells.Date ?? "", event: r.cells.Event ?? "", when: r.cells.When ?? "" })).filter((d) => d.date && d.event) : [];
  const empty = dates.length ? undefined : clean(main.querySelectorAll("p").map((p) => txt(p)).join(" ")) || undefined;
  return { ...(year ? { year } : {}), dates, ...(empty ? { empty } : {}) };
}

/** One team's row on FODS's standings page (Division view): its league and division are the headings above its table. */
export interface BaseballStandingsRow {
  team: string;
  teamId?: string;
  league: string;
  division: string;
  w: number;
  l: number;
  t?: number;
  pct?: number;
  gb?: number;
  pf?: number;
  seed?: string;
}

export interface BaseballStandings {
  season?: number;
  settled?: number;
  rows: BaseballStandingsRow[];
}

/**
 * FODS's /baseball/standings (Division view): each table under its league (`h3.bb-sub-head`) and division
 * (`h4.bb-div-name`) headings, read by its headers (Team, W, L, T when any team has a tie, Pct, GB, PF); "—" for the
 * leader's GB reads 0, a playoff tag (`bb-tag t-bye|t-div|t-wc`) or row class (`seed-*`) its seed.
 */
export function parseBaseballStandings(html: string): BaseballStandings {
  const main = mainOf(html);
  const season = Number(main.querySelector("input[name=year]")?.getAttribute("value")) || Number(txt(main.querySelector("h2")).match(/(\d{4})/)?.[1]) || undefined;
  const settledText = clean(main.text).match(/Computed from ([\d,]+) settled matchups?/i)?.[1];
  const rows: BaseballStandingsRow[] = [];
  let league = "";
  let division = "";
  const n = (s: string | undefined) => {
    const v = clean(s).replace(/,/g, "");
    if (!v || v === "—" || v === "-") return undefined;
    const x = Number(v);
    return Number.isFinite(x) ? x : undefined;
  };
  for (const el of main.querySelectorAll("h3, h4, table")) {
    const cls = el.getAttribute("class") ?? "";
    if (el.tagName === "H3" && /bb-sub-head/.test(cls)) league = txt(el);
    else if (el.tagName === "H4" && /bb-div-name/.test(cls)) division = txt(el);
    else if (el.tagName === "TABLE") {
      const hs = headers(el);
      const at = (h: string) => hs.indexOf(h);
      if (at("Team") < 0 || at("W") < 0 || at("L") < 0) continue;
      for (const tr of bodyRows(el)) {
        const tds = tr.querySelectorAll("td");
        if (tds.length < hs.length) continue;
        const cell = tds[at("Team")]!;
        for (const tag of cell.querySelectorAll(".bb-tag, .clinch-mark")) tag.remove();
        const team = txt(cell);
        const w = n(txt(tds[at("W")]));
        const l = n(txt(tds[at("L")]));
        if (!team || w === undefined || l === undefined) continue;
        const logo = tr.querySelector("img")?.getAttribute("src")?.match(/team-logo\/([^/?#]+)/)?.[1];
        const seed = (tr.getAttribute("class") ?? "").match(/seed-(\w+)/)?.[1];
        const t = at("T") >= 0 ? n(txt(tds[at("T")])) : undefined;
        const pct = at("Pct") >= 0 ? n(txt(tds[at("Pct")])) : undefined;
        const gbText = at("GB") >= 0 ? clean(txt(tds[at("GB")])) : "";
        const gb = gbText === "—" || gbText === "-" ? 0 : n(gbText);
        const pf = at("PF") >= 0 ? n(txt(tds[at("PF")])) : undefined;
        rows.push({ team, ...(logo ? { teamId: logo } : {}), league, division, w, l, ...(t !== undefined ? { t } : {}), ...(pct !== undefined ? { pct } : {}), ...(gb !== undefined ? { gb } : {}), ...(pf !== undefined ? { pf } : {}), ...(seed ? { seed } : {}) });
      }
    }
  }
  return { ...(season ? { season } : {}), ...(settledText ? { settled: Number(settledText.replace(/,/g, "")) } : {}), rows };
}

/**
 * One offseason page as its state: its title, its words (the forms' and selects' own text left out, countdowns cut) and
 * its tables. The words change when a window opens, closes or gets its amount; the tables hold the rows to act on.
 */
export interface BaseballPageState {
  title: string;
  text: string;
  /** The same words line by line, as the page's blocks break them (a heading, a paragraph): what a change is told by. */
  lines: string[];
  tables: Array<{ headers: string[]; rows: BaseballTableRow[] }>;
}

export function baseballPageState(html: string): BaseballPageState {
  const main = mainOf(html);
  const title = txt(main.querySelector("h1") ?? main.querySelector("h2"));
  for (const drop of main.querySelectorAll("form, select, dialog, button, .button, script, style")) drop.remove();
  const tables = main.querySelectorAll("table").map((t) => ({ headers: headers(t), rows: tableRows(t) }));
  for (const t of main.querySelectorAll("table")) t.remove();
  const noCountdown = (t: string) => t.replace(/\b\d+h \d+m left\b/g, "").replace(/\s+/g, " ").trim();
  const text = noCountdown(txt(main));
  const lines = main.structuredText.split("\n").map(noCountdown).filter(Boolean);
  return { title, text, lines, tables };
}
