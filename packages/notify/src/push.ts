/**
 * One push to every channel that is set up: a Slack DM when its bot token and channel are set, the app's phones when
 * signed up, and ntfy only when turned back on (`NTFY_ON`). Each channel is tried on its own, so one refusing never
 * stops another. Throws only when no channel delivered (or none is set up).
 */
import { type NtfyMessage, sendNtfy } from "./ntfy";
import { postSlackMessage, slackBlocks } from "./slack";

export type PushChannel = "ntfy" | "slack" | "app";

export interface PushChannels {
  /**
   * ntfy's server, only when ntfy is on (`ntfyOn`). Off since Nov 13 2026 (Kyle: "Turn ntfy off now"): ntfy.sh counts
   * anonymous senders by IP address and Trigger.dev's servers share one, so it refused every push from Nov 6 on
   * ("daily message quota reached") while Slack delivered them all.
   */
  ntfyServer?: string;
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
  /**
   * Every channel the system has set up (the worker's `sendEverywhere` fills it; a sender with only some of them, Kyle's
   * PC, leaves it out). A channel missing here is no longer set up, so a `push-channel-failed` exception about it can
   * close (audit BUG-204).
   */
  configured?: PushChannel[];
}

export class PushFailedError extends Error {
  constructor(readonly failed: PushOutcome["failed"]) {
    super(failed.length ? failed.map((f) => `${f.channel}: ${f.error}`).join("; ") : "no push channel is set up: Slack (SLACK_BOT_TOKEN + SLACK_CHANNEL) or the app's keys");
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
  const ntfy = channels.ntfyServer;
  if (ntfy) await attempt("ntfy", () => sendNtfy(ntfy, m.ntfy, fetchFn));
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

/** Whether ntfy is turned back on: `NTFY_ON` = 1 / true (off by default since Nov 13 2026). */
export function ntfyOn(env: Readonly<Record<string, string | undefined>>): boolean {
  return /^(1|true|on|yes)$/i.test(env.NTFY_ON ?? "");
}
