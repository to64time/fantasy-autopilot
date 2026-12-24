/**
 * Slack DM with Approve / Reject buttons (Block Kit). Clicks come back as interactivity payloads
 * signed with the app's signing secret; `verifySlackSignature` checks them.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { PUSH_TIMEOUT_MS } from "./ntfy";

export interface SlackButton {
  label: string;
  /** Carried back in the interaction payload: we put the signed approval token here. */
  value: string;
  style?: "primary" | "danger";
  /**
   * Slack's own confirm dialog before the click is sent (audit U-09; Kyle's card Dec 24 2026, "Add a second tap"): a
   * move that cannot be taken back asks "Yes, send it" first.
   */
  confirm?: { title: string; text: string; confirm: string; deny: string };
}

/** Slack's section text holds 3,000 characters. */
export const SLACK_BODY_MAX = 2900;
const CUT_NOTE = "\n… (cut here: the rest is on the site)";
/** The body as the block shows it: whole, or cut at a line break with a note saying so (never silently; audit, Dec 1 2026). */
export function clipBody(body: string): string {
  if (body.length <= SLACK_BODY_MAX) return body;
  const room = SLACK_BODY_MAX - CUT_NOTE.length;
  const at = body.lastIndexOf("\n", room);
  return body.slice(0, at > room / 2 ? at : room) + CUT_NOTE;
}

export function slackBlocks(title: string, body: string, buttons: SlackButton[] = []): unknown[] {
  const blocks: unknown[] = [
    { type: "header", text: { type: "plain_text", text: title.slice(0, 150) } },
    { type: "section", text: { type: "mrkdwn", text: "```" + clipBody(body) + "```" } },
  ];
  if (buttons.length) {
    blocks.push({
      type: "actions",
      elements: buttons.map((b, i) => ({
        type: "button",
        text: { type: "plain_text", text: b.label },
        value: b.value,
        action_id: `fa_${i}_${b.label.toLowerCase().replace(/[^a-z]+/g, "_")}`,
        ...(b.style ? { style: b.style } : {}),
        ...(b.confirm
          ? {
              confirm: {
                title: { type: "plain_text", text: b.confirm.title.slice(0, 100) },
                text: { type: "plain_text", text: b.confirm.text.slice(0, 300) },
                confirm: { type: "plain_text", text: b.confirm.confirm.slice(0, 30) },
                deny: { type: "plain_text", text: b.confirm.deny.slice(0, 30) },
                style: "primary",
              },
            }
          : {}),
      })),
    });
  }
  return blocks;
}

/** Slack's request signature: v0=HMAC_SHA256(secret, "v0:" + timestamp + ":" + body), rejected after 5 minutes. */
export function verifySlackSignature(signingSecret: string, timestamp: string, rawBody: string, signature: string, now: Date = new Date()): boolean {
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(now.getTime() / 1000 - ts) > 300) return false;
  const expected = `v0=${createHmac("sha256", signingSecret).update(`v0:${timestamp}:${rawBody}`).digest("hex")}`;
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The longest wait before the one retry of a rate-limited DM; a longer `Retry-After` fails the channel instead. */
export const SLACK_RETRY_MAX_WAIT_MS = 5_000;
/** The wait before the one retry of a DM whose request got no answer at all. */
export const SLACK_NETWORK_RETRY_MS = 1_000;

/**
 * One DM; Slack not answering in `timeoutMs` (10 seconds) fails this channel (audit BUG-207). A rate limit (429, or
 * `ratelimited` in the answer) is tried once more after Slack's `Retry-After`, when the wait and the second try still
 * fit in `timeoutMs` (audit R-21: while the phone app is not signed up Slack is the only channel, and that push was
 * lost). An answer that is not Slack's JSON (a 5xx with an HTML page) fails with its status, not a JSON parse error.
 */
export async function postSlackMessage(
  botToken: string,
  channel: string,
  text: string,
  blocks: unknown[],
  fetchFn: typeof fetch = fetch,
  timeoutMs: number = PUSH_TIMEOUT_MS,
  deps: { sleep?: (ms: number) => Promise<void>; now?: () => number } = {},
): Promise<void> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const started = now();
  for (let attempt = 0; ; attempt++) {
    const left = timeoutMs - (now() - started);
    let res: Response;
    try {
      res = await fetchFn("https://slack.com/api/chat.postMessage", {
        method: "POST",
        headers: { authorization: `Bearer ${botToken}`, "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify({ channel, text, blocks }),
        signal: AbortSignal.timeout(Math.max(1, left)),
      });
    } catch (e) {
      // The request never got an answer (a dropped connection, DNS): one more try after a second, when it still fits
      // (audit R-18). A timeout is not retried: its time is spent, and Slack may be working on the first.
      const timedOut = (e as Error)?.name === "TimeoutError" || (e as Error)?.name === "AbortError";
      if (attempt === 0 && !timedOut && now() - started + SLACK_NETWORK_RETRY_MS < timeoutMs) {
        await sleep(SLACK_NETWORK_RETRY_MS);
        continue;
      }
      throw e;
    }
    let data: { ok?: boolean; error?: string } | undefined;
    try {
      data = (await res.json()) as { ok?: boolean; error?: string };
    } catch {
      data = undefined;
    }
    if (res.ok && data?.ok) return;
    const limited = res.status === 429 || data?.error === "ratelimited";
    if (limited && attempt === 0) {
      const after = Number(res.headers.get("retry-after"));
      const waitMs = Number.isFinite(after) && after > 0 ? Math.ceil(after * 1000) : 1_000;
      if (waitMs <= SLACK_RETRY_MAX_WAIT_MS && now() - started + waitMs < timeoutMs) {
        await sleep(waitMs);
        continue;
      }
    }
    if (data && typeof data.error === "string") throw new Error(`Slack: ${data.error}`);
    throw new Error(res.ok ? "Slack: an answer that was not Slack's JSON" : `Slack: HTTP ${res.status}`);
  }
}
