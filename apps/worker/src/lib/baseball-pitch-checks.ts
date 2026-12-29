/**
 * Gwinnett's last check before a trade pitch goes out as Kyle (the Dec 27 2026 audit, BUG-004: the Hawks got X-12's two
 * checks, Gwinnett only the draft pick's). A pitch's words are fixed when it is drafted (hourly, 9 AM-7 PM PT) and his
 * Approve is good for a day, so just before the send the stored reads are asked:
 *
 * - **Gone:** has a player the pitch names left the side that gives him? Only definite: the newest FODS read after the
 *   draft (Gwinnett's roster from the desk read; the other team's from the league's rosters, a team the read carried
 *   from an earlier day not counted) must lack him while the newest read before the draft had him there.
 * - **Answered:** has anyone (the owner, or Kyle by hand) posted in Kyle's DM with that owner after the draft? From the
 *   AAA Slack batches the hourly read stored after it; a post the read has not stored yet is not known.
 *
 * Either one closes the row expired, unsent, with the reason (`sendSubmittedPitches`' `check`). Stored reads only;
 * `staleBaseballPitchReason` is pure, so the rules are tested without a database.
 */
import type { SlackConversation, SlackMessage } from "@fa/connector-slack";
import { type Db, snapshots } from "@fa/db";
import { BASEBALL_DESK_READ_KIND, BASEBALL_LEAGUE_ROSTERS_KIND } from "@fa/planner/mlb-desk";
import { nameKey } from "@fa/planner/mlb-trade-agent";
import { and, desc, eq, gt, isNull, lte, sql } from "drizzle-orm";
import { BASEBALL_SLACK_MESSAGES_KIND } from "./baseball-slack";
import type { PitchPayload } from "./pitch-send";

/** One team's players as a read had them. */
export interface TeamRead {
  team: string;
  teamId?: string;
  names: ReadonlySet<string>;
}

export interface BaseballStaleInputs {
  /** Gwinnett's roster in the newest desk read before the draft, and after it. */
  mineBefore?: TeamRead;
  mineAfter?: TeamRead & { readAt: string };
  /** The league's rosters in the newest read before the draft, and after it (teams carried from older reads left out). */
  leagueBefore?: TeamRead[];
  leagueAfter?: { teams: TeamRead[]; readAt: string };
  /** The AAA Slack messages stored after the draft, and Kyle's DMs by the other person (the directory). */
  messages?: readonly SlackMessage[];
  dms?: ReadonlyArray<Pick<SlackConversation, "id" | "kind" | "userId">>;
}

const findTeam = (teams: readonly TeamRead[] | undefined, p: Partial<PitchPayload>) => (teams ?? []).find((t) => (p.teamId && t.teamId === p.teamId) || (p.team && nameKey(t.team) === nameKey(p.team)));

/** Why the drafted pitch is stale now (definite only), or undefined when it may go. */
export function staleBaseballPitchReason(row: { payload: Partial<PitchPayload>; createdAt: Date }, inputs: BaseballStaleInputs): string | undefined {
  const p = row.payload;
  // Gone: each named player on the side that gives him, before and after the draft.
  const sides: Array<[string[] | undefined, TeamRead | undefined, (TeamRead & { readAt?: string }) | undefined, string, string | undefined]> = [
    [p.give, inputs.mineBefore, inputs.mineAfter, "your roster", inputs.mineAfter?.readAt],
    [p.get, findTeam(inputs.leagueBefore, p), findTeam(inputs.leagueAfter?.teams, p), `${p.team ?? "their"}'s roster`, inputs.leagueAfter?.readAt],
  ];
  for (const [names, before, after, where, readAt] of sides) {
    if (!before || !after) continue;
    for (const name of names ?? []) {
      const key = nameKey(name);
      if (!key || !before.names.has(key)) continue; // a pick, or a name the older read never had there
      if (!after.names.has(key)) {
        const now = (inputs.leagueAfter?.teams ?? []).find((t) => t !== after && t.names.has(key));
        return `${name} is no longer on ${where}${now ? ` (now ${now.team})` : ""} in FODS's read of ${readAt}`;
      }
    }
  }
  // Answered: anyone posted in Kyle's DM with the owner after the draft.
  const user = p.toUser ?? (p.to && /^[UW]/.test(p.to) ? p.to : undefined);
  const dmIds = new Set((inputs.dms ?? []).filter((c) => c.kind === "dm" && !!user && c.userId === user).map((c) => c.id));
  if (p.to && /^D/.test(p.to)) dmIds.add(p.to);
  const later = (inputs.messages ?? [])
    .filter((m) => Date.parse(m.at) > row.createdAt.getTime() && (dmIds.has(m.channelId) || (!!user && m.userId === user && /^D/.test(m.channelId))))
    .sort((a, b) => a.at.localeCompare(b.at))[0];
  if (later) return `${later.userId && later.userId === user ? (p.toName ?? `${p.team}'s owner`) : "you"} posted in that DM at ${later.at} after this was drafted`;
  return undefined;
}

interface StoredRosters {
  readAt: string;
  teams: Array<{ team: string; teamId?: string; carriedFrom?: string; players: Array<{ name: string }> }>;
}
interface StoredDeskRead {
  readAt: string;
  myTeam?: { team: string; players: Array<{ name: string }> };
}

const teamRead = (t: { team: string; teamId?: string; players: ReadonlyArray<{ name: string }> }): TeamRead => ({ team: t.team, ...(t.teamId ? { teamId: t.teamId } : {}), names: new Set(t.players.map((x) => nameKey(x.name))) });

/**
 * The check for Gwinnett's sender: the stored FODS reads and AAA Slack batches around each row's draft. A read that
 * fails answers "not known" (the pitch goes), and says so in the log.
 */
export function baseballPitchCheck(db: Db, warn?: (m: string, d?: Record<string, unknown>) => void): (payload: Partial<PitchPayload>, row: { createdAt: Date }) => Promise<string | undefined> {
  const shared = (kind: string) => and(isNull(snapshots.leagueId), eq(snapshots.kind, kind));
  const one = async <T>(kind: string, when: ReturnType<typeof lte>, has?: string) => {
    const [r] = await db
      .select({ payload: snapshots.payload })
      .from(snapshots)
      .where(and(shared(kind), when, ...(has ? [sql`jsonb_exists(${snapshots.payload}, ${has})`] : [])))
      .orderBy(desc(snapshots.fetchedAt))
      .limit(1);
    return r?.payload as T | undefined;
  };
  return async (payload, row) => {
    try {
      const at = row.createdAt;
      const [deskBefore, deskAfter, leagueBefore, leagueAfter] = await Promise.all([
        one<StoredDeskRead>(BASEBALL_DESK_READ_KIND, lte(snapshots.fetchedAt, at), "myTeam"),
        one<StoredDeskRead>(BASEBALL_DESK_READ_KIND, gt(snapshots.fetchedAt, at), "myTeam"),
        one<StoredRosters>(BASEBALL_LEAGUE_ROSTERS_KIND, lte(snapshots.fetchedAt, at)),
        one<StoredRosters>(BASEBALL_LEAGUE_ROSTERS_KIND, gt(snapshots.fetchedAt, at)),
      ]);
      // Every batch stored after the draft holds the posts made after it; the directory from the newest batch with one.
      const batches = await db
        .select({ messages: sql<SlackMessage[] | null>`${snapshots.payload} -> 'messages'` })
        .from(snapshots)
        .where(and(shared(BASEBALL_SLACK_MESSAGES_KIND), gt(snapshots.fetchedAt, at)));
      const [dir] = await db
        .select({ conversations: sql<SlackConversation[] | null>`${snapshots.payload} -> 'conversations'` })
        .from(snapshots)
        .where(and(shared(BASEBALL_SLACK_MESSAGES_KIND), sql`jsonb_exists(${snapshots.payload}, 'conversations')`))
        .orderBy(desc(snapshots.fetchedAt))
        .limit(1);
      const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : typeof v === "string" ? (JSON.parse(v) as T[]) : []);
      const mineAfter = deskAfter?.myTeam ? { ...teamRead(deskAfter.myTeam), readAt: deskAfter.readAt } : undefined;
      const inputs: BaseballStaleInputs = {
        ...(deskBefore?.myTeam ? { mineBefore: teamRead(deskBefore.myTeam) } : {}),
        ...(mineAfter ? { mineAfter } : {}),
        ...(leagueBefore ? { leagueBefore: leagueBefore.teams.map(teamRead) } : {}),
        ...(leagueAfter ? { leagueAfter: { teams: leagueAfter.teams.filter((t) => !t.carriedFrom).map(teamRead), readAt: leagueAfter.readAt } } : {}),
        messages: batches.flatMap((b) => list<SlackMessage>(b.messages)),
        dms: list<SlackConversation>(dir?.conversations),
      };
      return staleBaseballPitchReason({ payload, createdAt: row.createdAt }, inputs);
    } catch (e) {
      warn?.("gwinnett's last check before a send could not read the stored reads; sending", { error: (e as Error).message });
      return undefined;
    }
  };
}
