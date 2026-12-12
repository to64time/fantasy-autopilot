/**
 * The one way the system writes to the league's Slack (Kyle, Dec 6 2026: "i want you to send them but not say sent using
 * claude"): a direct message to one owner, as Kyle, with a **separate send token** (`SLACK_SEND_TOKEN`, a second small
 * Slack app with the user scopes `chat:write`, `im:write` and `im:history` only; docs/SETUP.md §15). The read token
 * (`SLACK_USER_TOKEN`) stays read-only. Nothing here decides anything: the caller sends only a message Kyle approved (or
 * that his tier allows), carried by a ledger row whose idempotency key makes a second send impossible.
 *
 * Three calls: `conversations.open` (the DM with that owner, when only his user id is known), `chat.postMessage`, then `conversations.history` at the
 * message's ts to re-read it from Slack before anything is called sent (hard rule 3). A post that Slack refused is
 * never retried here; a post whose re-read fails is reported as `unverified`, never sent again blindly (hard rule 4).
 */
import { AUTH_ERRORS, SLACK_TIMEOUT_MS, SlackApiError, SlackAuthError, type SlackIdentity } from "./client";

type Json = Record<string, unknown>;

/** Slack user ids look like U0775H13VJ4 (or W… on Enterprise Grid). */
export const SLACK_USER_ID = /^[UW][A-Z0-9]{6,12}$/;
/** A DM conversation's id (D095YV7KX6U): Kyle's existing chat with that owner. */
export const SLACK_DM_ID = /^D[A-Z0-9]{6,12}$/;
/** The longest pitch we send: Slack takes 40,000 characters, a pitch should take a few lines. */
export const MAX_PITCH_CHARS = 1500;

export interface SentDm {
  channel: string;
  ts: string;
  /** Re-read from Slack at its ts with the same text: the platform's confirmation. */
  verified: boolean;
  note?: string;
}

export interface SlackSenderOptions {
  fetchFn?: typeof fetch;
}

export class SlackSender {
  private readonly fetchFn: typeof fetch;
  /** Every call made (method and the parameters other than the text, never the token). */
  readonly calls: Array<{ method: string; params: Record<string, string> }> = [];

  constructor(
    private readonly token: string,
    opts: SlackSenderOptions = {},
  ) {
    if (!token.startsWith("xoxp-")) throw new Error("SlackSender: a user token (xoxp-) is needed, so the message goes out as Kyle");
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  private async call(method: string, params: Record<string, string>): Promise<Json> {
    const { text: _text, ...logged } = params;
    this.calls.push({ method, params: logged });
    const res = await this.fetchFn(`https://slack.com/api/${method}`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
      body: new URLSearchParams(params).toString(),
      signal: AbortSignal.timeout(SLACK_TIMEOUT_MS),
    });
    if (!res.ok) throw new SlackApiError(method, `HTTP ${res.status}`);
    const data = (await res.json()) as Json;
    if (data.ok !== true) {
      const code = typeof data.error === "string" ? data.error : "unknown";
      if (AUTH_ERRORS.has(code)) throw new SlackAuthError(code);
      throw new SlackApiError(method, code);
    }
    return data;
  }

  /**
   * Whose token it is (`auth.test`, no scope needed): the user and the workspace. The baseball trade agent checks the
   * workspace before every pass (Dec 11 2026), so a token for the wrong league never posts there.
   */
  async whoami(): Promise<SlackIdentity> {
    const data = await this.call("auth.test", {});
    const s = (k: string) => (typeof data[k] === "string" && data[k] ? (data[k] as string) : undefined);
    const userId = s("user_id");
    const teamId = s("team_id");
    if (!userId || !teamId) throw new SlackApiError("auth.test", "no user or team in the answer");
    return { userId, teamId, ...(s("user") ? { user: s("user")! } : {}), ...(s("team") ? { team: s("team")! } : {}), ...(s("url") ? { url: s("url")! } : {}) };
  }

  /**
   * Send one DM to one owner and re-read it: `to` is Kyle's DM conversation with him (D…) or the owner's user id (U…),
   * never a channel. Throws when Slack refuses the post (nothing was sent).
   */
  async sendDm(to: string, text: string): Promise<SentDm> {
    if (!SLACK_USER_ID.test(to) && !SLACK_DM_ID.test(to)) throw new Error(`sendDm: "${to}" is neither a DM nor a Slack user id`);
    const body = text.trim();
    if (!body) throw new Error("sendDm: an empty message");
    if (body.length > MAX_PITCH_CHARS) throw new Error(`sendDm: ${body.length} characters, over ${MAX_PITCH_CHARS}`);
    let channel = to;
    if (SLACK_USER_ID.test(to)) {
      const opened = await this.call("conversations.open", { users: to });
      const id = typeof (opened.channel as Json | undefined)?.id === "string" ? ((opened.channel as Json).id as string) : undefined;
      if (!id || !SLACK_DM_ID.test(id)) throw new SlackApiError("conversations.open", "no DM id");
      channel = id;
    }
    const posted = await this.call("chat.postMessage", { channel, text: body, unfurl_links: "false", unfurl_media: "false" });
    const ts = typeof posted.ts === "string" ? posted.ts : undefined;
    if (!ts) return { channel, ts: "", verified: false, note: "Slack accepted the post without a ts" };
    try {
      const h = await this.call("conversations.history", { channel, latest: ts, oldest: ts, inclusive: "true", limit: "1" });
      const m = Array.isArray(h.messages) ? (h.messages as Json[])[0] : undefined;
      const ok = !!m && m.ts === ts && typeof m.text === "string" && m.text.trim() === body;
      return { channel, ts, verified: ok, ...(ok ? {} : { note: m ? "the re-read text differs from what was sent" : "not found on the re-read" }) };
    } catch (e) {
      return { channel, ts, verified: false, note: `re-read failed: ${(e as Error).message}` };
    }
  }
}
