/**
 * The Hawks' last check before a message goes out as Kyle (audit Dec 22 2026, X-12). A message's words are fixed when
 * it is drafted and his Approve is good for a day, so just before the send the newest stored reads are asked two
 * questions:
 *
 * - **Gone:** has a player the message names left the side that gives him? Only definite: the newest league map read
 *   after the draft must lack him on that side while the newest map read before the draft had him there (a name the
 *   older map never had there, a team not read, or no map since the draft is "not known", and the message goes).
 * - **Answered:** has anyone (the other owner, or Kyle by hand) posted in that DM after the talk the words were drafted
 *   from? From the stored league talk (the hourly Slack read); a post the read has not stored yet is not known. The
 *   cut-off is the newest post the drafter saw (`seenThrough` on the row's explanation: the GM session's `readThrough`,
 *   the newest post of the talk a pitch or counter was drafted from), else the row's creation (audit BUG-016: a post
 *   between the drafter's read and the row was missed by both checks). The post a reply answers is never "after".
 * - **Deadline:** a trade pitch or a trade reply (a counter, an accept) is not sent once the Eastern day is past the
 *   ruleset's trade deadline (audit BUG-062: Jan 15 ends at 9 PM PT, and an Approve lasts a day).
 *
 * Any one closes the row expired, unsent, with the reason (`sendSubmittedPitches`' `check`). Nothing here reaches
 * Slack or Fantrax: stored reads only. `staleMessageReason` is pure, so the rules are tested without a database.
 */
import { readFileSync } from "node:fs";
import { type Db, snapshots } from "@fa/db";
import { easternDay } from "@fa/ingest";
import { type LeagueTalk, nbaNameKey } from "@fa/planner";
import { and, desc, eq, gt, lte, sql } from "drizzle-orm";
import type { PitchPayload } from "./pitch-send";
import { LEAGUE_TALK_KIND } from "./hawks-slack";
import { repoFile } from "./env";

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
  /** The ruleset's trade deadline (`trades.deadline`, an Eastern day) and when trading reopens, with the send's time. */
  deadline?: { date: string; reopens?: string; now: Date };
}

/** The draft's row as the check reads it: when it was recorded, and the newest post its drafter saw (ISO), if known. */
export interface DraftedRow {
  payload: Partial<PitchPayload>;
  createdAt: Date;
  seenThrough?: string;
}

/** When the words were fixed: the newest post the drafter saw, never later than the row (audit BUG-016). */
export function draftCutOff(row: Pick<DraftedRow, "createdAt" | "seenThrough">): Date {
  const seen = row.seenThrough ? Date.parse(row.seenThrough) : Number.NaN;
  return Number.isFinite(seen) && seen < row.createdAt.getTime() ? new Date(seen) : row.createdAt;
}

/** A message that proposes or answers a trade (a pitch, a counter, an accept): what the deadline stops. */
export const tradeMessage = (p: Partial<PitchPayload>) => !p.ask && (p.gm ? p.gm === "trade_counter" || p.gm === "trade_accept" : p.reply ? p.reply !== "decline" : true);

const has = (rosters: RosterMap, teamId: string | undefined, key: string): boolean | undefined => {
  const team = teamId ? rosters[teamId] : undefined;
  if (!team?.players) return undefined;
  return team.players.some((p) => nbaNameKey(p.name) === key);
};

/** Why the drafted message is stale now (definite only), or undefined when it may go. */
export function staleMessageReason(row: DraftedRow, inputs: StaleInputs): string | undefined {
  const p = row.payload;
  // Deadline: a trade message once trading has closed (the Eastern day, as the salary check reads it).
  const d = inputs.deadline;
  if (d && tradeMessage(p)) {
    const day = easternDay(d.now);
    if (day > d.date && !(d.reopens && day >= d.reopens)) return `the trade deadline (${d.date}, Eastern) has passed`;
  }
  const cut = draftCutOff(row);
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
  // Answered: anyone posted in that DM after the talk it was drafted from (the post it answers aside).
  const to = p.to;
  const user = p.toUser ?? (to && /^[UW]/.test(to) ? to : undefined);
  const later = (inputs.talk?.posts ?? [])
    .filter((x) => x.channel.kind === "dm" && x.id !== p.replyTo && (x.channel.id === to || (!!user && x.withUserId === user)) && Date.parse(x.at) > cut.getTime())
    .sort((a, b) => a.at.localeCompare(b.at))[0];
  if (later) return `${later.mine ? "you" : later.author} posted in that DM at ${later.at} after this was drafted`;
  // The post a reply answers was edited after the draft (audit BUG-015): the reply answers words that are gone.
  const answered = p.replyTo ? (inputs.talk?.posts ?? []).find((x) => x.id === p.replyTo) : undefined;
  if (answered?.editedAt && Date.parse(answered.editedAt) > cut.getTime()) return `their post was edited (seen ${answered.editedAt}) after this reply was drafted`;
  return undefined;
}

/** The Hawks ruleset's deadline and reopening date (`trades`); undefined when the file cannot be read. */
export function hawksTradeDeadline(read: () => string = () => readFileSync(repoFile("leagues/hawks/ruleset.v1.json"), "utf8")): { date: string; reopens?: string } | undefined {
  try {
    const t = (JSON.parse(read()) as { trades?: { deadline?: string; reopens?: { date?: string } } }).trades;
    return t?.deadline ? { date: t.deadline, ...(t.reopens?.date ? { reopens: t.reopens.date } : {}) } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The check for the Hawks' sender: reads the stored league maps and talk once per pass, on the first row that asks,
 * and answers each row from them. A read that fails answers "not known" (the message goes), and says so in the log.
 */
export function hawksMessageCheck(db: Db, warn?: (m: string, d?: Record<string, unknown>) => void, opts: { now?: () => Date; deadline?: { date: string; reopens?: string } | null } = {}): (payload: Partial<PitchPayload>, row: { createdAt: Date; seenThrough?: string }) => Promise<string | undefined> {
  const deadline = opts.deadline === null ? undefined : (opts.deadline ?? hawksTradeDeadline());
  const now = opts.now ?? (() => new Date());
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
    // The deadline needs no read: checked first, and whatever the reads do.
    const late = deadline ? staleMessageReason({ payload, createdAt: row.createdAt }, { deadline: { ...deadline, now: now() } }) : undefined;
    if (late) return late;
    try {
      talk ??= db
        .select({ posts: sql<LeagueTalk["posts"]>`${snapshots.payload}->'posts'` })
        .from(snapshots)
        .where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, LEAGUE_TALK_KIND)))
        .orderBy(desc(snapshots.fetchedAt))
        .limit(1)
        .then(([r]) => (r?.posts ? { posts: r.posts } : undefined));
      const drafted = { payload, createdAt: row.createdAt, ...(row.seenThrough ? { seenThrough: row.seenThrough } : {}) };
      const cut = draftCutOff(drafted);
      const at = cut.toISOString();
      if (!maps.has(`b:${at}`)) maps.set(`b:${at}`, rostersOf(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, LEAGUE_KIND), lte(snapshots.fetchedAt, cut))).then(([r]) => (r?.values ? { rosters: r.values, ...(r.myTeamId ? { myTeamId: r.myTeamId } : {}) } : undefined)));
      const afterRows = await rostersOf(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, LEAGUE_KIND), gt(snapshots.fetchedAt, cut)));
      const a = afterRows[0];
      const before = await maps.get(`b:${at}`)!;
      const after = a?.values ? { rosters: a.values, fetchedAt: a.fetchedAt, ...(a.myTeamId ? { myTeamId: a.myTeamId } : {}) } : undefined;
      const t = await talk;
      return staleMessageReason(drafted, { ...(before ? { before } : {}), ...(after ? { after } : {}), ...(t ? { talk: t } : {}) });
    } catch (e) {
      warn?.("the last check before a send could not read the stored reads; sending", { error: (e as Error).message });
      return undefined;
    }
  };
}
