/**
 * The app's team pages (Kyle, Nov 21 2026; docs/NOTIFICATIONS-APP.md → Step 4): a tab per team, "front office on top",
 * then the lineup and matchup, injuries and league news, standings and the season. Pure shaping of the snapshots the
 * site already reads, so it is tested without a database; the page loads them.
 */
import type { FodsCapPage } from "@fa/connector-fods";
import { fodsPayroll } from "@fa/planner/nba-fee-due";
import type { LeagueTalk, TalkPost } from "@fa/planner/nba-league-talk";
import type { ConferenceRace } from "@fa/planner/nba-race";
import { type Cap, CAP_BAND_LABEL, type Ruleset, capSheet, loadRuleset } from "@fa/rules";
import type { NflPlan } from "./nfl";
import { siteClock, siteDay, siteStamp } from "./site-time";

/** A league's tab: the Hawks first (they play nearly every day), then the rest in the registry's order. */
export function tabOrder<T extends { id: string; sport: string }>(leagues: readonly T[]): T[] {
  return [...leagues].sort((a, b) => Number(b.sport === "nba") - Number(a.sport === "nba"));
}

/** A team's name without the league's in brackets: "Atlanta Hawks (The Dynasty Association)" → "Atlanta Hawks". */
export function teamLabel(name: string): string {
  return name.replace(/\s*\([^)]*\)\s*$/, "").trim() || name.trim();
}

/** A tab's label: the team name's last word when it has several ("Atlanta Hawks" → "Hawks"), else the name. */
export function tabLabel(name: string): string {
  const words = teamLabel(name).split(/\s+/);
  return words.length > 1 ? words[words.length - 1]! : words[0]!;
}

/**
 * A ruleset stored with a snapshot (the FODS read's, the NFL plan's), read without throwing (audit section 5, item 9):
 * one the site's schema no longer accepts (a field made required since the read) is none, and the page shows what it
 * can without it instead of a 500 until the next read stores the ruleset again. The reason goes to the site's log.
 */
export function storedRuleset(input: unknown, what = "snapshot"): Ruleset | undefined {
  const r = loadRuleset(input);
  if (r.ok && r.ruleset) return r.ruleset;
  console.error(`the ruleset stored with the ${what} does not load: ${r.issues.filter((i) => i.severity === "error").map((i) => `${i.code}: ${i.message}`).join("; ").slice(0, 500)}`);
  return undefined;
}

/** FODS's salaries count as stale after two days (the nightly read); the page says so beside the numbers. */
export const CAP_STALE_MS = 2 * 86_400_000;

export interface CapSummary {
  payroll: number;
  band: string;
  /** Each line and the room under it (negative = over it), the cap's own order. */
  lines: Array<{ label: string; room: number }>;
  asOf: Date;
  stale: boolean;
}

export function capSummary(input: { page: FodsCapPage; cap: Cap | undefined; fetchedAt: Date; now: Date }): CapSummary | undefined {
  if (!input.cap) return undefined;
  // FODS's own count (its space to the lines), as the Cap tab and the trade checker use it (Kyle's "Payroll fix", Dec 3 2026).
  const payroll = fodsPayroll(input.page, input.cap);
  if (payroll === undefined) return undefined;
  const sheet = capSheet(input.cap, payroll);
  return {
    payroll: sheet.payroll,
    band: CAP_BAND_LABEL[sheet.band],
    lines: sheet.lines.filter((l) => l.id !== "floor").map((l) => ({ label: l.label, room: l.room })),
    asOf: input.fetchedAt,
    stale: input.now.getTime() - input.fetchedAt.getTime() > CAP_STALE_MS,
  };
}

/** A starter or bench row of the Hawks' daily plan, as stored (the plan carries more than the site's type names). */
export interface HawksPlanRow {
  slot: string;
  id?: string;
  name: string;
  expected: number;
  note: string;
  pPlay?: number;
  tipoff?: string;
  athleteId?: string;
}

/** The day's flag for a player in a word, from the plan's note: "no game", "GTD", "OUT", "OFS", or none. */
export function dayFlag(row: Pick<HawksPlanRow, "note" | "pPlay">): string | undefined {
  if (/no game today/.test(row.note)) return "no game";
  const tag = row.note.match(/:\s*(GTD|OUT|OFS|DTD)\b/);
  if (tag) return tag[1];
  if (/treated as no game/.test(row.note)) return "no game";
  return undefined;
}

/** An ESPN injury row as the `nba-injuries-live` snapshot stores it. */
export interface InjuryRow {
  name: string;
  team?: string;
  status: string;
  injury?: string;
  comment?: string;
  athleteId?: string;
  returnDate?: string;
  fantasyStatus?: string;
  updatedAt?: string;
}

/**
 * An `nba-injuries-live` snapshot's list, checked (audit BUG-162): a failed read stores `{ fetchedAt, error }` (and
 * `raw` for an unrecognized answer) with no `rows`, so this gives no rows and the read's error, never a crash; rows
 * without a name are left out.
 */
export function liveInjuryList(payload: unknown): { rows: InjuryRow[]; error?: string } {
  const p = (payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {}) as { rows?: unknown; error?: unknown };
  if (typeof p.error === "string" && p.error) return { rows: [], error: p.error };
  if (!Array.isArray(p.rows)) return { rows: [], error: "no list in the read" };
  return { rows: p.rows.filter((r): r is InjuryRow => !!r && typeof r === "object" && typeof (r as { name?: unknown }).name === "string") };
}

/** My players on ESPN's injury list, matched by ESPN id only (never by a guessed name); starters first. */
export function myInjuries(players: ReadonlyArray<Pick<HawksPlanRow, "name" | "athleteId" | "slot">>, rows: readonly InjuryRow[]): Array<InjuryRow & { slot: string }> {
  const byId = new Map(rows.filter((r) => r.athleteId).map((r) => [r.athleteId!, r]));
  const out: Array<InjuryRow & { slot: string }> = [];
  for (const p of players) {
    const r = p.athleteId ? byId.get(p.athleteId) : undefined;
    if (r) out.push({ ...r, name: p.name, slot: p.slot });
  }
  return out.sort((a, b) => Number(a.slot === "BN") - Number(b.slot === "BN"));
}

/** Slack's markup out of a post for a one-line preview: emoji codes, bold and links. */
export function plainSlack(text: string): string {
  return text
    .replace(/<([^|>]+)\|([^>]+)>/g, "$2")
    .replace(/<(https?:[^>]+)>/g, "$1")
    .replace(/<!(channel|here|everyone)>/g, "")
    .replace(/<@[A-Z0-9]+>/g, "@owner")
    .replace(/:[a-z0-9_+-]+:/g, "")
    .replace(/[*_~]([^*_~\n]+)[*_~]/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

const NEWSY: ReadonlyArray<TalkPost["kind"]> = ["trade-block", "deal", "announcement", "agent"];

/**
 * The league's talk for the page: the posts that name my team or one of my players (not my own), newest first; when
 * none do, the newest trade-block, deal, announcement and agent posts, with `aboutMe` false so the page says which.
 */
export function talkForMe(talk: Pick<LeagueTalk, "posts">, myTeamId: string | undefined, myPlayerIds: ReadonlySet<string>, limit = 4): { posts: TalkPost[]; aboutMe: boolean } {
  const newest = [...talk.posts].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const names = (p: TalkPost) => [...p.mentions, ...p.wants, ...p.shopping];
  const aboutMe = newest.filter((p) => !p.mine && (names(p).some((m) => myPlayerIds.has(m.id) || (myTeamId !== undefined && m.teamId === myTeamId)) || (myTeamId !== undefined && (p.withTeamId === myTeamId || (p.aboutTeamIds ?? []).includes(myTeamId)))));
  if (aboutMe.length) return { posts: aboutMe.slice(0, limit), aboutMe: true };
  return { posts: newest.filter((p) => !p.mine && NEWSY.includes(p.kind)).slice(0, limit), aboutMe: false };
}

export interface StandingRow {
  teamId: string;
  name: string;
  rank: number;
  wins: number;
  losses: number;
  ties: number;
  pointsFor: number;
  pointsAgainst?: number;
  /** Fantrax's chance of winning the division (its "% Playoffs" column; see @fa/connector-fantrax StandingsRow). */
  divisionOdds?: number;
}

/** The leader and the teams around mine (`around` either side), by rank; `gapBefore` marks a skipped stretch. */
export function standingsAround(rows: readonly StandingRow[], myTeamId: string | undefined, around = 2): { rows: Array<StandingRow & { me: boolean; gapBefore: boolean }>; mine?: StandingRow } {
  const sorted = [...rows].sort((a, b) => a.rank - b.rank);
  const i = sorted.findIndex((r) => r.teamId === myTeamId);
  if (i < 0) return { rows: sorted.slice(0, 5).map((r) => ({ ...r, me: false, gapBefore: false })) };
  const keep = new Set<number>([0]);
  for (let k = Math.max(0, i - around); k <= Math.min(sorted.length - 1, i + around); k++) keep.add(k);
  const idx = [...keep].sort((a, b) => a - b);
  return {
    rows: idx.map((k, n) => ({ ...sorted[k]!, me: k === i, gapBefore: n > 0 && k - idx[n - 1]! > 1 })),
    mine: sorted[i],
  };
}

/** "10-25" ("10-25-1" with ties). */
export const wl = (r: { wins: number; losses: number; ties: number }) => `${r.wins}-${r.losses}${r.ties ? `-${r.ties}` : ""}`;

/** 1 → "1st", 11 → "11th", 22 → "22nd". */
export function ordinal(n: number): string {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th";
  return `${n}${suffix}`;
}

/** Games as the page says them: 2 → "2", 2.5 → "2.5", 0 → "0". */
export const games = (x: number): string => (Number.isInteger(x) ? String(x) : x.toFixed(1));

const lastWord = (name: string): string => name.trim().split(/\s+/).slice(-1)[0] ?? name;

/**
 * The race tile beside my seed (the East race, Kyle Nov 21 2026): in the top six, my lead on the 7th seed; in the
 * play-in, how far back of the 6th; outside it, how far back of the 10th (the last play-in spot).
 */
export function raceGap(race: ConferenceRace): { big: string; text: string; behind: boolean } | undefined {
  const m = race.mine;
  if (!m) return undefined;
  const at = (seed: number) => race.rows[seed - 1];
  if (m.seed <= 6) {
    const lead = race.aheadOfSeventh ?? 0;
    return { big: lead > 0 ? `+${games(lead)}` : "LEVEL", text: `on the 7th seed${at(7) ? ` (${lastWord(at(7)!.name)})` : ""}: the top 6 skip the play-in`, behind: false };
  }
  if (m.seed <= 10) {
    const back = race.behindSixth ?? 0;
    return { big: back > 0 ? `${games(back)} GB` : "LEVEL", text: `of the 6th seed${at(6) ? ` (${lastWord(at(6)!.name)})` : ""}; in the play-in now`, behind: back > 0 };
  }
  const back = race.behindTenth ?? 0;
  return { big: back > 0 ? `${games(back)} GB` : "LEVEL", text: `of the play-in${at(10) ? ` (${lastWord(at(10)!.name)}, 10th)` : ""}`, behind: back > 0 };
}

/** The lottery line for a team outside the play-in, in the CBA's terms (Pg. 10). */
export function lotteryLine(race: ConferenceRace): string | undefined {
  const l = race.lottery;
  if (!l) return undefined;
  const where = `${l.tiedWith.length ? "Tied for the" : "The"} ${ordinal(l.place)}-worst record outside the play-in${l.tiedWith.length ? `, with ${l.tiedWith.map(lastWord).join(", ")}` : ""}.`;
  if (l.tier === "relegated") return `${where} The 3 worst get 2 balls and pick no lower than 12th (CBA Pg. 10).`;
  if (l.tier === "three-balls") return `${where} That is 3 balls, the most, and no pick lower than 16th (CBA Pg. 10).`;
  return `${where} The 3 worst get 2 balls and pick no lower than 12th; the next 7 get 3. The CBA does not say how a tie on that line is broken (Pg. 10).`;
}

/** Whole days from `today` to `date` (both "YYYY-MM-DD"); negative once it has passed. */
export function daysTo(today: string, date: string): number {
  return Math.round((Date.parse(`${date}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86_400_000);
}

/** The NFL roster's players with an injury status this week (Q, D, O, IR...), starters first. */
export function nflInjuries(plan: Pick<NflPlan, "lineup" | "forecasts">): Array<{ name: string; position: string; team?: string; status: string; slot: string }> {
  return plan.lineup
    .map((a) => ({ slot: a.slot, f: plan.forecasts[a.playerId] }))
    .filter((x): x is { slot: string; f: NonNullable<typeof x.f> } => !!x.f && x.f.status.trim() !== "")
    .map(({ slot, f }) => ({ name: f.name, position: f.position, ...(f.team ? { team: f.team } : {}), status: f.status, slot }))
    .sort((a, b) => Number(a.slot === "BN" || a.slot === "IR") - Number(b.slot === "BN" || b.slot === "IR"));
}

/** NFL injury codes in words. */
export const NFL_STATUS: Record<string, string> = { Q: "Questionable", D: "Doubtful", O: "Out", IR: "Injured reserve", PUP: "PUP", NA: "Not active", SUSP: "Suspended" };

/** A lineup row's state in a few words for the team page, naming the platform ("saved on Fantrax"). */
export function lineupState(status: string, platform: string): string {
  const map: Record<string, string> = {
    confirmed: `saved on ${platform}`,
    reported_done: "set by you",
    submitted: "approved, being saved",
    awaiting_approval: "waiting for your Approve",
    alerted: "waiting for you",
    proposed: "planned, not sent",
    failed: "not saved",
    expired: "expired",
    cancelled: "cancelled",
  };
  return map[status] ?? status.replace(/_/g, " ");
}

/** "2026-11-22" → "Nov 22". */
export function shortDate(day: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) : day;
}

/** A plan older than this is flagged on the page: no newer plan has run. */
export const PLAN_STALE_MS = 2 * 86_400_000;

/**
 * The Hawks' newest plan against today (audit BUG-167): a plan dated before today's Pacific day is the last plan, not
 * tonight's (a sign-in stop, an expired cookie or a failed job leaves yesterday's the newest), so the section says so,
 * the save line carries its date and says "that day", and its tone is never green. The plan's date is the NBA
 * (Eastern) day, so a plan dated ahead of the Pacific day (a run after 9 PM PT) is still tonight's.
 */
/** The Hawks' first plan run of the day, Pacific (booked by `daily-planner`). */
const FIRST_PLAN_HOUR = 9;
const siteHour = (d: Date) => Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", hourCycle: "h23" }).format(d));
const dayBefore = (day: string) => new Date(Date.parse(`${day}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

export function hawksPlanView(
  plan: { date: string; games: number; moves: readonly unknown[] },
  action: { status: string; updatedAt: Date | null } | undefined,
  now: Date,
): { stale: boolean; heading: string; line: string; tone: "good" | "bad" | "muted" | "warn" } {
  const stale = plan.date < siteDay(now);
  // Before the day's first booked run (9:00 AM PT) yesterday's plan being the newest is how it should be: said plainly,
  // without the warning a missing plan gets later in the day (audit, Dec 1 2026).
  const early = stale && siteHour(now) < FIRST_PLAN_HOUR && plan.date === dayBefore(siteDay(now));
  const saved = action
    ? `Lineup ${lineupState(action.status, "Fantrax")}${action.updatedAt ? (stale ? ` ${siteStamp(action.updatedAt)}` : ` at ${siteClock(action.updatedAt)}`) : ""}`
    : plan.moves.length
      ? "Lineup changes planned"
      : "No lineup change needed";
  return {
    stale,
    heading: early ? `Yesterday's plan · ${shortDate(plan.date)}: today's runs at 9 AM` : stale ? `Last plan · ${shortDate(plan.date)}: no plan today` : "Tonight",
    line: `${saved} · ${plan.games} NBA games ${stale ? "that day" : "today"}`,
    tone: early ? "muted" : stale ? "warn" : action?.status === "confirmed" ? "good" : action?.status === "failed" ? "bad" : "muted",
  };
}


// ---------------------------------------------------------------- the redesign (docs/REDESIGN.md, step 1)

/** Each team's color: the header band, its scorebug block and its standings row (Kyle, Nov 21 2026). */
export const TEAM_COLOR: Record<string, string> = { hawks: "#C8102E", hypeseason: "#4A2A8C" };
/** Any team without a color of its own, opponents included (no invented team colors). */
export const NEUTRAL_TEAM = "#3A4766";
export const teamColor = (leagueId: string): string => TEAM_COLOR[leagueId] ?? NEUTRAL_TEAM;

/** A scorebug abbreviation: a team's own short name when it has one, else initials ("MoneyLine Mafia" → "MM"), or a one-word name's first four letters ("HypeSeason" → "HYPE"). */
export function abbrev(name: string, shortName?: string): string {
  if (shortName && shortName.trim()) return shortName.trim().toUpperCase().slice(0, 4);
  const words = teamLabel(name).split(/\s+/).filter(Boolean);
  if (words.length === 1) return words[0]!.slice(0, 4).toUpperCase();
  return words.map((w) => w[0]).join("").slice(0, 3).toUpperCase();
}

/** The contracts board's calls as the front office's bar: count per call, the board's order, its tone. */
export const CALL_ORDER = ["sell-by-deadline", "sell-high", "extend", "keeper", "develop", "let-expire", "two-way", "unknown"] as const;
const CALL_COLOR: Record<(typeof CALL_ORDER)[number], string> = {
  "sell-by-deadline": "var(--bad)",
  "sell-high": "var(--warn)",
  extend: "var(--go)",
  keeper: "var(--go)",
  develop: "#6FA8FF",
  "let-expire": "var(--muted)",
  "two-way": "var(--muted)",
  unknown: "var(--line)",
};
const CALL_WORDS: Record<(typeof CALL_ORDER)[number], string> = {
  "sell-by-deadline": "sell by the deadline",
  "sell-high": "sell-high",
  extend: "to extend",
  keeper: "keepers",
  develop: "develop",
  "let-expire": "let expire",
  "two-way": "two-way",
  unknown: "no call",
};
export function callSegments(cards: ReadonlyArray<{ call: string }>): Array<{ call: string; count: number; color: string; words: string }> {
  return CALL_ORDER.map((call) => ({ call, count: cards.filter((c) => c.call === call).length, color: CALL_COLOR[call], words: CALL_WORDS[call] })).filter((s) => s.count > 0);
}

/** A deadline's title cut to its first clause, for a tile or the ticker. */
export function shortTitle(title: string): string {
  const cut = title.split(/[:;(]/)[0]!.trim();
  return cut.length > 60 ? `${cut.slice(0, 59)}…` : cut;
}

/** "Precious Achiuwa" → "Achiuwa" (the ticker names a player by his last name). */
export const lastName = (name: string): string => name.trim().split(/\s+/).slice(-1)[0] ?? name;

/** Dollars in millions with one decimal, for the front office's tiles: 199446757 → "$199.4M", −34485757 → "−$34.5M". */
export function millions(x: number): string {
  return `${x < 0 ? "−" : ""}$${(Math.abs(x) / 1e6).toFixed(1)}M`;
}

/** A league's badge code (the to-do and the inbox): the team's own abbreviation where known, else from its name. */
export const TEAM_ABBR: Record<string, string> = { hawks: "ATL", hypeseason: "HYPE" };
export const teamAbbr = (leagueId: string, name?: string): string => TEAM_ABBR[leagueId] ?? abbrev(name ?? leagueId);
