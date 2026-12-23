/**
 * The Hawks' head-to-head opponent, checked, with a fallback when Fantrax's live read cannot be trusted.
 *
 * The plan reads the opponent's roster through `getTeamRosterInfo` with a `teamId` (`fetchTeamRosterInfo`), and trusts the
 * answer only when it names the team asked for. If Fantrax ignores the parameter (it answers with another team, often
 * Kyle's own), the odds would be computed against the wrong roster, so that read is refused
 * (`TeamRosterUnsupportedError`). Until now the matchup was then dropped for the day. This module finds the right roster
 * elsewhere, at no Browserless cost (a database read):
 *
 * 1. **Who the opponent is**: `periodOppnentTeamIds` of Kyle's own read, kept only when that read is his team (the
 *    league's `platformTeamId`) and only for ids that are other teams of the league. When the plan's own read answered
 *    another team, the run stops before planning (`wrongTeamStop`, audit B-03): nothing is planned from it.
 * 2. **Their roster**: the newest verified read of that team on record within `FALLBACK_MAX_AGE_MS`: an archived
 *    `fantrax-roster` row (a past opponent or trade-partner read, whose answer named that team) or the team's players in
 *    the nightly league map (`hawks-league` `values`). The matchup then says which source and when it was read.
 */
import { type FantraxPlayer, type FantraxRoster, parseRosterInfo } from "@fa/connector-fantrax";
import { type Db, snapshots } from "@fa/db";
import { and, desc, eq, gte } from "drizzle-orm";

const HAWKS = "hawks";
/** An opponent roster older than this is not used: three nights covers a skipped sweep and a weekend of plan runs. */
export const FALLBACK_MAX_AGE_MS = 72 * 3_600_000;

/** The start of the notice's message: one open notice for it however often the next runs meet it. */
export const WRONG_TEAM_NOTICE = "Fantrax's roster read answered another team";

/**
 * The stop when the plan's read is not Kyle's team (audit B-03): the plan, its moves and the site's Hawks card would all
 * be built from someone else's roster, and every save would then fail at the executor's own team check. So nothing is
 * planned or recorded: one notice with a push, closed by itself when a read names the Hawks again. Undefined when the
 * read is his team, or when the registry names no team to check against.
 */
export function wrongTeamStop(roster: Pick<FantraxRoster, "teamId" | "teams">, myTeamId: string | null | undefined, date: string): { message: string; title: string; body: string } | undefined {
  if (!myTeamId || roster.teamId === myTeamId) return undefined;
  const name = roster.teams.find((t) => t.id === roster.teamId)?.name;
  const got = name ? `${name} (team ${roster.teamId || "?"})` : `team ${roster.teamId || "?"}`;
  return {
    message: `${WRONG_TEAM_NOTICE} (${got}, not the Hawks' ${myTeamId}), so the ${date} plan was not made: nothing was planned or recorded from it. The next run reads again.`,
    title: "Hawks: Fantrax answered another team",
    body: `Fantrax's roster read for the ${date} plan answered ${got} instead of the Hawks, so no lineup was planned from it and nothing was saved. The next run reads again; if it keeps happening, the Fantrax cookie may belong to another account (docs/SETUP.md §8).`,
  };
}

export interface CheckedOpponents {
  /** The opponents to read, in Fantrax's order, each another team of the league. */
  ids: string[];
  /** Ids Fantrax listed that were dropped (Kyle's own team, or one the league does not have). */
  dropped: string[];
  /** Set when the plan's read was not Kyle's team: its opponents are another team's, so none are kept. */
  wrongTeam?: string;
}

/** The opponents in a roster read, kept only when the read is Kyle's team and each id is another team of the league. */
export function checkedOpponentIds(roster: Pick<FantraxRoster, "teamId" | "opponentTeamIds" | "teams">, myTeamId?: string | null): CheckedOpponents {
  if (myTeamId && roster.teamId !== myTeamId) return { ids: [], dropped: [...roster.opponentTeamIds], wrongTeam: roster.teamId };
  const league = new Set(roster.teams.map((t) => t.id));
  const ids: string[] = [];
  const dropped: string[] = [];
  for (const id of roster.opponentTeamIds) {
    if (!id || id === roster.teamId || (league.size > 0 && !league.has(id)) || ids.includes(id)) dropped.push(id);
    else ids.push(id);
  }
  return { ids, dropped };
}

interface ArchivedRead {
  read?: string;
  teamId?: string;
  response?: unknown;
}

async function archivedReads(db: Db, now: Date, maxAgeMs: number): Promise<Array<{ fetchedAt: Date; periodKey: string | null; payload: ArchivedRead }>> {
  const rows = await db
    .select({ fetchedAt: snapshots.fetchedAt, periodKey: snapshots.periodKey, payload: snapshots.payload })
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, "fantrax-roster"), gte(snapshots.fetchedAt, new Date(now.getTime() - maxAgeMs))))
    .orderBy(desc(snapshots.fetchedAt));
  return rows.map((r) => ({ ...r, payload: (r.payload ?? {}) as ArchivedRead }));
}

function parsed(response: unknown): FantraxRoster | undefined {
  try {
    return parseRosterInfo(response);
  } catch {
    return undefined;
  }
}

export interface FallbackRoster {
  roster: FantraxRoster;
  source: "archive" | "league-map";
  readAt: Date;
}

interface LeagueMapPlayer {
  id: string;
  name: string;
  positions: string[];
  status: FantraxPlayer["status"];
  nbaTeam?: string;
}

/** A team's players from the nightly league map as a roster (no lineup slots or tags: the odds use positions and status). */
export function rosterFromLeagueMap(teamId: string, teamName: string, players: LeagueMapPlayer[], teams: FantraxRoster["teams"] = []): FantraxRoster {
  return {
    teamId,
    period: 0,
    players: players.map((p) => ({
      scorerId: p.id,
      name: p.name,
      ...(p.nbaTeam ? { nbaTeam: p.nbaTeam } : {}),
      position: p.positions.join(","),
      positions: p.positions,
      status: p.status,
      statusId: "",
      posId: "",
      posCode: "",
      eligiblePosIds: [],
      eligibleStatusIds: [],
      opponent: "",
      minorsEligible: false,
      locked: false,
    })),
    statusTotals: [],
    opponentTeamIds: [],
    teams: teams.length ? teams : [{ id: teamId, name: teamName, shortName: teamName }],
    picks: [],
  };
}

/**
 * The newest verified roster of `teamId` on record (an archived read that named that team, or the nightly league map),
 * no older than `maxAgeMs`; undefined when there is none.
 */
export async function fallbackOpponentRoster(db: Db, input: { teamId: string; now: Date; maxAgeMs?: number }): Promise<FallbackRoster | undefined> {
  const maxAgeMs = input.maxAgeMs ?? FALLBACK_MAX_AGE_MS;
  let archive: FallbackRoster | undefined;
  for (const r of await archivedReads(db, input.now, maxAgeMs)) {
    if (r.payload.teamId !== input.teamId) continue;
    const roster = parsed(r.payload.response);
    if (!roster || roster.teamId !== input.teamId || !roster.players.length) continue;
    archive = { roster, source: "archive", readAt: r.fetchedAt };
    break;
  }
  let map: FallbackRoster | undefined;
  const [row] = await db
    .select({ fetchedAt: snapshots.fetchedAt, payload: snapshots.payload })
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, "hawks-league"), gte(snapshots.fetchedAt, new Date(input.now.getTime() - maxAgeMs))))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  const v = (row?.payload as { values?: Record<string, { teamId?: string; teamName?: string; players?: LeagueMapPlayer[] }> } | undefined)?.values?.[input.teamId];
  if (row && v?.teamId === input.teamId && v.players?.length) map = { roster: rosterFromLeagueMap(input.teamId, v.teamName ?? input.teamId, v.players), source: "league-map", readAt: row.fetchedAt };
  if (archive && map) return archive.readAt >= map.readAt ? archive : map;
  return archive ?? map;
}

/** "Sat Dec 5, 10:40 PM PST": a read's time for Kyle (Pacific). */
export function pacificTime(at: Date): string {
  return at.toLocaleString("en-US", { timeZone: "America/Los_Angeles", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
}

/** The plan's line for a matchup computed from a fallback roster. */
export function fallbackNote(f: Pick<FallbackRoster, "source" | "readAt">, why: string): string {
  const from = f.source === "archive" ? "Fantrax read" : "nightly league map";
  return `their roster from the ${from} of ${pacificTime(f.readAt)} (${why})`;
}
