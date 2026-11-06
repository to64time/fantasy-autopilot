/**
 * One push to every channel that is set up: ntfy always, a Slack DM too when its bot token and channel are set.
 * Each channel is tried on its own, so ntfy refusing (ntfy.sh counts anonymous senders by IP address, and Trigger.dev's
 * servers share theirs) never stops the Slack message. Throws only when no channel delivered.
 */
import { type NtfyMessage, sendNtfy } from "./ntfy";
import { postSlackMessage, slackBlocks } from "./slack";

export type PushChannel = "ntfy" | "slack" | "app";

export interface PushChannels {
  ntfyServer: string;
  /** Set when SLACK_BOT_TOKEN and SLACK_CHANNEL are both set. */
  slack?: { token: string; channel: string };
  /**
   * The app's own web push (docs/NOTIFICATIONS-APP.md step 2), when VAPID keys are set and a phone is signed up: the
   * caller's sender, which throws when no phone took it.
   */
  app?: { send: (m: PushMessage) => Promise<void> };
}

export interface PushMessage {
  ntfy: NtfyMessage;
  /** Composed with buttons by `composeAlert`; absent = the ntfy title and body as plain blocks. */
  slack?: { text: string; blocks: unknown[] };
}

export interface PushOutcome {
  delivered: PushChannel[];
  failed: Array<{ channel: PushChannel; error: string }>;
}

export class PushFailedError extends Error {
  constructor(readonly failed: PushOutcome["failed"]) {
    super(failed.map((f) => `${f.channel}: ${f.error}`).join("; "));
    this.name = "PushFailedError";
  }
}

export async function sendPush(channels: PushChannels, m: PushMessage, fetchFn: typeof fetch = fetch): Promise<PushOutcome> {
  const out: PushOutcome = { delivered: [], failed: [] };
  const attempt = async (channel: PushChannel, send: () => Promise<void>) => {
    try {
      await send();
      out.delivered.push(channel);
    } catch (e) {
      out.failed.push({ channel, error: (e as Error).message });
    }
  };
  await attempt("ntfy", () => sendNtfy(channels.ntfyServer, m.ntfy, fetchFn));
  const s = channels.slack;
  if (s) {
    const slack = m.slack ?? { text: `${m.ntfy.title}\n${m.ntfy.body}`, blocks: slackBlocks(m.ntfy.title, m.ntfy.body) };
    await attempt("slack", () => postSlackMessage(s.token, s.channel, slack.text, slack.blocks, fetchFn));
  }
  const app = channels.app;
  if (app) await attempt("app", () => app.send(m));
  if (!out.delivered.length) throw new PushFailedError(out.failed);
  return out;
}

/** A push's message as its inbox row keeps it: without the ntfy topic, a secret. */
export function storedMessage(m: PushMessage): { ntfy: Omit<NtfyMessage, "topic">; slack?: PushMessage["slack"] } {
  const { topic: _topic, ...ntfy } = m.ntfy;
  return { ntfy, ...(m.slack ? { slack: m.slack } : {}) };
}

/** A stored message ready to send again, with the topic from the env; a row without one is sent as its title and text. */
export function fromStored(row: { message: unknown; title: string; body: string }, topic: string): PushMessage {
  const m = row.message as ReturnType<typeof storedMessage> | null;
  if (!m?.ntfy) return { ntfy: { topic, title: row.title, body: row.body, priority: 3 } };
  return { ntfy: { ...m.ntfy, topic }, ...(m.slack ? { slack: m.slack } : {}) };
}
