/**
 * The league's Slack in the worker (Kyle, Oct 28 2026; docs/SLACK-INTEL.md). `readSlack` runs every hour, 6 AM-11 PM
 * Pacific (`hawks-slack`): one `search.messages` read with Kyle's user token for everything he can see since the last
 * read (every channel and his chats with the other owners; the first read backfills 90 days), the conversation and user
 * directories, a `slack-messages` snapshot with the new messages, then the league talk parsed from the last 30 days
 * against the league map's rosters (`@fa/planner` `parseLeagueTalk`) as a `hawks-league-talk` snapshot, which the
 * League tab shows and the nightly sweep uses to rank its ideas. A new post naming a player on Kyle's target list, or a
 * need one of his players to sell fills, is one push (`talkPushes`), once per post (`hawks-talk-pushed`); the backfill
 * never pushes. A token Slack refuses raises a non-blocking `slack-login-required` exception (the lineups never stop for
 * it), resolved on the next good read. Reads only: nothing is ever posted to Slack.
 */
import { readFileSync } from "node:fs";
import { type SlackConversation, type SlackMessage, type SlackReader, type SlackUser, SlackAuthError } from "@fa/connector-slack";
import { type Db, exceptions, raiseException, resolveException, snapshots } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import { type LeagueTalk, type TalkPush, type TalkTeam, pacificDay, parseLeagueTalk, talkPushes, talkSummary } from "@fa/planner";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { repoFile } from "./env";
import { type FrontOffice, frontOfficeConfig } from "./hawks-contracts";
import type { FreeAgentsSnapshot } from "./hawks-free-agents";
import type { HawksLeagueSnapshot } from "./hawks-league";

export const HAWKS = "hawks";
export const SLACK_MESSAGES_KIND = "slack-messages";
export const LEAGUE_TALK_KIND = "hawks-league-talk";
export const TALK_PUSHED_KIND = "hawks-talk-pushed";
export const SLACK_EXCEPTION = "slack-login-required";
/** The first read goes this far back (Slack's free plan shows 90 days). */
export const BACKFILL_DAYS = 90;
/** Pushes per run at most; the rest wait for the League tab. */
export const MAX_PUSHES = 3;
/** A post's push that no channel took is tried again at each read for this long, then left to the League tab. */
export const PUSH_RETRY_MS = 24 * 3_600_000;

/** `hawks-talk-pushed`: the posts already pushed, and those whose push failed and is tried again (since when). */
export interface TalkPushedSnapshot {
  ids: string[];
  pending?: Array<{ id: string; since: string }>;
}

export interface SlackMessagesSnapshot {
  /** The `after:` day of the search. */
  since: string;
  readAt: string;
  count: number;
  /** The newest message's instant among every message seen in this read (new or not). */
  newest?: string;
  messages: SlackMessage[];
  conversations: SlackConversation[];
  users: SlackUser[];
  backfill?: boolean;
}

export interface SlackConfig {
  workspace?: string;
  owners: Record<string, string>;
  /** Slack accounts that are no franchise (news feed, agents): id → what it is (Kyle, Nov 5 2026). */
  notTeams?: Record<string, string>;
  nicknames: Record<string, string>;
}

export function slackConfig(): SlackConfig {
  const raw = JSON.parse(readFileSync(repoFile("leagues/hawks/slack.json"), "utf8")) as Partial<SlackConfig>;
  return { ...(raw.workspace ? { workspace: raw.workspace } : {}), owners: raw.owners ?? {}, notTeams: raw.notTeams ?? {}, nicknames: raw.nicknames ?? {} };
}

/**
 * Kyle's Slack choices from `front-office.json` → `slack` (Oct 28 2026): the talk window in days and whether a post
 * pushes. Each is left out (readSlack's defaults: 30 days, pushes on) when the block lacks a usable value or the file
 * cannot be read (audit BUG-021: the hourly job ignored both).
 */
export function slackSettings(warn?: (message: string, data: Record<string, unknown>) => void, read: () => FrontOffice["slack"] = () => frontOfficeConfig().slack): { days?: number; push?: boolean } {
  let slack: FrontOffice["slack"];
  try {
    slack = read();
  } catch (e) {
    warn?.("front-office.json not read; the Slack defaults stand", { error: (e as Error).message });
    return {};
  }
  return {
    ...(typeof slack?.days === "number" && Number.isFinite(slack.days) && slack.days > 0 ? { days: slack.days } : {}),
    ...(typeof slack?.push === "boolean" ? { push: slack.push } : {}),
  };
}

async function latestPayload<T>(db: Db, kind: string): Promise<{ payload: T; fetchedAt: Date } | undefined> {
  const [row] = await db.select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt }).from(snapshots).where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, kind))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  return row ? { payload: row.payload as T, fetchedAt: row.fetchedAt } : undefined;
}

/**
 * The messages of every `slack-messages` snapshot fetched since `since`, newest first: only the messages (each
 * snapshot also carries the whole user and conversation directories, which 30 days of hourly reads would multiply).
 */
export async function storedMessages(db: Db, since: Date): Promise<Array<{ fetchedAt: Date; messages: SlackMessage[] }>> {
  const rows = await db
    .select({ fetchedAt: snapshots.fetchedAt, messages: sql<SlackMessage[] | null>`${snapshots.payload} -> 'messages'` })
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, SLACK_MESSAGES_KIND), gte(snapshots.fetchedAt, since)))
    .orderBy(desc(snapshots.fetchedAt));
  return rows.map((r) => ({ fetchedAt: new Date(r.fetchedAt), messages: Array.isArray(r.messages) ? r.messages : typeof r.messages === "string" ? (JSON.parse(r.messages) as SlackMessage[]) : [] }));
}

/** Messages already stored this far back are not stored again (the search re-reads two days; Slack's late replies). */
export const DEDUP_DAYS = 10;

/** The league map's teams as the talk parser wants them. */
export function talkTeams(league: HawksLeagueSnapshot | undefined): TalkTeam[] {
  if (!league) return [];
  return Object.values(league.values).map((v) => ({ teamId: v.teamId, name: v.teamName, players: v.players.map((p) => ({ id: p.id, name: p.name, positions: p.positions })) }));
}

const dayBefore = (iso: string, days: number) => pacificDay(new Date(Date.parse(iso) - days * 86_400_000));

export interface ReadSlackDeps {
  now: Date;
  client: SlackReader;
  notify: (p: TalkPush) => Promise<void>;
  /** The talk window (Kyle: 30 days). */
  days?: number;
  backfillDays?: number;
  /** Pushes on (Kyle: yes). */
  push?: boolean;
  config?: SlackConfig;
}

export interface ReadSlackResult {
  note: string;
  fresh: number;
  talk?: LeagueTalk;
  pushed: string[];
  backfill: boolean;
}

export async function readSlack(db: Db, deps: ReadSlackDeps): Promise<ReadSlackResult> {
  const days = deps.days ?? 30;
  const config = deps.config ?? slackConfig();
  const prev = await latestPayload<SlackMessagesSnapshot>(db, SLACK_MESSAGES_KIND);
  const backfill = !prev;
  // Slack's `after:` leaves that day out; two days back from the newest message seen covers a late reply (de-duplicated).
  const afterDay = prev ? dayBefore(prev.payload.newest ?? prev.payload.readAt, 2) : pacificDay(new Date(deps.now.getTime() - (deps.backfillDays ?? BACKFILL_DAYS) * 86_400_000));
  const read = await deps.client.searchSince(afterDay);
  // The talk is parsed from every message stored in Kyle's window (30 days, front-office.json slack.days); only the
  // de-duplication of this read looks 10 days back. It used to parse the 10 days alone, so once the 90-day backfill
  // aged out (Nov 7 2026) the League tab, the idea ranking and the shopping lists lost days 10-30 (audit BUG-021).
  // A message stored at a snapshot's fetch time was posted before it, so snapshots fetched in the window hold every
  // message posted in it.
  // De-duplication also reaches back to the search's own first day: after a quiet spell the search re-reads two days
  // before the newest message, which can be older than 10 days.
  const dedupSince = Math.min(deps.now.getTime() - DEDUP_DAYS * 86_400_000, Date.parse(`${afterDay}T00:00:00Z`) - 86_400_000);
  const stored = await storedMessages(db, new Date(Math.min(dedupSince, deps.now.getTime() - days * 86_400_000)));
  const known = new Set(stored.filter((s) => s.fetchedAt.getTime() >= dedupSince).flatMap((s) => s.messages.map((m) => m.id)));
  const fresh = read.messages.filter((m) => !known.has(m.id));
  const [conversations, users] = await Promise.all([deps.client.conversations(), deps.client.users()]);
  const newestSeen = [prev?.payload.newest, ...read.messages.map((m) => m.at)].filter((x): x is string => !!x).sort().at(-1);
  if (fresh.length || backfill) {
    const payload: SlackMessagesSnapshot = { since: afterDay, readAt: deps.now.toISOString(), count: fresh.length, ...(newestSeen ? { newest: newestSeen } : {}), messages: fresh, conversations, users, ...(backfill ? { backfill: true } : {}) };
    await saveSnapshot(db, { leagueId: HAWKS, source: "slack", kind: SLACK_MESSAGES_KIND, periodKey: pacificDay(deps.now), fetchedAt: deps.now, payload });
  }
  // A good read closes the "sign in" exception, if one was open.
  const open = await db.select({ id: exceptions.id }).from(exceptions).where(and(eq(exceptions.leagueId, HAWKS), eq(exceptions.kind, SLACK_EXCEPTION), eq(exceptions.status, "open")));
  for (const e of open) await resolveException(db, e.id, `Slack read again at ${deps.now.toISOString()}`);

  const league = await latestPayload<HawksLeagueSnapshot>(db, "hawks-league");
  const prevTalk = await latestPayload<LeagueTalk>(db, LEAGUE_TALK_KIND);
  let talk: LeagueTalk | undefined = prevTalk?.payload;
  // Rebuilt on new messages, and at least once a Pacific day so posts leave the window as they age past it.
  if (fresh.length || backfill || !prevTalk || pacificDay(prevTalk.fetchedAt) !== pacificDay(deps.now)) {
    const windowSince = deps.now.getTime() - days * 86_400_000;
    const window = [...stored.filter((s) => s.fetchedAt.getTime() >= windowSince).flatMap((s) => s.messages), ...fresh];
    const seen = new Set<string>();
    const messages = window.filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)));
    talk = parseLeagueTalk({ messages, conversations, users, teams: talkTeams(league?.payload), ...(league ? { myTeamId: league.payload.myTeamId } : {}), owners: config.owners, notTeams: Object.keys(config.notTeams ?? {}), nicknames: config.nicknames, now: deps.now, days });
    await saveSnapshot(db, { leagueId: HAWKS, source: "slack", kind: LEAGUE_TALK_KIND, periodKey: pacificDay(deps.now), fetchedAt: deps.now, payload: talk });
  }

  // The pushes: new posts only, never the backfill, once per post.
  const pushed: string[] = [];
  let pushNote = "";
  // A read that hit Slack's page cap (audit BUG-045: `truncated`, only the oldest dropped) is a backlog, not new talk:
  // like the backfill, it pushes nothing, so days-old posts never arrive as a burst of "new" pushes.
  const truncated = (read as { truncated?: boolean }).truncated === true;
  const sent = await latestPayload<TalkPushedSnapshot>(db, TALK_PUSHED_KIND);
  // Posts whose push no channel took at an earlier read (audit BUG-107: their messages were stored before the push, so
  // the next hour they were no longer fresh and the push was lost for good). Tried again for a day, then dropped.
  const waiting = (sent?.payload.pending ?? []).filter((w) => deps.now.getTime() - Date.parse(w.since) < PUSH_RETRY_MS);
  const newTalk = fresh.length > 0 && !backfill && !truncated;
  if (talk && (newTalk || waiting.length) && deps.push !== false && league) {
    const freshIds = new Set(newTalk ? fresh.map((m) => m.id) : []);
    const waitingSince = new Map(waiting.map((w) => [w.id, w.since]));
    const done = new Set(sent?.payload.ids ?? []);
    const fa = await latestPayload<FreeAgentsSnapshot>(db, "hawks-free-agents");
    const mine = league.payload.values[league.payload.myTeamId];
    const targets = new Map<string, string>();
    for (const i of league.payload.ideas) i.get.forEach((id, k) => targets.set(id, i.getNames[k] ?? id));
    for (const p of [...(fa?.payload.lists.helpNow ?? []), ...(fa?.payload.lists.stash ?? [])]) targets.set(p.id, p.name);
    const sells = (league.payload.sell ?? []).map((id) => mine?.players.find((p) => p.id === id)).filter((p): p is NonNullable<typeof p> => !!p).map((p) => ({ id: p.id, name: p.name, positions: p.positions }));
    const ideasWith = (teamId: string) => league.payload.ideas.filter((i) => i.teamId === teamId).length;
    const due = talkPushes(
      talk.posts.filter((p) => (freshIds.has(p.id) || waitingSince.has(p.id)) && !done.has(p.id)),
      { targets: [...targets].map(([id, name]) => ({ id, name })), sells, ideasWith },
    );
    const pending: TalkPushedSnapshot["pending"] = [];
    let failure: string | undefined;
    for (const p of due.slice(0, MAX_PUSHES)) {
      try {
        await deps.notify(p);
        pushed.push(p.postId);
      } catch (e) {
        failure = (e as Error).message;
        pending.push({ id: p.postId, since: waitingSince.get(p.postId) ?? deps.now.toISOString() });
      }
    }
    if (pushed.length || pending.length || (sent?.payload.pending ?? []).length) {
      await saveSnapshot(db, { leagueId: HAWKS, source: "worker", kind: TALK_PUSHED_KIND, periodKey: pacificDay(deps.now), fetchedAt: deps.now, payload: { ids: [...done, ...pushed], ...(pending.length ? { pending } : {}) } satisfies TalkPushedSnapshot });
    }
    const more = due.length - Math.min(due.length, MAX_PUSHES);
    pushNote = due.length ? `; ${pushed.length} push${pushed.length === 1 ? "" : "es"}${more ? ` (${more} more on the League tab)` : ""}${pending.length ? `; ${pending.length} not delivered (${failure}), tried again at the next read` : ""}` : "";
  }
  const note = `${backfill ? `backfill from ${afterDay}: ` : ""}${read.messages.length} messages read (${read.pages} page${read.pages === 1 ? "" : "s"}), ${fresh.length} new${league ? "" : "; no league map yet, so no team or player matched"}${talk ? `; ${talkSummary(talk)}` : ""}${pushNote}${truncated ? "; Slack's page cap cut off older messages, so no pushes this read" : ""}`;
  return { note, fresh: fresh.length, ...(talk ? { talk } : {}), pushed, backfill };
}

/** A failed read: Slack refusing the token (or no token) is a non-blocking exception and one push; anything else is just logged. */
export async function slackReadFailed(db: Db, error: unknown, deps: { notify: (title: string, body: string) => Promise<void> }): Promise<{ kind: "auth" | "other"; message: string; raised: boolean }> {
  const message = (error as Error).message ?? String(error);
  const auth = error instanceof SlackAuthError || error instanceof MissingSlackTokenError;
  if (!auth) return { kind: "other", message, raised: false };
  const raised = await raiseException(db, { leagueId: HAWKS, kind: SLACK_EXCEPTION, message, blocks: false });
  if (raised.created) await deps.notify("Hawks: Slack needs a new token", `${message}. Add or refresh SLACK_USER_TOKEN on Trigger.dev (docs/SETUP.md §11); lineups are not affected.`).catch(() => undefined);
  return { kind: "auth", message, raised: raised.created };
}

export class MissingSlackTokenError extends Error {
  constructor() {
    super("SLACK_USER_TOKEN is not set on Trigger.dev (Production): add Kyle's Slack user token (docs/SETUP.md §11)");
    this.name = "MissingSlackTokenError";
  }
}
