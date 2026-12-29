/**
 * sportsdataverse espn_nba_injuries/injuries_<season>.parquet -> daily snapshots of ESPN's injury list.
 * Every row is one player on one snapshot day (`as_of_date`); a player absent from a day's snapshot is healthy
 * as far as ESPN knows. `status` is Out / Day-To-Day; `detail_fantasy_status` is OUT / GTD / OFS (out for season).
 * The history (daily since Sep 8 2026) is the training set for an NBA injury-persistence fit later.
 */
import { type Row, num, requireColumns, requireSomeRows } from "../csv";
import { ESPN_TEAM_IDS, type NbaTeam, normalizeNbaTeam } from "./teams";

export type NbaInjuryStatus = "OUT" | "GTD" | "OFS" | "unknown";

export interface NbaInjuryRow {
  /** Snapshot day, YYYY-MM-DD. */
  asOf: string;
  athleteId: string;
  name: string;
  team?: NbaTeam;
  position: string;
  /** ESPN's status label: "Out", "Day-To-Day". */
  status: string;
  fantasyStatus: NbaInjuryStatus;
  /** YYYY-MM-DD when ESPN expects a return, if given. */
  returnDate?: string;
  injury?: string;
  comment?: string;
}

const FANTASY: Record<string, NbaInjuryStatus> = { OUT: "OUT", GTD: "GTD", OFS: "OFS" };
/** ESPN's own status, read when a row has no fantasy status (the daily file and the live list alike: audit BUG-082). */
const LIVE_STATUS: Record<string, NbaInjuryStatus> = { out: "OUT", "day-to-day": "GTD", "out for season": "OFS", suspension: "OUT", suspended: "OUT" };

function day(v: unknown): string | undefined {
  if (typeof v !== "string" || !v) return undefined;
  const m = v.match(/^\d{4}-\d{2}-\d{2}/);
  return m ? m[0] : undefined;
}

/**
 * The columns a row cannot be read without (audit BUG-070 of Dec 27 2026: a renamed `as_of_date` or `athlete_id` emptied
 * the file with no error, and an empty daily file blinds the partial-live-list guard). A status in either spelling.
 */
export const NBA_INJURY_COLUMNS = ["as_of_date", "athlete_id", ["detail_fantasy_status", "status"]] as const;

/** Throws `SourceShapeError` when a column above is missing, or rows came in and none could be read. */
export function parseNbaInjuries(rows: Iterable<Row>): NbaInjuryRow[] {
  const out: NbaInjuryRow[] = [];
  let seen = 0;
  for (const r of rows) {
    if (seen++ === 0) requireColumns("the NBA injury file (sportsdataverse)", r, NBA_INJURY_COLUMNS);
    const asOf = day(r.as_of_date);
    const athleteId = r.athlete_id;
    if (!asOf || !athleteId) continue;
    const teamId = num(r, "team_id");
    out.push({
      asOf,
      athleteId,
      name: r.athlete_display_name ?? "",
      team: teamId !== undefined ? ESPN_TEAM_IDS[teamId] : undefined,
      position: r.athlete_position ?? "",
      status: r.status ?? "",
      fantasyStatus: FANTASY[(r.detail_fantasy_status ?? "").toUpperCase()] ?? LIVE_STATUS[(r.status ?? "").trim().toLowerCase()] ?? "unknown",
      returnDate: day(r.detail_return_date),
      injury: [r.detail_side, r.detail_type].filter(Boolean).join(" ") || undefined,
      comment: r.short_comment || undefined,
    });
  }
  requireSomeRows("the NBA injury file (sportsdataverse)", seen, out.length);
  return out;
}

/** The newest snapshot day in the file and its rows, keyed by athlete id. */
export function latestNbaInjuries(rows: readonly NbaInjuryRow[]): { asOf: string | undefined; byAthlete: Map<string, NbaInjuryRow> } {
  let asOf: string | undefined;
  for (const r of rows) if (!asOf || r.asOf > asOf) asOf = r.asOf;
  const byAthlete = new Map<string, NbaInjuryRow>();
  if (asOf) for (const r of rows) if (r.asOf === asOf) byAthlete.set(r.athleteId, r);
  return { asOf, byAthlete };
}

/** One player on ESPN's live injury list, with the time ESPN last updated his entry. */
export interface NbaLiveInjury extends NbaInjuryRow {
  updatedAt?: Date;
}

/**
 * ESPN's live league-wide list (`site.api.espn.com/.../basketball/nba/injuries`), the same data the daily
 * sportsdataverse file snapshots, but current: `{ injuries: [ { injuries: [ { date, status, athlete, details:
 * { fantasyStatus, type, side, returnDate }, shortComment } ] } ] }` per team. The athlete id is `athlete.id` or the
 * `/id/<n>/` in the athlete's links. Undefined when the answer is not in that shape or yields no player at all (an
 * empty NBA injury list in season is not believable): the caller keeps the daily file. Unverified until the first
 * live read (Kyle, Oct 24 2026); every raw answer is archived (`nba-injuries-live` snapshots) so the shape can be checked.
 */
export function parseEspnLiveInjuries(json: unknown, fetchedAt: Date): NbaLiveInjury[] | undefined {
  const teams = (json as { injuries?: unknown })?.injuries;
  if (!Array.isArray(teams)) return undefined;
  const out: NbaLiveInjury[] = [];
  // Never throws on an odd entry (audit BUG-168): anything not an object is skipped, every field is type-checked.
  const isObject = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);
  for (const team of teams as unknown[]) {
    if (!isObject(team)) continue;
    const entries = team.injuries;
    if (!Array.isArray(entries)) continue;
    const teamId = Number(team.id);
    for (const e of entries as unknown[]) {
      if (!isObject(e)) continue;
      const athlete = isObject(e.athlete) ? e.athlete : {};
      const links = Array.isArray(athlete.links) ? (athlete.links as unknown[]) : [];
      const ownId = typeof athlete.id === "string" || typeof athlete.id === "number" ? String(athlete.id) : undefined;
      const athleteId = ownId || links.map((l) => (isObject(l) && typeof l.href === "string" ? l.href.match(/\/id\/(\d+)/)?.[1] : undefined)).find(Boolean);
      if (!athleteId) continue;
      const details = isObject(e.details) ? e.details : {};
      const fs = isObject(details.fantasyStatus) ? details.fantasyStatus : {};
      const fantasy = String(fs.abbreviation ?? fs.description ?? "").toUpperCase();
      const status = String(e.status ?? "");
      const updatedAt = typeof e.date === "string" && !Number.isNaN(Date.parse(e.date)) ? new Date(e.date) : undefined;
      out.push({
        asOf: day(typeof e.date === "string" ? e.date : undefined) ?? fetchedAt.toISOString().slice(0, 10),
        athleteId,
        name: String(athlete.displayName ?? ""),
        team: Number.isFinite(teamId) ? ESPN_TEAM_IDS[teamId] : undefined,
        position: String((isObject(athlete.position) ? athlete.position.abbreviation : undefined) ?? ""),
        status,
        fantasyStatus: FANTASY[fantasy] ?? LIVE_STATUS[status.trim().toLowerCase()] ?? "unknown",
        returnDate: day(typeof details.returnDate === "string" ? details.returnDate : undefined),
        injury: [details.side, details.type].filter((x) => typeof x === "string" && x).join(" ") || undefined,
        comment: typeof e.shortComment === "string" ? e.shortComment : undefined,
        updatedAt,
      });
    }
  }
  return out.length ? out : undefined;
}


/**
 * The live list's other address: the same API on ESPN's `site.web.api` host (Dec 3 2026). From Dec 2 3 PM PT Akamai
 * refused `site.api.espn.com` to the Browserless browser while `site.web.api.espn.com` kept answering the nightly
 * per-player news read; the same path and answer there is unverified until the first read (the archive says the route).
 */
export const ESPN_NBA_INJURIES_MIRROR = "https://site.web.api.espn.com/apis/site/v2/sports/basketball/nba/injuries";

/** One cell of a table on ESPN's injuries page: its text and its first link. */
export interface EspnPageCell {
  text: string;
  href?: string;
}

/**
 * ESPN's injuries page (www.espn.com/nba/injuries) as the browser read it (`ESPN_INJURIES_PAGE_SCRIPT`): every table
 * with its title (the team's name and link), header and rows, plus where the page was and how it starts, for the
 * archive when nothing parses.
 */
export interface EspnInjuriesPageRead {
  url?: string;
  title?: string;
  tables: Array<{ team?: string; teamHref?: string; head: string[]; rows: EspnPageCell[][] }>;
  /** The page's first text, when it had no table (a challenge page, a redirect). */
  text?: string;
}

/**
 * The script the browser runs on ESPN's injuries page (`page.evaluate`, a string so no bundler rewrites it): reads every
 * table as text and links only; the parsing is `parseEspnInjuriesPage`, here in Node, where the tests reach it.
 */
export const ESPN_INJURIES_PAGE_SCRIPT = `(() => {
  const cell = (c) => { const a = c.querySelector("a[href]"); return { text: (c.innerText || c.textContent || "").replace(/\\s+/g, " ").trim(), href: a ? a.href : undefined }; };
  const tables = Array.from(document.querySelectorAll("table")).map((t) => {
    const box = t.closest(".ResponsiveTable") || t.parentElement;
    const title = box ? box.querySelector(".Table__Title") : null;
    const link = title ? title.querySelector("a[href]") : null;
    return {
      team: title ? (title.innerText || title.textContent || "").replace(/\\s+/g, " ").trim() : undefined,
      teamHref: link ? link.href : undefined,
      head: Array.from(t.querySelectorAll("thead th, thead td")).map((c) => (c.innerText || c.textContent || "").replace(/\\s+/g, " ").trim()),
      rows: Array.from(t.querySelectorAll("tbody tr")).map((r) => Array.from(r.querySelectorAll("td")).map(cell)),
    };
  });
  const text = tables.length ? undefined : ((document.body && (document.body.innerText || document.body.textContent)) || "").replace(/\\s+/g, " ").trim().slice(0, 1500);
  return { url: location.href, title: document.title, tables, text };
})()`;

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const ymd = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

/**
 * "Dec 5" or "Dec 5, 2026" -> YYYY-MM-DD. Without a year, by which way the date looks from the read: a return date
 * (`ahead`) more than about two months before it is next year's ("Jan 10" read in December); a comment's date (`back`)
 * more than a week after it is last year's ("Dec 30" read in January).
 */
export function espnPageDate(text: string | undefined, fetchedAt: Date, toward: "ahead" | "back" = "ahead"): string | undefined {
  const m = text?.trim().match(/^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})(?:,\s*(\d{4}))?/);
  if (!m) return undefined;
  const month = MONTHS[m[1]!.toLowerCase()];
  const d = Number(m[2]);
  if (!month || d < 1 || d > 31) return undefined;
  if (m[3]) return ymd(Number(m[3]), month, d);
  const y = fetchedAt.getUTCFullYear();
  const same = Date.UTC(y, month - 1, d);
  if (toward === "ahead") return same < fetchedAt.getTime() - 60 * 86_400_000 ? ymd(y + 1, month, d) : ymd(y, month, d);
  return same > fetchedAt.getTime() + 7 * 86_400_000 ? ymd(y - 1, month, d) : ymd(y, month, d);
}

/**
 * ESPN's injuries page -> the live list (`EspnInjuriesPageRead`): the last route when no address of the API answers.
 * Columns by their header (NAME, POS, EST. RETURN DATE, STATUS, COMMENT), in that order when a table has no header; a
 * player's id from his link (`/id/<n>/`), the team from the title's link (`/name/<code>/`). The page gives no time
 * of update, so `updatedAt` stays unset (a disagreeing Fantrax tag with a time wins: `newestInjury`); the day is the
 * one the comment starts with ("Dec 2: ..."), else the read's. The injury is the comment's first parenthesis ("(calf)").
 * Undefined when nothing parses (the caller keeps the daily file); unverified until the first read of the page.
 */
export function parseEspnInjuriesPage(read: unknown, fetchedAt: Date): NbaLiveInjury[] | undefined {
  const tables = (read as EspnInjuriesPageRead | undefined)?.tables;
  if (!Array.isArray(tables)) return undefined;
  const out: NbaLiveInjury[] = [];
  const text = (c: EspnPageCell | undefined) => (typeof c?.text === "string" ? c.text.trim() : "");
  for (const t of tables) {
    if (!t || !Array.isArray(t.rows)) continue;
    const head = (Array.isArray(t.head) ? t.head : []).map((h) => String(h ?? "").toUpperCase());
    const col = (test: (h: string) => boolean, fallback: number) => {
      const i = head.findIndex(test);
      return i >= 0 ? i : head.length ? -1 : fallback;
    };
    const iName = col((h) => h === "NAME" || h === "PLAYER", 0);
    const iPos = col((h) => h === "POS" || h.startsWith("POSITION"), 1);
    const iReturn = col((h) => h.includes("RETURN"), 2);
    const iStatus = col((h) => h === "STATUS", 3);
    const iComment = col((h) => h.includes("COMMENT") || h.includes("DESCRIPTION"), 4);
    if (iName < 0 || iStatus < 0) continue;
    const team = normalizeNbaTeam(t.teamHref?.match(/\/name\/([a-z]+)\b/i)?.[1]);
    for (const row of t.rows) {
      if (!Array.isArray(row)) continue;
      const athleteId = row[iName]?.href?.match(/\/id\/(\d+)/)?.[1];
      const status = text(row[iStatus]);
      if (!athleteId || !status) continue;
      const comment = iComment >= 0 ? text(row[iComment]) || undefined : undefined;
      const said = comment?.match(/^([A-Za-z]{3}[a-z]*\.?\s+\d{1,2}(?:,\s*\d{4})?):/)?.[1];
      const injury = comment?.match(/\(([^)]+)\)/)?.[1]?.trim();
      out.push({
        asOf: espnPageDate(said, fetchedAt, "back") ?? fetchedAt.toISOString().slice(0, 10),
        athleteId,
        name: text(row[iName]),
        team,
        position: iPos >= 0 ? text(row[iPos]) : "",
        status,
        fantasyStatus: LIVE_STATUS[status.toLowerCase()] ?? "unknown",
        returnDate: iReturn >= 0 ? espnPageDate(text(row[iReturn]), fetchedAt) : undefined,
        injury: injury ? injury[0]!.toUpperCase() + injury.slice(1) : undefined,
        comment,
      });
    }
  }
  return out.length ? out : undefined;
}
