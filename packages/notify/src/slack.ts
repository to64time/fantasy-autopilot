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

/** One DM; Slack not answering in `timeoutMs` (10 seconds) fails this channel (audit BUG-207). */
export async function postSlackMessage(botToken: string, channel: string, text: string, blocks: unknown[], fetchFn: typeof fetch = fetch, timeoutMs: number = PUSH_TIMEOUT_MS): Promise<void> {
  const res = await fetchFn("https://slack.com/api/chat.postMessage", {
    method: "POST",
    headers: { authorization: `Bearer ${botToken}`, "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify({ channel, text, blocks }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = (await res.json()) as { ok: boolean; error?: string };
  if (!data.ok) throw new Error(`Slack: ${data.error ?? res.status}`);
}
