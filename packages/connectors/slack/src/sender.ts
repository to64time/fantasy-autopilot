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
 * A post Slack never answered (a timeout, a dropped connection, a 5xx) may have been delivered (audit B-08): the DM's
 * newest messages are read once for the text; found, it is the confirmation; not found or unreadable, the result says
 * `uncertain`, never "nothing sent", and nothing is sent again.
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
  /** Slack never answered the post and the re-read did not show it: it may or may not have gone out (audit B-08). */
  uncertain?: boolean;
  note?: string;
}

/**
 * Slack gave no answer to a call (the time limit passed, the connection dropped, a 5xx, an answer that is not JSON):
 * unlike `ok: false`, the call may have been carried out.
 */
export class SlackNoAnswerError extends SlackApiError {
  constructor(method: string, code: string) {
    super(method, code);
    this.name = "SlackNoAnswerError";
  }
}

/**
 * Whether a call that failed may be tried again on a later pass because Slack carried out nothing for certain to be
 * lost (audit Dec 22 2026, R-22): it gave no answer, or it said to slow down (`ratelimited`, HTTP 429). Only for a call
 * that posts nothing (opening a DM); a post's no-answer is never retried (hard rule 4).
 */
export function retryableSlackError(e: unknown): boolean {
  if (e instanceof SlackNoAnswerError) return true;
  return e instanceof SlackApiError && (e.code === "ratelimited" || e.code === "HTTP 429");
}

/**
 * A message's text as plain words, the same for what was sent and what Slack hands back (audit B-09): Slack stores `&`,
 * `<` and `>` as entities, wraps a URL in angle brackets (`<url>`, `<url|label>`), writes a mention as `<@U…>` and
 * returns a Unicode emoji as its `:shortcode:`. Links become their label (else the URL), mentions their id or name,
 * emoji in either form are left out, and runs of spaces are one.
 */
export function slackPlainText(text: string): string {
  return text
    .replace(/<([@#!])([^|>]*)(?:\|([^>]*))?>/g, (_m, sigil: string, id: string, label?: string) => `${sigil}${label || id}`)
    .replace(/<((?:https?|mailto|tel):[^|>\s]*)(?:\|([^>]*))?>/gi, (_m, url: string, label?: string) => label || url)
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/:[a-z0-9_+'-]+:/gi, "")
    .replace(/[\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}\u{FE0F}\u{200D}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Whether a message read back from Slack is the text that was sent. */
export function sameSlackText(sent: string, read: string): boolean {
  return sent.trim() === read.trim() || slackPlainText(sent) === slackPlainText(read);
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
    let res: Response;
    try {
      res = await this.fetchFn(`https://slack.com/api/${method}`, {
        method: "POST",
        headers: { authorization: `Bearer ${this.token}`, "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
        body: new URLSearchParams(params).toString(),
        signal: AbortSignal.timeout(SLACK_TIMEOUT_MS),
      });
    } catch (e) {
      // No answer at all: the request may have reached Slack.
      throw new SlackNoAnswerError(method, `no answer (${(e as Error).name === "TimeoutError" ? `${SLACK_TIMEOUT_MS / 1000} s passed` : (e as Error).message})`);
    }
    // A 4xx (429 among them) is Slack turning the call down; a 5xx says nothing about whether it was carried out.
    if (!res.ok) throw res.status >= 500 ? new SlackNoAnswerError(method, `HTTP ${res.status}`) : new SlackApiError(method, `HTTP ${res.status}`);
    let data: Json;
    try {
      data = (await res.json()) as Json;
    } catch {
      throw new SlackNoAnswerError(method, "an answer that is not JSON");
    }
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
   * The DM conversation for `to` (audit Dec 22 2026, R-22): a DM id as it is; an owner's user id opened with
   * `conversations.open`, which posts nothing, so the caller opens it before it claims the send and, when Slack gives no
   * answer or says to slow down (`retryableSlackError`), leaves the move for the next pass.
   */
  async openDm(to: string): Promise<string> {
    if (SLACK_DM_ID.test(to)) return to;
    if (!SLACK_USER_ID.test(to)) throw new Error(`openDm: "${to}" is neither a DM nor a Slack user id`);
    const opened = await this.call("conversations.open", { users: to });
    const id = typeof (opened.channel as Json | undefined)?.id === "string" ? ((opened.channel as Json).id as string) : undefined;
    if (!id || !SLACK_DM_ID.test(id)) throw new SlackApiError("conversations.open", "no DM id");
    return id;
  }

  /**
   * Send one DM to one owner and re-read it: `to` is Kyle's DM conversation with him (D…) or the owner's user id (U…),
   * never a channel. Throws only when nothing was sent: Slack refused the post (`ok: false`, a 4xx) or the DM could not
   * be opened. A post Slack never answered comes back `uncertain` unless the DM's re-read shows it (audit B-08).
   */
  async sendDm(to: string, text: string): Promise<SentDm> {
    if (!SLACK_USER_ID.test(to) && !SLACK_DM_ID.test(to)) throw new Error(`sendDm: "${to}" is neither a DM nor a Slack user id`);
    const body = text.trim();
    if (!body) throw new Error("sendDm: an empty message");
    if (body.length > MAX_PITCH_CHARS) throw new Error(`sendDm: ${body.length} characters, over ${MAX_PITCH_CHARS}`);
    const channel = await this.openDm(to);
    const startedAt = Date.now();
    let posted: Json;
    try {
      posted = await this.call("chat.postMessage", { channel, text: body, unfurl_links: "false", unfurl_media: "false" });
    } catch (e) {
      if (!(e instanceof SlackNoAnswerError)) throw e;
      return this.afterNoAnswer(channel, body, startedAt, e);
    }
    const ts = typeof posted.ts === "string" ? posted.ts : undefined;
    if (!ts) return { channel, ts: "", verified: false, note: "Slack accepted the post without a ts" };
    try {
      const h = await this.call("conversations.history", { channel, latest: ts, oldest: ts, inclusive: "true", limit: "1" });
      const m = Array.isArray(h.messages) ? (h.messages as Json[])[0] : undefined;
      // The ts in this DM is the main evidence; the text is compared with Slack's escaping undone (audit B-09).
      const ok = !!m && m.ts === ts && typeof m.text === "string" && sameSlackText(body, m.text);
      return { channel, ts, verified: ok, ...(ok ? {} : { note: m ? "the re-read text differs from what was sent" : "not found on the re-read" }) };
    } catch (e) {
      return { channel, ts, verified: false, note: `re-read failed: ${(e as Error).message}` };
    }
  }

  /**
   * Slack never answered the post: read the DM's messages since just before the send, once, for the same text. Found:
   * that message is the send, confirmed from Slack. Not found, or the read fails too: `uncertain` (the post can still
   * land after a timeout), for the caller to tell Kyle "may have been sent, check the DM". Never a second post.
   */
  private async afterNoAnswer(channel: string, body: string, startedAt: number, cause: SlackNoAnswerError): Promise<SentDm> {
    const why = `Slack did not answer the post (${cause.code})`;
    try {
      // A minute of slack for a clock that differs from Slack's; an older message with the same words is not this send.
      const h = await this.call("conversations.history", { channel, oldest: ((startedAt - 60_000) / 1000).toFixed(6), limit: "20" });
      const found = (Array.isArray(h.messages) ? (h.messages as Json[]) : []).find((m) => typeof m.ts === "string" && typeof m.text === "string" && sameSlackText(body, m.text));
      if (found) return { channel, ts: found.ts as string, verified: true, note: `${why}; the DM's re-read shows it` };
      return { channel, ts: "", verified: false, uncertain: true, note: `${why} and the DM does not show it yet` };
    } catch (e) {
      return { channel, ts: "", verified: false, uncertain: true, note: `${why} and the DM could not be re-read (${(e as Error).message})` };
    }
  }
}
