/**
 * Read part: `getTeamRosterInfo` -> the Hawks' roster as Fantrax holds it for the displayed lineup period.
 * Verified on Kyle's real capture of Oct 21 2026 (fixtures/hawks/fantrax/team-roster-2026-10-21.json).
 *
 * Fantrax ids: positions 300 PG, 301 SG, 302 G, 303 SF, 304 PF, 305 C, 306 F, 307 Flex; statuses 1 Active, 2 Reserve,
 * 3 Injured Reserve, 9 Minors. A row's `posId` is the slot a starter fills (or the position a bench player is listed
 * at), `statusId` which unit he is in, `eligiblePosIds` / `eligibleStatusIds` what Fantrax would accept.
 */
import type { SlotAssignment } from "@fa/rules";
import type { FantraxClient } from "./api";

export const POSITION_IDS: Record<string, string> = { "300": "PG", "301": "SG", "302": "G", "303": "SF", "304": "PF", "305": "C", "306": "F", "307": "FLX" };
export const POSITION_CODES: Record<string, string> = Object.fromEntries(Object.entries(POSITION_IDS).map(([id, code]) => [code, id]));
export const STATUS_IDS = { ACTIVE: "1", RESERVE: "2", IR: "3", MINORS: "9" } as const;
export type FantraxStatus = "active" | "reserve" | "ir" | "minors";
const STATUS_NAMES: Record<string, FantraxStatus> = { "1": "active", "2": "reserve", "3": "ir", "9": "minors" };

export interface FantraxPlayer {
  /** Fantrax scorer id ("03e6u"). */
  scorerId: string;
  name: string;
  /** NBA team code as Fantrax shows it ("HOU", "NO", "GS"), or undefined for a free agent ("(N/A)"). */
  nbaTeam?: string;
  /** Fantrax's position string, e.g. "G,F". */
  position: string;
  /** Position tokens, e.g. ["G", "F"]. */
  positions: string[];
  status: FantraxStatus;
  statusId: string;
  /** The slot code for a starter (G, F, C, FLX); for others the position Fantrax lists him at. */
  posId: string;
  posCode: string;
  eligiblePosIds: string[];
  eligibleStatusIds: string[];
  /** Today's opponent cell, e.g. "@WAS<br/>Wed 4:00PM"; empty when no game. */
  opponent: string;
  eventId?: string;
  /** True when Fantrax lists him as minors-eligible. */
  minorsEligible: boolean;
  /**
   * Heuristic, unverified until a game day: a row without `actions` (the swap control) is taken as locked. Before any
   * game on Oct 21 every row carried `[{ typeId: "4" }]`. Fantrax's preview call is the real check: a locked move
   * comes back as an error and nothing is executed.
   */
  locked: boolean;
  /**
   * Fantrax's injury / availability tag on the player, as of this read (`scorer.icons`): `OUT` for "Out", "Out
   * Indefinitely", "Inactive", "Suspended"; `GTD` for "Game-time decision", "Day-to-Day", "Questionable", "Doubtful".
   * Absent when Fantrax shows none. Read every run, so it is fresher than ESPN's daily injury file.
   */
  tag?: FantraxTag;
}

export interface FantraxTag {
  status: "OUT" | "GTD";
  /** Fantrax's own words, e.g. "Hamstring - Game-time decision - Expected return Oct 24", "Inactive". */
  label: string;
}

/**
 * The icon types seen on Kyle's roster reads (Oct 22-24 2026): 1 "Hamstring - Game-time decision - Expected return
 * Oct 24", 30 "Back - Out Indefinitely - Expected return Oct 26", 7 "Inactive". The others there were news (8, 9, 14:
 * "Oct 22, 10:18 AM: ..."), 3 "Free Agent" and 35 "On this team's trade block". An icon of another type counts only
 * when its tooltip names a status in Fantrax's "<injury> - <status>" form.
 */
const TAG_ICON_TYPES: Record<string, FantraxTag["status"]> = { "1": "GTD", "7": "OUT", "30": "OUT" };

export function fantraxTag(icons: unknown): FantraxTag | undefined {
  if (!Array.isArray(icons)) return undefined;
  let tag: FantraxTag | undefined;
  for (const icon of icons as Raw[]) {
    const typeId = str(icon, "typeId");
    const label = str(icon, "tooltip").trim();
    let status = TAG_ICON_TYPES[typeId];
    if (!status) {
      const word = label.match(/^[^:]*?-\s*(Out|Game-time decision|Day-to-Day|Questionable|Doubtful|Suspended)\b/i)?.[1]?.toLowerCase();
      status = word === "out" || word === "suspended" ? "OUT" : word ? "GTD" : undefined;
    }
    // Two tags at once: the stricter one (OUT) wins.
    if (status && (!tag || (status === "OUT" && tag.status !== "OUT"))) tag = { status, label: label || (status === "OUT" ? "Out" : "Game-time decision") };
  }
  return tag;
}

/** A player's news line as a roster read shows it: Fantrax's stamp and the first words of the note (cut with "..."). */
export interface FantraxNewsNote {
  /** "Oct 20, 11:47 AM", as Fantrax prints it (no year). */
  stamp: string;
  /** "The Bulls exercised Essengue's team..." */
  text: string;
}

/** The news icons (types 8, 9, 14 so far): any icon whose tooltip starts with Fantrax's "Mon D, h:mm AM: " stamp. */
export function fantraxNews(icons: unknown): FantraxNewsNote[] {
  if (!Array.isArray(icons)) return [];
  const out: FantraxNewsNote[] = [];
  for (const icon of icons as Raw[]) {
    const m = /^([A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} [AP]M):\s*(.+)$/s.exec(str(icon, "tooltip").trim());
    if (m && !out.some((n) => n.stamp === m[1] && n.text === m[2])) out.push({ stamp: m[1]!, text: m[2]!.trim() });
  }
  return out;
}

export interface FantraxRoster {
  teamId: string;
  /** The signed-in manager's own team ids as the answer lists them (`myTeamIds`); empty when it lists none. */
  myTeamIds?: string[];
  /** The displayed lineup period (daily; Oct 21 2026 = 2). */
  period: number;
  /** Period start, ms since epoch, as Fantrax reports it. */
  periodStartMs?: number;
  periodEndMs?: number;
  players: FantraxPlayer[];
  /**
   * Where each row's `opponent` came from (audit D-10): `header`, the column the table's header names Opponent;
   * `assumed`, the second cell, for an answer with no header row at all (the one shape before Dec 2026); `missing`, a
   * header that names no Opponent column, so every `opponent` is empty and says nothing about a game.
   */
  opponentColumn?: "header" | "assumed" | "missing";
  /** Active 6/6, Reserve 7/9 ... from the table's statusTotals. */
  statusTotals: Array<{ id: string; name: string; total: number; max: number | "Unlimited" }>;
  /** Fantrax's lineup-change system ("EASY_CLICK") and whether a confirm window is shown. */
  lineupChangeSystem?: string;
  applyToFuturePeriods?: boolean;
  /** The opponent team ids for the period. */
  opponentTeamIds: string[];
  /** Every team in the league (`fantasyTeams`), for names. */
  teams: Array<{ id: string; name: string; shortName: string }>;
  /**
   * The team's draft picks seven years out (`draftPicksData.draftPicksPerYear`; Kyle, Oct 28 2026: other teams' picks).
   * Each names the original owner; Fantrax's list matched FODS's My Team page exactly for the Hawks' 33 (Oct 20-21 2026).
   */
  picks: FantraxPick[];
  /** The displayed team's H2H record and rank as the heading shows them ("0-0-0", "24th"). */
  record?: string;
  rank?: string;
}

export interface FantraxPick {
  year: number;
  round: 1 | 2;
  /** The original owner's Fantrax team id. */
  fromTeamId: string;
  /** The original owner's code as the league lists it ("ATL", "WSH"; FODS uses the same codes), else the id. */
  from: string;
  fromName?: string;
}

/** The draft-pick block of a getTeamRosterInfo answer -> picks (none when the block is missing). */
export function parseDraftPicks(d: Raw, teams: ReadonlyArray<{ id: string; name: string; shortName: string }>): FantraxPick[] {
  const block = d.draftPicksData as Raw | undefined;
  const years = Array.isArray(block?.draftPicksPerYear) ? (block!.draftPicksPerYear as Raw[]) : [];
  const out: FantraxPick[] = [];
  for (const y of years) {
    const year = Number(y.year);
    const list = Array.isArray(y.draftPickList) ? (y.draftPickList as Raw[]) : [];
    if (!Number.isInteger(year)) continue;
    for (const p of list) {
      const round = Number(p.round);
      const fromTeamId = str(p, "origOwnerTeamId");
      if ((round !== 1 && round !== 2) || !fromTeamId) continue;
      const team = teams.find((t) => t.id === fromTeamId);
      out.push({ year, round, fromTeamId, from: team?.shortName || fromTeamId, ...(team?.name ? { fromName: team.name } : {}) });
    }
  }
  return out.sort((a, b) => a.year - b.year || a.round - b.round || a.from.localeCompare(b.from));
}

export class RosterParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RosterParseError";
  }
}

type Raw = Record<string, unknown>;
const str = (o: Raw | undefined, k: string): string => (typeof o?.[k] === "string" ? (o[k] as string) : "");
const arr = (o: Raw | undefined, k: string): string[] => (Array.isArray(o?.[k]) ? (o![k] as unknown[]).map(String) : []);

export function positionTokens(position: string): string[] {
  return position
    .toUpperCase()
    .split(/[,/\-\s]+/)
    .filter(Boolean);
}

function headingValue(d: Record<string, unknown>, key: string): string | undefined {
  const heading = d.teamHeadingInfo as Record<string, { value?: unknown }> | undefined;
  const v = heading?.[key]?.value;
  return typeof v === "string" ? v : undefined;
}

/** The data of a getTeamRosterInfo response -> roster. */
export function parseRosterInfo(data: unknown): FantraxRoster {
  const d = data as Raw;
  const tables = d.tables as Raw[] | undefined;
  const table = tables?.[0];
  if (!table || !Array.isArray(table.rows)) throw new RosterParseError("no roster table in getTeamRosterInfo");
  const sel = (d.displayedSelections ?? {}) as Raw;
  const misc = (d.miscData ?? {}) as Raw;
  const teamId = str(sel, "displayedFantasyTeamId") || (Array.isArray(d.myTeamIds) ? String((d.myTeamIds as unknown[])[0] ?? "") : "");
  if (!teamId) throw new RosterParseError("no team id in getTeamRosterInfo");
  const period = Number(sel.displayedPeriod);
  if (!Number.isInteger(period)) throw new RosterParseError("no displayedPeriod in getTeamRosterInfo");
  // The Opponent column by its header ("key": "opponent", shown "Opp"), not by position (audit D-10).
  const header = (table.header as Raw | undefined)?.cells;
  const oppAt = Array.isArray(header) ? (header as Raw[]).findIndex((c) => str(c, "key") === "opponent" || /^opponent$/i.test(str(c, "name")) || /^opp$/i.test(str(c, "shortName"))) : 1;
  const opponentColumn: NonNullable<FantraxRoster["opponentColumn"]> = !Array.isArray(header) ? "assumed" : oppAt < 0 ? "missing" : "header";
  const players: FantraxPlayer[] = [];
  for (const row of table.rows as Raw[]) {
    const scorer = row.scorer as Raw | undefined;
    if (!scorer) continue; // empty-slot rows ("Reserve spot(s) available")
    const statusId = str(row, "statusId");
    const status = STATUS_NAMES[statusId];
    if (!status) throw new RosterParseError(`unknown statusId "${statusId}" for ${str(scorer, "name")}`);
    const posId = str(row, "posId");
    const cells = (row.cells as Raw[] | undefined) ?? [];
    const oppCell = oppAt >= 0 ? cells[oppAt] : undefined;
    const team = str(scorer, "teamShortName");
    players.push({
      scorerId: str(scorer, "scorerId"),
      name: str(scorer, "name"),
      nbaTeam: team && team !== "(N/A)" ? team : undefined,
      position: str(scorer, "posShortNames"),
      positions: positionTokens(str(scorer, "posShortNames")),
      status,
      statusId,
      posId,
      posCode: POSITION_IDS[posId] ?? posId,
      eligiblePosIds: arr(row, "eligiblePosIds"),
      eligibleStatusIds: arr(row, "eligibleStatusIds"),
      opponent: str(oppCell, "content"),
      eventId: str(oppCell, "eventId") || undefined,
      minorsEligible: scorer.minorsEligible === true,
      locked: !Array.isArray(row.actions) || (row.actions as unknown[]).length === 0,
      tag: fantraxTag(scorer.icons),
    });
  }
  const totals = (Array.isArray(misc.statusTotals) ? (misc.statusTotals as Raw[]) : (table.statusTotals as Raw[] | undefined) ?? []).map((t) => ({
    id: str(t, "id"),
    name: str(t, "name"),
    total: Number(t.total ?? 0),
    max: t.max === "Unlimited" ? ("Unlimited" as const) : Number(t.max ?? 0),
  }));
  const teams = Array.isArray(d.fantasyTeams) ? (d.fantasyTeams as Array<Record<string, unknown>>).map((t) => ({ id: str(t, "id"), name: str(t, "name"), shortName: str(t, "shortName") })).filter((t) => t.id) : [];
  return {
    teamId,
    myTeamIds: Array.isArray(d.myTeamIds) ? (d.myTeamIds as unknown[]).map(String).filter(Boolean) : [],
    period,
    periodStartMs: typeof sel.displayedStartDate === "number" ? sel.displayedStartDate : undefined,
    periodEndMs: typeof sel.displayedEndDate === "number" ? sel.displayedEndDate : undefined,
    players,
    opponentColumn,
    statusTotals: totals,
    lineupChangeSystem: str(sel, "lineupChangeSystem") || undefined,
    applyToFuturePeriods: typeof misc.applyToFuturePeriods === "boolean" ? misc.applyToFuturePeriods : undefined,
    opponentTeamIds: Array.isArray(d.periodOppnentTeamIds) ? (d.periodOppnentTeamIds as unknown[]).map(String) : [],
    teams,
    picks: parseDraftPicks(d, teams),
    record: headingValue(d, "h2hRecord"),
    rank: headingValue(d, "rank"),
  };
}

/** Ruleset slot of a player as Fantrax holds him: starters by posId, reserve "BN", IR "IR"; minors have none. */
export function rulesSlot(p: FantraxPlayer): string | undefined {
  if (p.status === "active") return POSITION_IDS[p.posId] ?? p.posId;
  if (p.status === "reserve") return "BN";
  if (p.status === "ir") return "IR";
  return undefined;
}

/** The main roster as @fa/rules players (minors set aside), and the current lineup. */
export function toRulesRoster(roster: FantraxRoster): { players: Array<{ id: string; name: string; positions: string[]; status?: string; locked?: boolean; currentSlot: string }>; lineup: SlotAssignment[]; minors: FantraxPlayer[] } {
  const players = [];
  const lineup: SlotAssignment[] = [];
  for (const p of roster.players) {
    const slot = rulesSlot(p);
    if (!slot) continue;
    players.push({ id: p.scorerId, name: p.name, positions: p.positions, status: p.status === "ir" ? "IL" : undefined, locked: p.locked, currentSlot: slot });
    lineup.push({ slot, playerId: p.scorerId });
  }
  return { players, lineup, minors: roster.players.filter((p) => p.status === "minors") };
}

/** The parts of a getTeamRosterInfo response worth keeping on record, and their rough size on Oct 21 2026 (bytes). */
const ARCHIVED_ROSTER_KEYS = ["tables", "displayedSelections", "miscData", "periodOppnentTeamIds", "myTeamIds", "teamHeadingInfo", "settings", "scoringCategoryTypes", "goBackDays", "rosterDisplayMap", "hideRowsLineupChange", "availableActiveViewType", "leagueNotices", "draftPicksData"];

/**
 * A getTeamRosterInfo response trimmed for the archive: the roster table with every raw row (ids, cells, `actions`),
 * the displayed period, the team heading and the draft picks (read since Oct 28 2026; small) stay; the 30-team list, the
 * period lists and the tab definitions (two thirds of the bytes, the same every day) go. The lock heuristic (`locked` = no `actions`) and
 * anything else the parser does not read yet can be checked against these rows after the fact.
 */
export function trimRosterInfo(data: unknown): Record<string, unknown> {
  const d = (data ?? {}) as Raw;
  const out: Record<string, unknown> = {};
  for (const k of ARCHIVED_ROSTER_KEYS) if (k in d) out[k] = d[k];
  return out;
}

/**
 * The roster as Fantrax shows it now, with the raw response for the archive. Only `{ leagueId }` is sent, as the web
 * app does: it answers with Kyle's own team and the current lineup period. Another period is unverified and not sent;
 * another team goes through `fetchTeamRoster` (its `teamId` is sent here and checked there).
 */
export async function fetchRosterInfo(client: FantraxClient, opts: { teamId?: string } = {}): Promise<{ data: unknown; roster: FantraxRoster }> {
  const data = await client.call("getTeamRosterInfo", opts.teamId ? { teamId: opts.teamId } : {});
  return { data, roster: parseRosterInfo(data) };
}

export async function fetchRoster(client: FantraxClient): Promise<FantraxRoster> {
  return (await fetchRosterInfo(client)).roster;
}

export class TeamRosterUnsupportedError extends Error {
  constructor(public readonly requested: string, public readonly got: string) {
    super(`Fantrax getTeamRosterInfo ignored teamId ${requested} and answered with team ${got}: reading another team's roster is not supported by this parameter (docs/fantrax-survey.md).`);
    this.name = "TeamRosterUnsupportedError";
  }
}

/**
 * Another team's roster (an opponent, a trade partner). The `teamId` parameter works: `hawks-daily`'s opponent reads
 * since Oct 23 2026 came back for three different teams, each naming the team asked for. The call still trusts nothing
 * until the response's own `displayedFantasyTeamId` equals the team asked for; otherwise `TeamRosterUnsupportedError`.
 * A read only; the allow list is unchanged.
 */
export async function fetchTeamRoster(client: FantraxClient, teamId: string): Promise<FantraxRoster> {
  return (await fetchTeamRosterInfo(client, teamId)).roster;
}

/** `fetchTeamRoster` with the raw response, for the archive. */
export async function fetchTeamRosterInfo(client: FantraxClient, teamId: string): Promise<{ data: unknown; roster: FantraxRoster }> {
  const read = await fetchRosterInfo(client, { teamId });
  if (read.roster.teamId !== teamId) throw new TeamRosterUnsupportedError(teamId, read.roster.teamId);
  return read;
}
