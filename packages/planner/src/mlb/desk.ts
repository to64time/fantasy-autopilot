import { pacificDay } from "@fa/core";
/**
 * The baseball GM desk (Kyle, Dec 10 2026: "and start on 1", the first of the coordinator's list: "A morning read of
 * your roster, the league's moves and the Slack, with pushes when something matters"; docs/BASEBALL-DESK.md). Built
 * each morning from the worker's read of FODS's baseball pages (`@fa/connector-fods` baseball.ts), the read before it
 * and the baseball Slack's digest. Fixed rules, no model, nothing decided for Kyle: the desk tells, he acts on FODS.
 *
 * What it says: Gwinnett's counts and money; every AAA move since the last read; the market (pending bids, waivers, the
 * trade block); the offseason windows (team control, options, qualifying offers, arbitration, the draft room, the Rule V
 * draft, the draft lottery) and the league calendar; the Slack's tagged posts since the last read. What matters (one
 * push, only when there is something): a move by or with Gwinnett, any AAA trade, a division rival adding a player, a
 * window or the calendar changing, a date 7, 3, 1 or 0 days away, new bids or waivers in AAA, a change on Gwinnett's
 * roster or contracts, a roster count over its limit. The first read sends one summary push instead.
 */
/*
 * FODS's baseball pages as `@fa/connector-fods` (baseball.ts) parses them, structurally: the planner depends on no
 * connector (as `nba/contracts.ts` does with FODS's contracts).
 */
export type ContractCell = number | string | null;
export interface BaseballRosterPlayer {
  id: string;
  name: string;
  milb: boolean;
  positions: string[];
  mlbTeam?: string;
  fpts?: number;
  status: string;
  statusText: string;
  section: string;
  options?: string;
  contract: Record<string, ContractCell>;
}
export interface BaseballRosterPage {
  team: string;
  owner?: string;
  isbpBalance?: number;
  milbBalance?: number;
  counts: Record<string, { n: number; max?: number; note?: string }>;
  financials: Record<string, Record<string, number>>;
  years: string[];
  players: BaseballRosterPlayer[];
  deadCap: Array<{ player: string; year: number; amount?: number; note?: string }>;
  sections: Array<{ title: string; players: number; empty?: string }>;
  teamId?: string;
}
export interface BaseballActivity {
  at: string;
  type: string;
  league: string;
  team: string;
  details: string;
}
export interface BaseballTableRow {
  cells: Record<string, string>;
  playerId?: string;
}
export interface BaseballTradeBlockEntry {
  team: string;
  teamId?: string;
  playerId?: string;
  name: string;
  positions: string[];
  mlbTeam?: string;
  contract: Record<string, ContractCell>;
  notes?: string;
}
export interface BaseballCalendar {
  year?: number;
  dates: Array<{ date: string; event: string; when: string }>;
  empty?: string;
}
/** One team's row on FODS's standings page (Division view): its league and division are the headings above the table. */
export interface BaseballStandingsRow {
  team: string;
  teamId?: string;
  /** "American League" / "National League". */
  league: string;
  /** "East", "Central", "West". */
  division: string;
  w: number;
  l: number;
  /** Ties (FODS shows a T column when any team has one). */
  t?: number;
  pct?: number;
  /** Games behind the division leader ("—" for the leader: 0). */
  gb?: number;
  /** Fantasy points scored (the tiebreak after head-to-head). */
  pf?: number;
  /** FODS's playoff mark on the row (bye, div, wc), when it shows one. */
  seed?: string;
}
export interface BaseballStandings {
  season?: number;
  /** "Computed from N settled matchups". */
  settled?: number;
  rows: BaseballStandingsRow[];
}
export interface BaseballPageState {
  title: string;
  text: string;
  lines?: string[];
  tables: Array<{ headers: string[]; rows: BaseballTableRow[] }>;
}

export const BASEBALL_DESK_KIND = "baseball-desk";
export const BASEBALL_DESK_READ_KIND = "baseball-desk-read";
export const BASEBALL_LEAGUE_ROSTERS_KIND = "baseball-league-rosters";

export interface BaseballDeskConfig {
  /** FODS's league_id (AAA). */
  leagueId: string;
  /** The league's short name as the transaction log shows it ("AAA"). */
  league: string;
  myTeam: { id: string; name: string };
  division: { name: string; teams: string[] };
  /** Every team's FODS id, for the weekly read of all 30 rosters. */
  teams: Array<{ id: string; name: string }>;
  /** The Pacific weekday the 30 rosters are read (0 Sunday … 6 Saturday). */
  rostersWeekday: number;
  /** A calendar date this many days away (or 3, 1, 0) is pushed. */
  deadlineDays: number;
  /**
   * The offseason pages read as states, by key. A `quiet` page is read and stored (and shown on the desk) but its changes
   * are never pushed from here: a long list whose own plan tells Kyle what matters (the Rule V eligible list,
   * docs/BASEBALL-RULE5.md).
   */
  windows: Array<{ key: string; label: string; quiet?: boolean }>;
}

/** One morning's read of FODS (the worker's `readBaseballDesk`). */
export interface BaseballDeskRead {
  readAt: string;
  myTeam?: BaseballRosterPage;
  /** The league's transaction log, newest first (the last 60 days, and at least the newest 30 rows). */
  activity?: BaseballActivity[];
  bids?: BaseballTableRow[];
  waivers?: BaseballTableRow[];
  tradeBlock?: BaseballTradeBlockEntry[];
  calendars?: BaseballCalendar[];
  /** FODS's standings in season (the deadline plan's race; `readStandings`, Opening Day to the season's end). */
  standings?: BaseballStandings;
  /** The offseason pages by key (`config.windows`). */
  windows?: Record<string, BaseballPageState>;
  /** Pages that could not be read (the rest of the read stands). */
  missed: Array<{ page: string; error: string }>;
  /** When the 30 rosters were read with it (stored apart, `baseball-league-rosters`). */
  rostersReadAt?: string;
  /**
   * The calendar countdown marks already told, by date (`<year>|<event>|<date>` → the nearest mark told, in days), so a
   * mark missed on a morning the desk did not run is told at the next read, once (audit R-29).
   */
  countdownTold?: Record<string, number>;
}

export interface BaseballDeskSlackPost {
  id: string;
  at: string;
  author: string;
  channel?: string;
  conversation: string;
  tags: string[];
  text: string;
  mine: boolean;
  bot: boolean;
  permalink?: string;
}

export interface BaseballDeskSection {
  id: string;
  title: string;
  lines: string[];
}

export interface BaseballDesk {
  builtAt: string;
  readAt: string;
  previousReadAt?: string;
  first: boolean;
  /** The push's lines, most important first (empty: nothing new that needs Kyle). */
  matters: string[];
  sections: BaseballDeskSection[];
  push?: { title: string; body: string };
  /** The countdown marks told up to and with this desk: stored on the read for the next one (audit R-29). */
  countdownTold?: Record<string, number>;
  /** Numbers for the site and the next read. */
  team?: { counts: BaseballRosterPage["counts"]; payroll: Record<string, number>; taxLine: Record<string, number>; taxSpace: Record<string, number> };
}

export interface BaseballDeskInput {
  now: Date;
  config: BaseballDeskConfig;
  read: BaseballDeskRead;
  previous?: BaseballDeskRead;
  /** The baseball Slack digest's tagged posts (newest first). */
  slack?: BaseballDeskSlackPost[];
}

const MAX_MOVE_LINES = 25;
const MAX_PUSH_LINES = 6;

const pacificTitle = (d: Date) => d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "America/Los_Angeles" });
const pacificWhen = (iso: string) => new Date(iso).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/Los_Angeles" });
const pacificDate = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Los_Angeles" });

/** $217,373,067 → "$217.4M"; under a million → "$780K". */
export function money(n: number): string {
  const sign = n < 0 ? "-" : "";
  const a = Math.abs(n);
  if (a >= 1_000_000) return `${sign}$${(a / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (a >= 1_000) return `${sign}$${Math.round(a / 1_000)}K`;
  return `${sign}$${a}`;
}

const cellText = (c: ContractCell | undefined) => (c === undefined || c === null ? "--" : typeof c === "number" ? money(c) : c);

export const activityKey = (a: BaseballActivity) => `${a.at}|${a.team}|${a.details}`;

/** The moves in `read` that `previous` did not have (all of them on a first read). */
export function newMoves(read: BaseballActivity[], previous: BaseballActivity[] | undefined): BaseballActivity[] {
  if (!previous) return [];
  const seen = new Set(previous.map(activityKey));
  const newest = previous.reduce((m, a) => (a.at > m ? a.at : m), "");
  return read.filter((a) => !seen.has(activityKey(a)) && a.at >= newest);
}

/** What changed on one roster between two reads: players in, out, moved, contracts changed. */
export function rosterChanges(cur: BaseballRosterPage, prev: BaseballRosterPage | undefined): string[] {
  if (!prev) return [];
  const before = new Map(prev.players.map((p) => [p.id, p]));
  const now = new Map(cur.players.map((p) => [p.id, p]));
  const out: string[] = [];
  const contractOf = (p: BaseballRosterPlayer) => Object.entries(p.contract).map(([y, c]) => `${y} ${cellText(c)}`).join(", ");
  for (const p of cur.players) {
    const b = before.get(p.id);
    if (!b) {
      out.push(`Added ${p.name} (${p.positions.join(",") || "?"}, ${p.statusText}; ${contractOf(p) || "no contract shown"})`);
      continue;
    }
    if (b.statusText !== p.statusText) out.push(`${p.name}: ${b.statusText} → ${p.statusText}`);
    const years = [...new Set([...Object.keys(b.contract), ...Object.keys(p.contract)])].sort();
    const changed = years.filter((y) => (b.contract[y] ?? null) !== (p.contract[y] ?? null));
    if (changed.length) out.push(`${p.name}'s contract: ${changed.map((y) => `${y} ${cellText(b.contract[y])} → ${cellText(p.contract[y])}`).join(", ")}`);
  }
  for (const b of prev.players) if (!now.has(b.id)) out.push(`Gone: ${b.name} (was ${b.statusText})`);
  return out;
}

/** "Sun, Feb 15" in `year` → "2027-02-15"; undefined when it does not read. */
export function calendarDay(date: string, year: number | undefined): string | undefined {
  if (!year) return undefined;
  const m = date.match(/([A-Z][a-z]{2})\w*\s+(\d{1,2})/);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const mi = m ? months.indexOf(m[1]!) : -1;
  if (mi < 0) return undefined;
  return `${year}-${String(mi + 1).padStart(2, "0")}-${String(Number(m![2])).padStart(2, "0")}`;
}

const daysBetween = (fromDay: string, toDay: string) => Math.round((Date.parse(`${toDay}T12:00:00Z`) - Date.parse(`${fromDay}T12:00:00Z`)) / 86_400_000);

function calendarKey(c: BaseballCalendar): string[] {
  return c.dates.map((d) => `${c.year}|${d.event}|${d.date}`);
}

/** At most this many of Gwinnett's rows named on a window's line (a long list, such as the Rule V eligible list). */
const YOURS_MAX = 12;

const STATE_WORDS = /\b(no|not|hasn't|haven't|closed|opens?|opened|due|set|deadline|until|submitted|pending|is \$)\b/i;

/**
 * A page state's gist for a line: its lines that say where things stand ("No TC players on your team.", "The Rule V
 * draft room is closed.") rather than how the page works (its explanation comes first, so the last two such lines); the words cut
 * short when the page has no lines.
 */
export function gist(s: BaseballPageState, max = 160): string {
  const state = (s.lines ?? []).filter((l) => l !== s.title && l.length >= 12 && l.length <= 200 && STATE_WORDS.test(l)).slice(-2);
  const t = state.length ? state.join(" ") : s.text.startsWith(s.title) ? s.text.slice(s.title.length).trim() : s.text;
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

/** A page state's identity (a stored read comes back from jsonb with its keys reordered: cells are sorted by name). */
const stateKey = (s: BaseballPageState) =>
  JSON.stringify([s.text, s.tables.map((t) => t.rows.map((r) => [r.playerId ?? "", ...Object.entries(r.cells).sort(([a], [b]) => a.localeCompare(b)).map(([, v]) => v)]))]);

const sentences = (t: string) => t.split(/(?<=[.!?])\s+/).map((x) => x.trim()).filter(Boolean);

/** What a page says now that it did not say before: its new sentences, or how its tables changed. */
export function stateChange(before: BaseballPageState, now: BaseballPageState, max = 160): string {
  const parts = (p: BaseballPageState) => (p.lines?.length ? p.lines : sentences(p.text.startsWith(p.title) ? p.text.slice(p.title.length) : p.text));
  const had = new Set(parts(before));
  const fresh = parts(now).filter((x) => !had.has(x)).join(" ");
  const rows = (s: BaseballPageState) => s.tables.reduce((n, t) => n + t.rows.length, 0);
  const tables = rows(before) !== rows(now) ? `${rows(now)} row${rows(now) === 1 ? "" : "s"} (was ${rows(before)})` : fresh ? "" : "its table changed";
  const out = [fresh, tables].filter(Boolean).join("; ") || (now.title !== before.title ? now.title : "its page changed");
  return out.length > max ? `${out.slice(0, max - 1).trimEnd()}…` : out;
}

function teamNumbers(t: BaseballRosterPage) {
  return { counts: t.counts, payroll: t.financials["Total Payroll"] ?? {}, taxLine: t.financials["Luxury Tax Limit"] ?? {}, taxSpace: t.financials["Tax Space (+/-)"] ?? {} };
}

/** The 26-man, 40-man and SP counts over their limits. */
export function overLimits(t: BaseballRosterPage): string[] {
  return Object.entries(t.counts)
    .filter(([label, c]) => c.max !== undefined && c.n > c.max && label !== "Extensions" && label !== "Restructures")
    .map(([label, c]) => `${label} ${c.n}/${c.max}`);
}

function teamLines(t: BaseballRosterPage, season: string): string[] {
  const c = t.counts;
  const count = (label: string) => (c[label] ? `${c[label]!.n}${c[label]!.max !== undefined ? `/${c[label]!.max}` : ""}` : "?");
  const lines = [`26-man ${count("26-Man")} · 40-man ${count("40-Man")}${c["40-Man"] && c["40-Man"].max !== undefined && c["40-Man"].n >= c["40-Man"].max ? " (full)" : ""} · SP on the 26-man ${count("SP on 26-Man")} · minors ${count("Minors")}`];
  const pay = t.financials["Total Payroll"]?.[season];
  const line = t.financials["Luxury Tax Limit"]?.[season];
  const space = t.financials["Tax Space (+/-)"]?.[season];
  if (pay !== undefined && line !== undefined && space !== undefined) lines.push(`${season} payroll ${money(pay)}: ${space >= 0 ? `${money(space)} under` : `${money(-space)} over`} the ${money(line)} tax line`);
  const dead = Object.entries(t.financials["Dead Cap"] ?? {}).filter(([, v]) => v);
  if (dead.length) lines.push(`Dead cap: ${dead.map(([y, v]) => `${y} ${money(v)}`).join(", ")}`);
  const ext = c.Extensions;
  if (ext) lines.push(`Extensions ${ext.n}/${ext.max ?? "?"}${ext.note ? ` (${ext.note})` : ""}${ext.max !== undefined && ext.n > ext.max ? ": FODS shows more than the limit, a question for the commissioner" : ""}`);
  if (c.Restructures) lines.push(`Restructures ${c.Restructures.n}/${c.Restructures.max ?? "?"}`);
  if (t.isbpBalance !== undefined || t.milbBalance !== undefined) lines.push(`ISBP ${money(t.isbpBalance ?? 0)} · MiLB ${money(t.milbBalance ?? 0)}`);
  return lines;
}

const moveLine = (a: BaseballActivity) => `${pacificDate(a.at)} · ${a.type}: ${a.details}`;

/** Build the desk (see the module's header). */
export function buildBaseballDesk(input: BaseballDeskInput): BaseballDesk {
  const { now, config, read, previous } = input;
  const first = !previous;
  const today = pacificDay(now);
  const nextSeason = String(Number(today.slice(0, 4)) + (Number(today.slice(5, 7)) >= 10 ? 1 : 0));
  const matters: string[] = [];
  const sections: BaseballDeskSection[] = [];
  const me = config.myTeam.name;
  const mentionsMe = (a: BaseballActivity) => a.team === me || a.details.includes(me);

  // Gwinnett.
  const team = read.myTeam;
  if (team) {
    const changes = rosterChanges(team, previous?.myTeam);
    const over = overLimits(team);
    for (const o of over) matters.push(`Over the limit: ${o}`);
    if (changes.length) matters.push(`Your roster: ${changes.slice(0, 2).join("; ")}${changes.length > 2 ? `; and ${changes.length - 2} more` : ""}`);
    sections.push({ id: "team", title: me, lines: [...teamLines(team, nextSeason), ...(changes.length ? ["Since the last read:", ...changes] : previous?.myTeam ? ["No change on the roster since the last read."] : [])] });
  }

  // The league's moves.
  const activity = read.activity ?? [];
  const fresh = newMoves(activity, previous?.activity);
  const moveSection: string[] = [];
  if (first) {
    const last = activity[0];
    moveSection.push(last ? `The last ${config.league} move on FODS: ${moveLine(last)}` : `No ${config.league} moves on FODS's log.`);
  } else if (!fresh.length) {
    moveSection.push(`No ${config.league} moves since ${pacificWhen(previous!.readAt)}.`);
  } else {
    moveSection.push(`${fresh.length} ${config.league} move${fresh.length === 1 ? "" : "s"} since ${pacificWhen(previous!.readAt)}:`);
    moveSection.push(...fresh.slice(0, MAX_MOVE_LINES).map(moveLine));
    if (fresh.length > MAX_MOVE_LINES) moveSection.push(`and ${fresh.length - MAX_MOVE_LINES} more on FODS's transaction log`);
    const mine = fresh.filter(mentionsMe);
    const trades = fresh.filter((a) => /trade/i.test(a.type) && !mentionsMe(a));
    const rivals = fresh.filter((a) => !mentionsMe(a) && !/trade/i.test(a.type) && /added/i.test(a.type) && config.division.teams.includes(a.team));
    for (const a of mine) matters.push(`${me}: ${a.details}`);
    for (const a of trades) matters.push(`Trade: ${a.details}`);
    for (const a of rivals) matters.push(`${config.division.name}: ${a.details}`);
    const rest = fresh.length - mine.length - trades.length - rivals.length;
    if (rest > 0 && (mine.length || trades.length || rivals.length)) matters.push(`and ${rest} other ${config.league} move${rest === 1 ? "" : "s"}`);
  }
  sections.push({ id: "moves", title: "League moves", lines: moveSection });

  // The market.
  const market: string[] = [];
  const bids = read.bids ?? [];
  const waivers = read.waivers ?? [];
  const block = read.tradeBlock ?? [];
  const idOf = (r: BaseballTableRow) => r.playerId ?? r.cells.Player ?? "";
  // A page that was not read says so here (audit B-57): "none" is only ever said of a page that was read, and a part
  // is compared only with a read that had it.
  if (!read.bids) market.push(`${config.league}'s pending free-agent bids: not read this morning.`);
  else if (bids.length) {
    market.push(`${bids.length} pending free-agent bid${bids.length === 1 ? "" : "s"} in ${config.league}:`);
    market.push(...bids.slice(0, 10).map((b) => `${b.cells.Player ?? "?"} (${b.cells.Position ?? "?"}): ${b.cells["High Bidder"] ?? "?"}, ${b.cells.Years ?? "?"} yr at ${b.cells.AAV ?? "?"}${b.cells["Time Remaining"] ? `, ${b.cells["Time Remaining"]}` : ""}`));
  } else market.push(`No pending free-agent bids in ${config.league}.`);
  if (!first && read.bids && previous!.bids) {
    const had = new Set(previous!.bids.map(idOf));
    const newBids = bids.filter((b) => !had.has(idOf(b)));
    if (newBids.length) matters.push(`Free agency: ${newBids.length} new bid${newBids.length === 1 ? "" : "s"} (${newBids.slice(0, 3).map((b) => b.cells.Player).join(", ")}${newBids.length > 3 ? ", …" : ""})`);
  }
  if (!read.waivers) market.push(`${config.league}'s waiver wire: not read this morning.`);
  else if (waivers.length) market.push(`On waivers: ${waivers.map((w) => `${w.cells.Player ?? "?"} (${w.cells.Position ?? "?"}, ${w.cells["MLB Team"] ?? "?"}, ${w.cells.Expires ?? "?"})`).join("; ")}`);
  else market.push(`Nobody on ${config.league}'s waiver wire.`);
  if (!first && read.waivers && previous!.waivers) {
    const had = new Set(previous!.waivers.map(idOf));
    const newW = waivers.filter((w) => !had.has(idOf(w)));
    if (newW.length) matters.push(`On waivers: ${newW.map((w) => `${w.cells.Player} (${w.cells.Position ?? "?"})`).join(", ")}`);
  }
  const blockKey = (e: BaseballTradeBlockEntry) => `${e.team}|${e.playerId ?? e.name}`;
  const blockTeams = new Set(block.map((e) => e.team));
  market.push(read.tradeBlock ? `Trade block: ${block.length} player${block.length === 1 ? "" : "s"} from ${blockTeams.size} team${blockTeams.size === 1 ? "" : "s"}.` : "Trade block: not read this morning.");
  if (!first && read.tradeBlock && previous!.tradeBlock) {
    const had = new Set(previous!.tradeBlock.map(blockKey));
    const added = block.filter((e) => !had.has(blockKey(e)));
    if (added.length) market.push(`New on the block: ${added.map((e) => `${e.name} (${e.team}${e.notes ? `: "${e.notes}"` : ""})`).join("; ")}`);
  }
  const rivalBlock = block.filter((e) => config.division.teams.includes(e.team) && e.team !== me);
  if (rivalBlock.length) market.push(`${config.division.name} rivals shopping: ${rivalBlock.map((e) => `${e.name} (${e.team})`).join(", ")}`);
  sections.push({ id: "market", title: "Market", lines: market });

  // The offseason windows.
  const windows: string[] = [];
  for (const w of config.windows) {
    const s = read.windows?.[w.key];
    if (!s) {
      windows.push(`${w.label}: not read this morning`);
      continue;
    }
    const before = previous?.windows?.[w.key];
    const changed = !first && before && stateKey(before) !== stateKey(s);
    const rows = s.tables.flatMap((t) => t.rows);
    const myRows = rows.filter((r) => Object.values(r.cells).some((v) => v.includes(me)));
    const what = changed ? stateChange(before, s) : undefined;
    const mine = myRows.map((r) => r.cells.Player ?? Object.values(r.cells)[0]);
    const yours = mine.length > YOURS_MAX ? `${mine.slice(0, YOURS_MAX).join(", ")} and ${mine.length - YOURS_MAX} more` : mine.join(", ");
    windows.push(`${w.label}${what ? ` (new: ${what})` : ""}: ${gist(s)}${myRows.length ? ` Yours: ${yours}.` : ""}`);
    if (what && !w.quiet) matters.push(`${w.label} on FODS: ${what}`);
  }
  sections.push({ id: "windows", title: "Offseason windows", lines: windows });

  // The calendar.
  const cal: string[] = [];
  // The countdown marks, nearest last (7, 3, 1, 0 days). A date is told when it reaches a mark; a mark the desk missed
  // (no run that morning) is told at the first read on or after it, once (audit R-29). A baseline from before the marks
  // were kept is seeded without a push, so the first read after the change does not ring for every date within a week.
  const marks = [...new Set([config.deadlineDays, 3, 1, 0])].sort((a, b) => b - a);
  const toldBefore = previous?.countdownTold;
  const told: Record<string, number> = {};
  const prevKeys = new Set((previous?.calendars ?? []).flatMap(calendarKey));
  for (const c of read.calendars ?? []) {
    if (!c.dates.length) {
      cal.push(`${c.year ?? "?"}: ${c.empty ?? "no dates"}`);
      continue;
    }
    const added = c.dates.filter((d) => !prevKeys.has(`${c.year}|${d.event}|${d.date}`));
    if (!first && previous?.calendars && added.length) matters.push(`${c.year} calendar: ${added.map((d) => `${d.event} ${d.date}`).join(", ")}`);
    for (const d of c.dates) {
      const day = calendarDay(d.date, c.year);
      const away = day ? daysBetween(today, day) : undefined;
      const passed = /passed/i.test(d.when) || (away !== undefined && away < 0);
      if (passed) continue;
      cal.push(`${d.event}: ${d.date}${c.year ? ` ${c.year}` : ""}${away !== undefined ? ` (${away === 0 ? "today" : away === 1 ? "tomorrow" : `in ${away} days`})` : ""}`);
      if (away === undefined) continue;
      const key = `${c.year ?? "?"}|${d.event}|${d.date}`;
      const before = toldBefore?.[key];
      if (before !== undefined) told[key] = before;
      const reached = marks.filter((m) => m >= away).at(-1);
      if (reached === undefined || (before !== undefined && before <= reached)) continue;
      told[key] = reached;
      const exact = away === reached;
      if (exact || first || toldBefore) matters.push(`${away === 0 ? "Today" : away === 1 ? "Tomorrow" : `In ${away} days`}: ${d.event} (${d.date})`);
    }
    if (c.dates.every((d) => /passed/i.test(d.when))) cal.push(`${c.year}: every date has passed (${c.dates.map((d) => `${d.event} ${d.date}`).join(", ")})`);
  }
  sections.push({ id: "calendar", title: "Calendar", lines: cal.length ? cal : ["The league calendar was not read."] });

  // The Slack (already pushed hourly by its own read: listed here, never pushed again).
  const since = previous?.readAt;
  const posts = (input.slack ?? []).filter((p) => !p.mine && !p.bot && (!since || p.at > since));
  const slack = posts.length
    ? [`${posts.length} post${posts.length === 1 ? "" : "s"} worth a look${since ? ` since ${pacificWhen(since)}` : ""}:`, ...posts.slice(0, 8).map((p) => `${pacificWhen(p.at)} · ${p.conversation === "dm" ? `DM from ${p.author}` : `${p.author} in #${p.channel ?? "?"}`}: ${p.text.length > 160 ? `${p.text.slice(0, 159)}…` : p.text}`)]
    : [since ? `Nothing new worth a look in the league's Slack since ${pacificWhen(since)}.` : "Nothing worth a look in the league's Slack."];
  sections.push({ id: "slack", title: "Slack", lines: slack });

  // What was read.
  const reads = [`Read FODS ${pacificWhen(read.readAt)}${read.rostersReadAt ? `, with all ${config.teams.length} rosters` : ""}.`];
  for (const m of read.missed) reads.push(`Not read: ${m.page} (${m.error})`);
  sections.push({ id: "reads", title: "Reads", lines: reads });

  // The first read: one summary instead.
  if (first) {
    const t = read.myTeam;
    const summary = [
      t ? teamLines(t, nextSeason).slice(0, 2).join("; ") : undefined,
      moveSection[0],
      (read.calendars ?? []).map((c) => (c.dates.length ? undefined : `${c.year}: ${c.empty ?? "no dates"}`)).filter(Boolean).join(" ") || undefined,
      "From now on: a push only when something changes that matters.",
    ].filter((x): x is string => !!x);
    matters.splice(0, matters.length, ...summary);
  }
  sections.unshift({ id: "matters", title: "What matters", lines: matters.length ? matters : ["Nothing new that needs you."] });

  const push = matters.length ? { title: first ? `${me} desk is on` : `${me} desk, ${pacificTitle(now)}`, body: [...matters.slice(0, MAX_PUSH_LINES), ...(matters.length > MAX_PUSH_LINES ? [`and ${matters.length - MAX_PUSH_LINES} more on the site`] : [])].join("\n") } : undefined;
  return {
    builtAt: now.toISOString(),
    readAt: read.readAt,
    ...(previous ? { previousReadAt: previous.readAt } : {}),
    first,
    matters,
    sections,
    ...(push ? { push } : {}),
    // The calendar not read keeps the marks as they were.
    countdownTold: read.calendars?.length ? told : { ...(toldBefore ?? {}) },
    ...(team ? { team: teamNumbers(team) } : {}),
  };
}

/**
 * The read to compare a morning against: the newest earlier read (`reads` newest first), with each part it missed taken
 * from the newest older read that had it, so a page FODS failed to serve one morning neither hides the next morning's
 * news nor brings old news back as new.
 */
export function deskBaseline(reads: BaseballDeskRead[]): BaseballDeskRead | undefined {
  const [newest, ...older] = reads;
  if (!newest) return undefined;
  const base: BaseballDeskRead = { ...newest, ...(newest.countdownTold ? { countdownTold: { ...newest.countdownTold } } : {}), windows: { ...(newest.windows ?? {}) }, calendars: [...(newest.calendars ?? [])] };
  for (const r of older) {
    if (!base.myTeam && r.myTeam) base.myTeam = r.myTeam;
    if (!base.activity && r.activity) base.activity = r.activity;
    if (!base.bids && r.bids) base.bids = r.bids;
    if (!base.waivers && r.waivers) base.waivers = r.waivers;
    if (!base.tradeBlock && r.tradeBlock) base.tradeBlock = r.tradeBlock;
    for (const [k, s] of Object.entries(r.windows ?? {})) if (!base.windows![k]) base.windows![k] = s;
    for (const c of r.calendars ?? []) if (!base.calendars!.some((b) => b.year === c.year)) base.calendars!.push(c);
    // The nearest mark told for each date in any kept read (a read whose calendar failed carries none of its own).
    for (const [k, m] of Object.entries(r.countdownTold ?? {})) {
      base.countdownTold ??= {};
      if (base.countdownTold[k] === undefined || m < base.countdownTold[k]!) base.countdownTold[k] = m;
    }
  }
  return base;
}

/** Keep the log's last 60 days, and at least its newest 30 rows (the next read's "since"). */
export function keptActivity(rows: BaseballActivity[], now: Date): BaseballActivity[] {
  const cut = new Date(now.getTime() - 60 * 86_400_000).toISOString();
  return rows.filter((a, i) => i < 30 || a.at >= cut);
}

/** Whether today's read takes all the rosters: the configured weekday, or no rosters read in 8 days. */
export function rostersDue(now: Date, config: Pick<BaseballDeskConfig, "rostersWeekday">, lastRead: string | undefined): boolean {
  if (!lastRead || now.getTime() - Date.parse(lastRead) > 8 * 86_400_000) return true;
  const weekday = new Date(`${pacificDay(now)}T12:00:00Z`).getUTCDay();
  return weekday === config.rostersWeekday && pacificDay(new Date(lastRead)) !== pacificDay(now);
}
