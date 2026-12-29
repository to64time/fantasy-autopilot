/**
 * The league's Slack in the worker (Kyle, Oct 28 2026; docs/SLACK-INTEL.md). `readSlack` runs every hour, 6 AM-11 PM
 * Pacific (`hawks-slack`): one `search.messages` read with Kyle's user token for everything he can see since the last
 * read (every channel and his chats with the other owners; the first read backfills 90 days), the conversation and user
 * directories, a `slack-messages` snapshot with the new messages, then the league talk parsed from the last 30 days
 * against the league map's rosters (`@fa/planner` `parseLeagueTalk`) as a `hawks-league-talk` snapshot, which the
 * League tab shows and the nightly sweep uses to rank its ideas. A new post naming a player on Kyle's target list, or a
 * need one of his players to sell fills, is one push (`talkPushes`), once per post (`hawks-talk-pushed`); the backfill
 * never pushes. A post that offers Kyle a trade (another owner's DM, or a public post asking for a Hawks player: Kyle,
 * Nov 25 2026) is read into the talk's `offers` with every player's contract (`hawks-offers.ts`) and pushes once on its
 * own, the trade and its versions in it (at most `MAX_OFFER_PUSHES` a run, beside the 3 of League talk's); never one
 * Kyle has already answered in a public thread (a DM offer pushes answered or not, his answer quoted), nor one posted
 * more than a day before the read. Kyle's own offers
 * in his DMs and the trade conversations both ways ride on the talk too (build E, Dec 3 2026: `sent`, `offerThreads`);
 * another team's new post in an open conversation whose newest offer has a Hawks player or pick also in another open
 * one is one push naming the other offers ("Page + push on reply"; Kyle's Done and Dead from the Trades page count), or
 * rides on that post's offer or inquiry push. Every other new DM to Kyle is one push per conversation and poster with
 * the system's read of it (Kyle, Dec 3 2026: "any dm that is sent to me should be read and analyzed"; `dmPush`, at most
 * `MAX_DM_PUSHES` a run; acks alone push nothing; a DM is no longer League talk's push, its lines ride in the DM's). A
 * token Slack refuses raises a non-blocking `slack-login-required` exception (the lineups never stop for it), resolved
 * on the next good read. Reads only: nothing is ever posted to Slack.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { type SlackConversation, type SlackMessage, type SlackReader, type SlackUser, SlackAuthError } from "@fa/connector-slack";
import { type Db, exceptions, leagues, raiseException, resolveException, snapshots } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import { type DmPush, type DmPushContext, type DmQuestion, type InquiryPush, type LeagueTalk, MAX_DM_PUSHES, type OfferClose, type OfferPush, type OfferRow, type TalkPost, type TalkPush, type TalkTeam, aboutTheOffer, conflictLines, conversationKey, dmGroups, dmPush, inquiryPush, offerReplyPush, offerRows, offerTime, pacificDay, parseLeagueTalk, substantive, otherLeaguePushes, summerDateOf, summerDatePushes, summerYear, talkPushes, talkSummary } from "@fa/planner";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { repoFile } from "./env";
import { type FrontOffice, frontOfficeConfig } from "./hawks-contracts";
import type { FreeAgentsSnapshot } from "./hawks-free-agents";
import type { HawksLeagueSnapshot } from "./hawks-league";
import { FINISH_KIND, type FinishSnapshot } from "@fa/planner/nba-finish-odds";
import { type Ruleset, requireRuleset } from "@fa/rules";
import { MAX_OFFER_PUSHES, OFFER_PUSH_MAX_AGE_MS, offerLotteryLines, offerPushFor, withOffers } from "./hawks-offers";
import { type BoardCard, MAX_INQUIRY_PUSHES, type InquiryDue, boardCall, inquiriesIn, inquiryPushes } from "./hawks-inquiries";
import { currentSummerPlan } from "./hawks-summer";

export const HAWKS = "hawks";
export const SLACK_MESSAGES_KIND = "slack-messages";
export const LEAGUE_TALK_KIND = "hawks-league-talk";
export const TALK_PUSHED_KIND = "hawks-talk-pushed";
export const SLACK_EXCEPTION = "slack-login-required";
/** The first read goes this far back (Slack's free plan shows 90 days). */
export const BACKFILL_DAYS = 90;
/** Pushes per run at most; the rest wait for the League tab. */
export const MAX_PUSHES = 3;
/** Summer-date pushes per run at most (build F, Dec 5 2026), beside the others; the rest wait for the next read. */
export const MAX_SUMMER_PUSHES = 2;
/** Pushes per run at most for talk of joining another league (Kyle, Dec 6 2026); the rest wait for the next read. */
export const MAX_OTHER_LEAGUE_PUSHES = 2;
/** A post's push that no channel took is tried again at each read for this long, then left to the League tab. */
export const PUSH_RETRY_MS = 24 * 3_600_000;

/** `hawks-talk-pushed`: the posts already pushed, and those whose push failed and is tried again (since when). */
export interface TalkPushedSnapshot {
  ids: string[];
  /**
   * `unread`: marked when the read stored the post's message, before any push was worked out (audit R-06). A read that
   * threw after storing its messages used to lose their pushes for good: the next hour they were no longer new. The
   * next read rebuilds the talk and pushes what these posts are owed, once.
   */
  pending?: Array<{ id: string; since: string; unread?: true; edited?: true }>;
}

/** The first line of a push about an edited post (audit BUG-015). */
export const EDITED_LINE = "They edited this post: what follows is its new wording, and replaces the earlier push about it.";

export interface SlackMessagesSnapshot {
  /** The `after:` day of the search. */
  since: string;
  readAt: string;
  count: number;
  /** The newest message's instant among every message seen in this read (new or not). */
  newest?: string;
  /** New messages, then the known ones whose text changed (each with `editedAt`; audit BUG-015). */
  messages: SlackMessage[];
  /** How many of `messages` are edits of messages stored before. */
  edited?: number;
  /**
   * The workspace's directories, stored only when they differ from the last batch's (`directory` names the version;
   * audit P-05: every batch used to repeat both lists, most of the archive's size). No reader takes them from here:
   * each read asks Slack for the live lists.
   */
  conversations?: SlackConversation[];
  users?: SlackUser[];
  /** A hash of the directories as of this read. */
  directory?: string;
  backfill?: boolean;
}

/** The version of a workspace's directories: the same lists give the same hash. */
export const directoryHash = (conversations: readonly unknown[], users: readonly unknown[]): string => createHash("sha256").update(JSON.stringify([conversations, users])).digest("hex").slice(0, 16);

export interface SlackConfig {
  workspace?: string;
  /**
   * The league's workspace id (`auth.test` team_id): a read token for any other workspace is refused before anything is
   * read (audit Dec 22 2026, H-06, as the baseball read does).
   */
  workspaceId?: string;
  /** Workspaces whose token is never the Hawks' (the baseball league's above all): refused even with no `workspaceId`. */
  notWorkspaces?: string[];
  owners: Record<string, string>;
  /** Slack accounts that are no franchise (news feed, agents): id → what it is (Kyle, Nov 5 2026). */
  notTeams?: Record<string, string>;
  nicknames: Record<string, string>;
}

export function slackConfig(): SlackConfig {
  const raw = JSON.parse(readFileSync(repoFile("leagues/hawks/slack.json"), "utf8")) as Partial<SlackConfig>;
  return {
    ...(raw.workspace ? { workspace: raw.workspace } : {}),
    ...(raw.workspaceId ? { workspaceId: raw.workspaceId } : {}),
    ...(raw.notWorkspaces?.length ? { notWorkspaces: raw.notWorkspaces } : {}),
    owners: raw.owners ?? {},
    notTeams: raw.notTeams ?? {},
    nicknames: raw.nicknames ?? {},
  };
}

/** Why a token's workspace is not the Hawks' league (`slack.json` workspaceId / notWorkspaces), or undefined when it is. */
export function notHawksWorkspace(config: Pick<SlackConfig, "workspaceId" | "notWorkspaces">, teamId: string): string | undefined {
  if ((config.notWorkspaces ?? []).includes(teamId)) return "another league's workspace";
  if (config.workspaceId && config.workspaceId !== teamId) return "not The Dynasty Association's workspace";
  return undefined;
}

/** The read token is for another workspace (audit H-06): one non-blocking exception and one push, nothing read. */
export class WrongHawksWorkspaceError extends Error {
  constructor(readonly teamId: string, readonly team: string | undefined, why: string) {
    super(`SLACK_USER_TOKEN belongs to ${team ?? teamId} (${why}): put Kyle's token for The Dynasty Association in it (docs/SETUP.md §11)`);
    this.name = "WrongHawksWorkspaceError";
  }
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
  /** A trade offer's push (its own kind in the inbox); `notify` when not given. */
  notifyOffer?: (p: OfferPush) => Promise<void>;
  /** A DM's push (every DM read, Dec 3 2026; its own kind in the inbox); `notify` when not given. */
  notifyDm?: (p: DmPush) => Promise<void>;
  /** A summer date announced (build F, Dec 5 2026; its own kind in the inbox); `notify` when not given. */
  notifySummer?: (p: TalkPush) => Promise<void>;
  /** Talk of joining another league, any sport (Kyle, Dec 6 2026; its own kind in the inbox); `notify` when not given. */
  notifyOtherLeague?: (p: TalkPush) => Promise<void>;
  /** An offer posted longer ago than this is not pushed (`OFFER_PUSH_MAX_AGE_MS`); tests lift it to isolate a reason. */
  offerMaxAgeMs?: number;
  /** The talk window (Kyle: 30 days). */
  days?: number;
  backfillDays?: number;
  /** Pushes on (Kyle: yes). */
  push?: boolean;
  config?: SlackConfig;
  /** The Hawks' ruleset for an offer's lottery effect (its lineup slots); read from the repo when not given. */
  ruleset?: Ruleset;
}

export interface ReadSlackResult {
  note: string;
  fresh: number;
  talk?: LeagueTalk;
  pushed: string[];
  backfill: boolean;
}

/** Answer pushes per run at most (build E), beside the offers', the inquiries' and League talk's. */
export const MAX_REPLY_PUSHES = 3;

/** Kyle's Done and Dead on the open offers list, from the Hawks' settings. */
export async function offerCloses(db: Db): Promise<OfferClose[]> {
  const [row] = await db.select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, HAWKS));
  return (row?.settings.offerCloses ?? []) as OfferClose[];
}

/** The open offers list's rows of a talk (build E). */
export const talkRows = (talk: LeagueTalk, closes: readonly OfferClose[], now: Date): OfferRow[] => (talk.offerThreads?.length ? offerRows({ threads: talk.offerThreads, offers: talk.offers ?? [], sent: talk.sent ?? [], closes, now }) : []);

/** The agent accounts' Slack names (slack.json `notTeams` that say agent or agency), lower case, as posts carry them. */
export function agentNames(notTeams: Record<string, string>, users: readonly SlackUser[]): Set<string> {
  const ids = Object.entries(notTeams).filter(([, what]) => /\bagent\b|\bagency\b/i.test(what)).map(([id]) => id);
  return new Set(users.filter((u) => ids.includes(u.id)).flatMap((u) => [u.displayName, u.realName ?? "", u.handle]).filter(Boolean).map((n) => n.toLowerCase()));
}

const clipText = (text: string, n = 220) => {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};

/**
 * The trade conversations another team has answered in since the last read (`isNew`), each open with a conflict: the
 * row (`offerRows`) and the team's new posts there from its first offer on, oldest first. Only posts about the offer
 * count (`aboutTheOffer`, Dec 6 2026): the commissioner's fee chat in his offer's DM rang two "answered" pushes.
 */
export function replyGroups(talk: LeagueTalk, closes: readonly OfferClose[], now: Date, isNew: (id: string, at: string) => boolean): Array<{ row: OfferRow; posts: TalkPost[] }> {
  if (!talk.offerThreads?.length) return [];
  const rows = talkRows(talk, closes, now);
  const out: Array<{ row: OfferRow; posts: TalkPost[] }> = [];
  for (const row of rows) {
    if (row.status !== "open" || !row.conflicts.length) continue;
    const first = Date.parse(row.thread.offers[0]!.at);
    const key = row.thread.key.split("|")[0];
    const newestAt = row.thread.offers[row.thread.offers.length - 1]!.at;
    const posts = talk.posts.filter((p) => !p.mine && p.teamId === row.thread.teamId && conversationKey(p) === key && Date.parse(p.at) >= first && isNew(p.id, p.at) && aboutTheOffer(p, row.offer, newestAt)).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    if (posts.length) out.push({ row, posts });
  }
  return out;
}

export async function readSlack(db: Db, deps: ReadSlackDeps): Promise<ReadSlackResult> {
  const days = deps.days ?? 30;
  const config = deps.config ?? slackConfig();
  // Whose token, first (audit Dec 22 2026, H-06): a token for any other workspace is refused before anything is read,
  // and Kyle's own posts are known by the token's user id, not only by a display name that names the Hawks.
  const identity = deps.client.whoami ? await deps.client.whoami() : undefined;
  const wrong = identity ? notHawksWorkspace(config, identity.teamId) : undefined;
  if (identity && wrong) throw new WrongHawksWorkspaceError(identity.teamId, identity.team, wrong);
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
  // Edits (audit BUG-015; Kyle's answer: push an edited offer or DM again as "edited"): an edit keeps the message's ts,
  // so a known id whose text this read finds changed is stored again, marked, and its offer and pushes are rebuilt from
  // the new words. The newest stored copy of each id is the one compared (`stored` is newest first).
  const storedText = new Map<string, string>();
  for (const s of stored) for (const m of s.messages) if (!storedText.has(m.id)) storedText.set(m.id, m.text);
  const sameText = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();
  const edited: SlackMessage[] = backfill ? [] : read.messages.filter((m) => known.has(m.id) && storedText.has(m.id) && !sameText(storedText.get(m.id)!, m.text)).map((m) => ({ ...m, editedAt: deps.now.toISOString() }));
  const editedIds = new Set(edited.map((m) => m.id));
  const [conversations, users] = await Promise.all([deps.client.conversations(), deps.client.users()]);
  const newestSeen = [prev?.payload.newest, ...read.messages.map((m) => m.at)].filter((x): x is string => !!x).sort().at(-1);
  // A read that hit Slack's page cap (audit BUG-045: `truncated`, only the oldest dropped) is a backlog, not new talk:
  // like the backfill, it pushes nothing, so days-old posts never arrive as a burst of "new" pushes.
  const truncated = (read as { truncated?: boolean }).truncated === true;
  const sent = await latestPayload<TalkPushedSnapshot>(db, TALK_PUSHED_KIND);
  // Posts whose push no channel took at an earlier read (audit BUG-107: their messages were stored before the push, so
  // the next hour they were no longer fresh and the push was lost for good). Tried again for a day, then dropped.
  const waiting = (sent?.payload.pending ?? []).filter((w) => deps.now.getTime() - Date.parse(w.since) < PUSH_RETRY_MS);
  const newTalk = (fresh.length > 0 || edited.length > 0) && !backfill && !truncated;
  // Before the messages are stored, their posts are marked as owed a push (audit R-06): if this read throws between
  // storing them and recording what it pushed, the next read finds them here and pushes them then, each once. The
  // record written after the pushes replaces this one.
  let marked = false;
  if (newTalk && deps.push !== false) {
    const have = new Set(waiting.map((w) => w.id));
    const pending = [...waiting, ...[...fresh, ...edited].filter((m) => !have.has(m.id)).map((m) => ({ id: m.id, since: deps.now.toISOString(), unread: true as const, ...(editedIds.has(m.id) ? { edited: true as const } : {}) }))];
    // A millisecond before the read's own time, so the record written after the pushes is the newer one.
    await saveSnapshot(db, { leagueId: HAWKS, source: "worker", kind: TALK_PUSHED_KIND, periodKey: pacificDay(deps.now), fetchedAt: new Date(deps.now.getTime() - 1), payload: { ids: sent?.payload.ids ?? [], pending } satisfies TalkPushedSnapshot });
    marked = true;
  }
  if (fresh.length || edited.length || backfill) {
    const directory = directoryHash(conversations, users);
    const payload: SlackMessagesSnapshot = { since: afterDay, readAt: deps.now.toISOString(), count: fresh.length, ...(newestSeen ? { newest: newestSeen } : {}), messages: [...fresh, ...edited], ...(edited.length ? { edited: edited.length } : {}), ...(prev?.payload.directory === directory ? {} : { conversations, users }), directory, ...(backfill ? { backfill: true } : {}) };
    await saveSnapshot(db, { leagueId: HAWKS, source: "slack", kind: SLACK_MESSAGES_KIND, periodKey: pacificDay(deps.now), fetchedAt: deps.now, payload });
  }
  // A good read closes the "sign in" exception, if one was open.
  const open = await db.select({ id: exceptions.id }).from(exceptions).where(and(eq(exceptions.leagueId, HAWKS), eq(exceptions.kind, SLACK_EXCEPTION), eq(exceptions.status, "open")));
  for (const e of open) await resolveException(db, e.id, `Slack read again at ${deps.now.toISOString()}`);

  const prevTalk = await latestPayload<LeagueTalk>(db, LEAGUE_TALK_KIND);
  // Rebuilt on new messages, at least once a Pacific day so posts leave the window as they age past it, and when an
  // earlier read stored messages and stopped before it built the talk with them (`unread`, audit R-06).
  const rebuild = fresh.length > 0 || edited.length > 0 || backfill || !prevTalk || pacificDay(prevTalk.fetchedAt) !== pacificDay(deps.now) || waiting.some((w) => w.unread);
  // The league map (about 500 KB) only when this read uses it: a rebuild or a push. A quiet hour, 18 reads a day,
  // used to download it for nothing (audit, Dec 1 2026).
  const needMap = rebuild || ((newTalk || waiting.length > 0) && deps.push !== false);
  const league = needMap ? await latestPayload<HawksLeagueSnapshot>(db, "hawks-league") : undefined;
  let talk: LeagueTalk | undefined = prevTalk?.payload;
  let offerNote = "";
  let inquiryNote = "";
  let ruleset: Ruleset | undefined = deps.ruleset;
  const rulesetOf = () => (ruleset ??= requireRuleset(JSON.parse(readFileSync(repoFile("leagues/hawks/ruleset.v1.json"), "utf8"))));
  if (rebuild) {
    const windowSince = deps.now.getTime() - days * 86_400_000;
    // Newest copy first, so an edit's new words win the de-duplication below.
    const window = [...edited, ...stored.filter((s) => s.fetchedAt.getTime() >= windowSince).flatMap((s) => s.messages), ...fresh];
    const seen = new Set<string>();
    const messages = window.filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)));
    talk = parseLeagueTalk({ messages, conversations, users, teams: talkTeams(league?.payload), ...(league ? { myTeamId: league.payload.myTeamId } : {}), ...(identity ? { me: identity.userId } : {}), owners: config.owners, notTeams: Object.keys(config.notTeams ?? {}), nicknames: config.nicknames, now: deps.now, days });
    // The trade offers to Kyle among the posts, each player with his FODS contract (Kyle, Nov 25 2026). A failure here
    // costs the offers, never the talk or its pushes.
    try {
      const offers = league ? await withOffers(db, talk, league.payload, config.nicknames) : undefined;
      if (offers) {
        if (offers.offers.length) talk.offers = offers.offers;
        if (offers.sent.length) talk.sent = offers.sent;
        if (offers.threads.length) talk.offerThreads = offers.threads;
        offerNote = `; ${offers.note}`;
      }
    } catch (e) {
      offerNote = `; trade offers not read (${(e as Error).message})`;
    }
    // The trade inquiries (Kyle, Dec 1 2026: "Counters for inquiries", "DMs only"): a DM asking about one of his players
    // without offering anything. A failure here costs the inquiries, never the talk, its offers or its pushes.
    try {
      const inquiries = league ? inquiriesIn(talk, league.payload, config.nicknames) : [];
      if (inquiries.length) {
        talk.inquiries = inquiries;
        inquiryNote = `; ${inquiries.length} trade inquir${inquiries.length === 1 ? "y" : "ies"}`;
      }
    } catch (e) {
      inquiryNote = `; trade inquiries not read (${(e as Error).message})`;
    }
    await saveSnapshot(db, { leagueId: HAWKS, source: "slack", kind: LEAGUE_TALK_KIND, periodKey: pacificDay(deps.now), fetchedAt: deps.now, payload: talk });
  }

  // The pushes: new posts only, never the backfill, once per post.
  const pushed: string[] = [];
  let pushNote = "";
  if (talk && (newTalk || waiting.length) && deps.push !== false && league) {
    const freshIds = new Set(newTalk ? [...fresh, ...edited].map((m) => m.id) : []);
    const waitingSince = new Map(waiting.map((w) => [w.id, w.since]));
    // An edited post is owed a push again, once per edit (a waiting one keeps its mark until it goes).
    const editedNow = new Set([...editedIds, ...waiting.filter((w) => w.edited).map((w) => w.id)]);
    const done = new Set((sent?.payload.ids ?? []).filter((id) => !editedNow.has(id)));
    const fa = await latestPayload<FreeAgentsSnapshot>(db, "hawks-free-agents");
    const mine = league.payload.values[league.payload.myTeamId];
    const targets = new Map<string, string>();
    for (const i of league.payload.ideas) i.get.forEach((id, k) => targets.set(id, i.getNames[k] ?? id));
    for (const p of [...(fa?.payload.lists.helpNow ?? []), ...(fa?.payload.lists.stash ?? [])]) targets.set(p.id, p.name);
    const sells = (league.payload.sell ?? []).map((id) => mine?.players.find((p) => p.id === id)).filter((p): p is NonNullable<typeof p> => !!p).map((p) => ({ id: p.id, name: p.name, positions: p.positions }));
    const ideasWith = (teamId: string) => league.payload.ideas.filter((i) => i.teamId === teamId).length;
    const owed = (id: string) => (freshIds.has(id) || waitingSince.has(id)) && !done.has(id);
    // A trade offer is pushed as one (the trade, its versions, the salaries), never also as League talk: one push a post.
    const offerIds = new Set((talk.offers ?? []).map((o) => o.id));
    const teamNames = Object.values(league.payload.values).map((v) => ({ name: v.teamName }));
    // Never a public offer Kyle has answered in its thread (Kyle, Nov 25 2026; a DM offer is pushed answered or not, his
    // answer quoted: every DM read, Dec 3 2026), nor a new one posted over a day ago (a backlog after a gap in the reads
    // is no news); a push that failed earlier keeps its own day of retries.
    const maxAge = deps.offerMaxAgeMs ?? OFFER_PUSH_MAX_AGE_MS;
    const offersOwed = (talk.offers ?? []).filter((o) => owed(o.id) && (!o.reply || o.kind === "dm") && (waitingSince.has(o.id) || editedNow.has(o.id) || deps.now.getTime() - Date.parse(o.at) <= maxAge));
    // Each pushed offer's lottery effect (Kyle, Nov 30 2026: "build the lottery effect into offer alerts"), from last
    // night's finish odds; an offer whose effect cannot be played out is pushed without it.
    const finish = offersOwed.length ? await latestPayload<FinishSnapshot>(db, FINISH_KIND) : undefined;
    let lotteryNote = "";
    const lotteryOf = (o: (typeof offersOwed)[number]): string[] => {
      if (!finish) return [];
      try {
        const r = offerLotteryLines(o, { finish: finish.payload, ruleset: rulesetOf(), theirPicks: league.payload.values[o.teamId]?.picks ?? [], teams: teamNames });
        if (r.note) lotteryNote = `; lottery effect left out (${r.note})`;
        return r.lines;
      } catch (e) {
        lotteryNote = `; lottery effect failed (${(e as Error).message})`;
        return [];
      }
    };
    const offersDue = offersOwed.map((o, k) => offerPushFor(o, teamNames, k < MAX_OFFER_PUSHES ? lotteryOf(o) : undefined));
    // A trade inquiry (Kyle, Dec 1 2026: "Counters for inquiries"; "Notify me, post nothing"): notified once, whether or
    // not Kyle has answered it, with its counters; a later post naming their players, once the inquiry was notified, gets
    // its own push. Never also as League talk: one push a post. Nothing is posted anywhere.
    const inquiries = talk.inquiries ?? [];
    const postOf = new Map(talk.posts.map((p) => [p.id, p]));
    const recent = (id: string, at: string) => owed(id) && (waitingSince.has(id) || editedNow.has(id) || deps.now.getTime() - Date.parse(at) <= maxAge);
    const inquiriesDue: InquiryDue[] = [
      ...inquiries.filter((q) => recent(q.id, q.at)).map((q) => ({ q })),
      ...inquiries
        .filter((q) => done.has(q.id))
        .flatMap((q) =>
          [...new Set(q.theirs.map((t) => t.postId))]
            .map((id) => postOf.get(id))
            .filter((p): p is NonNullable<typeof p> => !!p && recent(p.id, p.at))
            .map((p) => ({ q, followUp: { postId: p.id, at: p.at, text: p.text } })),
        ),
    ];
    const inquiryIds = new Set(inquiries.flatMap((q) => [q.id, ...q.theirs.map((t) => t.postId)]));
    let inquiriesSent: InquiryPush[] = [];
    let inquiryPushNote = "";
    if (inquiriesDue.length) {
      const batch = inquiriesDue.slice(0, MAX_INQUIRY_PUSHES);
      try {
        const r = await inquiryPushes(db, batch, league.payload, { now: deps.now, ruleset: rulesetOf(), talk, teams: teamNames });
        inquiriesSent = r.pushes;
        inquiryPushNote = r.note;
      } catch (e) {
        // The counters failed: the inquiry still reaches Kyle, saying why it has none.
        inquiryPushNote = `; inquiries' counters failed (${(e as Error).message})`;
        inquiriesSent = batch.map((d) => inquiryPush({ ...d.q, countersNote: `No counters: ${(e as Error).message}.` }, { teams: teamNames, ...(d.followUp ? { followUp: d.followUp } : {}) }));
      }
    }
    // Another team answering in an open trade conversation whose newest offer has a Hawks player or pick that is also in
    // another open one (build E; Kyle, Dec 3 2026: "Page + push on reply"): one push per conversation naming the other
    // offers. An offer or inquiry push of the same post carries the lines instead. Kyle's Done and Dead count.
    const closes = await offerCloses(db);
    const replies = replyGroups(talk, closes, deps.now, recent);
    const linesFor = new Map<string, string[]>();
    for (const g of replies) for (const p of g.posts) linesFor.set(p.id, conflictLines(g.row, teamNames));
    const withLines = <T extends OfferPush | InquiryPush>(p: T): T => (linesFor.has(p.postId) ? { ...p, body: `${p.body}\n${linesFor.get(p.postId)!.join("\n")}` } : p);
    const carried = new Set([...offersDue.map((p) => p.postId), ...inquiriesDue.map((d) => d.followUp?.postId ?? d.q.id)]);
    const repliesDue = replies.filter((g) => !g.posts.some((p) => carried.has(p.id)));
    const replyIds = new Set(replies.flatMap((g) => g.posts.map((p) => p.id)));
    const news = { targets: [...targets].map(([id, name]) => ({ id, name })), sells };
    // League talk, summer dates and other-league talk: a day's age limit as the offers have (audit BUG-020 of Dec 27:
    // after a gap in the reads, days-old posts came as new), a failed push keeping its own day of retries.
    const due = talkPushes(
      talk.posts.filter((p) => recent(p.id, p.at) && !offerIds.has(p.id) && !inquiryIds.has(p.id) && !replyIds.has(p.id)),
      { ...news, ideasWith },
    );
    // A summer date announced (build F, Dec 5 2026: "Cap tab + pushes"): a new post in the league's channels naming a step
    // of the summer plan and a date, once per post, with the step and the room after it; never also as League talk.
    const talkIds = new Set(due.map((p) => p.postId));
    const summerPosts = talk.posts.filter((p) => recent(p.id, p.at) && !talkIds.has(p.id) && !offerIds.has(p.id) && !inquiryIds.has(p.id) && !replyIds.has(p.id) && !!summerDateOf(p));
    let summerDue: TalkPush[] = [];
    let summerNote = "";
    if (summerPosts.length) {
      let plan: Awaited<ReturnType<typeof currentSummerPlan>>;
      try {
        const cap = rulesetOf().cap;
        plan = cap ? await currentSummerPlan(db, cap) : undefined;
      } catch (e) {
        // No plan: the date still reaches Kyle, without the step's room.
        summerNote = `; summer plan not read (${(e as Error).message})`;
      }
      summerDue = summerDatePushes(summerPosts, { year: summerYear(pacificDay(deps.now)), ...(plan ? { plan } : {}) });
    }
    // Talk of joining another league, any sport (Kyle, Dec 6 2026: "if people talk about joining other leagues let me
    // know it doesnt matter the sport"): once per post, never a post already pushed above.
    const summerIds = new Set(summerDue.map((p) => p.postId));
    const otherDue = otherLeaguePushes(talk.posts.filter((p) => recent(p.id, p.at) && !talkIds.has(p.id) && !summerIds.has(p.id) && !offerIds.has(p.id) && !inquiryIds.has(p.id) && !replyIds.has(p.id)));
    // Every other new DM (Kyle, Dec 3 2026: "any dm that is sent to me should be read and analyzed"; "Push + chat", "All
    // but acks"): one push per conversation and poster with the system's read of it (`dmPush`). An offer or inquiry
    // pushed this read carries its poster's other new messages in that conversation instead; acks alone push nothing.
    const groupKey = (p: TalkPost) => `${conversationKey(p)}|${p.teamId ?? p.author}`;
    const carriers = new Map<string, string>();
    for (const id of [...offersDue.slice(0, MAX_OFFER_PUSHES).map((p) => p.postId), ...inquiriesSent.map((p) => p.postId)]) {
      const p = postOf.get(id);
      if (p) carriers.set(groupKey(p), id);
    }
    const rideAlong = new Map<string, string[]>();
    const dmNew = talk.posts.filter((p) => p.kind === "dm" && !p.mine && recent(p.id, p.at) && !offerIds.has(p.id) && !inquiryIds.has(p.id) && !replyIds.has(p.id));
    const dmLeft = dmGroups(dmNew).filter((g) => {
      const by = carriers.get(g.key);
      if (!by) return true;
      const extra = substantive(g, talk.posts);
      if (extra.length) linesFor.set(by, [...(linesFor.get(by) ?? []), ...extra.map((p) => `Also from them, ${offerTime(p.at)}: "${clipText(p.text)}"`)]);
      rideAlong.set(by, g.posts.map((p) => p.id));
      return false;
    });
    let dmDue: DmPush[] = [];
    let dmNote = "";
    if (dmLeft.length) {
      try {
        const board = await latestPayload<{ cards?: BoardCard[] }>(db, "hawks-contracts");
        const cards = board?.payload.cards ?? [];
        let questions: DmQuestion[] = [];
        try {
          questions = rulesetOf()
            .provisions.filter((q) => q.status === "disputed" || q.status === "ask-commissioner")
            .map((q) => ({ id: q.id, summary: q.summary }));
        } catch (e) {
          dmNote = `; open questions not read (${(e as Error).message})`;
        }
        const agents = agentNames(config.notTeams ?? {}, users);
        const ctx: DmPushContext = { myTeamId: league.payload.myTeamId, teams: teamNames, allPosts: talk.posts, boardCall: (id) => boardCall(cards, id), rows: talkRows(talk, closes, deps.now), isAgent: (a) => agents.has(a.toLowerCase()), questions, news };
        dmDue = dmLeft.map((g) => dmPush(g, ctx)).filter((p): p is DmPush => !!p);
      } catch (e) {
        // The read failed: the DMs still reach Kyle, quoted, saying why there is no read.
        dmNote = `; DMs' read failed (${(e as Error).message})`;
        dmDue = dmLeft.map((g) => dmPush(g, { myTeamId: league.payload.myTeamId, teams: teamNames, allPosts: talk.posts })).filter((p): p is DmPush => !!p);
      }
    }
    const pending: TalkPushedSnapshot["pending"] = [];
    let failure: string | undefined;
    const wasEdited = (ids: readonly string[]) => ids.some((id) => editedNow.has(id));
    const waitEntry = (id: string) => ({ id, since: waitingSince.get(id) ?? deps.now.toISOString(), ...(editedNow.has(id) ? { edited: true as const } : {}) });
    const send = async (postId: string, go: () => Promise<void>) => {
      try {
        await go();
        pushed.push(postId);
      } catch (e) {
        failure = (e as Error).message;
        pending.push(waitEntry(postId));
      }
    };
    // A push about an edited post says so first, so it reads as the newer version of the one before (audit BUG-015).
    const ed = <T extends { title: string; body: string; postId: string; postIds?: string[] }>(p: T): T => (wasEdited([p.postId, ...(p.postIds ?? [])]) ? { ...p, title: `Edited: ${p.title}`, body: `${EDITED_LINE}\n\n${p.body}` } : p);
    // A push's other new posts from the same poster in that conversation went in it.
    const rode = (postId: string) => {
      if (pushed.includes(postId)) pushed.push(...(rideAlong.get(postId) ?? []).filter((id) => !pushed.includes(id)));
    };
    for (const p of offersDue.slice(0, MAX_OFFER_PUSHES)) {
      await send(p.postId, () => (deps.notifyOffer ?? deps.notify)(ed(withLines(p))));
      rode(p.postId);
    }
    for (const p of inquiriesSent) {
      await send(p.postId, () => (deps.notifyOffer ?? deps.notify)(ed(withLines(p))));
      rode(p.postId);
    }
    for (const g of repliesDue.slice(0, MAX_REPLY_PUSHES)) {
      const push = offerReplyPush(g.row, g.posts, { teams: teamNames });
      await send(push.postId, () => (deps.notifyOffer ?? deps.notify)(wasEdited(g.posts.map((x) => x.id)) ? { ...push, title: `Edited: ${push.title}`, body: `${EDITED_LINE}\n\n${push.body}` } : push));
      // The conversation's other new posts went in the same push.
      if (pushed.includes(push.postId)) pushed.push(...g.posts.map((p) => p.id).filter((id) => id !== push.postId));
    }
    // Answers past this read's cap wait for the next read.
    for (const g of repliesDue.slice(MAX_REPLY_PUSHES)) {
      const id = g.posts[g.posts.length - 1]!.id;
      if (!pending.some((x) => x.id === id)) pending.push(waitEntry(id));
    }
    // Inquiries past this read's cap wait for the next read, as a push no channel took does.
    for (const d of inquiriesDue.slice(inquiriesSent.length)) {
      const id = d.followUp?.postId ?? d.q.id;
      if (!pending.some((x) => x.id === id)) pending.push(waitEntry(id));
    }
    // The DMs: a push covers its group's posts; one no channel took, or past this read's cap, waits for the next read.
    const waitAll = (ids: readonly string[]) => {
      for (const id of ids) if (!pushed.includes(id) && !pending.some((x) => x.id === id)) pending.push(waitEntry(id));
    };
    for (const p of dmDue.slice(0, MAX_DM_PUSHES)) {
      await send(p.postId, () => (deps.notifyDm ?? deps.notify)(ed(p)));
      if (pushed.includes(p.postId)) pushed.push(...p.postIds.filter((id) => !pushed.includes(id)));
      else waitAll(p.postIds);
    }
    for (const p of dmDue.slice(MAX_DM_PUSHES)) waitAll(p.postIds);
    for (const p of due.slice(0, MAX_PUSHES)) await send(p.postId, () => deps.notify(ed(p)));
    for (const p of summerDue.slice(0, MAX_SUMMER_PUSHES)) await send(p.postId, () => (deps.notifySummer ?? deps.notify)(ed(p)));
    // Summer dates past this read's cap wait for the next read.
    waitAll(summerDue.slice(MAX_SUMMER_PUSHES).map((p) => p.postId));
    for (const p of otherDue.slice(0, MAX_OTHER_LEAGUE_PUSHES)) await send(p.postId, () => (deps.notifyOtherLeague ?? deps.notify)(ed(p)));
    waitAll(otherDue.slice(MAX_OTHER_LEAGUE_PUSHES).map((p) => p.postId));
    if (marked || pushed.length || pending.length || (sent?.payload.pending ?? []).length) {
      await saveSnapshot(db, { leagueId: HAWKS, source: "worker", kind: TALK_PUSHED_KIND, periodKey: pacificDay(deps.now), fetchedAt: deps.now, payload: { ids: [...done, ...pushed], ...(pending.length ? { pending } : {}) } satisfies TalkPushedSnapshot });
    }
    const more = due.length - Math.min(due.length, MAX_PUSHES);
    const moreOffers = offersDue.length - Math.min(offersDue.length, MAX_OFFER_PUSHES);
    const offersSent = offersDue.slice(0, MAX_OFFER_PUSHES).filter((p) => pushed.includes(p.postId)).length;
    const inquiriesPushed = inquiriesSent.filter((p) => pushed.includes(p.postId)).length;
    const moreInquiries = inquiriesDue.length - inquiriesSent.length;
    const repliesPushed = repliesDue.slice(0, MAX_REPLY_PUSHES).filter((g) => pushed.includes(g.posts[g.posts.length - 1]!.id)).length;
    const dmsPushed = dmDue.slice(0, MAX_DM_PUSHES).filter((p) => pushed.includes(p.postId)).length;
    const moreDms = dmDue.length - Math.min(dmDue.length, MAX_DM_PUSHES);
    // Pushes sent, not posts: one push can cover several posts (an answer's, a DM's, the messages riding on an offer).
    const talkSent = due.slice(0, MAX_PUSHES).filter((p) => pushed.includes(p.postId)).length;
    const summerSent = summerDue.slice(0, MAX_SUMMER_PUSHES).filter((p) => pushed.includes(p.postId)).length;
    const otherSent = otherDue.slice(0, MAX_OTHER_LEAGUE_PUSHES).filter((p) => pushed.includes(p.postId)).length;
    const sentCount = offersSent + inquiriesPushed + repliesPushed + dmsPushed + talkSent + summerSent + otherSent;
    pushNote =
      due.length || offersDue.length || inquiriesDue.length || repliesDue.length || dmDue.length || summerDue.length || otherDue.length
        ? `; ${sentCount} push${sentCount === 1 ? "" : "es"}${offersDue.length ? ` (${offersSent} trade offer${offersSent === 1 ? "" : "s"}${moreOffers ? `, ${moreOffers} more on the Trades page` : ""}${lotteryNote})` : ""}${inquiriesDue.length ? ` (${inquiriesPushed} trade inquir${inquiriesPushed === 1 ? "y" : "ies"}${moreInquiries ? `, ${moreInquiries} at the next read` : ""}${inquiryPushNote})` : ""}${repliesDue.length ? ` (${repliesPushed} answer${repliesPushed === 1 ? "" : "s"} with an offer elsewhere)` : ""}${dmDue.length ? ` (${dmsPushed} DM${dmsPushed === 1 ? "" : "s"}${moreDms ? `, ${moreDms} at the next read` : ""}${dmNote})` : ""}${more ? ` (${more} more on the League tab)` : ""}${summerDue.length ? ` (${summerSent} summer date${summerSent === 1 ? "" : "s"}${summerDue.length > MAX_SUMMER_PUSHES ? `, ${summerDue.length - MAX_SUMMER_PUSHES} at the next read` : ""}${summerNote})` : ""}${otherDue.length ? ` (${otherSent} about another league${otherDue.length > MAX_OTHER_LEAGUE_PUSHES ? `, ${otherDue.length - MAX_OTHER_LEAGUE_PUSHES} at the next read` : ""})` : ""}${pending.length ? `; ${pending.length} not delivered (${failure}), tried again at the next read` : ""}`
        : "";
  }
  const note = `${backfill ? `backfill from ${afterDay}: ` : ""}${read.messages.length} messages read (${read.pages} page${read.pages === 1 ? "" : "s"}), ${fresh.length} new${league || !needMap ? "" : "; no league map yet, so no team or player matched"}${talk ? `; ${talkSummary(talk)}` : ""}${offerNote}${inquiryNote}${pushNote}${truncated ? "; Slack's page cap cut off older messages, so no pushes this read" : ""}`;
  return { note, fresh: fresh.length, ...(talk ? { talk } : {}), pushed, backfill };
}

/** A failed read: Slack refusing the token (or no token) is a non-blocking exception and one push; anything else is just logged. */
export async function slackReadFailed(db: Db, error: unknown, deps: { notify: (title: string, body: string) => Promise<void> }): Promise<{ kind: "auth" | "other"; message: string; raised: boolean }> {
  const message = (error as Error).message ?? String(error);
  const auth = error instanceof SlackAuthError || error instanceof MissingSlackTokenError || error instanceof WrongHawksWorkspaceError;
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
