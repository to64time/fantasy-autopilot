/**
 * The Hawks' last check before a message goes out as Kyle (audit Dec 22 2026, X-12). A message's words are fixed when
 * it is drafted and his Approve is good for a day, so just before the send the newest stored reads are asked two
 * questions:
 *
 * - **Gone:** has a player the message names left the side that gives him? Only definite: the newest league map read
 *   after the draft must lack him on that side while the newest map read before the draft had him there (a name the
 *   older map never had there, a team not read, or no map since the draft is "not known", and the message goes).
 * - **Answered:** has anyone (the other owner, or Kyle by hand) posted in that DM after the draft? From the stored league
 *   talk (the hourly Slack read); a post the read has not stored yet is not known.
 *
 * Either one closes the row expired, unsent, with the reason (`sendSubmittedPitches`' `check`). Nothing here reaches
 * Slack or Fantrax: stored reads only. `staleMessageReason` is pure, so the rules are tested without a database.
 */
import { type Db, snapshots } from "@fa/db";
import { type LeagueTalk, nbaNameKey } from "@fa/planner";
import { and, desc, eq, gt, lte, sql } from "drizzle-orm";
import type { PitchPayload } from "./pitch-send";
import { LEAGUE_TALK_KIND } from "./hawks-slack";

const HAWKS = "hawks";
const LEAGUE_KIND = "hawks-league";

/** The league map's rosters as the check reads them: each team's name and players' names. */
export type RosterMap = Record<string, { teamName?: string; players?: ReadonlyArray<{ name: string }> }>;

/** A draft pick or a swap in a message's give / get ("2030 1st (MEM)", "2029 2nd"): never checked against a roster. */
const PICK = /\b(?:1st|2nd|first|second|swap|pick)\b/i;

export interface StaleInputs {
  /** The newest league map read before the draft (its rosters), and its Hawks team id. */
  before?: { rosters: RosterMap; myTeamId?: string };
  /** The newest league map read after the draft. */
  after?: { rosters: RosterMap; myTeamId?: string; fetchedAt: Date };
  /** The stored league talk's posts (newest Slack read). */
  talk?: Pick<LeagueTalk, "posts">;
}

const has = (rosters: RosterMap, teamId: string | undefined, key: string): boolean | undefined => {
  const team = teamId ? rosters[teamId] : undefined;
  if (!team?.players) return undefined;
  return team.players.some((p) => nbaNameKey(p.name) === key);
};

/** Why the drafted message is stale now (definite only), or undefined when it may go. */
export function staleMessageReason(row: { payload: Partial<PitchPayload>; createdAt: Date }, inputs: StaleInputs): string | undefined {
  const p = row.payload;
  const myTeamId = inputs.after?.myTeamId ?? inputs.before?.myTeamId;
  // Gone: each named player on the side that gives him, before and after the draft.
  if (inputs.before && inputs.after && myTeamId && p.teamId) {
    const sides: Array<[string[] | undefined, string, string]> = [
      [p.give, myTeamId, "your roster"],
      [p.get, p.teamId, `${p.team ?? "their"}'s roster`],
    ];
    for (const [names, teamId, where] of sides) {
      for (const name of names ?? []) {
        if (PICK.test(name)) continue;
        const key = nbaNameKey(name);
        if (!key || has(inputs.before.rosters, teamId, key) !== true) continue;
        if (has(inputs.after.rosters, teamId, key) === false) {
          const now = Object.entries(inputs.after.rosters).find(([id, t]) => id !== teamId && t.players?.some((x) => nbaNameKey(x.name) === key));
          return `${name} is no longer on ${where}${now ? ` (now ${now[1].teamName ?? now[0]})` : ""} in the league read of ${inputs.after.fetchedAt.toISOString()}`;
        }
      }
    }
  }
  // Answered: anyone posted in that DM after the draft.
  const to = p.to;
  const user = p.toUser ?? (to && /^[UW]/.test(to) ? to : undefined);
  const later = (inputs.talk?.posts ?? [])
    .filter((x) => x.channel.kind === "dm" && (x.channel.id === to || (!!user && x.withUserId === user)) && Date.parse(x.at) > row.createdAt.getTime())
    .sort((a, b) => a.at.localeCompare(b.at))[0];
  if (later) return `${later.mine ? "you" : later.author} posted in that DM at ${later.at} after this was drafted`;
  return undefined;
}

/**
 * The check for the Hawks' sender: reads the stored league maps and talk once per pass, on the first row that asks,
 * and answers each row from them. A read that fails answers "not known" (the message goes), and says so in the log.
 */
export function hawksMessageCheck(db: Db, warn?: (m: string, d?: Record<string, unknown>) => void): (payload: Partial<PitchPayload>, row: { createdAt: Date }) => Promise<string | undefined> {
  let talk: Promise<Pick<LeagueTalk, "posts"> | undefined> | undefined;
  const maps = new Map<string, Promise<StaleInputs["before"] | undefined>>();
  const rostersOf = (where: ReturnType<typeof and>) =>
    db
      .select({ values: sql<RosterMap>`${snapshots.payload}->'values'`, myTeamId: sql<string | null>`${snapshots.payload}->>'myTeamId'`, fetchedAt: snapshots.fetchedAt })
      .from(snapshots)
      .where(where)
      .orderBy(desc(snapshots.fetchedAt))
      .limit(1);
  return async (payload, row) => {
    try {
      talk ??= db
        .select({ posts: sql<LeagueTalk["posts"]>`${snapshots.payload}->'posts'` })
        .from(snapshots)
        .where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, LEAGUE_TALK_KIND)))
        .orderBy(desc(snapshots.fetchedAt))
        .limit(1)
        .then(([r]) => (r?.posts ? { posts: r.posts } : undefined));
      const at = row.createdAt.toISOString();
      if (!maps.has(`b:${at}`)) maps.set(`b:${at}`, rostersOf(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, LEAGUE_KIND), lte(snapshots.fetchedAt, row.createdAt))).then(([r]) => (r?.values ? { rosters: r.values, ...(r.myTeamId ? { myTeamId: r.myTeamId } : {}) } : undefined)));
      const afterRows = await rostersOf(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, LEAGUE_KIND), gt(snapshots.fetchedAt, row.createdAt)));
      const a = afterRows[0];
      const before = await maps.get(`b:${at}`)!;
      const after = a?.values ? { rosters: a.values, fetchedAt: a.fetchedAt, ...(a.myTeamId ? { myTeamId: a.myTeamId } : {}) } : undefined;
      const t = await talk;
      return staleMessageReason({ payload, createdAt: row.createdAt }, { ...(before ? { before } : {}), ...(after ? { after } : {}), ...(t ? { talk: t } : {}) });
    } catch (e) {
      warn?.("the last check before a send could not read the stored reads; sending", { error: (e as Error).message });
      return undefined;
    }
  };
}
