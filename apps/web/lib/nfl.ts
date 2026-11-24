/** The NFL plan snapshot (`plan`, one per planner run) as the pages read it, and small pure helpers around it. */
import type { LeagueRegistry } from "@fa/db";

export type Dist = { mean: number; p10: number; p90: number; sd?: number };

export interface PlayoffOdds {
  weeks: number[];
  playoffWeeks?: number[];
  spots: number;
  mine: { playoff: number; champion?: number; ifWinThisWeek?: number; ifLoseThisWeek?: number; expectedWins: number };
  teams: Array<{ team: number; playoff: number; champion?: number; expectedWins: number; weeklyMean: number; record: { wins: number; losses: number; ties: number; pointsFor?: number } }>;
  notes: string[];
}

export interface Forecast {
  name: string;
  position: string;
  team?: string;
  expected: number;
  rank?: number;
  status: string;
  onBye: boolean;
  /** His game's kickoff this week (ISO), as the planner stored it; absent on a bye or without a schedule row. */
  kickoff?: string;
  /** Locked when the plan ran; `rosterFromPlan` adds a kickoff that has passed since. */
  locked: boolean;
  meanIfPlays: number;
  sdIfPlays: number;
  pPlay: number;
}

export interface NflPlan {
  leagueId?: string;
  periodKey: string;
  period: { season: number; week?: number };
  generatedAt: string;
  modelVersion?: string;
  myTotal: Dist;
  opponentTotal?: Dist;
  winProbability?: number;
  lineup: Array<{ slot: string; playerId: string }>;
  changes?: Array<{ playerId: string; name: string; from: string; to: string }>;
  forecasts: Record<string, Forecast>;
  streaming: Array<{ position: string; reason: string; recommend: boolean; gain?: number }>;
  scratches: Array<{ reason: string }>;
  playoffs?: PlayoffOdds;
  notes?: string[];
}

export const SLOT_ORDER = ["QB", "RB", "WR", "TE", "W/T", "W/R", "W/R/T", "K", "DEF", "BN", "IR"];

/** Starters by slot, then the bench by projection, IR last. */
export function sortLineup(plan: Pick<NflPlan, "lineup" | "forecasts">): Array<{ slot: string; playerId: string; f: Forecast | undefined }> {
  const rank = (slot: string) => (SLOT_ORDER.indexOf(slot) === -1 ? 50 : SLOT_ORDER.indexOf(slot));
  return plan.lineup
    .map((a) => ({ ...a, f: plan.forecasts[a.playerId] }))
    .sort((a, b) => rank(a.slot) - rank(b.slot) || (b.f?.expected ?? 0) - (a.f?.expected ?? 0));
}

/** My opponent in a week, from the registry's schedule. */
export function opponentOf(registry: Pick<LeagueRegistry, "schedule" | "myTeam"> | undefined, week: number | undefined): number | undefined {
  if (!registry || registry.myTeam === null || week === undefined) return undefined;
  const pair = (registry.schedule[String(week)] ?? []).find(([a, b]) => a === registry.myTeam || b === registry.myTeam);
  return pair ? (pair[0] === registry.myTeam ? pair[1] : pair[0]) : undefined;
}

/** The next weeks' opponents after `week`, for "Coming up". */
export function nextOpponents(registry: Pick<LeagueRegistry, "schedule" | "myTeam"> | undefined, week: number | undefined, count = 2): Array<{ week: number; team: number }> {
  if (week === undefined) return [];
  const out: Array<{ week: number; team: number }> = [];
  for (let w = week + 1; out.length < count && w <= week + 6; w++) {
    const team = opponentOf(registry, w);
    if (team !== undefined) out.push({ week: w, team });
  }
  return out;
}

/** The starters whose outcome spread matters most this week (sd × chance to play). */
export function swingPlayers(plan: Pick<NflPlan, "lineup" | "forecasts">, n = 4): Array<Forecast & { slot: string }> {
  return plan.lineup
    .filter((a) => a.slot !== "BN" && a.slot !== "IR" && plan.forecasts[a.playerId])
    .map((a) => ({ slot: a.slot, ...plan.forecasts[a.playerId]! }))
    .sort((a, b) => b.sdIfPlays * b.pPlay - a.sdIfPlays * a.pPlay)
    .slice(0, n);
}

/** The playoff table ordered by odds, with my rank among the teams by playoff odds and by title odds. */
export function playoffTable(odds: PlayoffOdds, myTeam: number | null): { rows: PlayoffOdds["teams"]; myRank?: number; myTitleRank?: number } {
  const rows = [...odds.teams].sort((a, b) => b.playoff - a.playoff || b.expectedWins - a.expectedWins);
  const i = myTeam === null ? -1 : rows.findIndex((t) => t.team === myTeam);
  const byTitle = [...odds.teams].sort((a, b) => (b.champion ?? 0) - (a.champion ?? 0));
  const j = myTeam === null || !odds.teams.some((t) => t.champion !== undefined) ? -1 : byTitle.findIndex((t) => t.team === myTeam);
  return { rows, myRank: i >= 0 ? i + 1 : undefined, myTitleRank: j >= 0 ? j + 1 : undefined };
}

/**
 * The playoff race's rows for the team page: the top `n` by playoff odds, and my row after a gap when it is not among
 * them (audit BUG-231: ranks 9-12 left Kyle's team out of its own race).
 */
export function playoffRace(odds: PlayoffOdds, myTeam: number | null, n = 8): Array<PlayoffOdds["teams"][number] & { gapBefore: boolean }> {
  const { rows } = playoffTable(odds, myTeam);
  const top = rows.slice(0, n).map((r) => ({ ...r, gapBefore: false }));
  const mine = myTeam === null ? undefined : rows.slice(n).find((r) => r.team === myTeam);
  return mine ? [...top, { ...mine, gapBefore: true }] : top;
}

const OPEN_LINEUP = new Set(["proposed", "awaiting_approval", "alerted", "submitted"]);
const SAVED_LINEUP = new Set(["confirmed", "reported_done"]);

/**
 * The week's lineup row the team page names (audit BUG-231): one still open first, else the newest saved (confirmed or
 * set by Kyle), else the newest that ended (failed, expired, cancelled), each by its last change. The newest row alone
 * read "Lineup cancelled" after a later proposal was skipped although an earlier one was saved.
 */
export function lineupRowToShow<T extends { status: string; updatedAt: Date }>(rows: readonly T[]): T | undefined {
  const newest = (xs: readonly T[]) => [...xs].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0];
  return newest(rows.filter((r) => OPEN_LINEUP.has(r.status))) ?? newest(rows.filter((r) => SAVED_LINEUP.has(r.status))) ?? newest(rows);
}

/** A record "4-1" ("4-1-1" with ties), or undefined while no game has been read. */
export function recordText(r: { wins: number; losses: number; ties: number } | undefined): string | undefined {
  if (!r || r.wins + r.losses + r.ties === 0) return undefined;
  return `${r.wins}-${r.losses}${r.ties ? `-${r.ties}` : ""}`;
}

/** "1st", "2nd", "3rd", "11th". */
export function ordinal(n: number): string {
  const s = n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th";
  return `${n}${s}`;
}
