/**
 * Read part: salaries. FODS renders every cap page on the server: the summary stats (space to each line, billing, the
 * MLE and BAE), each roster unit as a table (`<section class="tc-unit">`: ACTIVE-15, GL, ...) with one column per
 * season and each year's cell colour-coded by contract type, and the draft picks with their Stepien status.
 *
 * `parseMyTeamPage` is verified on Kyle's real My Team page of Oct 20 2026 (fixtures/hawks/fods/my-team-2026-10-20.html).
 * `parseRostersPage` (all 30 franchises, `/nba/league/rosters`) reads the League Index cards (verified per read).
 * `parseCapTablePage` (`/nba/team/<uuid>/cap-table`) reads the page's own layout, checked on the real pages of Nov 21
 * 2026 (fixtures/hawks/fods/cap-table-hawks-2026-11-21.html, which agrees with My Team on every contract): one table, a
 * header row per section (Main Roster, Two-Way, G-League, Dead Money), ten season columns cut down to the $0.1M, each
 * cell's text colour its kind by the page's legend, and a Year Total row; each page checks itself (`check`).
 */
import { type HTMLElement, parse } from "node-html-parser";

export type FodsUnit = "active" | "g-league" | "two-way" | "ir" | "other";
export type FodsYearKind = "team-option" | "player-option" | "qualifying-offer" | "qo-extended" | "cap-hold" | "ufa-year" | "delayed";

/** The colour key on FODS's cap tables (the border colour of a year's cell). */
export const FODS_YEAR_COLOURS: Record<string, FodsYearKind> = {
  E23B3B: "team-option",
  F2851F: "player-option",
  E83E8C: "qualifying-offer",
  F4C20D: "qo-extended",
  "17A2B8": "cap-hold",
  "3FA34D": "ufa-year",
  "9333EA": "delayed",
};

export interface FodsContractYear {
  /** "2026-27". */
  season: string;
  /** Dollars; null where the contract has ended ("—"). */
  salary: number | null;
  kind?: FodsYearKind;
}

export interface FodsContract {
  /** FODS player uuid. */
  id: string;
  name: string;
  /** The real NBA team's code as FODS shows it ("IND"). */
  nbaTeam?: string;
  /** "G", "F,C"... */
  position?: string;
  /** Tags beside the name ("UP/DOWN ELIG"). */
  tags: string[];
  unit: FodsUnit;
  /** This season's salary (the first season column); null when none. */
  salary: number | null;
  years: FodsContractYear[];
  /** How the team got him, as the cap table shows it ("Draft", "Trade", "FA Signing"); the cap table only. */
  acquired?: string;
}

/** A dead-money row on a cap table: the name and the years still owed. */
export interface FodsDeadMoney {
  name: string;
  years: FodsContractYear[];
}

/** A cap table's own check: its contract count and its first season's Year Total against the rows it listed. */
export interface FodsCapTableCheck {
  /** "17 CONTRACTS" in the section header. */
  shownContracts?: number;
  /** The player rows read. */
  contracts: number;
  season?: string;
  /** The Year Total for the first season. */
  yearTotal?: number;
  /** The sum of the rows that count toward it (the cells, each cut down to the $0.1M). */
  listed: number;
  /** The count matches and the sum is under the Year Total by less than the cells' cut ($100,000 a row). */
  ok: boolean;
  problems: string[];
}

export interface FodsUnitTable {
  /** The unit's code and title as FODS shows them ("ACTIVE-15", "Active Roster"). */
  code: string;
  title: string;
  unit: FodsUnit;
  /** The table's total row by season, when it has one (the active unit does). */
  totals?: number[];
  contracts: FodsContract[];
}

export interface FodsPick {
  year: number;
  round: 1 | 2;
  /** The originating team's code. */
  from: string;
  /** FODS's Stepien column ("✓ TRADEABLE", or the lock text; blank for 2nds). */
  stepien?: string;
  /** True only for FODS's known "✓ TRADEABLE" token; any other text is false (not known to be tradeable). */
  tradeable?: boolean;
  note?: string;
}

export interface FodsCapPage {
  team?: string;
  /** "2026-27", from the financial status header. */
  season?: string;
  /** The seasons of the salary columns, in order. */
  seasons: string[];
  /** Payroll as FODS counts it: the active unit's total for the first season. */
  payroll?: number;
  /** Space to each line as FODS shows it (negative = over). */
  space: { softCap?: number; luxuryTax?: number; apron1?: number; apron2?: number };
  gLeagueBudget?: number;
  capLevel?: string;
  paidUpTo?: number;
  needBilling?: boolean;
  freeCapSpace?: boolean;
  mle?: { used?: number; remaining?: number; status?: string };
  bae?: { used?: number; remaining?: number; status?: string };
  tradeRestrictions: string[];
  /** Roster capacity meters: "15-MAN ROSTER" → 13 of 15. */
  capacity: Record<string, { used: number; max: number }>;
  units: FodsUnitTable[];
  picks: FodsPick[];
  /** The cap table only: the dead money, the Year Total by season, the page's own check. */
  deadMoney?: FodsDeadMoney[];
  yearTotals?: Array<number | null>;
  check?: FodsCapTableCheck;
}

export class FodsCapPageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FodsCapPageError";
  }
}

const clean = (s: string | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
const txt = (el: HTMLElement | null | undefined) => clean(el?.text);

/** "$-34,485,757" / "-$1,000" / "$100,000" → dollars; "—" and blanks → null. */
export function dollars(raw: string | undefined): number | null {
  const s = clean(raw).replace(/[,\s]/g, "");
  const m = s.match(/^(-)?\$(-)?(\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const v = Number(m[3]);
  return m[1] || m[2] ? -v : v;
}

/** "'26-'27" → "2026-27". */
function seasonOf(header: string): string | undefined {
  const m = clean(header).match(/^'?(\d{2})\s*-\s*'?(\d{2})$/);
  return m ? `20${m[1]}-${m[2]}` : undefined;
}

function unitOf(code: string, title: string): FodsUnit {
  const s = `${code} ${title}`.toUpperCase();
  if (/TWO[- ]?WAY|\bTW\b/.test(s)) return "two-way";
  if (/G-?LEAGUE|\bGL\b/.test(s)) return "g-league";
  if (/INJUR|\bIR\b/.test(s)) return "ir";
  if (/ACTIVE|15-MAN/.test(s)) return "active";
  return "other";
}

function yearKind(cell: HTMLElement): FodsYearKind | undefined {
  const style = cell.getAttribute("style") ?? "";
  const m = style.match(/border:\s*1px solid #([0-9A-Fa-f]{6})/);
  return m ? FODS_YEAR_COLOURS[m[1]!.toUpperCase()] : undefined;
}

/** One player row: the player link's cell, the position tag, then a cell per season. */
function contractRow(tr: HTMLElement, seasons: readonly string[], unit: FodsUnit): FodsContract | undefined {
  const link = tr.querySelector('a[href^="/nba/player/"]');
  const id = link?.getAttribute("href")?.match(/^\/nba\/player\/([0-9a-f-]{36})/i)?.[1];
  if (!link || !id) return undefined;
  const cells = tr.childNodes.filter((n): n is HTMLElement => (n as HTMLElement).tagName === "TD");
  const nameCell = cells.find((td) => td.querySelector('a[href^="/nba/player/"]'));
  const tags = (nameCell?.querySelectorAll("span.tc-tag") ?? []).map(txt).filter(Boolean);
  // The faint span after the name: the NBA team's code. FODS's tags sit in the same cell, before it ("TB" on a player on
  // the trade block, Dec 2026), so a tag span is never read as the team.
  const team = (nameCell?.querySelectorAll("span") ?? []).filter((s) => !s.classList.contains("tc-tag")).map(txt).find((t) => /^[A-Z]{2,4}$/.test(t));
  const idx = nameCell ? cells.indexOf(nameCell) : -1;
  const position = idx >= 0 ? txt(cells[idx + 1]?.querySelector("span.tc-tag")) || undefined : undefined;
  // The season cells by position, from the first one that reads as money, a dash or a blank (a column before them is
  // skipped), the action menu left out: a cell with other text ("UFA", "$2,000,000*") is no amount in its own season
  // instead of moving every later season one column left (audit of Nov 24 2026, needs-confirmation item 4).
  const after = cells.slice(idx + 2).filter((td) => !td.querySelector("details"));
  const found = after.findIndex((td) => /^(-?\$-?[\d,]+|—|-|)$/.test(txt(td)));
  // When the first season's own cell is the one with other text ("$1,000,000*"), the search above lands on the second
  // season and every later year moved one column left (audit, Dec 1 2026). Too few cells left for the seasons, with
  // enough in the row, means exactly that: the seasons are then the row's last cells.
  const first = found >= 0 && after.length - found < seasons.length && after.length >= seasons.length ? after.length - seasons.length : found;
  const moneyCells = first >= 0 ? after.slice(first, first + seasons.length) : [];
  const years: FodsContractYear[] = seasons.map((season, k) => {
    const cell = moneyCells[k];
    const kind = cell ? yearKind(cell) : undefined;
    return { season, salary: cell ? dollars(txt(cell)) : null, ...(kind ? { kind } : {}) };
  });
  return { id, name: txt(link), ...(team ? { nbaTeam: team } : {}), ...(position ? { position } : {}), tags, unit, salary: years[0]?.salary ?? null, years };
}

function seasonsOf(table: HTMLElement): string[] {
  return table.querySelectorAll("thead th").map((th) => seasonOf(txt(th))).filter((s): s is string => !!s);
}

function unitTable(section: HTMLElement): FodsUnitTable | undefined {
  const table = section.querySelector("table.tc-table");
  if (!table) return undefined;
  const code = txt(section.querySelector(".tc-unit__id"));
  const title = txt(section.querySelector(".tc-unit__title"));
  const unit = table.getAttribute("data-roster") === "active" ? "active" : unitOf(code, title);
  const seasons = seasonsOf(table);
  const totalRow = table.querySelectorAll("thead tr").find((tr) => /\bTotal\b/i.test(txt(tr)));
  const totals = totalRow ? totalRow.querySelectorAll("th").map((th) => dollars(txt(th))).filter((v): v is number => v !== null) : undefined;
  const contracts = table.querySelectorAll("tbody tr").map((tr) => contractRow(tr, seasons, unit)).filter((c): c is FodsContract => !!c);
  return { code, title, unit, ...(totals?.length ? { totals } : {}), contracts };
}

/** The value element right after a `.tc-stat__label` with this text. */
function stat(root: HTMLElement, label: string): string | undefined {
  const el = root.querySelectorAll(".tc-stat__label").find((l) => txt(l).toLowerCase() === label.toLowerCase());
  if (!el) return undefined;
  let next = el.nextElementSibling;
  while (next && !txt(next)) next = next.nextElementSibling;
  return next ? txt(next) : undefined;
}

/** The MLE / BAE box: its tag (status) and the Used / Remaining amounts. */
function exception(root: HTMLElement, label: string): FodsCapPage["mle"] {
  const el = root.querySelectorAll(".tc-stat__label").find((l) => txt(l) === label);
  const box = el?.parentNode?.parentNode as HTMLElement | undefined;
  if (!box) return undefined;
  const amount = (name: string) => {
    const l = box.querySelectorAll(".tc-stat__label").find((x) => txt(x) === name);
    const v = l?.nextElementSibling;
    return v ? dollars(txt(v)) ?? undefined : undefined;
  };
  const status = txt(box.querySelector(".tc-tag")) || undefined;
  return { used: amount("Used"), remaining: amount("Remaining"), ...(status ? { status } : {}) };
}

/**
 * FODS's tradeable token, exactly as the verified My Team page prints it ("✓ TRADEABLE"; the check mark optional). Only
 * this reads as tradeable: a substring test took "UNTRADEABLE" or "NON-TRADEABLE" for tradeable (audit BUG-046).
 */
const TRADEABLE_TOKEN = /^(?:✓\s*)?TRADEABLE$/i;

function picksOf(root: HTMLElement): FodsPick[] {
  const table = root.querySelectorAll("table.tc-table").find((t) => /^Draft\b/.test(txt(t.querySelector("thead th"))));
  if (!table) return [];
  const out: FodsPick[] = [];
  for (const tr of table.querySelectorAll("tbody tr")) {
    const [year, round, from, stepien, note] = tr.querySelectorAll("td").map(txt);
    const r = round === "1st" ? 1 : round === "2nd" ? 2 : undefined;
    if (!year || !/^\d{4}$/.test(year) || !r || !from) continue;
    const s = stepien && stepien !== "—" ? stepien : undefined;
    out.push({ year: Number(year), round: r, from, ...(s ? { stepien: s, tradeable: TRADEABLE_TOKEN.test(s) } : {}), ...(note ? { note } : {}) });
  }
  return out;
}

function capacityOf(root: HTMLElement): FodsCapPage["capacity"] {
  const out: FodsCapPage["capacity"] = {};
  for (const meter of root.querySelectorAll(".tc-meter")) {
    const label = txt(meter.parentNode?.querySelector("p") as HTMLElement | undefined);
    const m = txt(meter.querySelector(".tc-meter__count")).match(/^(\d+)\s*\/\s*(\d+)$/);
    if (label && m) out[label] = { used: Number(m[1]), max: Number(m[2]) };
  }
  return out;
}

const yesNo = (v: string | undefined) => (v === undefined ? undefined : /^YES$/i.test(v) ? true : /^NO$/i.test(v) ? false : undefined);
const money = (v: string | undefined) => dollars(v) ?? undefined;

/** Every cap-page section `parseMyTeamPage` and the cap table share. */
function capPage(html: string): FodsCapPage {
  const root = parse(html);
  const units = root.querySelectorAll("section.tc-unit").map(unitTable).filter((u): u is FodsUnitTable => !!u);
  const head = root.querySelectorAll(".tc-panel__head span").map(txt).find((t) => /^FINANCIAL STATUS/i.test(t));
  const active = units.find((u) => u.unit === "active");
  const seasons = active ? active.contracts[0]?.years.map((y) => y.season) ?? [] : [];
  return {
    team: txt(root.querySelector("h1.tc-page-header__title")) || undefined,
    season: head?.match(/(\d{4}-\d{2})/)?.[1],
    seasons,
    payroll: active?.totals?.[0],
    space: { softCap: money(stat(root, "Soft Cap Space")), luxuryTax: money(stat(root, "Lux Tax Space")), apron1: money(stat(root, "Apron #1 Space")), apron2: money(stat(root, "Apron #2 Space")) },
    gLeagueBudget: money(stat(root, "G-League Budget")),
    capLevel: stat(root, "Cap Level"),
    paidUpTo: money(stat(root, "Paid Up To")),
    needBilling: yesNo(stat(root, "Need Billing")),
    freeCapSpace: yesNo(stat(root, "Free Cap Space")),
    mle: exception(root, "Mid-Level Exception"),
    bae: exception(root, "Bi-Annual Exception"),
    tradeRestrictions: root.querySelectorAll("li").map(txt).filter((t) => /take back|salary|aggregat|apron/i.test(t)),
    capacity: capacityOf(root),
    units,
    picks: picksOf(root),
  };
}

/** Kyle's My Team page (`/nba/my-team`). Throws when the page has no active roster unit (not My Team, or signed out). */
export function parseMyTeamPage(html: string): FodsCapPage {
  const page = capPage(html);
  if (!page.units.some((u) => u.unit === "active")) throw new FodsCapPageError("no active roster unit on the page (not My Team, or FODS changed its layout)");
  return page;
}

/**
 * Why a parsed My Team page does not check out, else nothing: each roster meter ("15-MAN ROSTER" 13/15, "G-LEAGUE" 4/10,
 * "TWO-WAY UNIT", "INJURED RESERVE") against the player rows read in its unit (a unit with no section reads 0). The
 * meters sit above the units, so a page that ends early still shows them: Nov 22 2026, 11:39 PM PST, My Team came back
 * with 1 row of 13, no G-League unit and no picks under the whole page's meters and Total row, and the contracts board
 * was rebuilt from it (1 card of 17, the Nov 30 deadline gone). The recorded page of Oct 20 and the reads of Nov 21 pass.
 */
export function myTeamProblem(page: FodsCapPage): string | undefined {
  const meters = Object.entries(page.capacity).map(([label, m]) => ({ label, unit: unitOf(label, label), used: m.used }));
  if (!meters.some((m) => m.unit === "active")) return "My Team shows no 15-man roster meter (FODS changed its layout?)";
  const counted = meters
    .filter((m) => m.unit !== "other")
    .map((m) => ({ ...m, rows: page.units.filter((u) => u.unit === m.unit).reduce((n, u) => n + u.contracts.length, 0) }));
  const off = counted.filter((m) => m.rows !== m.used);
  // Audit #3: no read so far had a player on IR or a two-way, so whether FODS lists them in their own sections or in the
  // active table is unseen. The active table running over by exactly the IR / two-way players missing from their own
  // sections is that layout, not a page cut short (which reads fewer rows in all, never more).
  const active = off.filter((m) => m.unit === "active").reduce((n, m) => n + (m.rows - m.used), 0);
  const elsewhere = off.filter((m) => m.unit === "ir" || m.unit === "two-way");
  const missing = elsewhere.reduce((n, m) => n + (m.used - m.rows), 0);
  const inActiveTable = off.length > 0 && active > 0 && active === missing && elsewhere.every((m) => m.rows < m.used) && off.every((m) => m.unit === "active" || m.unit === "ir" || m.unit === "two-way");
  if (inActiveTable) return undefined;
  const problems = off.map((m) => `${m.label}: ${m.rows} player rows read, the meter says ${m.used}`);
  return problems.length ? `My Team does not check out (${problems.join("; ")})` : undefined;
}

/**
 * A cap table's money: "$24.1M" and "$950K" (the season cells, cut down to the $0.1M: $13,195,320 shows "$13.1M", so a
 * cell is at most $99,999 under the contract), "$22,000,000" (totals, dead money) → dollars; "—", "UFA" and blanks → null.
 */
export function capTableDollars(raw: string | undefined): number | null {
  const s = clean(raw).replace(/\s/g, "");
  const m = s.match(/^(-)?\$(\d+(?:\.\d+)?)([MK])$/i);
  if (m) {
    const v = Math.round(Number(m[2]) * (m[3]!.toUpperCase() === "M" ? 1_000_000 : 1_000));
    return m[1] ? -v : v;
  }
  return dollars(s);
}

/**
 * A season cell's kind on the cap table: its text colour, by the page's legend (the same colours as My Team's
 * borders). The legend gives green to "Cap Hold / UFA": a green cell with an amount is a cap hold, one reading "UFA"
 * a free-agent year with no hold.
 */
function capTableKind(cell: HTMLElement): FodsYearKind | undefined {
  const m = (cell.getAttribute("style") ?? "").match(/(?:^|;)\s*color:\s*#([0-9A-Fa-f]{6})/);
  const kind = m ? FODS_YEAR_COLOURS[m[1]!.toUpperCase()] : undefined;
  if (kind === "ufa-year" || kind === "cap-hold") return capTableDollars(txt(cell)) === null ? "ufa-year" : "cap-hold";
  return kind;
}

/** A section header row's unit ("Main Roster", "Two-Way — off-cap …", "G-League — …", "Dead Money"). */
function capTableSection(title: string): FodsUnit | "dead" {
  const t = title.toLowerCase();
  if (/dead money/.test(t)) return "dead";
  if (/main roster|active/.test(t)) return "active";
  return unitOf(title, title);
}

const SECTION_CODE: Record<FodsUnit | "dead", string> = { active: "MAIN", "g-league": "GL", "two-way": "2W", ir: "IR", other: "OTHER", dead: "DEAD" };

const tdsOf = (tr: HTMLElement) => tr.childNodes.filter((n): n is HTMLElement => (n as HTMLElement).tagName === "TD");
/** A cell's own text, without the elements inside it (the Year Total's "13p" under the amount, a section's note). */
const ownText = (el: HTMLElement) => clean(el.childNodes.filter((n) => n.nodeType === 3).map((n) => n.text).join(" ")) || txt(el);

/** One team's cap table (`/nba/team/<uuid>/cap-table`), checked on the real pages of Nov 21 2026. */
export function parseCapTablePage(html: string): FodsCapPage {
  const root = parse(html);
  const team = clean(txt(root.querySelector("h1.tc-page-header__title")).replace(/\s*Cap Table\s*$/i, "")) || undefined;
  const empty: FodsCapPage = { ...(team ? { team } : {}), seasons: [], space: {}, tradeRestrictions: [], capacity: {}, units: [], picks: [] };
  const table = root.querySelectorAll("table.tc-table").find((t) => /^Player$/i.test(txt(t.querySelector("thead th"))));
  if (!table) return empty;
  const seasons = table
    .querySelectorAll("thead th")
    .map((th) => txt(th))
    .map((t) => (/^\d{4}-\d{2}$/.test(t) ? t : seasonOf(t)))
    .filter((x): x is string => !!x);
  const yearsOf = (cells: HTMLElement[]): FodsContractYear[] =>
    seasons.map((season, k) => {
      const cell = cells[3 + k];
      const kind = cell ? capTableKind(cell) : undefined;
      return { season, salary: cell ? capTableDollars(txt(cell)) : null, ...(kind ? { kind } : {}) };
    });
  const units: FodsUnitTable[] = [];
  const deadMoney: FodsDeadMoney[] = [];
  let section: FodsUnit | "dead" = "active";
  let unitTable: FodsUnitTable | undefined;
  let yearTotals: Array<number | null> | undefined;
  for (const tr of table.querySelectorAll("tbody tr")) {
    const cells = tdsOf(tr);
    if (cells.length === 1 && cells[0]!.getAttribute("colspan")) {
      const title = ownText(cells[0]!);
      section = capTableSection(title);
      unitTable = undefined;
      if (section !== "dead") {
        unitTable = { code: SECTION_CODE[section], title, unit: section, contracts: [] };
        units.push(unitTable);
      }
      continue;
    }
    if (/^Year Total$/i.test(txt(cells[0]))) {
      yearTotals = seasons.map((_, k) => (cells[3 + k] ? capTableDollars(ownText(cells[3 + k]!)) : null));
      continue;
    }
    if (section === "dead") {
      const name = cells[0] ? ownText(cells[0]) : "";
      if (name) deadMoney.push({ name, years: yearsOf(cells) });
      continue;
    }
    const link = cells[0]?.querySelector('a[href^="/nba/player/"]');
    const id = link?.getAttribute("href")?.match(/^\/nba\/player\/([0-9a-f-]{36})/i)?.[1];
    if (!link || !id) continue;
    if (!unitTable) {
      unitTable = { code: SECTION_CODE[section], title: "Main Roster", unit: section, contracts: [] };
      units.push(unitTable);
    }
    const years = yearsOf(cells);
    const position = txt(cells[1]) || undefined;
    const acquired = txt(cells[2]);
    const tags = cells[0]!.querySelectorAll("span.tc-tag").map(txt).filter(Boolean);
    unitTable.contracts.push({ id, name: txt(link), ...(position ? { position } : {}), tags, unit: unitTable.unit, salary: years[0]?.salary ?? null, years, ...(acquired && acquired !== "—" ? { acquired } : {}) });
  }
  const active = units.find((u) => u.unit === "active");
  if (active && yearTotals) {
    const totals = yearTotals.filter((v): v is number => v !== null);
    if (totals.length) active.totals = totals;
  }
  // The page's own check: its count of contracts, and its first season's Year Total against the rows that count toward
  // it: the main roster, the dead money, and a two-way whose first season is his cap-hold year ("off-cap, except the
  // cap-hold year (the final, green year), which counts toward the cap and is included in the Year Total"; Brooklyn's
  // table of Nov 21 2026 failed its check on Justin Minaya's). The G-League unit is off the cap.
  const problems: string[] = [];
  const countText = root.querySelectorAll(".tc-section-header__count").map(txt).find((t) => /CONTRACTS?/i.test(t));
  const shown = countText ? Number(countText.match(/(\d+)/)?.[1]) : undefined;
  const contracts = units.reduce((n, u) => n + u.contracts.length, 0);
  if (shown !== undefined && shown !== contracts) problems.push(`${contracts} contracts read, the page says ${shown}`);
  const holds = units.filter((u) => u.unit === "two-way").flatMap((u) => u.contracts).filter((c) => c.years[0]?.kind === "cap-hold");
  const counted = [...(active?.contracts ?? []).map((c) => c.years[0]?.salary ?? 0), ...holds.map((c) => c.years[0]?.salary ?? 0), ...deadMoney.map((d) => d.years[0]?.salary ?? 0)];
  const listed = counted.reduce((t, v) => t + v, 0);
  const yearTotal = yearTotals?.[0] ?? undefined;
  // A season cell is cut down to the $0.1M ($13,195,320 shows "$13.1M"), so the rows fall short by under $100,000 each.
  if (yearTotal === undefined) problems.push("no Year Total for the first season");
  else if (yearTotal - listed < -1_000 || yearTotal - listed >= 100_000 * Math.max(1, counted.length)) problems.push(`the rows add up to $${listed.toLocaleString("en-US")}, the Year Total says $${yearTotal.toLocaleString("en-US")}`);
  if (!active?.contracts.length) problems.push("no main-roster contracts");
  const check: FodsCapTableCheck = { ...(shown !== undefined ? { shownContracts: shown } : {}), contracts, ...(seasons[0] ? { season: seasons[0] } : {}), ...(yearTotal !== undefined ? { yearTotal } : {}), listed, ok: problems.length === 0, problems };
  return {
    ...empty,
    ...(seasons[0] ? { season: seasons[0] } : {}),
    seasons,
    ...(active?.totals?.[0] !== undefined ? { payroll: active.totals[0] } : {}),
    units,
    ...(deadMoney.length ? { deadMoney } : {}),
    ...(yearTotals ? { yearTotals } : {}),
    check,
  };
}

export interface FodsRostersTeam {
  name: string;
  /** The franchise's FODS uuid, when the block links to its cap table, team or roster page. */
  teamId?: string;
  /** FODS's code for the franchise ("ATL"). */
  abbrev?: string;
  contracts: FodsContract[];
  /** A total shown in the block for the first season, when there is one (on the cards: the active unit's payroll). */
  payroll?: number;
  /** The player count the block shows ("17 players"). */
  shownPlayers?: number;
  /**
   * The sum of the salaries the block lists. Above `payroll` when it lists G-League-unit salaries FODS leaves out. Left
   * out when a non-G-League row's salary did not read: a sum with a hole in it is never given (audit BUG-018).
   */
  listed?: number;
}

export interface FodsRostersPage {
  teams: FodsRostersTeam[];
  /** Player rows seen that could not be put under a franchise. */
  unassigned: number;
  /**
   * The cards: every franchise expected was found exactly once, each card's rows match its own player count, every
   * row's salary read (a "G-League Contract" row has none to read), and every card shows its season total (audit
   * BUG-018). The old table reading (a layout no real page has shown) is never verified.
   */
  verified: boolean;
  /** Why `verified` is false, one line per problem (cards only). */
  problems?: string[];
  /**
   * "cards": FODS's League Index (Oct 30 2026): this season's salary per player only, with no contract type and no
   * unit beyond a "G-League Contract" label; every other row reads as active.
   */
  layout?: "cards" | "tables";
  /** "2026-27", from the cards' "2026 total". */
  season?: string;
}

/** The 30 franchises, as FODS and Fantrax name them. */
export const NBA_FRANCHISES = [
  "Atlanta Hawks", "Boston Celtics", "Brooklyn Nets", "Charlotte Hornets", "Chicago Bulls", "Cleveland Cavaliers", "Dallas Mavericks", "Denver Nuggets", "Detroit Pistons", "Golden State Warriors",
  "Houston Rockets", "Indiana Pacers", "LA Clippers", "Los Angeles Lakers", "Memphis Grizzlies", "Miami Heat", "Milwaukee Bucks", "Minnesota Timberwolves", "New Orleans Pelicans", "New York Knicks",
  "Oklahoma City Thunder", "Orlando Magic", "Philadelphia 76ers", "Phoenix Suns", "Portland Trail Blazers", "Sacramento Kings", "San Antonio Spurs", "Toronto Raptors", "Utah Jazz", "Washington Wizards",
] as const;

const franchiseKey = (s: string) => s.toLowerCase().replace(/^los angeles clippers$/, "la clippers").replace(/[^a-z0-9]/g, "");

/**
 * The league's Rosters page (`/nba/league/rosters`): every franchise with its players and salaries. FODS serves its
 * League Index there (verified on Kyle's read of Oct 30 2026, fixtures/hawks/fods/rosters-2026-10-30-southeast.html):
 * one `article.tc-franchise` card per franchise, read by `franchiseCards`. Without cards, the earlier unverified
 * reading: a heading-like element naming a franchise (or a link to a team's page) starts its block; every player row
 * after it belongs to it, read like a My Team row (first money cell = this season); a unit section inside a block sets
 * the unit (G-League, two-way), otherwise rows count as active.
 */
export function parseRostersPage(html: string, franchises: readonly string[] = NBA_FRANCHISES): FodsRostersPage {
  const root = parse(html);
  const byKey = new Map(franchises.map((f) => [franchiseKey(f), f]));
  const cards = root.querySelectorAll("article.tc-franchise");
  if (cards.length) return franchiseCards(cards, byKey);
  const teams = new Map<string, FodsRostersTeam>();
  let current: FodsRostersTeam | undefined;
  let unit: FodsUnit = "active";
  let seasons: string[] = [];
  let unassigned = 0;
  const visit = (el: HTMLElement) => {
    const tag = el.tagName?.toLowerCase();
    if (!tag) {
      for (const child of el.childNodes) if (child.nodeType === 1) visit(child as HTMLElement);
      return;
    }
    const own = clean(el.childNodes.filter((n) => n.nodeType === 3).map((n) => n.rawText).join(" "));
    const named = byKey.get(franchiseKey(tag === "a" || /^h[1-6]$/.test(tag) || el.classList?.contains("tc-unit__title") || el.classList?.contains("tc-panel__head") ? txt(el) : own));
    if (named && tag !== "td" && tag !== "tr") {
      current = teams.get(named) ?? { name: named, contracts: [] };
      teams.set(named, current);
      unit = "active";
      const href = el.getAttribute?.("href") ?? el.querySelector?.('a[href^="/nba/team/"]')?.getAttribute("href");
      const id = href?.match(/\/nba\/team\/([0-9a-f-]{36})/i)?.[1];
      if (id) current.teamId = id;
      if (tag === "a" || /^h[1-6]$/.test(tag)) return;
    }
    if (tag === "a" && current && !current.teamId) {
      const id = el.getAttribute("href")?.match(/^\/nba\/team\/([0-9a-f-]{36})/i)?.[1];
      if (id) current.teamId = id;
    }
    if (el.classList?.contains("tc-unit__title") || el.classList?.contains("tc-unit__id")) {
      const u = unitOf(txt(el), "");
      if (u !== "other") unit = u;
    }
    if (tag === "table") {
      const s = seasonsOf(el);
      if (s.length) seasons = s;
      const totalRow = el.querySelectorAll("thead tr").find((tr) => /\bTotal\b/i.test(txt(tr)));
      const total = totalRow?.querySelectorAll("th").map((th) => dollars(txt(th))).find((v) => v !== null);
      if (current && total !== undefined && total !== null && unit === "active" && current.payroll === undefined) current.payroll = total;
    }
    if (tag === "tr") {
      const c = contractRow(el, seasons.length ? seasons : ["current"], unit);
      if (c) {
        if (current) current.contracts.push(c);
        else unassigned++;
        return;
      }
    }
    for (const child of el.childNodes) if (child.nodeType === 1) visit(child as HTMLElement);
  };
  visit(root as unknown as HTMLElement);
  return { teams: [...teams.values()].filter((t) => t.contracts.length), unassigned, verified: false, layout: "tables" };
}

/**
 * The League Index cards: the franchise's name (a link to its `/nba/roster/<uuid>` page) and code, a row per player
 * (link, position, this season's salary or "G-League Contract"), then "17 players" and "2026 total: $199,446,757".
 * That total is the active unit's payroll (the Hawks' equals My Team's; their four G-League-unit salaries are listed
 * but not in it), so it is the payroll. A card naming no expected franchise counts its rows as unassigned.
 *
 * A salary that does not read stays null (unknown, never $0), and the read is then not verified; nor is it when a card
 * has no total, or a franchise has a second card (the first is kept). Each reason is listed in `problems` (audit
 * BUG-018: `cardRow` takes any row, so the count check alone passed pages with unreadable salaries).
 */
function franchiseCards(cards: HTMLElement[], byKey: ReadonlyMap<string, string>): FodsRostersPage {
  const teams = new Map<string, FodsRostersTeam>();
  const problems: string[] = [];
  let unassigned = 0;
  let season: string | undefined;
  for (const card of cards) {
    const nameEl = card.querySelector(".tc-franchise__name");
    const name = byKey.get(franchiseKey(txt(nameEl)));
    const label = name ?? (txt(nameEl) || "a card with no name");
    const foot = txt(card.querySelector(".tc-franchise__count"));
    const total = foot.match(/(\d{4})\s+total:\s*(-?\$[\d,]+)/i);
    if (total) season ??= `${total[1]}-${String((Number(total[1]) + 1) % 100).padStart(2, "0")}`;
    const rows = card.querySelectorAll('.tc-franchise__roster a[href^="/nba/player/"]').map((a) => a.parentNode as HTMLElement);
    const shown = foot.match(/(\d+)\s+players?\b/i);
    if (!shown) problems.push(`${label}: no player count on the card`);
    else if (Number(shown[1]) !== rows.length) problems.push(`${label}: the card says ${shown[1]} players but lists ${rows.length}`);
    if (!name) {
      unassigned += rows.length;
      problems.push(`"${label}" is not an expected franchise (${rows.length} players unassigned)`);
      continue;
    }
    if (teams.has(name)) {
      problems.push(`${name}: a second card (the first is kept)`);
      continue;
    }
    const contracts = rows.flatMap((row) => {
      const c = cardRow(row, season ?? "current");
      return c ? [c] : [];
    });
    if (contracts.length !== rows.length) problems.push(`${name}: ${rows.length - contracts.length} of ${rows.length} rows did not read`);
    // Only a "G-League Contract" row has no salary to read; any other null is a salary FODS printed that we could not read.
    const unread = contracts.filter((c) => c.salary === null && c.unit !== "g-league");
    if (unread.length) problems.push(`${name}: no salary read for ${unread.map((c) => c.name).join(", ")}`);
    const id = nameEl?.querySelector("a")?.getAttribute("href")?.match(/\/nba\/(?:roster|team)\/([0-9a-f-]{36})/i)?.[1];
    const abbrev = txt(card.querySelector(".tc-franchise__abbrev"));
    const payroll = total ? dollars(total[2]) : null;
    if (payroll === null) problems.push(`${name}: no season total read on the card`);
    teams.set(name, {
      name,
      ...(id ? { teamId: id } : {}),
      ...(abbrev ? { abbrev } : {}),
      contracts,
      ...(payroll !== null ? { payroll } : {}),
      ...(shown ? { shownPlayers: Number(shown[1]) } : {}),
      ...(unread.length ? {} : { listed: contracts.reduce((s, c) => s + (c.salary ?? 0), 0) }),
    });
  }
  const missing = [...byKey.values()].filter((f) => !teams.has(f));
  if (missing.length) problems.push(`no card for ${missing.join(", ")}`);
  const verified = problems.length === 0;
  return { teams: [...teams.values()], unassigned, verified, ...(problems.length ? { problems } : {}), layout: "cards", ...(season ? { season } : {}) };
}

/** One card row: the player link, then the position and salary spans. "G-League Contract" in place of a salary. */
function cardRow(row: HTMLElement, season: string): FodsContract | undefined {
  const link = row.querySelector('a[href^="/nba/player/"]');
  const id = link?.getAttribute("href")?.match(/^\/nba\/player\/([0-9a-f-]{36})/i)?.[1];
  if (!link || !id) return undefined;
  const spans = row.querySelectorAll("span").map(txt);
  const pay = spans.at(-1) ?? "";
  const gLeague = /g-?league contract/i.test(pay);
  const salary = gLeague ? null : dollars(pay);
  const position = spans.length > 1 ? spans[0] : undefined;
  return {
    id,
    name: link.getAttribute("title")?.trim() || txt(link),
    ...(position ? { position } : {}),
    tags: gLeague ? ["G-League Contract"] : [],
    unit: gLeague ? "g-league" : "active",
    salary,
    years: [{ season, salary }],
  };
}
