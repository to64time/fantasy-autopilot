/**
 * The baseball league's Slack in the worker (Kyle, Dec 9 2026: "im in the slack for the baseball league just dont have
 * my team yet", then "yes" to its read; docs/SLACK-INTEL.md → The baseball league's workspace). A workspace of its own
 * ("AAA"), read with a token of its own (`SLACK_BASEBALL_USER_TOKEN`, a second read-only Slack app, SETUP §16), apart
 * from the Hawks' read in every way: its own snapshots (no league row yet, so `league_id` is null), its own pushes, its
 * own exception. Each hourly run (`baseball-slack`, started by `hawks-slack`): one `search.messages` read since the
 * newest message stored (the first backfills 90 days, all Slack's free plan keeps), the directories, the pinned
 * messages once a day, the digest by fixed rules (`@fa/planner/mlb-league-slack`), and a push for each new post worth
 * Kyle's eye (a DM, about him or his team, the commissioner's word, a deadline, a team changing hands; at most four a
 * read; the first read sends one summary instead). Reads only: nothing is ever posted, reacted to or joined.
 */
import { readFileSync } from "node:fs";
import { type SlackConversation, type SlackIdentity, type SlackMessage, type SlackReader, type SlackUser, SlackAuthError } from "@fa/connector-slack";
import { type Db, exceptions, raiseException, resolveException, snapshots } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import { type BaseballPush, type BaseballSlackConfig, type BaseballSlackDigest, MAX_BASEBALL_PUSHES, baseballPushes, digestBaseballSlack, firstReadPush, pushable } from "@fa/planner/mlb-league-slack";
import { and, desc, eq, gte, isNull, sql } from "drizzle-orm";
import { repoFile } from "./env";
import { EDITED_LINE, directoryHash } from "./hawks-slack";
import { pacificDay } from "@fa/core";

export const BASEBALL_SLACK_MESSAGES_KIND = "baseball-slack-messages";
export const BASEBALL_SLACK_DIGEST_KIND = "baseball-slack-digest";
export const BASEBALL_SLACK_PUSHED_KIND = "baseball-slack-pushed";
/**
 * The rolling copy of what the digest reads (audit P-04): the message batches of the last `BASEBALL_DIGEST_DAYS` days
 * in one row, so an hourly read loads that row instead of every archive row of four months. Written only when a batch
 * is stored; rebuilt from the archive whenever it is missing or behind it. The archive itself
 * (`baseball-slack-messages`) is never touched: this is a working copy, pruned after a few days (lib/prune.ts).
 */
export const BASEBALL_SLACK_WINDOW_KIND = "baseball-slack-window";
export const BASEBALL_SLACK_EXCEPTION = "baseball-slack-login-required";
/** The first read goes this far back (Slack's free plan keeps 90 days). */
export const BASEBALL_BACKFILL_DAYS = 90;
/** The digest reads the stored messages this far back (the backfill and a month to spare). */
export const BASEBALL_DIGEST_DAYS = 120;
/** A tagged post older than this when first read is listed in the digest, never pushed (a backlog is no news). */
export const BASEBALL_PUSH_MAX_AGE_MS = 24 * 3_600_000;

export interface BaseballMessagesSnapshot {
  since: string;
  readAt: string;
  count: number;
  newest?: string;
  /** New messages, then the stored ones whose text changed (each with `editedAt`; audit BUG-015). */
  messages: SlackMessage[];
  /** How many of `messages` are edits of messages stored before. */
  edited?: number;
  /**
   * The workspace's directories, stored only when they differ from the last batch's (`directory` names the version;
   * audit P-04: every batch used to repeat both lists). `goneUsers` (lib/baseball-trades.ts) reads the newest batch
   * that carries them.
   */
  conversations?: SlackConversation[];
  users?: SlackUser[];
  /** A hash of the directories as of this read. */
  directory?: string;
  identity?: SlackIdentity;
  /** The pinned messages, on the day's first read. */
  pins?: SlackMessage[];
  backfill?: boolean;
}

interface StoredBatch {
  /** When the archive row was fetched: a batch leaves the window by this time, as the archive's rows do. */
  fetchedAt: string;
  messages: SlackMessage[];
  pins: SlackMessage[];
}

export interface BaseballWindowSnapshot {
  /** The `fetched_at` of the newest archive row in this copy: a newer archive row means the copy is behind. */
  through: string;
  /** Newest first, as the archive reads. */
  batches: StoredBatch[];
}

export interface BaseballPushedSnapshot {
  ids: string[];
}

/** `leagues/baseball/slack.json`; an empty config when the file is missing or unreadable. */
export function baseballSlackConfig(read: () => string = () => readFileSync(repoFile("leagues/baseball/slack.json"), "utf8")): BaseballSlackConfig {
  try {
    const raw = JSON.parse(read()) as BaseballSlackConfig;
    return {
      ...(raw.workspace ? { workspace: raw.workspace } : {}),
      notWorkspaces: raw.notWorkspaces ?? [],
      commissioners: raw.commissioners ?? [],
      myTeam: raw.myTeam ?? [],
      notOwners: raw.notOwners ?? [],
    };
  } catch {
    return {};
  }
}

/** The token is another workspace's: refused before anything is read or stored. */
export class WrongWorkspaceError extends Error {
  constructor(readonly teamId: string, readonly team: string | undefined) {
    super(`SLACK_BASEBALL_USER_TOKEN belongs to ${team ?? teamId}, not the baseball league's workspace: put the token of the "Baseball league reader" app in it (docs/SETUP.md §16)`);
    this.name = "WrongWorkspaceError";
  }
}

const dayBefore = (iso: string, days: number) => pacificDay(new Date(Date.parse(iso) - days * 86_400_000));

async function latest<T>(db: Db, kind: string): Promise<{ payload: T; fetchedAt: Date } | undefined> {
  const [row] = await db.select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt }).from(snapshots).where(and(isNull(snapshots.leagueId), eq(snapshots.kind, kind))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  return row ? { payload: row.payload as T, fetchedAt: new Date(row.fetchedAt) } : undefined;
}

/** The messages (and pins) of every baseball snapshot fetched since `since`, newest first. */
async function stored(db: Db, since: Date): Promise<StoredBatch[]> {
  const rows = await db
    .select({ fetchedAt: snapshots.fetchedAt, messages: sql<SlackMessage[] | null>`${snapshots.payload} -> 'messages'`, pins: sql<SlackMessage[] | null>`${snapshots.payload} -> 'pins'` })
    .from(snapshots)
    .where(and(isNull(snapshots.leagueId), eq(snapshots.kind, BASEBALL_SLACK_MESSAGES_KIND), gte(snapshots.fetchedAt, since)))
    .orderBy(desc(snapshots.fetchedAt));
  const list = (v: unknown): SlackMessage[] => (Array.isArray(v) ? (v as SlackMessage[]) : typeof v === "string" ? (JSON.parse(v) as SlackMessage[]) : []);
  return rows.map((r) => ({ fetchedAt: new Date(r.fetchedAt).toISOString(), messages: list(r.messages), pins: list(r.pins) }));
}

/**
 * The stored batches since `since`, newest first: from the rolling copy when it is level with the archive (its
 * `through` is the newest archive row's time), else from the archive itself, as before the copy existed. `fromWindow`
 * says which, so the caller knows whether a copy must be written.
 */
async function storedWindow(db: Db, since: Date, newestArchive: Date | undefined): Promise<{ batches: StoredBatch[]; fromWindow: boolean }> {
  if (newestArchive) {
    const w = await latest<BaseballWindowSnapshot>(db, BASEBALL_SLACK_WINDOW_KIND);
    const p = w?.payload;
    if (p && Array.isArray(p.batches) && Date.parse(p.through) === newestArchive.getTime()) {
      const batches = p.batches.filter((b) => b && Array.isArray(b.messages) && Array.isArray(b.pins) && Date.parse(b.fetchedAt) >= since.getTime());
      return { batches, fromWindow: true };
    }
  }
  return { batches: await stored(db, since), fromWindow: false };
}

export interface ReadBaseballSlackDeps {
  now: Date;
  client: SlackReader;
  notify: (p: BaseballPush) => Promise<void>;
  config?: BaseballSlackConfig;
  backfillDays?: number;
  /**
   * Gwinnett's trade talks (lib/baseball-trades.ts `trackBaseballTalks`): given every stored message, it pushes the
   * answers to Kyle's pitches itself and names the posts it covers, which this read's own DM push then leaves alone.
   * A failure is noted and the read's pushes go on as before.
   */
  talks?: (input: { messages: readonly SlackMessage[]; me?: string }) => Promise<{ handled: ReadonlySet<string>; note?: string }>;
}

export interface ReadBaseballSlackResult {
  note: string;
  fresh: number;
  backfill: boolean;
  pushed: string[];
  digest?: BaseballSlackDigest;
}

/** One hourly read of the baseball workspace (see the module's header). Throws on a refused token or a wrong one. */
export async function readBaseballSlack(db: Db, deps: ReadBaseballSlackDeps): Promise<ReadBaseballSlackResult> {
  const config = deps.config ?? baseballSlackConfig();
  // Whose token, first: a token for any other workspace (the Hawks' above all) is refused before anything is read.
  const identity = deps.client.whoami ? await deps.client.whoami() : undefined;
  if (identity && ((config.notWorkspaces ?? []).includes(identity.teamId) || (config.workspace && config.workspace !== identity.teamId))) throw new WrongWorkspaceError(identity.teamId, identity.team);

  const prev = await latest<BaseballMessagesSnapshot>(db, BASEBALL_SLACK_MESSAGES_KIND);
  const backfill = !prev;
  const afterDay = prev ? dayBefore(prev.payload.newest ?? prev.payload.readAt, 2) : pacificDay(new Date(deps.now.getTime() - (deps.backfillDays ?? BASEBALL_BACKFILL_DAYS) * 86_400_000));
  const read = await deps.client.searchSince(afterDay);
  const [conversations, users] = await Promise.all([deps.client.conversations(), deps.client.users()]);

  // The pins once a Pacific day (they rarely change): one `pins.list` per live channel.
  const today = pacificDay(deps.now);
  const pinsToday = !prev || pacificDay(prev.fetchedAt) !== today;
  let pins: SlackMessage[] | undefined;
  let pinNote = "";
  if (pinsToday && deps.client.pins) {
    pins = [];
    let missed = 0;
    for (const c of conversations.filter((x) => (x.kind === "channel" || x.kind === "private") && !x.archived)) {
      try {
        pins.push(...(await deps.client.pins(c.id)));
      } catch (e) {
        if (e instanceof SlackAuthError && e.code !== "missing_scope") throw e;
        if (e instanceof SlackAuthError) {
          pinNote = `; pins not read (${e.message})`;
          break;
        }
        missed += 1; // one channel's refusal (not in it, gone) leaves the others' pins
      }
    }
    if (missed) pinNote += `; pins of ${missed} channel${missed === 1 ? "" : "s"} not read`;
  }

  const windowStart = new Date(deps.now.getTime() - BASEBALL_DIGEST_DAYS * 86_400_000);
  const { batches: history, fromWindow } = await storedWindow(db, windowStart, prev?.fetchedAt);
  const seen = new Set(history.flatMap((h) => h.messages).map((m) => m.id));
  const fresh = read.messages.filter((m) => !seen.has(m.id));
  // Edits (audit BUG-015, as the Hawks' read): a stored id whose text changed is stored again, marked, and its post is
  // pushed again as "edited". The newest stored copy is compared (`history` is newest first) and wins below.
  const storedText = new Map<string, string>();
  for (const h of history) for (const m of h.messages) if (!storedText.has(m.id)) storedText.set(m.id, m.text);
  const sameText = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();
  const edited: SlackMessage[] = backfill ? [] : read.messages.filter((m) => seen.has(m.id) && storedText.has(m.id) && !sameText(storedText.get(m.id)!, m.text)).map((m) => ({ ...m, editedAt: deps.now.toISOString() }));
  const editedIds = new Set(edited.map((m) => m.id));
  const newestSeen = read.messages.reduce<string | undefined>((a, m) => (!a || m.at > a ? m.at : a), prev?.payload.newest);
  if (fresh.length || edited.length || backfill || pins) {
    const directory = directoryHash(conversations, users);
    const payload: BaseballMessagesSnapshot = {
      since: afterDay,
      readAt: deps.now.toISOString(),
      count: fresh.length,
      ...(newestSeen ? { newest: newestSeen } : {}),
      messages: [...fresh, ...edited],
      ...(edited.length ? { edited: edited.length } : {}),
      ...(prev?.payload.directory === directory ? {} : { conversations, users }),
      directory,
      ...(identity ? { identity } : {}),
      ...(pins ? { pins } : {}),
      ...(backfill ? { backfill: true } : {}),
    };
    await saveSnapshot(db, { source: "slack", kind: BASEBALL_SLACK_MESSAGES_KIND, periodKey: today, fetchedAt: deps.now, payload });
    // The rolling copy follows the archive: the batches still in the window and this one, level with the row above.
    // A copy that cannot be written is only logged: the next read finds it behind the archive and reads the archive.
    const batch: StoredBatch = { fetchedAt: deps.now.toISOString(), messages: [...fresh, ...edited], pins: pins ?? [] };
    await saveSnapshot(db, { source: "worker", kind: BASEBALL_SLACK_WINDOW_KIND, periodKey: today, fetchedAt: deps.now, payload: { through: deps.now.toISOString(), batches: [batch, ...history] } satisfies BaseballWindowSnapshot }).catch((e) => console.warn(`baseball Slack: the rolling copy was not stored (${(e as Error).message})`));
  } else if (!fromWindow && prev) {
    // A quiet read that had to read the archive (no copy yet, or one behind it): write the copy for the next hour.
    await saveSnapshot(db, { source: "worker", kind: BASEBALL_SLACK_WINDOW_KIND, periodKey: today, fetchedAt: deps.now, payload: { through: prev.fetchedAt.toISOString(), batches: history } satisfies BaseballWindowSnapshot }).catch((e) => console.warn(`baseball Slack: the rolling copy was not stored (${(e as Error).message})`));
  }

  // A good read closes the refused-token exception.
  const open = await db.select({ id: exceptions.id }).from(exceptions).where(and(isNull(exceptions.leagueId), eq(exceptions.kind, BASEBALL_SLACK_EXCEPTION), eq(exceptions.status, "open")));
  for (const o of open) await resolveException(db, o.id, "the baseball Slack read worked again");

  // One copy of each message, the newest: an edit's new words first (audit BUG-015).
  const once = new Set<string>();
  const allMessages = [...edited, ...history.flatMap((h) => h.messages), ...fresh].filter((m) => (once.has(m.id) ? false : (once.add(m.id), true)));
  const latestPins = pins ?? history.find((h) => h.pins.length)?.pins ?? [];
  const digest = digestBaseballSlack({
    now: deps.now,
    messages: allMessages,
    conversations,
    users,
    config,
    ...(identity ? { me: identity.userId, workspace: { id: identity.teamId, ...(identity.team ? { name: identity.team } : {}), ...(identity.url ? { url: identity.url } : {}) } } : {}),
    pins: latestPins,
  });
  const prevDigest = await latest<BaseballSlackDigest>(db, BASEBALL_SLACK_DIGEST_KIND);
  if (fresh.length || backfill || pins || !prevDigest || pacificDay(prevDigest.fetchedAt) !== today) {
    await saveSnapshot(db, { source: "slack", kind: BASEBALL_SLACK_DIGEST_KIND, periodKey: today, fetchedAt: deps.now, payload: digest });
  }

  // The trade talks first: their answers are pushed as such, so the DM push below skips those posts.
  let handled: ReadonlySet<string> = new Set();
  let talkNote = "";
  if (deps.talks) {
    try {
      const t = await deps.talks({ messages: allMessages, ...(identity ? { me: identity.userId } : {}) });
      handled = t.handled;
      if (t.note) talkNote = `; trade talks: ${t.note}`;
    } catch (e) {
      talkNote = `; trade talks not read (${(e as Error).message.slice(0, 160)})`;
    }
  }

  // The pushes: the first read's summary, then each new post once (a failed push is tried at the next read, for a day).
  const sent = await latest<BaseballPushedSnapshot>(db, BASEBALL_SLACK_PUSHED_KIND);
  // An edited post is owed its push again, once per edit (audit BUG-015).
  const done = new Set((sent?.payload.ids ?? []).filter((id) => !editedIds.has(id)));
  const pushed: string[] = [];
  let pushNote = "";
  if (backfill) {
    try {
      await deps.notify(firstReadPush(digest, afterDay));
      pushNote = "; the first read's summary pushed";
    } catch (e) {
      pushNote = `; the first read's summary not pushed (${(e as Error).message})`;
    }
    // Everything the backfill read counts as told: from here on only new posts push.
    for (const p of digest.posts) done.add(p.id);
  } else if (read.truncated) {
    pushNote = "; Slack's page cap cut the read, so no pushes this hour";
  } else {
    const owed = digest.posts.filter((p) => pushable(p) && !done.has(p.id) && !handled.has(p.id) && (editedIds.has(p.id) || deps.now.getTime() - Date.parse(p.at) <= BASEBALL_PUSH_MAX_AGE_MS));
    for (const push of baseballPushes(owed, MAX_BASEBALL_PUSHES)) {
      try {
        await deps.notify(push.postId && editedIds.has(push.postId) ? { ...push, title: `Edited: ${push.title}`, body: `${EDITED_LINE}\n\n${push.body}` } : push);
        if (push.postId) {
          done.add(push.postId);
          pushed.push(push.postId);
        }
      } catch (e) {
        pushNote = `; a push failed (${(e as Error).message}), tried again next read`;
      }
    }
    const waiting = owed.length - pushed.length;
    if (waiting > 0 && !pushNote) pushNote = `; ${waiting} more wait for the next read`;
  }
  if (backfill || pushed.length) {
    // Only the ids still in the digest's window are kept (the list never grows past it).
    const live = new Set(digest.posts.map((p) => p.id));
    await saveSnapshot(db, { source: "worker", kind: BASEBALL_SLACK_PUSHED_KIND, periodKey: today, fetchedAt: deps.now, payload: { ids: [...done].filter((id) => live.has(id)) } satisfies BaseballPushedSnapshot });
  }

  const note = `${backfill ? `first read from ${afterDay}: ` : ""}${read.messages.length} messages read (${read.pages} page${read.pages === 1 ? "" : "s"}), ${fresh.length} new; ${digest.posts.filter(pushable).length} worth a look in ${BASEBALL_DIGEST_DAYS} days${pins ? `; ${pins.length} pinned` : ""}${pinNote}${pushed.length ? `; ${pushed.length} pushed` : ""}${pushNote}${talkNote}`;
  return { note, fresh: fresh.length, backfill, pushed, digest };
}

/** No token set yet: the read waits quietly (no push, no exception) until Kyle adds it. */
export class MissingBaseballTokenError extends Error {
  constructor() {
    super("SLACK_BASEBALL_USER_TOKEN is not set (docs/SETUP.md §16)");
    this.name = "MissingBaseballTokenError";
  }
}

/**
 * A failed read: a refused or wrong token is one non-blocking exception and one push (the next good read closes it);
 * anything else is logged and the hour skipped. Never touches the Hawks' read.
 */
export async function baseballSlackFailed(db: Db, error: unknown, deps: { notify: (title: string, body: string) => Promise<void> }): Promise<{ kind: "auth" | "missing" | "other"; message: string; raised: boolean }> {
  const message = (error as Error).message ?? String(error);
  if (error instanceof MissingBaseballTokenError) return { kind: "missing", message, raised: false };
  const auth = error instanceof SlackAuthError || error instanceof WrongWorkspaceError;
  if (!auth) return { kind: "other", message, raised: false };
  const r = await raiseException(db, { kind: BASEBALL_SLACK_EXCEPTION, message: `The baseball Slack read stopped: ${message}`, blocks: false });
  if (r.created) await deps.notify("Baseball Slack: the read stopped", `${message}\nThe Hawks' Slack read and everything else go on. Make a new token for the "Baseball league reader" app and put it in SLACK_BASEBALL_USER_TOKEN on Trigger.dev (docs/SETUP.md §16).`).catch(() => undefined);
  return { kind: "auth", message, raised: r.created };
}
