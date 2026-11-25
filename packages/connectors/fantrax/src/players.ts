/**
 * Read part: the free-agent pool (Kyle, Oct 28 2026: Hawks free-agent suggestions). Verified on Fantrax's own answer of
 * Oct 28 2026 (`fixtures/hawks/fantrax/players-2026-10-29.json`: rows under `statsTable`, paging in
 * `paginatedResultSet`, "(N/A)" for a player on no NBA team). Fantrax's web app lists players with `getPlayerStats`, filtered by
 * `statusOrTeamFilter` ("ALL_AVAILABLE": free agents and waivers) and paged (`pageNumber`, `maxResultsPerPage`); what
 * it answers is read the way the roster table is (rows carrying a `scorer`), wherever in the response they sit. The
 * caller cross-checks every id against the 30 rosters read the same night, so a filter Fantrax ignored can never list a
 * rostered player as free, and archives the first page weekly.
 * A read only: nothing here signs anyone (claims and drops are off on Fantrax; signings go through the agents and
 * WordPress, CBA).
 */
import type { FantraxClient } from "./api";
import { type FantraxTag, fantraxTag, positionTokens } from "./roster";

export const PLAYER_POOL_METHOD = "getPlayerStats";
export const AVAILABLE_FILTER = "ALL_AVAILABLE";

export interface PoolPlayer {
  scorerId: string;
  name: string;
  /** NBA team code as Fantrax shows it; undefined for "(N/A)". */
  nbaTeam?: string;
  position: string;
  positions: string[];
  minorsEligible: boolean;
  tag?: FantraxTag;
}

export interface PlayerPoolPage {
  players: PoolPlayer[];
  /** Rows carrying a scorer, before de-duplication. */
  rows: number;
  page?: number;
  totalPages?: number;
  totalResults?: number;
}

export class PlayerPoolParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlayerPoolParseError";
  }
}

type Raw = Record<string, unknown>;
const str = (o: Raw | undefined, k: string): string => (typeof o?.[k] === "string" ? (o[k] as string) : "");
const num = (v: unknown): number | undefined => (typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : undefined);

/** Every object under `data` that carries a `scorer` with an id, in document order (bounded depth). */
function scorerRows(data: unknown, depth = 0, out: Raw[] = []): Raw[] {
  if (depth > 6 || data === null || typeof data !== "object") return out;
  if (Array.isArray(data)) {
    for (const x of data) scorerRows(x, depth + 1, out);
    return out;
  }
  const o = data as Raw;
  const scorer = o.scorer as Raw | undefined;
  if (scorer && typeof scorer === "object" && str(scorer, "scorerId")) {
    out.push(o);
    return out;
  }
  for (const v of Object.values(o)) if (v && typeof v === "object") scorerRows(v, depth + 1, out);
  return out;
}

/** One page of a `getPlayerStats` answer -> its players (the paging block when there is one). */
export function parsePlayerPool(data: unknown): PlayerPoolPage {
  const rows = scorerRows(data);
  if (!rows.length) throw new PlayerPoolParseError("no player rows (no `scorer` objects) in the getPlayerStats answer");
  const seen = new Set<string>();
  const players: PoolPlayer[] = [];
  for (const row of rows) {
    const s = row.scorer as Raw;
    const id = str(s, "scorerId");
    if (seen.has(id)) continue;
    seen.add(id);
    const team = str(s, "teamShortName");
    const tag = fantraxTag(s.icons);
    players.push({ scorerId: id, name: str(s, "name"), ...(team && team !== "(N/A)" ? { nbaTeam: team } : {}), position: str(s, "posShortNames"), positions: positionTokens(str(s, "posShortNames")), minorsEligible: s.minorsEligible === true, ...(tag ? { tag } : {}) });
  }
  const paging = ((data as Raw)?.paginatedResultSet ?? {}) as Raw;
  const page = num(paging.pageNumber);
  const totalPages = num(paging.totalNumPages);
  const totalResults = num(paging.totalNumResults);
  return { players, rows: rows.length, ...(page !== undefined ? { page } : {}), ...(totalPages !== undefined ? { totalPages } : {}), ...(totalResults !== undefined ? { totalResults } : {}) };
}

/**
 * The available players, best first by Fantrax's season score, up to `pages` pages of `perPage`: the raw first page
 * (for the archive while unverified) and every player once. `truncated` when the read stopped with more of the pool
 * left: at the page cap (audit BUG-116: 300 of about 743 on Oct 28 2026), or on a short or repeated page with fewer
 * players than Fantrax's count (audit BUG-209), so nobody takes the list for the whole pool.
 */
export async function fetchFreeAgents(client: FantraxClient, opts: { pages?: number; perPage?: number } = {}): Promise<{ first: unknown; players: PoolPlayer[]; pages: number; totalResults?: number; truncated: boolean }> {
  const pages = opts.pages ?? 3;
  const perPage = opts.perPage ?? 100;
  const players: PoolPlayer[] = [];
  const seen = new Set<string>();
  let first: unknown;
  let read = 0;
  let total: number | undefined;
  // True when the loop ends on the page cap with a full last page that was not Fantrax's last, or with fewer players than
  // Fantrax says the pool holds.
  let truncated = false;
  for (let p = 1; p <= pages; p++) {
    const data = await client.call(PLAYER_POOL_METHOD, { statusOrTeamFilter: AVAILABLE_FILTER, pageNumber: String(p), maxResultsPerPage: String(perPage), sortType: "SCORE", view: "STATS" });
    if (p === 1) first = data;
    const page = parsePlayerPool(data);
    read++;
    total = page.totalResults ?? total;
    let added = 0;
    for (const x of page.players) {
      if (seen.has(x.scorerId)) continue;
      seen.add(x.scorerId);
      players.push(x);
      added++;
    }
    // The last page, or a page that brought nobody new (Fantrax ignored the page number).
    if (added === 0 || (page.totalPages !== undefined && p >= page.totalPages) || page.players.length < perPage) break;
    if (p === pages) truncated = true;
  }
  // Fewer players than Fantrax counts in the pool: a short page (Fantrax serving fewer than asked for) or a repeated page
  // ended the read early, so the list is not the whole pool either (audit BUG-209).
  if (total !== undefined && players.length < total) truncated = true;
  return { first, players, pages: read, ...(total !== undefined ? { totalResults: total } : {}), truncated };
}

/** The first page kept for the archive while unverified: the rows and the paging, nothing else large. */
export function trimPlayerPool(data: unknown): Record<string, unknown> {
  const d = (data ?? {}) as Raw;
  const out: Record<string, unknown> = {};
  for (const k of ["tables", "statsTable", "paginatedResultSet", "displayedSelections", "miscData"]) if (k in d) out[k] = d[k];
  if (!Object.keys(out).length) out.rows = scorerRows(data).slice(0, 200);
  return out;
}
