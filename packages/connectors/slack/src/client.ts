/**
 * Slack's Web API with a **user token** (`xoxp-`, Kyle's own, read scopes only; docs/SETUP.md §11). Three methods:
 * - `search.messages` with `after:<day>`, sorted by time newest first, paged by 100: every message Kyle can see since
 *   that day, in every channel and chat (past the page cap, the newest ones, flagged `truncated`). It is the one read
 *   used for messages, because Slack's May 2025 limits make `conversations.history` (1 call a minute, 15 messages)
 *   unusable for 20 channels a night, and search covers DMs too (Kyle, Oct 28 2026: "all channels and chats with other
 *   team owners").
 * - `conversations.list` (public, private, group chats, DMs) to name each conversation and say what kind it is.
 * - `users.list` to name each poster (the owners' display names carry their team: "Portland Trailblazers").
 * An `invalid_auth` / `token_revoked` / `missing_scope` answer is a `SlackAuthError` (the job raises a non-blocking
 * exception and a push, like a stale FODS cookie); a 429 waits Slack's `Retry-After` once per call, then gives up.
 */

export type SlackConversationKind = "channel" | "private" | "group-dm" | "dm";

export interface SlackConversation {
  id: string;
  /** A channel's name; a DM has none (its `userId` says who). */
  name?: string;
  kind: SlackConversationKind;
  /** For a DM: the other person. */
  userId?: string;
  archived?: boolean;
  /** A channel's topic and purpose as its members set them (a league's rules link often sits there). */
  topic?: string;
  purpose?: string;
}

export interface SlackUser {
  id: string;
  /** The handle (`name`). */
  handle: string;
  /** The display name when set, else the real name, else the handle. */
  displayName: string;
  realName?: string;
  isBot: boolean;
  deleted: boolean;
  /** The workspace's admins and owners (a league's commissioner usually made the workspace). */
  isAdmin?: boolean;
  isOwner?: boolean;
}

/** Whose token it is (`auth.test`): the user, the workspace and its address. */
export interface SlackIdentity {
  userId: string;
  user?: string;
  teamId: string;
  team?: string;
  url?: string;
}

export interface SlackMessage {
  /** `<channel id>:<ts>`: one per message, the key the worker de-duplicates on. */
  id: string;
  channelId: string;
  /** Slack's channel name in the search answer (a DM shows its id). */
  channelName?: string;
  userId?: string;
  /** The poster's handle as search gives it. */
  userName?: string;
  /** Slack's ts ("1761658269.123456"). */
  ts: string;
  /** The same instant as ISO. */
  at: string;
  text: string;
  permalink?: string;
  /** The thread's root ts when this is a reply (read off the permalink). */
  threadTs?: string;
  /**
   * Set by the worker, never by Slack's answer: when a read found this message's text changed since it was stored (an
   * edit keeps its ts; the Dec 27 2026 audit, BUG-015). The stored copy with it is the newer text.
   */
  editedAt?: string;
}

export class SlackAuthError extends Error {
  constructor(public readonly code: string) {
    super(`Slack refused the token: ${code}`);
    this.name = "SlackAuthError";
  }
}

export class SlackApiError extends Error {
  constructor(
    public readonly method: string,
    public readonly code: string,
  ) {
    super(`Slack ${method}: ${code}`);
    this.name = "SlackApiError";
  }
}

export const AUTH_ERRORS = new Set(["invalid_auth", "not_authed", "token_revoked", "token_expired", "account_inactive", "missing_scope", "no_permission"]);

/** One `searchSince` read. */
export interface SlackSearchResult {
  /** The messages read, oldest first. */
  messages: SlackMessage[];
  /** Pages read. */
  pages: number;
  /** Pages Slack says the search has (at least `pages`). */
  totalPages: number;
  /** Matches Slack says the search has, when it says. */
  total?: number;
  /**
   * True when the page cap stopped the read before Slack's last page. The pages run newest first, so what is left out
   * is always the oldest messages, never the newest (audit BUG-045).
   */
  truncated: boolean;
}

export interface SlackReader {
  /**
   * The messages since the start of `afterDay` (YYYY-MM-DD, Slack's `after:` is exclusive of that day), oldest first;
   * past the page cap the newest ones, with `truncated` set.
   */
  searchSince(afterDay: string): Promise<SlackSearchResult>;
  conversations(): Promise<SlackConversation[]>;
  users(): Promise<SlackUser[]>;
  /** Whose token it is (`auth.test`, no scope needed); a reader that cannot say leaves it out. */
  whoami?(): Promise<SlackIdentity>;
  /** The messages pinned in a channel (`pins.list`, scope `pins:read`); a reader without it leaves it out. */
  pins?(channelId: string): Promise<SlackMessage[]>;
}

type Json = Record<string, unknown>;
const str = (o: Json | undefined, k: string): string | undefined => (typeof o?.[k] === "string" ? (o[k] as string) : undefined);

export const tsToIso = (ts: string): string => new Date(Math.round(Number(ts) * 1000)).toISOString();

/** The thread root from a reply's permalink (`...?thread_ts=1761.123&cid=C...`). */
export function threadTsOf(permalink: string | undefined): string | undefined {
  const m = permalink?.match(/[?&]thread_ts=(\d+\.\d+)/);
  return m?.[1];
}

/** One search match as a `SlackMessage`; undefined for anything that is not a message with a channel and a ts. */
export function matchToMessage(m: Json): SlackMessage | undefined {
  const channel = m.channel as Json | undefined;
  const channelId = str(channel, "id");
  const ts = str(m, "ts");
  if (!channelId || !ts) return undefined;
  const permalink = str(m, "permalink");
  const threadTs = threadTsOf(permalink);
  const userId = str(m, "user");
  const userName = str(m, "username");
  const channelName = str(channel, "name");
  return {
    id: `${channelId}:${ts}`,
    channelId,
    ...(channelName ? { channelName } : {}),
    ...(userId ? { userId } : {}),
    ...(userName ? { userName } : {}),
    ts,
    at: tsToIso(ts),
    text: str(m, "text") ?? "",
    ...(permalink ? { permalink } : {}),
    ...(threadTs && threadTs !== ts ? { threadTs } : {}),
  };
}

export function conversationKind(c: Json): SlackConversationKind {
  if (c.is_im === true) return "dm";
  if (c.is_mpim === true) return "group-dm";
  if (c.is_private === true || (typeof c.id === "string" && c.id.startsWith("G"))) return "private";
  return "channel";
}

export interface SlackUserClientOptions {
  fetchFn?: typeof fetch;
  /** Wait between pages / on a 429 (tests pass a no-op). */
  sleep?: (ms: number) => Promise<void>;
  /** Pages of 100 at most per search (default 30: 3,000 messages; past that the oldest are left out, `truncated`). */
  maxPages?: number;
}

/** One Slack API call's time limit. */
export const SLACK_TIMEOUT_MS = 20_000;

export class SlackUserClient implements SlackReader {
  private readonly fetchFn: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly maxPages: number;
  /** Every call made, for tests and logs (method and the query parameters, never the token). */
  readonly calls: Array<{ method: string; params: Record<string, string> }> = [];

  constructor(
    private readonly token: string,
    opts: SlackUserClientOptions = {},
  ) {
    this.fetchFn = opts.fetchFn ?? fetch;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.maxPages = opts.maxPages ?? 30;
  }

  private async call(method: string, params: Record<string, string>, retried = false): Promise<Json> {
    this.calls.push({ method, params });
    const url = `https://slack.com/api/${method}?${new URLSearchParams(params).toString()}`;
    // A hung connection would hold the hourly read to the job's whole time limit (audit, Dec 1 2026).
    const res = await this.fetchFn(url, { method: "GET", headers: { authorization: `Bearer ${this.token}` }, signal: AbortSignal.timeout(SLACK_TIMEOUT_MS) });
    if (res.status === 429 && !retried) {
      // Seconds, 1 to 60; a header that is no number of seconds (an HTTP date, blank) waits 5 s, not NaN = at once (audit BUG-210).
      const header = res.headers.get("retry-after")?.trim();
      const seconds = header ? Number(header) : Number.NaN;
      const wait = Number.isFinite(seconds) ? Math.min(60, Math.max(1, seconds)) : 5;
      await this.sleep(wait * 1000);
      return this.call(method, params, true);
    }
    if (!res.ok) throw new SlackApiError(method, `HTTP ${res.status}`);
    const data = (await res.json()) as Json;
    if (data.ok !== true) {
      const code = str(data, "error") ?? "unknown";
      if (AUTH_ERRORS.has(code)) throw new SlackAuthError(code);
      throw new SlackApiError(method, code);
    }
    return data;
  }

  async searchSince(afterDay: string): Promise<SlackSearchResult> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(afterDay)) throw new Error(`searchSince: a day (YYYY-MM-DD) is needed, got ${afterDay}`);
    const out: SlackMessage[] = [];
    const seen = new Set<string>();
    let page = 1;
    let pages = 1;
    let totalPages = 1;
    let total: number | undefined;
    let endedEmpty = false;
    for (;;) {
      // Newest first (audit BUG-045): oldest first, a backfill past the page cap silently lost the newest messages, and
      // the next hourly read then took them for new posts and pushed about them. Now a cap leaves out only the oldest,
      // and says so. A post arriving mid-read pushes the rest down a place: it shows up twice (de-duplicated), not never.
      const data = await this.call("search.messages", { query: `after:${afterDay}`, sort: "timestamp", sort_dir: "desc", count: "100", page: String(page) });
      const messages = (data.messages ?? {}) as Json;
      const matches = Array.isArray(messages.matches) ? (messages.matches as Json[]) : [];
      for (const m of matches) {
        const msg = matchToMessage(m);
        if (msg && !seen.has(msg.id)) {
          seen.add(msg.id);
          out.push(msg);
        }
      }
      const paging = (messages.paging ?? messages.pagination ?? {}) as Json;
      totalPages = Math.max(page, typeof paging.pages === "number" ? paging.pages : typeof paging.page_count === "number" ? paging.page_count : 1);
      const count = typeof paging.total === "number" ? paging.total : typeof messages.total === "number" ? messages.total : undefined;
      if (count !== undefined) total = count;
      pages = Math.min(totalPages, this.maxPages);
      endedEmpty = matches.length === 0;
      if (page >= pages || endedEmpty) break;
      page++;
      // Tier 2 (20 a minute): three seconds between pages keeps a 30-page backfill under the limit.
      await this.sleep(3000);
    }
    out.sort((a, b) => Number(a.ts) - Number(b.ts));
    // Stopped by the cap with pages left (an empty page means Slack had no more, whatever its count said).
    const truncated = !endedEmpty && page < totalPages;
    return { messages: out, pages: page, totalPages, ...(total !== undefined ? { total } : {}), truncated };
  }

  private async paged(method: string, params: Record<string, string>, key: string): Promise<Json[]> {
    const items: Json[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 20; i++) {
      const data = await this.call(method, { ...params, limit: "200", ...(cursor ? { cursor } : {}) });
      const list = Array.isArray(data[key]) ? (data[key] as Json[]) : [];
      items.push(...list);
      cursor = str((data.response_metadata ?? {}) as Json, "next_cursor") || undefined;
      if (!cursor) break;
    }
    return items;
  }

  async conversations(): Promise<SlackConversation[]> {
    const list = await this.paged("conversations.list", { types: "public_channel,private_channel,mpim,im", exclude_archived: "false" }, "channels");
    return list
      .map((c): SlackConversation | undefined => {
        const id = str(c, "id");
        if (!id) return undefined;
        const name = str(c, "name");
        const user = str(c, "user");
        const topic = str((c.topic ?? {}) as Json, "value")?.trim();
        const purpose = str((c.purpose ?? {}) as Json, "value")?.trim();
        return { id, ...(name ? { name } : {}), kind: conversationKind(c), ...(user ? { userId: user } : {}), ...(c.is_archived === true ? { archived: true } : {}), ...(topic ? { topic } : {}), ...(purpose ? { purpose } : {}) };
      })
      .filter((c): c is SlackConversation => !!c);
  }

  async users(): Promise<SlackUser[]> {
    const list = await this.paged("users.list", {}, "members");
    return list
      .map((u): SlackUser | undefined => {
        const id = str(u, "id");
        const handle = str(u, "name");
        if (!id || !handle) return undefined;
        const profile = (u.profile ?? {}) as Json;
        const realName = str(u, "real_name") ?? str(profile, "real_name");
        const display = str(profile, "display_name") || realName || handle;
        return {
          id,
          handle,
          displayName: display,
          ...(realName ? { realName } : {}),
          isBot: u.is_bot === true || handle === "slackbot",
          deleted: u.deleted === true,
          ...(u.is_admin === true ? { isAdmin: true } : {}),
          ...(u.is_owner === true || u.is_primary_owner === true ? { isOwner: true } : {}),
        };
      })
      .filter((u): u is SlackUser => !!u);
  }

  async pins(channelId: string): Promise<SlackMessage[]> {
    const data = await this.call("pins.list", { channel: channelId });
    const items = Array.isArray(data.items) ? (data.items as Json[]) : [];
    return items
      .map((it) => {
        const m = (it.message ?? undefined) as Json | undefined;
        if (!m) return undefined;
        return matchToMessage({ ...m, channel: { id: str(it, "channel") ?? channelId } });
      })
      .filter((m): m is SlackMessage => !!m);
  }

  async whoami(): Promise<SlackIdentity> {
    const data = await this.call("auth.test", {});
    const userId = str(data, "user_id");
    const teamId = str(data, "team_id");
    if (!userId || !teamId) throw new SlackApiError("auth.test", "no user or team in the answer");
    const user = str(data, "user");
    const team = str(data, "team");
    const url = str(data, "url");
    return { userId, teamId, ...(user ? { user } : {}), ...(team ? { team } : {}), ...(url ? { url } : {}) };
  }
}

/** A reader from recorded answers (tests, and the worker's dry runs). */
export class RecordedSlack implements SlackReader {
  readonly searches: string[] = [];
  constructor(
    private readonly data: { messages: SlackMessage[]; conversations?: SlackConversation[]; users?: SlackUser[]; identity?: SlackIdentity; pins?: Record<string, SlackMessage[]>; fail?: Error },
  ) {}
  async pins(channelId: string): Promise<SlackMessage[]> {
    if (this.data.fail) throw this.data.fail;
    return this.data.pins?.[channelId] ?? [];
  }
  async whoami(): Promise<SlackIdentity> {
    if (this.data.fail) throw this.data.fail;
    if (!this.data.identity) throw new SlackApiError("auth.test", "no identity recorded");
    return this.data.identity;
  }
  async searchSince(afterDay: string): Promise<SlackSearchResult> {
    this.searches.push(afterDay);
    if (this.data.fail) throw this.data.fail;
    const from = Date.parse(`${afterDay}T00:00:00Z`) + 86_400_000;
    const messages = this.data.messages.filter((m) => Date.parse(m.at) >= from).sort((a, b) => Number(a.ts) - Number(b.ts));
    return { messages, pages: 1, totalPages: 1, total: messages.length, truncated: false };
  }
  async conversations() {
    return this.data.conversations ?? [];
  }
  async users() {
    return this.data.users ?? [];
  }
}
